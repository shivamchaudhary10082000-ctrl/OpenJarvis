import fs from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

export function parseManifest(text) {
  const values = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    if (!line) continue;
    const at = line.indexOf(": ");
    if (at < 1) throw new Error("Malformed backup manifest line.");
    const key = line.slice(0, at);
    if (values.has(key)) throw new Error("Duplicate backup manifest field: " + key);
    values.set(key, line.slice(at + 2));
  }
  return values;
}

export function validateBackupArtifact({ manifestText, checksumText, ciphertext, expectedRunId, expectedSourceId, expectedCommit }) {
  if (!/^\d+$/.test(String(expectedRunId || ""))) throw new Error("An explicit expected backup run ID is required.");
  const manifest = parseManifest(manifestText);
  const required = ["Database UUID", "Commit", "Run ID", "Run attempt", "Created UTC"];
  for (const key of required) if (!manifest.get(key)) throw new Error("Backup manifest is missing " + key + ".");
  if (manifest.get("Database UUID") !== expectedSourceId) throw new Error("Backup source UUID mismatch.");
  if (manifest.get("Run ID") !== String(expectedRunId)) throw new Error("Unexpected backup run ID: " + manifest.get("Run ID"));
  if (!/^[0-9a-f]{40}$/.test(manifest.get("Commit"))) throw new Error("Backup commit metadata is invalid.");
  if (expectedCommit && manifest.get("Commit") !== expectedCommit) throw new Error("Backup commit does not match the expected commit.");
  if (!/^[1-9][0-9]*$/.test(manifest.get("Run attempt"))) throw new Error("Backup run attempt metadata is invalid.");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(manifest.get("Created UTC")) || Number.isNaN(Date.parse(manifest.get("Created UTC")))) {
    throw new Error("Backup timestamp metadata is invalid.");
  }
  const checksum = String(checksumText).trim().match(/^([0-9a-f]{64})\s+\*?neo-staging-db\.sql\.age$/);
  if (!checksum) throw new Error("Checksum manifest must name only neo-staging-db.sql.age.");
  const actual = createHash("sha256").update(ciphertext).digest("hex");
  if (actual !== checksum[1]) throw new Error("Encrypted backup checksum failed.");
  return { runId: manifest.get("Run ID"), commit: manifest.get("Commit"), attempt: manifest.get("Run attempt"), sha256: actual };
}

export function validateTargetIdentity(info, expectedId, expectedName) {
  if (!info || info.uuid !== expectedId || info.name !== expectedName) {
    throw new Error("Recovery target identity mismatch; no restore performed.");
  }
  return true;
}

export function normalizeSql(sql) {
  let out = "";
  let quoteChar = null;
  let pendingSpace = false;
  const value = String(sql);
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quoteChar) {
      out += ch;
      if (ch === quoteChar) {
        if (value[i + 1] === quoteChar) out += value[++i];
        else quoteChar = null;
      }
      continue;
    }
    if (/\s/.test(ch)) { pendingSpace = true; continue; }
    if (pendingSpace && out && !/[ (.]$/.test(out) && !/[),.;]/.test(ch)) out += " ";
    pendingSpace = false;
    out += ch;
    if (ch === "'" || ch === '"' || ch === "`") quoteChar = ch;
    else if (ch === "[") quoteChar = "]";
  }
  return out.trim().replace(/;$/, "");
}

export function canonicalSchema(rows) {
  return rows.map(({ type, name, tbl_name, sql }) => ({
    type, name, tbl_name, sql: normalizeSql(sql || "")
  })).sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
}

export function validateRecoveryTargetSchema(targetSchema, sourceSchema) {
  const target = canonicalSchema(targetSchema);
  if (target.length === 0) return { resetEmptyLedger: false };
  if (target.length !== 1 || target[0].type !== "table" || target[0].name !== "d1_migrations") {
    throw new Error("Recovery target contains unexpected schema objects; refusing to overwrite.");
  }
  const sourceLedger = canonicalSchema(sourceSchema).filter(x => x.type === "table" && x.name === "d1_migrations");
  if (sourceLedger.length !== 1 || JSON.stringify(target) !== JSON.stringify(sourceLedger)) {
    throw new Error("Existing d1_migrations ledger schema differs from backup; refusing to drop it.");
  }
  return { resetEmptyLedger: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === "--verify-backup") {
  const [, , , manifestPath, checksumPath, ciphertextPath, expectedRunId, expectedSourceId, expectedCommit] = process.argv;
  try {
    const result = validateBackupArtifact({
      manifestText: fs.readFileSync(manifestPath, "utf8"),
      checksumText: fs.readFileSync(checksumPath, "utf8"),
      ciphertext: fs.readFileSync(ciphertextPath),
      expectedRunId, expectedSourceId, expectedCommit: expectedCommit || undefined
    });
    console.log("BACKUP_METADATA_VERIFICATION=PASS");
    console.log("BACKUP_RUN_ID=" + result.runId);
    console.log("BACKUP_COMMIT=" + result.commit);
    console.log("BACKUP_ATTEMPT=" + result.attempt);
    console.log("BACKUP_CIPHERTEXT_SHA256=" + result.sha256);
  } catch (error) {
    console.error("BACKUP_METADATA_VERIFICATION=FAIL: " + error.message);
    process.exitCode = 1;
  }
}
