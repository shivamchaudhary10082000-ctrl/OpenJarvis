# NEO implementation status

**As of:** 30 November 2026  
**Engineering branch:** `neo/foundation-architecture`  
**PR:** [#1 — Draft, open, not merged](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/pull/1)  
**Reviewed deployment commit:** `a598b733354424e857cf5e53ca881777a286f2e1`  
**Release boundary:** `main` and production untouched.

## Current verified state

### Disposable Worker and browser Alpha

- Latest disposable staging deployment: [run 46371058815](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46371058815), Worker version `136bdfdb-2132-4b34-8532-1c3356699105`.
- Deployment succeeded. Runner logs verified `/v1/health` returned `{"status":"ok","environment":"disposable-staging"}`, browser assets, Google OAuth configuration, D1-backed OIDC challenge issuance and HTTP 401 for unauthenticated protected routes.
- The same deployment smoke test verified the static browser CSP, HSTS, nosniff, X-Frame-Options and COOP headers, plus the restrictive CSP and nosniff header on Worker API responses.
- The D1 migration job was skipped. No D1 migration or schema write occurred in this deployment.
- Worker CI [run 46370729840](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46370729840) passed OpenAPI lint, TypeScript, Wrangler dry-run, **83 Worker tests**, **18 browser persistence tests** across Chromium/Firefox/WebKit, and `npm audit --audit-level=moderate` with **0 vulnerabilities**.
- Web Alpha [run 46370729906](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46370729906) passed build and verified `dist/_headers` is included in the browser assets.
- Memory safety [run 46370729825](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46370729825), isolated D1 migration-chain rehearsal [run 46370729758](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46370729758), and synthetic encrypted backup/recovery rehearsal [run 46370729912](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46370729912) passed.
- This is not a claim that every unrelated repository workflow is green. Full CI, Android, Installer, Desktop and Docker must be read from their own current runs.

### Owner-reported live AI verification

- On 30 November, the owner reported that the browser NEO session returned the exact requested response `NEO-GEMINI-LIVE-VERIFIED`.
- The UI reported primary/configured/provider-reported model `gemini-3.1-flash-lite`. Backup provider was not configured.
- This is owner-side live evidence, not an independently replayed test in the deployment workflow.
- Do not infer Google Cloud billing status from the response. Do not send private memory, patient/health data, credentials or confidential data to a Free Tier test provider. No paid provider or billing activation is part of this work.

## Authentication and device control

- Google OIDC, one-use login challenge, P-256 signed device requests, one-use nonce/replay protection, account scoping, hashed HttpOnly browser sessions, same-origin mutation checks, heartbeat, device listing and revocation logic are implemented.
- The Worker suite includes a second-device revocation test: device A revokes device B; B's signed bearer request is rejected, its browser session is revoked, and the browser-session request is rejected.
- This is automated integration evidence against the test D1 binding. Owner-side live cross-device revocation and physical Android enrollment/sync/revocation remain unverified.
- The owner should refresh the staging browser and confirm that the Google sign-in/session resume still works under the new CSP. The deployment verifies header presence, not the full interactive Google popup flow.

## Browser conversation persistence

- Conversation history is encrypted locally with AES-256-GCM and persisted in IndexedDB using a non-exportable CryptoKey.
- It survives reload in the same browser profile and can be cleared. It is not uploaded to D1, not synchronized to Android or another browser, and does not import old page-only chat history.
- The browser-local chat key is separate from account memory keys and must not be reused for cross-device memory.

## Memory lifecycle

- D1 memory records remain opaque ciphertext. New writes default to pending; approval/rejection create immutable revisions; deletion uses tombstones. Browser UI can review/manage records.
- The client can cache ciphertext and select recallable revisions, but memory payload encryption/decryption and approved-memory injection into AI chat are **not implemented**.
- [Memory key lifecycle design](MEMORY_KEY_LIFECYCLE_DESIGN.md) specifies separate ECDH device keys, explicit trusted-device approval, wrapped account memory keys, recovery, rotation and provider privacy gates. It is design-only; no schema change or migration is included.
- Never reuse the ECDSA signing key as an ECDH key. Never claim approved-memory recall or cross-device memory sync is complete.

## CSP and HTTP security headers

- Browser static assets ship a Content-Security-Policy and HSTS, nosniff, frame, referrer, COOP and Permissions-Policy headers through `clients/web/public/_headers`.
- Worker-generated API responses add a restrictive API CSP and security headers directly. This is necessary because Cloudflare's static asset `_headers` file does not apply to responses generated by Worker code.
- Google Identity Services is explicitly allowed for script, style, frame and connect sources; `script-src` does not allow inline scripts. Inline styles remain allowed for Google button compatibility and are a documented CSP trade-off.
- The latest disposable deployment smoke test verified header presence on live static assets and API responses. Interactive Google sign-in under the CSP still needs owner-side browser confirmation.

## D1 and recovery boundary

- Application staging D1 is `neo-staging-db` (`dd4c03d6-a286-4ac9-abbc-8f162b692acc`). The existing 12 migrations were previously applied in [run 46281250413](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46281250413).
- No D1 migration was run during this work. The approval file remains `PREFLIGHT_ONLY`. The latest exact-chain test used isolated SQLite only.
- The latest backup/recovery rehearsal used a synthetic database fixture and ephemeral test key. It validates the artifact workflow, not populated application-data recovery from the live source D1.
- Earlier source/recovery comparison [run 46269676468](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46269676468) contained only the `d1_migrations` table in its source; it was not a populated application-data restore.
- Cloudflare denied remote `PRAGMA integrity_check` with `SQLITE_AUTH`; local export integrity and foreign-key checks passed. Do not describe remote D1 integrity as independently verified.

## Dependency and release controls

- Worker uses platform WebCrypto; it has no external runtime cryptography library.
- Worker npm audit reported 0 vulnerabilities and now has an explicit moderate-severity CI gate.
- The Worker package has no committed lockfile, so exact dependency resolution is not fully reproducible; pinning/committing a lockfile remains follow-up work.
- No merge to `main`, production deployment, paid inference, billing activation, new remote D1 migration or R2 dependency.
