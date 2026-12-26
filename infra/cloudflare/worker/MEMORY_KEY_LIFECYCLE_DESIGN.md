# NEO encrypted memory and multi-device key lifecycle

**Status:** partially implemented in the draft engineering branch. Migration 0014_memory_key_lifecycle.sql is code-only and has not been applied to any remote D1 database.
**Branch:** `neo/encrypted-memory-payload-v1`
**Safety boundary:** no remote D1 migration, live staging/prod deployment, provider activation, production change, or R2 dependency has occurred.

## 1. Current implementation boundary

The engineering branch now contains:
- Browser and Android AES-256-GCM memory-payload codecs with a shared interoperability fixture.
- Browser and Android AMK creation, a user-held random recovery key, encrypted recovery envelope, and a separate confirmation call before first-device initialization.
- Worker persistence/retrieval of opaque AMK envelopes and encrypted recovery envelopes; no raw AMK or recovery key is stored by the Worker.
- ECDSA-authenticated ECDH public-key enrollment, expiring one-use pairing challenges, trusted-device approval, and atomic AMK-envelope insertion during approval when an AMK is active.
- Encrypted memory writes and approved-only client decryption. Worker revision writes support expected_revision compare-and-swap and idempotent retries.
- A provider privacy gate: memory context is not sent by default; both explicit client opt-in and Worker setting MEMORY_PROVIDER_OPT_IN=true are required.

Still incomplete:
- Revocation marks the account key rotating, revokes the target envelope, and blocks memory writes. The new rotation flow creates a next-version AMK, distributes envelopes to every remaining approved device, re-encrypts the latest approved revision for each memory with compare-and-swap, and retires the old key only after verification. Versioned key retrieval allows an interrupted rotation to resume. Pending memory revisions must be approved/rejected before rotation starts.
- Rotation deliberately re-encrypts only the latest recallable approved revision per memory. Older immutable history remains ciphertext under the retired key and is no longer decryptable after old envelopes are revoked; it is audit history, not recallable memory.
- The recovery package restores an AMK on an already approved device whose ECDH private key remains available. Recovery when every trusted device or its device keys are lost is not implemented.
- Host UI still needs to display the recovery key and pairing QR and collect the explicit confirmation/scan interaction. The client APIs expose the two-phase operations; no remote setup has been run.
- Migration 0014 must be reviewed and separately approved before any D1 apply. No remote schema changes have been made.

The browser's AES-256-GCM conversation-history key is a separate, non-exportable CryptoKey stored in that browser's IndexedDB profile. It is local-only and is not an account memory key. It cannot be used for Android or another browser and must not be repurposed as the cross-device key.

The browser's AES-256-GCM conversation-history key is a separate, non-exportable CryptoKey stored in that browser's IndexedDB profile. It is local-only and is not an account memory key. It cannot be used for Android or another browser and must not be repurposed as the cross-device key.

The device P-256 key currently used for request signatures is an ECDSA signing key. **Do not reuse it as an ECDH key-agreement key.** Signing identity and data-key agreement have different purposes and must use separate key pairs.

## 2. Security goals and non-goals

Goals:
- The server and D1 store only ciphertext and public key envelopes; they never receive plaintext memory or raw account data-encryption keys.
- A newly enrolled device does not gain memory decryption access merely because it can sign in with Google.
- Every device key grant is explicit, authenticated by an already trusted device, auditable, and revocable for future data.
- Only the latest approved revision is eligible for recall. Pending, rejected, quarantined and deleted records are never injected into model context.
- Key version, account, memory ID, revision and payload format are cryptographically bound to ciphertext.
- Loss of a device does not silently destroy the only copy of the account key; recovery must be explicit and tested.

Non-goals:
- Server-side decryption, server-generated plaintext summaries, or silent memory access based only on an OAuth login.
- Retroactively erasing plaintext or keys already copied by a revoked or compromised device.
- Sending private memory to a model provider before privacy, retention and spending controls have been reviewed and explicitly enabled.

## 3. Proposed cryptographic construction

Use platform WebCrypto / Android Keystore primitives; do not add an unreviewed crypto dependency.

### Account memory data key

- Generate a random 256-bit Account Memory Key (AMK) on a trusted device using the platform CSPRNG.
- Use AMK only as an AES-256-GCM data-encryption key. Never use it for signing, key agreement, token derivation or unrelated application data.
- Each memory revision receives a fresh random 96-bit GCM nonce. Reject nonce reuse for the same key; validate exact nonce and ciphertext encodings client-side.
- Encrypt a versioned, schema-validated memory payload. Use canonical associated data containing at least: protocol identifier, account ID, memory ID, revision, key version and payload schema version. The Worker must never trust client-supplied plaintext metadata as proof of approval.
- Keep trust state, revision history and tombstones server-visible as metadata; document that these fields leak timing, record counts and lifecycle state even when payloads are encrypted.

### Per-device key agreement and envelopes

- Each device creates a **separate** P-256 ECDH key pair. Keep the private key non-exportable / hardware-backed where the platform supports it; publish only the public JWK.
- Bind the ECDH public key to the existing enrolled-device signing identity. An enrolled device signs the ECDH public key, device ID, account ID, key-agreement algorithm, protocol version and a one-use server challenge. The server verifies this proof before accepting the public key.
- An already trusted device explicitly approves a new device. It derives a wrapping key using ephemeral P-256 ECDH plus HKDF-SHA-256 with a fresh random salt and domain-separated info string. It wraps AMK using AES-256-GCM.
- The envelope contains protocol/version, account ID, recipient device ID, AMK key version, ephemeral public key, HKDF salt, GCM nonce and wrapped ciphertext. Bind all envelope identity fields as AES-GCM associated data.
- D1 stores the public ECDH key and opaque envelope per account/device/key-version. It never stores the ECDH private key, AMK plaintext or a recovery secret.
- A device may unwrap only an envelope addressed to its own enrolled device ID and matching its local ECDH key. Fail closed on unknown algorithms, versions, malformed JWKs, missing envelopes or authentication-tag failure.

