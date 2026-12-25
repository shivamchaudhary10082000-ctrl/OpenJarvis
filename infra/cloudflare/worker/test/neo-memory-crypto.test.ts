import { describe, expect, it } from "vitest";
import { decryptMemoryPayload, encryptMemoryPayload, type EncryptedMemoryRecord, type MemoryPayload } from "../../clients/web/neo-memory-crypto";

const identity = { accountId: "google:memory-test-account", memoryId: "memory_000000000001", revision: 1, keyVersion: 3 };
const payload: MemoryPayload = {
  schema_version: 1,
  data: { category: "preference", content: "Use concise Roman Hinglish", tags: ["communication", "style"] },
};

describe("NEO encrypted memory payload v1", () => {
  it("round-trips a versioned payload without exposing plaintext in the wire record", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const record = await encryptMemoryPayload(payload, key, identity.accountId, identity.memoryId, identity.revision, identity.keyVersion);
    expect(record).toMatchObject({ protocol: "neo-encrypted-memory/v1", ...identity, schema_version: 1 });
    expect(record.nonce).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(record.ciphertext).not.toContain("Roman Hinglish");
    const restored = await decryptMemoryPayload(record, key, identity);
    expect(restored).toEqual(payload);
    key.fill(0);
  });

  it("uses a fresh 96-bit nonce for each encryption", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const [first, second] = await Promise.all([
      encryptMemoryPayload(payload, key, identity.accountId, identity.memoryId, 1, identity.keyVersion),
      encryptMemoryPayload(payload, key, identity.accountId, identity.memoryId, 2, identity.keyVersion),
    ]);
    expect(first.nonce).not.toBe(second.nonce);
    expect(atob(first.nonce.replace(/-/g, "+").replace(/_/g, "/") + "==")).toHaveLength(12);
    key.fill(0);
  });

  it("rejects account, memory, revision, and key-version substitution before decrypting", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const record = await encryptMemoryPayload(payload, key, identity.accountId, identity.memoryId, 1, identity.keyVersion);
    await expect(decryptMemoryPayload(record, key, { ...identity, accountId: "google:other-account" })).rejects.toThrow("identity mismatch");
    await expect(decryptMemoryPayload(record, key, { ...identity, memoryId: "memory_other_00001" })).rejects.toThrow("identity mismatch");
    await expect(decryptMemoryPayload(record, key, { ...identity, revision: 2 })).rejects.toThrow("identity mismatch");
    await expect(decryptMemoryPayload(record, key, { ...identity, keyVersion: 4 })).rejects.toThrow("identity mismatch");
    key.fill(0);
  });

  it("rejects altered ciphertext, nonce, and a different account key", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const wrongKey = crypto.getRandomValues(new Uint8Array(32));
    const record = await encryptMemoryPayload(payload, key, identity.accountId, identity.memoryId, 1, identity.keyVersion);
    const mutate = (value: string) => (value[0] === "A" ? "B" : "A") + value.slice(1);
    await expect(decryptMemoryPayload({ ...record, ciphertext: mutate(record.ciphertext) }, key, identity)).rejects.toThrow();
    await expect(decryptMemoryPayload({ ...record, nonce: mutate(record.nonce) }, key, identity)).rejects.toThrow();
    await expect(decryptMemoryPayload(record, wrongKey, identity)).rejects.toThrow();
    key.fill(0); wrongKey.fill(0);
  });

  it("rejects malformed keys, identity fields, schema, nonce and ciphertext encodings", async () => {
    await expect(encryptMemoryPayload(payload, new Uint8Array(31), identity.accountId, identity.memoryId, 1, identity.keyVersion)).rejects.toThrow("exactly 32 bytes");
    const key = crypto.getRandomValues(new Uint8Array(32));
    await expect(encryptMemoryPayload(payload, key, identity.accountId, "bad/id", 1, identity.keyVersion)).rejects.toThrow("Invalid encrypted memory identity");
    await expect(encryptMemoryPayload({ schema_version: 2, data: {} } as MemoryPayload, key, identity.accountId, identity.memoryId, 1, identity.keyVersion)).rejects.toThrow("payload schema");
    const record = await encryptMemoryPayload(payload, key, identity.accountId, identity.memoryId, 1, identity.keyVersion);
    await expect(decryptMemoryPayload({ ...record, nonce: "bad+" }, key, identity)).rejects.toThrow("encoding");
    await expect(decryptMemoryPayload({ ...record, ciphertext: "AA" }, key, identity)).rejects.toThrow("Malformed encrypted memory record");
    key.fill(0);
  });

  it("rejects oversized payloads before encryption", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const large = { schema_version: 1 as const, data: { text: "x".repeat(65 * 1024) } };
    await expect(encryptMemoryPayload(large, key, identity.accountId, identity.memoryId, 1, identity.keyVersion)).rejects.toThrow("64 KiB");
    key.fill(0);
  });
});
