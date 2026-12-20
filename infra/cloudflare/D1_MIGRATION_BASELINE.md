# NEO Cloudflare D1 migration baseline

**Baseline date:** 2026-11-29  
**Engineering branch:** `neo/foundation-architecture`  
**Scope:** validate the exact checked-in migration chain and record the current disposable-D1 starting state. This document is not approval to apply migrations.

## Decision

- **Migration chain:** 15/15 migration files are scheduled for isolated SQLite rehearsal; fresh verification is pending.
- **Rehearsal contract:** 15/15 migration files are scheduled for isolated SQLite rehearsal; fresh run pending.
- **Remote migration state:** migrations 0001–0012 were successfully applied to the disposable application staging D1; migration 0013 remains pending in workflow run `46281250413`.
- **Migration approval:** one-time approval was consumed; gate reset to `PREFLIGHT_ONLY` after successful initialization.
- **Historical restore attestation:** the pre-initialization backup/restore was verified for the original empty source, but it is now invalidated for future migrations (`RESTORE_VERIFIED=NO`) because the backup predates remote migration run `46281250413`.
- **Remote schema writes:** only the approved 0001–0012 migration set was applied to the exact disposable staging D1 UUID; no other database was targeted.
- **Production:** no merge to `main`, production deployment, or release.

The isolated SQLite rehearsal and the live D1 migration are separate pieces of evidence: the former validates the migration chain locally; workflow 46281250413 independently proves that all 12 migrations were applied to the exact disposable application staging D1.

## Exact migration allow-list

The remote workflow allow-list and isolated rehearsal require this exact ordered set. Migration 0013 is a newly proposed schema change and has **not** been applied to remote D1; the historical remote application remains exactly migrations 0001–0012.

1. `0001_neo_core.sql`
2. `0002_device_request_nonces.sql`
3. `0003_task_capabilities.sql`
4. `0004_api_rate_limits.sql`
5. `0005_provider_spend_limits.sql`
6. `0006_provider_spend_settlement_guard.sql`
7. `0007_offline_idempotency.sql`
8. `0008_provider_token_budgets.sql`
9. `0009_enforce_settled_token_budgets.sql`
10. `0010_oidc_login_challenges.sql`
11. `0011_browser_sessions.sql`
12. `0012_immutable_terminal_provider_reservations.sql`
13. `0013_trusted_device_approval.sql`
14. `0014_account_memory_key_envelopes.sql` (local design-only; not in the remote apply allow-list)
15. `0015_memory_key_rotation_protocol.sql` (local design-only; not in the remote apply allow-list)

The remote apply workflow fails closed unless the one-time approval file and commit marker explicitly authorize the exact 0001–0013 set, the recovery attestation is verified, the encrypted backup artifact hash/source identity match, the backup was created after the latest successful remote schema-migration baseline, and the target D1 UUID is exact. The local SQLite rehearsal independently enforces the exact ordered SQL allow-list. Migration 0015 adds the staged AMK rotation state machine and ciphertext-retirement schema; it remains local-only alongside 0014 until separately reviewed and approved.

## Isolated SQLite verification

**GitHub Actions run:** [46270820690](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46270820690)  
**Tested branch commit:** `81a42575104eea367e5fee763911ccda659faedd`

Observed successful checks:

- All 12 exact migration files executed in numeric order against a fresh temporary SQLite database.
- Foreign-key check ran after every migration and returned no violations.
- Final SQLite `integrity_check` returned `ok`.
- 34 schema objects were created: 12 tables, 13 indexes, and 9 triggers.
- Provider spend reservation, over-budget rejection, settlement, release accounting, and terminal immutability checks passed.
- Settled-token budget enforcement and settlement ceiling checks passed.
- OIDC challenge rate-limit check passed.
- Browser session uniqueness, revocation rotation, expiry bound, and account-cascade checks passed.
- Memory write-idempotency and foreign-key checks passed.

The rehearsal creates and removes a temporary local SQLite database. It does not connect to Cloudflare D1.

## Backup and source/recovery evidence

Encrypted source backup:

- Backup workflow run: `46057674341`
- Backup workflow commit: `89242f91dac210d0313d2a653cd074d1f74fbfc7`
- Source D1 UUID: `dd4c03d6-a286-4ac9-abbc-8f162b692acc`
- Owner-local offline verification: `OFFLINE_BACKUP_VERIFICATION=PASS`
- Ciphertext SHA-256: `06fcb176c08373d617ab64d38d0b2995eb95f227f6396f4195dec49b3f58bf96`
- Decrypted SQL SHA-256: `12b4d609d563571a2bbe9615dadd52fa835ee6f0e29cdf77ef6c64ca8ec3cb68`
- SQLite integrity: `ok`; foreign-key check: pass.

**Critical limitation:** the verified backup contains only the `d1_migrations` table, with zero applied migration rows. It contains no NEO application tables or user records. It is a valid backup of an uninitialized source schema, not a populated NEO database backup.

