import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NeoDeviceClient } from "../../clients/web/neo-client";
import { ecdhPublicKeyFingerprint } from "../../clients/web/neo-key-agreement";
import { encryptMemoryPayload, type ProviderMemoryConsent } from "../../clients/web/neo-memory-crypto";

// Node's WebCrypto CryptoKey is not structured-cloneable in every Node runtime,
// while real browsers support storing CryptoKey in IndexedDB. Preserve CryptoKey
// references in this fake IndexedDB adapter; plain data still uses structuredClone.
const nativeStructuredClone = globalThis.structuredClone.bind(globalThis);
globalThis.structuredClone = ((value: unknown, options?: StructuredSerializeOptions) => {
  try {
    return nativeStructuredClone(value, options);
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== "DataCloneError") throw error;
    const clone = (item: any): any => {
      if (item && typeof item === "object" && item.constructor?.name === "CryptoKey") return item;
      if (Array.isArray(item)) return item.map(clone);
      if (item && Object.getPrototypeOf(item) === Object.prototype) {
        return Object.fromEntries(Object.entries(item).map(([key, nested]) => [key, clone(nested)]));
      }
      return item;
    };
    return clone(value);
  }
}) as typeof structuredClone;

const account = () => "browser-test-account-" + crypto.randomUUID();
const token = async () => "test-access-token";

afterEach(() => vi.unstubAllGlobals());

