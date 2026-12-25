export interface Env {
  DB: D1Database;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  GOOGLE_OAUTH_CLIENT_IDS?: string;
  GOOGLE_WEB_CLIENT_ID?: string;
  MODEL_PROVIDER_MODE?: string;
  MODEL_PRIMARY_URL?: string;
  MODEL_PRIMARY_NAME?: string;
  MODEL_PRIMARY_API_KEY?: string;
  MODEL_BACKUP_URL?: string;
  MODEL_BACKUP_NAME?: string;
  MODEL_BACKUP_API_KEY?: string;
  NEO_ENV?: string;
  NEO_BUILD_COMMIT?: string;
  MAX_BODY_BYTES?: string;
  MAX_REQUESTS_PER_MINUTE?: string;
  MAX_MONTHLY_SPEND_USD_MICROS?: string;
  MAX_MONTHLY_INPUT_TOKENS?: string;
  MAX_MONTHLY_OUTPUT_TOKENS?: string;
  MAX_PROMPT_BYTES?: string;
  MAX_OUTPUT_TOKENS?: string;
  MODEL_PRIMARY_INPUT_USD_MICROS_PER_1M?: string;
  MODEL_PRIMARY_OUTPUT_USD_MICROS_PER_1M?: string;
  MODEL_BACKUP_INPUT_USD_MICROS_PER_1M?: string;
  MODEL_BACKUP_OUTPUT_USD_MICROS_PER_1M?: string;
  VOICE_TRANSCRIBE_MAX_COST_USD_MICROS?: string;
  VOICE_SYNTHESIS_MAX_COST_USD_MICROS?: string;
  MEMORY_PROVIDER_OPT_IN?: string;
}
type Claims = { sub: string; iss: string; aud: string | string[]; exp: number; nbf?: number; email?: string; nonce?: string };
type Device = { device_id: string; account_id: string; public_key_jwk: string; revoked_at: number | null; approval_status: "pending" | "approved" | "rejected" };
const apiSecurityHeaders: Record<string, string> = {
  "content-security-policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), geolocation=(), microphone=(self)",
};
const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), { status, headers: { ...apiSecurityHeaders, "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
const fail = (status: number, code: string, message: string, headers: HeadersInit = {}) => json({ error: { code, message } }, status, headers);
const b64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));
export function encodeBytesBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

const enc = new TextEncoder();
async function sha256Hex(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}
const now = () => Math.floor(Date.now() / 1000);
class RateLimitExceeded extends Error {}
const spendMonth = () => new Date().toISOString().slice(0, 7);
function positiveConfig(value: string | undefined): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

const GEMINI_FREE_TIER_MODEL = "gemini-3.5-flash-lite";
const GEMINI_FREE_TIER_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
export function geminiFreeTierConfigurationError(env: Partial<Env>): string | null {
  if (env.MODEL_PROVIDER_MODE !== "gemini-free-tier") return "Gemini Free Tier mode is not enabled";
  if (env.MODEL_PRIMARY_NAME !== GEMINI_FREE_TIER_MODEL) return "Only gemini-3.5-flash-lite is allowed";
  if (env.MODEL_PRIMARY_URL !== GEMINI_FREE_TIER_BASE_URL) return "Gemini Developer API endpoint does not match the approved endpoint";
  if (env.MODEL_BACKUP_URL || env.MODEL_BACKUP_API_KEY || (env.MODEL_BACKUP_NAME && env.MODEL_BACKUP_NAME !== "unset")) return "Backup provider must be completely disabled";
  if (!positiveConfig(env.MAX_MONTHLY_SPEND_USD_MICROS) ||
      !positiveConfig(env.MAX_MONTHLY_INPUT_TOKENS) ||
      !positiveConfig(env.MAX_MONTHLY_OUTPUT_TOKENS)) return "Positive monthly spend and token safeguards are required";
  if (!positiveConfig(env.MODEL_PRIMARY_INPUT_USD_MICROS_PER_1M) ||
      !positiveConfig(env.MODEL_PRIMARY_OUTPUT_USD_MICROS_PER_1M)) return "Conservative internal exposure rates are required";
  if (Number(env.VOICE_TRANSCRIBE_MAX_COST_USD_MICROS || "0") !== 0 ||
      Number(env.VOICE_SYNTHESIS_MAX_COST_USD_MICROS || "0") !== 0) return "Voice must remain disabled";
  return null;
}
function costMicros(inputTokens: number, outputTokens: number, inputRate: number, outputRate: number): number {
  const raw = inputTokens * inputRate + outputTokens * outputRate;
  if (!Number.isSafeInteger(raw) || raw < 0) throw new Error("Provider price calculation overflow");
  return Math.ceil(raw / 1_000_000);
}
async function reserveProviderSpend(
  account: string,
  env: Env,
  amountMicros: number,
  providerLabel: string,
  reservedInputTokens = 0,
  reservedOutputTokens = 0,
): Promise<string | null> {
  const limit = positiveConfig(env.MAX_MONTHLY_SPEND_USD_MICROS);
  const inputTokenLimit = positiveConfig(env.MAX_MONTHLY_INPUT_TOKENS);
  const outputTokenLimit = positiveConfig(env.MAX_MONTHLY_OUTPUT_TOKENS);
  if (!limit || !Number.isSafeInteger(amountMicros) || amountMicros <= 0) return null;
  if (!Number.isSafeInteger(reservedInputTokens) || reservedInputTokens < 0 ||
      !Number.isSafeInteger(reservedOutputTokens) || reservedOutputTokens < 0) return null;
  if ((reservedInputTokens > 0 && !inputTokenLimit) || (reservedOutputTokens > 0 && !outputTokenLimit)) return null;
  const month = spendMonth();
  const timestamp = now();
  await env.DB.prepare(
    "INSERT INTO provider_spend_usage(account_id,month_key,budget_microusd,monthly_input_token_limit,monthly_output_token_limit,reserved_microusd,spent_microusd,reserved_input_tokens,reserved_output_tokens,input_tokens,output_tokens,updated_at) VALUES(?,?,?,?,?,0,0,0,0,0,0,?) ON CONFLICT(account_id,month_key) DO UPDATE SET budget_microusd=excluded.budget_microusd,monthly_input_token_limit=excluded.monthly_input_token_limit,monthly_output_token_limit=excluded.monthly_output_token_limit,updated_at=excluded.updated_at",
  ).bind(account, month, limit, inputTokenLimit || 0, outputTokenLimit || 0, timestamp).run();
  const reservationId = id();
  try {
    await env.DB.prepare(
      "INSERT INTO provider_spend_reservations(reservation_id,account_id,month_key,reserved_microusd,reserved_input_tokens,reserved_output_tokens,state,provider_label,created_at) VALUES(?,?,?,?,?,?,'reserved',?,?)",
    ).bind(reservationId, account, month, amountMicros, reservedInputTokens, reservedOutputTokens, providerLabel.slice(0, 160), timestamp).run();
    return reservationId;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("spend_budget_exceeded") || message.includes("token_budget_exceeded")) return null;
    throw error;
  }
}
async function settleProviderSpend(
  env: Env,
  reservationId: string,
  spentMicros: number,
  settledInputTokens = 0,
  settledOutputTokens = 0,
): Promise<void> {
  if (!Number.isSafeInteger(spentMicros) || spentMicros < 0 ||
      !Number.isSafeInteger(settledInputTokens) || settledInputTokens < 0 ||
      !Number.isSafeInteger(settledOutputTokens) || settledOutputTokens < 0) throw new Error("Invalid provider spend settlement");
  const result = await env.DB.prepare(
    "UPDATE provider_spend_reservations SET state='settled',settled_microusd=?,settled_input_tokens=?,settled_output_tokens=?,settled_at=? WHERE reservation_id=? AND state='reserved'",
  ).bind(spentMicros, settledInputTokens, settledOutputTokens, now(), reservationId).run();
  if (!result.meta.changes) throw new Error("Provider spend reservation was already settled or missing");
}
async function enforceAccountRateLimit(account: string, env: Env): Promise<void> {
  const configured = Number(env.MAX_REQUESTS_PER_MINUTE || 60);
  const limit = Number.isSafeInteger(configured) && configured > 0 ? Math.min(configured, 600) : 60;
  const windowStart = Math.floor(now() / 60) * 60;
  const row = await env.DB.prepare("INSERT INTO api_rate_limits(account_id,window_start,request_count) VALUES(?,?,1) ON CONFLICT(account_id) DO UPDATE SET request_count=CASE WHEN api_rate_limits.window_start=excluded.window_start THEN api_rate_limits.request_count+1 ELSE 1 END, window_start=excluded.window_start WHERE api_rate_limits.window_start<>excluded.window_start OR api_rate_limits.request_count < ? RETURNING request_count")
    .bind(account, windowStart, limit).first<{ request_count: number }>();
  if (!row) throw new RateLimitExceeded("Account request rate limit exceeded");
}

function jsonBodyLimit(env: Env): number {
  const configured = Number(env.MAX_BODY_BYTES || 1_000_000);
  return Number.isSafeInteger(configured) && configured > 0 ? Math.min(configured, 5_000_000) : 1_000_000;
}
function urlPathBodyLimit(req: { url: string }, env: Env): number {
  const path = new URL(req.url).pathname.replace(/^\/v1/, "");
  return path.startsWith("/voice/") ? 15_000_000 : jsonBodyLimit(env);
}
export async function readRequestBodyBounded(req: { headers: Headers; body: ReadableStream<Uint8Array> | null }, maxBytes: number): Promise<Uint8Array> {
  const declared = req.headers.get("content-length");
  if (declared && Number(declared) > maxBytes) throw new Error("Request body too large");
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("Request body too large");
        throw new Error("Request body too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return body;
}


// D1's implicit rowid is an insertion sequence for this append-only revision
// log. It prevents same-second writes/revisions from being skipped by cursors.
export function encodeMemoryCursor(rowId: number): string {
  if (!Number.isSafeInteger(rowId) || rowId < 0) throw new Error("Invalid memory cursor row id");
  return btoa(JSON.stringify({ n: rowId })).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
export function decodeMemoryCursor(token: string): number | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(b64u(token))) as { n?: number };
    return Number.isSafeInteger(parsed.n) && Number(parsed.n) >= 0 ? Number(parsed.n) : null;
  } catch {
    return null;
  }
}
const id = () => crypto.randomUUID();
type GoogleSigningJwk = JsonWebKey & { kid?: string; alg?: string };
let googleJwksCache: { expiresAt: number; keys: GoogleSigningJwk[] } | null = null;
async function googleSigningKey(kid: string): Promise<GoogleSigningJwk> {
  const cached = googleJwksCache && googleJwksCache.expiresAt > Date.now()
    ? googleJwksCache.keys.find(key => key.kid === kid && key.kty === "RSA" && (!key.alg || key.alg === "RS256"))
    : undefined;
  if (cached) return cached;
  // Refresh on expiry and on an unknown kid so key rotation is handled immediately.
  const response = await fetch("https://www.googleapis.com/oauth2/v3/certs");
  if (!response.ok) throw new Error("Unable to retrieve Google signing keys");
  const jwks = await response.json() as { keys?: GoogleSigningJwk[] };
  if (!Array.isArray(jwks.keys) || !jwks.keys.length) throw new Error("Google signing key set is empty");
  googleJwksCache = { keys: jwks.keys, expiresAt: Date.now() + 5 * 60 * 1000 };
  const key = jwks.keys.find(item => item.kid === kid && item.kty === "RSA" && (!item.alg || item.alg === "RS256"));
  if (!key) throw new Error("Unknown Google signing key");
  return key;
}
const safeEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let n = 0; for (let i = 0; i < a.length; i++) n |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return n === 0;
};
async function accessClaims(token: string, env: Env): Promise<Claims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Malformed access token");
  const header = JSON.parse(new TextDecoder().decode(b64u(parts[0]))) as { alg?: string; kid?: string };
  if (header.alg !== "RS256" || !header.kid) throw new Error("Unsupported access token algorithm");
  const configuredIssuer = env.ACCESS_TEAM_DOMAIN?.trim();
  const configuredAudience = env.ACCESS_AUD?.trim();
  if (!configuredIssuer || !configuredAudience) throw new Error("Cloudflare Access fallback is not configured");
  const issuer = configuredIssuer.replace(/\/$/, "");
  const response = await fetch(issuer + "/cdn-cgi/access/certs");
  if (!response.ok) throw new Error("Unable to validate access issuer");
  const jwks = await response.json() as { keys: Array<JsonWebKey & { kid?: string }> };
  const jwk = jwks.keys.find(k => k.kid === header.kid && k.kty === "RSA");
  if (!jwk) throw new Error("Unknown access signing key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64u(parts[2]), enc.encode(parts[0] + "." + parts[1]));
  if (!valid) throw new Error("Invalid access token signature");
  const claims = JSON.parse(new TextDecoder().decode(b64u(parts[1]))) as Claims;
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const currentTime = now();
  const notBeforeValid = claims.nbf === undefined ||
    (Number.isFinite(claims.nbf) && claims.nbf <= currentTime);
  if (
    claims.iss !== issuer ||
    !aud.includes(configuredAudience) ||
    typeof claims.sub !== "string" ||
    !claims.sub.trim() ||
    !Number.isFinite(claims.exp) ||
    claims.exp <= currentTime ||
    !notBeforeValid
  ) throw new Error("Invalid access token claims");
  return claims;
}
function accessTokenFromRequest(req: Request): string {
  // Cloudflare Access assertion is authoritative when present, including empty/invalid values.
  const assertion = req.headers.get("cf-access-jwt-assertion");
  if (assertion !== null) return assertion.trim();
  const authorization = req.headers.get("authorization") || "";
  return authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
}
async function googleClaims(token: string, env: Env): Promise<Claims> {
  const allowedAudiences = (env.GOOGLE_OAUTH_CLIENT_IDS || "").split(",").map(value => value.trim()).filter(Boolean);
  if (!allowedAudiences.length) throw new Error("Google authentication is not configured");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Malformed Google ID token");
  const header = JSON.parse(new TextDecoder().decode(b64u(parts[0]))) as { alg?: string; kid?: string };
  if (header.alg !== "RS256" || !header.kid) throw new Error("Unsupported Google ID token algorithm");
  const jwk = await googleSigningKey(header.kid);
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64u(parts[2]), enc.encode(parts[0] + "." + parts[1]))) {
    throw new Error("Invalid Google ID token signature");
  }
  const claims = JSON.parse(new TextDecoder().decode(b64u(parts[1]))) as Claims & { iat?: number; azp?: string };
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const currentTime = now();
  if (
    (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") ||
    !audiences.some(audience => allowedAudiences.includes(audience)) ||
    (audiences.length > 1 && (!claims.azp || !allowedAudiences.includes(claims.azp))) ||
    typeof claims.sub !== "string" || !/^[A-Za-z0-9_-]{1,255}$/.test(claims.sub) ||
    !Number.isFinite(claims.exp) || claims.exp <= currentTime ||
    !Number.isFinite(claims.iat) || Number(claims.iat) > currentTime + 60 ||
    (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > currentTime))
  ) throw new Error("Invalid Google ID token claims");
  // Namespace provider subjects so identities from different issuers can never collide.
  return { ...claims, sub: "google:" + claims.sub };
}
async function identityClaimsFromRequest(req: Request, env: Env): Promise<Claims> {
  const assertion = req.headers.get("cf-access-jwt-assertion");
  if (assertion !== null) {
    if (!assertion.trim()) throw new Error("Empty Cloudflare Access assertion");
    return accessClaims(assertion.trim(), env);
  }
  const token = accessTokenFromRequest(req);
  if (!token) throw new Error("Missing identity token");
  if (env.GOOGLE_OAUTH_CLIENT_IDS) {
    try { return await googleClaims(token, env); } catch (googleError) {
      // Backward compatibility during migration: only a fully verified Access
      // JWT may be accepted as fallback; arbitrary/invalid bearer tokens fail closed.
      try { return await accessClaims(token, env); } catch { throw googleError; }
    }
  }
  return accessClaims(token, env);
}

