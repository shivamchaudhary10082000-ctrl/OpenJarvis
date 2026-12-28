# NEO disposable D1 recovery design — read-only first

**Status:** design only; no credential created, no Worker deployed, no D1 query/export/restore performed.  
**Source:** `neo-staging-db` / `dd4c03d6-a286-4ac9-abbc-8f162b692acc`.  
**Recovery target:** `neo-staging-recovery-test` / `a426343d-7c85-4441-a46a-7b7cead38ceb`.

## Decision

**No currently documented token scope meets the required single-database boundary. Do not create a D1 credential yet.**

The current Cloudflare permission documentation makes the boundary clearer than the earlier investigation:

- The legacy **D1 Read** permission is an account permission (com.cloudflare.api.account). It allows read access to D1 in the selected account, not a single database.
- The D1 Query REST API accepts **D1 Read** or **D1 Write** for the query endpoint. Cloudflare's release notes confirm that read-only UI and query API access reject write queries; a D1 Read token is therefore read-only for query operations.
- Cloudflare's Developer Platform roles support product scopes, and a D1 product scope covers **all D1 databases** in the account. The current role documentation's resource-scope examples are an individual Worker or R2 bucket, not an individual D1 database.
- Cloudflare's September 2026 announcement explicitly described resource-level D1 permissions as something they planned to bring later. The published docs do not show that an individual-D1 resource scope has shipped.
- The current D1 API reference still lists the legacy D1 Read/D1 Write permissions for the query endpoint; it does not document how the newer Content Read-Only role maps to that endpoint.

Therefore:
1. A legacy account-scoped **D1 Read** token is read-only but reaches every D1 database in the selected account.
2. A newer **Content Read-Only** token scoped to the D1 product would still cover all D1 databases in that account; API compatibility for the query endpoint also needs confirmation.
3. Neither option is equivalent to access limited to neo-staging-db.
4. Do not create either token under the current instruction against broad credentials.

The existing Wrangler d1 export --remote workflow is a separate, higher-risk path: Cloudflare documents that export requires **Account > D1 > Edit** (legacy D1 Write) and that a running export blocks other requests to that database. It is not an acceptable read-only substitute.

**Priority 3 result: blocked by Cloudflare's current published D1 permission granularity, not by missing code.** No token has been created, no token policy has been changed, and no source query/export has been performed.

### Cloudflare source references checked 2026-12-26

