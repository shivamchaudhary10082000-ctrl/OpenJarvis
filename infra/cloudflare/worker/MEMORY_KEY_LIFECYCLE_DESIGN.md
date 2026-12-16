# NEO encrypted memory and multi-device key lifecycle

**Status:** partial implementation on the clean engineering branch; not release-ready.
**Branch:** `neo/clean-engineering-2026-12-07`
**Safety boundary:** migration 0014 is prepared and locally rehearsed only; it has not been applied to remote D1. No production change, provider activation, or R2 dependency.

## 1. Current implementation boundary

The Worker stores opaque memory ciphertext, nonce, key version, trust state and revision metadata. New memory writes are pending by default; approval/rejection creates immutable revisions; deletion creates a tombstone. The browser now has AES-256-GCM memory payload encryption/decryption, latest-approved-revision selection, expiry filtering and a bounded untrusted-memory context builder that fails closed without provider-policy review and explicit owner opt-in. That context builder is not yet connected to the chat request path.

The browser's AES-256-GCM conversation-history key is a separate, non-exportable CryptoKey stored in that browser's IndexedDB profile. It is local-only and is not an account memory key. It cannot be used for Android or another browser and must not be repurposed as the cross-device key.

The device P-256 request-signing key is ECDSA. A separate P-256 ECDH key-agreement identity is generated and persisted in browser IndexedDB. **Never reuse the ECDSA signing key for ECDH.**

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

Migration 0014_account_memory_key_envelopes.sql has now been authored and passes the isolated SQLite rehearsal as part of the 14-file local chain. It creates device_key_agreement_keys, account_memory_key_state, memory_key_envelopes, and memory_key_recovery_envelopes. It is intentionally excluded from the remote migration allow-list and has not been applied to Cloudflare D1.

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


## 9. Implementation checkpoint — 7 December 2026

Implemented and covered by Worker tests on the clean branch:
- First-device AMK generation and device-bound ECDH envelope creation.
- High-entropy 256-bit user-held recovery key and AES-256-GCM recovery envelope; server stores only the encrypted recovery envelope.
- Non-exportable local wrapping key in IndexedDB; AMK bytes are stored only as ciphertext under that local key. The transient AMK bytes must be zeroed by callers after use.
- Durable ECDH public-key persistence, account AMK state, opaque envelope persistence, recovery-envelope retrieval and trusted-device distribution API routes.
- Distribution is rejected unless the recipient device is approved, non-revoked and has a bound ECDH public key.
- Device revocation marks its public-key binding and received envelopes revoked. This does not erase a key already copied by that device; rotation remains required for post-revocation confidentiality.
- Encrypted memory payload crypto and bounded approved-only context construction are implemented as client primitives. Chat integration and actual provider-policy enforcement remain blocked.

The local migration rehearsal validates all 14 SQL files in an isolated SQLite database. The remote migration approval remains PREFLIGHT_ONLY; the remote allow-list still excludes 0014. No D1 migration or deployment was performed.


### Provider privacy enforcement

The client memory-chat method selects one exact configured provider and sends with fallback disabled. The Worker rejects the request unless the signed-in client request carries matching owner consent and the corresponding server-side flags are explicitly set: MODEL_PRIMARY_MEMORY_POLICY_REVIEWED=true plus MODEL_PRIMARY_MEMORY_OWNER_OPT_IN=true for the primary provider, or MODEL_BACKUP_MEMORY_POLICY_REVIEWED=true plus MODEL_BACKUP_MEMORY_OWNER_OPT_IN=true for the backup. All flags default to unset/deny. No live Cloudflare configuration has been changed; provider private-memory forwarding remains disabled until the provider's current data-use/retention policy is reviewed and the owner separately approves that exact provider.


## 10. AMK rotation implementation checkpoint — 16 December 2026

A client-side preparation primitive, `prepareMemoryReencryption`, has been added to `infra/cloudflare/clients/web/neo-memory-key.ts` with focused Vitest coverage. It:

- requires two 256-bit keys and a strictly increasing key version;
- rejects an identical old/new key (the replacement must be independently generated);
- requires a complete caller-supplied revision snapshot, rejects unresolved pending reviews (but permits historical pending revisions superseded by a later durable decision), rejects ambiguous latest durable revisions, and refuses mixed source key versions;
- selects only each memory's latest durable approved revision, decrypts with the source AMK and re-encrypts under the replacement AMK with fresh AES-GCM nonces and the new key version;
- returns ciphertext-only staged outputs and expected source revisions; it does not mutate the input records or contact the Worker.

**This is a preparation primitive, not end-to-end key rotation.** It does not upload replacement revisions, create next-version envelopes, atomically switch the account active key, purge historical ciphertext, retire old recovery envelopes, invalidate old local keys on other devices, or resume an interrupted rotation. The existing append-only `memory_records` table retains old ciphertext. Therefore old-key holders may still decrypt historical copies. Do not expose this helper as a user-facing rotation control or claim stale-key invalidation is complete.

