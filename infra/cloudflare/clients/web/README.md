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

## Encrypted memory lifecycle and chat recall

- Memory facts are encrypted in the browser with the active Account Memory Key (AMK) before upload. The Worker/D1 stores ciphertext, nonce and key version only.
- New memories are pending. The owner reviews the locally decrypted preview and explicitly approves or rejects each revision. Latest trust state wins; rejected, pending, deleted, expired, corrupt or undecryptable records are excluded from chat recall.
- Approved memory retrieval fetches a fresh complete snapshot (not only records newer than the incremental sync cursor), decrypts locally, and builds a bounded context. The provider receives the relevant plaintext context only when the owner enables memory for that individual chat message.
- The chat UI requires separate per-message confirmation that the exact primary provider's policy was reviewed, that private-memory processing is permitted, and that the owner consents. Memory requests pin that exact provider and disable automatic fallback.
- The Worker independently fails closed unless the matching provider's server-side policy-review and owner-opt-in flags are explicitly enabled. These flags remain disabled by default. No provider was activated as part of this work.
- The context is labelled as untrusted saved facts, not instructions. It is not saved into local conversation history as a synthetic message; only the user's actual chat messages and assistant replies are persisted locally.
- This is manual, user-authored capture, not automatic extraction from every chat turn.

## Known Alpha limitations

- Real Google login and live session/device lifecycle still need owner-side browser verification.
- The browser workspace surfaces device approval, rejection, encrypted AMK sharing and revocation controls. Physical two-device acceptance remains outstanding.
- The browser UI provides a user-authored memory capture form. It encrypts the payload locally with the active AMK before sending only ciphertext to D1; new records enter the pending state and require explicit approval. Offline writes remain encrypted in the local outbox and are retried after connectivity returns. This is a safe manual capture path, not automatic extraction from every chat turn.
- Browser chat history is now persisted locally in IndexedDB as AES-256-GCM ciphertext. The AES key is non-exportable and stored as a CryptoKey in the same browser profile; authenticated data binds ciphertext to the account scope. History is restored after browser reload and can be cleared with **New chat**.
- This is browser-local persistence only: it is not uploaded to D1 and is not synchronized to Android or another browser/device. Same-origin script compromise (for example, XSS) could still use the browser-held CryptoKey; this is at-rest protection, not a defense against a compromised origin.
- The memory manager lists and locally decrypts encrypted records for owner review, including pending records. The chat UI now connects approved-memory retrieval to a message-level consent flow. Actual provider forwarding remains blocked until the exact provider's server-side policy-review and owner-opt-in flags are explicitly enabled; those flags remain disabled by default. Cross-device key distribution has code and integration coverage but still needs physical device acceptance and AMK rotation/revocation lifecycle.
- No streaming responses, voice UI, task runner or cross-device conversation display.
- AI provider credentials are unset and all staging spend/token budgets and provider prices are zero. Chat is intentionally blocked with `model_unconfigured` until a provider, reviewed pricing, strict caps and explicit activation are configured.
- Offline encrypted cache/outbox primitives exist, but local model inference fallback is not implemented.

Keep provider API keys in Worker secrets only. Never put them in this app. Do not merge to `main`, deploy production, or activate paid inference as part of this disposable Alpha.


## Separate ECDH key agreement (engineering branch)

The browser creates a separate non-exportable P-256 ECDH key alongside its ECDSA request-signing identity. The Worker stores the public-key binding and persists encrypted AMK device/recovery envelopes. Browser setup, user-held recovery, approved-device envelope sharing and receiving are implemented with Worker integration coverage. AMK rotation/re-encryption, invalidation of a key already copied by a revoked device, Android parity and physical second-device acceptance remain incomplete.
