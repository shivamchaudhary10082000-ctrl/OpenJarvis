# NEO engineering decision ledger

Updated: 2026-12-02

## Active route: no R2 activation

R2 subscription activation and bucket creation are not part of this route. Do not prompt the owner to activate R2 or create an R2 bucket. Continue with the existing encrypted GitHub Actions artifact and owner-local recovery path; no new paid storage service is required.

This is a deliberate decision, not a temporary step to be repeatedly reconsidered.

## Current constraints

- Continue only on `neo/foundation-architecture` / Draft PR #1.
- Keep `main`, production and releases untouched.
- Existing disposable Cloudflare Worker and D1 resources are already provisioned; do not create additional Cloudflare resources or enable billing as part of this work.
- No provider billing activation or inference call was performed during this review. The last successful live staging deployment exposed a Gemini model name/URL and a $0.10 monthly spend ceiling in its Worker bindings. The deployment workflow does not set `MODEL_PRIMARY_API_KEY`, but the current live Worker secret-name listing has not yet been verified; do not claim live inference is disabled until that read-only audit completes.
- The engineering branch template now sets primary/backup model names to `unset`, provider URLs to empty, spend/token/pricing budgets to zero, and the staging deploy gate rejects non-disabled inference settings. This disabled template has **not** been deployed to the live Worker yet.
- No Supabase modifications; it is a separate project.
- Application staging D1 `neo-staging-db` (`dd4c03d6-a286-4ac9-abbc-8f162b692acc`) has migrations 0001–0012 applied by successful workflow run `46281250413`.
- Migration 0013 (`0013_trusted_device_approval.sql`) is pending and has not been applied remotely.
- Keep `infra/cloudflare/D1_MIGRATION_APPROVAL.txt` at `PREFLIGHT_ONLY` unless the owner separately reviews and explicitly approves the exact migration operation.
- Keep `infra/cloudflare/D1_BACKUP_EXECUTION_APPROVAL.txt` at `NO` unless a separate backup-only operation is explicitly approved.
- Current `D1_RESTORE_ATTESTATION.txt` is `RESTORE_VERIFIED=NO`: the historical backup predates the 0001–0012 remote schema application and cannot authorize another migration.
- Never put the owner-held age private key in GitHub, repository, runner or chat.
- No remote D1 migration may run without a fresh post-baseline backup/restore proof, appropriately scoped D1 permission, and explicit owner approval.

## Backup and recovery route

Use the existing encrypted GitHub Actions artifact workflow and owner-local restore script. The owner-held age private identity stays on the owner's device; the GitHub artifact contains ciphertext and checksums only. No R2 bucket or R2 credentials are required.

Historical evidence and limits:

- Encrypted backup run `46057674341` succeeded and was restored to the separate recovery D1.
- That backup contained only the `d1_migrations` table with zero migration rows. It was a valid backup of an uninitialized source, not a populated NEO application database.
- The subsequent remote migration workflow `46281250413` applied migrations 0001–0012 to the application staging D1. Therefore the earlier restore attestation is stale for any future migration.
- The synthetic artifact rehearsal `46684303714` passed encryption-before-upload, checksum, tamper detection, decryption and isolated SQLite restore. It did not access Cloudflare or back up live staging data.
- Before any future migration, create a fresh encrypted backup of the current staging D1, restore it into the separate recovery D1, compare schema and every table's rows, and attest a backup run created after the latest successful schema-migration workflow. The migration workflow now checks that timestamp ordering.

Remote Cloudflare `PRAGMA integrity_check` was previously denied with `SQLITE_AUTH`. Local exported-source integrity and foreign-key checks passed; do not claim that remote integrity was verified.

## Disposable staging boundary

- Latest known successful disposable Worker deployment: run `46371058815`, source commit `a598b733354424e857cf5e53ca881777a286f2e1`, Worker version `136bdfdb-2132-4b34-8532-1c3356699105`.
- That deployment's runner-side health and security smoke checks passed, and its D1 migration job was skipped.
- The current engineering branch head is newer than that deployment. A later staging trigger on the prior head was skipped because it lacked the explicit deployment marker.
- Do not deploy the current head until the owner explicitly authorizes a disposable-staging deployment. Production remains out of scope.

## Next engineering work

1. Finish fresh CI verification for the Worker, Android token-store test, and frontend dependency audit fixes on the engineering branch.
2. Obtain explicit authorization before deploying the current engineering head to disposable staging; keep the migration job disabled.
3. Verify the current-head Worker health, browser assets, OAuth configuration and authentication boundaries after that deployment.
4. Complete a real two-device approval, rejection and revocation cycle.
5. Before any future D1 migration, perform a fresh post-baseline encrypted backup and owner-local recovery verification; only then seek separate, explicit migration approval.
6. Continue real OAuth/device/session/chat code-level tests, with mock/local boundaries disclosed.
7. Report concrete evidence and blockers; do not infer completion from CI alone.
