# NEO Worker security review and disposable staging readiness

**Status date:** 2026-11-30. This is an engineering readiness review, not a production approval.

## Scope and boundary

- Repository: `shivamchaudhary10082000-ctrl/OpenJarvis`.
- Branch: `neo/foundation-architecture`; PR #1 remains Draft, open, and unmerged.
- Reviewed branch head: `66bc239858c1956344627f082d9a4eeeb0c17b2f`.
- `main`, production, billing, paid inference, and the separate Supabase project were not changed.

## Latest CI evidence

All listed workflows on the reviewed branch head completed successfully:

- [CI run 46307338794](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46307338794): Python/Linux/Windows, Rust, lint, Bandit, Semgrep and dependency/advisory jobs passed.
- [NEO Worker run 46307338673](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46307338673): OpenAPI lint, TypeScript checks, Wrangler dry-run, npm audit at moderate level and Vitest passed; browser persistence was **15/15** across Chromium, Firefox and WebKit.
- [Exact migration-chain rehearsal 46307338788](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46307338788): all 12 SQL migrations ran against isolated SQLite; integrity and foreign-key checks passed; 34 schema objects and provider-budget, OIDC challenge-rate-limit, browser-session and memory-idempotency assertions passed. This was not a remote D1 write.
- [Android harness 46307338706](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46307338706): unit and emulator-instrumentation jobs passed. This is emulator evidence, not a physical-phone sync or revocation test.
- [Memory safety 46307338686](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46307338686), [Web Alpha 46307338866](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46307338866), [Frontend CI 46307338775](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46307338775), [Installer integration 46307338708](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46307338708), and [Docker validation 46307338825](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46307338825) also completed successfully.

## Disposable Worker deployment and health

The latest deployment trigger at branch head, [run 46307335941](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46307335941), was skipped. Its commit did not carry the explicit `[neo-staging-deploy]` marker; this is an intentional gate, not a failed deployment.

The latest actual deployment is [run 46305424246](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46305424246), deployed commit `abb16925b89d07661fe4d4188bc680cfac061b19`, Worker version `2bb5c2e1-7e5a-49e3-8d96-61c706dd5034`:

- Runner-side live `GET /v1/health` returned `{"status":"ok","environment":"disposable-staging"}`.
- Browser index/assets were served and the live Google Web client ID matched the configured repository variable.
- D1-backed OIDC challenge issuance returned a nonce of the expected format and expiry.
- An unauthenticated device-list request returned HTTP 401.
- The D1 migration job was skipped.

The health endpoint is a liveness check, not proof of authenticated database operations or memory/chat readiness. A separate probe from this execution's web-fetch environment could not access the workers.dev URL; the GitHub-runner checks above are the live evidence for this audit.

## D1 state and migration safety

- Application staging D1: `neo-staging-db`, UUID `dd4c03d6-a286-4ac9-abbc-8f162b692acc`.
- [Remote migration run 46281250413](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46281250413) successfully applied the exact 12-file chain to that disposable D1 and verified the migration listing, critical tables, triggers and session indexes.
- The current approval file is `PREFLIGHT_ONLY`. No migration was run during this audit.
- [Source/recovery comparison run 46269676468](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46269676468) recorded matching schema and rows and a remote recovery foreign-key check with no violations. The compared source contained only `d1_migrations`; it was an uninitialized-source recovery exercise, not a populated application-data backup.
- Local source-export SQLite integrity and foreign-key checks passed. Cloudflare denied remote `PRAGMA integrity_check` with `SQLITE_AUTH`; this remains a platform limitation, not a claim of remote integrity verification.
- Recovery D1 remains separate and has not been migrated.

The current 12-file chain is also covered by the isolated SQLite rehearsal above. Never infer that local SQLite tests modify or prove the live D1.

## Authentication and device security

