# Read-only D1 preflight request

This marker requests the existing disposable staging workflow's read-only D1 preflight only.

Required guard:
- infra/cloudflare/D1_MIGRATION_APPROVAL.txt must remain exactly PREFLIGHT_ONLY.
- Commit message must contain [neo-d1-preflight].
- The workflow may inspect source D1 identity, Time Travel bookmark, remote migration list, and create a temporary preflight export.
- It must not apply migrations or write application schema.
- Do not deploy the Worker, alter the recovery database, or access personal browser sessions.
