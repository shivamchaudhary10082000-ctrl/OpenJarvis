# NEO disposable D1 recovery design — read-only first

**Status:** design only; no credential created, no Worker deployed, no D1 query/export/restore performed.  
**Source:** `neo-staging-db` / `dd4c03d6-a286-4ac9-abbc-8f162b692acc`.  
**Recovery target:** `neo-staging-recovery-test` / `a426343d-7c85-4441-a46a-7b7cead38ceb`.

## Decision

Do not use the existing account-wide D1 Edit token and do not invoke the D1 `/export` endpoint. Cloudflare's D1 documentation states that export requires D1 Write permission and blocks other database requests while the export runs. It is not a read-only operation.

Cloudflare's D1 Query API explicitly accepts either **D1 Read** or **D1 Write** for `POST /accounts/{account_id}/d1/database/{database_id}/query`. Cloudflare's D1 release notes also state that read-only UI and `/query` access reject write queries. This means a D1 Read token is a documented read-only route for fixed SQL `SELECT` extraction; it is not the `/export` endpoint and does not create a SQL dump by itself. D1 `/export` still requires D1 Write.

Cloudflare's newer Developer Platform permission model also describes **Content Read-Only** as including D1 database rows, with Platform, Product and Resource scopes; API tokens support product-level and, where available, resource-level scopes. However, the public docs do not explicitly establish that D1 Read can be scoped to one individual D1 database in the token UI, or whether the new Content Read-Only role maps to D1 Read for this API endpoint.

**This is now a concrete read-only API candidate, but the database-level scope is still unproven.** Before any token is created, the owner must inspect the old account's token-policy UI and confirm:
1. Permission is explicitly **D1 Read** (or a Cloudflare-documented Content Read-Only role that the D1 Query API accepts), never D1 Write/Edit.
2. Scope can be narrowed to the exact source database UUID, not the whole account or all D1 databases.
3. The token cannot perform D1 write, import, export, migration or database-management operations. Cloudflare documents that read-only D1 access rejects write queries; still do not probe this by attempting a write against the real source.
4. Token expiry can be short; IP restrictions should be used where practical.

If any condition is unavailable or ambiguous, stop. Do not create the token or substitute the broad token. The D1 Read permission's ability to run SELECT queries is documented; its ability to be restricted to a single D1 database is the remaining permission-scope question.

The current Account API token documentation lists resource scopes such as Specified Workers, Specified Namespaces, R2 Buckets and AI Gateway resources, but does not list a Specified D1 Database scope. D1 appears as a product/account permission instead. That makes single-database token scoping **unlikely based on the published scope matrix**, though the owner should confirm the current dashboard UI before concluding it is impossible. A D1 Read token scoped to the whole old account would still expose every D1 database in that account; do not create it under the current no-risk instruction.

## Candidate extraction method, only after permission proof

If Cloudflare confirms a database-scoped read-only query credential, prefer a local owner-run extractor against the D1 query API over a public export Worker:
- Issue only fixed, parameterized `SELECT` statements.
- First read `sqlite_schema` and `d1_migrations`; compare exact schema objects and ordered migration names.
- Enumerate every application table from the schema; exclude only documented SQLite internal tables.
- Read every row in deterministic primary-key order, in bounded pages; preserve SQLite storage classes, BLOB bytes, NULLs, and text exactly.
- Write results directly to an encrypted local staging file; never send row data to GitHub Actions, logs, chat, or third parties.
- Record per-table row counts and canonical row-set hashes, plus a global manifest hash.
- Keep the source in maintenance/read-only mode from the first extraction query through final verification. A read-only token prevents accidental writes but does not itself create a point-in-time snapshot.

A sequence of independent SELECTs is not automatically a transactionally consistent snapshot. Before relying on it, verify D1 Sessions/bookmark semantics for the exact extraction mechanism. If a stable snapshot cannot be proven, do not claim an exact backup; keep the source quiescent and repeat/compare the extraction.

## Why a temporary public Worker is not the default