- [Developer Platform roles and scopes](https://developers.cloudflare.com/workers/authorization/) — D1 product scope covers all D1 databases; current resource-scope examples are individual Workers and R2 buckets.
- [Cloudflare granular authorization announcement, 2026-09-15](https://blog.cloudflare.com/workers-granular-authorization/) — states resource-level controls for D1 were planned as a future expansion.
- [D1 Query REST API](https://developers.cloudflare.com/api/d1/methods/query/) — accepted legacy token permissions include D1 Read and D1 Write.
- [D1 release notes](https://developers.cloudflare.com/d1/platform/release-notes/) — read-only query access rejects write queries; D1 Write is required for HTTP API writes.
- [D1 import/export guidance](https://developers.cloudflare.com/d1/best-practices/import-export-data/) — export uses D1 Edit, and a running export blocks other database requests.

## Read-only API option if the owner explicitly accepts broader D1 visibility

If the owner decides that read access to *every D1 database in the old Cloudflare account* is acceptable for a short, owner-run extraction, the least-privilege candidate is a D1-only Content Read-Only product policy (or legacy D1 Read permission), restricted to the exact Cloudflare account, with a short expiry and IP restriction where practical. This remains broader than the requested one-database boundary and must not be silently substituted.

Before use, verify in Cloudflare's live token UI/API that:
- the token has D1 read-only access and no D1 Write/Edit permission;
- its scope is limited to the one Cloudflare account and D1 product;
- it cannot create, delete, import, export, migrate, or modify any D1 database;
- the exact D1 Query REST endpoint accepts the selected read-only role;
- the token expires promptly and is revoked immediately after the owner-run extraction.

Do not test write denial by sending a write query to the real source. Do not create the token until the owner explicitly approves the all-D1-in-account visibility trade-off.

## Candidate extraction method, only after credential approval

If an approved read-only query credential becomes available, prefer a local owner-run extractor against the D1 Query API over a public export Worker:
- Issue only fixed, parameterized SELECT statements.
- First read sqlite_schema and d1_migrations; compare exact schema objects and ordered migration names.
- Enumerate every application table from the schema; exclude only documented SQLite internal tables.
- Read every row in deterministic primary-key order, in bounded pages; preserve SQLite storage classes, BLOB bytes, NULLs, and text exactly.
- Write results directly to an encrypted local staging file; never send row data to GitHub Actions, logs, chat, or third parties.
- Record per-table row counts and canonical row-set hashes, plus a global manifest hash.
- Keep the source quiescent/read-only from the first extraction query through final verification. A read-only token prevents accidental writes but does not itself create a point-in-time snapshot.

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

## Permission-scope revalidation — 2026-12-28

Rechecked against Cloudflare's current official documentation, including the Workers Roles and permissions page last updated 2026-11-28 and the current D1 Export API reference.

### Finding: no documented individual-D1 API-token scope

Cloudflare now documents Developer Platform permission scopes at three levels:

- Platform: all Developer Platform products on the account.
- Product: all resources in one product; the documentation explicitly gives **all D1 databases** as the D1 product-scope example.
- Resource: one resource inside a product; the examples and supported granular Wrangler patterns identify an individual Worker or R2 bucket. The current role documentation does not list an individual D1 database as a supported resource-scope target.

The D1 export endpoint explicitly accepts **D1 Write** permission. It does not document a separate per-database export permission or a D1 database resource scope. Therefore, based on currently published Cloudflare documentation, a token that can call native D1 export must receive D1 Write at a scope broader than one D1 database. The existing account-wide D1 Edit token is not acceptable under the owner's boundary.

This is a statement about documented/supported API-token scopes, not proof that Cloudflare has no private preview or account-specific feature. Do not infer such support from the endpoint's `database_id` path parameter: resource addressing is not resource authorization.

### Official references rechecked 2026-12-28

- [Workers roles and permissions](https://developers.cloudflare.com/workers/authorization/) — updated 2026-11-28; product scope covers all D1 databases, while resource scope examples include an individual Worker or R2 bucket.
- [D1 Export API](https://developers.cloudflare.com/api/d1/methods/export/) — requires D1 Write; returns a fixed `at_bookmark` for the export task; export can temporarily make the database unavailable.
- [D1 import/export guidance](https://developers.cloudflare.com/d1/best-practices/import-export-data/) — directs users to Account > D1 > Edit for API export.
- [D1 release notes](https://developers.cloudflare.com/d1/platform/release-notes/) — D1 Read is read-only for query API writes; D1 Write is required for HTTP API modifications.

### Decision

**NO-GO for native D1 export using the currently available account-wide D1 Edit token.** No new token should be created under the current user boundary. A D1 product-level Content Read-Only token would still expose all D1 database content and would not authorize the native export endpoint, which requires D1 Write.

### Approved-architecture candidates (not yet implemented or authorized)

1. **Cloudflare support confirmation:** ask Cloudflare whether this account can be granted a supported individual-D1 resource scope for D1 Write/native export, including whether it is generally available or private preview. Do not create credentials until the exact scope is visible in the official token policy UI or documented by Cloudflare Support.
2. **Owner-operated export through an explicitly accepted role:** only if the owner later explicitly accepts the wider D1 Write scope and export-induced database unavailability, with a short-lived token, a tightly controlled one-time run and immediate owner revocation. This is not currently approved and must not be assumed.
3. **Separate Worker-bound extraction architecture:** could avoid giving GitHub an account-wide D1 API token by using a D1 binding, but creates a data-exfiltration endpoint and does not inherit native export's fixed export bookmark automatically. It needs a separate threat model, owner approval, approved-device authorization, one-use capability, fixed SELECT allow-list, bounded streaming, local encryption, logging/cache/CORS protections, and a defensible consistency proof. Sessions/bookmarks provide sequential consistency; do not call that a frozen snapshot without evidence.
4. **Remain blocked:** if Cloudflare cannot offer database-scoped D1 Write and the owner does not approve broader account access or a separately reviewed Worker architecture, do not export. Keep cloud memory writes and migration 0014 blocked.

No API token was created, inspected beyond user-provided dashboard evidence, or used in this revalidation. No D1 query/export/restore, Worker deployment, or migration was performed.
