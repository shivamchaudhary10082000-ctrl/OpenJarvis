export const MEMORY_RECOVERY_PROTOCOL = "neo-memory-recovery/v1" as const;
export const MEMORY_RECOVERY_ALGORITHM = "AES-256-GCM" as const;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export type MemoryRecoveryEnvelope = {
  protocol: typeof MEMORY_RECOVERY_PROTOCOL;
  algorithm: typeof MEMORY_RECOVERY_ALGORITHM;
  account_id: string;
  key_version: number;
  nonce: string;
  ciphertext: string;
};
export type MemoryRecoveryPackage = {
  recovery_key: string;
  envelope: MemoryRecoveryEnvelope;
};

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function fromBase64Url(value: string, expectedBytes = 32): Uint8Array {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid recovery base64url value");
  let decoded: Uint8Array;
  try {
    decoded = Uint8Array.from(
      atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4)),
      c => c.charCodeAt(0),
    );
  } catch {
    throw new Error(expectedBytes === 32 ? "Recovery key must be a canonical 256-bit base64url value" : "Malformed recovery nonce");
  }
  if (decoded.byteLength !== expectedBytes || toBase64Url(decoded) !== value) {
    throw new Error(expectedBytes === 32 ? "Recovery key must be a canonical 256-bit base64url value" : "Malformed recovery nonce");
  }
  return decoded;
}
const ownedBuffer = (bytes: Uint8Array): ArrayBuffer => { const copy = new Uint8Array(bytes.byteLength); copy.set(bytes); return copy.buffer; };
function recoveryAad(accountId: string, keyVersion: number): Uint8Array {
  if (typeof accountId !== "string" || !accountId.trim() || accountId.length > 255 ||
      !Number.isSafeInteger(keyVersion) || keyVersion < 1) throw new Error("Invalid recovery identity");
  return encoder.encode([MEMORY_RECOVERY_PROTOCOL, accountId, String(keyVersion), MEMORY_RECOVERY_ALGORITHM].join("\n"));
}
export function createAccountMemoryKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}
/**
 * Creates a recovery envelope protected by a random, high-entropy key.
 * The caller must display the recovery_key and obtain explicit user confirmation
 * before sending envelope to the Worker. Never persist or log recovery_key.
 */
export async function createMemoryRecoveryPackage(
  accountMemoryKey: Uint8Array, accountId: string, keyVersion: number,
): Promise<MemoryRecoveryPackage> {
  if (!(accountMemoryKey instanceof Uint8Array) || accountMemoryKey.byteLength !== 32) throw new Error("Account Memory Key must be exactly 32 bytes");
  const aad = recoveryAad(accountId, keyVersion);
  const recoveryKey = crypto.getRandomValues(new Uint8Array(32));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw", ownedBuffer(recoveryKey), { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: ownedBuffer(nonce), additionalData: ownedBuffer(aad), tagLength: 128 },
    key, ownedBuffer(accountMemoryKey),
  ));
  const recoveryKeyText = toBase64Url(recoveryKey);
  recoveryKey.fill(0);
  return {
    recovery_key: recoveryKeyText,
    envelope: {
      protocol: MEMORY_RECOVERY_PROTOCOL, algorithm: MEMORY_RECOVERY_ALGORITHM,
      account_id: accountId, key_version: keyVersion,
      nonce: toBase64Url(nonce), ciphertext: toBase64Url(ciphertext),
    },
  };
}
export async function recoverAccountMemoryKey(
  envelope: MemoryRecoveryEnvelope, recoveryKeyText: string,
  expected: { accountId: string; keyVersion: number },
): Promise<Uint8Array> {
  if (!envelope || envelope.protocol !== MEMORY_RECOVERY_PROTOCOL ||
      envelope.algorithm !== MEMORY_RECOVERY_ALGORITHM ||
      envelope.account_id !== expected.accountId || envelope.key_version !== expected.keyVersion) {
    throw new Error("Memory recovery envelope identity mismatch");
  }
  const aad = recoveryAad(expected.accountId, expected.keyVersion);
  const recoveryKey = fromBase64Url(recoveryKeyText);
  const nonce = fromBase64Url(envelope.nonce, 12);
  if (nonce.byteLength !== 12) { recoveryKey.fill(0); throw new Error("Malformed memory recovery nonce"); }
  const ciphertext = Uint8Array.from(atob(envelope.ciphertext.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - envelope.ciphertext.length % 4) % 4)), c => c.charCodeAt(0));
  if (ciphertext.byteLength !== 48 || toBase64Url(ciphertext) !== envelope.ciphertext) {
    recoveryKey.fill(0); throw new Error("Malformed memory recovery ciphertext");
  }
  try {
    const key = await crypto.subtle.importKey("raw", ownedBuffer(recoveryKey), { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const clear = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ownedBuffer(nonce), additionalData: ownedBuffer(aad), tagLength: 128 },
      key, ownedBuffer(ciphertext),
    );
    const result = new Uint8Array(clear);
    if (result.byteLength !== 32) { result.fill(0); throw new Error("Recovered Account Memory Key has an invalid length"); }
    return result;
  } finally { recoveryKey.fill(0); }
}
