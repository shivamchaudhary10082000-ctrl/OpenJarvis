-- Server-coordinated AMK rotation protocol. This migration is local-only until separately approved.
-- Rotation stages contain ciphertext only; plaintext AMKs never enter D1.
ALTER TABLE memory_records ADD COLUMN retired_at INTEGER;
CREATE INDEX IF NOT EXISTS memory_by_account_key_retirement
  ON memory_records(account_id, key_version, retired_at);

CREATE TABLE IF NOT EXISTS memory_key_rotations (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  rotation_id TEXT NOT NULL,
  from_key_version INTEGER NOT NULL CHECK (from_key_version > 0),
  to_key_version INTEGER NOT NULL CHECK (to_key_version = from_key_version + 1),
  status TEXT NOT NULL CHECK (status IN ('staging','verified','activated','aborted')),
  expected_approved_count INTEGER NOT NULL CHECK (expected_approved_count >= 0),
  expected_device_count INTEGER NOT NULL CHECK (expected_device_count > 0),
  created_by_device_id TEXT NOT NULL REFERENCES devices(device_id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  activated_at INTEGER,
  PRIMARY KEY (account_id, rotation_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_memory_key_rotation_per_account
  ON memory_key_rotations(account_id) WHERE status IN ('staging','verified');

CREATE TABLE IF NOT EXISTS memory_key_rotation_memory_stage (
  account_id TEXT NOT NULL,
  rotation_id TEXT NOT NULL,
  memory_id TEXT NOT NULL,
  expected_revision INTEGER NOT NULL CHECK (expected_revision > 0),
  payload_ciphertext BLOB NOT NULL,
  payload_nonce BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, rotation_id, memory_id),
  FOREIGN KEY (account_id, rotation_id) REFERENCES memory_key_rotations(account_id, rotation_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS memory_key_rotation_device_stage (
  account_id TEXT NOT NULL,
  rotation_id TEXT NOT NULL,
  recipient_device_id TEXT NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol = 'neo-memory-envelope/v1'),
  algorithm TEXT NOT NULL CHECK (algorithm = 'ECDH-P256/HKDF-SHA256/AES-256-GCM'),
  ephemeral_public_key_jwk TEXT NOT NULL,
  hkdf_salt TEXT NOT NULL CHECK (length(hkdf_salt) = 43),
  nonce TEXT NOT NULL CHECK (length(nonce) = 16),
  ciphertext TEXT NOT NULL CHECK (length(ciphertext) = 64),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, rotation_id, recipient_device_id),
  FOREIGN KEY (account_id, rotation_id) REFERENCES memory_key_rotations(account_id, rotation_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS memory_key_rotation_recovery_stage (
  account_id TEXT NOT NULL,
  rotation_id TEXT NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol = 'neo-memory-recovery/v1'),
  algorithm TEXT NOT NULL CHECK (algorithm = 'AES-256-GCM'),
  nonce TEXT NOT NULL CHECK (length(nonce) = 16),
  ciphertext TEXT NOT NULL CHECK (length(ciphertext) = 64),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, rotation_id),
  FOREIGN KEY (account_id, rotation_id) REFERENCES memory_key_rotations(account_id, rotation_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS memory_key_rotation_device_snapshot (
  account_id TEXT NOT NULL,
  rotation_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL CHECK (length(key_fingerprint) = 58),
  PRIMARY KEY (account_id, rotation_id, device_id),
  FOREIGN KEY (account_id, rotation_id) REFERENCES memory_key_rotations(account_id, rotation_id) ON DELETE CASCADE
);
