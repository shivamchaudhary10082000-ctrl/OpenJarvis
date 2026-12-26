export const KEY_AGREEMENT_PROTOCOL = "neo-device-key-agreement/v1" as const;
export const KEY_ENVELOPE_PROTOCOL = "neo-memory-envelope/v1" as const;
export const KEY_AGREEMENT_ALGORITHM = "ECDH-P256/HKDF-SHA256/AES-256-GCM" as const;
export type DeviceKeyAgreementIdentity = { privateKey: CryptoKey; publicKeyJwk: JsonWebKey };
export type AccountKeyEnvelope = { protocol: typeof KEY_ENVELOPE_PROTOCOL; algorithm: typeof KEY_AGREEMENT_ALGORITHM; account_id: string; recipient_device_id: string; key_version: number; ephemeral_public_key_jwk: JsonWebKey; hkdf_salt: string; nonce: string; ciphertext: string };
const encoder = new TextEncoder();
const toB64u = (bytes: Uint8Array) => { let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""); };
const fromB64u = (value: string) => {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid base64url value");
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4)), c => c.charCodeAt(0));
};
const ownedBuffer = (bytes: Uint8Array): ArrayBuffer => { const copy = new Uint8Array(bytes.byteLength); copy.set(bytes); return copy.buffer; };
export function canonicalEcdhPublicJwk(value: JsonWebKey): JsonWebKey {
  if (!value || value.kty !== "EC" || value.crv !== "P-256" || typeof value.x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value.x) || typeof value.y !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value.y) || typeof value.d === "string") throw new Error("Invalid P-256 ECDH public key");
  if (fromB64u(value.x).byteLength !== 32 || fromB64u(value.y).byteLength !== 32) throw new Error("Invalid P-256 ECDH coordinate length");
  return { kty: "EC", crv: "P-256", x: value.x, y: value.y };
}
export async function ecdhPublicKeyFingerprint(value: JsonWebKey): Promise<string> {
  const canonical = canonicalEcdhPublicJwk(value);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(canonical))));
  return "ecdh.p256." + Array.from(digest.slice(0, 24), byte => byte.toString(16).padStart(2, "0")).join("");
}
export async function createDeviceKeyAgreementIdentity(): Promise<DeviceKeyAgreementIdentity> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const publicKeyJwk = canonicalEcdhPublicJwk(await crypto.subtle.exportKey("jwk", pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  let privateKey: CryptoKey;
  try {
    privateKey = await crypto.subtle.importKey("jwk", privateJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  } finally { delete (privateJwk as Record<string, unknown>).d; }
  if (privateKey.extractable) throw new Error("ECDH device private key must be non-exportable");
  return { privateKey, publicKeyJwk };
}
function envelopeInfo(accountId: string, deviceId: string, keyVersion: number): string {
  if (!accountId || accountId.length > 255 || !/^[A-Za-z0-9_-]{16,128}$/.test(deviceId) || !Number.isSafeInteger(keyVersion) || keyVersion < 1) throw new Error("Invalid key-envelope identity");
  return ["neo-memory-envelope/v1", accountId, deviceId, String(keyVersion), KEY_AGREEMENT_ALGORITHM].join("\n");
}
function envelopeAad(accountId: string, deviceId: string, keyVersion: number, ephemeral: JsonWebKey, salt: string): Uint8Array {
  return encoder.encode(["neo-memory-envelope/v1", accountId, deviceId, String(keyVersion), KEY_AGREEMENT_ALGORITHM, JSON.stringify(canonicalEcdhPublicJwk(ephemeral)), salt].join("\n"));
}
async function deriveWrappingKey(privateKey: CryptoKey, peerJwk: JsonWebKey, salt: Uint8Array, info: string): Promise<CryptoKey> {
  if (privateKey.extractable || privateKey.algorithm.name !== "ECDH") throw new Error("Invalid non-exportable ECDH private key");
  const peer = await crypto.subtle.importKey("jwk", canonicalEcdhPublicJwk(peerJwk), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, privateKey, 256));
  try {
    const material = await crypto.subtle.importKey("raw", ownedBuffer(shared), "HKDF", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: ownedBuffer(salt), info: encoder.encode(info) }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  } finally { shared.fill(0); }
}
export async function wrapAccountMemoryKey(accountMemoryKey: Uint8Array, recipientPublicJwk: JsonWebKey, accountId: string, recipientDeviceId: string, keyVersion: number): Promise<AccountKeyEnvelope> {
  if (accountMemoryKey.byteLength !== 32) throw new Error("Account Memory Key must be exactly 32 bytes");
  const recipient = canonicalEcdhPublicJwk(recipientPublicJwk);
  const ephemeralPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const ephemeralPublic = canonicalEcdhPublicJwk(await crypto.subtle.exportKey("jwk", ephemeralPair.publicKey));
  const ephemeralPrivateJwk = await crypto.subtle.exportKey("jwk", ephemeralPair.privateKey);
  let ephemeralPrivate: CryptoKey;
  try {
    ephemeralPrivate = await crypto.subtle.importKey("jwk", ephemeralPrivateJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  } finally { delete (ephemeralPrivateJwk as Record<string, unknown>).d; }
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const saltText = toB64u(salt);
  const plaintext = ownedBuffer(accountMemoryKey);
  try {
    const wrappingKey = await deriveWrappingKey(ephemeralPrivate, recipient, salt, envelopeInfo(accountId, recipientDeviceId, keyVersion));
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: ownedBuffer(nonce), additionalData: ownedBuffer(envelopeAad(accountId, recipientDeviceId, keyVersion, ephemeralPublic, saltText)), tagLength: 128 }, wrappingKey, plaintext);
    try {
      return { protocol: "neo-memory-envelope/v1", algorithm: KEY_AGREEMENT_ALGORITHM, account_id: accountId, recipient_device_id: recipientDeviceId, key_version: keyVersion, ephemeral_public_key_jwk: ephemeralPublic, hkdf_salt: saltText, nonce: toB64u(nonce), ciphertext: toB64u(new Uint8Array(ciphertext)) };
    } finally { new Uint8Array(ciphertext).fill(0); }
  } finally {
    new Uint8Array(plaintext).fill(0);
    salt.fill(0);
    nonce.fill(0);
  }
}
export async function unwrapAccountMemoryKey(envelope: AccountKeyEnvelope, recipientPrivateKey: CryptoKey, expectedAccountId: string, expectedDeviceId: string, expectedKeyVersion: number): Promise<Uint8Array> {
  if (envelope.protocol !== "neo-memory-envelope/v1" || envelope.algorithm !== KEY_AGREEMENT_ALGORITHM || envelope.account_id !== expectedAccountId || envelope.recipient_device_id !== expectedDeviceId || envelope.key_version !== expectedKeyVersion) throw new Error("Key envelope identity mismatch");
  const salt = fromB64u(envelope.hkdf_salt);
  let nonce: Uint8Array | null = null;
  let ciphertext: Uint8Array | null = null;
  try {
    nonce = fromB64u(envelope.nonce);
    ciphertext = fromB64u(envelope.ciphertext);
    if (salt.byteLength !== 32 || nonce.byteLength !== 12 || ciphertext.byteLength !== 48) throw new Error("Malformed account key envelope");
    const wrappingKey = await deriveWrappingKey(recipientPrivateKey, envelope.ephemeral_public_key_jwk, salt, envelopeInfo(expectedAccountId, expectedDeviceId, expectedKeyVersion));
    const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: ownedBuffer(nonce), additionalData: ownedBuffer(envelopeAad(expectedAccountId, expectedDeviceId, expectedKeyVersion, envelope.ephemeral_public_key_jwk, envelope.hkdf_salt)), tagLength: 128 }, wrappingKey, ownedBuffer(ciphertext));
    const clearBytes = new Uint8Array(clear);
    try {
      const result = new Uint8Array(clearBytes);
      if (result.byteLength !== 32) { result.fill(0); throw new Error("Unwrapped account key has an invalid length"); }
      return result;
    } finally { clearBytes.fill(0); }
  } finally {
    salt.fill(0);
    nonce?.fill(0);
    ciphertext?.fill(0);
  }
}