Read-only source/recovery equivalence workflow run [46269676468](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46269676468) succeeded for the source and recovery database identities, schema comparison, row comparison, and recovery foreign-key check. The matching user-table set was only `d1_migrations`. Cloudflare D1 denied remote `PRAGMA integrity_check` with `SQLITE_AUTH`; the source export passed local SQLite integrity validation. The remote PRAGMA restriction is recorded as a platform limitation, not interpreted as proof of remote integrity.

## Live D1 baseline

- Source: `neo-staging-db` / `dd4c03d6-a286-4ac9-abbc-8f162b692acc`
- Recovery comparison target: `neo-staging-recovery-test` / `a426343d-7c85-4441-a46a-7b7cead38ceb`
- Application staging database `neo-staging-db` / `dd4c03d6-a286-4ac9-abbc-8f162b692acc`: all 12 migration ledger entries are now applied.
- Recovery-only database `neo-staging-recovery-test` / `a426343d-7c85-4441-a46a-7b7cead38ceb` remains a separate restore-verification target and was not migrated.
- Workflow run `46281250413` verified the final migration ledger plus seven critical tables, three critical triggers, and four browser-session indexes.

## Current migration safety state (2026-12-02)

- Application staging D1 remains at migrations 0001–0012; migration 0013 is not applied.
- `D1_MIGRATION_APPROVAL.txt` is `PREFLIGHT_ONLY`; backup execution approval is `NO`.
- The historical backup run `46057674341` was created on 2026-11-27 and contains only the `d1_migrations` table with zero migration rows. It predates the successful remote schema application in run `46281250413` on 2026-11-29.
- Its previous restore proof is retained as historical evidence but is no longer a valid recovery prerequisite for a new migration. `D1_RESTORE_ATTESTATION.txt` is now `RESTORE_VERIFIED=NO`.
- Before any future migration, create a fresh encrypted backup of the current source D1, restore it into the separate recovery D1, verify schema and every table's rows, and attest a backup run created after the latest successful schema-migration workflow.
- The migration workflow now checks the backup run's creation time against `SOURCE_SCHEMA_BASELINE_RUN_ID` and rejects a backup that predates the baseline.
- No remote D1 operation or migration was performed during the 2026-12-02 engineering review.

## Post-initialization controls

The disposable Worker and browser Alpha were subsequently redeployed successfully by workflow [46282581654](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46282581654). The deployment used the exact application D1 UUID and skipped the migration job. Live runner smoke checks passed for Worker health, browser assets, Google client ID configuration, D1-backed OIDC challenge issuance and unauthenticated API rejection. Real Google sign-in and authenticated browser/device operations remain pending owner-side verification.


The one-time owner approval was used for workflow run `46281250413`. The workflow verified the exact staging database identity, exported a fresh pre-migration SQL backup to the ephemeral runner, verified the owner-local restore attestation and exact encrypted backup artifact SHA-256/source identity, applied the exact 12-file allow-list, and passed post-apply checks. The final remote migration listing showed all 12 entries applied and no migrations remaining.

The migration gate has been reset to `PREFLIGHT_ONLY` to prevent accidental repeat application. Migration 0013 is pending owner review and has not been applied remotely. The recovery-only database was not migrated. No merge to `main`, production deployment, or real AI provider activation was performed.


## Updated deployment/authentication evidence (2026-11-30)

The latest known successful disposable staging deployment is [run 46371058815](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46371058815), commit `a598b733354424e857cf5e53ca881777a286f2e1`, Worker version `136bdfdb-2132-4b34-8532-1c3356699105`. Its runner-side health probe returned `{"status":"ok","environment":"disposable-staging"}`. Browser assets, the configured Google Web client ID, D1-backed OIDC challenge issuance and HTTP 401 on unauthenticated device listing also passed; the migration job was skipped.

PR #1 records owner-side real Google sign-in, browser session resolution and browser-device enrollment on 30 November. The deployment job does not independently replay that authenticated session or verify cross-device revocation propagation. These remain separate verification gates.

Latest branch-head deployment trigger [46307335941](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/46307335941) was skipped because its commit lacked the explicit deployment marker. No deployment or migration failure is inferred from that skip.

The current migration approval remains `PREFLIGHT_ONLY`; this review did not run any D1 migration.


## 7 December 2026 — AMK schema design boundary

Migration `0014_account_memory_key_envelopes.sql` adds local schema support for:
- Persisting each approved device's public ECDH key and fingerprint separately from its ECDSA request-signing key.
- Tracking the active account memory-key version.
- Storing opaque device-bound AMK envelopes and an opaque user-held recovery envelope.
- Revoking a device's public-key binding and envelopes when that device is revoked.

**This migration is design/engineering-branch only.** It is deliberately excluded from the remote disposable-staging migration allow-list. The remote gate remains limited to migrations 0001–0013, the approval marker remains `PREFLIGHT_ONLY`, and no remote migration or deployment is authorized by this schema addition. The local SQLite rehearsal is being expanded to the 15-file chain; this does not mean migration 0013, 0014 or 0015 has been applied to Cloudflare D1.

The recovery envelope is encrypted with a randomly generated 256-bit recovery key. NEO must present that recovery key once to the owner and require the owner to save it outside the server. No plaintext recovery key or AMK is sent to D1. The owner-local D1 restore remains a separate prerequisite before any remote migration.
