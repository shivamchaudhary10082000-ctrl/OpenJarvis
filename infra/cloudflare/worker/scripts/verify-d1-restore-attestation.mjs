const BACKUP_BRANCHES = new Set(["neo/foundation-architecture","neo/clean-engineering-2026-12-07"]);
const EVENTS = new Set(["push","workflow_dispatch"]);
const requireThat = (ok, message) => { if (!ok) throw new Error(message); };
const validTime = value => typeof value === "string" && Number.isFinite(Date.parse(value));

export function validateRestoreRunMetadata({backup,baseline,expectedBackupRunId,expectedBaselineRunId}) {
  requireThat(backup && baseline, "Backup and baseline metadata are required");
  requireThat(String(backup.id) === String(expectedBackupRunId), "Backup run ID does not match attestation");
  requireThat(String(baseline.id) === String(expectedBaselineRunId), "Baseline run ID does not match attestation");
  requireThat(backup.path === ".github/workflows/neo-encrypted-d1-backup.yml", "Unexpected backup workflow");
  requireThat(backup.status === "completed" && backup.conclusion === "success", "Backup run did not succeed");
  requireThat(BACKUP_BRANCHES.has(backup.head_branch), "Backup branch is not in the approved engineering allowlist");
  requireThat(EVENTS.has(backup.event), "Backup event is not allowed");
  requireThat(Number.isSafeInteger(backup.run_attempt) && backup.run_attempt >= 1, "Invalid backup run attempt");
  requireThat(typeof backup.head_sha === "string" && /^[0-9a-f]{40}$/.test(backup.head_sha), "Invalid backup commit SHA");
  requireThat(validTime(backup.created_at), "Invalid backup creation timestamp");
  requireThat(baseline.path === ".github/workflows/neo-disposable-staging.yml", "Unexpected schema baseline workflow");
  requireThat(baseline.status === "completed" && baseline.conclusion === "success", "Schema baseline run did not succeed");
  requireThat(baseline.head_branch === "neo/foundation-architecture", "Schema baseline must remain on the established migration branch");
  requireThat(EVENTS.has(baseline.event), "Schema baseline event is not allowed");
  // GitHub Actions workflow_run responses use updated_at as the completion timestamp.
  requireThat(validTime(baseline.updated_at), "Schema baseline updated_at completion timestamp is missing or invalid");
  requireThat(Date.parse(backup.created_at) > Date.parse(baseline.updated_at), "Backup predates schema baseline completion");
  return {backupCommit:backup.head_sha,backupAttempt:backup.run_attempt,baselineCompletedAt:baseline.updated_at};
}
