#!/usr/bin/env bash
# Restore the owner-decrypted D1 backup into the dedicated recovery database.
# The age private key remains on the owner's device. No Wrangler is required.
set -euo pipefail

SOURCE_ID="dd4c03d6-a286-4ac9-abbc-8f162b692acc"
TARGET_ID="a426343d-7c85-4441-a46a-7b7cead38ceb"
TARGET_NAME="neo-staging-recovery-test"
ROOT="$(git rev-parse --show-toplevel)"
BACKUP_DIR="${1:-}"
: "${CLOUDFLARE_API_TOKEN:?Set a narrowly scoped D1 token for neo-staging-recovery-test}"
: "${CLOUDFLARE_ACCOUNT_ID:?Set CLOUDFLARE_ACCOUNT_ID}"
: "${AGE_IDENTITY_FILE:?Set AGE_IDENTITY_FILE to the owner-held private identity file}"

fail() { echo "ERROR: $*" >&2; exit 1; }
[[ -d "$BACKUP_DIR" ]] || fail "Pass the extracted encrypted backup artifact directory as the first argument."
for cmd in age sqlite3 node sha256sum awk sed grep realpath git; do command -v "$cmd" >/dev/null 2>&1 || fail "Required command missing: $cmd"; done
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"
[[ -s "$AGE_IDENTITY_FILE" ]] || fail "Owner-held age identity file not found."
AGE_IDENTITY_FILE="$(realpath "$AGE_IDENTITY_FILE")"
case "$AGE_IDENTITY_FILE" in "$ROOT"/*) fail "Keep the age private identity outside the repository."; esac
[[ -s "$BACKUP_DIR/neo-staging-db.sql.age" && -s "$BACKUP_DIR/SHA256SUMS" && -s "$BACKUP_DIR/backup-manifest.txt" ]] || fail "Backup artifact is incomplete."
grep -Fqx "Database UUID: $SOURCE_ID" "$BACKUP_DIR/backup-manifest.txt" || fail "Backup source UUID mismatch."
BACKUP_RUN_ID="$(sed -n 's/^Run ID: //p' "$BACKUP_DIR/backup-manifest.txt")"
BACKUP_ATTEMPT="$(sed -n 's/^Run attempt: //p' "$BACKUP_DIR/backup-manifest.txt")"
BACKUP_SHA256="$(awk 'NR==1 {print $1}' "$BACKUP_DIR/SHA256SUMS")"
BACKUP_COMMIT="$(sed -n 's/^Commit: //p' "$BACKUP_DIR/backup-manifest.txt")"
BACKUP_CREATED_UTC="$(sed -n 's/^Created UTC: //p' "$BACKUP_DIR/backup-manifest.txt")"
[[ "$BACKUP_RUN_ID" =~ ^[0-9]+$ ]] || fail "Backup run ID is invalid."
[[ "$BACKUP_ATTEMPT" =~ ^[1-9][0-9]*$ ]] || fail "Backup run attempt metadata is invalid."
[[ "$BACKUP_COMMIT" =~ ^[0-9a-f]{40}$ ]] || fail "Backup commit metadata is invalid."
[[ "$BACKUP_SHA256" =~ ^[0-9a-f]{64}$ ]] || fail "Backup ciphertext SHA-256 metadata is invalid."
[[ "$BACKUP_CREATED_UTC" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || fail "Backup timestamp metadata is invalid."
[[ "$(awk 'NR==1 {print $2}' "$BACKUP_DIR/SHA256SUMS")" == "neo-staging-db.sql.age" ]] || fail "Checksum manifest does not name the expected encrypted backup file."
(cd "$BACKUP_DIR" && sha256sum -c SHA256SUMS) || fail "Encrypted backup checksum failed."

TMP_DIR="$(mktemp -d)"
cleanup() { rm -f "$TMP_DIR/neo-staging-db.sql" "$TMP_DIR/source.db" "$TMP_DIR/import.sql"; rm -rf "$TMP_DIR"; }
trap cleanup EXIT
umask 077
age --decrypt --identity "$AGE_IDENTITY_FILE" --output "$TMP_DIR/neo-staging-db.sql" "$BACKUP_DIR/neo-staging-db.sql.age"
test -s "$TMP_DIR/neo-staging-db.sql" || fail "Decrypted SQL is empty."
sqlite3 "$TMP_DIR/source.db" < "$TMP_DIR/neo-staging-db.sql"
[[ "$(sqlite3 "$TMP_DIR/source.db" 'PRAGMA integrity_check;')" == "ok" ]] || fail "Local source integrity check failed."
[[ -z "$(sqlite3 "$TMP_DIR/source.db" 'PRAGMA foreign_key_check;')" ]] || fail "Local source has foreign-key violations."
bash "$ROOT/infra/cloudflare/worker/scripts/prepare-d1-import.sh" "$TMP_DIR/source.db" "$TMP_DIR/import.sql"
test -s "$TMP_DIR/import.sql" || fail "Sanitized import SQL is empty."

echo "Local encrypted-backup validation passed. Starting identity-checked restore into recovery-only D1."
CLOUDFLARE_API_TOKEN="$CLOUDFLARE_API_TOKEN" CLOUDFLARE_ACCOUNT_ID="$CLOUDFLARE_ACCOUNT_ID" \
  node "$ROOT/infra/cloudflare/worker/scripts/restore-d1-via-cloudflare-api.mjs" \
  "$TMP_DIR/source.db" "$TMP_DIR/import.sql" "$TARGET_ID" "$TARGET_NAME"

echo "BACKUP_RUN_ID=$BACKUP_RUN_ID"
echo "BACKUP_ATTEMPT=$BACKUP_ATTEMPT"
echo "BACKUP_COMMIT=$BACKUP_COMMIT"
echo "BACKUP_CIPHERTEXT_SHA256=$BACKUP_SHA256"
echo "SOURCE_D1_UUID=$SOURCE_ID"
echo "RECOVERY_D1_UUID=$TARGET_ID"
echo "PRIVATE_IDENTITY_EXPOSED=NO"
echo "APPLICATION_STAGING_TOUCHED=NO"
