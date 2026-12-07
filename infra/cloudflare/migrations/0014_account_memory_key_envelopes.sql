-- Encrypted account-memory key lifecycle metadata and opaque envelopes.
-- The Worker stores public ECDH keys and ciphertext only; AMK and recovery secrets stay client-side.
CREATE TABLE IF NOT EXISTS device_key_agreement_keys (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(device_id) ON DELETE CASCADE,
  protocol TEXT NOT NULL CHECK (protocol = 'neo-device-key-agreement/v1'),
  algorithm TEXT NOT NULL CHECK (algorithm = 'ECDH-P256/HKDF-SHA256/AES-256-GCM'),
  public_key_jwk TEXT NOT NULL,
  fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 58),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (account_id, device_id)
);
CREATE INDEX IF NOT EXISTS device_key_agreement_by_account ON device_key_agreement_keys(account_id, revoked_at);
CREATE TABLE IF NOT EXISTS account_memory_key_state (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  active_key_version INTEGER NOT NULL CHECK (active_key_version > 0),
  initialized_by_device_id TEXT NOT NULL REFERENCES devices(device_id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_key_envelopes (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  recipient_device_id TEXT NOT NULL REFERENCES devices(device_id) ON DELETE CASCADE,
  key_version INTEGER NOT NULL CHECK (key_version > 0),
  protocol TEXT NOT NULL CHECK (protocol = 'neo-memory-envelope/v1'),
  algorithm TEXT NOT NULL CHECK (algorithm = 'ECDH-P256/HKDF-SHA256/AES-256-GCM'),
  ephemeral_public_key_jwk TEXT NOT NULL,
  hkdf_salt TEXT NOT NULL CHECK (length(hkdf_salt) = 43),
  nonce TEXT NOT NULL CHECK (length(nonce) = 16),
  ciphertext TEXT NOT NULL CHECK (length(ciphertext) = 64),
  created_by_device_id TEXT NOT NULL REFERENCES devices(device_id),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (account_id, recipient_device_id, key_version)
);
CREATE INDEX IF NOT EXISTS memory_key_envelopes_by_account_version ON memory_key_envelopes(account_id, key_version, revoked_at);
CREATE TABLE IF NOT EXISTS memory_key_recovery_envelopes (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  key_version INTEGER NOT NULL CHECK (key_version > 0),
  protocol TEXT NOT NULL CHECK (protocol = 'neo-memory-recovery/v1'),
  algorithm TEXT NOT NULL CHECK (algorithm = 'AES-256-GCM'),
  nonce TEXT NOT NULL CHECK (length(nonce) = 16),
  ciphertext TEXT NOT NULL CHECK (length(ciphertext) = 64),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (account_id, key_version)
);