async function consumeGoogleLoginChallenge(claims: Claims, env: Env): Promise<boolean> {
  if (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") return true;
  if (typeof claims.nonce !== "string" || claims.nonce.length < 32 || claims.nonce.length > 128) return false;
  const timestamp = now();
  const result = await env.DB.prepare(
    "UPDATE oidc_login_challenges SET consumed_at=? WHERE challenge_hash=? AND expires_at>? AND consumed_at IS NULL",
  ).bind(timestamp, await sha256Hex(claims.nonce), timestamp).run();
  return result.meta.changes === 1;
}
const browserSessionCookie = "__Host-neo_session";
const browserSessionIdleSeconds = 7 * 24 * 60 * 60;
const browserSessionAbsoluteSeconds = 30 * 24 * 60 * 60;
type BrowserSessionRow = {
  session_hash: string; account_id: string; device_id: string; public_key_hash: string;
  expires_at: number; absolute_expires_at: number; last_seen_at: number;
};
function readBrowserSessionToken(req: Request): string | null {
  const cookie = req.headers.get("cookie");
  if (cookie === null) return null;
  for (const item of cookie.split(";")) {
    const index = item.indexOf("=");
    if (index >= 0 && item.slice(0, index).trim() === browserSessionCookie) return item.slice(index + 1).trim();
  }
  return null;
}
function browserSessionCookieHeader(token: string, maxAge: number): string {
  return browserSessionCookie + "=" + token + "; Path=/; Max-Age=" + maxAge + "; Secure; HttpOnly; SameSite=Strict";
}
function clearBrowserSessionCookieHeader(): string {
  return browserSessionCookie + "=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict";
}
function isSameOriginBrowserRequest(req: Request): boolean {
  const origin = req.headers.get("origin");
  const fetchSite = req.headers.get("sec-fetch-site");
  return origin === new URL(req.url).origin && fetchSite !== "cross-site";
}
async function browserPublicKeyHash(jwk: JsonWebKey): Promise<string> {
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" || typeof jwk.y !== "string") {
    throw new Error("Invalid browser device public key");
  }
  return sha256Hex("P-256." + jwk.x + "." + jwk.y);
}
async function issueBrowserSession(
  env: Env, accountId: string, deviceId: string, publicKeyJwk: JsonWebKey,
): Promise<{ token: string; expiresAt: number }> {
  const timestamp = now();
  const absoluteExpiresAt = timestamp + browserSessionAbsoluteSeconds;
  const expiresAt = Math.min(timestamp + browserSessionIdleSeconds, absoluteExpiresAt);
  const token = encodeBytesBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  // Rotate the device's previous session and insert its replacement atomically.
  await env.DB.batch([
    env.DB.prepare("UPDATE browser_sessions SET revoked_at=? WHERE device_id=? AND revoked_at IS NULL")
      .bind(timestamp, deviceId),
    env.DB.prepare(
      "INSERT INTO browser_sessions(session_hash,account_id,device_id,public_key_hash,created_at,last_seen_at,expires_at,absolute_expires_at) VALUES(?,?,?,?,?,?,?,?)",
    ).bind(await sha256Hex(token), accountId, deviceId, await browserPublicKeyHash(publicKeyJwk), timestamp, timestamp, expiresAt, absoluteExpiresAt),
  ]);
  return { token, expiresAt };
}
async function resolveBrowserSession(req: Request, env: Env): Promise<BrowserSessionRow | null> {
  const token = readBrowserSessionToken(req);
  if (token === null) return null;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("Invalid browser session");
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase()) && !isSameOriginBrowserRequest(req)) {
    throw new Error("Cross-origin browser session mutation rejected");
  }
  const hash = await sha256Hex(token);
  const session = await env.DB.prepare(
    "SELECT session_hash,account_id,device_id,public_key_hash,expires_at,absolute_expires_at,last_seen_at FROM browser_sessions WHERE session_hash=? AND revoked_at IS NULL AND expires_at>? AND absolute_expires_at>?",
  ).bind(hash, now(), now()).first<BrowserSessionRow>();
  if (!session) throw new Error("Browser session is invalid or expired");
  const account = await env.DB.prepare("SELECT status FROM accounts WHERE account_id=?").bind(session.account_id).first<{status:string}>();
  if (!account || account.status !== "active") throw new Error("Browser session account is inactive");
  const device = await env.DB.prepare(
    "SELECT public_key_jwk,revoked_at,approval_status FROM devices WHERE device_id=? AND account_id=?",
  ).bind(session.device_id, session.account_id).first<{public_key_jwk:string;revoked_at:number|null;approval_status:string}>();
  if (!device || device.revoked_at !== null) throw new Error("Browser session device is revoked");
  if (device.approval_status !== "approved") throw new Error("Device approval is pending or has been rejected");
  const currentKeyHash = await browserPublicKeyHash(JSON.parse(device.public_key_jwk) as JsonWebKey);
  if (currentKeyHash !== session.public_key_hash) throw new Error("Browser session device key changed");
  const timestamp = now();
  if (session.last_seen_at < timestamp - 60) {
    const nextExpiry = Math.min(timestamp + browserSessionIdleSeconds, session.absolute_expires_at);
    await env.DB.prepare("UPDATE browser_sessions SET last_seen_at=?,expires_at=? WHERE session_hash=? AND revoked_at IS NULL")
      .bind(timestamp, nextExpiry, hash).run();
    session.last_seen_at = timestamp;
    session.expires_at = nextExpiry;
  }
  return session;
}
async function authenticate(req: Request, env: Env): Promise<{ account: string; device: Device }> {
  // A supplied browser cookie is authoritative. Never downgrade an invalid
  // session to a bearer token; browser sessions still require P-256 proof.
  const browserSession = await resolveBrowserSession(req, env);
  const claims = browserSession ? null : await identityClaimsFromRequest(req, env);
  const account = browserSession?.account_id || claims!.sub;
  const accountRow = await env.DB.prepare("SELECT status FROM accounts WHERE account_id = ?").bind(account).first<{status:string}>();
  if (!accountRow || accountRow.status !== "active") throw new Error("Account is not active");
  const deviceId = req.headers.get("x-neo-device-id") || "";
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(deviceId)) throw new Error("Invalid or missing device id");
  if (browserSession && deviceId !== browserSession.device_id) throw new Error("Browser session device mismatch");
  const row = await env.DB.prepare("SELECT device_id, account_id, public_key_jwk, revoked_at, approval_status FROM devices WHERE device_id = ? AND account_id = ?").bind(deviceId, account).first<Device>();
  if (!row || row.revoked_at !== null) throw new Error("Device is not enrolled or has been revoked");
  if (row.approval_status !== "approved") throw new Error("Device approval is pending or has been rejected");
  if (browserSession && await browserPublicKeyHash(JSON.parse(row.public_key_jwk) as JsonWebKey) !== browserSession.public_key_hash) {
    throw new Error("Browser session device key changed");
  }
  {
    const ts = Number(req.headers.get("x-neo-timestamp"));
    const nonce = req.headers.get("x-neo-nonce") || "";
    const signature = req.headers.get("x-neo-signature") || "";
    if (!Number.isInteger(ts) || Math.abs(now() - ts) > 300 || !/^[A-Za-z0-9_-]{16,96}$/.test(nonce) || !signature) throw new Error("Missing or expired device proof");
    const bodyLimit = urlPathBodyLimit(req, env);
    const body = await readRequestBodyBounded(req.clone(), bodyLimit);
    const bodyBytes = new Uint8Array(body.byteLength);
    bodyBytes.set(body);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bodyBytes.buffer));
    const bodyHash = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
    const requestUrl = new URL(req.url);
    const canonical = [req.method.toUpperCase(), requestUrl.host, requestUrl.pathname + requestUrl.search, ts, nonce, bodyHash].join("\n");
    const jwk = JSON.parse(row.public_key_jwk) as JsonWebKey;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const signatureBytes = new Uint8Array(b64u(signature));
    if (!await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signatureBytes.buffer, enc.encode(canonical))) throw new Error("Invalid device signature");
    try {
      await env.DB.prepare("INSERT INTO device_nonces(device_id, nonce, expires_at) VALUES(?, ?, ?)").bind(deviceId, nonce, ts + 600).run();
    } catch { throw new Error("Replayed device request"); }
  }
  await enforceAccountRateLimit(account, env);
  await env.DB.prepare("UPDATE devices SET last_seen_at = ? WHERE device_id = ? AND account_id = ?").bind(now(), deviceId, account).run();
  return { account, device: row };
}
async function bodyJson<T>(req: Request, env: Env): Promise<T> {
  const max = jsonBodyLimit(env);
  const declaredLength = Number(req.headers.get("content-length") || 0);
  if (declaredLength > max) throw new Error("Request body too large");
  const raw = await readRequestBodyBounded(req, max);
  return JSON.parse(new TextDecoder().decode(raw)) as T;
}
export function isValidCapabilityList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 32 &&
    value.every((item: unknown) => typeof item === "string" && /^[a-z][a-z0-9_.-]{0,63}$/.test(item)) &&
    new Set(value).size === value.length;
}
function canonicalBase64Url(value: unknown, expectedBytes: number): value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  try { const bytes = b64u(value); return bytes.byteLength === expectedBytes && encodeBytesBase64Url(bytes) === value; } catch { return false; }
}
function validEcdhPublicJwk(value: any): boolean {
  return Boolean(value && value.kty === "EC" && value.crv === "P-256" &&
    typeof value.x === "string" && /^[A-Za-z0-9_-]{43}$/.test(value.x) &&
    typeof value.y === "string" && /^[A-Za-z0-9_-]{43}$/.test(value.y) &&
    !Object.prototype.hasOwnProperty.call(value, "d"));
}
function validMemoryKeyEnvelope(value: any, account: string, recipientDeviceId: string, keyVersion: number): boolean {
  return Boolean(value && value.protocol === "neo-memory-envelope/v1" &&
    value.algorithm === "ECDH-P256/HKDF-SHA256/AES-256-GCM" &&
    value.account_id === account && value.recipient_device_id === recipientDeviceId &&
    value.key_version === keyVersion && validEcdhPublicJwk(value.ephemeral_public_key_jwk) &&
    canonicalBase64Url(value.hkdf_salt, 32) && canonicalBase64Url(value.nonce, 12) &&
    canonicalBase64Url(value.ciphertext, 48));
}
function validMemoryRecoveryEnvelope(value: any, account: string, keyVersion: number): boolean {
  return Boolean(value && value.protocol === "neo-memory-recovery/v1" && value.algorithm === "AES-256-GCM" &&
    value.account_id === account && value.key_version === keyVersion &&
    canonicalBase64Url(value.nonce, 12) && canonicalBase64Url(value.ciphertext, 48));
}
function validCipher(x: any): boolean {
  // Encrypted payloads are opaque base64url bytes. Reject malformed encodings and
  // oversized fields before conversion or persistence to avoid decoder ambiguity.
  return typeof x?.payload_ciphertext === "string" &&
    /^[A-Za-z0-9_-]{16,7000000}$/.test(x.payload_ciphertext) &&
    typeof x?.payload_nonce === "string" && /^[A-Za-z0-9_-]{12,128}$/.test(x.payload_nonce) &&
    Number.isSafeInteger(x?.key_version) && x.key_version > 0;
}
async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/v1/, "") || "/";
  if (req.method === "GET" && path === "/health") return json({ status: "ok", environment: env.NEO_ENV || "unset", build_commit: env.NEO_BUILD_COMMIT || null });
  if (req.method === "GET" && path === "/config") return json({ google_web_client_id: env.GOOGLE_WEB_CLIENT_ID || null });
  if (req.method === "GET" && path === "/staging/readiness") {
    if (env.NEO_ENV !== "disposable-staging") return fail(404,"not_found","Route not found");
    return json(stagingReadiness(env));
  }
  if (req.method === "GET" && path === "/auth/challenge") {
    try {
      const timestamp = now();
      await env.DB.prepare("DELETE FROM oidc_login_challenges WHERE expires_at <= ?").bind(timestamp).run();
      const requesterHash = await sha256Hex(req.headers.get("cf-connecting-ip") || "unknown");
      const nonce = encodeBytesBase64Url(crypto.getRandomValues(new Uint8Array(32)));
      await env.DB.prepare(
        "INSERT INTO oidc_login_challenges(challenge_hash,requester_hash,created_at,expires_at) VALUES(?,?,?,?)",
      ).bind(await sha256Hex(nonce), requesterHash, timestamp, timestamp + 600).run();
      return json({ nonce, expires_at: timestamp + 600 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("oidc_challenge_rate_limited")) {
        return fail(429, "challenge_rate_limited", "Too many sign-in challenges; wait one minute and retry");
      }
      return fail(503, "challenge_unavailable", "A sign-in challenge could not be created");
    }
  }
  // Browser bootstrap returns only the verified account subject. It does not
  // consume the OIDC nonce; first-device enrollment consumes it exactly once.
  if (req.method === "GET" && path === "/session") {
    try {
      const browserSession = await resolveBrowserSession(req, env);
      if (browserSession) return json({
        account_id: browserSession.account_id, device_id: browserSession.device_id,
        expires_at: browserSession.expires_at, session_type: "browser",
      });
      const claims = await identityClaimsFromRequest(req, env);
      return json({ account_id: claims.sub, session_type: "identity_bootstrap" });
    } catch {
      return fail(401, "unauthorized", "A valid NEO browser or identity session is required", { "set-cookie": clearBrowserSessionCookieHeader() });
    }
  }
  if (req.method === "POST" && path === "/auth/logout") {
    if (!isSameOriginBrowserRequest(req)) return fail(403, "origin_rejected", "Browser logout must be same-origin");
    const token = readBrowserSessionToken(req);
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
      await env.DB.prepare("UPDATE browser_sessions SET revoked_at=? WHERE session_hash=? AND revoked_at IS NULL")
        .bind(now(), await sha256Hex(token)).run();
    }
    return new Response(null, { status: 204, headers: { ...apiSecurityHeaders, "set-cookie": clearBrowserSessionCookieHeader(), "cache-control": "no-store" } });
  }
  if (!path.startsWith("/")) return fail(404, "not_found", "Route not found");
  // First enrolment uses a verified identity token and binds a client-generated P-256 key.
  // Requests carrying device proof belong to the authenticated trusted-device
  // enrollment handler below; only unsigned identity-bootstrap requests enter here.
  if (path === "/devices" && req.method === "POST" && !req.headers.has("x-neo-signature")) {
    try {
      // First enrolment must support the same cookie/assertion browser flow as
      // every subsequent signed request. A present invalid assertion fails closed.
      const claims = await identityClaimsFromRequest(req, env);
      const x = await bodyJson<any>(req, env);
      const deviceId = req.headers.get("x-neo-device-id") || "";
      if (!/^[A-Za-z0-9_-]{16,128}$/.test(deviceId) || typeof x.label !== "string" ||
          x.label.length < 1 || x.label.length > 80 ||
          !["android","ios","windows","macos","linux","browser","other"].includes(x.platform) ||
          !x.public_key_jwk || x.public_key_jwk.kty !== "EC" || x.public_key_jwk.crv !== "P-256" ||
          typeof x.public_key_jwk.x !== "string" || typeof x.public_key_jwk.y !== "string" ||
          !isValidCapabilityList(x.capabilities) ||
          (x.key_agreement_public_key_jwk !== undefined && (!validEcdhPublicJwk(x.key_agreement_public_key_jwk) ||
            typeof x.key_agreement_proof !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(x.key_agreement_proof))) ||
          (x.pairing_challenge !== undefined && !canonicalBase64Url(x.pairing_challenge,32)))
        return fail(400, "invalid_device", "Invalid device registration");
      if (x.key_agreement_public_key_jwk) {
        try {
          const signingKey = await crypto.subtle.importKey("jwk", x.public_key_jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
          const agreementJwk = { kty: "EC", crv: "P-256", x: x.key_agreement_public_key_jwk.x, y: x.key_agreement_public_key_jwk.y };
          const proofMessage = ["neo-device-key-agreement/v1","ECDH-P256/HKDF-SHA256/AES-256-GCM",claims.sub,deviceId,JSON.stringify(agreementJwk)].join("\\n");
          const proofValid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, signingKey, b64u(x.key_agreement_proof).buffer, enc.encode(proofMessage));
          if (!proofValid) return fail(401, "key_agreement_proof_invalid", "The ECDH public key was not signed by this enrolled device identity");
        } catch {
          return fail(400, "invalid_key_agreement", "The ECDH enrollment proof is malformed");
        }
      }
      await env.DB.prepare("INSERT OR IGNORE INTO accounts(account_id, created_at, status) VALUES(?, ?, 'active')").bind(claims.sub, now()).run();
      const accountRow = await env.DB.prepare("SELECT status FROM accounts WHERE account_id = ?")
        .bind(claims.sub).first<{ status: string }>();
      if (!accountRow || accountRow.status !== "active") {
        return fail(403, "account_inactive", "Account is not active");
      }
      await enforceAccountRateLimit(claims.sub, env);
      const existingDevice = await env.DB.prepare(
        "SELECT account_id, public_key_jwk, platform, revoked_at, approval_status FROM devices WHERE device_id = ?",
      ).bind(deviceId).first<{account_id:string;public_key_jwk:string;platform:string;revoked_at:number|null;approval_status:"pending"|"approved"|"rejected"}>();
      const browserGoogleLogin = x.platform === "browser" &&
        (claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com");
      if (browserGoogleLogin && !isSameOriginBrowserRequest(req)) {
        return fail(403, "origin_rejected", "Google browser enrollment must be same-origin");
      }
      if (browserGoogleLogin || !existingDevice) {
        if (!await consumeGoogleLoginChallenge(claims, env)) {
          return fail(401, "oidc_challenge_invalid", "Google sign-in challenge is missing, expired or already used; sign in again");
        }
      }
      if (existingDevice) {
        let existingKey: JsonWebKey | null = null;
        try { existingKey = JSON.parse(existingDevice.public_key_jwk) as JsonWebKey; } catch {}
        const sameKey = existingKey?.kty === "EC" && existingKey.crv === "P-256" &&
          existingKey.x === x.public_key_jwk.x && existingKey.y === x.public_key_jwk.y;
        if (existingDevice.account_id !== claims.sub || !sameKey || (x.platform === "browser" && existingDevice.platform !== "browser")) {
          return fail(409, "device_id_conflict", "Device ID is already bound to a different account or key");
        }
        if (existingDevice.revoked_at !== null) {
          return fail(409, "device_revoked", "This device identity was revoked; create a new local device identity to enrol again");
        }
        if (existingDevice.approval_status !== "approved") {
          if (existingDevice.approval_status === "rejected") return json({ device_id: deviceId, account_id: claims.sub, status: "rejected" }, 200);
          const challengeId = x.pairing_challenge ? id().replace(/-/g,"") : null;
          const challengeHash = x.pairing_challenge ? await sha256Hex(x.pairing_challenge) : null;
          const statements = [];
          if (x.key_agreement_public_key_jwk) {
            const canonical = JSON.stringify({ kty:"EC", crv:"P-256", x:x.key_agreement_public_key_jwk.x, y:x.key_agreement_public_key_jwk.y });
            const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(canonical)));
            const fingerprint = "ecdh.p256." + Array.from(digest.slice(0,24), byte => byte.toString(16).padStart(2,"0")).join("");
            statements.push(env.DB.prepare("INSERT INTO device_key_agreement_public_keys(account_id,device_id,protocol,algorithm,public_key_jwk,fingerprint,created_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(account_id,device_id) DO UPDATE SET public_key_jwk=excluded.public_key_jwk,fingerprint=excluded.fingerprint,created_at=excluded.created_at WHERE device_key_agreement_public_keys.fingerprint=excluded.fingerprint")
              .bind(claims.sub,deviceId,"neo-device-key-agreement/v1","ECDH-P256/HKDF-SHA256/AES-256-GCM",canonical,fingerprint,now()));
          }
          if (challengeId && challengeHash) statements.push(
            env.DB.prepare("INSERT INTO device_pairing_challenges(challenge_id,account_id,requester_device_id,challenge_hash,expires_at,consumed_at,approved_by_device_id,created_at) VALUES(?,?,?,?,?,NULL,NULL,?)")
              .bind(challengeId,claims.sub,deviceId,challengeHash,now()+300,now()),
          );
          if (statements.length) {
            const result = await env.DB.batch(statements).catch(() => null);
            if (!result || result.some((item,index) => item.meta.changes !== 1))
              return fail(409,"device_pairing_refresh_failed","A fresh device pairing challenge could not be issued safely");
          }
          return json({ device_id: deviceId, account_id: claims.sub, status: "pending",
            ...(challengeId ? { pairing_challenge_id: challengeId, pairing_expires_at: now()+300 } : {}) }, 200);
        }
        if (x.platform === "browser" && (claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com")) {
          const session = await issueBrowserSession(env, claims.sub, deviceId, x.public_key_jwk as JsonWebKey);
          return json({ device_id: deviceId, account_id: claims.sub, status: "enrolled", session_type: "browser" }, 200, {
            "set-cookie": browserSessionCookieHeader(session.token, browserSessionAbsoluteSeconds),
          });
        }
        return json({ device_id: deviceId, account_id: claims.sub, status: "enrolled" }, 200);
      }
      const createdAt = now();
      const enrollmentAuditId = id();
      const pairingChallengeId = x.pairing_challenge ? id().replace(/-/g,"") : null;
      const pairingChallengeHash = x.pairing_challenge ? await sha256Hex(x.pairing_challenge) : null;
      const enrollmentStatements = [
        env.DB.prepare("INSERT INTO devices(device_id, account_id, label, platform, public_key_jwk, capabilities_json, created_at, approval_status, approved_at) SELECT ?,?,?,?,?,?,?,CASE WHEN EXISTS(SELECT 1 FROM devices WHERE account_id=? AND approval_status='approved' AND revoked_at IS NULL) THEN 'pending' ELSE 'approved' END,CASE WHEN EXISTS(SELECT 1 FROM devices WHERE account_id=? AND approval_status='approved' AND revoked_at IS NULL) THEN NULL ELSE ? END")
          .bind(deviceId, claims.sub, x.label, x.platform, JSON.stringify(x.public_key_jwk), JSON.stringify(x.capabilities.slice(0,32)), createdAt, claims.sub, claims.sub, createdAt),
        env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,created_at) SELECT ?,?,?,CASE WHEN approval_status='approved' THEN 'device.enrolled' ELSE 'device.enrollment.pending' END,? FROM devices WHERE device_id=? AND account_id=? AND changes()=1")
          .bind(enrollmentAuditId, claims.sub, deviceId, createdAt, deviceId, claims.sub),
        ...(x.key_agreement_public_key_jwk ? [env.DB.prepare("INSERT INTO device_key_agreement_public_keys(account_id,device_id,protocol,algorithm,public_key_jwk,fingerprint,created_at) VALUES(?,?,?,?,?,?,?)")
          .bind(claims.sub, deviceId, "neo-device-key-agreement/v1", "ECDH-P256/HKDF-SHA256/AES-256-GCM",
            JSON.stringify({kty:"EC",crv:"P-256",x:x.key_agreement_public_key_jwk.x,y:x.key_agreement_public_key_jwk.y}),
            "ecdh.p256."+Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(JSON.stringify({kty:"EC",crv:"P-256",x:x.key_agreement_public_key_jwk.x,y:x.key_agreement_public_key_jwk.y}))))).slice(0,24).map(byte=>byte.toString(16).padStart(2,"0")).join(""),
            createdAt)] : []),
      ];
      if (pairingChallengeId && pairingChallengeHash) enrollmentStatements.push(
        env.DB.prepare("INSERT INTO device_pairing_challenges(challenge_id,account_id,requester_device_id,challenge_hash,expires_at,consumed_at,approved_by_device_id,created_at) SELECT ?,?,?,?,?,NULL,NULL,? FROM devices WHERE device_id=? AND account_id=? AND approval_status='pending'")
          .bind(pairingChallengeId,claims.sub,deviceId,pairingChallengeHash,createdAt+300,createdAt,deviceId,claims.sub),
      );
      const enrollmentResults = await env.DB.batch(enrollmentStatements).catch(() => null);
      if (!enrollmentResults) return fail(500, "device_enrollment_failed", "Device enrollment could not be committed safely");
      if (enrollmentResults[0].meta.changes !== 1) return fail(409, "device_enrolment_conflict", "Device could not be enrolled safely; retry sign-in");
      if (enrollmentResults[1].meta.changes !== 1) return fail(500, "device_enrollment_audit_failed", "Device enrollment audit could not be committed safely");
      const created = await env.DB.prepare("SELECT approval_status FROM devices WHERE device_id=? AND account_id=?").bind(deviceId, claims.sub).first<{approval_status:"pending"|"approved"|"rejected"}>();
      const approvalStatus = created?.approval_status || "pending";
      if (x.key_agreement_public_key_jwk && enrollmentResults[2]?.meta.changes !== 1)
        return fail(500,"device_key_agreement_enrollment_failed","The pending device ECDH public key could not be stored safely");
      if (approvalStatus === "pending" && pairingChallengeId && enrollmentResults[enrollmentResults.length-1]?.meta.changes !== 1)
        return fail(500,"device_pairing_challenge_failed","The one-use pairing challenge could not be stored safely");
      if (approvalStatus === "approved" && x.platform === "browser" && (claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com")) {
        const session = await issueBrowserSession(env, claims.sub, deviceId, x.public_key_jwk as JsonWebKey);
        return json({ device_id: deviceId, account_id: claims.sub, status: "enrolled", session_type: "browser" }, 201, {
          "set-cookie": browserSessionCookieHeader(session.token, browserSessionAbsoluteSeconds),
        });
      }
      return json({ device_id: deviceId, account_id: claims.sub, status: approvalStatus === "approved" ? "enrolled" : approvalStatus, approval_status: approvalStatus,
        ...(approvalStatus === "pending" && pairingChallengeId ? { pairing_challenge_id: pairingChallengeId, pairing_expires_at: createdAt+300 } : {}) }, 201);
    } catch (e) {
      if (e instanceof RateLimitExceeded) return fail(429, "rate_limited", "Account request rate limit exceeded; retry after the current minute");
      return fail(401, "enrolment_failed", e instanceof Error ? e.message : "Device enrolment failed");
    }
  }
  let auth: { account: string; device: Device };
  try { auth = await authenticate(req, env); } catch (e) {
    if (e instanceof RateLimitExceeded) return fail(429, "rate_limited", "Account request rate limit exceeded; retry after the current minute");
    const message = e instanceof Error ? e.message : "Authentication failed";
    const normalizedMessage = message.toLowerCase();
    return fail(normalizedMessage.includes("revoked") || normalizedMessage.includes("not enrolled") || normalizedMessage.includes("approval") || normalizedMessage.includes("cross-origin") || normalizedMessage.includes("device mismatch") || normalizedMessage.includes("key changed") ? 403 : 401, "unauthorized", message);
  }
  const { account, device } = auth;
  try {
    if (path === "/devices/heartbeat" && req.method === "POST") {
      return json({ device_id: device.device_id, status: "active", last_seen_at: now(), server_time: now() });
    }
    if (path === "/devices" && req.method === "GET") {
      const result = await env.DB.prepare("SELECT device_id, label, platform, capabilities_json, created_at, last_seen_at, revoked_at, approval_status FROM devices WHERE account_id = ? ORDER BY created_at").bind(account).all();
      const devices = result.results.map((row: any) => {
        let capabilities: string[] = [];
        try { const parsed = JSON.parse(row.capabilities_json || "[]"); if (isValidCapabilityList(parsed)) capabilities = parsed; } catch {}
        return {
          device_id: row.device_id, label: row.label, platform: row.platform, capabilities,
          status: row.revoked_at !== null ? "revoked" : row.approval_status,
          presence: row.revoked_at !== null ? "revoked" : row.approval_status !== "approved" ? row.approval_status : (row.last_seen_at !== null && Number(row.last_seen_at) >= now() - 90 ? "online" : "offline"),
          created_at: row.created_at, last_seen_at: row.last_seen_at,
        };
      });
      return json({ devices });
    }
    if (path === "/devices" && req.method === "POST") {
      const x = await bodyJson<any>(req, env);
      if (typeof x.label !== "string" || x.label.length < 1 || x.label.length > 80 || !["android","ios","windows","macos","linux","browser","other"].includes(x.platform) || !x.public_key_jwk || x.public_key_jwk.kty !== "EC" || x.public_key_jwk.crv !== "P-256" || !isValidCapabilityList(x.capabilities)) return fail(400,"invalid_device","Invalid device registration");
      // The authenticated x-neo-device-id identifies the trusted caller; the
      // newly enrolled device must receive its own server-generated identifier.
      const deviceId = id().replace(/-/g,"");
      const createdAt = now();
      const enrollmentAuditId = id();
      const enrollmentResults = await env.DB.batch([
        env.DB.prepare("INSERT INTO devices(device_id, account_id, label, platform, public_key_jwk, capabilities_json, created_at, approval_status) VALUES(?,?,?,?,?,?,?,'pending')")
          .bind(deviceId,account,x.label,x.platform,JSON.stringify(x.public_key_jwk),JSON.stringify(x.capabilities.slice(0,32)),createdAt),
        env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,created_at) SELECT ?,?,?,?,? WHERE changes()=1")
          .bind(enrollmentAuditId,account,deviceId,"device.enrollment.pending",createdAt),
      ]).catch(() => null);
      if (!enrollmentResults) return fail(500, "device_enrollment_failed", "Device enrollment could not be committed safely");
      if (enrollmentResults[0].meta.changes !== 1) return fail(409, "device_enrolment_conflict", "Device could not be enrolled safely; retry");
      if (enrollmentResults[1].meta.changes !== 1) return fail(500, "device_enrollment_audit_failed", "Device enrollment audit could not be committed safely");
      return json({ device_id: deviceId, account_id: account, status: "pending" },201);
    }
    const approval = path.match(/^\/devices\/([A-Za-z0-9_-]{16,128})\/(approve|reject)$/);
    if (approval && req.method === "POST") {
      const targetId = approval[1];
      if (targetId === device.device_id) return fail(409, "self_approval_forbidden", "A device cannot approve or reject itself");
      const action = approval[2];
      const x = await bodyJson<any>(req, env);
      const timestamp = now();
      const auditEventId = id();
      if (action === "reject") {
        const rejected = await env.DB.batch([
          env.DB.prepare("UPDATE devices SET approval_status='rejected',rejected_at=?,rejected_by_device_id=? WHERE device_id=? AND account_id=? AND revoked_at IS NULL AND approval_status='pending'")
            .bind(timestamp,device.device_id,targetId,account),
          env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,created_at) SELECT ?,?,?,?,? WHERE changes()=1")
            .bind(auditEventId,account,targetId,"device.rejected",timestamp),
        ]).catch(() => null);
        if (!rejected) return fail(500, "device_approval_failed", "Device rejection could not be committed safely");
        if (rejected[0].meta.changes !== 1) return fail(409, "device_not_pending", "Device is not pending approval or is no longer available");
        if (rejected[1].meta.changes !== 1) return fail(500, "device_approval_audit_failed", "Device rejection audit could not be committed safely");
        return json({ device_id: targetId, status: "rejected", reviewed_by_device_id: device.device_id });
      }
      const currentKey = await env.DB.prepare("SELECT key_version,state FROM account_memory_keys WHERE account_id=? ORDER BY key_version DESC LIMIT 1")
        .bind(account).first<{ key_version: number; state: string }>();
      if (currentKey?.state === "rotating") return fail(423,"memory_key_rotation_required","Finish account memory-key rotation before approving another device");
      const hasChallenge = x?.pairing_challenge_id !== undefined || x?.pairing_challenge !== undefined;
      if (hasChallenge && (!/^[A-Za-z0-9_-]{16,128}$/.test(x.pairing_challenge_id || "") ||
          !canonicalBase64Url(x.pairing_challenge,32))) return fail(400,"invalid_pairing_challenge","A valid one-use device pairing challenge is required");
      if (currentKey?.state === "active" && !hasChallenge)
        return fail(409,"pairing_challenge_required","Scan the pending device's one-use pairing QR before approving it");
      let challengeHash: string | null = null;
      if (hasChallenge) {
        challengeHash = await sha256Hex(x.pairing_challenge);
        const challenge = await env.DB.prepare("SELECT challenge_id FROM device_pairing_challenges WHERE challenge_id=? AND account_id=? AND requester_device_id=? AND challenge_hash=? AND expires_at>? AND consumed_at IS NULL")
          .bind(x.pairing_challenge_id,account,targetId,challengeHash,timestamp).first<{ challenge_id: string }>();
        if (!challenge) return fail(409,"pairing_challenge_invalid","The device pairing challenge is expired, already used, or does not match this device");
      }
      let envelope: any = null;
      if (currentKey?.state === "active") {
        if (x.key_version !== currentKey.key_version ||
            !validMemoryKeyEnvelope(x.envelope,account,targetId,currentKey.key_version))
          return fail(400,"invalid_memory_key_envelope","Device approval requires an envelope for the current account memory key");
        const recipientKey = await env.DB.prepare("SELECT fingerprint FROM device_key_agreement_public_keys WHERE account_id=? AND device_id=? AND revoked_at IS NULL")
          .bind(account,targetId).first<{ fingerprint: string }>();
        if (!recipientKey) return fail(409,"recipient_key_missing","Pending device has no authenticated ECDH public key for memory-key pairing");
        envelope = x.envelope;
      } else if (x.envelope !== undefined || x.key_version !== undefined) {
        return fail(400,"unexpected_memory_key_envelope","An account memory key envelope was supplied before memory-key initialization");
      }
      const deviceUpdate = hasChallenge
        ? env.DB.prepare("UPDATE devices SET approval_status='approved',approved_at=?,approved_by_device_id=? WHERE device_id=? AND account_id=? AND revoked_at IS NULL AND approval_status='pending' AND EXISTS (SELECT 1 FROM device_pairing_challenges WHERE challenge_id=? AND account_id=? AND requester_device_id=? AND challenge_hash=? AND expires_at>? AND consumed_at IS NULL)")
            .bind(timestamp,device.device_id,targetId,account,x.pairing_challenge_id,account,targetId,challengeHash,timestamp)
        : env.DB.prepare("UPDATE devices SET approval_status='approved',approved_at=?,approved_by_device_id=? WHERE device_id=? AND account_id=? AND revoked_at IS NULL AND approval_status='pending'")
            .bind(timestamp,device.device_id,targetId,account);
      const statements = [deviceUpdate];
      if (envelope) statements.push(
        env.DB.prepare("INSERT INTO memory_key_envelopes(account_id,recipient_device_id,key_version,protocol,algorithm,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext,created_by_device_id,created_at) SELECT ?,?,?,?,?,?,?,?,?,?,? FROM devices WHERE device_id=? AND account_id=? AND approval_status='approved' AND approved_by_device_id=? AND changes()=1")
          .bind(account,targetId,currentKey!.key_version,envelope.protocol,envelope.algorithm,JSON.stringify(envelope.ephemeral_public_key_jwk),envelope.hkdf_salt,b64u(envelope.nonce),b64u(envelope.ciphertext),device.device_id,timestamp,targetId,account,device.device_id),
      );
      if (hasChallenge) statements.push(
        env.DB.prepare("UPDATE device_pairing_challenges SET consumed_at=?,approved_by_device_id=? WHERE challenge_id=? AND account_id=? AND requester_device_id=? AND challenge_hash=? AND expires_at>? AND consumed_at IS NULL AND EXISTS (SELECT 1 FROM devices WHERE device_id=? AND account_id=? AND approval_status='approved' AND approved_by_device_id=?)")
          .bind(timestamp,device.device_id,x.pairing_challenge_id,account,targetId,challengeHash,timestamp,targetId,account,device.device_id),
      );
      statements.push(
        env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,event_metadata_json,created_at) SELECT ?,?,?,?, ?,? WHERE EXISTS (SELECT 1 FROM devices WHERE device_id=? AND account_id=? AND approval_status='approved' AND approved_by_device_id=?) AND (?=0 OR EXISTS (SELECT 1 FROM device_pairing_challenges WHERE challenge_id=? AND consumed_at=? AND approved_by_device_id=?))")
          .bind(auditEventId,account,targetId,"device.approved",JSON.stringify({ memory_key_envelope_distributed: Boolean(envelope), key_version: envelope ? currentKey?.key_version : null }),timestamp,targetId,account,device.device_id,hasChallenge?1:0,x.pairing_challenge_id||"",timestamp,device.device_id),
      );
      const transitionResults = await env.DB.batch(statements).catch(() => null);
      if (!transitionResults) return fail(500, "device_approval_failed", "Device approval and pairing could not be committed safely");
      if (transitionResults[0].meta.changes !== 1) return fail(409, "device_not_pending", "Device is not pending approval or its pairing challenge is no longer valid");
      let resultIndex = 1;
      if (envelope) {
        if (transitionResults[resultIndex++]?.meta.changes !== 1) return fail(500,"memory_key_envelope_failed","Device approval did not commit its memory-key envelope");
      }
      if (hasChallenge) {
        if (transitionResults[resultIndex++]?.meta.changes !== 1) return fail(409,"pairing_challenge_consumed","The one-use device pairing challenge could not be consumed");
      }
      if (transitionResults[resultIndex]?.meta.changes !== 1) return fail(500, "device_approval_audit_failed", "Device approval audit could not be committed safely");
      return json({ device_id: targetId, status: "approved", reviewed_by_device_id: device.device_id, memory_key_envelope_distributed: Boolean(envelope) });
    }
    const revoke = path.match(/^\/devices\/([A-Za-z0-9_-]{16,128})$/);
    if (revoke && req.method === "DELETE") {
      const revokedAt = now();
      const revokeAuditId = id();
      const revokeResults = await env.DB.batch([
        env.DB.prepare("UPDATE devices SET revoked_at = ? WHERE device_id = ? AND account_id = ? AND revoked_at IS NULL")
          .bind(revokedAt,revoke[1],account),
        env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,created_at) SELECT ?,?,?,?,? WHERE changes()=1")
          .bind(revokeAuditId,account,revoke[1],"device.revoked",revokedAt),
        env.DB.prepare("UPDATE browser_sessions SET revoked_at=? WHERE device_id=? AND account_id=? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM audit_events WHERE event_id=? AND account_id=? AND device_id=? AND event_type='device.revoked')")
          .bind(revokedAt,revoke[1],account,revokeAuditId,account,revoke[1]),
        env.DB.prepare("UPDATE memory_key_envelopes SET revoked_at=? WHERE account_id=? AND recipient_device_id=? AND revoked_at IS NULL")
          .bind(revokedAt,account,revoke[1]),
        env.DB.prepare("UPDATE account_memory_keys SET state='rotating' WHERE account_id=? AND state='active' AND EXISTS (SELECT 1 FROM memory_key_envelopes WHERE account_id=? AND recipient_device_id=? AND revoked_at=?)")
          .bind(account,account,revoke[1],revokedAt),
        env.DB.prepare("UPDATE device_key_agreement_public_keys SET revoked_at=? WHERE account_id=? AND device_id=? AND revoked_at IS NULL")
          .bind(revokedAt,account,revoke[1]),
      ]).catch(() => null);
      if (!revokeResults) return fail(500,"device_revocation_failed","Device revocation could not be committed safely");
      if (!revokeResults[0].meta.changes) return fail(404,"not_found","Device not found");
      if (revokeResults[1].meta.changes !== 1) return fail(500,"device_revocation_audit_failed","Device revocation audit could not be committed safely");
      return new Response(null,{status:204,headers:{...apiSecurityHeaders,"cache-control":"no-store"}});
    }
    if (path === "/devices/key-agreement" && req.method === "POST") {
      const x = await bodyJson<any>(req, env);
      const jwk = x?.public_key_jwk as JsonWebKey | undefined;
      if (!jwk || x?.protocol !== "neo-device-key-agreement/v1" || x?.algorithm !== "ECDH-P256/HKDF-SHA256/AES-256-GCM" ||
          !validEcdhPublicJwk(jwk)) {
        return fail(400, "invalid_key_agreement", "A public P-256 ECDH key and supported protocol are required");
      }
      let imported: CryptoKey;
      try { imported = await crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, []); }
      catch { return fail(400, "invalid_key_agreement", "The ECDH public key is not a valid P-256 point"); }
      if (imported.type !== "public") return fail(400, "invalid_key_agreement", "Private key material is not accepted");
      const canonical = JSON.stringify({ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y });
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(canonical)));
      const fingerprint = "ecdh.p256." + Array.from(digest.slice(0, 24), byte => byte.toString(16).padStart(2, "0")).join("");
      const row = await env.DB.prepare("SELECT capabilities_json FROM devices WHERE device_id=? AND account_id=? AND revoked_at IS NULL")
        .bind(device.device_id, account).first<{ capabilities_json: string }>();
      if (!row) return fail(403, "device_unavailable", "The authenticated device is not active");
      const rawCapabilities = typeof row.capabilities_json === "string" ? row.capabilities_json : "[]";
      let capabilities: string[];
      try {
        const parsed = JSON.parse(rawCapabilities);
        if (!isValidCapabilityList(parsed)) return fail(409, "invalid_device_capabilities", "The stored device capability list is invalid");
        capabilities = parsed;
      } catch {
        return fail(409, "invalid_device_capabilities", "The stored device capability list is invalid");
      }
      const prior = capabilities.find(item => item.startsWith("ecdh.p256."));
      if (prior && prior !== fingerprint) return fail(409, "key_agreement_conflict", "This device already has a different ECDH key bound; explicit recovery is required");
      const updated = [...capabilities.filter(item => !item.startsWith("ecdh.p256.")), fingerprint];
      if (!isValidCapabilityList(updated)) return fail(409, "capability_limit", "The device capability list cannot accept the key binding");
      const timestamp = now();
      let writes: D1Result[];
      try {
        writes = await env.DB.batch([
          env.DB.prepare("UPDATE devices SET capabilities_json=? WHERE device_id=? AND account_id=? AND revoked_at IS NULL AND capabilities_json=?")
            .bind(JSON.stringify(updated), device.device_id, account, rawCapabilities),
          env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,created_at) SELECT ?,?,?,?,? WHERE changes()=1")
            .bind(id(), account, device.device_id, "device.key_agreement.bound", timestamp),
          env.DB.prepare("INSERT INTO device_key_agreement_public_keys(account_id,device_id,protocol,algorithm,public_key_jwk,fingerprint,created_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(account_id,device_id) DO UPDATE SET protocol=excluded.protocol,algorithm=excluded.algorithm,public_key_jwk=excluded.public_key_jwk,fingerprint=excluded.fingerprint,created_at=excluded.created_at,revoked_at=NULL WHERE device_key_agreement_public_keys.fingerprint=excluded.fingerprint")
            .bind(account, device.device_id, x.protocol, x.algorithm, canonical, fingerprint, timestamp),
        ]);
      } catch {
        return fail(500, "key_agreement_audit_failed", "Device key binding could not be stored and audited safely");
      }
      if (writes[0]?.meta.changes !== 1) return fail(409, "key_agreement_conflict", "The device key binding changed concurrently; retry after refreshing device state");
      if (writes[1]?.meta.changes !== 1 || writes[2]?.meta.changes !== 1) return fail(500, "key_agreement_audit_failed", "Device key binding could not be stored and audited safely");
      return json({ status: "bound", protocol: x.protocol, fingerprint });
    }
    const deviceAgreementRead = path.match(/^\/devices\/([A-Za-z0-9_-]{16,128})\/key-agreement$/);
    if (deviceAgreementRead && req.method === "GET") {
      const target = await env.DB.prepare("SELECT d.approval_status,d.revoked_at,k.public_key_jwk,k.fingerprint FROM devices d JOIN device_key_agreement_public_keys k ON k.account_id=d.account_id AND k.device_id=d.device_id WHERE d.device_id=? AND d.account_id=?")
        .bind(deviceAgreementRead[1], account).first<any>();
      if (!target || target.revoked_at !== null) return fail(404, "not_found", "Device key agreement is unavailable");
      if (target.approval_status === "rejected") return fail(409, "device_not_approved", "Rejected devices cannot receive memory keys");
      return json({ device_id: deviceAgreementRead[1], public_key_jwk: JSON.parse(target.public_key_jwk), fingerprint: target.fingerprint });
    }
    if (path === "/memory/keys/initialize" && req.method === "POST") {
      const x = await bodyJson<any>(req, env);
      const version = x?.key_version;
      if (version !== 1 || x?.recovery_confirmed !== true ||
          !validMemoryKeyEnvelope(x?.envelope, account, device.device_id, version) ||
          !validMemoryRecoveryEnvelope(x?.recovery_envelope, account, version)) {
        return fail(400, "invalid_memory_key_setup", "First-device setup requires version 1, a device envelope, a recovery envelope, and explicit recovery confirmation");
      }
      const bound = await env.DB.prepare("SELECT fingerprint FROM device_key_agreement_public_keys WHERE account_id=? AND device_id=? AND revoked_at IS NULL")
        .bind(account, device.device_id).first<{ fingerprint: string }>();
      if (!bound) return fail(409, "device_key_agreement_required", "Bind this device's ECDH public key before initializing account memory");
      const existing = await env.DB.prepare("SELECT key_version,state FROM account_memory_keys WHERE account_id=? ORDER BY key_version DESC LIMIT 1")
        .bind(account).first<{ key_version: number; state: string }>();
      if (existing) return fail(409, "memory_key_already_initialized", "Account memory key is already initialized; use the recovery or rotation flow");
      const timestamp = now(), auditId = id();
      let writes: D1Result[];
      try {
        writes = await env.DB.batch([
          env.DB.prepare("INSERT INTO account_memory_keys(account_id,key_version,state,created_by_device_id,created_at,activated_at) VALUES(?,1,'active',?,?,?)")
            .bind(account, device.device_id, timestamp, timestamp),
          env.DB.prepare("INSERT INTO memory_key_envelopes(account_id,recipient_device_id,key_version,protocol,algorithm,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext,created_by_device_id,created_at) VALUES(?,?,1,?,?,?,?,?,?,?,?)")
            .bind(account, device.device_id, x.envelope.protocol, x.envelope.algorithm, JSON.stringify(x.envelope.ephemeral_public_key_jwk), x.envelope.hkdf_salt, b64u(x.envelope.nonce), b64u(x.envelope.ciphertext), device.device_id, timestamp),
          env.DB.prepare("INSERT INTO memory_key_recovery_envelopes(account_id,key_version,protocol,algorithm,nonce,ciphertext,user_confirmed_at,created_at) VALUES(?,1,?,?,?,?,?,?)")
            .bind(account, x.recovery_envelope.protocol, x.recovery_envelope.algorithm, b64u(x.recovery_envelope.nonce), b64u(x.recovery_envelope.ciphertext), timestamp, timestamp),
          env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,event_metadata_json,created_at) VALUES(?,?,?,?,?,?)")
            .bind(auditId, account, device.device_id, "memory.key.initialized", JSON.stringify({ key_version: 1, recovery_confirmed: true }), timestamp),
        ]);
      } catch {
        return fail(409, "memory_key_initialization_conflict", "Account memory key setup could not be committed; refresh state before retrying");
      }
      if (writes.some(result => result.meta.changes !== 1)) return fail(500, "memory_key_initialization_failed", "Account memory key setup was not fully committed");
      return json({ status: "initialized", key_version: 1, recovery_confirmed: true }, 201);
    }
    if (path === "/memory/keys" && req.method === "GET") {
      const requestedVersion = new URL(req.url).searchParams.get("version");
      const active = requestedVersion && /^\d+$/.test(requestedVersion)
        ? await env.DB.prepare("SELECT key_version,state FROM account_memory_keys WHERE account_id=? AND key_version=? AND state IN ('active','rotating')")
            .bind(account, Number(requestedVersion)).first<{ key_version: number; state: string }>()
        : await env.DB.prepare("SELECT key_version,state FROM account_memory_keys WHERE account_id=? AND state IN ('active','rotating') ORDER BY key_version DESC LIMIT 1")
            .bind(account).first<{ key_version: number; state: string }>();
      if (!active) return requestedVersion
        ? fail(404,"memory_key_version_unavailable","The requested memory-key version is retired or unavailable")
        : json({ initialized: false, key_version: null, state: "uninitialized", envelope: null });
      const envelope = await env.DB.prepare("SELECT protocol,algorithm,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext FROM memory_key_envelopes WHERE account_id=? AND recipient_device_id=? AND key_version=? AND revoked_at IS NULL")
        .bind(account, device.device_id, active.key_version).first<any>();
      if (!envelope) return fail(404, "memory_key_envelope_missing", "No memory key envelope is available for this device and version");
      return json({ initialized: true, key_version: active.key_version, state: active.state, envelope: {
        protocol: envelope.protocol, algorithm: envelope.algorithm, account_id: account,
        recipient_device_id: device.device_id, key_version: active.key_version,
        ephemeral_public_key_jwk: JSON.parse(envelope.ephemeral_public_key_jwk),
        hkdf_salt: envelope.hkdf_salt, nonce: encodeBytesBase64Url(new Uint8Array(envelope.nonce)),
        ciphertext: encodeBytesBase64Url(new Uint8Array(envelope.ciphertext)),
      }});
    }
    if (path === "/memory/keys/recovery" && req.method === "GET") {
      const recovery = await env.DB.prepare("SELECT r.protocol,r.algorithm,r.nonce,r.ciphertext,r.key_version FROM memory_key_recovery_envelopes r JOIN account_memory_keys k ON k.account_id=r.account_id AND k.key_version=r.key_version WHERE r.account_id=? AND k.state IN ('active','rotating') ORDER BY r.key_version DESC LIMIT 1")
        .bind(account).first<any>();
      if (!recovery) return fail(404, "memory_recovery_unavailable", "No active memory recovery package is available");
      return json({ protocol: recovery.protocol, algorithm: recovery.algorithm, account_id: account, key_version: recovery.key_version,
        nonce: encodeBytesBase64Url(new Uint8Array(recovery.nonce)), ciphertext: encodeBytesBase64Url(new Uint8Array(recovery.ciphertext)) });
    }
    if (path === "/memory/keys/rotation/start" && req.method === "POST") {
      const x = await bodyJson<any>(req, env);
      const latestKey = await env.DB.prepare("SELECT key_version,state FROM account_memory_keys WHERE account_id=? ORDER BY key_version DESC LIMIT 1")
        .bind(account).first<{ key_version: number; state: string }>();
      if (!latestKey || latestKey.state !== "rotating") return fail(409,"memory_rotation_not_required","A revoked-device rotation is not pending");
      const priorRotation = latestKey.key_version > 1
        ? await env.DB.prepare("SELECT key_version,state FROM account_memory_keys WHERE account_id=? AND key_version=?")
            .bind(account,latestKey.key_version-1).first<{ key_version: number; state: string }>()
        : null;
      const existingRotation = priorRotation?.state === "rotating";
      const oldVersion = existingRotation ? latestKey.key_version-1 : latestKey.key_version;
      const newVersion = existingRotation ? latestKey.key_version : latestKey.key_version+1;
      if (x?.key_version !== newVersion || x?.recovery_confirmed !== true ||
          !validMemoryRecoveryEnvelope(x?.recovery_envelope,account,newVersion) ||
          !Array.isArray(x?.envelopes) || x.envelopes.length < 1 || x.envelopes.length > 32) {
        return fail(400,"invalid_memory_rotation_setup","Rotation requires the next key version, a confirmed recovery envelope, and envelopes for all trusted devices");
      }
      const pending = await env.DB.prepare("SELECT COUNT(*) AS count FROM memory_records m WHERE m.account_id=? AND m.revision=(SELECT MAX(h.revision) FROM memory_records h WHERE h.account_id=m.account_id AND h.memory_id=m.memory_id) AND m.trust_state='pending'")
        .bind(account).first<{ count: number }>();
      if ((pending?.count || 0) > 0) return fail(409,"pending_memories_must_be_resolved","Approve or reject all pending memory revisions before rotating the account key");
      const trusted = await env.DB.prepare("SELECT d.device_id,k.fingerprint FROM devices d LEFT JOIN device_key_agreement_public_keys k ON k.account_id=d.account_id AND k.device_id=d.device_id AND k.revoked_at IS NULL WHERE d.account_id=? AND d.approval_status='approved' AND d.revoked_at IS NULL")
        .bind(account).all<{ device_id: string; fingerprint: string | null }>();
      const trustedIds = trusted.results.map(row=>row.device_id).sort();
      const suppliedIds = x.envelopes.map((item:any)=>item?.recipient_device_id).sort();
      if (trusted.results.some(row=>!row.fingerprint) || trustedIds.length !== suppliedIds.length ||
          trustedIds.some((id:string,index:number)=>id!==suppliedIds[index]) || !trustedIds.includes(device.device_id)) {
        return fail(409,"rotation_device_set_changed","Rotation envelopes must cover every active approved device exactly once");
      }
      for (const item of x.envelopes) {
        if (!validMemoryKeyEnvelope(item?.envelope,account,item.recipient_device_id,newVersion))
          return fail(400,"invalid_memory_key_envelope","A rotation envelope is malformed or bound to the wrong device");
      }
      const timestamp=now();
      const statements = [
        env.DB.prepare("INSERT INTO account_memory_keys(account_id,key_version,state,created_by_device_id,created_at) VALUES(?,?,'rotating',?,?) ON CONFLICT(account_id,key_version) DO NOTHING")
          .bind(account,newVersion,device.device_id,timestamp),
      ];
      for (const item of x.envelopes) statements.push(
        env.DB.prepare("INSERT INTO memory_key_envelopes(account_id,recipient_device_id,key_version,protocol,algorithm,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext,created_by_device_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,recipient_device_id,key_version) DO UPDATE SET protocol=excluded.protocol,algorithm=excluded.algorithm,ephemeral_public_key_jwk=excluded.ephemeral_public_key_jwk,hkdf_salt=excluded.hkdf_salt,nonce=excluded.nonce,ciphertext=excluded.ciphertext,created_by_device_id=excluded.created_by_device_id,created_at=excluded.created_at,revoked_at=NULL")
          .bind(account,item.recipient_device_id,newVersion,item.envelope.protocol,item.envelope.algorithm,JSON.stringify(item.envelope.ephemeral_public_key_jwk),item.envelope.hkdf_salt,b64u(item.envelope.nonce),b64u(item.envelope.ciphertext),device.device_id,timestamp),
      );
      statements.push(
        env.DB.prepare("INSERT INTO memory_key_recovery_envelopes(account_id,key_version,protocol,algorithm,nonce,ciphertext,user_confirmed_at,created_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(account_id,key_version) DO UPDATE SET protocol=excluded.protocol,algorithm=excluded.algorithm,nonce=excluded.nonce,ciphertext=excluded.ciphertext,user_confirmed_at=excluded.user_confirmed_at,created_at=excluded.created_at")
          .bind(account,newVersion,x.recovery_envelope.protocol,x.recovery_envelope.algorithm,b64u(x.recovery_envelope.nonce),b64u(x.recovery_envelope.ciphertext),timestamp,timestamp),
        env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,event_metadata_json,created_at) VALUES(?,?,?,?,?,?)")
          .bind(id(),account,device.device_id,"memory.key.rotation.started",JSON.stringify({from_key_version:oldVersion,to_key_version:newVersion,trusted_device_count:trustedIds.length}),timestamp),
      );
      try { await env.DB.batch(statements); }
      catch { return fail(409,"memory_rotation_setup_conflict","Rotation setup could not be committed; refresh key and device state before retrying"); }
      return json({status:"rotating",from_key_version:oldVersion,key_version:newVersion,trusted_device_count:trustedIds.length},202);
    }
    if (path === "/memory/keys/rotation/item" && req.method === "POST") {
      const x = await bodyJson<any>(req,env);
      if (typeof x?.memory_id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(x.memory_id) ||
          !Number.isSafeInteger(x.expected_revision) || x.expected_revision < 1 ||
          !Number.isSafeInteger(x.key_version) || x.key_version < 2 ||
          !validCipher({memory_id:x.memory_id,payload_ciphertext:x.payload_ciphertext,payload_nonce:x.payload_nonce,key_version:x.key_version})) {
        return fail(400,"invalid_rotation_memory","A valid approved-memory ciphertext and expected revision are required");
      }
      const current = await env.DB.prepare("SELECT key_version,state FROM account_memory_keys WHERE account_id=? ORDER BY key_version DESC LIMIT 1")
        .bind(account).first<{key_version:number;state:string}>();
      const old = await env.DB.prepare("SELECT key_version,state FROM account_memory_keys WHERE account_id=? AND key_version=?")
        .bind(account,x.key_version-1).first<{key_version:number;state:string}>();
      if (!current || current.key_version!==x.key_version || current.state!=="rotating" || old?.state!=="rotating")
        return fail(409,"memory_rotation_not_active","The requested key version is not the active rotation target");
      const latest = await env.DB.prepare("SELECT revision,trust_state,key_version FROM memory_records WHERE account_id=? AND memory_id=? ORDER BY revision DESC LIMIT 1")
        .bind(account,x.memory_id).first<{revision:number;trust_state:string;key_version:number}>();
      if (latest?.trust_state==="approved" && latest.key_version===x.key_version)
        return json({status:"already_rotated",memory_id:x.memory_id,revision:latest.revision,key_version:x.key_version});
      if (!latest || latest.trust_state!=="approved" || latest.key_version!==x.key_version-1)
        return fail(409,"memory_rotation_source_changed","Only the latest approved revision encrypted with the previous key can be rotated");
      if (latest.revision!==x.expected_revision)
        return fail(409,"revision_conflict","Memory changed during key rotation; refresh the latest revision and retry");
      const timestamp=now();
      let writes:D1Result[];
      try {
        writes=await env.DB.batch([
          env.DB.prepare("INSERT INTO memory_records(memory_id,revision,account_id,trust_state,payload_ciphertext,payload_nonce,key_version,source_device_id,source_kind,created_at,updated_at) SELECT ?,?,?,'approved',?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM memory_records WHERE account_id=? AND memory_id=? AND revision=? AND trust_state='approved' AND key_version=?)")
            .bind(x.memory_id,latest.revision+1,account,b64u(x.payload_ciphertext),b64u(x.payload_nonce),x.key_version,device.device_id,"key_rotation",timestamp,timestamp,account,x.memory_id,latest.revision,x.key_version-1),
          env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,event_metadata_json,created_at) SELECT ?,?,?,?,?,? WHERE changes()=1")
            .bind(id(),account,device.device_id,"memory.key.rotation.item",JSON.stringify({memory_id:x.memory_id,revision:latest.revision+1,key_version:x.key_version}),timestamp),
        ]);
      } catch { return fail(409,"memory_rotation_item_conflict","Memory rotation item conflicted; refresh and retry"); }
      if (writes[0]?.meta.changes!==1 || writes[1]?.meta.changes!==1)
        return fail(409,"memory_rotation_item_conflict","Memory changed during rotation; refresh and retry");
      return json({status:"rotated",memory_id:x.memory_id,revision:latest.revision+1,key_version:x.key_version},201);
    }
    if (path === "/memory/keys/rotation/finalize" && req.method === "POST") {
      const x = await bodyJson<any>(req,env);
      if (!Number.isSafeInteger(x?.key_version) || x.key_version<2)
        return fail(400,"invalid_memory_rotation","A valid rotation key version is required");
      const newKey=await env.DB.prepare("SELECT key_version,state FROM account_memory_keys WHERE account_id=? AND key_version=?")
        .bind(account,x.key_version).first<{key_version:number;state:string}>();
      const oldKey=await env.DB.prepare("SELECT key_version,state FROM account_memory_keys WHERE account_id=? AND key_version=?")
        .bind(account,x.key_version-1).first<{key_version:number;state:string}>();
      if (!newKey || newKey.state!=="rotating" || oldKey?.state!=="rotating")
        return fail(409,"memory_rotation_not_active","The requested key version is not awaiting finalization");
      const pending=await env.DB.prepare("SELECT COUNT(*) AS count FROM memory_records m WHERE m.account_id=? AND m.revision=(SELECT MAX(h.revision) FROM memory_records h WHERE h.account_id=m.account_id AND h.memory_id=m.memory_id) AND m.trust_state='pending'")
        .bind(account).first<{count:number}>();
      if ((pending?.count||0)>0) return fail(409,"pending_memories_must_be_resolved","Pending memory revisions must be resolved before rotation finalization");
      const remaining=await env.DB.prepare("SELECT COUNT(*) AS count FROM memory_records m WHERE m.account_id=? AND m.revision=(SELECT MAX(h.revision) FROM memory_records h WHERE h.account_id=m.account_id AND h.memory_id=m.memory_id) AND m.trust_state='approved' AND m.key_version<>?")
        .bind(account,x.key_version).first<{count:number}>();
      if ((remaining?.count||0)>0) return json({status:"rotating",key_version:x.key_version,remaining:remaining?.count||0},202);
      const timestamp=now();
      let writes:D1Result[];
      try {
        writes=await env.DB.batch([
          env.DB.prepare("UPDATE account_memory_keys SET state='retired',retired_at=? WHERE account_id=? AND key_version=? AND state='rotating'")
            .bind(timestamp,account,x.key_version-1),
          env.DB.prepare("UPDATE account_memory_keys SET state='active',activated_at=? WHERE account_id=? AND key_version=? AND state='rotating'")
            .bind(timestamp,account,x.key_version),
          env.DB.prepare("UPDATE memory_key_envelopes SET revoked_at=? WHERE account_id=? AND key_version=? AND revoked_at IS NULL")
            .bind(timestamp,account,x.key_version-1),
          env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,event_metadata_json,created_at) VALUES(?,?,?,?,?,?)")
            .bind(id(),account,device.device_id,"memory.key.rotation.completed",JSON.stringify({from_key_version:x.key_version-1,to_key_version:x.key_version}),timestamp),
        ]);
      } catch { return fail(500,"memory_rotation_finalize_failed","Memory-key rotation could not be finalized safely"); }
      if (writes.some(result=>result.meta.changes!==1)) return fail(500,"memory_rotation_finalize_failed","Memory-key rotation finalization was incomplete");
      return json({status:"active",key_version:x.key_version});
    }
    if (path === "/memory/keys/envelopes" && req.method === "POST") {
      const x = await bodyJson<any>(req, env);
      const targetId = x?.recipient_device_id;
      const version = x?.key_version;
      if (typeof targetId !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(targetId) ||
          !Number.isSafeInteger(version) || version < 1 ||
          !validMemoryKeyEnvelope(x?.envelope, account, targetId, version)) {
        return fail(400, "invalid_memory_key_envelope", "A valid recipient-bound account memory key envelope is required");
      }
      const active = await env.DB.prepare("SELECT key_version,state FROM account_memory_keys WHERE account_id=? ORDER BY key_version DESC LIMIT 1")
        .bind(account).first<{ key_version: number; state: string }>();
      if (!active || active.state !== "active" || active.key_version !== version) return fail(409, "memory_key_rotation_required", "Only the current active memory key version can be distributed");
      const recipient = await env.DB.prepare("SELECT approval_status,revoked_at FROM devices WHERE account_id=? AND device_id=?")
        .bind(account, targetId).first<{ approval_status: string; revoked_at: number | null }>();
      if (!recipient || recipient.revoked_at !== null || recipient.approval_status !== "approved") return fail(403, "recipient_not_trusted", "Memory keys can only be distributed to an approved, active device");
      const recipientKey = await env.DB.prepare("SELECT fingerprint FROM device_key_agreement_public_keys WHERE account_id=? AND device_id=? AND revoked_at IS NULL")
        .bind(account, targetId).first<{ fingerprint: string }>();
      if (!recipientKey) return fail(409, "recipient_key_missing", "The recipient device has no active ECDH key binding");
      const timestamp = now();
      try {
        const writes = await env.DB.batch([
          env.DB.prepare("INSERT INTO memory_key_envelopes(account_id,recipient_device_id,key_version,protocol,algorithm,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext,created_by_device_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,recipient_device_id,key_version) DO UPDATE SET protocol=excluded.protocol,algorithm=excluded.algorithm,ephemeral_public_key_jwk=excluded.ephemeral_public_key_jwk,hkdf_salt=excluded.hkdf_salt,nonce=excluded.nonce,ciphertext=excluded.ciphertext,created_by_device_id=excluded.created_by_device_id,created_at=excluded.created_at,revoked_at=NULL")
            .bind(account, targetId, version, x.envelope.protocol, x.envelope.algorithm, JSON.stringify(x.envelope.ephemeral_public_key_jwk), x.envelope.hkdf_salt, b64u(x.envelope.nonce), b64u(x.envelope.ciphertext), device.device_id, timestamp),
          env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,event_metadata_json,created_at) SELECT ?,?,?,?,?,? WHERE changes()=1")
            .bind(id(), account, device.device_id, "memory.key.envelope_distributed", JSON.stringify({ recipient_device_id: targetId, key_version: version }), timestamp),
        ]);
        if (writes[0]?.meta.changes !== 1 || writes[1]?.meta.changes !== 1) return fail(409, "memory_key_envelope_conflict", "Envelope distribution was not committed and audited");
      } catch {
        return fail(409, "memory_key_envelope_conflict", "Envelope distribution conflicted; refresh device and key state");
      }
      return json({ status: "distributed", recipient_device_id: targetId, key_version: version }, 201);
    }
    if (path === "/memory" && req.method === "GET") {
      const token = url.searchParams.get("cursor");
      const cursorRowId = token ? decodeMemoryCursor(token) : 0;
      if (cursorRowId === null) return fail(400, "invalid_cursor", "Invalid memory sync cursor");
      const includePending = url.searchParams.get("include_pending") === "true";
      const pendingState = includePending ? "pending" : "approved";
      const rows = await env.DB.prepare("SELECT rowid AS sync_id, memory_id, revision, trust_state, payload_ciphertext, payload_nonce, key_version, source_device_id, source_kind, created_at, updated_at, tombstoned_at FROM memory_records WHERE account_id = ? AND rowid > ? AND (trust_state IN ('approved','deleted') OR (? = 1 AND trust_state IN ('pending','rejected','quarantined'))) ORDER BY rowid LIMIT 200").bind(account,cursorRowId,includePending ? 1 : 0).all();
      const last = rows.results.length ? rows.results[rows.results.length - 1] as any : null;
      const next = last ? encodeMemoryCursor(Number(last.sync_id)) : null;
      const records = rows.results.map((row: any) => ({
        ...row,
        payload_ciphertext: encodeBytesBase64Url(new Uint8Array(row.payload_ciphertext)),
        payload_nonce: encodeBytesBase64Url(new Uint8Array(row.payload_nonce)),
      }));
      return json({ records, next_cursor: next });
    }
    if (path === "/memory" && req.method === "POST") {
      const x = await bodyJson<any>(req,env);
      if (!validCipher(x) || typeof x.memory_id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(x.memory_id)) return fail(400,"invalid_memory","Invalid encrypted memory payload");
      const activeMemoryKey = await env.DB.prepare("SELECT key_version,state FROM account_memory_keys WHERE account_id=? ORDER BY key_version DESC LIMIT 1")
        .bind(account).first<{ key_version: number; state: string }>();
      if (activeMemoryKey && (activeMemoryKey.state !== "active" || activeMemoryKey.key_version !== x.key_version))
        return fail(423, "memory_key_rotation_required", "Account memory key is rotating or the payload uses a stale key version");
      const t=now();
      const sourceKind=String(x.source_kind || "user").slice(0,40);
      const expectedRevision=x.expected_revision;
      if(expectedRevision!==undefined&&(!Number.isSafeInteger(expectedRevision)||expectedRevision<0))
        return fail(400,"invalid_revision","expected_revision must be a non-negative safe integer");
      const idempotencyKey=req.headers.get("idempotency-key")||"";
      if(idempotencyKey){
        if(!/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey))return fail(400,"idempotency_required","A valid Idempotency-Key is required");
        const requestHash=await sha256Hex(JSON.stringify({memory_id:x.memory_id,payload_ciphertext:x.payload_ciphertext,payload_nonce:x.payload_nonce,key_version:x.key_version,source_kind:sourceKind,expected_revision:expectedRevision??null}));
        const findPrior=async()=>env.DB.prepare("SELECT i.memory_id,i.revision,i.request_hash,m.trust_state,m.created_at,m.updated_at FROM memory_write_idempotency i JOIN memory_records m ON m.account_id=i.account_id AND m.memory_id=i.memory_id AND m.revision=i.revision WHERE i.account_id=? AND i.idempotency_key=?").bind(account,idempotencyKey).first<any>();
        const prior=await findPrior();
        if(prior){
          if(prior.memory_id!==x.memory_id||prior.request_hash!==requestHash)return fail(409,"idempotency_conflict","Idempotency-Key was already used for a different memory payload");
          return json({memory_id:prior.memory_id,revision:prior.revision,trust_state:prior.trust_state,created_at:prior.created_at,updated_at:prior.updated_at},200);
        }
        const latestMemory=await env.DB.prepare("SELECT trust_state FROM memory_records WHERE account_id=? AND memory_id=? ORDER BY revision DESC LIMIT 1")
          .bind(account,x.memory_id).first<{trust_state:string}>();
        if(latestMemory?.trust_state==="deleted")return fail(409,"memory_deleted","A deleted memory ID cannot be reused; create a new memory ID");
        try{
          await env.DB.batch([
            env.DB.prepare(expectedRevision===undefined
              ? "INSERT INTO memory_records(memory_id,revision,account_id,trust_state,payload_ciphertext,payload_nonce,key_version,source_device_id,source_kind,created_at,updated_at) SELECT ?, COALESCE(MAX(revision),0)+1, ?, 'pending', ?, ?, ?, ?, ?, ?, ? FROM memory_records WHERE account_id=? AND memory_id=?"
              : "INSERT INTO memory_records(memory_id,revision,account_id,trust_state,payload_ciphertext,payload_nonce,key_version,source_device_id,source_kind,created_at,updated_at) SELECT ?, COALESCE(MAX(revision),0)+1, ?, 'pending', ?, ?, ?, ?, ?, ?, ? FROM memory_records WHERE account_id=? AND memory_id=? HAVING COALESCE(MAX(revision),0)=?")
              .bind(...(expectedRevision===undefined
                ? [x.memory_id,account,b64u(x.payload_ciphertext),b64u(x.payload_nonce),x.key_version,device.device_id,sourceKind,t,t,account,x.memory_id]
                : [x.memory_id,account,b64u(x.payload_ciphertext),b64u(x.payload_nonce),x.key_version,device.device_id,sourceKind,t,t,account,x.memory_id,expectedRevision])),
            env.DB.prepare(expectedRevision===undefined
              ? "INSERT INTO memory_write_idempotency(account_id,idempotency_key,memory_id,revision,request_hash,created_at) SELECT ?,?,?,MAX(revision),?,? FROM memory_records WHERE account_id=? AND memory_id=? AND changes()=1"
              : "INSERT INTO memory_write_idempotency(account_id,idempotency_key,memory_id,revision,request_hash,created_at) SELECT ?,?,?,MAX(revision),?,? FROM memory_records WHERE account_id=? AND memory_id=? AND changes()=1 HAVING MAX(revision)=?")
              .bind(...(expectedRevision===undefined
                ? [account,idempotencyKey,x.memory_id,requestHash,t,account,x.memory_id]
                : [account,idempotencyKey,x.memory_id,requestHash,t,account,x.memory_id,expectedRevision+1])),
          ]);
        }catch{
          const raced=await findPrior();
          if(raced&&raced.memory_id===x.memory_id&&raced.request_hash===requestHash)
            return json({memory_id:raced.memory_id,revision:raced.revision,trust_state:raced.trust_state,created_at:raced.created_at,updated_at:raced.updated_at},200);
          if(raced)return fail(409,"idempotency_conflict","Idempotency-Key was already used for a different memory payload");
          return fail(409,"revision_conflict","Memory revision could not be allocated; retry the request");
        }
        const saved=await findPrior();
        if(!saved)return fail(409,"revision_conflict","Memory revision could not be allocated; retry the request");
        return json({memory_id:saved.memory_id,revision:saved.revision,trust_state:saved.trust_state,created_at:saved.created_at,updated_at:saved.updated_at},201);
      }
      const inserted=await env.DB.prepare(expectedRevision===undefined
        ? "INSERT INTO memory_records(memory_id,revision,account_id,trust_state,payload_ciphertext,payload_nonce,key_version,source_device_id,source_kind,created_at,updated_at) SELECT ?, COALESCE(MAX(revision),0)+1, ?, 'pending', ?, ?, ?, ?, ?, ?, ? FROM memory_records WHERE account_id=? AND memory_id=? RETURNING revision"
        : "INSERT INTO memory_records(memory_id,revision,account_id,trust_state,payload_ciphertext,payload_nonce,key_version,source_device_id,source_kind,created_at,updated_at) SELECT ?, COALESCE(MAX(revision),0)+1, ?, 'pending', ?, ?, ?, ?, ?, ?, ? FROM memory_records WHERE account_id=? AND memory_id=? HAVING COALESCE(MAX(revision),0)=? RETURNING revision")
        .bind(...(expectedRevision===undefined
          ? [x.memory_id,account,b64u(x.payload_ciphertext),b64u(x.payload_nonce),x.key_version,device.device_id,sourceKind,t,t,account,x.memory_id]
          : [x.memory_id,account,b64u(x.payload_ciphertext),b64u(x.payload_nonce),x.key_version,device.device_id,sourceKind,t,t,account,x.memory_id,expectedRevision])).first<{revision:number}>();
      const first=expectedRevision===undefined ? (inserted || await env.DB.prepare("INSERT INTO memory_records(memory_id,revision,account_id,trust_state,payload_ciphertext,payload_nonce,key_version,source_device_id,source_kind,created_at,updated_at) VALUES(?,1,?,'pending',?,?,?,?,?,?,?) RETURNING revision")
        .bind(x.memory_id,account,b64u(x.payload_ciphertext),b64u(x.payload_nonce),x.key_version,device.device_id,sourceKind,t,t).first<{revision:number}>()) : inserted;
      if (!first) return fail(409,"revision_conflict","Memory revision could not be allocated; retry the request");
      return json({memory_id:x.memory_id,revision:first.revision,trust_state:"pending",created_at:t,updated_at:t},201);
    }
    const approve = path.match(/^\/memory\/([A-Za-z0-9_-]{1,128})\/approve$/);
    if (approve && req.method === "POST") {
      const rotationKeys=await env.DB.prepare("SELECT COUNT(*) AS count FROM account_memory_keys WHERE account_id=? AND state='rotating'")
        .bind(account).first<{count:number}>();
      if ((rotationKeys?.count||0)>1) return fail(423,"memory_key_rotation_in_progress","Memory review is paused while account key rotation is running");
      const expected=Number((req.headers.get("if-match")||"").replaceAll('"',""));
      if (!Number.isInteger(expected) || expected < 1) return fail(428,"precondition_required","If-Match revision is required");
      const t=now();
      const r=await env.DB.prepare("INSERT INTO memory_records(memory_id,revision,account_id,trust_state,payload_ciphertext,payload_nonce,key_version,source_device_id,source_kind,created_at,updated_at) SELECT memory_id, revision+1, account_id, 'approved', payload_ciphertext, payload_nonce, key_version, source_device_id, source_kind, created_at, ? FROM memory_records WHERE account_id=? AND memory_id=? AND revision=? AND trust_state='pending' AND NOT EXISTS (SELECT 1 FROM memory_records newer WHERE newer.account_id=? AND newer.memory_id=? AND newer.revision=?)").bind(t,account,approve[1],expected,account,approve[1],expected+1).run();
      if (!r.meta.changes) return fail(409,"revision_conflict","Memory is not pending at the expected revision");
      await env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,event_metadata_json,created_at) VALUES(?,?,?,?,?,?)").bind(id(),account,device.device_id,"memory.approved",JSON.stringify({memory_id:approve[1],revision:expected+1}),t).run();
      return json({memory_id:approve[1],revision:expected+1,trust_state:"approved",updated_at:t});
    }
    const reject = path.match(/^\/memory\/([A-Za-z0-9_-]{1,128})\/reject$/);
    if (reject && req.method === "POST") {
      const rotationKeys=await env.DB.prepare("SELECT COUNT(*) AS count FROM account_memory_keys WHERE account_id=? AND state='rotating'")
        .bind(account).first<{count:number}>();
      if ((rotationKeys?.count||0)>1) return fail(423,"memory_key_rotation_in_progress","Memory review is paused while account key rotation is running");
      const expected=Number((req.headers.get("if-match")||"").replaceAll('"',""));
      if (!Number.isInteger(expected) || expected < 1) return fail(428,"precondition_required","If-Match revision is required");
      const t=now();
      const r=await env.DB.prepare("INSERT INTO memory_records(memory_id,revision,account_id,trust_state,payload_ciphertext,payload_nonce,key_version,source_device_id,source_kind,created_at,updated_at) SELECT memory_id, revision+1, account_id, 'rejected', payload_ciphertext, payload_nonce, key_version, source_device_id, source_kind, created_at, ? FROM memory_records WHERE account_id=? AND memory_id=? AND revision=? AND trust_state='pending' AND NOT EXISTS (SELECT 1 FROM memory_records newer WHERE newer.account_id=? AND newer.memory_id=? AND newer.revision=?)").bind(t,account,reject[1],expected,account,reject[1],expected+1).run();
      if (!r.meta.changes) return fail(409,"revision_conflict","Memory is not pending at the expected revision");
      await env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,event_metadata_json,created_at) VALUES(?,?,?,?,?,?)").bind(id(),account,device.device_id,"memory.rejected",JSON.stringify({memory_id:reject[1],revision:expected+1}),t).run();
      return json({memory_id:reject[1],revision:expected+1,trust_state:"rejected",updated_at:t});
    }
    const remove = path.match(/^\/memory\/([A-Za-z0-9_-]{1,128})$/);
    if (remove && req.method === "DELETE") {
      const rotationKeys=await env.DB.prepare("SELECT COUNT(*) AS count FROM account_memory_keys WHERE account_id=? AND state='rotating'")
        .bind(account).first<{count:number}>();
      if ((rotationKeys?.count||0)>1) return fail(423,"memory_key_rotation_in_progress","Memory deletion is paused while account key rotation is running");
      const expected=Number((req.headers.get("if-match")||"").replaceAll('"',""));
      if (!Number.isInteger(expected) || expected < 1) return fail(428,"precondition_required","If-Match revision is required");
      const latest=await env.DB.prepare("SELECT MAX(revision) AS revision FROM memory_records WHERE account_id=? AND memory_id=?").bind(account,remove[1]).first<{revision:number}>();
      if (latest?.revision !== expected) return fail(409,"revision_conflict","Stale memory revision");
      const row=await env.DB.prepare("SELECT payload_nonce,key_version FROM memory_records WHERE account_id=? AND memory_id=? AND revision=?").bind(account,remove[1],expected).first<any>();
      if (!row) return fail(404,"not_found","Memory not found");
      const t=now();
      await env.DB.prepare("INSERT INTO memory_records(memory_id,revision,account_id,trust_state,payload_ciphertext,payload_nonce,key_version,source_device_id,source_kind,created_at,updated_at,tombstoned_at) VALUES(?,?,?,'deleted',?,?,?,?,?,?,?,?)").bind(remove[1],expected+1,account,new Uint8Array([0]),row.payload_nonce,row.key_version,device.device_id,"tombstone",t,t,t).run();
      return new Response(null,{status:204,headers:{...apiSecurityHeaders,"cache-control":"no-store"}});
    }
    if (path === "/tasks" && req.method === "POST") {
      const x=await bodyJson<any>(req,env);
      if (!validCipher(x) || typeof x.task_kind!=="string" || !/^[a-z][a-z0-9_.-]{1,63}$/.test(x.task_kind)) return fail(400,"invalid_task","Task must contain encrypted payload and a valid task kind");
      const requiredCapabilities = x.required_capabilities === undefined ? [] : x.required_capabilities;
      if (!Array.isArray(requiredCapabilities) || requiredCapabilities.length > 32 ||
          requiredCapabilities.some((v: unknown) => typeof v !== "string" || !/^[a-z][a-z0-9_.-]{0,63}$/.test(v)) ||
          new Set(requiredCapabilities).size !== requiredCapabilities.length) return fail(400,"invalid_capabilities","required_capabilities must be up to 32 unique capability identifiers");
      const key=req.headers.get("idempotency-key")||"";
      if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) return fail(400,"idempotency_required","A valid Idempotency-Key is required");
      const requestHash=await sha256Hex(JSON.stringify({task_kind:x.task_kind,payload_ciphertext:x.payload_ciphertext,payload_nonce:x.payload_nonce,key_version:x.key_version,required_capabilities:requiredCapabilities}));
      const task=id();
      try {
        await env.DB.prepare("INSERT INTO task_leases(task_id,account_id,task_kind,state,idempotency_key,payload_ciphertext,payload_nonce,key_version,created_at,updated_at,required_capabilities_json,request_hash) VALUES(?,?,?,'queued',?,?,?,?,?,?,?,?)").bind(task,account,x.task_kind,key,b64u(x.payload_ciphertext),b64u(x.payload_nonce),x.key_version,now(),now(),JSON.stringify(requiredCapabilities),requestHash).run();
      } catch {
        const existing=await env.DB.prepare("SELECT task_id,state,request_hash FROM task_leases WHERE account_id=? AND idempotency_key=?").bind(account,key).first<any>();
        if (existing && existing.request_hash===requestHash) return json({task_id:existing.task_id,state:existing.state},200);
        if (existing) return fail(409,"idempotency_conflict","Idempotency-Key was already used for a different task payload");
        throw new Error("Task could not be queued");
      }
      return json({task_id:task,state:"queued"},202);
    }
    if (path === "/tasks/claim" && req.method === "POST") {
      const x=await bodyJson<any>(req,env);
      const leaseSeconds=Math.min(300,Math.max(30,Number(x.lease_seconds)||90));
      const t=now();
      await env.DB.prepare("UPDATE task_leases SET state='queued', assigned_device_id=NULL, lease_expires_at=NULL, updated_at=? WHERE account_id=? AND state IN ('leased','running') AND lease_expires_at IS NOT NULL AND lease_expires_at < ?").bind(t,account,t).run();
      const task=await env.DB.prepare("SELECT t.task_id,t.task_kind,t.payload_ciphertext,t.payload_nonce,t.key_version FROM task_leases t JOIN devices d ON d.device_id=? AND d.account_id=t.account_id WHERE t.account_id=? AND t.state='queued' AND NOT EXISTS (SELECT 1 FROM json_each(t.required_capabilities_json) required WHERE NOT EXISTS (SELECT 1 FROM json_each(d.capabilities_json) available WHERE available.value=required.value)) ORDER BY t.created_at LIMIT 1").bind(device.device_id,account).first<any>();
      if (!task) return json({task:null});
      const updated=await env.DB.prepare("UPDATE task_leases SET state='leased',assigned_device_id=?,lease_expires_at=?,updated_at=? WHERE task_id=? AND state='queued'").bind(device.device_id,t+leaseSeconds,t,task.task_id).run();
      return updated.meta.changes ? json({task:{
        ...task,
        payload_ciphertext: encodeBytesBase64Url(new Uint8Array(task.payload_ciphertext)),
        payload_nonce: encodeBytesBase64Url(new Uint8Array(task.payload_nonce)),
        state:"leased",
        lease_expires_at:t+leaseSeconds,
      }}) : json({task:null});
    }
    const taskPath=path.match(/^\/tasks\/([0-9a-f-]{36})$/);
    if (taskPath && req.method==="GET") {
      const task=await env.DB.prepare("SELECT task_id,task_kind,state,assigned_device_id,lease_expires_at,created_at,updated_at FROM task_leases WHERE task_id=? AND account_id=?").bind(taskPath[1],account).first();
      return task ? json(task) : fail(404,"not_found","Task not found");
    }
    if (taskPath && req.method==="PATCH") {
      const x=await bodyJson<any>(req,env);
      if (!["running","succeeded","failed","queued"].includes(x.state)) return fail(400,"invalid_state","Unsupported task transition");
      const result=await env.DB.prepare("UPDATE task_leases SET state=?,updated_at=?,lease_expires_at=CASE WHEN ?='queued' THEN NULL ELSE lease_expires_at END WHERE task_id=? AND account_id=? AND assigned_device_id=? AND state IN ('leased','running')").bind(x.state,now(),x.state,taskPath[1],account,device.device_id).run();
      return result.meta.changes ? json({task_id:taskPath[1],state:x.state}) : fail(409,"lease_conflict","Task lease is not owned by this device");
    }
    if (path === "/model/status" && req.method === "GET") return json(modelStatus(env));
    if (path === "/chat/completions" && req.method === "POST") return modelRoute(req,env,account);
    if (path === "/voice/transcribe" && req.method === "POST") return voiceRoute(req,env,"transcribe",account);
    if (path === "/voice/synthesize" && req.method === "POST") return voiceRoute(req,env,"synthesize",account);
    return fail(404,"not_found","Route not found");
  } catch(e) {
    const message=e instanceof Error?e.message:"Request failed";
    if (message==="Request body too large") return fail(413,"body_too_large",message);
    return fail(400,"bad_request",message);
  }
}
export function resolveModelRouting(model: unknown, allowFallback: unknown) {
  const requested = typeof model === "string" ? model.trim() : "";
  const explicit = requested.length > 0 && requested.toLowerCase() !== "auto";
  return {
    explicit,
    requestedModel: explicit ? requested : null,
    automaticFallback: !explicit && allowFallback !== false,
  };
}
export function modelRouteMetadata(
  providerName: string,
  primaryName: string,
  automaticRouting: boolean,
  primaryAvailable: boolean,
  fallbackReason: string,
  latencyMs: number,
) {
  const isPrimary = providerName === primaryName;
  const fallbackUsed = automaticRouting && primaryAvailable && !isPrimary;
  return {
    tier: isPrimary ? "primary" : "backup",
    fallback_used: fallbackUsed,
    fallback_reason: fallbackUsed ? fallbackReason : null,
    latency_ms: latencyMs,
    account_scope: "private",
  };
}

