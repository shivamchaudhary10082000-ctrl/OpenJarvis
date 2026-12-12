#!/usr/bin/env bash
# Owner-local, read-only verification of one explicitly selected encrypted D1 backup.
# No Cloudflare credentials, network calls, repository writes, or remote D1 access.
set -euo pipefail
BACKUP_DIR="${1:-}"
AGE_IDENTITY_FILE="${2:-}"
EXPECTED_RUN_ID="${3:-}"
EXPECTED_COMMIT="${4:-}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fail() { echo "FAIL: $*" >&2; exit 1; }
[[ -d "$BACKUP_DIR" ]] || fail "Pass the extracted backup artifact directory."
[[ -s "$AGE_IDENTITY_FILE" ]] || fail "Pass the owner-held age identity file as the second argument."
[[ "$EXPECTED_RUN_ID" =~ ^[0-9]+$ ]] || fail "Pass the exact expected GitHub backup workflow run ID as the third argument."
for cmd in age sqlite3 sha256sum node; do command -v "$cmd" >/dev/null 2>&1 || fail "Required command missing: $cmd"; done
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"
AGE_IDENTITY_FILE="$(cd "$(dirname "$AGE_IDENTITY_FILE")" && pwd)/$(basename "$AGE_IDENTITY_FILE")"
[[ -s "$BACKUP_DIR/neo-staging-db.sql.age" ]] || fail "Encrypted backup file missing."
[[ -s "$BACKUP_DIR/SHA256SUMS" ]] || fail "Checksum manifest missing."
[[ -s "$BACKUP_DIR/backup-manifest.txt" ]] || fail "Backup manifest missing."
node "$SCRIPT_DIR/d1-recovery-guards.mjs" --verify-backup \
  "$BACKUP_DIR/backup-manifest.txt" "$BACKUP_DIR/SHA256SUMS" \
  "$BACKUP_DIR/neo-staging-db.sql.age" "$EXPECTED_RUN_ID" \
  "dd4c03d6-a286-4ac9-abbc-8f162b692acc" "$EXPECTED_COMMIT"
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
HAS_LEDGER="$(sqlite3 "$TMP_DIR/backup.sqlite" "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='d1_migrations';")"
[[ "$HAS_LEDGER" == "1" ]] || fail "Backup does not contain the expected D1 migration ledger."
MIGRATION_ROWS="$(sqlite3 "$TMP_DIR/backup.sqlite" 'SELECT COUNT(*) FROM d1_migrations;')"
[[ "$MIGRATION_ROWS" == "12" ]] || fail "Expected exactly 12 applied migrations (0001-0012); found $MIGRATION_ROWS."
TABLES="$(sqlite3 "$TMP_DIR/backup.sqlite" "SELECT group_concat(name, ',') FROM (SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name);")"
SQL_SHA="$(sha256sum "$TMP_DIR/backup.sql" | awk '{print $1}')"
echo "OFFLINE_BACKUP_VERIFICATION=PASS"
echo "BACKUP_RUN_ID=$EXPECTED_RUN_ID"
echo "SOURCE_D1_UUID=dd4c03d6-a286-4ac9-abbc-8f162b692acc"
echo "DECRYPTED_SQL_SHA256=$SQL_SHA"
echo "USER_TABLES=$TABLES"
echo "APPLIED_MIGRATION_ROWS=$MIGRATION_ROWS"
echo "SQLITE_INTEGRITY_CHECK=$INTEGRITY"
echo "SQLITE_FOREIGN_KEY_CHECK=PASS"
echo "REMOTE_DATABASE_TOUCHED=NO"
echo "PRIVATE_IDENTITY_EXPOSED=NO"
