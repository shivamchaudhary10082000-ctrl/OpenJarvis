# NEO synthetic D1 fixture extractor

Local-only test utility. This is **not** a Cloudflare D1 exporter and has no network client. It refuses to export unless the SQLite database contains exactly one `neo_synthetic_fixture_metadata` row with `fixture_kind='synthetic'`, `fixture_version=1`, and a `fixture_id` beginning with `fixture-`.

## Run

```bash
python3 extract_fixture.py --source ./synthetic.sqlite --output ./fixture-export --page-size 128
python3 -m unittest -v test_extract_fixture.py
```

The source is opened with SQLite `mode=ro`, `PRAGMA query_only=ON`, and one read transaction. Rows are emitted in deterministic primary-key order (or all-column order without a primary key), using bounded fetch batches. NULL, BLOB (base64), TEXT, INTEGER, and REAL (hex float) storage classes are preserved. Per-table row-set hashes and an overall record hash are written to `manifest.json`.

The destination must not exist. Output is staged in a private temporary directory and renamed into place; existing output is never overwritten. The output is **not encrypted** and must contain synthetic data only. Do not use this utility with live D1 exports, production data, or user data. It does not establish Cloudflare D1 snapshot consistency, D1 API pagination behavior, or backup/restore readiness. Those require separate implementation, review, and approval.

## Synthetic fixture marker

```sql
CREATE TABLE neo_synthetic_fixture_metadata (
  fixture_kind TEXT NOT NULL, fixture_version INTEGER NOT NULL, fixture_id TEXT NOT NULL
);
INSERT INTO neo_synthetic_fixture_metadata VALUES ('synthetic', 1, 'fixture-your-test-name-v1');
```

The marker table itself is included in the exported records.

## Concurrent-write snapshot test

The test suite includes a coordinated WAL-mode writer test. The exporter first performs its marker-table read, which establishes the SQLite read snapshot; a second connection then commits an update and insert while extraction is still inside that read transaction. The exported fixture must contain only the pre-write rows and values, while a fresh connection must observe the committed changes. This tests local SQLite snapshot behavior only; it does not emulate Cloudflare's remote D1 API.

## Cloudflare D1 behavior relevant to future extraction

Verified against Cloudflare documentation on 2026-12-28:

- The D1 REST Query API is a SQL execution endpoint addressed by account ID and database UUID. The Cloudflare SDK's iterator example automatically fetches additional pages, but this is client pagination behavior, not a documented multi-request point-in-time export guarantee. A multi-page backup must not assume that separate page requests observe one immutable snapshot. See [D1 Query API](https://developers.cloudflare.com/api/d1/methods/query/).
- D1 Sessions API bookmarks provide sequential consistency across queries in a session. Cloudflare documents Sessions API as available through the Worker D1 binding, not the REST API. Sequential consistency is not the same thing as pinning a multi-query export to one frozen snapshot: other writes may be observed as the session advances. See [Global read replication](https://developers.cloudflare.com/d1/best-practices/read-replication/).
- D1 read replicas receive changes asynchronously. Without a session/bookmark constraint, a read may be served by a replica that is behind the primary. Sessions/bookmarks address monotonic, sequentially consistent reads, not a portable snapshot export.
- D1 Time Travel provides point-in-time restore using bookmarks and retention windows (7 days Free, 30 days Paid according to current docs). Restore overwrites the target database in place and cancels in-flight queries; it is not a portable encrypted export artifact. See [Time Travel and backups](https://developers.cloudflare.com/d1/reference/time-travel/).

### Native D1 export API: stronger snapshot semantics, but unsafe credential requirement

Cloudflare also documents a dedicated **Export D1 Database as SQL** endpoint. This is materially different from manually paginating SELECT queries:

- The export response includes an `at_bookmark`; Cloudflare documents that it remains unchanged for the duration of the export task.
- The API returns a signed download URL after completion; that URL is valid for one hour.
- Cloudflare warns that larger exports can make the D1 database unavailable to serve queries while the export runs; the export must be polled or it is cancelled.
- The endpoint's documented API-token permission is **D1 Write**, not D1 Read.
- The export endpoint addresses a database UUID, but its documented token permission is not shown as a database-resource-scoped grant.

Sources: [D1 Export API](https://developers.cloudflare.com/api/d1/methods/export/) and [D1 Query API](https://developers.cloudflare.com/api/d1/methods/query/).

This is currently the strongest documented route for a point-in-time SQL export. It still does **not** satisfy NEO's current credential policy because the available token is account-wide D1 Edit. Do not run it with that token. A safe route requires a Cloudflare-supported database-scoped D1 Write permission or a separately reviewed alternative authorization mechanism. The export's availability impact also needs an approved maintenance window.

Cloudflare additionally documents that transaction-control statements such as `BEGIN`, `COMMIT`, and `ROLLBACK` are rejected through Worker bindings and the D1 REST API. Therefore, the local SQLite exporter's explicit read transaction cannot simply be ported to remote D1 SQL. See [D1 SQL statements](https://developers.cloudflare.com/d1/sql-api/sql-statements/).

### Extraction design constraints

1. A future real-source extractor needs an explicitly defined consistency contract. Keyset pagination with a stable unique key prevents offset-shift duplicates/skips from inserts/deletes before an offset, but by itself does not freeze row values or table membership across requests.
2. A Worker-bound D1 Session can provide sequential consistency, but it must not be described as a single point-in-time snapshot without additional documented or experimentally proven guarantees.
3. For a true point-in-time export, prefer a Cloudflare-supported snapshot/export mechanism or a controlled quiescence/maintenance window with independently verified invariants. Do not use Time Travel restore as if it were a backup download.
4. No live D1 API call, binding query, token use, remote export, restore, deployment, or migration was performed for this investigation.