// Readiness diagnostics disclose only sanitized names and boolean configuration state. [provider identity verification]
export function modelStatus(env: Env) {
  const safeModelName = (name?: string) => name && /^[A-Za-z0-9._:/-]{1,120}$/.test(name) ? name : null;
  return {
    primary: { configured: Boolean(env.MODEL_PRIMARY_URL && env.MODEL_PRIMARY_API_KEY), configured_model: safeModelName(env.MODEL_PRIMARY_NAME) },
    backup: { configured: Boolean(env.MODEL_BACKUP_URL && env.MODEL_BACKUP_API_KEY), configured_model: safeModelName(env.MODEL_BACKUP_NAME) },
    keys_exposed: false,
    provider_urls_exposed: false,
  };
}


export function stagingReadiness(env: Env) {
  const exact = (key: keyof Env, expected: string) => env[key] === expected;
  const backupDisabled =
    !env.MODEL_BACKUP_URL &&
    !env.MODEL_BACKUP_API_KEY &&
    env.MODEL_BACKUP_NAME === "unset" &&
    Number(env.MODEL_BACKUP_INPUT_USD_MICROS_PER_1M || "0") === 0 &&
    Number(env.MODEL_BACKUP_OUTPUT_USD_MICROS_PER_1M || "0") === 0;
  const voiceDisabled =
    env.MODEL_PROVIDER_MODE === "gemini-free-tier" &&
    Number(env.VOICE_TRANSCRIBE_MAX_COST_USD_MICROS || "0") === 0 &&
    Number(env.VOICE_SYNTHESIS_MAX_COST_USD_MICROS || "0") === 0;
  const guardrailsMatch =
    exact("MAX_REQUESTS_PER_MINUTE", "10") &&
    exact("MAX_MONTHLY_SPEND_USD_MICROS", "50000") &&
    exact("MAX_MONTHLY_INPUT_TOKENS", "100000") &&
    exact("MAX_MONTHLY_OUTPUT_TOKENS", "20000") &&
    exact("MODEL_PRIMARY_INPUT_USD_MICROS_PER_1M", "500000") &&
    exact("MODEL_PRIMARY_OUTPUT_USD_MICROS_PER_1M", "3000000");
  const modelMatches =
    env.MODEL_PROVIDER_MODE === "gemini-free-tier" &&
    env.MODEL_PRIMARY_NAME === GEMINI_FREE_TIER_MODEL &&
    env.MODEL_PRIMARY_URL === GEMINI_FREE_TIER_BASE_URL;
  const primaryConfigured = Boolean(env.MODEL_PRIMARY_URL && env.MODEL_PRIMARY_API_KEY);
  const configurationValid = geminiFreeTierConfigurationError(env) === null &&
    backupDisabled && voiceDisabled && guardrailsMatch && primaryConfigured;
  return {
    environment: env.NEO_ENV || "unset",
    build_commit: env.NEO_BUILD_COMMIT || null,
    provider_mode: env.MODEL_PROVIDER_MODE === "gemini-free-tier" ? "gemini-free-tier" : "other",
    configured_model: env.MODEL_PRIMARY_NAME === GEMINI_FREE_TIER_MODEL ? GEMINI_FREE_TIER_MODEL : null,
    primary_configured: primaryConfigured,
    model_matches_approved_policy: modelMatches,
    backup_disabled: backupDisabled,
    voice_disabled: voiceDisabled,
    monthly_guardrails_match: guardrailsMatch,
    configuration_valid: configurationValid,
    secrets_exposed: false,
    provider_urls_exposed: false,
  };
}

