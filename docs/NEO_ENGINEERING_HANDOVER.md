# NEO Engineering Handover

**Updated:** 7 December 2026  
**Repository:** `shivamchaudhary10082000-ctrl/OpenJarvis`  
**Active engineering branch:** `neo/clean-engineering-2026-12-07`  
**Current branch head before this handover commit:** `d60ee5db76f5b6f1753bc205a98fd69e639ebe8b`  
**Active PR:** [#2 — NEO: clean foundation transplant and dependency security refresh](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/pull/2), Draft/open/unmerged, base `main`.  
**Historical PR:** [#1](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/pull/1), preserve untouched; Draft/open/unmerged, head `0e7266ec3bda9abf824caf880c01605fe2cad12e`.

## Release and authorization boundaries

- Never merge to `main`, deploy production, force-push/delete branches, expose secrets, activate paid inference/billing, or make destructive changes without explicit owner approval.
- Never run remote D1 migrations without approval for the exact operation.
- Disposable staging deployment and remote migration jobs were skipped on the latest clean-branch PR run. No current-head staging deployment or remote schema write occurred.
- D1 migration approval remains `PREFLIGHT_ONLY`. Migration 0013 is not approved/applied. Migration 0014 (`0014_account_memory_key_envelopes.sql`) is local-only and is not in the remote apply allow-list.
- Do not introduce R2. Do not reuse the temporary Cloudflare backup token; prior owner instruction was to allow expiry on 14 December 2026 and verify expiry after that date.
- The real encrypted staging backup artifact is run [47819108559](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/47819108559), SHA-256 `809b192818d6247817ab939d208243128b5678452cfcb3699f44cafa8fb405ea`, expires 6 January 2027. Owner-local private-key decryption and isolated restore are still NOT VERIFIED; do not set `RESTORE_VERIFIED=YES`.

## Verified implementation / evidence

- Clean branch was transplanted from fork `main`, separate from PR #1. PR #2 currently reports 24 commits and 131 changed files. The full 131-file diff still needs independent line-by-line security review before any merge.
- Rust lockfile refresh workflow [47822278016](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/47822278016) passed; both `rust/Cargo.lock` and `frontend/src-tauri/Cargo.lock` resolve `serde_json 1.0.157`. The PR checkpoint also records both Rust advisory checks and Python dependency advisory, Bandit and Semgrep checks passing.
- Latest observed PR workflow run set for head `d60ee5db76f5b6f1753bc205a98fd69e639ebe8b`:
  - Frontend CI [47828991491]: success.
  - Web Alpha [47828991690]: success.
  - Memory safety [47828991622]: success.
  - Exact D1 SQLite migration rehearsal [47828991502]: success.
  - Docs deployment [47828991477]: success.
  - Disposable staging [47828991769]: skipped by gate; no deployment/migration.
  - Worker [47828991524]: failure in native-browser persistence tests (details below).
  - Encrypted D1 backup artifact rehearsal [47828991489]: failure in migration inventory assertion (details below).
  - Docker [47828991596], Desktop [47828991446], and root CI [47828991447]: cancelled before completion; Installer [47828991456] queued; Android [47828991552] was in progress at last observation. Do not label these green.
- Worker checkpoint in PR description [47822586353] passed 93 Worker tests and 18 browser persistence tests across Chromium, Firefox and WebKit, but this is earlier evidence and does not supersede current-head verification.
- Android harness has client and diagnostic test code; emulator test APKs are not a production Android app.

## Implemented but acceptance incomplete

- Google OIDC challenge/session foundation, signed P-256 device requests, replay protection, account scoping, device approval/rejection/revocation and session invalidation logic exist with automated Worker coverage.
- Browser chat UI, Google sign-in integration, device/memory management UI, local AES-256-GCM conversation history persistence and Web Alpha build exist.
- Browser ECDH P-256 key generation and wrapping/unwrapping primitives, user-held recovery envelope primitives, local AMK persistence, Worker routes for AMK bootstrap/envelope retrieval/distribution, and migration 0014 exist in code.
- ECDSA request-signing keys and ECDH key-agreement keys must remain separate.
- Worker AMK route integration tests and full owner-facing bootstrap/recovery/distribution UX are not yet demonstrated. Do not call AMK lifecycle complete solely because route code exists.
- Browser UI still lacks a complete user workflow for creating memories; cloud memory payload decryption and approved-memory injection into chat are not implemented.
- Browser chat history is local to one browser profile; it is not cross-device conversation sync.
- Local Ollama/Qwen vision, hybrid voice, autonomous task execution and local offline inference are not implemented as a usable product.

## CI failure diagnosis — current branch vs tested merge snapshot

The workflow run logs checked out PR merge ref `cbaebe52f655a9b0474eee6328af59a6cec49589`, not the branch head directly.

1. Worker run [47828991524](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/47828991524) failed 6 browser persistence assertions because the tested merge snapshot requested IndexedDB version 3 while the database was version 4. The current branch file `infra/cloudflare/worker/test/native-browser/persistence.spec.ts` already requests version 4 in both locations. Treat the run as stale-snapshot evidence; require a fresh PR run using the latest merge ref before changing code or claiming a fix.
2. Backup rehearsal [47828991489](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/47828991489) failed because the tested merge snapshot expected exactly migrations 0001–0013. The current branch workflow has already been revised to verify the first 13 remote-eligible migrations separately and assert 0014 is the sole local-only migration. The remote deployment workflow still requires the exact 0001–0013 allow-list and must remain fail-closed. Require a fresh run before changing code or claiming a fix.

## Not done / release blockers

1. Fresh CI verification of current branch head, especially Worker and encrypted backup rehearsal; root CI, Docker, Desktop, Installer and Android completion also need confirmation.
2. Full security review of all 131 changed files against the chosen base/upstream; PR #2 remains Draft.
3. Real owner-side Google sign-in/session-resume/logout on a browser.
4. Real two-independent-device acceptance: pending enrollment, approval, rejection, revocation and invalidation of an already-issued session.
5. Owner-local decrypt of the real backup with the private AGE identity and isolated restore equivalence. Do not request the owner to share private keys.
6. Only after restore verification: separately obtain explicit approval for any remote D1 migration. Migration 0013 and 0014 each require deliberate review/approval; do not assume approval.
7. Current-head disposable staging deployment requires its own explicit authorization and must not bypass the migration gate.
8. Complete AMK route integration tests, browser setup/recovery UX, Android interoperability and key lifecycle (including rotation/revocation behavior).
9. Encrypted memory payload encryption/decryption and provider-consented, bounded approved-memory injection into chat.
10. Verify a genuinely usable browser Alpha on current clean branch: live Google login, working chat, persistent server-side conversations where intended, clear model/provider configuration and spend caps. The old staging deployment predates this branch. The web client documentation says staging provider credentials/prices are unset and chat returns `model_unconfigured`; do not claim current clean-branch live chat works until proven.
11. Android production application, local Ollama fallback, Qwen vision with explicit capture permission, hybrid voice, and autonomous workflows remain later priorities.

## Exact next action

Refresh/obtain CI evidence against the current PR head (not the stale merge snapshot) and verify whether the two reported failures disappear with the current branch versions. Then inspect any genuine current-head failures and fix only those. Do not repeat already-passing Rust lockfile remediation, frontend CI, Web Alpha build, memory-safety run or isolated SQLite rehearsal unless relevant code changes.

## Files / documents of record

- This file is the canonical cross-tab handover: `docs/NEO_ENGINEERING_HANDOVER.md`.
- Existing older status document `docs/neo/implementation-status.md` is dated 30 November and refers to PR #1; treat it as historical, not current state.
- Architecture and protocol records: `docs/neo/architecture.md`, `infra/cloudflare/worker/DEVICE_KEY_AGREEMENT_PROTOCOL.md`, `infra/cloudflare/worker/MEMORY_KEY_LIFECYCLE_DESIGN.md`.
