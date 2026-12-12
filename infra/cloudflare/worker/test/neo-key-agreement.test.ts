import { describe, expect, it } from "vitest";
import { createDeviceKeyAgreementIdentity, ecdhPublicKeyFingerprint, wrapAccountMemoryKey, unwrapAccountMemoryKey, type AccountKeyEnvelope } from "../../clients/web/neo-key-agreement";
const account = "google:pairing-test-account", deviceA = "device_AAAAAAAAAAAAA", deviceB = "device_BBBBBBBBBBBBB";
describe("NEO P-256 ECDH key agreement", () => {
  it("creates a public-only P-256 identity with a non-exportable private key", async () => {
    const identity = await createDeviceKeyAgreementIdentity();
    expect(identity.privateKey.algorithm.name).toBe("ECDH"); expect(identity.privateKey.extractable).toBe(false);
    expect(identity.privateKey.usages).toContain("deriveBits"); expect(identity.publicKeyJwk).toMatchObject({ kty: "EC", crv: "P-256" });
    expect(identity.publicKeyJwk).not.toHaveProperty("d");
    expect(await ecdhPublicKeyFingerprint(identity.publicKeyJwk)).toMatch(/^ecdh\.p256\.[a-f0-9]{48}$/);
  });
  it("wraps and unwraps a 256-bit account key for exactly the addressed device", async () => {
    const recipient = await createDeviceKeyAgreementIdentity(), accountKey = crypto.getRandomValues(new Uint8Array(32));
    const envelope = await wrapAccountMemoryKey(accountKey, recipient.publicKeyJwk, account, deviceA, 1);
    expect(envelope.nonce.length).toBe(16); expect(envelope.hkdf_salt.length).toBe(43); expect(envelope.ciphertext.length).toBe(64);
    const recovered = await unwrapAccountMemoryKey(envelope, recipient.privateKey, account, deviceA, 1);
    expect(Array.from(recovered)).toEqual(Array.from(accountKey)); recovered.fill(0); accountKey.fill(0);
  });
  it("rejects account, recipient and key-version substitution", async () => {
    const recipient = await createDeviceKeyAgreementIdentity();
    const envelope = await wrapAccountMemoryKey(crypto.getRandomValues(new Uint8Array(32)), recipient.publicKeyJwk, account, deviceA, 7);
    await expect(unwrapAccountMemoryKey(envelope, recipient.privateKey, "google:other-account", deviceA, 7)).rejects.toThrow("identity mismatch");
    await expect(unwrapAccountMemoryKey(envelope, recipient.privateKey, account, deviceB, 7)).rejects.toThrow("identity mismatch");
    await expect(unwrapAccountMemoryKey(envelope, recipient.privateKey, account, deviceA, 8)).rejects.toThrow("identity mismatch");
  });
  it("rejects another device private key and modified authenticated envelope fields", async () => {
    const recipient = await createDeviceKeyAgreementIdentity(), other = await createDeviceKeyAgreementIdentity();
    const envelope = await wrapAccountMemoryKey(crypto.getRandomValues(new Uint8Array(32)), recipient.publicKeyJwk, account, deviceA, 1);
    await expect(unwrapAccountMemoryKey(envelope, other.privateKey, account, deviceA, 1)).rejects.toThrow();
    const changedSalt = { ...envelope, hkdf_salt: (envelope.hkdf_salt.startsWith("A") ? "B" : "A") + envelope.hkdf_salt.slice(1) };
    await expect(unwrapAccountMemoryKey(changedSalt, recipient.privateKey, account, deviceA, 1)).rejects.toThrow();
    const changedCiphertext = { ...envelope, ciphertext: (envelope.ciphertext.startsWith("A") ? "B" : "A") + envelope.ciphertext.slice(1) };
    await expect(unwrapAccountMemoryKey(changedCiphertext, recipient.privateKey, account, deviceA, 1)).rejects.toThrow();
    const changedNonce = { ...envelope, nonce: (envelope.nonce.startsWith("A") ? "B" : "A") + envelope.nonce.slice(1) };
    await expect(unwrapAccountMemoryKey(changedNonce, recipient.privateKey, account, deviceA, 1)).rejects.toThrow();
    const changedEphemeral = { ...envelope, ephemeral_public_key_jwk: { ...envelope.ephemeral_public_key_jwk, x: (String(envelope.ephemeral_public_key_jwk.x).startsWith("A") ? "B" : "A") + String(envelope.ephemeral_public_key_jwk.x).slice(1) } };
    await expect(unwrapAccountMemoryKey(changedEphemeral, recipient.privateKey, account, deviceA, 1)).rejects.toThrow();
  });
  it("rejects invalid account keys and malformed public JWKs", async () => {
    const recipient = await createDeviceKeyAgreementIdentity();
    await expect(wrapAccountMemoryKey(new Uint8Array(31), recipient.publicKeyJwk, account, deviceA, 1)).rejects.toThrow("exactly 32 bytes");
    await expect(ecdhPublicKeyFingerprint({ kty: "EC", crv: "P-256", x: "bad", y: "bad" })).rejects.toThrow("Invalid P-256");
  });
  it("opens the deterministic Android/browser interoperability vector", async () => {
    const privateJwk: JsonWebKey = { kty: "EC", crv: "P-256", x: "axfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpY", y: "T-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU", d: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAE" };
    const privateKey = await crypto.subtle.importKey("jwk", privateJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const envelope: AccountKeyEnvelope = {
      protocol: "neo-memory-envelope/v1", algorithm: "ECDH-P256/HKDF-SHA256/AES-256-GCM",
      account_id: "google:fixture-account", recipient_device_id: "device_fixture_0001", key_version: 1,
      ephemeral_public_key_jwk: { kty: "EC", crv: "P-256", x: "fPJ7GI0DT36KUjgDBLUaw8CJaeJ38hs1pgtI_EdmmXg", y: "B3dVENuO0EApPZrGn3Qw27p9reY86YIpngS3nSJ4c9E" },
      hkdf_salt: "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8", nonce: "QEFCQ0RFRkdISUpL",
      ciphertext: "JQ2z7PmZJWp01AjhggvGb_bexxGkfvNpCw1LwPjfuC3YjodOue7z6DH0XL8zQiGu",
    };
    const clear = await unwrapAccountMemoryKey(envelope, privateKey, "google:fixture-account", "device_fixture_0001", 1);
    expect(Array.from(clear)).toEqual(Array.from({ length: 32 }, (_, i) => i)); clear.fill(0);
  });
});
