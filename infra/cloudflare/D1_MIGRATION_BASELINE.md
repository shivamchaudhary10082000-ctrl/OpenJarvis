# NEO Cloudflare D1 migration and recovery baseline

**Current verification date:** 2026-12-20  
**Engineering branch:** `neo/foundation-architecture`  
**Scope:** record the verified disposable staging D1 migration state and the isolated recovery evidence. This document is not approval for any future migration.

## Current state

- **Applied migration chain:** 0001–0013 are the 13-migration chain previously rehearsed and applied. Pending 0014 is code-only and has not been included in a remote apply or a fresh post-0014 recovery rehearsal.
- **Application staging D1:** `neo-staging-db` / `dd4c03d6-a286-4ac9-abbc-8f162b692acc`.
- **Recovery D1:** `neo-staging-recovery-test` / `a426343d-7c85-4441-a46a-7b7cead38ceb`.
- **Applied migrations:** 0001–0013 are applied to the application staging D1.
- **Pending migration:** `0014_memory_key_lifecycle.sql` exists on the PR #12 engineering branch as code only. It has not been applied to either D1 database; application staging remains at 0013 until a fresh encrypted backup, isolated restore attestation, and the separately approved 0014-only migration gate all pass. GitHub Actions run [50567111870](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/50567111870) verified the pre-apply ledger (0001–0012), applied only 0013, then verified the exact final ledger 0001–0013 and the five device-approval columns plus `devices_by_account_approval`.
- **Migration approval file:** remains `PREFLIGHT_ONLY`; the staging workflow has no remote migration path. Separate in-chat authorization has been granted for migration 0014 only on `neo-staging-db`, conditional on a fresh encrypted backup, isolated restore attestation, and a reviewed 0014-only workflow. This does not authorize migration on the recovery D1, production, or any other target, and does not waive the gates.
- **Recovery:** encrypted backup run [50512473025](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/50512473025), attempt 1, was restored into the separate recovery D1. Remote schema/data comparison passed: 35 schema objects and 13 tables matched. The recovery workflow did not write to application staging.
- **Backup identity:** source UUID `dd4c03d6-a286-4ac9-abbc-8f162b692acc`; ciphertext SHA-256 `1da0c5afe7dd70cec48576cc17855289e2ee3ee7dc3c884b4646effa9053dc31`; commit `6b57afc793e4da75807d7b723397ebf738cfba08`; attempt 1; GitHub workflow creation time `2026-12-19T16:41:07Z`.
- **Schema baseline used for backup freshness:** successful migration baseline run `46281250413`. The backup was created after that baseline.
- **Integrity:** local decrypted SQLite integrity and foreign-key checks passed. Remote `PRAGMA integrity_check` remains unavailable due Cloudflare D1 diagnostic restrictions; it is not represented as a remote PRAGMA pass.
- **Historical backup:** run `46057674341`, SHA-256 `06fcb176c08373d617ab64d38d0b2995eb95f227f6396f4195dec49b3f58bf96`, remains invalidated because it predates the migration baseline. It is retained only as historical evidence.
- **Production:** no production D1, production deployment, PR merge, or release was performed by the migration/recovery operations described here.

## Exact migration allow-list

The remote workflow and isolated rehearsal require this exact ordered set:

1. `0001_neo_core.sql`
2. `0002_device_request_nonces.sql`
3. `0003_task_capabilities.sql`
4. `0004_api_rate_limits.sql`
5. `0005_provider_spend_limits.sql`
6. `0006_provider_spend_settlement_guard.sql`
7. `0007_offline_idempotency.sql`
8. `0008_provider_token_budgets.sql`
9. `0009_enforce_settled_token_budgets.sql`
10. `0010_oidc_login_challenges.sql`
11. `0011_browser_sessions.sql`
12. `0012_immutable_terminal_provider_reservations.sql`
13. `0013_trusted_device_approval.sql`

## Recovery verification detail

- Backup workflow run: `50512473025`
- Backup commit: `6b57afc793e4da75807d7b723397ebf738cfba08`
- Backup SHA-256: `1da0c5afe7dd70cec48576cc17855289e2ee3ee7dc3c884b4646effa9053dc31`
- Source/recovery schema comparison: 35 objects matched.
- Source/recovery table comparison: 13 tables matched.
- Local SQLite `integrity_check`: `ok`.
- Local SQLite foreign-key check: no violations.
- Remote PRAGMA: unavailable, not asserted.
- Application staging touched by the restore rehearsal: no.
- Private identity material exposed: no.

## Safety invariants

- Keep `infra/cloudflare/D1_MIGRATION_APPROVAL.txt` at `PREFLIGHT_ONLY` unless a new, exact migration is separately reviewed and explicitly approved.
- Recovery D1 is a restore-verification target, not a migration target.
- A future migration requires a new encrypted backup of the current staging source, a new isolated restore, current integrity/equivalence evidence, and an attestation created after the latest successful schema migration.
- No production database or deployment is in scope for these checks.
