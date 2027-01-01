import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const db = (env as unknown as { DB: D1Database }).DB;
const now = () => Math.floor(Date.now() / 1000);
const id = () => crypto.randomUUID().replace(/-/g, "");

async function account(): Promise<string> {
  const value = "google:migration-0014-" + id();
  await db.prepare("INSERT INTO accounts(account_id,created_at,status) VALUES(?,?,'active')")
    .bind(value, now()).run();
  return value;
}

async function device(accountId: string): Promise<string> {
  const value = id();
  await db.prepare(
    "INSERT INTO devices(device_id,account_id,label,platform,public_key_jwk,capabilities_json,created_at) VALUES(?,?,?,'browser','{}','[]',?)",
  ).bind(value, accountId, "migration-0014-test", now()).run();
  return value;
}

describe("migration 0014 account/device referential integrity", () => {
  it("accepts same-account references and rejects cross-account device references", async () => {
    const accountA = await account();
    const accountB = await account();
    const deviceA = await device(accountA);
    const deviceB = await device(accountB);
    const timestamp = now();

    await db.prepare(
      "INSERT INTO account_memory_keys(account_id,key_version,state,created_by_device_id,created_at) VALUES(?,1,'active',?,?)",
    ).bind(accountA, deviceA, timestamp).run();

    await expect(db.prepare(
      "INSERT INTO account_memory_keys(account_id,key_version,state,created_by_device_id,created_at) VALUES(?,2,'rotating',?,?)",
    ).bind(accountA, deviceB, timestamp).run()).rejects.toThrow();

    await db.prepare(
      "INSERT INTO account_memory_keys(account_id,key_version,state,created_by_device_id,created_at) VALUES(?,2,'rotating',?,?)",
    ).bind(accountA, deviceA, timestamp).run();

    await db.prepare(
      "INSERT INTO device_key_agreement_public_keys(account_id,device_id,protocol,algorithm,public_key_jwk,fingerprint,created_at) VALUES(?,?,'neo-device-key-agreement/v1','ECDH-P256/HKDF-SHA256/AES-256-GCM','{}','fingerprint-a',?)",
    ).bind(accountA, deviceA, timestamp).run();

    await expect(db.prepare(
      "INSERT INTO device_key_agreement_public_keys(account_id,device_id,protocol,algorithm,public_key_jwk,fingerprint,created_at) VALUES(?,?,'neo-device-key-agreement/v1','ECDH-P256/HKDF-SHA256/AES-256-GCM','{}','fingerprint-b',?)",
    ).bind(accountA, deviceB, timestamp).run()).rejects.toThrow();

    const envelopeValues = [
      accountA, deviceA, 1, "neo-memory-envelope/v1",
      "ECDH-P256/HKDF-SHA256/AES-256-GCM", "{}", "salt",
      new Uint8Array(12), new Uint8Array(48), deviceA, timestamp,
    ];
    await db.prepare(
      "INSERT INTO memory_key_envelopes(account_id,recipient_device_id,key_version,protocol,algorithm,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext,created_by_device_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ).bind(...envelopeValues).run();

    await expect(db.prepare(
      "INSERT INTO memory_key_envelopes(account_id,recipient_device_id,key_version,protocol,algorithm,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext,created_by_device_id,created_at) VALUES(?, ?, 1, 'neo-memory-envelope/v1','ECDH-P256/HKDF-SHA256/AES-256-GCM','{}','salt',?,?,?,?)",
    ).bind(accountA, deviceB, new Uint8Array(12), new Uint8Array(48), deviceA, timestamp).run()).rejects.toThrow();

    await expect(db.prepare(
      "INSERT INTO memory_key_envelopes(account_id,recipient_device_id,key_version,protocol,algorithm,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext,created_by_device_id,created_at) VALUES(?, ?, 2, 'neo-memory-envelope/v1','ECDH-P256/HKDF-SHA256/AES-256-GCM','{}','salt',?,?,?,?)",
    ).bind(accountA, deviceA, new Uint8Array(12), new Uint8Array(48), deviceB, timestamp).run()).rejects.toThrow();

    await db.prepare(
      "INSERT INTO device_pairing_challenges(challenge_id,account_id,requester_device_id,challenge_hash,expires_at,created_at) VALUES(?,?,?,?,?,?)",
    ).bind(id(), accountA, deviceA, "hash-" + id(), timestamp + 300, timestamp).run();

    await expect(db.prepare(
      "INSERT INTO device_pairing_challenges(challenge_id,account_id,requester_device_id,challenge_hash,expires_at,created_at) VALUES(?,?,?,?,?,?)",
    ).bind(id(), accountA, deviceB, "hash-" + id(), timestamp + 300, timestamp).run()).rejects.toThrow();

    await expect(db.prepare(
      "INSERT INTO device_pairing_challenges(challenge_id,account_id,requester_device_id,challenge_hash,approved_by_device_id,expires_at,created_at) VALUES(?,?,?,?,?,?,?)",
    ).bind(id(), accountA, deviceA, "hash-" + id(), deviceB, timestamp + 300, timestamp).run()).rejects.toThrow();
  });
});
