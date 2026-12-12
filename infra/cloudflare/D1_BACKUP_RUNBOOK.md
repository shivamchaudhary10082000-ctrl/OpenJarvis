# Encrypted staging D1 backup (R2-free)

This workflow is intentionally separate from the migration workflow and performs a read-only export of only `neo-staging-db`. It does not apply schema migrations.

## Required GitHub configuration

- Secret: `CLOUDFLARE_D1_BACKUP_TOKEN` — separate, short-lived Cloudflare API token with D1 Write permission. Cloudflare's token UI currently has no D1 database selector, so treat this as account-wide elevated access; create immediately before the export and revoke immediately after, including on failure.
- Variable: `CLOUDFLARE_ACCOUNT_ID`.
- Variable: `NEO_BACKUP_AGE_RECIPIENT` — public age recipient only (`age1...`). Never upload the private key.
- Never reuse the migration or Worker deployment token. Do not assume this credential is database-scoped; the account-wide permission is a documented compensating-risk limitation.

## Run

1. The workflow is gated to `neo/foundation-architecture` and `neo/clean-engineering-2026-12-07`. Its push trigger requires the exact commit message `NEO: EXECUTE ONE-TIME STAGING BACKUP` and `infra/cloudflare/D1_BACKUP_EXECUTION_APPROVAL.txt` to contain `YES`. The approval marker is currently `NO`; do not change it without explicit backup authorization.
2. `workflow_dispatch` is defined, but GitHub requires the workflow to exist on the repository's default branch for manual dispatch. It is currently absent from `main`; use the gated push path on the engineering branch unless the workflow is separately promoted to the default branch.
3. Before authorizing a run, confirm `CLOUDFLARE_D1_BACKUP_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `NEO_BACKUP_AGE_RECIPIENT` are configured. The token must be separate and short-lived. Revoke it immediately after the attempt.
4. Wait for completion and download the encrypted artifact ZIP.
5. Artifacts are retained for **30 days only**; this is temporary storage, not a durable backup strategy.
6. On Android, verify the checksum and decrypt with the replacement owner-held private age key. Never share the private key or decrypted SQL.
7. Before claiming recovery readiness, restore the decrypted SQL into the exact separate recovery D1 database and independently verify schema/data. This workflow does not perform that restore.

## Safety boundary

- Exact source database name and UUID are hard-coded and checked.
- No migration commands, D1 write commands, or schema changes are present.
- The SQL export stays on the ephemeral runner as plaintext and is deleted at job end; the workflow uploads only ciphertext and checksum/manifest.
- GitHub artifact storage is not private durable archival. Repository visibility/access policies apply; encryption protects the contents, not metadata.
- If export fails, inspect logs only after checking for accidental signed-URL or plaintext leakage. Wrangler output is captured and withheld.