### Required next implementation slice

1. Prepare a local-only migration (proposed 0015) adding explicit rotation state and a ciphertext-retirement marker. Preserve audit metadata while allowing old payload bytes and nonces to be retired; do not delete trust-state/tombstone history.
2. Add an authenticated, compare-and-swap rotation protocol: begin from active version N; stage replacement envelopes and recovery envelope for N+1; append re-encrypted revisions with expected-revision guards; verify every latest durable approved record is N+1 and no unresolved pending reviews remain; atomically activate N+1; only then retire all N ciphertext and old envelopes.
3. Ensure interrupted operations remain on N until verification passes; provide explicit resume/abort semantics and prevent two concurrent rotations.
4. Ensure old-key local copies are deleted only after the server confirms activation and ciphertext retirement. Devices offline during rotation must be forced through explicit recovery/re-enrolment and must not continue to submit N-version writes.
5. Add D1 SQLite rehearsal tests for concurrent rotation, partial batches, missing pages, stale revisions, pending/rejected/deleted memories, corrupted ciphertext, rollback, retry/idempotency, old-key rejection and ciphertext retirement.
6. Keep migration 0015 local-only and excluded from the remote allow-list until isolated restore evidence and separate owner approval.

The helper and tests are committed on the PR branch, but no fresh CI result is available yet for the new head. The AMK rotation release gate remains **blocked** until the full protocol and retirement behavior above are implemented and tested.


## 11. Server-side AMK rotation protocol — 17 December 2026

Implemented on the clean engineering branch; fresh CI verification is pending.

Migration \`0015_memory_key_rotation_protocol.sql\` is local-only. It adds:
- a per-account rotation state row with a partial unique index preventing simultaneous open rotations;
- ciphertext-only staged memory revisions, device envelopes and recovery envelopes;
- \`memory_records.retired_at\` to distinguish ciphertext that has been cryptographically superseded while retaining audit/trust metadata.

Authenticated Worker endpoints:
- \`POST /v1/memory/key/rotation/begin\` — compare active version, block unresolved latest pending reviews, reject inconsistent approved-memory key versions, require every approved active device to have a bound ECDH key, and capture expected memory/device counts.
- \`POST /v1/memory/key/rotation/{id}/memories\` — stage ciphertext-only replacements with expected source revisions; no plaintext AMK or memory payload is accepted.
- \`POST /v1/memory/key/rotation/{id}/envelopes\` — stage exactly one N+1 envelope per currently approved active device plus one N+1 recovery envelope.
- \`POST /v1/memory/key/rotation/{id}/verify\` — compare the staged snapshot to the latest approved memory set, reject pending reviews, and require the trusted-device set and all envelopes to remain complete.
- \`POST /v1/memory/key/rotation/{id}/activate\` — in one D1 batch, compare-and-swap the active version, append new approved revisions, preserve latest deletion tombstones, clear old ciphertext/nonces, remove old device/recovery envelopes, mark activation and audit it. The first CAS statement gates the rest of the transaction; if it does not change exactly one row, the batch does not retire old data.
- \`POST /v1/memory/key/rotation/{id}/abort\` and \`GET /v1/memory/key/rotation/{id}/status\` — clear staged ciphertext on abort and expose state/counts without exposing key material. Mutating operations are restricted to the device that began the rotation.

Memory sync filters retired ciphertext after migration 0015 is present. Older schemas without the retirement column retain their legacy query path; the rotation endpoints themselves require the new local-only schema.

### Explicit residual limits

- The server cannot erase an AMK already copied into an offline device's local storage. This protocol distributes N+1 envelopes to the full active trusted-device set and rejects N-version writes after activation, but client-side cache invalidation, offline outbox recovery and mandatory re-unwrapping on reconnect remain separate required work. Do not claim all stale local keys are invalidated yet.
- The server cannot independently prove that client-submitted ciphertext decrypts to the same plaintext. The client must complete authenticated decryption/re-encryption and verify every staged result before upload; server checks revisions, versions, completeness and atomicity.
- The client orchestration that fetches the complete memory snapshot, invokes \`prepareMemoryReencryption\`, creates envelopes for every approved device, batches staging, resumes safely after network loss and zeroes key bytes is not yet implemented.
- The new integration tests cover a successful server rotation and a concurrent memory-revision change between verification and activation. Broader failure-injection coverage (partial batch retry, concurrent device revocation/enrollment, zero-approved-memory accounts, abort races, recovery-key round trip and multi-page snapshots) remains required.
- Migration 0015 remains excluded from the remote D1 allow-list. No remote migration, deployment or live rotation has occurred.

The protocol is therefore a server-side implementation slice, **not a user-ready rotation feature**. Keep the release gate blocked until fresh Worker and exact SQLite migration rehearsals pass, client orchestration and stale-local-key handling are implemented, and recovery/physical multi-device acceptance is complete.
