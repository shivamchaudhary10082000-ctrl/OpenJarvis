# NEO disposable D1 backup and recovery runbook

Status as of 2026-12-10: **the original owner-held age identity is missing after Termux app-data clearance; the Dec 7 encrypted artifact cannot currently be decrypted. Source D1 existence was last confirmed by the successful backup export on Dec 7, not rechecked on Dec 10. No restore or new migration approval is granted by this runbook.**

## Scope and protected resources

- Source: disposable Cloudflare D1 database `neo-staging-db`, UUID `dd4c03d6-a286-4ac9-abbc-8f162b692acc`.
- Recovery must use a separate disposable D1 database and a separate credential. Never restore over the source database.
- The repository is public. Never place plaintext SQL, database rows, credentials, signed URLs, private keys, or unencrypted backups in repository files, commits, issues, pull requests, logs, or public Actions artifacts.
- The age private key remains owner-held/offline. Only its public age recipient may be stored as a GitHub Actions variable. Never put the private key in GitHub secrets, the repository, a runner, an artifact, or chat. The backup/recovery path uses encrypted GitHub Actions artifacts and an owner-local restore script; it has no R2 dependency.

## Latest encrypted backup candidate

The encrypted backup workflow produced artifact `neo-staging-d1-encrypted-backup-47819108559` in [run 47819108559](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/47819108559), from commit `a2ed11c4ed914ee625f12bbd4e7934087e1ccc0c`. The recorded ciphertext SHA-256 is `809b192818d6247817ab939d208243128b5678452cfcb3699f44cafa8fb405ea`. This artifact is only a candidate: it has not been decrypted with the owner's private identity or restored into recovery D1. Download the artifact from that exact run and compare the manifest/checksum locally.

## Key-loss incident and recovery decision

On 2026-12-10 the original age private identity used for the Dec 7 artifact was confirmed lost after Termux app-data clearance. A replacement owner-held identity was subsequently generated locally at `~/.neo-secure/neo-master.agekey`; its private identity is not stored in GitHub. The replacement identity was locally encryption/decryption-tested, and an encrypted copy was verified byte-identical between the local secure directory and Google Drive (`SHA-256 b05468010342b5542b3e09419f0a67b3c061f5211a96054ef7b243aa98630cb1`). This verifies file-copy integrity, not the security or recoverability of the Google account or separately stored passphrase. The repository's `NEO_BACKUP_AGE_RECIPIENT` must point to the replacement public recipient. The Dec 7 artifact remains undecryptable with the replacement key; preserve it unchanged and do not claim it is recoverable. The next backup must be freshly exported and encrypted to the replacement recipient.