A Worker with a D1 binding can execute SQL through the binding API, but adding an endpoint that returns every database row creates a new data-exfiltration surface and requires deployment/access-policy changes. A safe implementation would need a separately reviewed design with:
- existing strong identity + approved-device signature checks;
- explicit owner-only recovery capability, short lifetime, one-use nonce and strict rate limit;
- fixed allow-list of schema/table queries; no arbitrary SQL, table names or query parameters;
- read-only SQL enforcement and tests rejecting every non-SELECT statement;
- no caching, permissive CORS, public unauthenticated route, response-body logging or secret diagnostics;
- bounded streaming and local encryption before data is written to disk;
- hard off-switch and route deletion after recovery.

Even then, a Worker endpoint does not magically create a SQLite `.sql` export or a consistent snapshot. It is a fallback only if a genuinely database-scoped read-only API route is unavailable and the owner separately approves the new endpoint and deployment risk.

## Restore and acceptance gates

No restore begins until the owner has an encrypted, locally verified source artifact. Restore only into the separate recovery database. Compare:
- every user/application table, row count and canonical row-set hash;
- every schema object (tables, indexes, triggers, views);
- exact ordered migration ledger;
- foreign-key check and local SQLite integrity check;
- source/recovery database UUIDs and backup manifest identity.

Keep `D1_RESTORE_ATTESTATION.txt` at `RESTORE_VERIFIED=NO` until all comparisons pass independently. Migration 0014 remains code-only; recovery does not apply it. A separate explicit approval is required before any remote migration.

## Two independent recovery planes

Do not conflate these two mechanisms:

1. **Account Memory Key (AMK) recovery** restores the cryptographic key needed to decrypt encrypted memory payloads. The recovery envelope and user-held recovery key do not contain the D1 rows or restore a deleted database.
2. **D1 database recovery** restores the encrypted memory rows, key envelopes, device state, schema and migration ledger after database loss or corruption. A valid SQLite restore without the matching AMK recovery material may leave ciphertext undecryptable.

Both planes need separate evidence. The Android offline rehearsal currently proves only local AMK-envelope cryptography against synthetic data. It proves neither live Worker recovery nor D1 database recovery. Cloud memory writes remain blocked until the actual source D1 backup can be captured safely, restored independently into the recovery D1, and verified against the same baseline; AMK recovery must also be tested end-to-end across two real devices before enabling account memory.

## Recovery decision gate — do not confuse a candidate with a working backup

The current repository does **not** yet contain a usable source-to-recovery backup path under the owner's approved permissions:

- The existing Wrangler backup workflow calls remote D1 export. That endpoint requires D1 Write and can lock the source database; its account-wide credential is not approved. Do not dispatch that workflow as a workaround.
- D1 Read on the Query API is a read-only SQL route, but the published token-scope matrix does not establish a single-database D1 resource selector. A token that can read every D1 database in the source account is still broader data access than approved. Do not create it without the owner's explicit informed approval.
- A read-only API extractor has not been implemented or validated. A sequence of SELECT calls is not a point-in-time snapshot by default, and the exact D1 REST query response, pagination, BLOB handling and consistency semantics must be tested before it can be accepted as a backup source.
- The synthetic artifact workflow and offline age/SQLite verifier are useful component tests only. Neither reads the real source database nor restores to the real recovery D1.

### Go/no-go rule

**NO-GO** while no acceptable source-read credential exists. Do not deploy a data-export Worker, use an account-wide D1 Read token, use account-wide D1 Write, or claim recovery readiness. The next permissible step is an owner-reviewed permission decision: either the Cloudflare dashboard proves a genuinely source-database-scoped read-only permission, or the owner explicitly approves the wider read exposure after understanding that it can expose every D1 database in the account. If neither is acceptable, recovery remains blocked and cloud memory writes remain disabled.

After an approved read path exists, implementation must first prove extraction against a disposable fixture that includes NULL, BLOB, empty text, Unicode, large rows and composite keys. Then prove deterministic full-table extraction, completeness and repeatability while the source is quiescent. Only then create the encrypted artifact and independently restore it into the separate recovery database. A successful artifact decrypt or SQLite integrity check alone is not enough.

### Independent restore acceptance record

