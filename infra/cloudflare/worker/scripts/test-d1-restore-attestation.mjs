import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {fileURLToPath} from "node:url";
import path from "node:path";
import {validateRestoreRunMetadata as validate} from "./verify-d1-restore-attestation.mjs";
const base=()=>({
 backup:{id:50512473025,path:".github/workflows/neo-encrypted-d1-backup.yml",status:"completed",conclusion:"success",head_branch:"neo/clean-engineering-2026-12-07",event:"push",run_attempt:1,head_sha:"6b57afc793e4da75807d7b723397ebf738cfba08",created_at:"2026-12-19T16:41:07Z"},
 baseline:{id:46281250413,path:".github/workflows/neo-disposable-staging.yml",status:"completed",conclusion:"success",head_branch:"neo/foundation-architecture",event:"push",updated_at:"2026-11-29T15:57:57Z"},
 expectedBackupRunId:50512473025,expectedBaselineRunId:46281250413
});
test("accepts clean-engineering backup after successful migration baseline",()=>{const r=validate(base());assert.equal(r.backupAttempt,1);assert.equal(r.baselineCompletedAt,"2026-11-29T15:57:57Z");});
test("continues to accept backup on foundation branch",()=>{const x=base();x.backup.head_branch="neo/foundation-architecture";assert.doesNotThrow(()=>validate(x));});
test("rejects any backup branch outside explicit allowlist",()=>{const x=base();x.backup.head_branch="main";assert.throws(()=>validate(x),/allowlist/);});
test("rejects wrong workflow, failed run, or disallowed event",()=>{for(const patch of [{path:"ci.yml"},{conclusion:"failure"},{event:"schedule"}]){const x=base();Object.assign(x.backup,patch);assert.throws(()=>validate(x));}});
test("keeps baseline restricted to foundation migration branch and correct workflow",()=>{for(const patch of [{head_branch:"neo/clean-engineering-2026-12-07"},{path:"ci.yml"},{conclusion:"failure"}]){const x=base();Object.assign(x.baseline,patch);assert.throws(()=>validate(x));}});
test("requires GitHub updated_at rather than nonexistent completed_at",()=>{const x=base();x.baseline.updated_at=undefined;x.baseline.completed_at="2026-11-29T15:57:57Z";assert.throws(()=>validate(x),/updated_at/);});
test("rejects backup created before or at baseline completion",()=>{for(const time of ["2026-11-29T15:57:56Z","2026-11-29T15:57:57Z"]){const x=base();x.backup.created_at=time;assert.throws(()=>validate(x),/predates/);}});
test("rejects mismatched IDs and malformed backup identity",()=>{const x=base();x.expectedBackupRunId=1;assert.throws(()=>validate(x),/run ID/);const y=base();y.backup.head_sha="bad";assert.throws(()=>validate(y),/commit SHA/);});

test("workflow passes attested run IDs to the validator and uses updated_at",()=>{
 const workflowPath=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../../../../.github/workflows/neo-disposable-staging.yml");
 const workflow=fs.readFileSync(workflowPath,"utf8");
 assert.ok(workflow.includes('BACKUP_RUN_ID="$backup_run_id" BASELINE_RUN_ID="$baseline_run_id" node --input-type=module'));
 assert.ok(workflow.includes("validateRestoreRunMetadata"));
 assert.ok(!workflow.includes("baseline.completed_at"));
 assert.ok(!workflow.includes("steps.approval.outputs.backup_run_id"));
 assert.ok(!workflow.includes("steps.approval.outputs.baseline_run_id"));
});
