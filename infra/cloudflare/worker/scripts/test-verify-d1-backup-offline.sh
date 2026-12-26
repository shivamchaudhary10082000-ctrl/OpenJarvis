#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
VERIFY="$ROOT/worker/scripts/verify-d1-backup-offline.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
for cmd in age age-keygen sqlite3 python3 sha256sum; do command -v "$cmd" >/dev/null 2>&1 || { echo "Missing test dependency: $cmd" >&2; exit 1; }; done
age-keygen -o "$TMP/test-identity.txt" 2>"$TMP/age-keygen.log"
RECIPIENT="$(sed -n 's/^# public key: //p' "$TMP/test-identity.txt")"
[[ "$RECIPIENT" == age1* ]]
python3 - "$TMP" <<'PY'
import sqlite3, sys
from pathlib import Path
root=Path(sys.argv[1])
migrations=[
"0001_neo_core.sql","0002_device_request_nonces.sql","0003_task_capabilities.sql",
"0004_api_rate_limits.sql","0005_provider_spend_limits.sql","0006_provider_spend_settlement_guard.sql",
"0007_offline_idempotency.sql","0008_provider_token_budgets.sql","0009_enforce_settled_token_budgets.sql",
"0010_oidc_login_challenges.sql","0011_browser_sessions.sql",
"0012_immutable_terminal_provider_reservations.sql","0013_trusted_device_approval.sql"]
for label, names in (("valid",migrations),("bad-ledger",migrations[:-1]+["0014_unapproved.sql"])):
    db=sqlite3.connect(root/f"{label}.db")
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)")
    db.executemany("INSERT INTO d1_migrations(name) VALUES(?)",[(x,) for x in names])
    db.execute("""CREATE TABLE parent_records(
       tenant TEXT NOT NULL, record_key TEXT NOT NULL, payload BLOB, note TEXT,
       score REAL, PRIMARY KEY(tenant,record_key))""")
    db.execute("""CREATE TABLE child_records(
       tenant TEXT NOT NULL, record_key TEXT NOT NULL, ordinal INTEGER NOT NULL,
       description TEXT NOT NULL, FOREIGN KEY(tenant,record_key)
       REFERENCES parent_records(tenant,record_key),
       PRIMARY KEY(tenant,record_key,ordinal))""")
    db.execute("INSERT INTO parent_records VALUES(?,?,?,?,?)",
       ("租户-α","empty-values",b"","",0.0))
    db.execute("INSERT INTO parent_records VALUES(?,?,?,?,?)",
       ("tenant-β","binary-null",bytes([0,1,2,127,128,255]),None,-123.5))
    large="large-record-" + ("🙂漢字-é" * 180000)
    db.execute("INSERT INTO parent_records VALUES(?,?,?,?,?)",
       ("tenant-γ","large-unicode",large.encode("utf-8"),large,1.25))
    db.execute("INSERT INTO child_records VALUES(?,?,?,?)",
       ("租户-α","empty-values",1,""))
    db.execute("INSERT INTO child_records VALUES(?,?,?,?)",
       ("tenant-β","binary-null",2,"नमस्ते 🌍"))
    db.commit()
    sql="\n".join(db.iterdump())+"\n"
    (root/f"{label}.sql").write_text(sql,encoding="utf-8")
    db.close()
PY
make_artifact() {
  local label="$1" dir="$TMP/$label-artifact"
  mkdir -p "$dir"
  age -r "$RECIPIENT" -o "$dir/neo-staging-db.sql.age" "$TMP/$label.sql"
  (cd "$dir" && sha256sum neo-staging-db.sql.age > SHA256SUMS)
  cat > "$dir/backup-manifest.txt" <<'EOF'
Database UUID: dd4c03d6-a286-4ac9-abbc-8f162b692acc
Run ID: 987654321
Run attempt: 1
Commit: 0123456789abcdef0123456789abcdef01234567
Created UTC: 2026-12-26T00:00:00Z
EOF
}
make_artifact valid
OUTPUT="$("$VERIFY" "$TMP/valid-artifact" "$TMP/test-identity.txt")"
grep -Fqx 'OFFLINE_BACKUP_VERIFICATION=PASS' <<<"$OUTPUT"
grep -Fqx 'USER_TABLE_COUNT=3' <<<"$OUTPUT"
grep -Fqx 'TOTAL_ROW_COUNT=18' <<<"$OUTPUT"
grep -Fq 'TABLE="parent_records" ROWS=3' <<<"$OUTPUT"
grep -Fq 'TABLE="child_records" ROWS=2' <<<"$OUTPUT"
grep -Fq 'SCHEMA_SHA256=' <<<"$OUTPUT"
grep -Fq 'DATA_SHA256=' <<<"$OUTPUT"
# A self-consistent encrypted artifact with an unapproved migration must fail.
make_artifact bad-ledger
if "$VERIFY" "$TMP/bad-ledger-artifact" "$TMP/test-identity.txt" >"$TMP/bad-ledger.out" 2>&1; then
  echo "FAIL: verifier accepted an unapproved migration ledger." >&2; exit 1
fi
grep -Fq 'migration ledger is not exactly' "$TMP/bad-ledger.out"
# A ciphertext altered after checksum generation must fail before decryption.
cp -R "$TMP/valid-artifact" "$TMP/tampered-artifact"
printf 'tamper' >> "$TMP/tampered-artifact/neo-staging-db.sql.age"
if "$VERIFY" "$TMP/tampered-artifact" "$TMP/test-identity.txt" >"$TMP/tampered.out" 2>&1; then
  echo "FAIL: verifier accepted tampered ciphertext." >&2; exit 1
fi
grep -Fq 'checksum failed' "$TMP/tampered.out"
echo "OFFLINE_VERIFIER_SYNTHETIC_FIXTURES=PASS"
echo "FIXTURE_COVERAGE=BLOB,NULL,EMPTY_TEXT,EMPTY_BLOB,UNICODE,LARGE_TEXT,COMPOSITE_PRIMARY_KEY,FOREIGN_KEY,REAL,EXACT_ROW_COUNTS"
echo "NEGATIVE_TESTS=UNAPPROVED_MIGRATION,CIPHERTEXT_TAMPERING"