The restore attestation must bind all of the following to the same source capture: source database UUID; recovery database UUID; backup run and attempt; source baseline/migration ledger; ciphertext SHA-256; decrypted SQLite integrity and foreign-key results; every application table's row count and canonical row-set hash; every non-internal schema object's normalized definition; and the exact restore tool commit. Any mismatch, missing table, unsupported SQLite value, or source mutation during capture invalidates the attestation. The restore target must be empty or explicitly reset through a separately approved operation; never overwrite it silently.

## Current safe state

- No new token created or used.
- No existing token used.
- No maintenance mode activated.
- No source or recovery D1 queried, exported, written, or restored.
- No Worker route deployed.
- No cloud memory initialization/write enabled.


## Cross-check against the repository's existing backup and restore scripts (2026-12-26)

The existing workflow and scripts were inspected directly on the PR #12 head. They do not satisfy the read-only recovery decision above and must not be treated as an approved recovery path yet.

### Existing encrypted export workflow

`.github/workflows/neo-encrypted-d1-backup.yml`:
- Is restricted to `neo/foundation-architecture`; a manual dispatch requires `confirm_backup=true`. Its push path additionally requires the exact commit message `NEO: EXECUTE ONE-TIME STAGING BACKUP` and `D1_BACKUP_EXECUTION_APPROVAL.txt` to contain exactly `YES`.
- The current approval file contains `NO`. No dispatch or push was performed.
- Uses `CLOUDFLARE_D1_BACKUP_TOKEN` for Wrangler remote export. The workflow itself documents that this is account-wide D1 Write and that export may temporarily lock the source. This is precisely the permission/risk the current owner boundary rejects.
- Encrypts the SQL with the age public recipient before uploading and uploads only ciphertext, checksum and metadata. This is a useful confidentiality control, but it does not reduce the Cloudflare token's privileges or prove the export is a consistent point-in-time snapshot.
- The comment asks for a short-lived token and immediate revocation, but there is no revocation step or automated expiry enforcement in the workflow. Revocation would be a separate owner action; do not assume it happens automatically.
- The workflow's manual-dispatch gate does not check the approval file; the boolean dispatch input is its gate. The push path checks the file. Neither gate overrides the requirement for explicit owner approval and an acceptable credential.

### Existing offline verifier and restore implementation

- `verify-d1-backup-offline.sh` verifies the encrypted artifact checksum, decrypts locally, runs SQLite integrity and foreign-key checks, and requires migration ledger 0001–0013. It does not compare the artifact against a live source baseline, prove all source rows were captured, or independently restore the artifact. A PASS is an offline artifact check only.
- `restore-d1-backup-to-recovery.sh` is a write operation against the separate recovery D1. It requires a Cloudflare API token and invokes `restore-d1-via-cloudflare-api.mjs`; it is not a read-only operation and must not be run without a separate, explicitly approved target-write credential and target identity checks.
- The current restore verifier compares normalized schema and per-table row values after import, but it does not yet implement the stronger acceptance record above: bounded/paginated full-table extraction, per-table row counts and canonical row-set hashes, a same-capture source baseline, and independently recorded normalized schema/migration-ledger evidence. The code's current all-rows query path is not demonstrated to scale or preserve every D1 value class (especially BLOBs) under API response limits. Treat it as an unproven prototype, not a verified restore mechanism.
- The restore script's preflight only allows an empty target or a narrowly recognized empty migration-ledger case; it may drop that empty ledger before import. Any interrupted/failed import therefore needs explicit target reinspection before retry. Never assume a failed restore left the target unchanged.

### Corrected operational decision

The runbook's former instruction to start the existing backup workflow is conditional, not current authorization. With approval file `NO`, an account-wide D1 Write export credential, no automated revocation, and an unproven full-fidelity restore verifier, **do not dispatch the workflow and do not run the restore script**. No existing token may be substituted.

The existing workflow can remain as a future, separately approved backup option only if the owner knowingly accepts its account-wide D1 Write scope and temporary source lock, explicitly authorizes one capture, and separately plans immediate token revocation. That is not the currently selected read-only design. The preferred next step remains proving a genuinely source-database-scoped read-only extraction permission; if Cloudflare cannot provide it, stop for an explicit owner decision rather than weakening the boundary.

The PR #12 Android CI pass and synthetic backup-artifact rehearsal are not D1 backup or restore evidence. No source database was queried/exported, no recovery database was written, and cloud memory writes remain disabled.
