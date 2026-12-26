# NEO disposable D1 backup and recovery runbook

## Current verified state — 2026-12-25

- Source D1: `neo-staging-db`, UUID `dd4c03d6-a286-4ac9-abbc-8f162b692acc`.
- Recovery D1: `neo-staging-recovery-test`, UUID `a426343d-7c85-4441-a46a-7b7cead38ceb`.
- Remote application schema baseline: migrations 0001–0013 are applied; migration 0014 is code-only and has not been applied.
- The prior encrypted backup run `50512473025` and restore were verified against older baseline `46281250413`. They are preserved as historical evidence but are NOT current migration authorization.
- Current attestation is deliberately `RESTORE_VERIFIED=NO`, with required baseline run `50567111870`. A fresh backup and independent restore are required.
- `D1_BACKUP_EXECUTION_APPROVAL.txt` remains `NO`; `D1_MIGRATION_APPROVAL.txt` remains `PREFLIGHT_ONLY`.
- No remote D1 write, migration, deployment, or merge has been performed by this recovery work.

## Security boundary

The repository is public. Never put plaintext SQL, database rows, credentials, signed URLs, private keys, or unencrypted backups in repository files, commits, issues, pull requests, logs, public artifacts, or chat.

The age private identity must remain on the owner's device. The backup workflow encrypts SQL using only the public age recipient before artifact upload. The private identity is never required by GitHub Actions.

**Important credential limitation:** Cloudflare's current published permissions support D1 product-level scope (all D1 databases in an account), while legacy D1 Read is an account permission. Individual-D1 resource scope is not documented as shipped; Cloudflare's September 2026 announcement described D1 resource-level controls as planned. Do not describe a D1 product/account token as database-scoped. Do not create or use a broad D1 Read or D1 Write token merely to make this workflow pass. The owner-local restore script needs remote write access to the separate recovery D1; until an appropriately isolated Cloudflare account or genuinely restricted credential is available and separately approved, stop before remote restore. Offline decryption and SQLite checks may be performed locally, but they do not count as an independent remote restore.

## Fresh encrypted backup

Workflow: `.github/workflows/neo-encrypted-d1-backup.yml`.

The workflow is backup-only. It verifies the exact source UUID, exports SQL on an ephemeral runner, encrypts with the owner's public age recipient, then uploads ciphertext, checksum and non-sensitive manifest only. It does not apply migrations.

1. In GitHub Actions, select **NEO encrypted disposable D1 backup**.
2. Select branch `neo/foundation-architecture`.
3. Select **Run workflow** and set `confirm_backup=true`. This is a read/export operation and may temporarily lock D1 during export.
4. The workflow requires the configured `CLOUDFLARE_D1_BACKUP_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `NEO_BACKUP_AGE_RECIPIENT`. If the required secret/variables are absent, stop; do not substitute a Worker token or migration token.
5. After a successful run, download artifact `neo-staging-d1-encrypted-backup-<run-id>` and extract it on the owner's device. Keep the private age identity outside the repository.

The backup token is currently not known to be available. No workflow dispatch is performed automatically by this assistant; the owner must start the backup from GitHub Actions.

## Owner-local offline verification

Script: `infra/cloudflare/worker/scripts/verify-d1-backup-offline.sh`.

This checks the source UUID, manifest fields, ciphertext checksum, decryption with the owner-held identity, SQLite integrity, foreign keys, and the exact applied migration ledger 0001–0013. It also emits a deterministic schema SHA-256, exact total/table row counts, and type-aware per-table data SHA-256 fingerprints (distinguishing NULL, text, integer, real and BLOB values). Rows are canonicalized before hashing so table digests do not depend on SQLite row-return order. It performs no network calls and touches no remote database.

Run it only on the owner's device with the extracted artifact and private identity path. Never paste the identity, recovery phrase, token, or decrypted SQL into chat.

The CI synthetic fixture exercises empty and non-empty BLOBs, binary data, NULL, empty text, Unicode, a large text/BLOB payload, real numbers, composite primary/foreign keys, exact row counts, a bad migration ledger, and ciphertext tampering.

A passing offline check proves the encrypted artifact is readable and internally consistent and provides a repeatable local inventory. The fingerprints are not compared with a same-capture source D1 baseline, so they do NOT prove source completeness or remote restore equivalence.

## Independent recovery restore

Script: `infra/cloudflare/worker/scripts/restore-d1-backup-to-recovery.sh`.

The script:
- verifies the exact source and recovery database UUIDs;
- decrypts only on the owner's device;
- validates local SQLite integrity and foreign keys;
- sanitizes the SQL import;
- refuses to overwrite a recovery database containing unexpected application tables or a non-empty migration ledger;
- imports only into `neo-staging-recovery-test`;
- compares restored schema and every table's row content against the local decrypted backup.

It requires `AGE_IDENTITY_FILE`, `CLOUDFLARE_ACCOUNT_ID`, and a Cloudflare D1 write credential for the recovery database. Because the available token model may be account-wide, do not run this step until the credential risk is resolved by using a separate isolated Cloudflare account or an actually restricted credential. Never use the application staging or production database as the restore target.

After a successful independent restore, record the exact backup run ID, attempt, commit, creation time and ciphertext SHA-256 in `D1_RESTORE_ATTESTATION.txt`; set `RESTORE_VERIFIED=YES` only after the script's remote schema/data comparison succeeds. Keep the attestation tied to latest baseline run `50567111870`. The private identity remains local.

## Migration 0014 gate

Migration 0014 is authorised in-chat only for `neo-staging-db`, conditional on all recovery checks. This does not authorise production, the recovery D1, or any other database.

The current PR #12 staging workflow is intentionally fail-closed and contains no remote migration path. The CI rehearsal verifies:
- 0001–0013 are the applied baseline;
- 0014 exists as a pending code-only migration;
- the migration approval file remains `PREFLIGHT_ONLY`;
- the restore attestation remains invalidated until a fresh independent restore exists;
- deployment is separate from D1 migration.

Do not change approval markers, add a remote migration command, or bypass the owner-held recovery step. A dedicated reviewed 0014-only workflow must be implemented and verified after fresh recovery evidence exists. The user's prior approval is conditional and does not waive these gates.

## Synthetic rehearsal is not real recovery

`.github/workflows/neo-d1-artifact-recovery-rehearsal.yml` creates an artificial SQLite fixture, encrypts it with a throwaway test key, uploads/downloads ciphertext, detects tampering, decrypts, and restores into a local SQLite file. It has no Cloudflare credentials and no remote D1 access. Passing it proves only the pipeline pattern; it is not a backup or restore of staging data.
