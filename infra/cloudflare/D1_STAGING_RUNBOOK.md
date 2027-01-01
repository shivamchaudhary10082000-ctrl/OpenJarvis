# NEO disposable D1 staging runbook

## Current state — 2026-12-25

- Application staging database: `neo-staging-db`, UUID `dd4c03d6-a286-4ac9-abbc-8f162b692acc`.
- Recovery database: `neo-staging-recovery-test`, UUID `a426343d-7c85-4441-a46a-7b7cead38ceb`.
- Migrations 0001–0013 are applied to application staging.
- Migration `0014_memory_key_lifecycle.sql` exists in PR #12 as code only. It has NOT been applied to either D1 database.
- Latest recorded applied-baseline workflow run: `50567111870`.
- Previous backup/restore run `50512473025` was verified against older baseline `46281250413`; it is historical evidence only and is not sufficient for 0014.
- `D1_RESTORE_ATTESTATION.txt` is deliberately `RESTORE_VERIFIED=NO` until a fresh backup and independent recovery restore are completed.
- `D1_MIGRATION_APPROVAL.txt` remains `PREFLIGHT_ONLY`.
- No remote D1 migration path exists in the current PR #12 staging workflow. Do not run Wrangler migrations manually.

## Hard safety boundaries

This runbook covers disposable staging only. Never substitute a production database, a different D1 UUID, or the Worker deployment token.

Do not:
- apply migration 0014 before a fresh encrypted backup and independent restore;
- restore over the source application staging database;
- change approval files to trigger a migration without a separately reviewed 0014-only workflow;
- put plaintext SQL, database rows, credentials, signed URLs, or private recovery keys in Git, issues, PRs, Actions logs/artifacts, or chat;
- use a broad account-wide D1 Write token merely to bypass the recovery gate.

The legacy D1 Edit token available during the earlier investigation was account-wide and is not approved for use. Cloudflare's published Developer Platform roles currently support D1 product-level scope (all D1 databases in the account), but do not document individual-D1 resource scope; Cloudflare's September 2026 announcement described D1 resource-level permissions as planned. Legacy D1 Read is account-scoped. Neither is single-database access. Do not create either token under the current boundary. Follow `infra/cloudflare/D1_RECOVERY_DESIGN.md` for the owner decision gate. Remote recovery remains blocked until that is independently verified.

## Migration inventory

The applied chain is:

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

Pending code-only migration:
- `0014_memory_key_lifecycle.sql`

## Read-only recovery design

See [`D1_RECOVERY_DESIGN.md`](./D1_RECOVERY_DESIGN.md) for the current owner-controlled read-only credential investigation, extraction constraints, and security requirements. The design is not authorization to create a token, deploy a Worker, or query the source.

## Required recovery sequence before 0014

1. **Currently blocked — do not dispatch the existing backup workflow.** Its Wrangler export requires account-wide D1 Write and may temporarily lock the source. `D1_BACKUP_EXECUTION_APPROVAL.txt` is `NO`; the manual dispatch input is not permission to bypass the owner's credential boundary. See `D1_RECOVERY_DESIGN.md` for the exact workflow/script review.
2. Currently blocked: Cloudflare's published permissions do not offer a documented individual-D1 resource scope. Do not create or use a D1 product-level/all-databases read token or legacy account-scoped D1 Read unless the owner explicitly approves that broader visibility after understanding the trade-off.
3. Implement and test a bounded, full-fidelity extraction and integrity manifest against synthetic fixtures (including BLOB, NULL, empty text, Unicode, large rows and composite keys). Prove source consistency before calling the artifact a backup.
4. Only after a real source artifact is safely captured, download it to the owner's device and run `verify-d1-backup-offline.sh` with the owner-held age identity. This is an offline artifact check, not a restore attestation.
5. Independently restore into the separate recovery D1 only after a separately approved target-write credential and the restore verifier's full-fidelity comparison gaps are closed. Reinspect the target after any failed/interrupted import; never assume it is unchanged.
6. Only after the same-capture source baseline, offline checks, independent restore, full table/schema/migration comparison and integrity checks all pass may the owner update the attestation. Keep private key material out of GitHub and chat.
7. Review and implement a dedicated 0014-only migration workflow with exact UUID checks, freshness validation, a separate explicit approval gate, and post-apply verification. Do not use the existing 0013 workflow or generic Wrangler command as a shortcut.

## Backup workflow

The backup workflow `.github/workflows/neo-encrypted-d1-backup.yml` verifies the source UUID and encrypts the SQL before artifact upload, but its export uses account-wide D1 Write and may lock the source. The push path additionally requires `D1_BACKUP_EXECUTION_APPROVAL.txt=YES`; the current file is `NO`. The workflow comment recommends short-lived credentials and immediate revocation, but no automated revocation exists. Manual dispatch uses `confirm_backup=true` and does not check the approval file. These gates do not constitute owner authorization. **Do not dispatch it under the current approval and credential constraints.** The workflow requires `CLOUDFLARE_D1_BACKUP_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `NEO_BACKUP_AGE_RECIPIENT`; do not substitute an existing broad token or the Worker deployment credential.

## Recovery status

- Android unit and instrumented CI both pass on PR #12 commit `410d84b`.
- The backup-artifact rehearsal is synthetic only; it is not a capture of `neo-staging-db`.
- `D1_RESTORE_ATTESTATION.txt` remains `RESTORE_VERIFIED=NO`.
- No D1 export, source query, recovery restore, remote migration or cloud memory write has been performed.

## Deployment separation

The disposable Worker deployment is separate from D1 migration. The current PR #12 staging workflow intentionally skips deployment on pull requests and does not contain a remote D1 migration path. A green health check is not proof that cloud memory is ready.
