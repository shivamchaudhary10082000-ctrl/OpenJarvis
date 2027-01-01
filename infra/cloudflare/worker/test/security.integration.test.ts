import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import worker, { cleanupExpiredDeviceNonces, reconcileStaleProviderSpendReservations, type Env } from "../src/index";
import { createDeviceIdentity, selectRecallableMemory } from "../../clients/web/neo-client";
import { encryptMemoryPayload, decryptMemoryPayload } from "../../clients/web/neo-memory-crypto";
import { createDeviceKeyAgreementIdentity, wrapAccountMemoryKey, unwrapAccountMemoryKey } from "../../clients/web/neo-key-agreement";
import { createAccountMemoryKey, createMemoryRecoveryPackage, recoverAccountMemoryKey } from "../../clients/web/neo-memory-recovery";

const encoder = new TextEncoder();
const bindings = env as unknown as Env;
const issuer = (bindings.ACCESS_TEAM_DOMAIN || "").replace(/\/$/, "");
const audience = bindings.ACCESS_AUD || "";
const baseUrl = "https://neo.integration.test";
let accessKeys: CryptoKeyPair;
let accessPublicJwk: JsonWebKey;
let googleKeys: CryptoKeyPair;
let googlePublicJwk: JsonWebKey;

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlJson(value: unknown): string {
  return base64Url(encoder.encode(JSON.stringify(value)));
}

async function accessToken(
  subject: string,
  overrides: Partial<{ iss: string; aud: string | string[]; exp: number; nbf: number }> = {},
): Promise<string> {
  const header = base64UrlJson({ alg: "RS256", kid: "neo-test-key" });
  const payload = base64UrlJson({
    sub: subject,
    iss: issuer,
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 300,
    nbf: Math.floor(Date.now() / 1000) - 1,
    ...overrides,
  });
  const input = header + "." + payload;
  const signature = new Uint8Array(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    accessKeys.privateKey,
    encoder.encode(input),
  ));
  return input + "." + base64Url(signature);
}

async function googleIdToken(subject: string, nonce: string, kid: string): Promise<string> {
  const header = base64UrlJson({ alg: "RS256", kid });
  const payload = base64UrlJson({
    sub: subject, iss: "https://accounts.google.com", aud: "neo-browser-test-client",
    exp: Math.floor(Date.now() / 1000) + 300, iat: Math.floor(Date.now() / 1000), nonce,
  });
  const input = header + "." + payload;
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", googleKeys.privateKey, encoder.encode(input)));
  return input + "." + base64Url(signature);
}
function mockGoogleCerts(kid: string): void {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const requested = String(input);
    if (requested === "https://www.googleapis.com/oauth2/v3/certs") {
      return new Response(JSON.stringify({ keys: [{ ...googlePublicJwk, kid, alg: "RS256" }] }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }
    if (requested === issuer + "/cdn-cgi/access/certs") {
      return new Response(JSON.stringify({ keys: [accessPublicJwk] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("unexpected upstream", { status: 502 });
  });
}
async function sha256Text(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}
function mockAccessCerts(upstream?: (url: string, init?: RequestInit) => Response | Promise<Response>): void {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const requested = String(input);
    if (requested === issuer + "/cdn-cgi/access/certs") {
      return new Response(JSON.stringify({ keys: [accessPublicJwk] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (upstream) return upstream(requested, init);
    return new Response(JSON.stringify({ error: "unexpected upstream request" }), {
      status: 502,
      headers: { "content-type": "application/json" },
    });
  });
}

type TestDevice = {
  id: string;
  account: string;
  token: string;
  privateKey: CryptoKey;
  pairingChallengeId?: string;
  pairingChallenge?: string;
};

async function enrolDevice(
  account: string,
  label: string,
  capabilities: string[] = ["cpu"],
  approvePending = true,
  agreementPublicJwk?: JsonWebKey,
): Promise<TestDevice> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const id = crypto.randomUUID().replace(/-/g, "");
  const pairingChallenge = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const agreementProof = agreementPublicJwk ? base64Url(new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, pair.privateKey,
    encoder.encode(["neo-device-key-agreement/v1","ECDH-P256/HKDF-SHA256/AES-256-GCM",account,id,
      JSON.stringify({kty:"EC",crv:"P-256",x:agreementPublicJwk.x,y:agreementPublicJwk.y})].join("\\n")),
  ))) : undefined;
  const token = await accessToken(account);
  const response = await worker.fetch(new Request(baseUrl + "/v1/devices", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      "x-neo-device-id": id,
    },
    body: JSON.stringify({
      label,
      platform: "browser",
      public_key_jwk: publicJwk,
      pairing_challenge: pairingChallenge,
      capabilities,
      ...(agreementPublicJwk ? { key_agreement_public_key_jwk: agreementPublicJwk, key_agreement_proof: agreementProof } : {}),
    }),
  }), bindings);
  if (response.status !== 201) throw new Error("Device enrolment failed (" + response.status + "): " + await response.text());
  const enrolled = await response.json() as { status?: string; pairing_challenge_id?: string };
  // Preserve the existing tests' explicit trusted-device fixtures. New approval
  // tests opt out and exercise the real pending state through public endpoints.
  if (approvePending && enrolled.status === "pending") {
    await bindings.DB.prepare("UPDATE devices SET approval_status='approved',approved_at=? WHERE device_id=? AND account_id=? AND approval_status='pending'")
      .bind(Math.floor(Date.now() / 1000), id, account).run();
  }
  return { id, account, token, privateKey: pair.privateKey, pairingChallengeId: enrolled.pairing_challenge_id, pairingChallenge };
}

async function signedRequest(
  device: TestDevice,
  path: string,
  init: RequestInit = {},
  nonceOverride?: string,
): Promise<Request> {
  const url = new URL(path, baseUrl);
  const bodyBytes = typeof init.body === "string"
    ? encoder.encode(init.body)
    : init.body instanceof Uint8Array
      ? new Uint8Array(init.body)
      : init.body instanceof ArrayBuffer
        ? new Uint8Array(init.body)
        : new Uint8Array();
  const ownedBodyBytes = new Uint8Array(bodyBytes.byteLength);
  ownedBodyBytes.set(bodyBytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", ownedBodyBytes.buffer));
  const bodyHash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = nonceOverride || base64Url(crypto.getRandomValues(new Uint8Array(18)));
  const canonical = [
    (init.method || "GET").toUpperCase(),
    url.host,
    url.pathname + url.search,
    timestamp,
    nonce,
    bodyHash,
  ].join("\n");
  const signature = new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    device.privateKey,
    encoder.encode(canonical),
  ));
  const headers = new Headers(init.headers);
  headers.set("authorization", "Bearer " + device.token);
  headers.set("x-neo-device-id", device.id);
  headers.set("x-neo-timestamp", String(timestamp));
  headers.set("x-neo-nonce", nonce);
  headers.set("x-neo-signature", base64Url(signature));
  return new Request(url, { ...init, headers });
}

async function call(device: TestDevice, path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(await signedRequest(device, path, init), bindings);
}

function encryptedPayload(extra: Record<string, unknown> = {}) {
  return {
    payload_ciphertext: "C".repeat(32),
    payload_nonce: "N".repeat(16),
    key_version: 1,
    ...extra,
  };
}

beforeAll(async () => {
  accessKeys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  accessPublicJwk = { ...(await crypto.subtle.exportKey("jwk", accessKeys.publicKey)), kid: "neo-test-key" } as JsonWebKey;
  googleKeys = await crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
  }, true, ["sign", "verify"]);
  googlePublicJwk = await crypto.subtle.exportKey("jwk", googleKeys.publicKey);
});

beforeEach(() => mockAccessCerts());
afterEach(() => vi.unstubAllGlobals());

