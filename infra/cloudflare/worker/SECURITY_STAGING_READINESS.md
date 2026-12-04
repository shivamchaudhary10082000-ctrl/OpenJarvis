# NEO disposable staging security readiness

Updated: 2026-12-02

## Current verified state

Review checkpoint: 2 December 2026, 10:35 IST.

- Engineering branch: `neo/foundation-architecture`; PR #1 remains draft, open and unmerged. Reviewed head: `84c7c509e5336dd7064e32a1f5d1ab0d3d59d0ae`.
- Latest-head workflow set: 12 of 13 workflows completed successfully. The only outstanding workflow is Desktop Build & Release [run 46813734165](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734165): validation passed; the Windows ARM64 test-installer build was still running at this checkpoint. Release/publish jobs were skipped by their workflow conditions.
- Worker CI [run 46813734265](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734265) passed: 93 Worker tests, 18 native-browser persistence tests across Chromium/Firefox/WebKit, and npm audit with zero vulnerabilities.
- Frontend CI [run 46813734221](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734221), Web Alpha [run 46813734195](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734195), main CI [run 46813734294](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734294), Docker validation [run 46813734111](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734111), documentation [run 46813734157](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734157), memory safety [run 46813734128](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734128), and the remaining completed checks on this head passed.
- Android unit and instrumentation jobs both passed on [run 46813734123](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734123). Installer integration passed all five matrix jobs on [run 46813734291](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734291).
- Latest live read-only staging probe: [run 46813734158](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734158). Its runner parsed the health response as `status=ok` and `environment=disposable-staging`; browser entry asset, CSP/HSTS/nosniff headers, public Google OAuth client configuration and unauthenticated `/v1/devices` and `/v1/model/status` HTTP 401 boundaries passed.
- In that staging run, `deploy-disposable-staging`, `audit-staging-provider-secret-names` and `migrate-disposable-d1` were all skipped. It performed no deployment, secret-name audit, OIDC challenge issuance or D1 write. The read-only probe does not report the deployed commit or Worker version.
- Latest known successful actual deployment remains [run 46371058815](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46371058815), source commit `a598b733354424e857cf5e53ca881777a286f2e1`, Worker version `136bdfdb-2132-4b34-8532-1c3356699105`. It predates the reviewed engineering head.
- Exact D1 migration rehearsal [run 46813734354](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734354) passed all 13 migration files against isolated SQLite, including migration 0013 legacy-device preservation, foreign-key checks and SQLite integrity. This is not a remote D1 migration.
- Encrypted backup/recovery rehearsal [run 46813734219](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734219) passed only with a synthetic SQLite fixture and ephemeral test key; it used no Cloudflare credentials and did not access remote D1.
- Remote staging D1 remains at the last verified 0001–0012 baseline; migration 0013 is pending. `D1_MIGRATION_APPROVAL.txt` is `PREFLIGHT_ONLY`, `D1_BACKUP_EXECUTION_APPROVAL.txt` is `NO`, and `D1_RESTORE_ATTESTATION.txt` is `RESTORE_VERIFIED=NO`. The historical backup was invalidated because it predates the 0001–0012 schema baseline.
- The previous deployed Worker is documented as having a Gemini model name/URL, a USD 0.10 monthly ceiling and non-zero token/pricing limits. Whether a provider API-key secret exists is unknown because the read-only secret-name audit was skipped. The current branch's disposable config sets model names to `unset`, URLs empty and spend/token/voice ceilings to zero, but that config is not deployed. This review did not enable inference, billing or a paid provider.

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

1. Complete Desktop Build & Release [run 46813734165](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46813734165) and inspect its Windows ARM64 installer result.
2. Obtain explicit owner authorization for the read-only provider secret-name audit. The workflow inputs must be `confirm_provider_secret_audit=true` and `confirm_disposable_staging=false`; the job reports only whether the two model-key names exist and never retrieves values.
3. Do not deploy the current Worker head yet. The current deployment workflow explicitly refuses deployment unless migration 0013 has been approved, a fresh owner-local restore is attested, and a successful ancestor run applied migrations 0001–0013. A deployment-only dispatch with the migration job skipped cannot satisfy this gate.
4. Before any remote D1 migration, separately approve backup execution, perform a fresh encrypted backup after the 0001–0012 schema baseline, complete and attest an owner-local restore, and then separately approve the exact 0001–0013 migration using the scoped migration credential. None of these approvals or operations has been performed in this review.
5. After the required migration gate is satisfied and a separate staging-deployment authorization is given, deploy only to the disposable Worker and verify the exact source commit, Worker version, health, browser assets, OAuth config and authentication boundaries.
6. Complete the real two-device enrollment, approval, rejection, revocation and already-issued-session invalidation cycle. Automated integration tests do not replace this physical test.
7. Confirm the interactive Google sign-in/session-resume flow in a real browser under the deployed CSP.

Production, `main`, paid AI activation and unapproved remote D1 migrations remain out of scope.