export function providerReportedModel(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const model = (payload as { model?: unknown }).model;
  return typeof model === "string" && /^[A-Za-z0-9._:/-]{1,120}$/.test(model) ? model : null;
}

export function providerResponseSettlement(
  geminiFreeTier: boolean,
  reportedModel: string | null,
  actual: { spentMicros: number; inputTokens: number; outputTokens: number },
  reserved: { spentMicros: number; inputTokens: number; outputTokens: number },
) {
  const identityMismatch = geminiFreeTier && reportedModel !== GEMINI_FREE_TIER_MODEL;
  const amounts = identityMismatch ? reserved : actual;
  return { identityMismatch, ...amounts };
}

type Provider = {
  url?: string;
  name: string;
  key?: string;
  inputRate?: number | null;
  outputRate?: number | null;
};
async function modelRoute(req:Request,env:Env,account:string):Promise<Response>{
  const x=await bodyJson<any>(req,env);
  if (!Array.isArray(x.messages) || x.messages.length<1 || x.messages.length>100) return fail(400,"invalid_messages","messages must contain 1–100 entries");
  if (x.model !== undefined && typeof x.model !== "string") return fail(400,"invalid_model","model must be a string");
  if (x.allow_fallback !== undefined && typeof x.allow_fallback !== "boolean") return fail(400,"invalid_fallback_policy","allow_fallback must be a boolean");
  if (x.neo_memory_opt_in !== undefined && typeof x.neo_memory_opt_in !== "boolean") return fail(400,"invalid_memory_opt_in","neo_memory_opt_in must be a boolean");
  if (x.neo_memory_opt_in === true && env.MEMORY_PROVIDER_OPT_IN !== "true")
    return fail(403,"memory_provider_opt_in_required","Approved memory cannot be forwarded to a model provider until the owner enables the reviewed provider privacy policy");
  const geminiFreeTier = env.MODEL_PROVIDER_MODE === "gemini-free-tier";
  if (geminiFreeTier) {
    const configurationError = geminiFreeTierConfigurationError(env);
    if (configurationError) return fail(503,"gemini_free_tier_configuration_invalid",configurationError);
    if (x.allow_fallback === true) return fail(400,"fallback_disabled","Gemini Free Tier mode permits primary-only inference; fallback is disabled");
    if (x.model !== undefined && x.model !== "auto" && x.model !== GEMINI_FREE_TIER_MODEL) return fail(400,"model_unavailable","Only the approved Gemini Free Tier model is available");
  }
  const routing=resolveModelRouting(x.model,x.allow_fallback);
  const primary:Provider={url:env.MODEL_PRIMARY_URL,name:env.MODEL_PRIMARY_NAME||"primary",key:env.MODEL_PRIMARY_API_KEY,inputRate:positiveConfig(env.MODEL_PRIMARY_INPUT_USD_MICROS_PER_1M),outputRate:positiveConfig(env.MODEL_PRIMARY_OUTPUT_USD_MICROS_PER_1M)};
  const backup:Provider={url:env.MODEL_BACKUP_URL,name:env.MODEL_BACKUP_NAME||"backup",key:env.MODEL_BACKUP_API_KEY,inputRate:positiveConfig(env.MODEL_BACKUP_INPUT_USD_MICROS_PER_1M),outputRate:positiveConfig(env.MODEL_BACKUP_OUTPUT_USD_MICROS_PER_1M)};
  const choices=(geminiFreeTier?[primary]:[primary,backup]).filter(p=>p.url&&p.key);
  if (!choices.length) return fail(503,"model_unconfigured","No model provider is configured");
  if (new Set(choices.map(provider=>provider.name)).size !== choices.length) return fail(503,"model_configuration_invalid","Configured provider names must be unique");
  if (routing.explicit && !choices.some(p=>p.name===routing.requestedModel)) return fail(400,"model_unavailable","Explicitly requested model is not configured; no fallback was attempted");
  const candidates=routing.explicit
    ? choices.filter(p=>p.name===routing.requestedModel)
    : routing.automaticFallback ? choices : choices.filter(p=>p.name===primary.name);
  if (!candidates.length) return fail(503,"model_unconfigured","No primary model is configured and automatic fallback is disabled");
  const configuredOutput=positiveConfig(env.MAX_OUTPUT_TOKENS)||1024;
  const requestedOutput=x.max_completion_tokens ?? x.max_tokens ?? configuredOutput;
  if (!Number.isSafeInteger(requestedOutput) || requestedOutput<1 || requestedOutput>configuredOutput) return fail(400,"invalid_token_limit","Requested output tokens exceed the configured per-request maximum");
  const promptBytes=enc.encode(JSON.stringify(x)).byteLength;
  const maxPromptBytes=positiveConfig(env.MAX_PROMPT_BYTES)||128_000;
  if(promptBytes>maxPromptBytes)return fail(413,"prompt_too_large","Prompt exceeds the configured byte limit");
  if(candidates.some(p=>!p.inputRate||!p.outputRate))return fail(503,"spend_pricing_unconfigured","Every eligible provider must have positive, reviewed input and output pricing before use");
  const reservations=candidates.map(p=>({
    provider:p,
    maximum:costMicros(promptBytes,requestedOutput,p.inputRate!,p.outputRate!),
  }));
  const totalReserve=reservations.reduce((sum,item)=>sum+item.maximum,0);
  const reservedInputTokens=promptBytes*reservations.length;
  const reservedOutputTokens=requestedOutput*reservations.length;
  if(!Number.isSafeInteger(totalReserve)||totalReserve<=0||!Number.isSafeInteger(reservedInputTokens)||!Number.isSafeInteger(reservedOutputTokens))return fail(503,"spend_pricing_invalid","Provider spend/token reservation could not be calculated safely");
  const reservationId=await reserveProviderSpend(account,env,totalReserve,candidates.map(p=>p.name).join(","),reservedInputTokens,reservedOutputTokens);
  if(!reservationId)return fail(429,"spend_budget_exceeded","Monthly spend or token budget is unset or exhausted; no provider request was sent");
  let attemptedSpend=0,attemptedInputTokens=0,attemptedOutputTokens=0;
  let lastError="provider_unavailable";
  for(let i=0;i<reservations.length;i++){
    const {provider:p,maximum}=reservations[i];
    try{
      const started=Date.now();
      const forwarded:Record<string,unknown>={...x,model:p.name,stream:false};
      delete forwarded.allow_fallback;
      delete forwarded.neo_memory_opt_in;
      if(Object.prototype.hasOwnProperty.call(x,"max_completion_tokens")){
        forwarded.max_completion_tokens=requestedOutput;
        delete forwarded.max_tokens;
      }else{
        forwarded.max_tokens=requestedOutput;
      }
      const response=await fetch(p.url!.replace(/\/$/,"")+"/chat/completions",{method:"POST",headers:{"content-type":"application/json","authorization":"Bearer "+p.key!},body:JSON.stringify(forwarded),signal:AbortSignal.timeout(60_000)});
      if(!response.ok){
        attemptedSpend+=maximum;
        attemptedInputTokens+=promptBytes;
        attemptedOutputTokens+=requestedOutput;
        lastError="provider_http_"+response.status;
        if((response.status<500&&response.status!==429)||i===reservations.length-1){
          try{await settleProviderSpend(env,reservationId,attemptedSpend,attemptedInputTokens,attemptedOutputTokens);}catch{return fail(503,"spend_settlement_failed","Provider spend could not be reconciled; further inference is blocked");}
          return fail(502,"provider_error",lastError);
        }
        continue;
      }
      const payload=await response.json() as Record<string,unknown>;
      const usage=payload.usage as {prompt_tokens?:unknown;completion_tokens?:unknown}|undefined;
      const promptTokens=Number(usage?.prompt_tokens);
      const completionTokens=Number(usage?.completion_tokens);
      const usageValid=Number.isSafeInteger(promptTokens)&&promptTokens>=0&&Number.isSafeInteger(completionTokens)&&completionTokens>=0;
      const actualInputTokens=usageValid?promptTokens:promptBytes;
      const actualOutputTokens=usageValid?completionTokens:requestedOutput;
      const actualSpend=usageValid
        ? costMicros(actualInputTokens,actualOutputTokens,p.inputRate!,p.outputRate!)
        : maximum;
      const reportedModel=providerReportedModel(payload);
      const settlement=providerResponseSettlement(
        geminiFreeTier,
        reportedModel,
        {spentMicros:attemptedSpend+actualSpend,inputTokens:attemptedInputTokens+actualInputTokens,outputTokens:attemptedOutputTokens+actualOutputTokens},
        {spentMicros:attemptedSpend+maximum,inputTokens:attemptedInputTokens+promptBytes,outputTokens:attemptedOutputTokens+requestedOutput},
      );
      try{await settleProviderSpend(env,reservationId,settlement.spentMicros,settlement.inputTokens,settlement.outputTokens);}catch{return fail(503,"spend_settlement_failed","Provider spend/token usage could not be reconciled; further inference is blocked");}
      if (settlement.identityMismatch) {
        return fail(502,"provider_model_identity_mismatch","Gemini did not report the exact approved model identifier; the response was rejected");
      }
       return json({ ...payload, neo:{provider:p.name,configured_model:p.name,provider_reported_model:reportedModel,...modelRouteMetadata(p.name,primary.name,routing.automaticFallback,Boolean(primary.url&&primary.key),lastError,Date.now()-started)}});
    }catch(e){
      attemptedSpend+=maximum;
      attemptedInputTokens+=promptBytes;
      attemptedOutputTokens+=requestedOutput;
      lastError=e instanceof Error?e.name:"provider_network_error";
      if(routing.explicit||i===reservations.length-1){
        try{await settleProviderSpend(env,reservationId,attemptedSpend,attemptedInputTokens,attemptedOutputTokens);}catch{return fail(503,"spend_settlement_failed","Provider spend could not be reconciled; further inference is blocked");}
        return fail(502,"provider_error",lastError);
      }
    }
  }
  try{await settleProviderSpend(env,reservationId,attemptedSpend,attemptedInputTokens,attemptedOutputTokens);}catch{return fail(503,"spend_settlement_failed","Provider spend could not be reconciled; further inference is blocked");}
  return fail(502,"provider_error",lastError);
}
async function voiceRoute(req:Request,env:Env,mode:"transcribe"|"synthesize",account:string):Promise<Response>{
  if (env.MODEL_PROVIDER_MODE === "gemini-free-tier") return fail(503,"voice_disabled","Voice is disabled in Gemini Free Tier staging");
  const url=env.MODEL_PRIMARY_URL;
  const key=env.MODEL_PRIMARY_API_KEY;
  if(!url||!key)return fail(503,"voice_unconfigured","Voice provider is not configured");
  const maxCost=positiveConfig(mode==="transcribe"?env.VOICE_TRANSCRIBE_MAX_COST_USD_MICROS:env.VOICE_SYNTHESIS_MAX_COST_USD_MICROS);
  if(!maxCost)return fail(503,"voice_pricing_unconfigured","A reviewed maximum per-request voice cost is required before voice use");
  const reservationId=await reserveProviderSpend(account,env,maxCost,"voice:"+mode);
  if(!reservationId)return fail(429,"spend_budget_exceeded","Monthly provider spend budget is unset or exhausted; no voice request was sent");
  let data: Uint8Array;
  try { data=await readRequestBodyBounded(req,15_000_000); }
  catch { await settleProviderSpend(env,reservationId,0); return fail(413,"body_too_large","Voice payload exceeds 15 MB"); }
  const endpoint=mode==="transcribe"?"/audio/transcriptions":"/audio/speech";
  const bodyBytes = new Uint8Array(data.byteLength);
  bodyBytes.set(data);
  let body:BodyInit=bodyBytes.buffer;
  const headers:Record<string,string>={"authorization":"Bearer "+key};
  if(mode==="transcribe"){
    const form=new FormData();
    const contentType=req.headers.get("content-type")||"audio/webm";
    const extension=contentType.includes("wav")?"wav":contentType.includes("mpeg")?"mp3":"webm";
    form.append("file",new Blob([bodyBytes],{type:contentType}),"neo-audio."+extension);
    form.append("model","whisper-1");
    body=form;
  } else {
    headers["content-type"]="application/json";
  }
  let upstream:Response;
  try{
    upstream=await fetch(url.replace(/\/$/,"")+endpoint,{method:"POST",headers,body,signal:AbortSignal.timeout(90_000)});
  }catch{
    try{await settleProviderSpend(env,reservationId,maxCost);}catch{return fail(503,"spend_settlement_failed","Voice spend could not be reconciled; further inference is blocked");}
    return fail(502,"voice_provider_error","Voice provider request failed");
  }
  try{await settleProviderSpend(env,reservationId,maxCost);}catch{return fail(503,"spend_settlement_failed","Voice spend could not be reconciled; further inference is blocked");}
  return new Response(upstream.body,{status:upstream.status,headers:{...apiSecurityHeaders,"content-type":upstream.headers.get("content-type")||"application/octet-stream","cache-control":"no-store"}});
}
export async function cleanupExpiredDeviceNonces(env: Env): Promise<number> {
  const result = await env.DB.prepare("DELETE FROM device_nonces WHERE expires_at < ?").bind(now()).run();
  return Number(result.meta.changes || 0);
}
export async function cleanupExpiredBrowserSessions(env: Env): Promise<number> {
  const timestamp = now();
  const retentionCutoff = timestamp - 30 * 24 * 60 * 60;
  const result = await env.DB.prepare(
    "DELETE FROM browser_sessions WHERE (revoked_at IS NOT NULL AND revoked_at < ?) OR ((expires_at < ? OR absolute_expires_at < ?) AND created_at < ?)",
  ).bind(retentionCutoff, retentionCutoff, retentionCutoff, retentionCutoff).run();
  return Number(result.meta.changes || 0);
}

/**
 * Reconcile reservations left open by a Worker termination or lost upstream
 * response. Since provider billing may have happened even when our response
 * was lost, never release these holds: conservatively settle the full reserved
 * USD and token ceilings. A 30-minute age threshold avoids racing ordinary
 * provider requests; the conditional state predicate makes repeated cron runs
 * idempotent.
 */
export async function reconcileStaleProviderSpendReservations(
  env: Env,
  staleBefore = now() - 30 * 60,
  settledAt = now(),
): Promise<number> {
  const result = await env.DB.prepare(
    "UPDATE provider_spend_reservations SET state='settled', settled_microusd=reserved_microusd, settled_input_tokens=reserved_input_tokens, settled_output_tokens=reserved_output_tokens, settled_at=? WHERE state='reserved' AND created_at <= ?",
  ).bind(settledAt, staleBefore).run();
  return Number(result.meta.changes || 0);
}
export default {
  fetch: (req:Request,env:Env) => route(req,env),
  scheduled: async (_controller: ScheduledController, env: Env) => {
    await cleanupExpiredDeviceNonces(env);
    await cleanupExpiredBrowserSessions(env);
    await reconcileStaleProviderSpendReservations(env);
  },
};
