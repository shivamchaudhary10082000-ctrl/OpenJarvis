# NEO browser Alpha

This is the first browser-based NEO workspace. The disposable staging deployment serves the UI and API from the same Cloudflare Worker origin.

## Staging URL and deployment evidence

- URL: https://neo-api-disposable-staging.shivamchaudhary10082000.workers.dev
- Deployment workflow: [run 46282581654](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46282581654)
- Deployed commit: `9a56ff48163be0fd10a2033a237cfc2c013a8b2a`
- Worker version: `52f16a88-06ab-4b05-b669-c198035040bb`
- The runner verified health, served browser assets, exact Google Web client ID configuration, D1-backed OIDC challenge issuance/expiry, and unauthenticated API rejection (HTTP 401).
- This does not yet prove an actual human Google login, live browser cookie issuance/resume/logout, or signed authenticated D1 operations. Those require the owner to complete a real Google sign-in in a browser.

## Local build

Requires Node.js 22+.

```sh
npm install
npm run dev
npm run build
```

## Disposable rollout scope

The marked application rollout for encrypted browser-local conversation history deploys only the Worker and browser assets to `neo-api-disposable-staging`. It does not request or run D1 migrations; the existing D1 schema is unchanged.

## Authentication and device identity

- Google Identity Services returns an ID token using the configured Web OAuth client ID and a server-issued, one-time nonce.
- The Worker verifies Google's RS256 signature, issuer, audience, expiry and issued-at time, then consumes the nonce during first-device enrollment.
- The browser generates a P-256 device identity. The private key is re-imported as non-exportable and persisted in account-scoped IndexedDB; only the public key is sent to the Worker.
- Successful browser enrollment creates a Secure, HttpOnly, SameSite=Strict, host-only session cookie. Subsequent requests use device-signed proofs; the ID token is not retained after cookie establishment.
- Browser sessions are tied to the enrolled device and public-key hash, rotate on re-enrollment, and are revoked on logout or device revocation.
- Cloudflare Access is not required for this Google OIDC flow; it remains an optional separately configured fallback.

## Memory manager

The current UI can list encrypted memory revisions, show trust state, approve pending records, reject pending records, and delete approved records through tombstones. The browser does not decrypt the stored payload for display.

## Known Alpha limitations

- Real Google login and live session/device lifecycle still need owner-side browser verification.
- The browser workspace surfaces device approval, rejection, encrypted AMK sharing and revocation controls. Physical two-device acceptance remains outstanding.
- The browser UI provides a user-authored memory capture form. It encrypts the payload locally with the active AMK before sending only ciphertext to D1; new records enter the pending state and require explicit approval. Offline writes remain encrypted in the local outbox and are retried after connectivity returns. This is a safe manual capture path, not automatic extraction from every chat turn.
- Browser chat history is now persisted locally in IndexedDB as AES-256-GCM ciphertext. The AES key is non-exportable and stored as a CryptoKey in the same browser profile; authenticated data binds ciphertext to the account scope. History is restored after browser reload and can be cleared with **New chat**.
- This is browser-local persistence only: it is not uploaded to D1 and is not synchronized to Android or another browser/device. Same-origin script compromise (for example, XSS) could still use the browser-held CryptoKey; this is at-rest protection, not a defense against a compromised origin.
- The memory manager lists, decrypts locally for display, and reviews encrypted records. Pending records are shown to the owner before approval. The browser can also build bounded approved-memory context through a client API, but the UI deliberately does not forward private memory to a provider yet: exact-provider policy review and owner-opt-in gates remain disabled by default. Cross-device key distribution has code and integration coverage but still needs physical device acceptance and rotation/revocation lifecycle.
- No streaming responses, voice UI, task runner or cross-device conversation display.
- AI provider credentials are unset and all staging spend/token budgets and provider prices are zero. Chat is intentionally blocked with `model_unconfigured` until a provider, reviewed pricing, strict caps and explicit activation are configured.
- Offline encrypted cache/outbox primitives exist, but local model inference fallback is not implemented.

Keep provider API keys in Worker secrets only. Never put them in this app. Do not merge to `main`, deploy production, or activate paid inference as part of this disposable Alpha.


## Separate ECDH key agreement (engineering branch)

The browser now creates a separate non-exportable P-256 ECDH key alongside its existing ECDSA request-signing identity. After enrollment it binds the ECDH public-key fingerprint through an authenticated signed request. The Worker stores only that fingerprint in the existing device capability JSON; no D1 schema change is required. Browser-side account-key envelope primitives and an Android/browser deterministic fixture are documented in [DEVICE_KEY_AGREEMENT_PROTOCOL.md](../../worker/DEVICE_KEY_AGREEMENT_PROTOCOL.md). This is protocol groundwork only: trusted-device approval, envelope storage, AMK recovery/rotation, and live second-device pairing remain unimplemented.
