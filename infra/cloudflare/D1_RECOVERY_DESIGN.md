# NEO disposable D1 recovery design — read-only first

**Status:** design only; no credential created, no Worker deployed, no D1 query/export/restore performed.  
**Source:** `neo-staging-db` / `dd4c03d6-a286-4ac9-abbc-8f162b692acc`.  
**Recovery target:** `neo-staging-recovery-test` / `a426343d-7c85-4441-a46a-7b7cead38ceb`.

## Decision

Do not use the existing account-wide D1 Edit token and do not invoke the D1 `/export` endpoint. Cloudflare's D1 documentation states that export requires D1 Write permission and blocks other database requests while the export runs. It is not a read-only operation.

Cloudflare's newer Developer Platform permission model introduces **Content Read-Only**, which includes reading D1 database rows without making changes. It describes Platform, Product and Resource scopes; API tokens support product-level and, where available, resource-level scopes. However, the public docs do not explicitly establish that an individual D1 database can be selected as a resource for this permission, nor that this role authorizes the D1 SQL `/query` endpoint.

**This is a promising lead, not a proven export path.** Before any token is created, the owner must inspect the old account's token-policy UI and confirm:
1. Permission is explicitly D1 **Content Read-Only** (or documented D1 Read), never D1 Edit.
2. Scope can be narrowed to the exact source database UUID, not the whole account or all D1 databases.
3. Documented permissions include SELECT/query access but exclude D1 write, import, export, migration and database-management operations.
4. Token expiry can be short; IP restrictions should be used where practical.

If any condition is unavailable or ambiguous, stop. Do not create the token or substitute the broad token.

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

## Current safe state

- No new token created or used.
- No existing token used.
- No maintenance mode activated.
- No source or recovery D1 queried, exported, written, or restored.
- No Worker route deployed.
- No cloud memory initialization/write enabled.
