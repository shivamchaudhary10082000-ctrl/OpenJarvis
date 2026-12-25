import { describe, expect, it } from "vitest";
import { decryptMemoryPayload, encryptMemoryPayload, type MemoryPayload } from "../../clients/web/neo-memory-crypto";

const identity = { accountId: "google:memory-test-account", memoryId: "memory_000000000001", keyVersion: 3 };
const payload: MemoryPayload = {
  schema_version: 1,
  data: { category: "preference", content: "Use concise Roman Hinglish", tags: ["communication", "style"] },
};

describe("NEO encrypted memory payload v1", () => {
  it("round-trips using the Worker memory wire fields without exposing plaintext", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const record = await encryptMemoryPayload(payload, key, identity.accountId, identity.memoryId, 1, identity.keyVersion);
    expect(record).toMatchObject({ memory_id: identity.memoryId, key_version: identity.keyVersion });
    expect(record.payload_nonce).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(record.payload_ciphertext).not.toContain("Roman Hinglish");
    expect(await decryptMemoryPayload(record, key, identity)).toEqual(payload);
    key.fill(0);
  });

  it("decrypts the shared Android/browser AES-GCM interoperability fixture", async () => {
    const key = new Uint8Array(Array.from({ length: 32 }, (_, index) => index));
    const record = {
      memory_id: "memory_cross_platform_0001",
      payload_ciphertext: "TkVNMQAAAAc8IKV4rYCvetI38vnCgBcDoey2GNIfPghZRd_-PwphxmR3wY7W4yi6BNYai-31TVaNPEKheLXMtEvyRG062deNglO1Cf6hSgBoMsUcgq9jjVXluxtWBToQiYjsqVrcm-6kjTeShnv7Z-NfC92o5Lb7M3X4nMwoL_AS",
      payload_nonce: "AAECAwQFBgcICQoL",
      key_version: 2,
    };
    const result = await decryptMemoryPayload(record, key, {
      accountId: "google:memory-cross-platform", memoryId: "memory_cross_platform_0001", keyVersion: 2,
    });
    expect(result).toEqual({
      schema_version: 1,
      data: { category: "preference", content: "cross-platform memory fixture", count: 3 },
    });
    key.fill(0);
  });

  it("preserves the authenticated crypto revision when the Worker adds an approval revision", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const pending = await encryptMemoryPayload(payload, key, identity.accountId, identity.memoryId, 1, identity.keyVersion);
    const approved = { ...pending, revision: 2 }; // Worker copies opaque ciphertext into immutable revision 2.
    expect(await decryptMemoryPayload(approved, key, identity)).toEqual(payload);
    key.fill(0);
  });

  it("uses a fresh 96-bit nonce for each encryption", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const [first, second] = await Promise.all([
      encryptMemoryPayload(payload, key, identity.accountId, identity.memoryId, 1, identity.keyVersion),
      encryptMemoryPayload(payload, key, identity.accountId, identity.memoryId, 2, identity.keyVersion),
    ]);
    expect(first.payload_nonce).not.toBe(second.payload_nonce);
    expect(atob(first.payload_nonce.replace(/-/g, "+").replace(/_/g, "/"))).toHaveLength(12);
    key.fill(0);
  });

  it("rejects account, memory and key-version substitution", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const record = await encryptMemoryPayload(payload, key, identity.accountId, identity.memoryId, 1, identity.keyVersion);
    await expect(decryptMemoryPayload(record, key, { ...identity, accountId: "google:other-account" })).rejects.toThrow();
    await expect(decryptMemoryPayload(record, key, { ...identity, memoryId: "memory_other_00001" })).rejects.toThrow("identity mismatch");
    await expect(decryptMemoryPayload(record, key, { ...identity, keyVersion: 4 })).rejects.toThrow("identity mismatch");
    key.fill(0);
  });

  it("rejects altered ciphertext, nonce, embedded revision and a different account key", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const wrongKey = crypto.getRandomValues(new Uint8Array(32));
    const record = await encryptMemoryPayload(payload, key, identity.accountId, identity.memoryId, 1, identity.keyVersion);
    const mutate = (value: string) => (value[0] === "A" ? "B" : "A") + value.slice(1);
    await expect(decryptMemoryPayload({ ...record, payload_ciphertext: mutate(record.payload_ciphertext) }, key, identity)).rejects.toThrow();
    await expect(decryptMemoryPayload({ ...record, payload_nonce: mutate(record.payload_nonce) }, key, identity)).rejects.toThrow();
    const raw = Uint8Array.from(atob(record.payload_ciphertext.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - record.payload_ciphertext.length % 4) % 4)), c => c.charCodeAt(0));
    new DataView(raw.buffer).setUint32(4, 2, false);
    const changedRevision = btoa(String.fromCharCode(...raw)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
    await expect(decryptMemoryPayload({ ...record, payload_ciphertext: changedRevision }, key, identity)).rejects.toThrow();
    await expect(decryptMemoryPayload(record, wrongKey, identity)).rejects.toThrow();
    key.fill(0); wrongKey.fill(0);
  });

  it("rejects malformed keys, identity fields, schema, nonce and ciphertext encodings", async () => {
    await expect(encryptMemoryPayload(payload, new Uint8Array(31), identity.accountId, identity.memoryId, 1, identity.keyVersion)).rejects.toThrow("exactly 32 bytes");
    const key = crypto.getRandomValues(new Uint8Array(32));
    await expect(encryptMemoryPayload(payload, key, identity.accountId, "bad/id", 1, identity.keyVersion)).rejects.toThrow("Invalid encrypted memory identity");
    await expect(encryptMemoryPayload({ schema_version: 2, data: {} } as unknown as MemoryPayload, key, identity.accountId, identity.memoryId, 1, identity.keyVersion)).rejects.toThrow("payload schema");
    const record = await encryptMemoryPayload(payload, key, identity.accountId, identity.memoryId, 1, identity.keyVersion);
    await expect(decryptMemoryPayload({ ...record, payload_nonce: "bad+" }, key, identity)).rejects.toThrow("encoding");
    await expect(decryptMemoryPayload({ ...record, payload_ciphertext: "AA" }, key, identity)).rejects.toThrow("Malformed encrypted memory record");
    key.fill(0);
  });

  it("rejects oversized payloads before encryption", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const large = { schema_version: 1 as const, data: { text: "x".repeat(65 * 1024) } };
    await expect(encryptMemoryPayload(large, key, identity.accountId, identity.memoryId, 1, identity.keyVersion)).rejects.toThrow("64 KiB");
    key.fill(0);
  });
});
