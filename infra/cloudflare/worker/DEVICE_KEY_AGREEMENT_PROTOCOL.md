# NEO device ECDH and account-key envelope protocol

**Status:** browser ECDH primitives, durable public-key binding, AMK bootstrap/recovery envelopes and trusted-device distribution routes are implemented on the clean engineering branch. Owner-facing setup UX and physical acceptance remain outstanding.
**Versions:** `neo-device-key-agreement/v1`, `neo-memory-envelope/v1`.
**Suite:** P-256 ECDH, HKDF-SHA-256, AES-256-GCM (12-byte nonce, 128-bit tag).
**Boundary:** migration 0014 is local-only and isolated-SQLite-rehearsed; it has not been applied to remote D1. No production deployment.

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
The normal NEO ECDSA device signature covers the exact request body. The Worker verifies the authenticated account/device, validates/imports the P-256 point, computes the fingerprint and stores it in devices.capabilities_json; migration 0014 additionally persists the canonical public JWK and fingerprint in device_key_agreement_keys. A second different key for that device receives HTTP 409.

This binds the ECDH public key to the enrolled signing identity. It does not independently prove ECDH private-key possession; successful envelope unwrap is the recipient-possession check. The Worker stores the public JWK only; private ECDH material remains on the device.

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

## Not implemented

AMK initialization, user-held recovery envelopes, durable device-envelope storage/distribution and API retrieval are implemented on the browser/Worker path. Remaining: owner-facing setup/recovery UX, automatic distribution workflow, Android/desktop parity, AMK rotation/re-encryption, provider-consented chat injection, and physical two-device acceptance. Do not describe cross-device memory sharing as active until those lifecycle steps are implemented and tested.


## Worker API and migration 0014

The clean branch adds:
- GET /v1/memory/key/state
- POST /v1/memory/key/bootstrap — first approved device stores its self-envelope and recovery envelope; one-time only
- GET /v1/memory/key/envelope — current device retrieves its active envelope
- GET /v1/memory/key/recovery-envelope — retrieves ciphertext only; the user-held recovery key is never sent to the Worker
- GET /v1/devices/{device_id}/key-agreement — approved devices can retrieve another approved device's public ECDH JWK
- POST /v1/memory/key/envelopes — an approved device distributes an envelope to another approved, non-revoked device with a bound ECDH key

Migration 0014_account_memory_key_envelopes.sql creates the persistence tables and is tested in isolated SQLite only. It remains excluded from the remote migration allow-list. Revocation marks device key bindings and envelopes inactive but cannot claw back AMK bytes previously copied by that device; rotate the AMK and re-encrypt retained memory before claiming post-revocation confidentiality.