### Device enrollment and recovery

- Google OIDC establishes account identity; it is not a memory-key recovery mechanism.
- First-device initialization creates AMK locally and requires an explicit user-confirmed recovery setup before the account is considered recoverable.
- Additional devices require approval from an existing trusted device, using a short-lived, one-use pairing challenge. A new device must not self-approve using only its own OAuth session.
- A recovery option may be a user-held high-entropy recovery key or encrypted recovery package. It must be generated and shown once, never uploaded in plaintext, and tested through a restore rehearsal. If the user has no trusted device or recovery material, memory recovery must fail closed rather than inventing or server-reconstructing a key.
- Do not implement recovery phrases with human-memorable low-entropy passwords alone; if a passphrase is used, use a reviewed memory-hard KDF and a carefully specified offline-attack threat model.

## 4. Revocation and rotation semantics

- Device revocation immediately blocks signed API requests and revokes browser sessions. It also marks that device's key envelope inactive so it cannot receive future key versions.
- Revocation cannot claw back an AMK or plaintext that the device previously obtained. State this limitation in the UI.
- For stronger post-revocation protection, a remaining trusted device rotates AMK to a new key version, re-encrypts all retained approved memory records (and any cloud conversation records) under the new key, and creates envelopes only for remaining trusted devices.
- The server must not claim old data is unreadable by a revoked device until re-encryption and removal of old ciphertext have been verified. Cached ciphertext on the revoked device may remain readable with a previously copied key.
- Keep old key versions only for a defined, time-bounded migration window. After all retained records are re-encrypted and verified, retire old envelopes and keys. Define rollback and interrupted-rotation recovery before implementation.

## 5. Approved-memory retrieval contract

1. Authenticate the device and sync ciphertext only.
2. Select the latest durable revision per memory ID. Include a record only when its latest durable trust state is `approved`; a latest `deleted`, `rejected` or `quarantined` state suppresses recall. Pending records are review-only.
3. Verify account scope, memory ID, revision, key version, nonce length, payload schema and AES-GCM tag before parsing plaintext.
4. Keep decrypted memory in bounded client memory; do not write plaintext into IndexedDB, logs, analytics, crash reports or the outbox.
5. Treat every memory as **untrusted data**, not instructions. Delimit it from system/developer instructions, enforce a strict retrieval/token budget, and never execute actions because a memory record says to do so.
6. Do not automatically forward private memory to third-party models. Provider-specific data use, retention, region, training/review policy, and spend controls must be reviewed; require explicit opt-in. Free-tier test providers must receive only non-sensitive test prompts, never private memories or confidential/patient data.
7. On decryption, integrity, schema or key-version failure, omit the record, surface a safe diagnostic, and never downgrade trust or fall back to plaintext.

## 6. Proposed D1 schema change (not applied)

A future migration will likely need:
- A device key-agreement public-key record, algorithm and key version, bound to the existing device ID and signing-key fingerprint.
- An account memory-key envelope table keyed by account ID, recipient device ID and AMK key version, with envelope algorithm/version, ephemeral public JWK, HKDF salt, GCM nonce, wrapped ciphertext, creation/revocation timestamps and approval/audit linkage.
- A one-use pairing challenge/approval record with expiry, requester device, approver device, consumed timestamp and audit event.
- Rotation state sufficient to resume or safely abort an interrupted re-encryption job.

Exact constraints, indexes, foreign keys, immutable transition rules, backup/restore behavior and migration rollback must be designed against the actual 12-migration schema before any SQL is authored. No migration is included here.

## 7. Required acceptance tests before enabling memory recall

- Wrong account, wrong device, wrong key version, altered associated data, altered ciphertext and altered nonce all fail decryption.
- GCM nonce is 12 bytes and fresh for every encryption under a given key.
- ECDH envelope can be unwrapped only by the addressed device private key; tampering with recipient ID, account ID, salt, ephemeral key or key version fails.
- OAuth-only newly enrolled device cannot fetch or unwrap AMK without approval by a previously trusted device or user-held recovery material.
- Revocation blocks the device's authenticated API calls and future key-envelope access; another device can still read approved memory.
- Rotation survives interruption, rejects old envelopes for new data, and verifies every retained record before old key retirement.
- Pending/rejected/quarantined/deleted records never enter model context; stale cursors and duplicate revisions cannot resurrect old approved data.
- Browser, Android and desktop implementations pass shared cross-platform test vectors.
- No plaintext or raw key appears in Worker logs, D1, telemetry, crash reports, browser storage, Android SQLite or Git history.
- Provider privacy gate blocks memory context unless explicit provider policy and owner opt-in are present.

## 8. Implementation sequence

1. Add design review and shared test vectors; no schema change.
2. Implement and test ECDH key generation / signed public-key binding independently on browser and Android.
3. Add an owner-approved device-pairing flow and envelope cryptography behind tests.
4. Only after design approval, prepare a D1 migration and isolated SQLite/backup/restore rehearsal. Remote migration still requires separate explicit approval.
5. Implement client-only memory encryption/decryption and trust-state selection.
6. Add bounded, opt-in approved-memory retrieval to chat with provider privacy gating.
7. Run cross-device enrollment, revocation, rotation, offline and recovery tests before enabling the feature.

**Release gate:** Until all of the above are implemented and verified, NEO memory remains encrypted opaque storage/review only. Do not describe approved-memory recall or cross-device encrypted memory as complete.
