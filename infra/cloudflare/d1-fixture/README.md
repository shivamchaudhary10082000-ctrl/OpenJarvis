# NEO synthetic D1 fixture extractor

Local-only test utility. This is **not** a Cloudflare D1 exporter and has no network client. It refuses to export unless the SQLite database contains exactly one \`neo_synthetic_fixture_metadata\` row with \`fixture_kind='synthetic'\`, \`fixture_version=1\`, and a \`fixture_id\` beginning with \`fixture-\`.

## Run

\`\`\`bash
python3 extract_fixture.py --source ./synthetic.sqlite --output ./fixture-export --page-size 128
python3 -m unittest -v test_extract_fixture.py
\`\`\`

The source is opened with SQLite \`mode=ro\`, \`PRAGMA query_only=ON\`, and one read transaction. Rows are emitted in deterministic primary-key order (or all-column order without a primary key), using bounded fetch batches. NULL, BLOB (base64), TEXT, INTEGER, and REAL (hex float) storage classes are preserved. Per-table row-set hashes and an overall record hash are written to \`manifest.json\`.

The destination must not exist. Output is staged in a private temporary directory and renamed into place; existing output is never overwritten. The output is **not encrypted** and must contain synthetic data only. Do not use this utility with live D1 exports, production data, or user data. It does not establish Cloudflare D1 snapshot consistency, D1 API pagination behavior, or backup/restore readiness. Those require separate implementation, review, and approval.

## Synthetic fixture marker

\`\`\`sql
CREATE TABLE neo_synthetic_fixture_metadata (
  fixture_kind TEXT NOT NULL, fixture_version INTEGER NOT NULL, fixture_id TEXT NOT NULL
);
INSERT INTO neo_synthetic_fixture_metadata VALUES ('synthetic', 1, 'fixture-your-test-name-v1');
\`\`\`

The marker table itself is included in the exported records.
