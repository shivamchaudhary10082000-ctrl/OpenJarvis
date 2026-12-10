import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  validateBackupArtifact, validateTargetIdentity, validateRecoveryTargetSchema
} from "./d1-recovery-guards.mjs";

const runId = "47819108559";
const sourceId = "dd4c03d6-a286-4ac9-abbc-8f162b692acc";
const commit = "a2ed11c4ed914ee625f12bbd4e7934087e1ccc0c";
const ciphertext = Buffer.from("synthetic encrypted backup fixture");
const digest = createHash("sha256").update(ciphertext).digest("hex");
const manifest = [
  "Database UUID: " + sourceId,
  "Commit: " + commit,
  "Run ID: " + runId,
  "Run attempt: 1",
  "Created UTC: 2026-12-07T12:00:00Z"
].join("\n") + "\n";
const checksum = digest + "  neo-staging-db.sql.age\n";

test("accepts the exact synthetic backup identity and checksum", () => {
  const result = validateBackupArtifact({ manifestText: manifest, checksumText: checksum, ciphertext, expectedRunId: runId, expectedSourceId: sourceId, expectedCommit: commit });
  assert.equal(result.runId, runId);
  assert.equal(result.sha256, digest);
});

test("rejects a backup from the wrong workflow run", () => {
  assert.throws(() => validateBackupArtifact({ manifestText: manifest, checksumText: checksum, ciphertext, expectedRunId: "46057674341", expectedSourceId: sourceId }), /Unexpected backup run ID/);
});

test("rejects a backup from the wrong source database UUID", () => {
  assert.throws(() => validateBackupArtifact({ manifestText: manifest, checksumText: checksum, ciphertext, expectedRunId: runId, expectedSourceId: "00000000-0000-4000-8000-000000000000" }), /source UUID mismatch/);
});

test("rejects invalid ciphertext checksums", () => {
  assert.throws(() => validateBackupArtifact({ manifestText: manifest, checksumText: "0".repeat(64) + "  neo-staging-db.sql.age", ciphertext, expectedRunId: runId, expectedSourceId: sourceId }), /checksum failed/);
});

test("rejects a target with the wrong database UUID or name", () => {
  assert.throws(() => validateTargetIdentity({ uuid: "wrong", name: "neo-staging-recovery-test" }, "a426343d-7c85-4441-a46a-7b7cead38ceb", "neo-staging-recovery-test"), /identity mismatch/);
});

test("allows a truly empty recovery target", () => {
  assert.deepEqual(validateRecoveryTargetSchema([], []), { resetEmptyLedger: false });
});

test("allows only the exact empty d1_migrations ledger to be reset", () => {
  const ledger = [{ type: "table", name: "d1_migrations", tbl_name: "d1_migrations", sql: "CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT UNIQUE)" }];
  assert.deepEqual(validateRecoveryTargetSchema(ledger, ledger), { resetEmptyLedger: true });
});

test("rejects unexpected destination application tables before writes", () => {
  const unexpected = [{ type: "table", name: "users", tbl_name: "users", sql: "CREATE TABLE users(id INTEGER PRIMARY KEY)" }];
  assert.throws(() => validateRecoveryTargetSchema(unexpected, []), /unexpected schema objects/);
});

test("rejects a migration ledger whose schema differs from the source", () => {
  const target = [{ type: "table", name: "d1_migrations", tbl_name: "d1_migrations", sql: "CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY)" }];
  const source = [{ type: "table", name: "d1_migrations", tbl_name: "d1_migrations", sql: "CREATE TABLE d1_migrations(id TEXT PRIMARY KEY)" }];
  assert.throws(() => validateRecoveryTargetSchema(target, source), /ledger schema differs/);
});
