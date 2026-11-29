# NEO Cloudflare Worker

This is the executable NEO API gateway for the disposable staging environment.

## Verified D1 baseline (2026-11-29)

- Application staging D1: `neo-staging-db` / `dd4c03d6-a286-4ac9-abbc-8f162b692acc`.
- Recovery-only D1: `neo-staging-recovery-test` / `a426343d-7c85-4441-a46a-7b7cead38ceb`; it remains separate and is not the application database.
- Encrypted backup, owner-local decrypt, and real restore into the recovery-only D1 were verified. Remote schema/data equivalence passed; Cloudflare denied remote SQLite PRAGMA integrity checks with SQLITE_AUTH, while local integrity and foreign-key checks passed.
- All 12 approved application-staging migrations (0001–0012) were applied successfully in workflow [46281250413](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46281250413). The workflow verified the exact target UUID, fresh pre-migration export, owner-local restore attestation, exact encrypted backup artifact identity, final migration ledger, and critical schema objects.
- The one-time migration approval gate was reset to `PREFLIGHT_ONLY`. No production database was touched.

## Authentication and device security

- Google OIDC ID-token verification uses RS256, issuer, audience, expiry and issued-at validation, plus a server-issued ten-minute one-time nonce for first Google device enrollment.
- Google signing keys are retrieved from Google's JWKS endpoint and cached briefly; unknown key IDs trigger refresh.
- First-device enrollment binds the Google account to a client-generated P-256 public key. Subsequent requests require signed method/host/path/timestamp/nonce/body-hash proof and D1-backed replay protection.
- Browser login issues an opaque 256-bit `__Host-neo_session` cookie with Secure, HttpOnly, SameSite=Strict and Path=/ attributes. Only its SHA-256 hash is stored in D1. Sessions are bound to the enrolled device and public-key hash, use a seven-day idle expiry and 30-day absolute expiry, rotate on re-enrollment, and are revoked on logout or device revocation.
- A supplied invalid browser cookie is authoritative and cannot downgrade to a bearer token. Mutating cookie-authenticated requests must be same-origin.
- Device listing, heartbeat/presence, and immediate account-scoped device revocation are implemented.
- Automated Worker integration tests cover mocked Google OIDC/JWKS, nonce issuance/consumption/replay, browser session issue/resume/logout, cross-origin rejection, no-downgrade behavior, and device/session revocation. These tests do not substitute for a real Google account login against live staging.

## Memory and task APIs

- Client-encrypted memory create/sync, pending-by-default trust, explicit approval/rejection into immutable revisions, tombstones and opaque rowid cursors.
- Memory-write and task-enqueue idempotency keys with request hashes; reusing a key with changed content returns 409.
- Encrypted task enqueue, capability-aware claims, expiring leases, concurrent claim protection and recovery after lease expiry.
- Web client uses a non-exportable P-256 identity in IndexedDB and a ciphertext-only outbox/cache. Android has a Keystore/SQLite transport and storage harness; full physical-device cloud sync remains pending.

## Controlled AI and voice safety

- Primary/backup OpenAI-compatible chat routing, explicit-model no-fallback, automatic fallback policy and route metadata.
- Before inference, the Worker reserves worst-case USD micro-cost and conservative input/output token budgets in D1. Failed attempts are conservatively settled; stale reservations are reconciled at their reserved ceiling.
- Voice endpoints require a positive per-request maximum and share the monthly spend budget.
- **Disposable staging defaults are fail-closed:** provider URLs and credentials are unset; monthly spend and input/output token limits are zero; model prices and voice ceilings are zero. No provider request should be possible until reviewed pricing, hard budgets, credentials and an explicit owner activation decision are in place.

## Disposable staging deployment

The dedicated configuration is `infra/cloudflare/wrangler.disposable.example.toml`. It targets only Worker `neo-api-disposable-staging` and D1 `neo-staging-db` with the exact UUID above. It serves `clients/web/dist` as same-origin assets and routes `/v1/*` through the Worker. The template has no scheduled triggers and no provider secrets.

The staging deployment workflow is guarded by an explicit `[neo-staging-deploy]` commit marker or a separately confirmed manual dispatch. D1 migrations use a separate job and approval gate; a staging deployment marker does not authorize migrations.

## Latest disposable staging deployment

- Deployment workflow [46282581654](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46282581654) completed successfully.
- Deployed commit: `9a56ff48163be0fd10a2033a237cfc2c013a8b2a`.
- Worker version: `52f16a88-06ab-4b05-b669-c198035040bb`.
- URL: https://neo-api-disposable-staging.shivamchaudhary10082000.workers.dev
- Live smoke tests passed for health, browser asset delivery, configured Google Web client ID, D1-backed one-time OIDC challenge issuance/expiry, and unauthenticated device API rejection (401).
- The deployment job skipped the D1 migration job. No migration was run by this deployment.

## Verification status

Latest branch-head CI checks on 2026-11-29:
- Worker CI [run 46281403864](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46281403864): OpenAPI lint, TypeScript check, Wrangler dry-run, Worker tests and Playwright browser persistence tests all passed.
- Browser Alpha build [run 46281404006](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46281404006): TypeScript and production build passed.
- Real Google login, live browser-session lifecycle, live authenticated D1 API calls, real device enrollment/revocation, and browser-to-Android sync still require live staging verification.

Never commit API keys, Cloudflare tokens, Google client secrets, private device keys or memory encryption keys. Do not merge to `main`, deploy production, or activate a paid provider as part of disposable staging work.
