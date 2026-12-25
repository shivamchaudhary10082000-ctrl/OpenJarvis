# NEO device ECDH and account-key envelope protocol

**Status:** browser and Android ECDH primitives, signed enrollment binding, one-use pairing challenges, trusted-device approval, and AMK envelope persistence are implemented in the draft engineering branch. Host QR UI and full revocation rotation remain incomplete.
**Versions:** `neo-device-key-agreement/v1`, `neo-memory-envelope/v1`.
**Suite:** P-256 ECDH, HKDF-SHA-256, AES-256-GCM (12-byte nonce, 128-bit tag).
**Boundary:** migration 0014 is committed as code only; it has not been applied to remote D1. No production deployment or remote account memory-key initialization has occurred.

## Device key separation

Each device has two independent P-256 key pairs: ECDSA for NEO API request signatures, and ECDH for key agreement only. Never reuse one key pair for both purposes.

The browser generates an ECDH pair with WebCrypto, exports only the public JWK, re-imports the private half as a non-exportable CryptoKey, and persists it in IndexedDB. Android uses the separate `NeoDeviceKeyAgreement` Android Keystore alias and exports only its public JWK. `NeoAndroidClient.bindKeyAgreement()` submits that public key using the existing ECDSA-signed request. Android API 31+ supports Keystore `PURPOSE_AGREE_KEY`; older versions must fail closed unless a separate software-key policy is reviewed.

Canonical public JWK is compact JSON, exact property order `kty,crv,x,y`, no whitespace:
`{"kty":"EC","crv":"P-256","x":"<base64url-32-byte-x>","y":"<base64url-32-byte-y>"}`
Fingerprint: `ecdh.p256.<lowercase-hex(first 24 bytes of SHA-256(UTF8(canonical-public-jwk-json)))>`. The 192-bit truncated digest fits the existing 64-character capability validator.

## Authenticated public-key binding

After normal device enrollment, client sends `POST /v1/devices/key-agreement`:
```json
{"protocol":"neo-device-key-agreement/v1","algorithm":"ECDH-P256/HKDF-SHA256/AES-256-GCM","public_key_jwk":{"kty":"EC","crv":"P-256","x":"...","y":"..."}}
```
The normal NEO ECDSA device signature covers the exact request body. The Worker verifies the authenticated account/device, validates/imports the P-256 point, computes the fingerprint and stores only `ecdh.p256.<fingerprint>` in existing `devices.capabilities_json`. A second different key for that device receives HTTP 409. No new D1 column/table is used.

This binds the ECDH public key to the enrolled signing identity. It does not independently prove ECDH private-key possession; successful envelope unwrap is the recipient-possession check. The Worker does not persist the public JWK itself in this milestone.

## Account-key envelope

The browser reference exposes `wrapAccountMemoryKey` and `unwrapAccountMemoryKey`. Input AMK is exactly 32 random bytes. Wrapping generates a fresh ephemeral P-256 ECDH pair, 32-byte HKDF salt and 12-byte GCM nonce.

HKDF info is UTF-8 bytes of the following newline-separated fields (no trailing newline):
```
neo-memory-envelope/v1
<account_id>
<recipient_device_id>
<key_version decimal>
ECDH-P256/HKDF-SHA256/AES-256-GCM
```
AES-GCM AAD is UTF-8 bytes of these newline-separated fields (no trailing newline):
```
neo-memory-envelope/v1
<account_id>
<recipient_device_id>
<key_version decimal>
ECDH-P256/HKDF-SHA256/AES-256-GCM
<canonical ephemeral public JWK JSON>
<base64url-no-padding HKDF salt>
```
Envelope fields: `protocol`, `algorithm`, `account_id`, `recipient_device_id`, `key_version`, `ephemeral_public_key_jwk`, `hkdf_salt`, `nonce`, `ciphertext`. Ciphertext is 32-byte AMK plus 16-byte GCM tag. Binary values use unpadded base64url.

