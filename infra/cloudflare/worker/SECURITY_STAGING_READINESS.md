# NEO disposable staging security readiness

Updated: 2026-12-02

## Current verified state

- Engineering branch: `neo/foundation-architecture`; PR #1 remains draft, open and unmerged.
- Latest successful live read-only staging probe: [run 46811257981](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46811257981). The already-deployed Worker returned the expected healthy disposable-staging response; browser entry asset, CSP/HSTS/nosniff headers, public Google OAuth client configuration and unauthenticated API boundaries passed.
- The same run explicitly skipped both `deploy-disposable-staging` and `migrate-disposable-d1`. No Worker deployment, OIDC challenge issuance or D1 write was performed by the probe.
- Latest known successful actual deployment remains [run 46371058815](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46371058815), source commit `a598b733354424e857cf5e53ca881777a286f2e1`, Worker version `136bdfdb-2132-4b34-8532-1c3356699105`. It is older than the current engineering head.
- Worker CI [run 46811027527](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46811027527) passed: dependency audit reported zero vulnerabilities, 93 Worker tests passed, and 18 native-browser persistence tests passed across Chromium, Firefox and WebKit.
- Frontend CI [run 46811027809](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46811027809) passed: npm audit reported zero vulnerabilities, 126 tests passed, TypeScript checking passed and the production build completed.
- Exact D1 migration rehearsal [run 46811258032](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46811258032) passed its gate checks and 13-file isolated SQLite rehearsal. This is not a remote D1 migration.
- Android unit and instrumentation checks are still queued on the latest run; the Robolectric test-runner correction is committed but must not be marked verified until those jobs complete.

## Authentication and device security

Automated Worker integration coverage includes:

- Google OIDC issuer, audience, signature, expiry, nonce and single-use challenge checks.
- Browser session creation, hashing, expiry and logout.
- P-256 device request proofs and replay rejection.
- Pending device enrollment and trusted-device approval.
- Device rejection and account isolation.
- Device revocation, revocation of device sessions and rejection of subsequent requests.
- Per-account fixed-window rate limiting.
- Provider budget and reservation enforcement.

The rate-limit integration test was made deterministic: it now uses a one-request test limit, a fixed clock, and verifies both rejection within the window and reset in the next window. The current Worker CI run passed all 93 tests.

Automated integration tests are not a substitute for the remaining physical two-device cycle. Real enrollment, approval, rejection, revocation propagation and already-issued-session invalidation still require two independent device/session contexts.

## D1 migration boundary

- Remote application staging D1 has migrations 0001–0012 applied by successful workflow run `46281250413`.
- Migration `0013_trusted_device_approval.sql` remains pending and has not been applied remotely.
- `D1_MIGRATION_APPROVAL.txt` remains `PREFLIGHT_ONLY`.
- `D1_BACKUP_EXECUTION_APPROVAL.txt` remains `NO`.
- `D1_RESTORE_ATTESTATION.txt` is now `RESTORE_VERIFIED=NO`. Historical backup run `46057674341` predates the 0001–0012 remote migration and contained only the `d1_migrations` table with zero rows. It cannot authorize a later schema change.
- A fresh encrypted backup and owner-local recovery restore, created after the latest successful remote schema-migration workflow, are required before any future migration. The migration workflow now checks this timestamp ordering.
- No remote D1 migration was executed in this review.
- Remote `PRAGMA integrity_check` was previously denied with `SQLITE_AUTH`; local exported-source integrity and foreign-key checks passed. Remote integrity must not be claimed.

## AI provider and spending boundary

The previous successful live deployment's Worker bindings included a Gemini model name and Google Generative Language API URL, a monthly spend ceiling of USD 0.10, and non-zero token limits/pricing. The deployment workflow does not set `MODEL_PRIMARY_API_KEY`, but the presence of a manually configured Cloudflare Worker secret has not yet been verified. Therefore live inference cannot yet be declared disabled, and actual provider spend was not verified.

The engineering branch now:
- sets primary and backup model names to `unset`;
- clears provider URLs;
- sets monthly spend, token and provider-pricing budgets to zero;
- sets voice costs to zero; and
- rejects a disposable-staging deployment if these disabled settings are changed.

This configuration has **not** been deployed to the live Worker. No model inference, billing activation or paid provider call was performed during this review.

A manual read-only secret-name audit is available in the staging workflow. Run it with `confirm_provider_secret_audit=true` and `confirm_disposable_staging=false`. It reports only whether `MODEL_PRIMARY_API_KEY` or `MODEL_BACKUP_API_KEY` exists; it never retrieves or prints values.

## Remaining release gates

1. Complete the queued Android unit and instrumentation jobs after the Robolectric runner fix.
2. Complete the remaining latest-head CI workflows.
3. Run the read-only provider secret-name audit; if a provider key exists, keep the live Worker out of inference until the disabled configuration is deployed.
4. Obtain explicit authorization before deploying the current engineering head to disposable staging. Deployment must keep the D1 migration job disabled.
5. After that deployment, verify the deployed commit, Worker version, health, browser assets, OAuth config and authentication boundaries.
6. Complete the real two-device authorization and revocation cycle.
7. Before migration 0013, obtain separate backup-only approval, perform a fresh post-baseline backup/restore, and obtain separate explicit migration approval.

Production, `main`, paid AI activation and remote D1 migrations remain out of scope.
