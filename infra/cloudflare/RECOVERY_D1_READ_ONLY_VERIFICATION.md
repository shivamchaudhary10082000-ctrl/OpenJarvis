# Recovery D1 read-only verification

This workflow extension verifies the already-restored recovery database without changing it.

Expected Cloudflare D1:
- Name: neo-staging-recovery-test
- UUID: a426343d-7c85-4441-a46a-7b7cead38ceb

The check verifies the remote database identity, exports its current SQL to an ephemeral GitHub Actions runner, runs SQLite integrity and foreign-key checks against that export, reports table names and row counts only, and lists remote migration state.

No migrations are applied. No rows are inserted, updated, or deleted. The source database and owner-held backup identity are not modified.
