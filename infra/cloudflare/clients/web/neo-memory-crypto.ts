export const MEMORY_PAYLOAD_PROTOCOL = "neo-encrypted-memory/v1" as const;
export const MEMORY_PAYLOAD_SCHEMA_VERSION = 1 as const;

export type EncryptedMemoryRecord = {
  memory_id: string;
  payload_ciphertext: string;
  payload_nonce: string;
  key_version: number;
  revision?: number;
};
export type MemoryPayload = {
  schema_version: typeof MEMORY_PAYLOAD_SCHEMA_VERSION;
  data: Record<string, unknown>;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const MAX_MEMORY_PAYLOAD_BYTES = 64 * 1024;
const HEADER_MAGIC = new Uint8Array([0x4e, 0x45, 0x4d, 0x31]); // "NEM1"
const HEADER_BYTES = 8;

function validateIdentity(accountId: string, memoryId: string, revision: number, keyVersion: number): void {
  if (typeof accountId !== "string" || accountId.length < 1 || accountId.length > 255 ||
      typeof memoryId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(memoryId) ||
      !Number.isSafeInteger(revision) || revision < 1 || revision > 0xffffffff ||
      !Number.isSafeInteger(keyVersion) || keyVersion < 1) {
    throw new Error("Invalid encrypted memory identity");
  }
}

function aad(accountId: string, memoryId: string, cryptoRevision: number, keyVersion: number): Uint8Array {
  return encoder.encode([
    MEMORY_PAYLOAD_PROTOCOL, accountId, memoryId, String(cryptoRevision),
    String(keyVersion), String(MEMORY_PAYLOAD_SCHEMA_VERSION),
  ].join("\n"));
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function fromBase64Url(value: string): Uint8Array {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid encrypted memory encoding");
  const decoded = Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4)), c => c.charCodeAt(0));
  if (toBase64Url(decoded) !== value) throw new Error("Non-canonical encrypted memory encoding");
  return decoded;
}
const ownedBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes.byteLength); copy.set(bytes); return copy.buffer;
};
async function importMemoryKey(rawKey: Uint8Array): Promise<CryptoKey> {
  if (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== 32) throw new Error("Account Memory Key must be exactly 32 bytes");
  const owned = new Uint8Array(rawKey.byteLength); owned.set(rawKey);
  try { return await crypto.subtle.importKey("raw", ownedBuffer(owned), { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]); }
  finally { owned.fill(0); }
}
function serializePayload(payload: MemoryPayload): Uint8Array {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      payload.schema_version !== MEMORY_PAYLOAD_SCHEMA_VERSION ||
      !payload.data || typeof payload.data !== "object" || Array.isArray(payload.data)) {
    throw new Error("Invalid encrypted memory payload schema");
  }
  let serialized: string;
  try { serialized = JSON.stringify(payload); } catch { throw new Error("Memory payload is not valid JSON"); }
  const bytes = encoder.encode(serialized);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_MEMORY_PAYLOAD_BYTES) throw new Error("Memory payload exceeds the 64 KiB limit");
  return bytes;
}

export async function encryptMemoryPayload(
  payload: MemoryPayload, accountMemoryKey: Uint8Array, accountId: string,
  memoryId: string, revision: number, keyVersion: number,
): Promise<EncryptedMemoryRecord> {
  validateIdentity(accountId, memoryId, revision, keyVersion);
  const plaintext = serializePayload(payload);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  let encrypted: Uint8Array | null = null;
  try {
    const key = await importMemoryKey(accountMemoryKey);
    encrypted = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: ownedBuffer(nonce), additionalData: ownedBuffer(aad(accountId, memoryId, revision, keyVersion)), tagLength: 128 },
      key, ownedBuffer(plaintext),
    ));
    // The Worker appends trust-state revisions by copying the original ciphertext.
    // Keep the cryptographic payload revision inside the opaque ciphertext so approval
    // does not invalidate its AAD; it is authenticated by the GCM tag below.
    const wireCiphertext = new Uint8Array(HEADER_BYTES + encrypted.byteLength);
    wireCiphertext.set(HEADER_MAGIC, 0);
    new DataView(wireCiphertext.buffer).setUint32(4, revision, false);
    wireCiphertext.set(encrypted, HEADER_BYTES);
    return { memory_id: memoryId, payload_ciphertext: toBase64Url(wireCiphertext), payload_nonce: toBase64Url(nonce), key_version: keyVersion };
  } finally {
    plaintext.fill(0);
    encrypted?.fill(0);
    nonce.fill(0);
  }
}

export async function decryptMemoryPayload(
  record: EncryptedMemoryRecord, accountMemoryKey: Uint8Array,
  expected: { accountId: string; memoryId: string; keyVersion: number },
): Promise<MemoryPayload> {
  if (!record || record.memory_id !== expected.memoryId || record.key_version !== expected.keyVersion) {
    throw new Error("Encrypted memory identity mismatch");
  }
  if (typeof expected.accountId !== "string" || expected.accountId.length < 1 || expected.accountId.length > 255 ||
      typeof expected.memoryId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(expected.memoryId) ||
      !Number.isSafeInteger(expected.keyVersion) || expected.keyVersion < 1) {
    throw new Error("Invalid encrypted memory identity");
  }
  const nonce = fromBase64Url(record.payload_nonce);
  let wireCiphertext: Uint8Array | null = null;
  let encrypted: Uint8Array | null = null;
  try {
    wireCiphertext = fromBase64Url(record.payload_ciphertext);
    if (nonce.byteLength !== 12 || wireCiphertext.byteLength < HEADER_BYTES + 16 ||
        wireCiphertext.byteLength > HEADER_BYTES + MAX_MEMORY_PAYLOAD_BYTES + 16 ||
        !HEADER_MAGIC.every((byte, index) => wireCiphertext![index] === byte)) {
      throw new Error("Malformed encrypted memory record");
    }
    const cryptoRevision = new DataView(wireCiphertext.buffer, wireCiphertext.byteOffset, wireCiphertext.byteLength).getUint32(4, false);
    if (cryptoRevision < 1) throw new Error("Malformed encrypted memory revision");
    const key = await importMemoryKey(accountMemoryKey);
    encrypted = wireCiphertext.slice(HEADER_BYTES);
    const clear = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ownedBuffer(nonce), additionalData: ownedBuffer(aad(expected.accountId, expected.memoryId, cryptoRevision, expected.keyVersion)), tagLength: 128 },
      key, ownedBuffer(encrypted),
    );
    if (clear.byteLength > MAX_MEMORY_PAYLOAD_BYTES) {
      new Uint8Array(clear).fill(0);
      throw new Error("Decrypted memory payload exceeds the 64 KiB limit");
    }
    let parsed: unknown;
    try { parsed = JSON.parse(decoder.decode(clear)); }
    catch { throw new Error("Decrypted memory payload is invalid"); }
    finally { new Uint8Array(clear).fill(0); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
        (parsed as { schema_version?: unknown }).schema_version !== MEMORY_PAYLOAD_SCHEMA_VERSION ||
        !(parsed as { data?: unknown }).data || typeof (parsed as { data?: unknown }).data !== "object" ||
        Array.isArray((parsed as { data?: unknown }).data)) {
      throw new Error("Decrypted memory payload schema is invalid");
    }
    return parsed as MemoryPayload;
  } finally {
    nonce.fill(0);
    wireCiphertext?.fill(0);
    encrypted?.fill(0);
  }
}