describe("D1-backed Access and device proof", () => {
  it("rejects invalid JWT signature, issuer, audience, and expiry", async () => {
    const account = "jwt-negative-" + crypto.randomUUID();
    const device = await enrolDevice(account, "JWT test device");

    const badIssuer = await accessToken(account, { iss: "https://attacker.invalid" });
    const issuerResponse = await worker.fetch(new Request(baseUrl + "/v1/devices", {
      headers: { authorization: "Bearer " + badIssuer, "x-neo-device-id": device.id },
    }), bindings);
    expect(issuerResponse.status).toBe(401);

    const badAudience = await accessToken(account, { aud: "wrong-audience" });
    const audienceResponse = await worker.fetch(new Request(baseUrl + "/v1/devices", {
      headers: { authorization: "Bearer " + badAudience, "x-neo-device-id": device.id },
    }), bindings);
    expect(audienceResponse.status).toBe(401);

    const expired = await accessToken(account, { exp: 1 });
    const expiryResponse = await worker.fetch(new Request(baseUrl + "/v1/devices", {
      headers: { authorization: "Bearer " + expired, "x-neo-device-id": device.id },
    }), bindings);
    expect(expiryResponse.status).toBe(401);

    const notYetValid = await accessToken(account, { nbf: Math.floor(Date.now() / 1000) + 60 });
    const notBeforeResponse = await worker.fetch(new Request(baseUrl + "/v1/devices", {
      headers: { authorization: "Bearer " + notYetValid, "x-neo-device-id": device.id },
    }), bindings);
    expect(notBeforeResponse.status).toBe(401);

    const valid = await accessToken(account);
    const parts = valid.split(".");
    const tampered = parts[0] + "." + parts[1] + "." + (parts[2].slice(0, -1) + (parts[2].endsWith("A") ? "B" : "A"));
    const signatureResponse = await worker.fetch(new Request(baseUrl + "/v1/devices", {
      headers: { authorization: "Bearer " + tampered, "x-neo-device-id": device.id },
    }), bindings);
    expect(signatureResponse.status).toBe(401);
  });

  it("issues a hashed HttpOnly browser session after Google nonce-bound device enrollment and revokes it on logout", async () => {
    const kid = "neo-google-session-" + crypto.randomUUID();
    let unexpectedUpstreamCalls = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (String(input) === "https://www.googleapis.com/oauth2/v3/certs") {
        return new Response(JSON.stringify({ keys: [{ ...googlePublicJwk, kid, alg: "RS256" }] }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      }
      unexpectedUpstreamCalls++;
      return new Response("unexpected upstream", { status: 502 });
    });
    const googleBindings = { DB: bindings.DB, GOOGLE_OAUTH_CLIENT_IDS: "neo-browser-test-client" } as Env;
    const challengeResponse = await worker.fetch(new Request(baseUrl + "/v1/auth/challenge", {
      headers: { "cf-connecting-ip": "192.0.2." + crypto.randomUUID() },
    }), googleBindings);
    expect(challengeResponse.status).toBe(200);
    const challenge = await challengeResponse.json() as { nonce: string };
    const token = await googleIdToken("browser-session-subject", challenge.nonce, kid);
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const deviceId = crypto.randomUUID().replace(/-/g, "");
    const enrolled = await worker.fetch(new Request(baseUrl + "/v1/devices", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
        "x-neo-device-id": deviceId,
        origin: baseUrl,
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({ label: "Browser session test", platform: "browser", public_key_jwk: publicJwk, capabilities: ["chat"] }),
    }), googleBindings);
    expect(enrolled.status).toBe(201);
    const setCookie = enrolled.headers.get("set-cookie") || "";
    expect(setCookie).toMatch(/^__Host-neo_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=\d+; Secure; HttpOnly; SameSite=Strict$/);
    const rawSession = setCookie.split(";")[0].split("=")[1];
    const sessionHash = await sha256Text(rawSession);
    const stored = await bindings.DB.prepare("SELECT session_hash,account_id,device_id,public_key_hash,expires_at,absolute_expires_at FROM browser_sessions WHERE session_hash=?")
      .bind(sessionHash).first<{session_hash:string;account_id:string;device_id:string;public_key_hash:string;expires_at:number;absolute_expires_at:number}>();
    expect(stored).toMatchObject({ session_hash: sessionHash, account_id: "google:browser-session-subject", device_id: deviceId });
    expect(stored?.session_hash).not.toBe(rawSession);
    expect(stored?.expires_at).toBeLessThanOrEqual(stored?.absolute_expires_at || 0);

    const device: TestDevice = {
      id: deviceId, account: "google:browser-session-subject",
      token: await accessToken("different-bearer-subject"), privateKey: pair.privateKey,
    };
    const bootstrap = await worker.fetch(new Request(baseUrl + "/v1/session", {
      headers: { cookie: "__Host-neo_session=" + rawSession },
    }), googleBindings);
    expect(bootstrap.status).toBe(200);
    expect(await bootstrap.json()).toMatchObject({ account_id: device.account, device_id: deviceId, session_type: "browser" });

    // Prove that the resumed browser session authenticates a signed request.
    const sessionHeartbeat = await signedRequest(device, "/v1/devices/heartbeat", {
      method: "POST",
      headers: { cookie: "__Host-neo_session=" + rawSession, origin: baseUrl, "sec-fetch-site": "same-origin" },
    });
    expect((await worker.fetch(sessionHeartbeat, googleBindings)).status).toBe(200);

    // No provider URL/key or spend budget is present in this isolated test binding.
    // The authenticated chat route must fail closed without making an upstream call.
    const noProviderChat = await signedRequest(device, "/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "__Host-neo_session=" + rawSession,
        origin: baseUrl,
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({ messages: [{ role: "user", content: "Hello NEO" }] }),
    });
    const noProviderResponse = await worker.fetch(noProviderChat, googleBindings);
    expect(noProviderResponse.status).toBe(503);
    expect(await noProviderResponse.json()).toMatchObject({ error: { code: "model_unconfigured" } });
    expect(unexpectedUpstreamCalls).toBe(0);

    const crossOriginRequest = await signedRequest(device, "/v1/devices/heartbeat", { method: "POST" });
    crossOriginRequest.headers.set("cookie", "__Host-neo_session=" + rawSession);
    crossOriginRequest.headers.set("origin", "https://attacker.example");
    crossOriginRequest.headers.set("sec-fetch-site", "cross-site");
    const crossOrigin = await worker.fetch(crossOriginRequest, googleBindings);
    expect(crossOrigin.status).toBe(403);

    const logout = await worker.fetch(new Request(baseUrl + "/v1/auth/logout", {
      method: "POST",
      headers: { cookie: "__Host-neo_session=" + rawSession, origin: baseUrl, "sec-fetch-site": "same-origin" },
    }), googleBindings);
    expect(logout.status).toBe(204);
    expect(logout.headers.get("set-cookie")).toContain("__Host-neo_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict");
    const afterLogout = await worker.fetch(await signedRequest(device, "/v1/devices/heartbeat", {
      method: "POST", headers: { cookie: "__Host-neo_session=" + rawSession, origin: baseUrl, "sec-fetch-site": "same-origin" },
    }), googleBindings);
    expect(afterLogout.status).toBe(401);
  });

  it("binds an ECDH public key to the authenticated device without a schema migration", async () => {
    const device = await enrolDevice("ecdh-bind-" + crypto.randomUUID(), "ECDH binding test");
    const agreement = await createDeviceKeyAgreementIdentity();
    const body = JSON.stringify({ protocol: "neo-device-key-agreement/v1", algorithm: "ECDH-P256/HKDF-SHA256/AES-256-GCM", public_key_jwk: agreement.publicKeyJwk });
    const response = await call(device, "/devices/key-agreement", { method: "POST", body });
    expect(response.status).toBe(200);
    const payload = await response.json() as { status: string; protocol: string; fingerprint: string };
    expect(payload.status).toBe("bound");
    expect(payload.protocol).toBe("neo-device-key-agreement/v1");
    expect(payload.fingerprint).toMatch(/^ecdh\.p256\.[a-f0-9]{48}$/);
    const stored = await bindings.DB.prepare("SELECT capabilities_json FROM devices WHERE device_id=? AND account_id=?").bind(device.id, device.account).first<{ capabilities_json: string }>();
    expect(JSON.parse(stored!.capabilities_json)).toContain(payload.fingerprint);
    const audit = await bindings.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_events WHERE account_id=? AND device_id=? AND event_type='device.key_agreement.bound'",
    ).bind(device.account, device.id).first<{ n: number }>();
    expect(audit?.n).toBe(1);
    expect((await call(device, "/devices/key-agreement", { method: "POST", body })).status).toBe(200);
    const replacement = await createDeviceKeyAgreementIdentity();
    const conflict = await call(device, "/devices/key-agreement", { method: "POST", body: JSON.stringify({ protocol: "neo-device-key-agreement/v1", algorithm: "ECDH-P256/HKDF-SHA256/AES-256-GCM", public_key_jwk: replacement.publicKeyJwk }) });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error: { code: "key_agreement_conflict" } });
  });
  it("initializes an account memory key only with a device envelope and user-confirmed recovery package, then distributes and revokes envelopes", async () => {
    const account = "memory-key-lifecycle-" + crypto.randomUUID();
    const first = await enrolDevice(account, "First memory-key device");
    const firstAgreement = await createDeviceKeyAgreementIdentity();
    const bind = (device: TestDevice, agreement: Awaited<ReturnType<typeof createDeviceKeyAgreementIdentity>>) =>
      call(device, "/devices/key-agreement", { method: "POST", body: JSON.stringify({
        protocol: "neo-device-key-agreement/v1",
        algorithm: "ECDH-P256/HKDF-SHA256/AES-256-GCM",
        public_key_jwk: agreement.publicKeyJwk,
      }) });
    expect((await bind(first, firstAgreement)).status).toBe(200);

    const accountMemoryKey = createAccountMemoryKey();
    const recovery = await createMemoryRecoveryPackage(accountMemoryKey, account, 1);
    const ownEnvelope = await wrapAccountMemoryKey(accountMemoryKey, firstAgreement.publicKeyJwk, account, first.id, 1);
    const missingConfirmation = await call(first, "/memory/keys/initialize", {
      method: "POST", body: JSON.stringify({
        key_version: 1, envelope: ownEnvelope, recovery_envelope: recovery.envelope, recovery_confirmed: false,
      }),
    });
    expect(missingConfirmation.status).toBe(400);

    const initialized = await call(first, "/memory/keys/initialize", {
      method: "POST", body: JSON.stringify({
        key_version: 1, envelope: ownEnvelope, recovery_envelope: recovery.envelope, recovery_confirmed: true,
      }),
    });
    expect(initialized.status).toBe(201);
    await expect(initialized.json()).resolves.toMatchObject({ status: "initialized", key_version: 1, recovery_confirmed: true });

    const keyState = await bindings.DB.prepare("SELECT state FROM account_memory_keys WHERE account_id=? AND key_version=1")
      .bind(account).first<{ state: string }>();
    expect(keyState?.state).toBe("active");
    const storedRecovery = await bindings.DB.prepare("SELECT length(nonce) AS nonce_length,length(ciphertext) AS ciphertext_length FROM memory_key_recovery_envelopes WHERE account_id=? AND key_version=1")
      .bind(account).first<{ nonce_length: number; ciphertext_length: number }>();
    expect(storedRecovery?.nonce_length).toBe(12);
    expect(storedRecovery?.ciphertext_length).toBe(48);

    const fetched = await call(first, "/memory/keys");
    expect(fetched.status).toBe(200);
    const fetchedBody = await fetched.json() as { envelope: import("../../clients/web/neo-key-agreement").AccountKeyEnvelope };
    const firstUnwrapped = await unwrapAccountMemoryKey(fetchedBody.envelope, firstAgreement.privateKey, account, first.id, 1);
    expect(Array.from(firstUnwrapped)).toEqual(Array.from(accountMemoryKey));
    firstUnwrapped.fill(0);

    const recoveryFetch = await call(first, "/memory/keys/recovery");
    expect(recoveryFetch.status).toBe(200);
    const recoveryEnvelope = await recoveryFetch.json() as import("../../clients/web/neo-memory-recovery").MemoryRecoveryEnvelope;
    const recovered = await recoverAccountMemoryKey(recoveryEnvelope, recovery.recovery_key, { accountId: account, keyVersion: 1 });
    expect(Array.from(recovered)).toEqual(Array.from(accountMemoryKey));
    recovered.fill(0);

    const memoryId = "memory_encrypted_approved";
    const approvedPayload = { schema_version: 1 as const, data: { category: "preference", content: "encrypted memory only" } };
    const pendingPayload = await encryptMemoryPayload(approvedPayload, accountMemoryKey, account, memoryId, 1, 1);
    const pendingWrite = await call(first, "/memory", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "memory-crypt-write-" + crypto.randomUUID() },
      body: JSON.stringify({ ...pendingPayload, key_version: 1, expected_revision: 0 }),
    });
    expect(pendingWrite.status).toBe(201);
    const pendingBody = await pendingWrite.json() as { revision: number; trust_state: string };
    expect(pendingBody).toMatchObject({ revision: 1, trust_state: "pending" });
    const defaultBeforeApproval = await call(first, "/memory");
    expect(await defaultBeforeApproval.text()).not.toContain(memoryId);
    const reviewQueue = await call(first, "/memory?include_pending=true");
    expect(await reviewQueue.text()).toContain(memoryId);

    const approvedMemory = await call(first, "/memory/" + memoryId + "/approve", {
      method: "POST", headers: { "if-match": "1" },
    });
    expect(approvedMemory.status).toBe(200);
    const approvedSync = await call(first, "/memory");
    const approvedSyncBody = await approvedSync.json() as { records: Array<Record<string, unknown>> };
    const approvedRecord = approvedSyncBody.records.find(record => record.memory_id === memoryId && record.trust_state === "approved");
    expect(approvedRecord).toBeDefined();
    const decrypted = await decryptMemoryPayload(approvedRecord as any, accountMemoryKey, {
      accountId: account, memoryId, keyVersion: 1,
    });
    expect(decrypted).toEqual(approvedPayload);

    const pendingEditPayload = await encryptMemoryPayload(
      { schema_version: 1, data: { category: "preference", content: "pending change" } },
      accountMemoryKey, account, memoryId, 3, 1,
    );
    const pendingEdit = await call(first, "/memory", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "memory-crypt-edit-" + crypto.randomUUID() },
      body: JSON.stringify({ ...pendingEditPayload, key_version: 1, expected_revision: 2 }),
    });
    expect(pendingEdit.status).toBe(201);
    const afterPendingEdit = await call(first, "/memory?include_pending=true");
    const afterPendingBody = await afterPendingEdit.json() as { records: Array<Record<string, unknown>> };
    const selected = selectRecallableMemory(afterPendingBody.records, false);
    expect(selected.filter(record => record.memory_id === memoryId)).toHaveLength(1);
    expect(selected.find(record => record.memory_id === memoryId)).toMatchObject({ revision: 2, trust_state: "approved" });

    const secondAgreement = await createDeviceKeyAgreementIdentity();
    const second = await enrolDevice(account, "Second memory-key device", ["cpu"], false, secondAgreement.publicKeyJwk);
    const pending = await bindings.DB.prepare("SELECT approval_status FROM devices WHERE device_id=? AND account_id=?")
      .bind(second.id, account).first<{ approval_status: string }>();
    expect(pending?.approval_status).toBe("pending");
    const secondEnvelope = await wrapAccountMemoryKey(accountMemoryKey, secondAgreement.publicKeyJwk, account, second.id, 1);
    expect(second.pairingChallengeId).toBeTruthy();
    const approved = await call(first, "/devices/" + second.id + "/approve", {
      method: "POST",
      body: JSON.stringify({
        pairing_challenge_id: second.pairingChallengeId,
        pairing_challenge: second.pairingChallenge,
        key_version: 1,
        envelope: secondEnvelope,
      }),
    });
    expect(approved.status).toBe(200);
    await expect(approved.json()).resolves.toMatchObject({ status: "approved", memory_key_envelope_distributed: true });
    const distributed = await call(first, "/memory/keys/envelopes", {
      method: "POST", body: JSON.stringify({ recipient_device_id: second.id, key_version: 1, envelope: secondEnvelope }),
    });
    expect(distributed.status).toBe(201);
    const secondFetch = await call(second, "/memory/keys");
    expect(secondFetch.status).toBe(200);
    const secondBody = await secondFetch.json() as { envelope: import("../../clients/web/neo-key-agreement").AccountKeyEnvelope };
    const secondUnwrapped = await unwrapAccountMemoryKey(secondBody.envelope, secondAgreement.privateKey, account, second.id, 1);
    expect(Array.from(secondUnwrapped)).toEqual(Array.from(accountMemoryKey));
    secondUnwrapped.fill(0);

    const revoked = await call(first, "/devices/" + second.id, { method: "DELETE" });
    expect(revoked.status).toBe(204);
    const rotated = await bindings.DB.prepare("SELECT state FROM account_memory_keys WHERE account_id=? AND key_version=1")
      .bind(account).first<{ state: string }>();
    expect(rotated?.state).toBe("rotating");
    const invalidated = await bindings.DB.prepare("SELECT revoked_at FROM memory_key_envelopes WHERE account_id=? AND recipient_device_id=? AND key_version=1")
      .bind(account, second.id).first<{ revoked_at: number | null }>();
    expect(invalidated?.revoked_at).not.toBeNull();

    const blockedWrite = await call(first, "/memory", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "memory-rotation-block-" + crypto.randomUUID() },
      body: JSON.stringify(encryptedPayload({ memory_id: "blocked-during-rotation" })),
    });
    expect(blockedWrite.status).toBe(423);
    expect(await blockedWrite.json()).toMatchObject({ error: { code: "memory_key_rotation_required" } });

    // Rotation must refuse to proceed while a pending revision exists.
    const newMemoryKey = createAccountMemoryKey();
    const newRecovery = await createMemoryRecoveryPackage(newMemoryKey, account, 2);
    const firstNewEnvelope = await wrapAccountMemoryKey(newMemoryKey, firstAgreement.publicKeyJwk, account, first.id, 2);
    const rotationBody = JSON.stringify({
      key_version: 2, recovery_confirmed: true, recovery_envelope: newRecovery.envelope,
      envelopes: [{ recipient_device_id: first.id, envelope: firstNewEnvelope }],
    });
    const blockedRotation = await call(first, "/memory/keys/rotation/start", { method: "POST", body: rotationBody });
    expect(blockedRotation.status).toBe(409);
    await expect(blockedRotation.json()).resolves.toMatchObject({ error: { code: "pending_memories_must_be_resolved" } });

    // Resolve the pending edit, then retry the exact same rotation setup.
    const approveEdit = await call(first, "/memory/" + memoryId + "/approve", {
      method: "POST", headers: { "if-match": "3" },
    });
    expect(approveEdit.status).toBe(200);
    await expect(approveEdit.json()).resolves.toMatchObject({ revision: 4, trust_state: "approved" });

    const rotationStart = await call(first, "/memory/keys/rotation/start", {
      method: "POST", body: rotationBody,
    });
    expect(rotationStart.status).toBe(202);
    await expect(rotationStart.json()).resolves.toMatchObject({ status: "rotating", from_key_version: 1, key_version: 2 });
    const rotationStartRetry = await call(first, "/memory/keys/rotation/start", { method: "POST", body: rotationBody });
    expect(rotationStartRetry.status).toBe(202);
    expect((await call(first, "/memory/keys?version=1")).status).toBe(200);
    expect((await call(first, "/memory/keys?version=2")).status).toBe(200);

    const latestBeforeRotation = await call(first, "/memory?include_pending=true");
    const latestBeforeBody = await latestBeforeRotation.json() as { records: Array<Record<string, unknown>> };
    const latestApproved = selectRecallableMemory(latestBeforeBody.records, false)
      .find(record => record.memory_id === memoryId && record.trust_state === "approved");
    expect(latestApproved).toMatchObject({ revision: 4, key_version: 1 });
    const clearForRotation = await decryptMemoryPayload(latestApproved as any, accountMemoryKey, {
      accountId: account, memoryId, keyVersion: 1,
    });
    const reencrypted = await encryptMemoryPayload(clearForRotation, newMemoryKey, account, memoryId, 5, 2);
    const rotationItemBody = JSON.stringify({
      memory_id: memoryId, expected_revision: 4, key_version: 2,
      payload_ciphertext: reencrypted.payload_ciphertext, payload_nonce: reencrypted.payload_nonce,
    });
    const rotationItem = await call(first, "/memory/keys/rotation/item", { method: "POST", body: rotationItemBody });
    expect(rotationItem.status).toBe(201);
    await expect(rotationItem.json()).resolves.toMatchObject({ status: "rotated", revision: 5, key_version: 2 });
    const rotationItemRetry = await call(first, "/memory/keys/rotation/item", { method: "POST", body: rotationItemBody });
    expect(rotationItemRetry.status).toBe(200);
    await expect(rotationItemRetry.json()).resolves.toMatchObject({ status: "already_rotated", revision: 5, key_version: 2 });

    const rotationFinalize = await call(first, "/memory/keys/rotation/finalize", {
      method: "POST", body: JSON.stringify({ key_version: 2 }),
    });
    expect(rotationFinalize.status).toBe(200);
    await expect(rotationFinalize.json()).resolves.toMatchObject({ status: "active", key_version: 2 });
    const oldKeyState = await bindings.DB.prepare("SELECT state FROM account_memory_keys WHERE account_id=? AND key_version=1")
      .bind(account).first<{ state: string }>();
    const newKeyState = await bindings.DB.prepare("SELECT state FROM account_memory_keys WHERE account_id=? AND key_version=2")
      .bind(account).first<{ state: string }>();
    expect(oldKeyState?.state).toBe("retired");
    expect(newKeyState?.state).toBe("active");
    expect((await call(first, "/memory/keys?version=1")).status).toBe(404);

    const newKeyResponse = await call(first, "/memory/keys?version=2");
    expect(newKeyResponse.status).toBe(200);
    const newKeyBody = await newKeyResponse.json() as { envelope: import("../../clients/web/neo-key-agreement").AccountKeyEnvelope };
    const unwrappedNewKey = await unwrapAccountMemoryKey(newKeyBody.envelope, firstAgreement.privateKey, account, first.id, 2);
    expect(Array.from(unwrappedNewKey)).toEqual(Array.from(newMemoryKey));
    const finalMemoryResponse = await call(first, "/memory");
    const finalMemoryBody = await finalMemoryResponse.json() as { records: Array<Record<string, unknown>> };
    const finalApproved = selectRecallableMemory(finalMemoryBody.records, false)
      .find(record => record.memory_id === memoryId && record.trust_state === "approved");
    expect(finalApproved).toMatchObject({ revision: 5, key_version: 2 });
    await expect(decryptMemoryPayload(finalApproved as any, unwrappedNewKey, {
      accountId: account, memoryId, keyVersion: 2,
    })).resolves.toEqual(clearForRotation);

    const postRotationWrite = await call(first, "/memory", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "memory-post-rotation-" + crypto.randomUUID() },
      body: JSON.stringify({
        ...await encryptMemoryPayload({ schema_version: 1, data: { content: "after rotation" } }, unwrappedNewKey, account, "memory_after_rotation", 1, 2),
        key_version: 2, expected_revision: 0,
      }),
    });
    expect(postRotationWrite.status).toBe(201);
    accountMemoryKey.fill(0);
    newMemoryKey.fill(0);
    unwrappedNewKey.fill(0);
  });

  it("rolls back ECDH key binding when its audit event insert fails", async () => {
    const device = await enrolDevice("ecdh-audit-failure-" + crypto.randomUUID(), "ECDH audit failure test");
    const before = await bindings.DB.prepare(
      "SELECT capabilities_json FROM devices WHERE device_id=? AND account_id=?",
    ).bind(device.id, device.account).first<{ capabilities_json: string }>();
    const agreement = await createDeviceKeyAgreementIdentity();
    const body = JSON.stringify({
      protocol: "neo-device-key-agreement/v1",
      algorithm: "ECDH-P256/HKDF-SHA256/AES-256-GCM",
      public_key_jwk: agreement.publicKeyJwk,
    });
    const trigger = "fail_ecdh_audit_" + crypto.randomUUID().replace(/-/g, "");
    await bindings.DB.prepare(
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_events
       WHEN NEW.event_type='device.key_agreement.bound'
       BEGIN SELECT RAISE(ABORT, 'injected ECDH audit failure'); END`,
    ).run();
    try {
      const response = await call(device, "/devices/key-agreement", { method: "POST", body });
      expect(response.status).toBe(500);
      const after = await bindings.DB.prepare(
        "SELECT capabilities_json FROM devices WHERE device_id=? AND account_id=?",
      ).bind(device.id, device.account).first<{ capabilities_json: string }>();
      expect(after?.capabilities_json).toBe(before?.capabilities_json);
      const audit = await bindings.DB.prepare(
        "SELECT COUNT(*) AS n FROM audit_events WHERE account_id=? AND device_id=? AND event_type='device.key_agreement.bound'",
      ).bind(device.account, device.id).first<{ n: number }>();
      expect(audit?.n).toBe(0);
    } finally {
      await bindings.DB.prepare(`DROP TRIGGER IF EXISTS ${trigger}`).run();
    }
  });

  it("rejects unauthenticated and private ECDH key submissions", async () => {
    const device = await enrolDevice("ecdh-invalid-" + crypto.randomUUID(), "ECDH invalid binding");
    const privateKeyLike = { kty: "EC", crv: "P-256", x: "A".repeat(43), y: "B".repeat(43), d: "C".repeat(43) };
    const malformed = await call(device, "/devices/key-agreement", { method: "POST", body: JSON.stringify({ protocol: "neo-device-key-agreement/v1", algorithm: "ECDH-P256/HKDF-SHA256/AES-256-GCM", public_key_jwk: privateKeyLike }) });
    expect(malformed.status).toBe(400);
    const unsigned = await worker.fetch(new Request(baseUrl + "/v1/devices/key-agreement", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ protocol: "neo-device-key-agreement/v1", algorithm: "ECDH-P256/HKDF-SHA256/AES-256-GCM", public_key_jwk: privateKeyLike }) }), bindings);
    expect(unsigned.status).toBe(401);
  });

  it("completes nonce-bound Google sign-in across two devices with approval and revocation", async () => {
    const kid = "neo-google-two-device-" + crypto.randomUUID();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (String(input) === "https://www.googleapis.com/oauth2/v3/certs") {
        return new Response(JSON.stringify({ keys: [{ ...googlePublicJwk, kid, alg: "RS256" }] }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      }
      if (String(input) === issuer + "/cdn-cgi/access/certs") {
        return new Response(JSON.stringify({ keys: [accessPublicJwk] }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      }
      return new Response("unexpected upstream", { status: 502 });
    });
    const googleBindings = { DB: bindings.DB, GOOGLE_OAUTH_CLIENT_IDS: "neo-browser-test-client" } as Env;
    const subject = "two-device-subject-" + crypto.randomUUID();
    const account = "google:" + subject;
    const firstId = crypto.randomUUID().replace(/-/g, "");
    const secondId = crypto.randomUUID().replace(/-/g, "");
    const firstPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const secondPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const firstPublicJwk = await crypto.subtle.exportKey("jwk", firstPair.publicKey);
    const secondPublicJwk = await crypto.subtle.exportKey("jwk", secondPair.publicKey);

    const issueChallenge = async () => {
      const response = await worker.fetch(new Request(baseUrl + "/v1/auth/challenge", {
        headers: { "cf-connecting-ip": "192.0.2." + crypto.randomUUID() },
      }), googleBindings);
      expect(response.status).toBe(200);
      return (await response.json() as { nonce: string }).nonce;
    };
    const pairingChallenges = new Map<string, string>();
    const enroll = async (deviceId: string, publicKey: JsonWebKey, label: string) => {
      const nonce = await issueChallenge();
      const token = await googleIdToken(subject, nonce, kid);
      const pairingChallenge = base64Url(crypto.getRandomValues(new Uint8Array(32)));
      pairingChallenges.set(deviceId, pairingChallenge);
      return worker.fetch(new Request(baseUrl + "/v1/devices", {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
          "x-neo-device-id": deviceId,
          origin: baseUrl,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ label, platform: "browser", public_key_jwk: publicKey, pairing_challenge: pairingChallenge, capabilities: ["chat"] }),
      }), googleBindings);
    };

    const firstEnrollment = await enroll(firstId, firstPublicJwk, "First trusted browser");
    expect(firstEnrollment.status).toBe(201);
    expect(await firstEnrollment.json()).toMatchObject({ account_id: account, status: "enrolled", session_type: "browser" });
    const firstCookie = firstEnrollment.headers.get("set-cookie") || "";
    expect(firstCookie).toMatch(/^__Host-neo_session=[A-Za-z0-9_-]{43};/);
    const firstSession = firstCookie.split(";")[0].split("=")[1];
    const firstDevice: TestDevice = { id: firstId, account, token: "", privateKey: firstPair.privateKey };

    const secondEnrollment = await enroll(secondId, secondPublicJwk, "Second browser awaiting approval");
    expect(secondEnrollment.status).toBe(201);
    const secondEnrollmentBody = await secondEnrollment.json() as { account_id: string; status: string; approval_status: string; pairing_challenge_id?: string };
    expect(secondEnrollmentBody).toMatchObject({ account_id: account, status: "pending", approval_status: "pending" });
    expect(secondEnrollment.headers.get("set-cookie")).toBeNull();
    expect(secondEnrollmentBody.pairing_challenge_id).toBeTruthy();
    const approval = await worker.fetch(await signedRequest(firstDevice, "/v1/devices/" + secondId + "/approve", {
      method: "POST",
      headers: { cookie: "__Host-neo_session=" + firstSession, origin: baseUrl, "sec-fetch-site": "same-origin" },
      body: JSON.stringify({
        pairing_challenge_id: secondEnrollmentBody.pairing_challenge_id,
        pairing_challenge: pairingChallenges.get(secondId),
      }),
    }), googleBindings);
    expect(approval.status).toBe(200);
    expect(await approval.json()).toMatchObject({ device_id: secondId, status: "approved", reviewed_by_device_id: firstId });

    const secondEnrollmentAfterApproval = await enroll(secondId, secondPublicJwk, "Second approved browser");
    expect(secondEnrollmentAfterApproval.status).toBe(200);
    expect(await secondEnrollmentAfterApproval.json()).toMatchObject({ account_id: account, status: "enrolled", session_type: "browser" });
    const secondCookie = secondEnrollmentAfterApproval.headers.get("set-cookie") || "";
    expect(secondCookie).toMatch(/^__Host-neo_session=[A-Za-z0-9_-]{43};/);
    const secondSession = secondCookie.split(";")[0].split("=")[1];
    const secondDevice: TestDevice = { id: secondId, account, token: "", privateKey: secondPair.privateKey };

    const secondHeartbeat = await worker.fetch(await signedRequest(secondDevice, "/v1/devices/heartbeat", {
      method: "POST",
      headers: { cookie: "__Host-neo_session=" + secondSession, origin: baseUrl, "sec-fetch-site": "same-origin" },
      body: "{}",
    }), googleBindings);
    expect(secondHeartbeat.status).toBe(200);

    const revoke = await worker.fetch(await signedRequest(firstDevice, "/v1/devices/" + secondId, {
      method: "DELETE",
      headers: { cookie: "__Host-neo_session=" + firstSession, origin: baseUrl, "sec-fetch-site": "same-origin" },
    }), googleBindings);
    expect(revoke.status).toBe(204);
    const revokedHeartbeat = await worker.fetch(await signedRequest(secondDevice, "/v1/devices/heartbeat", {
      method: "POST",
      headers: { cookie: "__Host-neo_session=" + secondSession, origin: baseUrl, "sec-fetch-site": "same-origin" },
      body: "{}",
    }), googleBindings);
    expect(revokedHeartbeat.status).toBe(401);
  });


  it("rolls back first-device enrollment when its audit event insert fails", async () => {
    const kid = "neo-google-enrollment-audit-" + crypto.randomUUID();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (String(input) === "https://www.googleapis.com/oauth2/v3/certs") {
        return new Response(JSON.stringify({ keys: [{ ...googlePublicJwk, kid, alg: "RS256" }] }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      }
      return new Response("unexpected upstream", { status: 502 });
    });
    const googleBindings = { DB: bindings.DB, GOOGLE_OAUTH_CLIENT_IDS: "neo-browser-test-client" } as Env;
    const challengeResponse = await worker.fetch(new Request(baseUrl + "/v1/auth/challenge", {
      headers: { "cf-connecting-ip": "192.0.2." + crypto.randomUUID() },
    }), googleBindings);
    expect(challengeResponse.status).toBe(200);
    const challenge = await challengeResponse.json() as { nonce: string };
    const account = "google:device-enrollment-audit-failure-" + crypto.randomUUID();
    const token = await googleIdToken(account.slice("google:".length), challenge.nonce, kid);
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const deviceId = crypto.randomUUID().replace(/-/g, "");
    const trigger = "fail_first_device_audit_" + crypto.randomUUID().replace(/-/g, "");
    await bindings.DB.prepare(
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_events
       WHEN NEW.event_type='device.enrolled'
       BEGIN SELECT RAISE(ABORT, 'injected first-device audit failure'); END`,
    ).run();
    try {
      const response = await worker.fetch(new Request(baseUrl + "/v1/devices", {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
          "x-neo-device-id": deviceId,
          origin: baseUrl,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ label: "First browser device", platform: "browser", public_key_jwk: publicJwk, capabilities: ["chat"] }),
      }), googleBindings);
      expect(response.status).toBe(500);
      const deviceRow = await bindings.DB.prepare("SELECT COUNT(*) AS n FROM devices WHERE device_id=? AND account_id=?")
        .bind(deviceId, account).first<{n:number}>();
      expect(deviceRow?.n).toBe(0);
      const auditRow = await bindings.DB.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE account_id=? AND device_id=?")
        .bind(account, deviceId).first<{n:number}>();
      expect(auditRow?.n).toBe(0);
    } finally {
      await bindings.DB.prepare(`DROP TRIGGER IF EXISTS ${trigger}`).run();
    }
  });

  it("holds second-device enrollment pending until a trusted device approves it", async () => {
    const account = "device-approval-" + crypto.randomUUID();
    const trusted = await enrolDevice(account, "First trusted device");
    const pending = await enrolDevice(account, "New pending device", ["cpu"], false);

    const pendingRow = await bindings.DB.prepare("SELECT approval_status FROM devices WHERE device_id=? AND account_id=?")
      .bind(pending.id, account).first<{approval_status:string}>();
    expect(pendingRow?.approval_status).toBe("pending");
    expect((await call(pending, "/v1/devices/heartbeat", { method: "POST", body: "{}" })).status).toBe(403);

    const listed = await call(trusted, "/v1/devices");
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ devices: expect.arrayContaining([
      expect.objectContaining({ device_id: pending.id, status: "pending" }),
    ]) });

    const missingQr = await call(trusted, "/v1/devices/" + pending.id + "/approve", { method: "POST", body: "{}" });
    expect(missingQr.status).toBe(409);
    await expect(missingQr.json()).resolves.toMatchObject({ error: { code: "pairing_challenge_required" } });

    const approved = await call(trusted, "/v1/devices/" + pending.id + "/approve", {
      method: "POST",
      body: JSON.stringify({ pairing_challenge_id: pending.pairingChallengeId, pairing_challenge: pending.pairingChallenge }),
    });
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ device_id: pending.id, status: "approved", reviewed_by_device_id: trusted.id });
    expect((await call(pending, "/v1/devices/heartbeat", { method: "POST", body: "{}" })).status).toBe(200);

    const audit = await bindings.DB.prepare("SELECT event_type FROM audit_events WHERE account_id=? AND device_id=? ORDER BY rowid DESC LIMIT 1")
      .bind(account, pending.id).first<{event_type:string}>();
    expect(audit?.event_type).toBe("device.approved");
  });

  it("allows a trusted device to reject a pending device and prevents cross-account approval", async () => {
    const account = "device-rejection-" + crypto.randomUUID();
    const trusted = await enrolDevice(account, "Trusted owner");
    const pending = await enrolDevice(account, "Rejected device", ["cpu"], false);
    const outsider = await enrolDevice("device-outsider-" + crypto.randomUUID(), "Other account");
    const crossAccount = await call(outsider, "/v1/devices/" + pending.id + "/approve", {
      method: "POST",
      body: JSON.stringify({ pairing_challenge_id: pending.pairingChallengeId, pairing_challenge: pending.pairingChallenge }),
    });
    expect(crossAccount.status).toBe(409);
    const rejected = await call(trusted, "/v1/devices/" + pending.id + "/reject", { method: "POST", body: "{}" });
    expect(rejected.status).toBe(200);
    expect(await rejected.json()).toMatchObject({ device_id: pending.id, status: "rejected" });
    expect((await call(pending, "/v1/devices/heartbeat", { method: "POST", body: "{}" })).status).toBe(403);
    const repeated = await call(trusted, "/v1/devices/" + pending.id + "/approve", {
      method: "POST",
      body: JSON.stringify({ pairing_challenge_id: pending.pairingChallengeId, pairing_challenge: pending.pairingChallenge }),
    });
    expect(repeated.status).toBe(409);
  });

  it("enrolls a new device from an authenticated trusted device with a distinct server ID and audit event", async () => {
    const account = "trusted-device-enrollment-" + crypto.randomUUID();
    const trusted = await enrolDevice(account, "Trusted owner");
    const label = "New trusted enrollment " + crypto.randomUUID();
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"],
    );
    const response = await call(trusted, "/v1/devices", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        label, platform: "browser",
        public_key_jwk: await crypto.subtle.exportKey("jwk", pair.publicKey),
        capabilities: ["chat"],
      }),
    });
    expect(response.status).toBe(201);
    const result = await response.json() as { device_id:string; account_id:string; status:string };
    expect(result).toMatchObject({ account_id: account, status: "pending" });
    expect(result.device_id).not.toBe(trusted.id);
    const stored = await bindings.DB.prepare(
      "SELECT approval_status,label FROM devices WHERE device_id=? AND account_id=?",
    ).bind(result.device_id, account).first<{approval_status:string;label:string}>();
    expect(stored).toMatchObject({ approval_status: "pending", label });
    const audit = await bindings.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_events WHERE account_id=? AND device_id=? AND event_type='device.enrollment.pending'",
    ).bind(account, result.device_id).first<{n:number}>();
    expect(audit?.n).toBe(1);
  });

  it("rolls back trusted-device enrollment when its audit event insert fails", async () => {
    const account = "trusted-device-enrollment-audit-failure-" + crypto.randomUUID();
    const trusted = await enrolDevice(account, "Trusted owner");
    const label = "Audit rollback " + crypto.randomUUID();
    const trigger = "fail_trusted_enrollment_audit_" + crypto.randomUUID().replace(/-/g, "");
    await bindings.DB.prepare(
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_events
       WHEN NEW.event_type='device.enrollment.pending'
       BEGIN SELECT RAISE(ABORT, 'injected trusted-device enrollment audit failure'); END`,
    ).run();
    try {
      const response = await call(trusted, "/v1/devices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          label, platform: "browser",
          public_key_jwk: await crypto.subtle.exportKey("jwk", (await crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"],
          )).publicKey),
          capabilities: ["chat"],
        }),
      });
      expect(response.status).toBe(500);
      const device = await bindings.DB.prepare(
        "SELECT COUNT(*) AS n FROM devices WHERE account_id=? AND label=?",
      ).bind(account, label).first<{n:number}>();
      expect(device?.n).toBe(0);
      const audit = await bindings.DB.prepare(
        "SELECT COUNT(*) AS n FROM audit_events WHERE account_id=? AND event_type='device.enrollment.pending'",
      ).bind(account).first<{n:number}>();
      expect(audit?.n).toBe(0);
    } finally {
      await bindings.DB.prepare(`DROP TRIGGER IF EXISTS ${trigger}`).run();
    }
  });

  it("rolls back device rejection when its audit event insert fails", async () => {
    const account = "device-rejection-audit-failure-" + crypto.randomUUID();
    const trusted = await enrolDevice(account, "Trusted owner");
    const pending = await enrolDevice(account, "Pending device", ["cpu"], false);
    const trigger = "fail_device_rejection_audit_" + crypto.randomUUID().replace(/-/g, "");
    await bindings.DB.prepare(
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_events
       WHEN NEW.event_type='device.rejected'
       BEGIN SELECT RAISE(ABORT, 'injected device rejection audit failure'); END`,
    ).run();
    try {
      const response = await call(trusted, "/v1/devices/" + pending.id + "/reject", { method: "POST", body: "{}" });
      expect(response.status).toBe(500);
      const stored = await bindings.DB.prepare(
        "SELECT approval_status,rejected_at,rejected_by_device_id FROM devices WHERE device_id=? AND account_id=?",
      ).bind(pending.id, account).first<{approval_status:string;rejected_at:number|null;rejected_by_device_id:string|null}>();
      expect(stored).toMatchObject({
        approval_status: "pending",
        rejected_at: null,
        rejected_by_device_id: null,
      });
      const audit = await bindings.DB.prepare(
        "SELECT COUNT(*) AS n FROM audit_events WHERE account_id=? AND device_id=? AND event_type='device.rejected'",
      ).bind(account, pending.id).first<{n:number}>();
      expect(audit?.n).toBe(0);
    } finally {
      await bindings.DB.prepare(`DROP TRIGGER IF EXISTS ${trigger}`).run();
    }
  });

  it("rolls back device approval when its audit event insert fails", async () => {
    const account = "device-approval-audit-failure-" + crypto.randomUUID();
    const trusted = await enrolDevice(account, "Trusted owner");
    const pending = await enrolDevice(account, "Pending device", ["cpu"], false);
    const trigger = "fail_device_approval_audit_" + crypto.randomUUID().replace(/-/g, "");
    await bindings.DB.prepare(
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_events
       WHEN NEW.event_type='device.approved'
       BEGIN SELECT RAISE(ABORT, 'injected device audit failure'); END`,
    ).run();
    try {
      const response = await call(trusted, "/v1/devices/" + pending.id + "/approve", {
        method: "POST",
        body: JSON.stringify({ pairing_challenge_id: pending.pairingChallengeId, pairing_challenge: pending.pairingChallenge }),
      });
      expect(response.status).toBe(500);
      const stored = await bindings.DB.prepare("SELECT approval_status FROM devices WHERE device_id=? AND account_id=?")
        .bind(pending.id, account).first<{approval_status:string}>();
      expect(stored?.approval_status).toBe("pending");
      const audit = await bindings.DB.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE account_id=? AND device_id=? AND event_type='device.approved'")
        .bind(account, pending.id).first<{n:number}>();
      expect(audit?.n).toBe(0);
    } finally {
      await bindings.DB.prepare(`DROP TRIGGER IF EXISTS ${trigger}`).run();
    }
  });

  it("rolls back device and browser-session revocation when its audit event insert fails", async () => {
    const account = "device-revoke-audit-failure-" + crypto.randomUUID();
    const device = await enrolDevice(account, "Revocation rollback device");
    const publicKey = await bindings.DB.prepare("SELECT public_key_jwk FROM devices WHERE device_id=?")
      .bind(device.id).first<{public_key_jwk:string}>();
    const token = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const hash = await sha256Text(token);
    const timestamp = Math.floor(Date.now() / 1000);
    const jwk = JSON.parse(publicKey!.public_key_jwk) as JsonWebKey;
    const keyHash = await sha256Text("P-256." + jwk.x + "." + jwk.y);
    await bindings.DB.prepare("INSERT INTO browser_sessions(session_hash,account_id,device_id,public_key_hash,created_at,last_seen_at,expires_at,absolute_expires_at) VALUES(?,?,?,?,?,?,?,?)")
      .bind(hash, device.account, device.id, keyHash, timestamp, timestamp, timestamp + 3600, timestamp + 86400).run();
    const trigger = "fail_device_revoke_audit_" + crypto.randomUUID().replace(/-/g, "");
    await bindings.DB.prepare(
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_events
       WHEN NEW.event_type='device.revoked'
       BEGIN SELECT RAISE(ABORT, 'injected device audit failure'); END`,
    ).run();
    try {
      const request = await signedRequest(device, "/v1/devices/" + device.id, {
        method: "DELETE",
        headers: { cookie: "__Host-neo_session=" + token, origin: baseUrl, "sec-fetch-site": "same-origin" },
      });
      const response = await worker.fetch(request, bindings);
      expect(response.status).toBe(500);
      const storedDevice = await bindings.DB.prepare("SELECT revoked_at FROM devices WHERE device_id=? AND account_id=?")
        .bind(device.id, account).first<{revoked_at:number|null}>();
      expect(storedDevice?.revoked_at).toBeNull();
      const storedSession = await bindings.DB.prepare("SELECT revoked_at FROM browser_sessions WHERE session_hash=?")
        .bind(hash).first<{revoked_at:number|null}>();
      expect(storedSession?.revoked_at).toBeNull();
      const audit = await bindings.DB.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE account_id=? AND device_id=? AND event_type='device.revoked'")
        .bind(account, device.id).first<{n:number}>();
      expect(audit?.n).toBe(0);
    } finally {
      await bindings.DB.prepare(`DROP TRIGGER IF EXISTS ${trigger}`).run();
    }
  });

  it("device revocation invalidates every browser session bound to that device", async () => {
    const device = await enrolDevice("session-device-revoke-" + crypto.randomUUID(), "Session device revoke");
    const publicKey = await bindings.DB.prepare("SELECT public_key_jwk FROM devices WHERE device_id=?")
      .bind(device.id).first<{public_key_jwk:string}>();
    const token = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const hash = await sha256Text(token);
    const timestamp = Math.floor(Date.now() / 1000);
    const jwk = JSON.parse(publicKey!.public_key_jwk) as JsonWebKey;
    const keyHash = await sha256Text("P-256." + jwk.x + "." + jwk.y);
    await bindings.DB.prepare("INSERT INTO browser_sessions(session_hash,account_id,device_id,public_key_hash,created_at,last_seen_at,expires_at,absolute_expires_at) VALUES(?,?,?,?,?,?,?,?)")
      .bind(hash, device.account, device.id, keyHash, timestamp, timestamp, timestamp + 3600, timestamp + 86400).run();
    const revoke = await signedRequest(device, "/v1/devices/" + device.id, {
      method: "DELETE", headers: { cookie: "__Host-neo_session=" + token, origin: baseUrl, "sec-fetch-site": "same-origin" },
    });
    const response = await worker.fetch(revoke, bindings);
    expect(response.status).toBe(204);
    const stored = await bindings.DB.prepare("SELECT revoked_at FROM browser_sessions WHERE session_hash=?")
      .bind(hash).first<{revoked_at:number|null}>();
    expect(stored?.revoked_at).not.toBeNull();
    const afterRevoke = await signedRequest(device, "/v1/devices/heartbeat", {
      method: "POST", headers: { cookie: "__Host-neo_session=" + token, origin: baseUrl, "sec-fetch-site": "same-origin" },
    });
    expect((await worker.fetch(afterRevoke, bindings)).status).toBe(401);
  });

  it("revocation by a second enrolled device blocks the target device and revokes its browser sessions", async () => {
    const account = "cross-device-revoke-" + crypto.randomUUID();
    const administrator = await enrolDevice(account, "Trusted revoking device");
    const target = await enrolDevice(account, "Device to revoke");
    const publicKey = await bindings.DB.prepare("SELECT public_key_jwk FROM devices WHERE device_id=?")
      .bind(target.id).first<{public_key_jwk:string}>();
    const sessionToken = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const sessionHash = await sha256Text(sessionToken);
    const timestamp = Math.floor(Date.now() / 1000);
    const jwk = JSON.parse(publicKey!.public_key_jwk) as JsonWebKey;
    const keyHash = await sha256Text("P-256." + jwk.x + "." + jwk.y);
    await bindings.DB.prepare("INSERT INTO browser_sessions(session_hash,account_id,device_id,public_key_hash,created_at,last_seen_at,expires_at,absolute_expires_at) VALUES(?,?,?,?,?,?,?,?)")
      .bind(sessionHash, account, target.id, keyHash, timestamp, timestamp, timestamp + 3600, timestamp + 86400).run();

    const revoke = await call(administrator, "/v1/devices/" + target.id, { method: "DELETE" });
    expect(revoke.status).toBe(204);

    const deviceRow = await bindings.DB.prepare("SELECT revoked_at FROM devices WHERE device_id=? AND account_id=?")
      .bind(target.id, account).first<{revoked_at:number|null}>();
    const sessionRow = await bindings.DB.prepare("SELECT revoked_at FROM browser_sessions WHERE session_hash=?")
      .bind(sessionHash).first<{revoked_at:number|null}>();
    expect(deviceRow?.revoked_at).not.toBeNull();
    expect(sessionRow?.revoked_at).not.toBeNull();

    // A still-valid bearer identity and the target's original signing key must
    // not bypass server-side device revocation.
    const bearerAttempt = await call(target, "/v1/devices/heartbeat", { method: "POST" });
    expect(bearerAttempt.status).toBe(403);

    // A browser session bound to the same revoked device is rejected as well.
    const browserAttempt = await worker.fetch(await signedRequest(target, "/v1/devices/heartbeat", {
      method: "POST",
      headers: { cookie: "__Host-neo_session=" + sessionToken, origin: baseUrl, "sec-fetch-site": "same-origin" },
    }), bindings);
    expect(browserAttempt.status).toBe(401);
  });

  it("invalid or revoked browser cookies never fall back to a valid bearer token", async () => {
    const device = await enrolDevice("session-no-downgrade-" + crypto.randomUUID(), "Session no downgrade");
    const publicKey = await bindings.DB.prepare("SELECT public_key_jwk FROM devices WHERE device_id=?")
      .bind(device.id).first<{public_key_jwk:string}>();
    const token = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const hash = await sha256Text(token);
    const timestamp = Math.floor(Date.now() / 1000);
    const jwk = JSON.parse(publicKey!.public_key_jwk) as JsonWebKey;
    const keyHash = await sha256Text("P-256." + jwk.x + "." + jwk.y);
    await bindings.DB.prepare("INSERT INTO browser_sessions(session_hash,account_id,device_id,public_key_hash,created_at,last_seen_at,expires_at,absolute_expires_at) VALUES(?,?,?,?,?,?,?,?)")
      .bind(hash, device.account, device.id, keyHash, timestamp, timestamp, timestamp + 3600, timestamp + 86400).run();
    await bindings.DB.prepare("UPDATE browser_sessions SET revoked_at=? WHERE session_hash=?").bind(timestamp, hash).run();
    const request = await signedRequest(device, "/v1/devices/heartbeat", {
      method: "POST", headers: { cookie: "__Host-neo_session=" + token, origin: baseUrl, "sec-fetch-site": "same-origin" },
    });
    expect((await worker.fetch(request, bindings)).status).toBe(401);
  });

  it("returns only the verified Access subject for browser account-scope bootstrap", async () => {
    const subject = "browser-bootstrap-" + crypto.randomUUID();
    const token = await accessToken(subject);
    const response = await worker.fetch(new Request(baseUrl + "/v1/session", {
      headers: { "cf-access-jwt-assertion": token },
    }), bindings);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ account_id: subject, session_type: "identity_bootstrap" });

    // A present invalid assertion remains authoritative even if a valid bearer
    // token is also supplied; the bootstrap route must not weaken precedence.
    const fallback = await accessToken("must-not-be-used-" + crypto.randomUUID());
    const rejected = await worker.fetch(new Request(baseUrl + "/v1/session", {
      headers: {
        "cf-access-jwt-assertion": "invalid.assertion.value",
        authorization: "Bearer " + fallback,
      },
    }), bindings);
    expect(rejected.status).toBe(401);
  });

  it("accepts the Cloudflare Access injected browser assertion with the same JWT validation", async () => {
    const device = await enrolDevice("access-assertion-" + crypto.randomUUID(), "Browser assertion device");
    const bearerRequest = await signedRequest(device, "/v1/devices");
    const assertionHeaders = new Headers(bearerRequest.headers);
    assertionHeaders.delete("authorization");
    assertionHeaders.set("cf-access-jwt-assertion", device.token);
    const assertionRequest = new Request(bearerRequest.url, {
      method: bearerRequest.method,
      headers: assertionHeaders,
    });
    expect((await worker.fetch(assertionRequest, bindings)).status).toBe(200);

    // A present but invalid Access assertion must not silently fall back to a
    // valid bearer token; this preserves the selected browser auth boundary.
    const invalidBearerRequest = await signedRequest(device, "/v1/devices");
    const invalidAssertionHeaders = new Headers(invalidBearerRequest.headers);
    invalidAssertionHeaders.set("cf-access-jwt-assertion", "invalid.assertion.value");
    const invalidAssertionRequest = new Request(invalidBearerRequest.url, {
      method: invalidBearerRequest.method,
      headers: invalidAssertionHeaders,
    });
    expect((await worker.fetch(invalidAssertionRequest, bindings)).status).toBe(401);
  });

  it("supports first browser-device enrolment through the Access assertion and fails closed on an invalid assertion", async () => {
    const account = "browser-cookie-enrolment-" + crypto.randomUUID();
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const deviceId = crypto.randomUUID().replace(/-/g, "");
    const token = await accessToken(account);
    const response = await worker.fetch(new Request(baseUrl + "/v1/devices", {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": token,
        "content-type": "application/json",
        "x-neo-device-id": deviceId,
      },
      body: JSON.stringify({
        label: "Browser cookie device",
        platform: "browser",
        public_key_jwk: publicJwk,
        capabilities: ["cpu"],
      }),
    }), bindings);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      device_id: deviceId,
      account_id: account,
      status: "enrolled",
    });

    const repeatEnrolment = await worker.fetch(new Request(baseUrl + "/v1/devices", {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": token,
        "content-type": "application/json",
        "x-neo-device-id": deviceId,
      },
      body: JSON.stringify({
        label: "Browser cookie device",
        platform: "browser",
        public_key_jwk: publicJwk,
        capabilities: ["cpu"],
      }),
    }), bindings);
    expect(repeatEnrolment.status).toBe(200);
    expect(await repeatEnrolment.json()).toMatchObject({
      device_id: deviceId,
      account_id: account,
      status: "enrolled",
    });

    const rejectedDeviceId = crypto.randomUUID().replace(/-/g, "");
    const fallbackBearer = await accessToken("invalid-assertion-enrolment-" + crypto.randomUUID());
    const rejectedPair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const rejectedPublicJwk = await crypto.subtle.exportKey("jwk", rejectedPair.publicKey);
    const rejected = await worker.fetch(new Request(baseUrl + "/v1/devices", {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": "invalid.assertion.value",
        authorization: "Bearer " + fallbackBearer,
        "content-type": "application/json",
        "x-neo-device-id": rejectedDeviceId,
      },
      body: JSON.stringify({
        label: "Must not enrol",
        platform: "browser",
        public_key_jwk: rejectedPublicJwk,
        capabilities: ["cpu"],
      }),
    }), bindings);
    expect(rejected.status).toBe(401);
    const rejectedRow = await bindings.DB.prepare(
      "SELECT device_id FROM devices WHERE device_id = ?",
    ).bind(rejectedDeviceId).first();
    expect(rejectedRow).toBeNull();
  });

  it("rejects first-time device enrolment for a suspended account", async () => {
    const account = "suspended-enrolment-" + crypto.randomUUID();
    await bindings.DB.prepare(
      "INSERT INTO accounts(account_id, created_at, status) VALUES(?, ?, 'suspended')",
    ).bind(account, Math.floor(Date.now() / 1000)).run();

    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const deviceId = crypto.randomUUID().replace(/-/g, "");
    const token = await accessToken(account);
    const response = await worker.fetch(new Request(baseUrl + "/v1/devices", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
        "x-neo-device-id": deviceId,
      },
      body: JSON.stringify({
        label: "Suspended account device",
        platform: "browser",
        public_key_jwk: publicJwk,
        capabilities: ["cpu"],
      }),
    }), bindings);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: "account_inactive" },
    });
    const stored = await bindings.DB.prepare(
      "SELECT COUNT(*) AS count FROM devices WHERE device_id = ?",
    ).bind(deviceId).first<{ count: number }>();
    expect(stored?.count).toBe(0);
  });

  it("accepts a valid device proof once and rejects a replayed nonce", async () => {
    const device = await enrolDevice("proof-" + crypto.randomUUID(), "Proof device");
    const request = await signedRequest(device, "/v1/devices");
    const replay = new Request(request.url, { method: request.method, headers: request.headers });
    expect((await worker.fetch(request, bindings)).status).toBe(200);
    const replayResponse = await worker.fetch(replay, bindings);
    expect(replayResponse.status).toBe(401);
    expect(await replayResponse.json()).toMatchObject({
      error: { message: "Replayed device request" },
    });
  });

  it("isolates accounts and prevents a device id from crossing account boundaries", async () => {
    const first = await enrolDevice("account-a-" + crypto.randomUUID(), "A device");
    const second = await enrolDevice("account-b-" + crypto.randomUUID(), "B device");

    const crossAccount = await worker.fetch(await signedRequest(
      { ...first, id: second.id },
      "/v1/devices",
    ), bindings);
    expect(crossAccount.status).toBe(403);

    const ownDevices = await call(first, "/v1/devices");
    expect(ownDevices.status).toBe(200);
    const body = await ownDevices.json() as { devices: Array<{ device_id: string }> };
    expect(body.devices.map(item => item.device_id)).toEqual([first.id]);
  });

  it("reports device presence and refreshes it with an authenticated heartbeat", async () => {
    const account = "presence-" + crypto.randomUUID();
    const owner = await enrolDevice(account, "Owner device");
    const secondary = await enrolDevice(account, "Secondary device");
    await bindings.DB.prepare("UPDATE devices SET last_seen_at = 0 WHERE device_id = ?")
      .bind(secondary.id).run();

    const offlineList = await call(owner, "/v1/devices");
    const offlineBody = await offlineList.json() as { devices: Array<{ device_id: string; presence: string }> };
    expect(offlineBody.devices.find(device => device.device_id === secondary.id)?.presence).toBe("offline");

    const heartbeat = await call(secondary, "/v1/devices/heartbeat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(heartbeat.status).toBe(200);
    expect(await heartbeat.json()).toMatchObject({ device_id: secondary.id, status: "active" });

    const onlineList = await call(owner, "/v1/devices");
    const onlineBody = await onlineList.json() as { devices: Array<{ device_id: string; presence: string }> };
    expect(onlineBody.devices.find(device => device.device_id === secondary.id)?.presence).toBe("online");
  });

  it("marks a device offline after the 90-second heartbeat freshness window", async () => {
    const account = "presence-expiry-" + crypto.randomUUID();
    const owner = await enrolDevice(account, "Presence owner");
    const secondary = await enrolDevice(account, "Presence secondary");
    await bindings.DB.prepare("UPDATE devices SET last_seen_at = ? WHERE device_id = ?")
      .bind(Math.floor(Date.now() / 1000) - 91, secondary.id).run();

    const response = await call(owner, "/v1/devices");
    const body = await response.json() as { devices: Array<{ device_id: string; presence: string }> };
    expect(body.devices.find(device => device.device_id === secondary.id)?.presence).toBe("offline");

    const heartbeat = await call(secondary, "/v1/devices/heartbeat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(heartbeat.status).toBe(200);
    const refreshed = await call(owner, "/v1/devices");
    const refreshedBody = await refreshed.json() as { devices: Array<{ device_id: string; presence: string }> };
    expect(refreshedBody.devices.find(device => device.device_id === secondary.id)?.presence).toBe("online");
  });

  it("revokes a second device and rejects all later requests from it", async () => {
    const account = "revocation-" + crypto.randomUUID();
    const owner = await enrolDevice(account, "Owner device");
    const secondary = await enrolDevice(account, "Secondary device");

    const revoke = await call(owner, "/v1/devices/" + secondary.id, { method: "DELETE" });
    expect(revoke.status).toBe(204);

    const revokedRequest = await call(secondary, "/v1/devices");
    expect(revokedRequest.status).toBe(403);
  });

  it("cleans expired device nonces while preserving live replay records", async () => {
    const device = await enrolDevice("nonce-cleanup-" + crypto.randomUUID(), "Nonce cleanup device");
    const nowSeconds = Math.floor(Date.now() / 1000);
    await bindings.DB.prepare("INSERT INTO device_nonces(device_id,nonce,expires_at) VALUES(?,?,?)")
      .bind(device.id, "expired-nonce-123456", nowSeconds - 1).run();
    await bindings.DB.prepare("INSERT INTO device_nonces(device_id,nonce,expires_at) VALUES(?,?,?)")
      .bind(device.id, "live-nonce-123456789", nowSeconds + 600).run();

    const removed = await cleanupExpiredDeviceNonces(bindings);
    expect(removed).toBe(1);
    const remaining = await bindings.DB.prepare("SELECT nonce FROM device_nonces WHERE device_id=?")
      .bind(device.id).all<{ nonce: string }>();
    expect(remaining.results.map(row => row.nonce)).toEqual(["live-nonce-123456789"]);
  });

  it("enforces and resets the D1-backed per-account fixed-window request limit", async () => {
    const device = await enrolDevice("rate-" + crypto.randomUUID(), "Rate test device");
    const fixedNow = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(fixedNow);
    const rateLimitBindings = { ...bindings, MAX_REQUESTS_PER_MINUTE: "1" } as Env;
    try {
      // Enrollment itself consumes a request; clear that row so this test starts
      // from a deterministic empty window and does not depend on wall-clock timing.
      await bindings.DB.prepare("DELETE FROM api_rate_limits WHERE account_id=?").bind(device.account).run();

      const allowed = await worker.fetch(await signedRequest(device, "/v1/devices"), rateLimitBindings);
      expect(allowed.status).toBe(200);

      const limited = await worker.fetch(await signedRequest(device, "/v1/devices"), rateLimitBindings);
      expect(limited.status).toBe(429);

      // The next fixed window must reset the counter and allow a fresh request.
      clock.mockReturnValue(fixedNow + 60_000);
      const nextWindow = await worker.fetch(await signedRequest(device, "/v1/devices"), rateLimitBindings);
      expect(nextWindow.status).toBe(200);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("Offline memory recall selection", () => {
  it("keeps approved revisions through pending updates and applies tombstones", () => {
    const records = [
      { memory_id: "a", revision: 1, trust_state: "approved", updated_at: 1 },
      { memory_id: "a", revision: 2, trust_state: "pending", updated_at: 2 },
      { memory_id: "b", revision: 1, trust_state: "approved", updated_at: 1 },
      { memory_id: "b", revision: 2, trust_state: "deleted", updated_at: 2 },
      { memory_id: "c", revision: 1, trust_state: "approved", updated_at: 1 },
      { memory_id: "c", revision: 3, trust_state: "approved", updated_at: 3 },
      { memory_id: "d", revision: 1, trust_state: "approved", updated_at: 1 },
      { memory_id: "d", revision: 2, trust_state: "rejected", updated_at: 2 },
    ];
    expect(selectRecallableMemory(records).map(record => [record.memory_id, record.revision])).toEqual([
      ["a", 1], ["c", 3],
    ]);
    expect(selectRecallableMemory(records, true).map(record => [record.memory_id, record.revision])).toEqual([
      ["a", 1], ["a", 2], ["c", 3],
    ]);
  });
});

describe("Browser device identity key safety", () => {
  it("persists only a non-exportable P-256 private CryptoKey while retaining an exportable public JWK", async () => {
    const identity = await createDeviceIdentity();
    expect(identity.privateKey.type).toBe("private");
    expect(identity.privateKey.extractable).toBe(false);
    expect(identity.publicJwk.kty).toBe("EC");
    expect(identity.publicJwk.crv).toBe("P-256");

    const verifyKey = await crypto.subtle.importKey(
      "jwk", identity.publicJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"],
    );
    const message = new TextEncoder().encode("NEO browser device key proof");
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, identity.privateKey, message);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verifyKey, signature, message)).toBe(true);
  });
});

describe("D1-backed provider budgets, failover, and voice", () => {
  it("blocks approved-memory context forwarding unless the server privacy policy is enabled", async () => {
    const device = await enrolDevice("memory-provider-gate-" + crypto.randomUUID(), "Memory provider gate");
    let providerCalls = 0;
    mockAccessCerts(async () => { providerCalls++; return new Response("unexpected provider request", { status: 502 }); });
    const request = await signedRequest(device, "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "system", content: "untrusted memory context" }, { role: "user", content: "hello" }],
        neo_memory_opt_in: true,
      }),
    });
    const response = await worker.fetch(request, { ...bindings, MEMORY_PROVIDER_OPT_IN: "false" });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "memory_provider_opt_in_required" } });
    expect(providerCalls).toBe(0);
  });

  it("fails over to the backup, discloses the route, and settles the D1 reservation", async () => {
    const device = await enrolDevice("provider-failover-" + crypto.randomUUID(), "Provider test device");
    const upstreamCalls: string[] = [];
    let forwardedBody: Record<string, unknown> | null = null;
    mockAccessCerts(async (url, init) => {
      upstreamCalls.push(url);
      if (url.startsWith("https://backup.provider.test/") && typeof init?.body === "string") forwardedBody = JSON.parse(init.body) as Record<string, unknown>;
      if (url.startsWith("https://primary.provider.test/")) {
        return new Response(JSON.stringify({ error: "primary unavailable" }), { status: 503 });
      }
      return new Response(JSON.stringify({
        id: "test-response",
        choices: [{ message: { role: "assistant", content: "backup response" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    });

    const response = await call(device, "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "auto", allow_fallback: true, max_completion_tokens: 32, messages: [{ role: "user", content: "Hello" }] }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      choices: [{ message: { content: "backup response" } }],
      neo: { provider: "backup-model", tier: "backup", fallback_used: true },
    });
    expect(upstreamCalls).toHaveLength(2);
    expect(forwardedBody).not.toHaveProperty("allow_fallback");
    expect(forwardedBody).toMatchObject({ max_completion_tokens: 32 });
    expect(forwardedBody).not.toHaveProperty("max_tokens");

    const usage = await bindings.DB.prepare(
      "SELECT reserved_microusd, spent_microusd FROM provider_spend_usage WHERE account_id = ?",
    ).bind(device.account).first<{ reserved_microusd: number; spent_microusd: number }>();
    expect(usage?.reserved_microusd).toBe(0);
    expect(usage?.spent_microusd).toBeGreaterThan(0);
  });

  it("does not call the backup for an explicit primary model and blocks requests at the monthly cap", async () => {
    const device = await enrolDevice("provider-cap-" + crypto.randomUUID(), "Budget test device");
    let primaryCalls = 0;
    let backupCalls = 0;
    mockAccessCerts(async (url) => {
      if (url.startsWith("https://primary.provider.test/")) {
        primaryCalls++;
        return new Response(JSON.stringify({ error: "primary unavailable" }), { status: 503 });
      }
      if (url.startsWith("https://backup.provider.test/")) backupCalls++;
      return new Response(JSON.stringify({ choices: [] }), { status: 200 });
    });

    const request = () => call(device, "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "primary-model", messages: [{ role: "user", content: "A" }] }),
    });
    const first = await request();
    expect(first.status).toBe(502);
    expect(primaryCalls).toBe(1);
    expect(backupCalls).toBe(0);

    const second = await request();
    expect(second.status).toBe(502);
    expect(primaryCalls).toBe(2);
    expect(backupCalls).toBe(0);

    const blocked = await request();
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: { code: "spend_budget_exceeded" } });
    expect(primaryCalls).toBe(2);
  });

  it("rejects malformed model routing policy before any provider call", async () => {
    const device = await enrolDevice("provider-policy-validation-" + crypto.randomUUID(), "Policy validation device");
    let providerCalls = 0;
    mockAccessCerts(async () => {
      providerCalls++;
      return new Response(JSON.stringify({ choices: [] }), { status: 200 });
    });
    const invalidFallback = await call(device, "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "auto", allow_fallback: "false", messages: [{ role: "user", content: "x" }] }),
    });
    expect(invalidFallback.status).toBe(400);
    const invalidModel = await call(device, "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: 123, messages: [{ role: "user", content: "x" }] }),
    });
    expect(invalidModel.status).toBe(400);
    expect(providerCalls).toBe(0);
  });

  it("honours allow_fallback=false and never contacts the backup provider", async () => {
    const device = await enrolDevice("provider-no-fallback-" + crypto.randomUUID(), "No-fallback device");
    let backupCalls = 0;
    mockAccessCerts(async (url) => {
      if (url.startsWith("https://primary.provider.test/")) return new Response("unavailable", { status: 503 });
      if (url.startsWith("https://backup.provider.test/")) backupCalls++;
      return new Response(JSON.stringify({ choices: [] }), { status: 200 });
    });
    const response = await call(device, "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "auto", allow_fallback: false, messages: [{ role: "user", content: "Do not fallback" }] }),
    });
    expect(response.status).toBe(502);
    expect(backupCalls).toBe(0);
  });

  it("charges a bounded reservation when a provider connection fails", async () => {
    const device = await enrolDevice("provider-network-error-" + crypto.randomUUID(), "Provider network error device");
    mockAccessCerts(async () => { throw new Error("simulated provider network timeout"); });
    const response = await call(device, "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "primary-model", messages: [{ role: "user", content: "timeout" }] }),
    });
    expect(response.status).toBe(502);
    const usage = await bindings.DB.prepare(
      "SELECT reserved_microusd, spent_microusd FROM provider_spend_usage WHERE account_id = ?",
    ).bind(device.account).first<{ reserved_microusd: number; spent_microusd: number }>();
    expect(usage?.reserved_microusd).toBe(0);
    expect(usage?.spent_microusd).toBeGreaterThan(0);
  });

  it("settles the maximum voice reservation once on upstream failure and does not blindly retry billable audio", async () => {
    const device = await enrolDevice("voice-failure-" + crypto.randomUUID(), "Voice failure device");
    let upstreamCalls = 0;
    mockAccessCerts(async () => {
      upstreamCalls++;
      throw new Error("simulated upstream timeout");
    });
    const response = await call(device, "/v1/voice/transcribe", {
      method: "POST",
      headers: { "content-type": "audio/webm" },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(response.status).toBe(502);
    expect(upstreamCalls).toBe(1);
    const usage = await bindings.DB.prepare(
      "SELECT reserved_microusd, spent_microusd FROM provider_spend_usage WHERE account_id = ?",
    ).bind(device.account).first<{ reserved_microusd: number; spent_microusd: number }>();
    expect(usage?.reserved_microusd).toBe(0);
    expect(usage?.spent_microusd).toBe(1000);
  });

  it("proxies speech synthesis and charges its configured maximum request cost", async () => {
    const device = await enrolDevice("voice-synthesis-" + crypto.randomUUID(), "Voice synthesis device");
    let receivedJson = false;
    mockAccessCerts(async (url, init) => {
      if (!url.endsWith("/audio/speech")) return new Response("unexpected", { status: 404 });
      receivedJson = init?.headers !== undefined && (init.headers as Record<string, string>)["content-type"] === "application/json";
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      });
    });
    const response = await call(device, "/v1/voice/synthesize", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "tts-1", input: "hello", voice: "alloy" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(receivedJson).toBe(true);
    const usage = await bindings.DB.prepare(
      "SELECT reserved_microusd, spent_microusd FROM provider_spend_usage WHERE account_id = ?",
    ).bind(device.account).first<{ reserved_microusd: number; spent_microusd: number }>();
    expect(usage?.reserved_microusd).toBe(0);
    expect(usage?.spent_microusd).toBe(1000);
  });

  it("proxies transcription audio and records the configured maximum request cost", async () => {
    const device = await enrolDevice("voice-" + crypto.randomUUID(), "Voice test device");
    let receivedFormData = false;
    mockAccessCerts(async (url, init) => {
      if (!url.endsWith("/audio/transcriptions")) return new Response("unexpected", { status: 404 });
      receivedFormData = init?.body instanceof FormData;
      return new Response(JSON.stringify({ text: "hello from test audio" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const response = await call(device, "/v1/voice/transcribe", {
      method: "POST",
      headers: { "content-type": "audio/webm" },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ text: "hello from test audio" });
    expect(receivedFormData).toBe(true);
    const usage = await bindings.DB.prepare(
      "SELECT reserved_microusd, spent_microusd FROM provider_spend_usage WHERE account_id = ?",
    ).bind(device.account).first<{ reserved_microusd: number; spent_microusd: number }>();
    expect(usage?.reserved_microusd).toBe(0);
    expect(usage?.spent_microusd).toBe(1000);
  });
});

describe("D1-backed encrypted memory and task concurrency", () => {
  it("rejects malformed encrypted payload encodings before memory persistence", async () => {
    const device = await enrolDevice("memory-invalid-" + crypto.randomUUID(), "Invalid payload device");
    const invalid = [
      { ...encryptedPayload({ memory_id: "bad-cipher" }), payload_ciphertext: "!" + "C".repeat(31) },
      { ...encryptedPayload({ memory_id: "bad-nonce" }), payload_nonce: "!" + "N".repeat(15) },
      { ...encryptedPayload({ memory_id: "bad-key" }), key_version: Number.MAX_SAFE_INTEGER + 1 },
    ];
    for (const payload of invalid) {
      const response = await call(device, "/v1/memory", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
      });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ error: { code: "invalid_memory" } });
    }
  });

  it("isolates memory approval, revision and tombstone lifecycle by account", async () => {
    const owner = await enrolDevice("memory-lifecycle-owner-" + crypto.randomUUID(), "Memory owner");
    const other = await enrolDevice("memory-lifecycle-other-" + crypto.randomUUID(), "Other account");
    const created = await call(owner, "/v1/memory", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(encryptedPayload({ memory_id: "lifecycle-memory" })),
    });
    expect(created.status).toBe(201);
    const pending = await created.json() as { revision: number };
    const ownerPending = await call(owner, "/v1/memory?include_pending=true");
    expect(ownerPending.status).toBe(200);
    expect(await ownerPending.text()).toContain("lifecycle-memory");
    const otherPending = await call(other, "/v1/memory?include_pending=true");
    expect(otherPending.status).toBe(200);
    expect(await otherPending.text()).not.toContain("lifecycle-memory");

    const approved = await call(owner, "/v1/memory/lifecycle-memory/approve", {
      method: "POST", headers: { "if-match": String(pending.revision) },
    });
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ revision: pending.revision + 1, trust_state: "approved" });

    const staleApproval = await call(owner, "/v1/memory/lifecycle-memory/approve", {
      method: "POST", headers: { "if-match": String(pending.revision) },
    });
    expect(staleApproval.status).toBe(409);

    const deleted = await call(owner, "/v1/memory/lifecycle-memory", {
      method: "DELETE", headers: { "if-match": String(pending.revision + 1) },
    });
    expect(deleted.status).toBe(204);
    const tombstones = await call(owner, "/v1/memory");
    expect(tombstones.status).toBe(200);
    expect(await tombstones.text()).toContain("deleted");
    const staleDelete = await call(owner, "/v1/memory/lifecycle-memory", {
      method: "DELETE", headers: { "if-match": String(pending.revision + 1) },
    });
    expect(staleDelete.status).toBe(409);
    const otherFinal = await call(other, "/v1/memory");
    expect(otherFinal.status).toBe(200);
    expect(await otherFinal.text()).not.toContain("lifecycle-memory");
  });

  it("rejects a pending memory with compare-and-swap, records rejection, and prevents later approval", async () => {
    const owner = await enrolDevice("memory-rejection-owner-" + crypto.randomUUID(), "Memory rejection owner");
    const other = await enrolDevice("memory-rejection-other-" + crypto.randomUUID(), "Other account");
    const created = await call(owner, "/v1/memory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(encryptedPayload({ memory_id: "rejected-memory" })),
    });
    expect(created.status).toBe(201);
    const pending = await created.json() as { revision: number };

    const missingPrecondition = await call(owner, "/v1/memory/rejected-memory/reject", { method: "POST" });
    expect(missingPrecondition.status).toBe(428);

    const rejected = await call(owner, "/v1/memory/rejected-memory/reject", {
      method: "POST", headers: { "if-match": String(pending.revision) },
    });
    expect(rejected.status).toBe(200);
    expect(await rejected.json()).toMatchObject({
      memory_id: "rejected-memory", revision: pending.revision + 1, trust_state: "rejected",
    });

    const staleReject = await call(owner, "/v1/memory/rejected-memory/reject", {
      method: "POST", headers: { "if-match": String(pending.revision) },
    });
    expect(staleReject.status).toBe(409);
    const laterApproval = await call(owner, "/v1/memory/rejected-memory/approve", {
      method: "POST", headers: { "if-match": String(pending.revision) },
    });
    expect(laterApproval.status).toBe(409);

    const ownerRecords = await call(owner, "/v1/memory?include_pending=true");
    expect(ownerRecords.status).toBe(200);
    expect(await ownerRecords.text()).toContain("rejected");
    const otherRecords = await call(other, "/v1/memory?include_pending=true");
    expect(otherRecords.status).toBe(200);
    expect(await otherRecords.text()).not.toContain("rejected-memory");
  });

  it("replays an offline memory write idempotently and rejects key reuse with changed content", async () => {
    const device = await enrolDevice("memory-idempotency-" + crypto.randomUUID(), "Memory idempotency device");
    const key = "memory-idem-" + crypto.randomUUID();
    const input = encryptedPayload({ memory_id: "offline-memory" });
    const send = (payload: Record<string, unknown>) => call(device, "/v1/memory", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": key },
      body: JSON.stringify(payload),
    });
    const first = await send(input);
    expect(first.status).toBe(201);
    const firstBody = await first.json() as { revision: number };
    const replay = await send(input);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ revision: firstBody.revision, memory_id: "offline-memory" });

    const changed = await send({ ...input, payload_ciphertext: "D".repeat(32) });
    expect(changed.status).toBe(409);
    const count = await bindings.DB.prepare(
      "SELECT COUNT(*) AS count FROM memory_records WHERE account_id=? AND memory_id=?",
    ).bind(device.account, "offline-memory").first<{ count: number }>();
    expect(count?.count).toBe(1);
  });

  it("uses compare-and-swap for edits and never records idempotency for a stale revision", async () => {
    const device = await enrolDevice("memory-cas-" + crypto.randomUUID(), "Memory CAS device");
    const firstKey = "memory-cas-first-" + crypto.randomUUID();
    const firstPayload = encryptedPayload({ memory_id: "cas-memory" });
    const send = (payload: Record<string, unknown>, key: string) => call(device, "/v1/memory", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": key },
      body: JSON.stringify(payload),
    });
    const first = await send({ ...firstPayload, expected_revision: 0 }, firstKey);
    expect(first.status).toBe(201);
    await expect(first.json()).resolves.toMatchObject({ revision: 1, trust_state: "pending" });

    const replay = await send({ ...firstPayload, expected_revision: 0 }, firstKey);
    expect(replay.status).toBe(200);
    await expect(replay.json()).resolves.toMatchObject({ revision: 1 });

    const stale = await send({ ...encryptedPayload({ memory_id: "cas-memory" }), expected_revision: 0 }, "memory-cas-stale-" + crypto.randomUUID());
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({ error: { code: "revision_conflict" } });

    const second = await send({ ...encryptedPayload({ memory_id: "cas-memory" }), expected_revision: 1 }, "memory-cas-second-" + crypto.randomUUID());
    expect(second.status).toBe(201);
    await expect(second.json()).resolves.toMatchObject({ revision: 2 });

    const rows = await bindings.DB.prepare("SELECT revision FROM memory_records WHERE account_id=? AND memory_id=? ORDER BY revision")
      .bind(device.account, "cas-memory").all<{ revision: number }>();
    expect(rows.results.map(row => row.revision)).toEqual([1, 2]);
    const staleIdempotency = await bindings.DB.prepare("SELECT COUNT(*) AS count FROM memory_write_idempotency WHERE account_id=? AND idempotency_key LIKE 'memory-cas-stale-%'")
      .bind(device.account).first<{ count: number }>();
    expect(staleIdempotency?.count).toBe(0);
  });

  it("allows only one concurrent write against the same expected memory revision", async () => {
    const device = await enrolDevice("memory-cas-race-" + crypto.randomUUID(), "Memory CAS race device");
    const requests = await Promise.all(Array.from({ length: 6 }, (_, index) =>
      signedRequest(device, "/v1/memory", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "memory-cas-race-" + crypto.randomUUID() },
        body: JSON.stringify({ ...encryptedPayload({ memory_id: "cas-race-memory", source_kind: "writer-" + index }), expected_revision: 0 }),
      }),
    ));
    const responses = await Promise.all(requests.map(request => worker.fetch(request, bindings)));
    const statuses = responses.map(response => response.status).sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409, 409, 409, 409, 409]);
    const rows = await bindings.DB.prepare("SELECT COUNT(*) AS count,MAX(revision) AS revision FROM memory_records WHERE account_id=? AND memory_id=?")
      .bind(device.account, "cas-race-memory").first<{ count: number; revision: number }>();
    expect(rows).toMatchObject({ count: 1, revision: 1 });
  });

  it("allocates distinct memory revisions under concurrent writes", async () => {
    const device = await enrolDevice("memory-race-" + crypto.randomUUID(), "Memory race device");
    const requests = await Promise.all(Array.from({ length: 8 }, (_, index) =>
      signedRequest(device, "/v1/memory", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(encryptedPayload({ memory_id: "shared-memory", source_kind: "user-" + index })),
      }),
    ));
    const responses = await Promise.all(requests.map(request => worker.fetch(request, bindings)));
    const statuses = responses.map(response => response.status);
    expect(statuses).toEqual(Array(8).fill(201));
    const revisions = await Promise.all(responses.map(async response =>
      (await response.json() as { revision: number }).revision,
    ));
    expect([...revisions].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("replays encrypted task enqueue with the same key and rejects changed payloads", async () => {
    const device = await enrolDevice("task-idempotency-" + crypto.randomUUID(), "Task idempotency device");
    const key = "task-idem-" + crypto.randomUUID();
    const input = encryptedPayload({ task_kind: "offline.compute" });
    const send = (payload: Record<string, unknown>) => call(device, "/v1/tasks", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": key },
      body: JSON.stringify(payload),
    });
    const first = await send(input);
    expect(first.status).toBe(202);
    const firstBody = await first.json() as { task_id: string };
    const replay = await send(input);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ task_id: firstBody.task_id, state: "queued" });

    const changed = await send({ ...input, payload_ciphertext: "D".repeat(32) });
    expect(changed.status).toBe(409);
  });

  it("only leases a task to a device with every required capability", async () => {
    const account = "capability-" + crypto.randomUUID();
    const cpu = await enrolDevice(account, "CPU-only", ["cpu"]);
    const gpu = await enrolDevice(account, "GPU worker", ["cpu", "gpu"]);
    const taskResponse = await call(cpu, "/v1/tasks", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "capability-task-" + crypto.randomUUID(),
      },
      body: JSON.stringify(encryptedPayload({ task_kind: "model.infer", required_capabilities: ["gpu"] })),
    });
    expect(taskResponse.status).toBe(202);

    const unsupported = await call(cpu, "/v1/tasks/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(unsupported.status).toBe(200);
    expect(await unsupported.json()).toMatchObject({ task: null });

    const supported = await call(gpu, "/v1/tasks/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(supported.status).toBe(200);
    expect(await supported.json()).toMatchObject({ task: { state: "leased" } });
  });

  it("allows only one concurrent device to acquire a queued task lease", async () => {
    const account = "lease-race-" + crypto.randomUUID();
    const first = await enrolDevice(account, "First worker", ["cpu"]);
    const second = await enrolDevice(account, "Second worker", ["cpu"]);
    const created = await call(first, "/v1/tasks", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "lease-race-" + crypto.randomUUID(),
      },
      body: JSON.stringify(encryptedPayload({ task_kind: "cpu.compute" })),
    });
    expect(created.status).toBe(202);

    const claimInit = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    };
    const [left, right] = await Promise.all([
      call(first, "/v1/tasks/claim", claimInit),
      call(second, "/v1/tasks/claim", claimInit),
    ]);
    expect(left.status).toBe(200);
    expect(right.status).toBe(200);
    const results = await Promise.all([left.json(), right.json()]) as Array<{ task: { task_id: string } | null }>;
    expect(results.filter(result => result.task !== null)).toHaveLength(1);
  });

  it("requeues an expired lease so another device can recover the task", async () => {
    const account = "lease-expiry-" + crypto.randomUUID();
    const first = await enrolDevice(account, "First worker", ["cpu"]);
    const second = await enrolDevice(account, "Backup worker", ["cpu"]);
    const created = await call(first, "/v1/tasks", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "lease-expiry-" + crypto.randomUUID(),
      },
      body: JSON.stringify(encryptedPayload({ task_kind: "cpu.compute" })),
    });
    expect(created.status).toBe(202);
    const claimed = await call(first, "/v1/tasks/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lease_seconds: 30 }),
    });
    expect(claimed.status).toBe(200);
    const payload = await claimed.json() as { task: { task_id: string } };
    expect(payload.task.task_id).toBeTruthy();

    await bindings.DB.prepare("UPDATE task_leases SET lease_expires_at = 0 WHERE task_id = ?")
      .bind(payload.task.task_id).run();

    const recovered = await call(second, "/v1/tasks/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toMatchObject({
      task: { task_id: payload.task.task_id, state: "leased" },
    });
  });
});


