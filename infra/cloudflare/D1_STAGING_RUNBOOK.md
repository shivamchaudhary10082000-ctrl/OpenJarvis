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

The legacy D1 Edit token available during the earlier investigation was account-wide and is not approved for use. Cloudflare's newer Developer Platform Content Read-Only roles may provide a narrower read path, but individual-D1 resource scoping and authorization for the D1 SQL query endpoint have not yet been proven. Follow `infra/cloudflare/D1_RECOVERY_DESIGN.md`; do not create a token unless the exact source database can be selected with read-only permissions and write/export/migration capabilities are excluded. Remote recovery remains blocked until that is independently verified.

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

1. Use `.github/workflows/neo-encrypted-d1-backup.yml` to create a fresh encrypted backup of the exact source D1. The workflow is backup-only and requires its own configured backup credential and public age recipient.
2. Download the encrypted artifact from that exact successful run to the owner's device.
3. Run `infra/cloudflare/worker/scripts/verify-d1-backup-offline.sh` locally with the owner's age private identity. This verifies checksum, decryption, SQLite integrity, foreign keys, and the exact applied migration ledger 0001–0013. The private identity never leaves the device.
4. Independently restore into the separate recovery D1 using `infra/cloudflare/worker/scripts/restore-d1-backup-to-recovery.sh` only after the D1 credential limitation is resolved. The script compares remote schema and all table rows with the decrypted backup.
5. Only after the owner-local restore succeeds may the attestation be updated with the exact backup run, checksum, source/recovery UUIDs and latest baseline run. Keep private key material out of GitHub and chat.
6. Review and implement a dedicated 0014-only migration workflow with exact UUID checks, freshness validation, a separate explicit approval gate, and post-apply verification. Do not use the existing 0013 workflow or generic Wrangler command as a shortcut.

## Backup workflow

The backup workflow is `.github/workflows/neo-encrypted-d1-backup.yml`. It:
- verifies the exact source D1 UUID;
- exports SQL to ephemeral runner storage;
- encrypts SQL with the owner's public age recipient before upload;
- uploads only encrypted SQL, checksum and non-sensitive metadata;
- does not hold the owner's age private key;
- does not apply migrations or deploy a Worker.

To start it, the owner must manually select **NEO encrypted disposable D1 backup**, choose branch `neo/foundation-architecture`, and set `confirm_backup=true`. The workflow requires `CLOUDFLARE_D1_BACKUP_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `NEO_BACKUP_AGE_RECIPIENT`. If any are absent, stop; do not substitute a broad token or the Worker deployment credential.

## Deployment separation

The disposable Worker deployment is separate from D1 migration. The current PR #12 staging workflow intentionally skips deployment on pull requests and does not contain a remote D1 migration path. A green health check is not proof that cloud memory is ready.
