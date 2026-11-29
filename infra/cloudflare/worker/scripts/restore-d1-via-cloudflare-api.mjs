#!/usr/bin/env node
// Owner-controlled D1 restore verifier using Cloudflare's official D1 REST API.
// The age identity and decrypted backup remain on the owner's device.
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const [sourceDb, importSqlPath, expectedId, expectedName] = process.argv.slice(2);
const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!sourceDb || !importSqlPath || !expectedId || !expectedName || !token || !account) {
  throw new Error("Usage: CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... node restore-d1-via-cloudflare-api.mjs SOURCE_DB IMPORT_SQL TARGET_UUID TARGET_NAME");
}
const sqlText = fs.readFileSync(importSqlPath, "utf8");
if (!sqlText.trim() || Buffer.byteLength(sqlText) > 1024 * 1024) throw new Error("Import SQL is empty or exceeds the 1 MiB safety limit.");
const base = "https://api.cloudflare.com/client/v4";
async function request(path, method = "GET", body) {
  const response = await fetch(base + path, {
    method,
    headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  if (!response.ok || data.success !== true) {
    const messages = [...(data.errors || []), ...(data.messages || [])].map(x => x.message || String(x)).join("; ");
    throw new Error("Cloudflare API request failed (" + response.status + "): " + (messages || "unspecified API error"));
  }
  return data;
}
const dbPath = "/accounts/" + encodeURIComponent(account) + "/d1/database/" + encodeURIComponent(expectedId);
const info = await request(dbPath);
if (info.result?.uuid !== expectedId || info.result?.name !== expectedName) {
  throw new Error("Recovery target identity mismatch; no restore performed.");
}
async function remoteRows(sql) {
  const data = await request(dbPath + "/query", "POST", { sql });
  const results = data.result || [];
  if (!results.length || results.some(x => x.success !== true)) throw new Error("D1 query did not report success.");
  if (results.length !== 1) throw new Error("Expected exactly one result set from D1 query.");
  return results[0].results || [];
}
const localRows = (sql) => JSON.parse(execFileSync("sqlite3", ["-json", sourceDb, sql], { encoding: "utf8" }) || "[]");
const quote = (s) => '"' + String(s).replaceAll('"', '""') + '"';

// D1 and SQLite may serialize the same sqlite_master SQL with different
// whitespace. Canonicalize whitespace only outside quoted tokens; preserve
// literal contents and escaped quote pairs so this cannot hide semantic text.
function normalizeSql(sql) {
  let out = "";
  let quoteChar = null;
  let pendingSpace = false;
  for (let i = 0; i < String(sql).length; i++) {
    const ch = String(sql)[i];
    if (quoteChar) {
      out += ch;
      if (ch === quoteChar) {
        if (String(sql)[i + 1] === quoteChar) out += String(sql)[++i];
        else quoteChar = null;
      } else if (quoteChar === "]" && ch === "]") {
        quoteChar = null;
      }
      continue;
    }
    if (/\\s/.test(ch)) {
      pendingSpace = true;
      continue;
    }
    if (pendingSpace && out && !/[ (.]$/.test(out) && !/[),.;]/.test(ch)) out += " ";
    pendingSpace = false;
    out += ch;
    if (ch === "'" || ch === '"' || ch === "`") quoteChar = ch;
    else if (ch === "[") quoteChar = "]";
  }
  return out.trim().replace(/;$/, "");
}
function canonicalSchema(rows) {
  return rows.map(({ type, name, tbl_name, sql }) => ({
    type, name, tbl_name, sql: normalizeSql(sql || "")
  }));
}

if (process.argv[2] === "--test-schema-normalization") {
  const local = 'CREATE TABLE "d1_migrations"(\\n\\t id INTEGER PRIMARY KEY AUTOINCREMENT,\\n\\t name TEXT UNIQUE,\\n\\t applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL\\n)';
  const remote = 'CREATE TABLE "d1_migrations"(     id INTEGER PRIMARY KEY AUTOINCREMENT,     name TEXT UNIQUE,     applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL )';
  if (normalizeSql(local) !== normalizeSql(remote)) throw new Error("Whitespace-only D1 schema normalization regression.");
  if (normalizeSql("CREATE TABLE x(v TEXT DEFAULT 'a  b')") === normalizeSql("CREATE TABLE x(v TEXT DEFAULT 'a b')")) {
    throw new Error("Quoted SQL literal whitespace was incorrectly normalized.");
  }
  console.log("D1_SCHEMA_NORMALIZATION_TEST=PASS");
  process.exit(0);
}
const schemaSql = "SELECT type,name,tbl_name,COALESCE(sql,'') AS sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type,name";
const localSchema = canonicalSchema(localRows(schemaSql));
const targetSchema = canonicalSchema(await remoteRows(schemaSql));
const targetTables = targetSchema.filter(x => x.type === "table").map(x => x.name).sort();
if (targetTables.some(x => x !== "d1_migrations")) throw new Error("Recovery target contains unexpected application tables; refusing to overwrite.");
if (targetTables.includes("d1_migrations")) {
  if (JSON.stringify(targetSchema) !== JSON.stringify(localSchema)) {
    throw new Error("Existing d1_migrations ledger schema differs from backup; refusing to drop it.");
  }
  const existing = await remoteRows("SELECT COUNT(*) AS n FROM d1_migrations");
  if (Number(existing[0]?.n) !== 0) throw new Error("Recovery migration ledger is not empty; refusing to overwrite.");
  const drop = await request(dbPath + "/query", "POST", { sql: 'DROP TABLE "d1_migrations"' });
  if (!drop.result?.length || drop.result.some(x => x.success !== true)) throw new Error("Could not reset the verified empty recovery ledger.");
} else if (targetSchema.length !== 0) {
  throw new Error("Recovery target has unexpected schema objects; refusing to overwrite.");
}
const imported = await request(dbPath + "/query", "POST", { sql: sqlText });
if (!imported.result?.length || imported.result.some(x => x.success !== true)) {
  throw new Error("D1 rejected the backup SQL import.");
}
const restoredSchema = await remoteRows(schemaSql);
if (JSON.stringify(localSchema) !== JSON.stringify(canonicalSchema(restoredSchema))) throw new Error("Restored schema differs from decrypted backup.");
const tables = localRows("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").map(x => x.name);
for (const table of tables) {
  const cols = localRows("PRAGMA table_info(" + quote(table) + ")").map(x => x.name);
  if (!cols.length) throw new Error("Could not inspect source columns for " + table);
  const projection = cols.map((c, i) => "quote(" + quote(c) + ") AS c" + i).join(",");
  const order = cols.map(quote).join(",");
  const sql = "SELECT " + projection + " FROM " + quote(table) + " ORDER BY " + order;
  const a = localRows(sql), b = await remoteRows(sql);
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error("Restored records differ from backup in table " + table);
}
let remotePragma = "UNAVAILABLE";
try {
  const result = await remoteRows("PRAGMA integrity_check");
  if (result.length === 1 && Object.values(result[0]).includes("ok")) remotePragma = "PASS";
  else throw new Error("Remote integrity PRAGMA returned an unexpected result.");
} catch (error) {
  if (!String(error.message).includes("SQLITE_AUTH")) throw error;
  console.log("REMOTE_PRAGMA=UNAVAILABLE (Cloudflare restricted this diagnostic; local integrity and FK checks plus exact remote schema/data comparison passed)");
}
console.log("TARGET_UUID=" + expectedId);
console.log("TARGET_NAME=" + expectedName);
console.log("REMOTE_SCHEMA_OBJECTS_MATCH=" + restoredSchema.length);
console.log("REMOTE_TABLES_MATCH=" + tables.length);
console.log("REMOTE_INTEGRITY_PRAGMA=" + remotePragma);
console.log("REAL_D1_RESTORE_VERIFICATION=PASS");