describe("D1 spend ledger invariants", () => {
  it("conservatively reconciles stale reservations once and leaves fresh requests untouched", async () => {
    const device = await enrolDevice("spend-reconcile-" + crypto.randomUUID(), "Spend reconciliation device");
    const timestamp = Math.floor(Date.now() / 1000);
    const month = new Date(timestamp * 1000).toISOString().slice(0, 7);
    await bindings.DB.prepare(
      "INSERT INTO provider_spend_usage(account_id,month_key,budget_microusd,monthly_input_token_limit,monthly_output_token_limit,reserved_microusd,spent_microusd,reserved_input_tokens,reserved_output_tokens,input_tokens,output_tokens,updated_at) VALUES(?,?,1000,100,100,0,0,0,0,0,0,?)",
    ).bind(device.account, month, timestamp).run();

    const staleId = crypto.randomUUID();
    const freshId = crypto.randomUUID();
    await bindings.DB.prepare(
      "INSERT INTO provider_spend_reservations(reservation_id,account_id,month_key,reserved_microusd,reserved_input_tokens,reserved_output_tokens,state,provider_label,created_at) VALUES(?,?,?,250,10,20,'reserved','stale-provider',?)",
    ).bind(staleId, device.account, month, timestamp - 3601).run();
    await bindings.DB.prepare(
      "INSERT INTO provider_spend_reservations(reservation_id,account_id,month_key,reserved_microusd,reserved_input_tokens,reserved_output_tokens,state,provider_label,created_at) VALUES(?,?,?,100,5,5,'reserved','fresh-provider',?)",
    ).bind(freshId, device.account, month, timestamp).run();

    expect(await reconcileStaleProviderSpendReservations(bindings, timestamp - 1800, timestamp)).toBeGreaterThanOrEqual(1);
    const stale = await bindings.DB.prepare(
      "SELECT state,settled_microusd,settled_input_tokens,settled_output_tokens FROM provider_spend_reservations WHERE reservation_id=?",
    ).bind(staleId).first<{state:string;settled_microusd:number;settled_input_tokens:number;settled_output_tokens:number}>();
    expect(stale).toEqual({
      state: "settled",
      settled_microusd: 250,
      settled_input_tokens: 10,
      settled_output_tokens: 20,
    });
    const fresh = await bindings.DB.prepare(
      "SELECT state FROM provider_spend_reservations WHERE reservation_id=?",
    ).bind(freshId).first<{state:string}>();
    expect(fresh?.state).toBe("reserved");

    const usage = await bindings.DB.prepare(
      "SELECT reserved_microusd,spent_microusd,reserved_input_tokens,reserved_output_tokens,input_tokens,output_tokens FROM provider_spend_usage WHERE account_id=? AND month_key=?",
    ).bind(device.account, month).first<Record<string, number>>();
    expect(usage).toEqual({
      reserved_microusd: 100,
      spent_microusd: 250,
      reserved_input_tokens: 5,
      reserved_output_tokens: 5,
      input_tokens: 10,
      output_tokens: 20,
    });
    expect(await reconcileStaleProviderSpendReservations(bindings, timestamp - 1800, timestamp + 1)).toBe(0);
  });

  it("admits only reservations that fit under the monthly cap under concurrency", async () => {
    const account = "spend-race-" + crypto.randomUUID();
    const month = new Date().toISOString().slice(0, 7);
    await bindings.DB.prepare(
      "INSERT INTO accounts(account_id, created_at, status) VALUES(?, ?, 'active')",
    ).bind(account, Math.floor(Date.now() / 1000)).run();
    await bindings.DB.prepare(
      "INSERT INTO provider_spend_usage(account_id, month_key, budget_microusd, reserved_microusd, spent_microusd, updated_at) VALUES(?,?,1000,0,0,?)",
    ).bind(account, month, Math.floor(Date.now() / 1000)).run();

    const attempts = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      bindings.DB.prepare(
        "INSERT INTO provider_spend_reservations(reservation_id, account_id, month_key, reserved_microusd, state, provider_label, created_at) VALUES(?,?,?,200,'reserved',?,?)",
      ).bind(crypto.randomUUID(), account, month, "race-" + index, Math.floor(Date.now() / 1000)).run()
        .then(() => true)
        .catch(() => false),
    ));
    expect(attempts.filter(Boolean)).toHaveLength(5);
    const usage = await bindings.DB.prepare(
      "SELECT reserved_microusd, spent_microusd FROM provider_spend_usage WHERE account_id=? AND month_key=?",
    ).bind(account, month).first<{ reserved_microusd: number; spent_microusd: number }>();
    expect(usage).toMatchObject({ reserved_microusd: 1000, spent_microusd: 0 });
  });

  it("admits only concurrent output-token reservations that fit the monthly token budget", async () => {
    const account = "token-race-" + crypto.randomUUID();
    const month = new Date().toISOString().slice(0, 7);
    const timestamp = Math.floor(Date.now() / 1000);
    await bindings.DB.prepare(
      "INSERT INTO accounts(account_id, created_at, status) VALUES(?, ?, 'active')",
    ).bind(account, timestamp).run();
    await bindings.DB.prepare(
      "INSERT INTO provider_spend_usage(account_id,month_key,budget_microusd,monthly_input_token_limit,monthly_output_token_limit,reserved_microusd,spent_microusd,reserved_input_tokens,reserved_output_tokens,input_tokens,output_tokens,updated_at) VALUES(?,?,10000,1000,1000,0,0,0,0,0,0,?)",
    ).bind(account, month, timestamp).run();

    const attempts = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      bindings.DB.prepare(
        "INSERT INTO provider_spend_reservations(reservation_id,account_id,month_key,reserved_microusd,reserved_input_tokens,reserved_output_tokens,state,provider_label,created_at) VALUES(?,?,?,100,10,200,'reserved',?,?)",
      ).bind(crypto.randomUUID(), account, month, "token-race-" + index, timestamp).run()
        .then(() => true)
        .catch(() => false),
    ));
    expect(attempts.filter(Boolean)).toHaveLength(5);
    const usage = await bindings.DB.prepare(
      "SELECT reserved_input_tokens,reserved_output_tokens,input_tokens,output_tokens FROM provider_spend_usage WHERE account_id=? AND month_key=?",
    ).bind(account, month).first<{ reserved_input_tokens: number; reserved_output_tokens: number; input_tokens: number; output_tokens: number }>();
    expect(usage).toMatchObject({ reserved_input_tokens: 50, reserved_output_tokens: 1000, input_tokens: 0, output_tokens: 0 });
  });

  it("counts settled input/output tokens before admitting new monthly reservations", async () => {
    const account = "token-monthly-total-" + crypto.randomUUID();
    const month = new Date().toISOString().slice(0, 7);
    const timestamp = Math.floor(Date.now() / 1000);
    await bindings.DB.prepare(
      "INSERT INTO accounts(account_id, created_at, status) VALUES(?, ?, 'active')",
    ).bind(account, timestamp).run();
    await bindings.DB.prepare(
      "INSERT INTO provider_spend_usage(account_id,month_key,budget_microusd,monthly_input_token_limit,monthly_output_token_limit,reserved_microusd,spent_microusd,reserved_input_tokens,reserved_output_tokens,input_tokens,output_tokens,updated_at) VALUES(?,?,10000,1000,1000,0,0,0,0,0,0,?)",
    ).bind(account, month, timestamp).run();

    const firstReservation = crypto.randomUUID();
    await bindings.DB.prepare(
      "INSERT INTO provider_spend_reservations(reservation_id,account_id,month_key,reserved_microusd,reserved_input_tokens,reserved_output_tokens,state,provider_label,created_at) VALUES(?,?,?,100,100,200,'reserved','first-request',?)",
    ).bind(firstReservation, account, month, timestamp).run();
    await bindings.DB.prepare(
      "UPDATE provider_spend_reservations SET state='settled',settled_microusd=80,settled_input_tokens=100,settled_output_tokens=200,settled_at=? WHERE reservation_id=?",
    ).bind(timestamp, firstReservation).run();

    // 100 input and 200 output tokens are already spent. These new reservations
    // would take their respective monthly totals over 1,000 and must fail.
    await expect(bindings.DB.prepare(
      "INSERT INTO provider_spend_reservations(reservation_id,account_id,month_key,reserved_microusd,reserved_input_tokens,reserved_output_tokens,state,provider_label,created_at) VALUES(?,?,?,100,901,0,'reserved','input-over-limit',?)",
    ).bind(crypto.randomUUID(), account, month, timestamp).run()).rejects.toThrow(/token_budget_exceeded/);
    await expect(bindings.DB.prepare(
      "INSERT INTO provider_spend_reservations(reservation_id,account_id,month_key,reserved_microusd,reserved_input_tokens,reserved_output_tokens,state,provider_label,created_at) VALUES(?,?,?,100,0,801,'reserved','output-over-limit',?)",
    ).bind(crypto.randomUUID(), account, month, timestamp).run()).rejects.toThrow(/token_budget_exceeded/);

    const usage = await bindings.DB.prepare(
      "SELECT reserved_input_tokens,reserved_output_tokens,input_tokens,output_tokens FROM provider_spend_usage WHERE account_id=? AND month_key=?",
    ).bind(account, month).first<{reserved_input_tokens:number;reserved_output_tokens:number;input_tokens:number;output_tokens:number}>();
    expect(usage).toEqual({
      reserved_input_tokens: 0,
      reserved_output_tokens: 0,
      input_tokens: 100,
      output_tokens: 200,
    });
  });

  it("rejects token settlement above the reservation and settles within the reserved token counts", async () => {
    const account = "token-settle-" + crypto.randomUUID();
    const month = new Date().toISOString().slice(0, 7);
    const timestamp = Math.floor(Date.now() / 1000);
    await bindings.DB.prepare(
      "INSERT INTO accounts(account_id, created_at, status) VALUES(?, ?, 'active')",
    ).bind(account, timestamp).run();
    await bindings.DB.prepare(
      "INSERT INTO provider_spend_usage(account_id,month_key,budget_microusd,monthly_input_token_limit,monthly_output_token_limit,reserved_microusd,spent_microusd,reserved_input_tokens,reserved_output_tokens,input_tokens,output_tokens,updated_at) VALUES(?,?,10000,1000,1000,0,0,0,0,0,0,?)",
    ).bind(account, month, timestamp).run();
    const reservation = crypto.randomUUID();
    await bindings.DB.prepare(
      "INSERT INTO provider_spend_reservations(reservation_id,account_id,month_key,reserved_microusd,reserved_input_tokens,reserved_output_tokens,state,provider_label,created_at) VALUES(?,?,?,300,10,20,'reserved','token-settlement-test',?)",
    ).bind(reservation, account, month, timestamp).run();

    await expect(bindings.DB.prepare(
      "UPDATE provider_spend_reservations SET state='settled',settled_microusd=250,settled_input_tokens=11,settled_output_tokens=20,settled_at=? WHERE reservation_id=?",
    ).bind(timestamp, reservation).run()).rejects.toThrow(/token_settlement_exceeds_reservation/);

    await bindings.DB.prepare(
      "UPDATE provider_spend_reservations SET state='settled',settled_microusd=250,settled_input_tokens=10,settled_output_tokens=15,settled_at=? WHERE reservation_id=?",
    ).bind(timestamp, reservation).run();
    const usage = await bindings.DB.prepare(
      "SELECT reserved_input_tokens,reserved_output_tokens,input_tokens,output_tokens FROM provider_spend_usage WHERE account_id=? AND month_key=?",
    ).bind(account, month).first<{ reserved_input_tokens: number; reserved_output_tokens: number; input_tokens: number; output_tokens: number }>();
    expect(usage).toMatchObject({ reserved_input_tokens: 0, reserved_output_tokens: 0, input_tokens: 10, output_tokens: 15 });
  });

  it("rejects settlement above the reservation and accepts settlement within it", async () => {
    const account = "spend-settle-" + crypto.randomUUID();
    const month = new Date().toISOString().slice(0, 7);
    const timestamp = Math.floor(Date.now() / 1000);
    await bindings.DB.prepare(
      "INSERT INTO accounts(account_id, created_at, status) VALUES(?, ?, 'active')",
    ).bind(account, timestamp).run();
    await bindings.DB.prepare(
      "INSERT INTO provider_spend_usage(account_id, month_key, budget_microusd, reserved_microusd, spent_microusd, updated_at) VALUES(?,?,1000,0,0,?)",
    ).bind(account, month, timestamp).run();
    const reservation = crypto.randomUUID();
    await bindings.DB.prepare(
      "INSERT INTO provider_spend_reservations(reservation_id, account_id, month_key, reserved_microusd, state, provider_label, created_at) VALUES(?,?,?,300,'reserved','settlement-test',?)",
    ).bind(reservation, account, month, timestamp).run();

    await expect(bindings.DB.prepare(
      "UPDATE provider_spend_reservations SET state='settled', settled_microusd=301, settled_at=? WHERE reservation_id=?",
    ).bind(timestamp, reservation).run()).rejects.toThrow(/spend_settlement_exceeds_reservation/);

    await bindings.DB.prepare(
      "UPDATE provider_spend_reservations SET state='settled', settled_microusd=250, settled_at=? WHERE reservation_id=?",
    ).bind(timestamp, reservation).run();
    const usage = await bindings.DB.prepare(
      "SELECT reserved_microusd, spent_microusd FROM provider_spend_usage WHERE account_id=? AND month_key=?",
    ).bind(account, month).first<{ reserved_microusd: number; spent_microusd: number }>();
    expect(usage).toMatchObject({ reserved_microusd: 0, spent_microusd: 250 });
  });
});