- The primary browser identity path is Google OIDC. The Worker validates RS256 signatures against Google JWKS, issuer, audience, time claims and the one-use challenge/nonce.
- Browser sessions use the `__Host-neo_session` cookie with Secure, HttpOnly and SameSite=Strict attributes, idle and absolute expiry, hashed server-side token persistence, device/key binding and revocation checks.
- Protected device requests require P-256 proof, a timestamp window and one-use nonce; account-level rate limits are enforced.
- Code-level OIDC/session/security tests use mocked provider tokens and local SQLite-backed D1. The staging smoke test above verifies challenge issuance and unauthenticated rejection, but does not verify all authenticated operations.
- PR #1 records owner-side Google sign-in, browser-session resolution and first-browser enrolment on 30 November. That owner test is not independently replayed by the deployment job. Cross-device revocation propagation, live session resume/logout and authenticated memory/chat operations remain unverified.

## AI-provider isolation and privacy

- The deployed Worker configuration is still fail-closed: provider model/URL are unset, monthly spend and token limits are zero, voice budgets are zero, and the chat path returns `model_unconfigured`. No API key was supplied or configured.
- The branch's newer disposable template is prepared for a **Gemini Free Tier test only**, with an internal paid-tier-equivalent shadow ceiling of $0.10/month, 50,000 input tokens, 10,000 output tokens, 8,000 prompt bytes and 256 output tokens per request. Voice and backup providers remain disabled. That template has not been deployed.
- Before any test-provider activation, the owner must verify in AI Studio that the key/project is Free Tier and Google Cloud Billing is not linked. Google's Free Tier may use prompts/responses for product improvement and human review; do not submit patient/health, confidential, credential or private-memory data.
- No billing change, paid provider, or inference activation occurred.

## Remaining work / blockers

1. Owner-side verification of the AI Studio Free Tier and unlinked-billing state before any provider key is configured.
2. Live authenticated session resume/logout and server-side revocation, including propagation to a second device.
3. Complete encrypted-memory approve/reject/delete lifecycle, chat retrieval and persistent conversation history.
4. Physical Android enrollment/sync/reboot/offline/replay and revocation checks.
5. Voice, offline model fallback, delegation and cross-device continuity.
6. Review CSP/security headers and perform an independent security assessment before wider use.

## Explicit non-claims

- No production-ready or independent penetration-test approval.
- No populated user-data backup/recovery rehearsal.
- No independently replayed authenticated cross-device revocation test.
- No live provider response, persistent chat, memory retrieval in AI, voice, offline or delegation completion.
- No main merge, production deployment, billing change or paid inference.


## Latest branch-head verification addendum (2026-11-30)

Reviewed branch head: `66bc239858c1956344627f082d9a4eeeb0c17b2f` (commit message: `NEO: fix model status diagnostic syntax`).

Fresh workflow evidence for this exact PR head:
- [NEO Worker CI 46362030380](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46362030380): completed successfully. OpenAPI lint, TypeScript check, Wrangler dry-run, Worker tests and browser tests all passed.
- [Exact D1 migration SQLite rehearsal 46362030403](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46362030403): completed successfully. This is isolated SQLite validation only; no remote D1 migration was run.
- [Memory safety 46362030369](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46362030369), [Web Alpha 46362030460](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46362030460), [Frontend CI 46362030477](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46362030477), [backup rehearsal 46362030423](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46362030423), [Installer integration 46362030343](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46362030343), [Deploy Documentation 46362030379](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46362030379), and [Docker validation 46362030394](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46362030394) completed successfully.
- The aggregate CI [46362030550](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46362030550), Android instrumentation [46362030456](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46362030456), and Desktop Build [46362030392](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46362030392) were still in progress at the time of this addendum. No final result is claimed for those workflows.
- Latest actual Worker deployment remains [46305424246](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46305424246), deployed from `abb16925b89d07661fe4d4188bc680cfac061b19`. Its runner logs were freshly inspected: Worker deployment and `/v1/health` passed; browser assets, Google OAuth configuration, D1-backed OIDC challenge issuance and unauthenticated device-list HTTP 401 passed. The migration job was skipped.
- Latest deployment workflow trigger [46353771893](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46353771893) was skipped for commit `f307b7b9c0b96b2099ffc7032d4b4b8842bed653`, because its commit did not carry the explicit deployment marker. This was an intentional gate, not a deployment failure. The current head `66bc239858c1956344627f082d9a4eeeb0c17b2f` has no deployment marker in its commit message; no staging deployment was forced.

No D1 migration, production action, billing change or paid-provider activation occurred in this review.
