# NEO Engineering Handover

**Updated:** 7 December 2026  
**Repository:** `shivamchaudhary10082000-ctrl/OpenJarvis`  
**Active branch:** `neo/clean-engineering-2026-12-07`  
**Latest branch head before this handover update:** `a87474a4837a61361fea49f5ca42adbec33fe001`  
**Active PR:** [#2 — NEO clean engineering](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/pull/2), Draft/open/unmerged, base `main`.  
**Historical PR:** [#1](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/pull/1), preserved untouched, Draft/open/unmerged.

## Mandatory boundaries

- Never merge into `main`, deploy production, force-push/delete branches, expose secrets, activate paid inference/billing, or perform destructive actions without explicit owner approval.
- Never execute remote D1 migrations without approval for the exact operation.
- Disposable staging is gated and was skipped in the latest workflow. No current-branch deployment or remote schema write has occurred.
- D1 migration approval remains `PREFLIGHT_ONLY`. Migration 0013 is not approved/applied. Migration 0014 (`0014_account_memory_key_envelopes.sql`) is local-only and excluded from the remote apply allow-list.
- Real backup artifact [47819108559](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/47819108559) checksum: `809b192818d6247817ab939d208243128b5678452cfcb3699f44cafa8fb405ea`; owner-local private-key decryption and isolated restore remain NOT VERIFIED. Keep restore attestation `NO`.
- Do not introduce R2. Prior owner instruction is to allow the temporary Cloudflare backup token to expire on 14 December 2026 and verify expiry afterward.
- Keep ECDSA request-signing and ECDH key-agreement material separate.

## Latest CI evidence

### Fully completed earlier checkpoint — head `22eb1f6d5d4d9ad968bb4feb9f9b3be5dc440d7f`

All 13 workflows completed successfully or were safely skipped:
- Worker, Frontend CI, Web Alpha, Android harness, Desktop, Docker, Installer, root CI, memory safety, exact D1 SQLite rehearsal, encrypted backup rehearsal and documentation: success.
- Disposable staging: skipped by guard.
- This is a prior checkpoint, not verification of later Browser Alpha code.

### Subsequent code head — `8e9242a8f4567077ac28e281d98f2921535facb2`

- Frontend CI [47891403849]: success; npm tests, TypeScript check and build all passed. This is the repository Frontend CI workflow, not the separate NEO Web Alpha workflow.
- Memory safety [47891403828]: success.
- Disposable staging [47891403855]: safely skipped.
- Web Alpha [47891403627], Worker [47891403891], Android [47891403897], encrypted backup [47891403642], migration rehearsal [47891403881], root CI [47891403799], Docker [47891403800], Installer [47891403730] and Desktop [47891403811] were queued/in progress at last observation. No result is claimed for them.

### Current code head — `a87474a4837a61361fea49f5ca42adbec33fe001`

- This head includes the Browser Alpha memory-capture and local memory-preview implementation described below, plus the public read-only `accountScope` getter and nullable-client guard.
- Fresh workflows for this exact head were created: Web Alpha [47892107132], Worker [47892107418], Frontend CI [47892107245], memory safety [47892107343], Android [47892107197], backup rehearsal [47892107556], root CI [47892107397], Docker [47892107632], Installer [47892107221] and Desktop [47892107162]. At last observation, Web Alpha, Worker, Android, backup, Docker, Installer and root CI were queued/pending; Frontend CI and Desktop were in progress; staging [47892107070] was skipped. The exact D1 migration rehearsal was not triggered on this head because migration files were unchanged; the prior passing rehearsal is [47891403881]. No current-head pass is claimed until the applicable workflows complete.

## Implemented foundations

- Clean engineering branch is separate from PR #1. PR #2 currently has 55 commits and 132 changed files; full diff security review remains a pre-merge requirement.
- Rust lockfile security refresh passed [47822278016]; both Rust workspaces resolve patched `serde_json 1.0.157`.
- Google OIDC challenge/session foundation, signed P-256 device requests, replay protection, account scoping, browser sessions and device approval/rejection/revocation exist with Worker integration coverage.
- Browser chat UI and AES-256-GCM IndexedDB local chat history exist. Chat history is browser-profile local only; no server-side or cross-device conversation sync.
- Browser ECDH P-256 keys are separate from ECDSA signing keys. Browser and Android ECDH primitives, deterministic protocol fixture, key binding, envelope wrapping/unwrapping and recovery envelope crypto exist.
- AMK browser setup/recovery UI: local key generation, one-time user-held recovery key display, confirm-before-bootstrap, local encrypted AMK persistence, recovery by user secret, and receive/share envelopes with approved devices.
- Worker routes support AMK state/bootstrap, per-device envelope retrieval/distribution, recovery-envelope retrieval and approved-device ECDH public-key retrieval. Worker integration tests cover bootstrap, recovery envelope persistence, trusted-device distribution and rejection of untrusted recipients.
- AMK revocation invalidates the revoked device's key binding/envelope access, but a device that already copied an AMK can retain it. AMK rotation and memory re-encryption are therefore still required.
- Browser memory payload crypto supports AES-GCM with account/memory/key-version AAD, bounded approved-memory context construction, expiry filtering and exact-provider consent checks. Worker provider gate requires request consent plus owner-controlled policy-review and opt-in flags; disabled by default.

## Actual failure found and corrected

The Web Alpha workflow on predecessor head `8e9242a8f4567077ac28e281d98f2921535facb2` failed TypeScript build with:
- `TS18047`: nullable `client` at outbox flush in `setConnected`.
- `TS2341`: UI accessed private `NeoDeviceClient.accountId`.

Corrections on current code head `a87474a4837a61361fea49f5ca42adbec33fe001`:
- Capture `activeClient = client` and return if null before outbox sync.
- Expose read-only `accountScope` getter and use it in Browser Alpha encryption/decryption.
- Fresh Web Alpha CI for the corrected head is still queued; do not call it fixed/verified until that build passes.

Predecessor-head evidence:
- Worker `npm test`: 108 tests passed; Playwright install was still running and browser test stage had not completed at last check.
- Android unit tests passed; instrumentation remained in progress.
- Exact SQLite rehearsal and encrypted backup artifact rehearsal passed. The latter is a synthetic fixture, not owner-local real D1 restore.
- Docker, Desktop and root CI were cancelled; Installer was queued.
- Staging was skipped.

## Browser Alpha work in this session

Commits on the active branch:
- `a97c60a`: added user-authored memory capture form and local encryption.
- `39e7587`: added capture panel markup.
- `b259ee1`: added capture panel styling.
- `b3167d8`: updated Browser Alpha README.
- `1ab85d4`: added automatic encrypted outbox retry on reconnect/session resume and safer pending AMK cleanup.
- `ba4183d`: refreshed Browser Alpha README accuracy.
- `5afa227`: added local decryption of memory previews in the memory manager, including pending items before approval.
- `a6090f2`: styled memory previews.
- `f936ba2`: documented local memory preview.
- `aaeee07`: exposed a read-only public `accountScope` getter from `NeoDeviceClient`.
- `5507bf7`: updated the Browser Alpha UI to use the public account scope rather than accessing a private field.

User-facing memory capture flow:
1. Owner enters a fact and category in Browser Alpha.
2. Browser requires an initialized local AMK.
3. Browser encrypts the payload locally with AES-GCM; only ciphertext/nonce/key version are sent to Worker.
4. Worker stores a pending revision.
5. Memory manager decrypts previews locally for owner review using the locally held AMK; DOM output uses `textContent`.
6. Owner explicitly approves or rejects the record. Approved records are eligible for bounded memory context construction, but private-memory provider forwarding remains blocked unless policy review and exact-provider owner opt-in are enabled.

Offline writes are stored in the encrypted browser outbox and retried on reconnect or next session. This is manual user-authored memory capture, NOT automatic extraction from every chat turn.

## Current Browser Alpha limitations / blockers

1. Current-head CI for SHA `5507bf7...` is not yet available. TypeScript/build and Worker test evidence must be refreshed after the latest changes.
2. Real owner-side Google sign-in, session resume/logout and authenticated browser operation are not yet accepted.
3. Live AI chat is blocked until a provider is configured with reviewed positive pricing, strict spend/token limits and explicit activation. Current Browser Alpha README says provider credentials/prices/budgets are unset. Do not activate a provider or billing without owner approval.
4. Browser conversation history is encrypted but local to one browser profile; server-side conversation persistence and cross-device sync are not implemented.
5. Memory capture is manual. Automatic memory extraction/saving from chat turns is not implemented.
6. Memory manager now decrypts previews locally and supports approval/rejection/deletion. Provider-memory recall UI is not exposed; exact-provider policy review and owner opt-in flags remain disabled by default. Do not forward private memory to a provider until owner has reviewed and explicitly enabled the exact provider.
7. AMK rotation/re-encryption, stale-key invalidation for previously copied AMKs, Android parity and physical two-device acceptance remain incomplete.
8. Real two-independent-device acceptance is outstanding: pending enrollment, trusted approval, key-envelope share/receive, rejection, revocation and invalidation of an already-issued session.
9. Owner-local decrypt of the real backup with private AGE identity and isolated restore equivalence remains unverified.
10. Full line-by-line security review of all 132 changed PR files remains required before merge.
11. Local Ollama fallback, Qwen vision with explicit capture permission, hybrid voice, voice profiles and autonomous task execution remain later priorities.

## Next exact actions

1. Obtain fresh CI on the current latest PR head `a87474a...`. Prioritize NEO Web Alpha build, Worker (including AMK integration tests and browser persistence), memory safety and backup/migration rehearsals. The disposable staging and remote migration guards must remain fail-closed.
2. Fix any genuine current-head failures only; do not repeat the already-passing Rust dependency repair or the 22eb1f6 full CI checkpoint unless relevant code changes.
3. After CI passes, continue Browser Alpha by verifying local memory capture/list/decrypt/review end-to-end and real browser authentication. Keep private-memory provider forwarding disabled until exact-provider policy review and owner opt-in.
4. Then implement AMK rotation/re-encryption design and tests, without applying migration 0014 remotely.
5. Obtain owner-side real browser and two-device acceptance when ready.
6. Owner-local backup decrypt/restore is mandatory before requesting any remote D1 migration approval.

## Canonical file and PR

- This file is the single canonical continuation handover: `docs/NEO_ENGINEERING_HANDOVER.md`.
- PR #2: https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/pull/2
- PR #1 remains historical and untouched.