describe("Google OIDC identity bootstrap", () => {
  const clientId = "neo-web-test.apps.googleusercontent.com";
  let googleKeys: CryptoKeyPair;
  let googlePublicJwk: JsonWebKey & { kid?: string; alg?: string; use?: string };

  beforeAll(async () => {
    googleKeys = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    );
    googlePublicJwk = { ...(await crypto.subtle.exportKey("jwk", googleKeys.publicKey)), kid: "neo-google-test-key", alg: "RS256", use: "sig" };
  });

  async function token(overrides: Record<string, unknown> = {}, signingKey = googleKeys.privateKey) {
    const header = base64UrlJson({ alg: "RS256", kid: "neo-google-test-key" });
    const payload = base64UrlJson({
      iss: "https://accounts.google.com",
      aud: clientId,
      sub: "google-test-subject-123",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
      ...overrides,
    });
    const input = header + "." + payload;
    const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signingKey, encoder.encode(input)));
    return input + "." + base64Url(signature);
  }

  function mockGoogleKeys() {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (String(input) === "https://www.googleapis.com/oauth2/v3/certs") {
        return new Response(JSON.stringify({ keys: [googlePublicJwk] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    });
  }

  it("accepts a Google-signed ID token with the configured audience and namespaces the account", async () => {
    mockGoogleKeys();
    const identityToken = await token();
    const response = await worker.fetch(new Request(baseUrl + "/v1/session", {
      headers: { authorization: "Bearer " + identityToken },
    }), { ...bindings, GOOGLE_OAUTH_CLIENT_IDS: clientId } as Env);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ account_id: "google:google-test-subject-123", session_type: "identity_bootstrap" });
  });

  it("requires a fresh server-issued nonce for first Google device enrollment and rejects replay", async () => {
    mockGoogleKeys();
    const challengeResponse = await worker.fetch(new Request(baseUrl + "/v1/auth/challenge", { headers: { "cf-connecting-ip": "203.0.113." + crypto.randomUUID() } }), bindings);
    expect(challengeResponse.status).toBe(200);
    const challenge = await challengeResponse.json() as { nonce: string; expires_at: number };
    expect(challenge.nonce).toMatch(/^[A-Za-z0-9_-]{40,64}$/);
    expect(challenge.expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000));

    const identityToken = await token({ nonce: challenge.nonce });
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"],
    );
    const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const firstDeviceId = crypto.randomUUID().replace(/-/g, "");
    const enrol = (deviceId: string, jwk: JsonWebKey) => worker.fetch(new Request(baseUrl + "/v1/devices", {
      method: "POST",
      headers: {
        authorization: "Bearer " + identityToken,
        "content-type": "application/json",
        "x-neo-device-id": deviceId,
        origin: baseUrl,
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({
        label: "Google nonce test device",
        platform: "browser",
        public_key_jwk: jwk,
        capabilities: ["chat"],
      }),
    }), { ...bindings, GOOGLE_OAUTH_CLIENT_IDS: clientId } as Env);

    const first = await enrol(firstDeviceId, publicJwk);
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({ device_id: firstDeviceId, status: "enrolled" });

    const secondPair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"],
    );
    const secondPublicJwk = await crypto.subtle.exportKey("jwk", secondPair.publicKey);
    const replay = await enrol(crypto.randomUUID().replace(/-/g, ""), secondPublicJwk);
    expect(replay.status).toBe(401);
    expect(await replay.json()).toMatchObject({ error: { code: "oidc_challenge_invalid" } });
  });

  it("does not auto-approve a new identity when an account has a pre-existing pending device and no approved device", async () => {
    mockGoogleKeys();
    const subject = "device-history-" + crypto.randomUUID();
    const account = "google:" + subject;
    const timestamp = Math.floor(Date.now() / 1000);
    await bindings.DB.prepare("INSERT INTO accounts(account_id,created_at,status) VALUES(?,?,'active')")
      .bind(account, timestamp).run();
    const oldPair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"],
    );
    const oldPublicJwk = await crypto.subtle.exportKey("jwk", oldPair.publicKey);
    const oldDeviceId = crypto.randomUUID().replace(/-/g, "");
    await bindings.DB.prepare(
      "INSERT INTO devices(device_id,account_id,label,platform,public_key_jwk,capabilities_json,created_at,approval_status) VALUES(?,?,?,?,?,?,?,'pending')",
    ).bind(oldDeviceId, account, "Existing pending device", "browser", JSON.stringify(oldPublicJwk), JSON.stringify(["chat"]), timestamp).run();

    const googleBindings = { ...bindings, GOOGLE_OAUTH_CLIENT_IDS: clientId } as Env;
    const challengeResponse = await worker.fetch(new Request(baseUrl + "/v1/auth/challenge", {
      headers: { "cf-connecting-ip": "198.51.100." + crypto.randomUUID() },
    }), googleBindings);
    expect(challengeResponse.status).toBe(200);
    const challenge = await challengeResponse.json() as { nonce: string };
    const identityToken = await token({ sub: subject, nonce: challenge.nonce });
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"],
    );
    const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const deviceId = crypto.randomUUID().replace(/-/g, "");
    const pairingChallenge = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const response = await worker.fetch(new Request(baseUrl + "/v1/devices", {
      method: "POST",
      headers: {
        authorization: "Bearer " + identityToken,
        "content-type": "application/json",
        "x-neo-device-id": deviceId,
        origin: baseUrl,
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({
        label: "Replacement device",
        platform: "browser",
        public_key_jwk: publicJwk,
        pairing_challenge: pairingChallenge,
        capabilities: ["chat"],
      }),
    }), googleBindings);

    expect(response.status).toBe(201);
    const result = await response.json() as { status: string; approval_status?: string; pairing_challenge_id?: string };
    expect(result).toMatchObject({ status: "pending", approval_status: "pending" });
    expect(result.pairing_challenge_id).toBeTruthy();
    expect(response.headers.get("set-cookie")).toBeNull();
    const stored = await bindings.DB.prepare(
      "SELECT approval_status,revoked_at FROM devices WHERE device_id=? AND account_id=?",
    ).bind(deviceId, account).first<{ approval_status: string; revoked_at: number | null }>();
    expect(stored).toMatchObject({ approval_status: "pending", revoked_at: null });
  });

  it("atomically rate-limits OIDC challenge issuance per requester IP", async () => {
    const ip = "198.51.100.42";
    for (let index = 0; index < 10; index++) {
      const response = await worker.fetch(new Request(baseUrl + "/v1/auth/challenge", {
        headers: { "cf-connecting-ip": ip },
      }), bindings);
      expect(response.status).toBe(200);
    }
    const limited = await worker.fetch(new Request(baseUrl + "/v1/auth/challenge", {
      headers: { "cf-connecting-ip": ip },
    }), bindings);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ error: { code: "challenge_rate_limited" } });
  });

  it("rejects first Google device enrollment when the ID token has no nonce", async () => {
    mockGoogleKeys();
    const identityToken = await token();
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"],
    );
    const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const response = await worker.fetch(new Request(baseUrl + "/v1/devices", {
      method: "POST",
      headers: {
        authorization: "Bearer " + identityToken,
        "content-type": "application/json",
        "x-neo-device-id": crypto.randomUUID().replace(/-/g, ""),
        origin: baseUrl,
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({
        label: "Missing nonce test",
        platform: "browser",
        public_key_jwk: publicJwk,
        capabilities: ["chat"],
      }),
    }), { ...bindings, GOOGLE_OAUTH_CLIENT_IDS: clientId } as Env);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "oidc_challenge_invalid" } });
  });

  it.each([
    ["wrong issuer", { iss: "https://attacker.invalid" }],
    ["wrong audience", { aud: "another-client.apps.googleusercontent.com" }],
    ["expired token", { exp: 1 }],
    ["future issued-at", { iat: Math.floor(Date.now() / 1000) + 120 }],
  ])("rejects Google ID tokens with %s", async (_label, overrides) => {
    mockGoogleKeys();
    const identityToken = await token(overrides as Record<string, unknown>);
    const response = await worker.fetch(new Request(baseUrl + "/v1/session", {
      headers: { authorization: "Bearer " + identityToken },
    }), { ...bindings, GOOGLE_OAUTH_CLIENT_IDS: clientId } as Env);
    expect(response.status).toBe(401);
  });

  it("rejects a Google ID token with an invalid signature", async () => {
    mockGoogleKeys();
    const unrelated = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    );
    const identityToken = await token({}, unrelated.privateKey);
    const response = await worker.fetch(new Request(baseUrl + "/v1/session", {
      headers: { authorization: "Bearer " + identityToken },
    }), { ...bindings, GOOGLE_OAUTH_CLIENT_IDS: clientId } as Env);
    expect(response.status).toBe(401);
  });
});
