#!/usr/bin/env bash
# Owner-local, read-only verification of a real encrypted D1 backup artifact.
# No Cloudflare credentials, network calls, repository writes, or remote D1 access.
set -euo pipefail
BACKUP_DIR="${1:-}"
AGE_IDENTITY_FILE="${2:-}"
EXPECTED_SOURCE_ID="dd4c03d6-a286-4ac9-abbc-8f162b692acc"
fail() { echo "FAIL: $*" >&2; exit 1; }
[[ -d "$BACKUP_DIR" ]] || fail "Pass the extracted backup artifact directory."
[[ -s "$AGE_IDENTITY_FILE" ]] || fail "Pass the owner-held age identity file as the second argument."
for cmd in age sqlite3 sha256sum awk sed grep; do command -v "$cmd" >/dev/null 2>&1 || fail "Required command missing: $cmd"; done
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
echo "OFFLINE_BACKUP_VERIFICATION=PASS"
echo "BACKUP_RUN_ID=$RUN_ID"
echo "BACKUP_ATTEMPT=$ATTEMPT"
echo "BACKUP_COMMIT=$COMMIT"
echo "SOURCE_D1_UUID=$EXPECTED_SOURCE_ID"
echo "CIPHERTEXT_SHA256=$CIPHERTEXT_SHA"
echo "DECRYPTED_SQL_SHA256=$SQL_SHA"
echo "USER_TABLE_COUNT=$TABLE_COUNT"
echo "APPLIED_MIGRATIONS=0001-0013"
echo "SQLITE_INTEGRITY_CHECK=$INTEGRITY"
echo "SQLITE_FOREIGN_KEY_CHECK=PASS"
echo "REMOTE_DATABASE_TOUCHED=NO"
echo "PRIVATE_IDENTITY_EXPOSED=NO"
