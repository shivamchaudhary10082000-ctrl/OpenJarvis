# NEO Cloudflare D1 migration baseline

**Baseline date:** 2026-11-29  
**Engineering branch:** `neo/foundation-architecture`  
**Scope:** validate the exact checked-in migration chain and record the current disposable-D1 starting state. This document is not approval to apply migrations.

## Decision

- **Migration chain:** 12/12 migrations pass the isolated SQLite rehearsal.
- **Remote migration state:** all 12 remain pending on the source D1.
- **Migration approval:** `NO` (`infra/cloudflare/D1_MIGRATION_APPROVAL.txt`).
- **Restore attestation:** `RESTORE_VERIFIED=NO` (`infra/cloudflare/D1_RESTORE_ATTESTATION.txt`).
- **Remote schema writes:** none authorized or performed by this baseline.
- **Production:** no merge to `main`, production deployment, or release.

The phrase “12/12 pass” means the SQL files were executed in a temporary, isolated SQLite database. It does **not** mean the 12 migrations have been applied to Cloudflare D1.

## Exact migration allow-list

The remote workflow allow-list and isolated rehearsal both require this exact ordered set:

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

The rehearsal fails closed if the checked-in SQL file list differs from the remote workflow's allow-list, if the approval file is not exactly `NO`, or if the restore attestation is not `RESTORE_VERIFIED=NO`.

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
- Source application tables: none.
- Source applied migration rows: 0.
- Pending migration files: 12.
- The recovery database matches the current uninitialized source state; it is not a migrated application database.

## Authorization required before staging initialization

Do not change either gate based on this rehearsal alone. A future, separately authorized staging initialization must deliberately review:

1. The empty-source baseline and the fact that no NEO user data is being restored.
2. The exact 12-file migration allow-list and this successful isolated rehearsal.
3. The disposable target identity and a fresh pre-migration backup / Time Travel bookmark.
4. The expected initial account/device state and post-migration verification plan.
5. Explicit owner approval to initialize only the named disposable staging D1.

Until then, keep `D1_MIGRATION_APPROVAL.txt` at `NO` and `RESTORE_VERIFIED=NO`. Never treat the successful isolated SQLite rehearsal as permission to run `wrangler d1 migrations apply --remote`.
