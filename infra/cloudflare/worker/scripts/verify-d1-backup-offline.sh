#!/usr/bin/env bash
# Owner-local, read-only verification of a real encrypted D1 backup artifact.
# No Cloudflare credentials, network calls, repository writes, or remote D1 access.
set -euo pipefail
BACKUP_DIR="\${1:-}"
AGE_IDENTITY_FILE="\${2:-}"
EXPECTED_SOURCE_ID="dd4c03d6-a286-4ac9-abbc-8f162b692acc"
fail() { echo "FAIL: $*" >&2; exit 1; }
[[ -d "$BACKUP_DIR" ]] || fail "Pass the extracted backup artifact directory."
[[ -s "$AGE_IDENTITY_FILE" ]] || fail "Pass the owner-held age identity file as the second argument."
for cmd in age sqlite3 sha256sum awk sed grep python3; do command -v "$cmd" >/dev/null 2>&1 || fail "Required command missing: $cmd"; done
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"
AGE_IDENTITY_FILE="$(cd "$(dirname "$AGE_IDENTITY_FILE")" && pwd)/$(basename "$AGE_IDENTITY_FILE")"
[[ -s "$BACKUP_DIR/neo-staging-db.sql.age" ]] || fail "Encrypted backup file missing."
[[ -s "$BACKUP_DIR/SHA256SUMS" ]] || fail "Checksum manifest missing."
[[ -s "$BACKUP_DIR/backup-manifest.txt" ]] || fail "Backup manifest missing."
grep -Fqx "Database UUID: $EXPECTED_SOURCE_ID" "$BACKUP_DIR/backup-manifest.txt" || fail "Backup source UUID mismatch."
RUN_ID="$(sed -n 's/^Run ID: //p' "$BACKUP_DIR/backup-manifest.txt")"
ATTEMPT="$(sed -n 's/^Run attempt: //p' "$BACKUP_DIR/backup-manifest.txt")"
COMMIT="$(sed -n 's/^Commit: //p' "$BACKUP_DIR/backup-manifest.txt")"
CREATED="$(sed -n 's/^Created UTC: //p' "$BACKUP_DIR/backup-manifest.txt")"
[[ "$RUN_ID" =~ ^[0-9]+$ ]] || fail "Backup run ID is invalid."
[[ "$ATTEMPT" =~ ^[1-9][0-9]*$ ]] || fail "Backup attempt is invalid."
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || fail "Backup commit is invalid."
[[ "$CREATED" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || fail "Backup creation timestamp is invalid."
[[ "$(awk 'NR==1 {print $2}' "$BACKUP_DIR/SHA256SUMS")" == "neo-staging-db.sql.age" ]] || fail "Unexpected checksum filename."
[[ "$(wc -l < "$BACKUP_DIR/SHA256SUMS" | tr -d ' ')" == "1" ]] || fail "Checksum manifest must contain exactly one entry."
(cd "$BACKUP_DIR" && sha256sum -c SHA256SUMS) || fail "Encrypted backup checksum failed."
CIPHERTEXT_SHA="$(awk 'NR==1 {print $1}' "$BACKUP_DIR/SHA256SUMS")"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
umask 077
age --decrypt --identity "$AGE_IDENTITY_FILE" --output "$TMP_DIR/backup.sql" "$BACKUP_DIR/neo-staging-db.sql.age"
[[ -s "$TMP_DIR/backup.sql" ]] || fail "Decrypted SQL is empty."
sqlite3 "$TMP_DIR/backup.sqlite" < "$TMP_DIR/backup.sql"
INTEGRITY="$(sqlite3 "$TMP_DIR/backup.sqlite" 'PRAGMA integrity_check;')"
[[ "$INTEGRITY" == "ok" ]] || fail "SQLite integrity_check returned: $INTEGRITY"
FK="$(sqlite3 "$TMP_DIR/backup.sqlite" 'PRAGMA foreign_key_check;')"
[[ -z "$FK" ]] || fail "SQLite foreign_key_check reported violations: $FK"
sqlite3 "$TMP_DIR/backup.sqlite" "SELECT 1 FROM sqlite_master WHERE type='table' AND name='d1_migrations';" | grep -Fxq '1' || fail "D1 migration ledger is missing."
MIGRATIONS="$(sqlite3 "$TMP_DIR/backup.sqlite" 'SELECT group_concat(name, char(10)) FROM (SELECT name FROM d1_migrations ORDER BY name);')"
EXPECTED_MIGRATIONS="$(cat <<'EOF'
0001_neo_core.sql
0002_device_request_nonces.sql
0003_task_capabilities.sql
0004_api_rate_limits.sql
0005_provider_spend_limits.sql
0006_provider_spend_settlement_guard.sql
0007_offline_idempotency.sql
0008_provider_token_budgets.sql
0009_enforce_settled_token_budgets.sql
0010_oidc_login_challenges.sql
0011_browser_sessions.sql
0012_immutable_terminal_provider_reservations.sql
0013_trusted_device_approval.sql
EOF
)"
[[ "$MIGRATIONS" == "$EXPECTED_MIGRATIONS" ]] || fail "Backup migration ledger is not exactly the approved applied 0001–0013 chain."
TABLE_COUNT="$(sqlite3 "$TMP_DIR/backup.sqlite" "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%';")"
SQL_SHA="$(sha256sum "$TMP_DIR/backup.sql" | awk '{print $1}')"
# Type-aware, order-independent row fingerprints. This is not proof of source
# completeness; that requires a same-capture source baseline and independent restore.
python3 - "$TMP_DIR/backup.sqlite" > "$TMP_DIR/data-fingerprint.txt" <<'PY'
import base64, hashlib, json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
def typed(v):
    if v is None: return ["null", None]
    if isinstance(v, bytes): return ["blob", base64.b64encode(v).decode("ascii")]
    if isinstance(v, str): return ["text", v]
    if isinstance(v, int): return ["integer", str(v)]
    if isinstance(v, float): return ["real", v.hex()]
    raise TypeError(f"Unsupported SQLite value type: {type(v).__name__}")
tables = [r[0] for r in db.execute("""
 SELECT name FROM sqlite_master WHERE type='table'
 AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name
""")]
schema_rows = db.execute("""
 SELECT type,name,tbl_name,COALESCE(sql,'') FROM sqlite_master
 WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'
 ORDER BY type,name,tbl_name
""").fetchall()
schema_payload = json.dumps(schema_rows, ensure_ascii=False, separators=(",", ":")).encode()
print("SCHEMA_SHA256=" + hashlib.sha256(schema_payload).hexdigest())
total = 0
for table in tables:
    q = '"' + table.replace('"', '""') + '"'
    columns = db.execute(f"PRAGMA table_xinfo({q})").fetchall()
    rows = [[typed(v) for v in row] for row in db.execute(f"SELECT * FROM {q}")]
    encoded = sorted(json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode() for row in rows)
    digest = hashlib.sha256()
    for row in encoded:
        digest.update(len(row).to_bytes(8, "big"))
        digest.update(row)
    total += len(rows)
    print("TABLE=" + json.dumps(table, ensure_ascii=False) + " ROWS=" + str(len(rows)) +
          " COLUMNS=" + str(len(columns)) + " DATA_SHA256=" + digest.hexdigest())
print("TOTAL_ROWS=" + str(total))
PY
SCHEMA_SHA="$(sed -n 's/^SCHEMA_SHA256=//p' "$TMP_DIR/data-fingerprint.txt")"
TOTAL_ROWS="$(sed -n 's/^TOTAL_ROWS=//p' "$TMP_DIR/data-fingerprint.txt")"
[[ "$SCHEMA_SHA" =~ ^[0-9a-f]{64}$ ]] || fail "Could not calculate deterministic schema fingerprint."
[[ "$TOTAL_ROWS" =~ ^[0-9]+$ ]] || fail "Could not calculate deterministic row inventory."
echo "OFFLINE_BACKUP_VERIFICATION=PASS"
echo "BACKUP_RUN_ID=$RUN_ID"
echo "BACKUP_ATTEMPT=$ATTEMPT"
echo "BACKUP_COMMIT=$COMMIT"
echo "SOURCE_D1_UUID=$EXPECTED_SOURCE_ID"
echo "CIPHERTEXT_SHA256=$CIPHERTEXT_SHA"
echo "DECRYPTED_SQL_SHA256=$SQL_SHA"
echo "SCHEMA_SHA256=$SCHEMA_SHA"
echo "USER_TABLE_COUNT=$TABLE_COUNT"
echo "TOTAL_ROW_COUNT=$TOTAL_ROWS"
grep '^TABLE=' "$TMP_DIR/data-fingerprint.txt"
echo "APPLIED_MIGRATIONS=0001-0013"
echo "SQLITE_INTEGRITY_CHECK=$INTEGRITY"
echo "SQLITE_FOREIGN_KEY_CHECK=PASS"
echo "REMOTE_DATABASE_TOUCHED=NO"
echo "PRIVATE_IDENTITY_EXPOSED=NO"