describe("browser IndexedDB persistence and recovery", () => {
  it("persists a non-exportable device identity across client reconstruction and isolates accounts", async () => {
    const scope = account();
    const first = await NeoDeviceClient.create("https://neo.test", token, scope);
    const second = await NeoDeviceClient.create("https://neo.test", token, scope);
    const otherAccount = await NeoDeviceClient.create("https://neo.test", token, account());

    expect(first.deviceId).toBe(second.deviceId);
    expect(first.deviceId).not.toBe(otherAccount.deviceId);
  });

  it("isolates encrypted conversation history between account scopes", async () => {
    const scope = account();
    const firstDevice = await NeoDeviceClient.create("https://neo.test", token, scope);
    const sameAccountDevice = await NeoDeviceClient.create("https://neo.test", token, scope);
    const otherAccountDevice = await NeoDeviceClient.create("https://neo.test", token, account());
    const ownerMessages = [
      { role: "user" as const, content: "Private account A conversation" },
      { role: "assistant" as const, content: "Account A response" },
    ];
    const otherMessages = [
      { role: "user" as const, content: "Private account B conversation" },
    ];

    await firstDevice.saveLocalChatHistory(ownerMessages);
    expect(await sameAccountDevice.loadLocalChatHistory()).toEqual(ownerMessages);
    expect(await otherAccountDevice.loadLocalChatHistory()).toEqual([]);

    await otherAccountDevice.saveLocalChatHistory(otherMessages);
    await firstDevice.clearLocalChatHistory();
    expect(await sameAccountDevice.loadLocalChatHistory()).toEqual([]);
    expect(await otherAccountDevice.loadLocalChatHistory()).toEqual(otherMessages);
  });

  it("recovers an encrypted memory cache after a simulated offline restart", async () => {
    const scope = account();
    const client = await NeoDeviceClient.create("https://neo.test", token, scope);
    const record = {
      memory_id: "memory-1",
      revision: 1,
      trust_state: "approved",
      updated_at: 100,
      payload_ciphertext: "ciphertext-only",
      payload_nonce: "nonce",
      key_version: 1,
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      records: [record],
      next_cursor: "opaque-cursor",
    }), { status: 200, headers: { "content-type": "application/json" } })));

    const online = await client.syncMemory();
    expect(online.records).toEqual([record]);

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    const recoveredClient = await NeoDeviceClient.create("https://neo.test", token, scope);
    const offline = await recoveredClient.syncMemory();
    expect(offline.offline).toBe(true);
    expect(offline.records).toEqual([record]);
  });

  it("decrypts the complete approved-memory snapshot locally and injects it into one exact-provider chat request", async () => {
    const scope = account();
    const client = await NeoDeviceClient.create("https://neo.test", token, scope);
    const amk = crypto.getRandomValues(new Uint8Array(32));
    await client.storeAccountMemoryKey(1, amk);
    const memoryId = "memory-chat-recall";
    const fact = "User prefers short, direct explanations.";
    const encrypted = await encryptMemoryPayload({
      category: "preferences", content: fact, source: "user", confidence: 1,
    }, amk, scope, memoryId, 1);
    const record = {
      memory_id: memoryId, revision: 2, trust_state: "approved",
      payload_ciphertext: encrypted.ciphertext, payload_nonce: encrypted.nonce,
      key_version: 1, updated_at: 200,
    };
    const consent: ProviderMemoryConsent = {
      provider_id: "primary-model", policy_reviewed: true,
      provider_allows_private_memory: true, user_opt_in: true,
      consented_at: Math.floor(Date.now() / 1000),
    };
    let chatBody: Record<string, unknown> | null = null;
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/memory/key/state")) {
        return new Response(JSON.stringify({ initialized: true, active_key_version: 1 }), { status: 200 });
      }
      if (url.endsWith("/v1/memory?")) {
        return new Response(JSON.stringify({ records: [record], next_cursor: "cursor-after-old-approved-memory" }), { status: 200 });
      }
      if (url.includes("/v1/memory?cursor=")) {
        return new Response(JSON.stringify({ records: [], next_cursor: null }), { status: 200 });
      }
      if (url.includes("/v1/memory?include_pending=true")) {
        return new Response(JSON.stringify({ records: [record], next_cursor: null }), { status: 200 });
      }
      if (url.endsWith("/v1/chat/completions")) {
        const bodyText = await new Response(init?.body).text();
        chatBody = JSON.parse(bodyText) as Record<string, unknown>;
        return new Response(JSON.stringify({
          choices: [{ message: { role: "assistant", content: "I will keep it concise." } }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("unexpected request", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      // Simulate a prior incremental sync whose cursor is already past this approved
      // record. Chat recall must still fetch the complete fresh snapshot.
      await client.syncMemory();
      const result = await client.chatCompletionWithApprovedMemory({
        messages: [{ role: "user", content: "How should you explain things?" }],
        consent, max_tokens: 64,
      });
      expect(result.choices?.[0]?.message?.content).toBe("I will keep it concise.");
      expect(fetchMock.mock.calls.map(call => String(call[0]))).toEqual([
        "https://neo.test/v1/memory?",
        "https://neo.test/v1/memory/key/state",
        "https://neo.test/v1/memory?include_pending=true",
        "https://neo.test/v1/chat/completions",
      ]);
      expect(chatBody).toMatchObject({ model: "primary-model", allow_fallback: false, neo_memory_context: true });
      const messages = (chatBody as any)?.messages as Array<{ content: string }>;
      expect(messages[0].content).toContain(fact);
      expect(messages[1].content).toBe("How should you explain things?");
      expect(chatBody).toMatchObject({ neo_memory_consent: consent });
    } finally {
      amk.fill(0);
    }
  });

  it("replays durable ciphertext outbox entries after reconstruction and keeps account scopes separate", async () => {
    const scope = account();
    const first = await NeoDeviceClient.create("https://neo.test", token, scope);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    const queued = await first.createMemory({
      memory_id: "memory-offline",
      payload_ciphertext: "encrypted-content",
      payload_nonce: "nonce",
      key_version: 1,
    });
    expect(queued).toMatchObject({ status: "queued_offline", kind: "memory.create" });

    const recovered = await NeoDeviceClient.create("https://neo.test", token, scope);
    const isolated = await NeoDeviceClient.create("https://neo.test", token, account());
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ memory_id: "memory-offline" }), { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    expect(await isolated.flushOutbox()).toMatchObject({ sent: 0, remaining: 0 });
    expect(await recovered.flushOutbox()).toMatchObject({ sent: 1, remaining: 0, blocked_on: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(new Headers(init.headers).get("idempotency-key")).toBeTruthy();
    const bodyBytes = init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body as ArrayBuffer);
    const body = JSON.parse(new TextDecoder().decode(bodyBytes)) as Record<string, unknown>;
    expect(body).toMatchObject({ payload_ciphertext: "encrypted-content", payload_nonce: "nonce" });
    expect(body).not.toHaveProperty("plaintext");
  });

  it("supports Cloudflare Access cookie sessions without a JavaScript token callback", async () => {
    const client = await NeoDeviceClient.create("https://neo.test", undefined, account());
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await client.request("/health");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("authorization")).toBeNull();
    expect(fetchMock.mock.calls[0][1]?.credentials).toBe("same-origin");
  });

  it("resolves the account scope from the authenticated same-origin session bootstrap", async () => {
    const subject = account();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ account_id: subject }),
      { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    await expect(NeoDeviceClient.resolveAccountScope("https://neo.test/")).resolves.toBe(subject);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://neo.test/v1/session");
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.credentials).toBe("same-origin");
    expect(init.cache).toBe("no-store");
    expect(new Headers(init.headers).get("authorization")).toBeNull();
  });

  it("uses a fresh host token for session bootstrap without persisting it", async () => {
    const subject = account();
    const accessToken = vi.fn(async () => "bootstrap-only-ephemeral-token");
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ account_id: subject }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    await expect(NeoDeviceClient.resolveAccountScope("https://neo.test", accessToken)).resolves.toBe(subject);

    expect(accessToken).toHaveBeenCalledTimes(1);
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("authorization"))
      .toBe("Bearer bootstrap-only-ephemeral-token");
    expect(fetchMock.mock.calls[0][1]?.cache).toBe("no-store");
  });

  it("uses same-origin Access cookies for first device enrolment without a JavaScript bearer token", async () => {
    const client = await NeoDeviceClient.create("https://neo.test", undefined, account());
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith("/devices/key-agreement")) {
        const bodyText = typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array);
        const body = JSON.parse(bodyText) as { public_key_jwk: JsonWebKey };
        return new Response(JSON.stringify({ fingerprint: await ecdhPublicKeyFingerprint(body.public_key_jwk) }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: "enrolled", session_type: "browser" }), { status: 201 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await client.enrol("Browser cookie device", "browser");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://neo.test/v1/devices");
    expect(String(fetchMock.mock.calls[1][0])).toBe("https://neo.test/v1/devices/key-agreement");
    for (const call of fetchMock.mock.calls) {
      const init = call[1] as RequestInit;
      expect(init.credentials).toBe("same-origin");
      expect(new Headers(init.headers).get("authorization")).toBeNull();
    }
  });

  it.each([401, 403])("keeps queued ciphertext intact when authentication is blocked with HTTP %s", async (status) => {
    const client = await NeoDeviceClient.create("https://neo.test", token, account());
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    const queued = await client.createMemory({
      memory_id: "memory-auth-blocked",
      payload_ciphertext: "encrypted-content",
      payload_nonce: "nonce",
      key_version: 1,
    });
    expect(queued).toMatchObject({ status: "queued_offline", kind: "memory.create" });

    const blockedFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status }));
    vi.stubGlobal("fetch", blockedFetch);
    const blocked = await client.flushOutbox();
    expect(blocked).toMatchObject({ sent: 0, remaining: 1 });
    expect(blocked.blocked_on).toBeTruthy();

    const recoveredFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 201 }));
    vi.stubGlobal("fetch", recoveredFetch);
    await expect(client.flushOutbox()).resolves.toMatchObject({
      sent: 1,
      remaining: 0,
      blocked_on: null,
    });
  });

  it("creates a fresh browser identity after the prior device identity is revoked and discarded", async () => {
    const scope = account();
    const first = await NeoDeviceClient.create("https://neo.test", token, scope);
    const oldDeviceId = first.deviceId;

    await first.discardRevokedIdentity();

    const replacement = await NeoDeviceClient.create("https://neo.test", token, scope);
    expect(replacement.deviceId).not.toBe(oldDeviceId);
  });

  it("revokes an account device through a signed DELETE request", async () => {
    const client = await NeoDeviceClient.create("https://neo.test", token, account());
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await client.revokeDevice("device-to-revoke-123456");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://neo.test/v1/devices/device-to-revoke-123456");
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe("DELETE");
    expect(new Headers(init.headers).get("x-neo-device-id")).toBe(client.deviceId);
    expect(new Headers(init.headers).get("x-neo-signature")).toBeTruthy();
  });

  it("uses a fresh host-provided access token for enrolment and every request without persisting it", async () => {
    const scope = account();
    let issued = 0;
    const accessToken = async () => `ephemeral-access-token-${++issued}`;
    const client = await NeoDeviceClient.create("https://neo.test", accessToken, scope);
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith("/devices/key-agreement")) {
        const bodyText = typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array);
        const body = JSON.parse(bodyText) as { public_key_jwk: JsonWebKey };
        return new Response(JSON.stringify({ fingerprint: await ecdhPublicKeyFingerprint(body.public_key_jwk) }), { status: 200 });
      }
      if (String(input).endsWith("/devices")) return new Response(JSON.stringify({ status: "enrolled" }), { status: 201 });
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await client.enrol("Android token device", "android");
    await client.request("/health");
    await client.request("/health");

    expect(issued).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    for (let index = 0; index < 4; index++) {
      expect(new Headers(fetchMock.mock.calls[index][1]?.headers).get("authorization"))
        .toBe("Bearer ephemeral-access-token-" + (index + 1));
    }

    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("neo-device-identity", 4);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const stores = Array.from(db.objectStoreNames);
      const tx = db.transaction(stores, "readonly");
      const values = await Promise.all(stores.map((storeName) => new Promise<unknown[]>((resolve, reject) => {
        const request = tx.objectStore(storeName).getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      })));
      expect(JSON.stringify(values)).not.toContain("ephemeral-access-token-");
    } finally {
      db.close();
    }
  });
});
