-- Account memory-key lifecycle. This migration is code-only until separately approved for a target D1.
-- Server stores only public ECDH keys and authenticated ciphertext envelopes; never raw AMKs or recovery keys.
--
-- The composite unique index lets SQLite enforce that every referenced device belongs
-- to the same account carried by the referencing row. device_id is globally unique,
-- but a single-column FK would not enforce the account/device relationship.

CREATE UNIQUE INDEX IF NOT EXISTS devices_account_device_unique
  ON devices(account_id, device_id);

CREATE TABLE IF NOT EXISTS account_memory_keys (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  key_version INTEGER NOT NULL CHECK (key_version > 0),
  state TEXT NOT NULL CHECK (state IN ('active', 'rotating', 'retired')),
  created_by_device_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  activated_at INTEGER,
  retired_at INTEGER,
  PRIMARY KEY (account_id, key_version),
  FOREIGN KEY (account_id, created_by_device_id)
    REFERENCES devices(account_id, device_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS one_active_memory_key_per_account
  ON account_memory_keys(account_id) WHERE state = 'active';

CREATE TABLE IF NOT EXISTS device_key_agreement_public_keys (
  account_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol = 'neo-device-key-agreement/v1'),
  algorithm TEXT NOT NULL CHECK (algorithm = 'ECDH-P256/HKDF-SHA256/AES-256-GCM'),
  public_key_jwk TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (account_id, device_id),
  FOREIGN KEY (account_id, device_id)
    REFERENCES devices(account_id, device_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS memory_key_envelopes (
  account_id TEXT NOT NULL,
  recipient_device_id TEXT NOT NULL,
  key_version INTEGER NOT NULL CHECK (key_version > 0),
  protocol TEXT NOT NULL CHECK (protocol = 'neo-memory-envelope/v1'),
  algorithm TEXT NOT NULL CHECK (algorithm = 'ECDH-P256/HKDF-SHA256/AES-256-GCM'),
  ephemeral_public_key_jwk TEXT NOT NULL,
  hkdf_salt TEXT NOT NULL,
  nonce BLOB NOT NULL CHECK (length(nonce) = 12),
  ciphertext BLOB NOT NULL CHECK (length(ciphertext) = 48),
  created_by_device_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (account_id, recipient_device_id, key_version),
  FOREIGN KEY (account_id, key_version) REFERENCES account_memory_keys(account_id, key_version) ON DELETE CASCADE,
  FOREIGN KEY (account_id, recipient_device_id)
    REFERENCES devices(account_id, device_id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, created_by_device_id)
    REFERENCES devices(account_id, device_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS memory_key_envelopes_by_account
  ON memory_key_envelopes(account_id, key_version, revoked_at);

CREATE TABLE IF NOT EXISTS memory_key_recovery_envelopes (
  account_id TEXT NOT NULL,
  key_version INTEGER NOT NULL CHECK (key_version > 0),
  protocol TEXT NOT NULL CHECK (protocol = 'neo-memory-recovery/v1'),
  algorithm TEXT NOT NULL CHECK (algorithm = 'AES-256-GCM'),
  nonce BLOB NOT NULL CHECK (length(nonce) = 12),
  ciphertext BLOB NOT NULL CHECK (length(ciphertext) = 48),
  user_confirmed_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, key_version),
  FOREIGN KEY (account_id, key_version) REFERENCES account_memory_keys(account_id, key_version) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS device_pairing_challenges (
  challenge_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  requester_device_id TEXT NOT NULL,
  challenge_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  approved_by_device_id TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (account_id, requester_device_id)
    REFERENCES devices(account_id, device_id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, approved_by_device_id)
    REFERENCES devices(account_id, device_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS device_pairing_challenges_by_requester
  ON device_pairing_challenges(account_id, requester_device_id, expires_at, consumed_at);
