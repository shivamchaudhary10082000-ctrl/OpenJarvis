import { describe, expect, it } from "vitest";
import { createAccountMemoryKey, createMemoryRecoveryPackage, recoverAccountMemoryKey } from "../../clients/web/neo-memory-recovery";

describe("NEO account memory recovery package v1", () => {
  it("opens the shared Android/browser recovery fixture", async () => {
    const envelope = {
      protocol: "neo-memory-recovery/v1", algorithm: "AES-256-GCM",
      account_id: "google:recovery-cross-platform", key_version: 5,
      nonce: "QEFCQ0RFRkdISUpL",
      ciphertext: "wlW_glRzwwxaO1ojiUdffQOfj5DhVbHJdueOG3z30R2OdZSuDOph_7XCvNf_ElqR",
    } as const;
    const key = await recoverAccountMemoryKey(
      envelope,
      "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8",
      { accountId: "google:recovery-cross-platform", keyVersion: 5 },
    );
    expect(Array.from(key)).toEqual(Array.from({ length: 32 }, (_, index) => index));
    key.fill(0);
  });
  it("round-trips a random 256-bit AMK using a separate user-held 256-bit recovery key", async () => {
    const amk = createAccountMemoryKey();
    const recovery = await createMemoryRecoveryPackage(amk, "google:recovery-test", 1);
    expect(recovery.recovery_key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(recovery.envelope).toMatchObject({ protocol: "neo-memory-recovery/v1", algorithm: "AES-256-GCM", account_id: "google:recovery-test", key_version: 1 });
    expect(recovery.envelope.ciphertext).not.toContain(Array.from(amk).join(","));
    const restored = await recoverAccountMemoryKey(recovery.envelope, recovery.recovery_key, { accountId: "google:recovery-test", keyVersion: 1 });
    expect(Array.from(restored)).toEqual(Array.from(amk));
    amk.fill(0); restored.fill(0);
  });
  it("rejects a wrong recovery key and modified ciphertext or nonce", async () => {
    const amk = createAccountMemoryKey();
    const recovery = await createMemoryRecoveryPackage(amk, "google:recovery-test", 2);
    const wrong = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
    await expect(recoverAccountMemoryKey(recovery.envelope, wrong, { accountId: "google:recovery-test", keyVersion: 2 })).rejects.toThrow();
    const alter = (s: string) => (s[0] === "A" ? "B" : "A") + s.slice(1);
    await expect(recoverAccountMemoryKey({ ...recovery.envelope, ciphertext: alter(recovery.envelope.ciphertext) }, recovery.recovery_key, { accountId: "google:recovery-test", keyVersion: 2 })).rejects.toThrow();
    await expect(recoverAccountMemoryKey({ ...recovery.envelope, nonce: alter(recovery.envelope.nonce) }, recovery.recovery_key, { accountId: "google:recovery-test", keyVersion: 2 })).rejects.toThrow();
    amk.fill(0);
  });
  it("binds recovery to account and key version and rejects malformed keys", async () => {
    const amk = createAccountMemoryKey();
    const recovery = await createMemoryRecoveryPackage(amk, "google:recovery-test", 3);
    await expect(recoverAccountMemoryKey(recovery.envelope, recovery.recovery_key, { accountId: "google:other", keyVersion: 3 })).rejects.toThrow("identity mismatch");
    await expect(recoverAccountMemoryKey(recovery.envelope, recovery.recovery_key, { accountId: "google:recovery-test", keyVersion: 4 })).rejects.toThrow("identity mismatch");
    await expect(recoverAccountMemoryKey(recovery.envelope, "short", { accountId: "google:recovery-test", keyVersion: 3 })).rejects.toThrow("256-bit");
    amk.fill(0);
  });
});