Recipient checks expected account/device/key-version before decrypting. Any identity mismatch, malformed encoding, wrong key, or modified AAD/nonce/ciphertext fails closed.

## Android interoperability

- Key generation: `KeyPairGenerator("EC", "AndroidKeyStore")`, `ECGenParameterSpec("secp256r1")`.
- ECDH: `KeyAgreement("ECDH")`.
- HKDF: RFC 5869 HKDF-SHA-256; PRK = HMAC-SHA256(salt, sharedSecret), expand with exact UTF-8 info above to 32 bytes.
- AES-GCM: `AES/GCM/NoPadding`, 12-byte IV, 128-bit tag, exact AAD above.
- JWK coordinates: unsigned 32-byte big-endian X/Y, base64url without padding.
- Do not use platform-default JSON serialization for canonical JWK/AAD.

The deterministic shared fixture is `test/fixtures/neo-key-agreement-v1.json`. Its private scalars and account key are test-only; never use them for a real account.

## Pairing acceptance tests

Browser and Android must both: decrypt the deterministic fixture to bytes `00..1f`; round-trip a fresh 32-byte key; reject wrong recipient private key; reject account/device/key-version substitution; reject modified ephemeral JWK, salt, nonce, AAD or ciphertext; reject malformed/non-P-256/private JWKs; verify fingerprint consistency; reject silent key replacement; and prove private ECDH key never leaves IndexedDB/Android Keystore or appears in logs/requests.

The browser suite tests generation/non-extractability, round-trip, identity substitution, wrong key, salt/ciphertext tampering, malformed inputs, and the deterministic fixture. Android JVM tests consume the same fixture, check fingerprint parity, and exercise round-trip/tampering; an instrumentation test checks Keystore non-exportability. Worker integration tests exercise signed binding, idempotence, replacement conflict, and private/unauthenticated submission rejection.

## Implemented in the draft engineering branch

- Signed ECDH enrollment binding for browser and Android clients.
- Five-minute, one-use pairing challenge; only the challenge hash is stored.
- Trusted-device approval verifies the challenge and atomically persists the new device's AMK envelope when the account key is active.
- First-device AMK initialization with a user-held recovery key and encrypted recovery envelope; the client requires a separate confirmation call.
- Browser and Android AES-256-GCM memory codecs, encrypted Worker memory writes, approved-only client decryption, revision compare-and-swap, and provider privacy gating.
- Revocation-triggered rotation start/item/finalize endpoints. They re-encrypt the latest approved revision per memory, distribute the new key to all remaining approved devices, and allow interrupted rotation to resume through versioned envelope retrieval. Pending revisions must be resolved first.

Older immutable revisions remain ciphertext under the retired key and are not recallable after rotation. Do not describe the live staging app as having cloud memory enabled: migration 0014 is code-only and has not been applied.

## Trusted pairing and envelope persistence

Pending enrollment creates a random 256-bit pairing challenge with a five-minute expiry; only its SHA-256 hash is stored. The pending client exposes the challenge token and ID for a QR payload. A trusted device signs the approval request and, when an account AMK is active, wraps that AMK to the pending device's authenticated ECDH public key. The Worker validates the challenge and inserts the device approval, consumes the challenge, stores the recipient envelope, and records the audit event in one D1 batch. Replayed, expired, wrong-device, or mismatched challenges fail closed.

POST /memory/keys/initialize stores the first device envelope and recovery envelope only after a client confirmation flag. GET /memory/keys returns only the requesting approved device's envelope. POST /memory/keys/envelopes is used for trusted rewrapping/recovery. Server-side storage is ciphertext-only.

## Remaining release blockers

- A QR/recovery UI must render the client-returned challenge/recovery material and collect user confirmation.
- The host UI still needs to render the returned recovery key and pairing QR and collect the user's confirmation/scan interaction.
- Full account recovery after loss of every trusted device is not supported by the symmetric user-held recovery code alone.
- Migration 0014 is not applied to any remote database.