The successful backup workflow run [#47819108559](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/47819108559) confirmed the source D1 UUID and completed a remote SQL export/encryption on 2026-12-07. This is evidence that the source existed and was exportable at that time only; it does not establish that the database still exists or is unchanged on 2026-12-10. The artifact was 19,539 bytes and remains unexpired according to the GitHub artifact listing. Its contents are ciphertext, checksum and manifest only.

If the original key is not found in an independent owner-controlled backup, the safe recovery path is: (1) perform a separately authorized read-only check that the exact source D1 UUID still exists; (2) generate a new age identity locally and make at least two independently secured owner-controlled copies before proceeding; (3) update only the GitHub public-recipient variable to the new public recipient; (4) obtain a separate short-lived D1 export credential, run the backup-only workflow, and revoke the credential immediately; (5) download and decrypt the new artifact locally with the new identity; (6) only after local integrity checks pass, separately consider a short-lived recovery-only credential and explicit approval for writes to the dedicated recovery D1. Do not use the old encrypted artifact with the new identity. Do not run migrations 0013/0014 as part of this process.

## Latest read-only preflight evidence

Workflow run [#45910522233](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/45910522233), job `140217498701`, completed successfully:

1. Confirmed the D1 UUID matches the hard-coded disposable target.
2. Retrieved a D1 Time Travel bookmark.
3. Exported SQL to the ephemeral runner; Wrangler output was redirected so its short-lived signed download URL was not written to public logs.
4. Inspected the remote migration list at that time: **migrations 0001–0011 were pending**.
5. Skipped encrypted artifact backup and all schema writes. No remote migration was applied.
6. `infra/cloudflare/D1_MIGRATION_APPROVAL.txt` was `NO`.

Migration 0012 was added after that preflight. The remote migration list has not been rechecked against the current 12-file chain; do not assume a current pending count until a fresh read-only preflight. The export was temporary runner data, not a durable backup. A Time Travel bookmark is not a substitute for the required encrypted, independently recoverable backup.

## Migration gate behavior

The current `.github/workflows/neo-disposable-staging.yml` keeps migration apply separate from backup and restore:

- `PREFLIGHT_ONLY` verifies the source UUID, records a Time Travel bookmark, exports SQL only to ephemeral runner storage, and lists migration state. It does not change schema.
- `APPLY_0001_0012` is rejected unless `D1_RESTORE_ATTESTATION.txt` explicitly records `RESTORE_VERIFIED=YES` with the exact source and recovery UUIDs.
- Before applying, the workflow checks the attested backup run is a successful manual run of the exact backup workflow on `neo/foundation-architecture`, downloads the referenced encrypted artifact, and verifies its checksum, source UUID and run ID against the attestation.
- The owner-held age private identity is never placed in GitHub. The local restore script must have completed schema and record comparison, integrity checks and foreign-key validation before the owner records the attestation.
- Both `D1_MIGRATION_APPROVAL.txt` and `D1_RESTORE_ATTESTATION.txt` remain `NO` by default. No migration is authorized by a successful backup alone.

Do not set `APPLY_0001_0012` merely to obtain a backup. Use the separate encrypted backup-only workflow and owner-local restore process first.

## Credentials and artifact storage status

- The last successful preflight used the existing D1 migration credential for read/export. The previously inspected token had account-wide D1 Write scope. That is not acceptable as a least-privilege recovery credential. Do not reuse it as a workaround or broaden permissions.
- No R2 bucket is part of this design. Encrypted GitHub Actions artifacts are used instead; only ciphertext, checksum and non-sensitive metadata are uploaded.
- Cloudflare's custom API-token UI (verified 2026-11-29) provides no D1-specific resource selector. D1 permissions are account-wide. Do not describe D1 credentials as database-scoped. The backup workflow therefore requires a separate, short-lived D1 export credential with account-wide D1 Write permission plus the public age recipient; create it immediately before the backup and revoke it immediately after the run, including after a failed run. Limit its lifetime and exposure; never reuse the existing broad migration credential.
- Restore also requires D1 Write. Given the same account-wide limitation, create a separate short-lived restore credential immediately before the owner-local restore and revoke it immediately afterward. This does not make the token least-privilege; it is a compensating-risk procedure, not equivalent to database-scoping. Never reuse the backup or migration credential for recovery.
- The owner-local restore script requires a separate short-lived D1 Write credential for the recovery attempt. Cloudflare may grant this permission account-wide rather than database-scoped; treat it as elevated and revoke it immediately after the attempt. The private age identity stays on the owner's device and is never added to GitHub.
- Do not reuse the Worker deployment token for D1. Do not use the broad D1 Write token for backup or restore.

## Required recovery sequence

1. Download artifact `neo-staging-d1-encrypted-backup-47819108559` from [workflow run 47819108559](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/47819108559) and extract it locally.
2. Confirm the artifact contains `neo-staging-db.sql.age`, `SHA256SUMS`, and `backup-manifest.txt`. The run ID is an explicit input; do not accept a different run just because its checksum is valid.
3. Verify and decrypt locally with the owner-held private key. Example (replace paths with the actual local paths):

   ```bash
   bash infra/cloudflare/worker/scripts/verify-d1-backup-offline.sh \
     /path/to/extracted-artifact /path/to/age-identity.txt 47819108559
   ```

   The verifier binds the manifest to run `47819108559` and source UUID `dd4c03d6-a286-4ac9-abbc-8f162b692acc`, checks the ciphertext SHA-256, decrypts locally, verifies SQLite integrity and foreign keys, and requires the 12-migration baseline. Never transmit the age private identity to the runner, GitHub, repository, artifact, or chat.
4. Only after offline verification passes, arrange a separate short-lived Cloudflare D1 Write credential for the recovery attempt. Set `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `AGE_IDENTITY_FILE` locally, then run:

   ```bash
   bash infra/cloudflare/worker/scripts/restore-d1-backup-to-recovery.sh \
     /path/to/extracted-artifact 47819108559
   ```

   The script rechecks artifact identity, decrypts locally, validates source integrity, and targets only recovery UUID `a426343d-7c85-4441-a46a-7b7cead38ceb` / name `neo-staging-recovery-test`. The API preflight rejects a mismatched target UUID/name, unexpected destination tables or schema objects, and a non-empty or mismatched migration ledger before any restore write. It then compares restored schema and all table rows with the decrypted source. Cloudflare D1 Write permission may be account-wide rather than database-scoped; this is an elevated compensating-risk procedure. Revoke the temporary token immediately after the attempt, including on failure.
5. Retain the exact backup run ID, ciphertext SHA-256, local integrity output, and isolated restore result. Do not place private identity material or plaintext SQL in the repository or CI.
6. Keep `D1_RESTORE_ATTESTATION.txt` at `RESTORE_VERIFIED=NO` until the owner-side restore has completed and its evidence has been independently reviewed. Keep `D1_MIGRATION_APPROVAL.txt` at `PREFLIGHT_ONLY`. Only then may a separate, exact migration approval be considered; this task does not authorize migration 0013 or 0014.

## Synthetic artifact rehearsal is not staging recovery

`.github/workflows/neo-d1-artifact-recovery-rehearsal.yml` creates a synthetic local SQLite fixture, encrypts it with an ephemeral throwaway key, uploads ciphertext and checksum as a one-day GitHub Actions artifact, downloads it, verifies the checksum, decrypts it, and restores the fixture to another local SQLite file. It has no Cloudflare credentials and does not read or write remote D1. Its ephemeral key is not the owner's recovery key. This only exercises a pipeline pattern; it is not a backup or restore of `neo-staging-db`. The new `scripts/test-d1-recovery-guards.mjs` suite separately tests rejection of wrong backup run IDs, wrong source/target UUIDs, unexpected destination tables, altered migration-ledger schema and invalid ciphertext checksums. These are synthetic guard tests, not evidence of owner-key decryption or remote D1 recovery.


## Recovery guard regression tests

The synthetic guard suite is run with Node's built-in test runner:

```bash
node --test infra/cloudflare/worker/scripts/test-d1-recovery-guards.mjs
```

It exercises acceptance of a valid synthetic fixture and rejection of a wrong backup workflow run ID, wrong source database UUID, wrong recovery target UUID/name, unexpected destination application tables, mismatched destination migration-ledger schema, and altered ciphertext checksums. These tests use in-memory/synthetic values only. They do not contact Cloudflare, decrypt the owner's artifact, or change either D1 database.

## Approval boundary

Keep `D1_MIGRATION_APPROVAL.txt` at `NO` until the backup and isolated restore are independently proven. No remote schema write, migration, production deployment, billing change, paid model-provider activation, or change to the separate Supabase physiotherapy project is authorized by this runbook.
