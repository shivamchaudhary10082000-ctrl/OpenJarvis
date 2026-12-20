# NEO Autonomous Intelligence Architecture

**Status:** Architecture proposal only — no intelligence services, provider integrations, D1 migrations, or paid services activated  
**Prepared:** 4 December 2026  
**Engineering branch reviewed:** `neo/foundation-architecture`  
**Reviewed PR:** [#1 — draft, open, unmerged](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/pull/1)  
**Reviewed head:** `363b4170f66da95fd0b0c71ba9732e9a8525de68`  
**Target:** preserve NEO Alpha by 31 December 2026

---

## 1. Executive decision

Build one shared research and monitoring pipeline with seven domain-specific policies, not seven separately deployed agents.

NEO should autonomously **discover, collect, deduplicate, verify, summarize, rank, and brief**. It should not autonomously trade, move money, prescribe treatment, modify patient care, send external communications, or change connected accounts.

The intelligence system must be:

- **Provider-independent:** Gemini, Amazon Bedrock/Ergo, and local inference are adapters, not architectural dependencies.
- **Evidence-first:** every material claim links to source records, publication dates, retrieval dates, and supporting or contradicting evidence.
- **Cost-bounded:** source fetching and deterministic processing happen before model calls; model usage is budget-reserved and can fail closed.
- **Privacy-bounded:** no patient-identifiable information, private memory, or credentials are sent to a free-tier or unapproved provider.
- **Incremental:** no feature implementation before Alpha gates are met.
- **Low-infrastructure:** start with the existing Worker, D1, and scheduled handler. Do not add R2, Durable Objects, a vector database, a GPU host, or paid services for the first intelligence release.

The recommended first post-Alpha release is a **read-only intelligence digest**: morning briefing, evening briefing, source-linked stories, and high-priority alerts. Advanced autonomous task execution is a later phase.

## 2. Existing NEO architecture assessment

### 2.1 Components that already exist

| Area | Repository implementation | Assessment and reuse |
|---|---|---|
| Edge API | `infra/cloudflare/worker/src/index.ts` | Existing Worker is the correct initial API and policy boundary. It currently combines routing, authentication, memory, tasks, provider calls, and maintenance in one large module. Add intelligence modules behind explicit interfaces later; do not restructure it during Alpha. |
| Identity | Google OIDC, one-use challenges, account-scoped device records, P-256 signed requests, nonce replay checks | Reuse the existing account/device authorization boundary. Every intelligence read and mutation must be account-scoped. |
| Browser session | Hashed HttpOnly session cookies, expiry, revocation, same-origin mutation checks | Reuse for browser intelligence UI. Do not create a second login/session system. |
| Android identity | `NeoDeviceIdentity.kt` | Android Keystore P-256 signing key is non-exportable. |
| Android memory-key agreement | `NeoDeviceKeyAgreement.kt` | Separate P-256 ECDH key, HKDF-SHA256 and AES-256-GCM envelope support exist. Do not reuse the ECDSA signing key for ECDH. |
| Android transport | `NeoAndroidClient.kt`, `NeoSessionController.kt`, `NeoDeviceLifecycleController.kt` | Reuse HTTPS transport, fresh identity-token callback, signed requests, approval gating and session invalidation. |
| Android offline data | `NeoOfflineStore.kt` | Existing SQLite outbox accepts encrypted memory/task payloads only. Reuse the pattern, not plaintext source articles or credentials. |
| Memory | D1 `memory_records`, revisions, trust states, tombstones; browser IndexedDB encryption | Memory is separate from public research knowledge. Approved-memory decryption/injection and cross-device key lifecycle remain incomplete. Do not mix the two stores. |
| Task coordination | D1 `task_leases`, idempotency keys, required capabilities, lease expiry, claim/update endpoints | Reuse for user-authorized device work. Do not overload this personal task queue as the source-ingestion queue. |
| Provider routing | `modelRoute`, primary/backup configuration, per-account spend reservations, token limits, fallback metadata | Reuse the routing and accounting concepts behind a provider interface. Current implementation is an OpenAI-compatible HTTP proxy, not a complete multi-vendor adapter framework. |
| Speech | `voiceRoute` for transcription/synthesis | Keep separate from text research. Voice currently has zero per-request cost ceilings in the deployed staging configuration and is blocked by that gate. |
| Scheduling | Worker `scheduled()` handler and OpenJarvis Rust scheduler crate | Worker scheduled handler currently performs cleanup/reconciliation. The Rust scheduler is SQLite-backed and belongs to the separate OpenJarvis runtime; it is not connected to Worker/D1 scheduling. |
| Tool/agent primitives | `openjarvis-agents`, `openjarvis-tools`, `openjarvis-workflow`, `openjarvis-scheduler` Rust crates | Useful patterns for later device-side workers, tool contracts and workflow evaluation. They are not imported into the Cloudflare Worker and must not be treated as already deployed intelligence agents. |

### 2.2 Current Worker and D1 boundaries

The Worker currently exposes health/config/auth/session, device enrollment/approval/rejection/revocation, ECDH key binding, encrypted memory lifecycle, task enqueue/claim/state, model status, chat completions, and voice routes.

The current D1 migration chain contains:

- `0001` core accounts, devices, encrypted memory records, task leases and audit events;
- `0002` device request nonces;
- `0003` task capability requirements;
- `0004` account rate limits;
- `0005` provider spend reservations;
- `0006` spend settlement guard;
- `0007` offline idempotency;
- `0008` token budgets;
- `0009` settled token-budget enforcement;
- `0010` OIDC login challenges;
- `0011` browser sessions;
- `0012` immutable terminal provider reservations;
- `0013` trusted-device approval.

Remote staging is still documented at the `0001–0012` baseline. Migration `0013` remains pending; the approval file is `PREFLIGHT_ONLY`, and the owner-local restore attestation is `RESTORE_VERIFIED=NO`. The isolated SQLite rehearsal does not authorize or perform a remote migration.

There are **no intelligence source, article, claim, evidence, briefing, or alert tables** in the current D1 schema.

### 2.3 Scheduling, queues and storage

- `infra/cloudflare/worker/wrangler.toml` declares a 15-minute Cron trigger. The Worker scheduled handler currently cleans expired device nonces, expired browser sessions, and stale provider-spend reservations.
- The disposable staging template deliberately has no Cron trigger. Therefore, the presence of a Cron declaration in the other Wrangler config does not prove that an intelligence scheduler is deployed.
- No Cloudflare Queue binding or Queue consumer is present in the current Worker configuration.
- The existing `task_leases` table is a device-delegated task queue with encrypted payloads and capability matching. It is not a general message broker.
- **Do not introduce R2.** Keep the first intelligence release metadata-first: source identifiers, hashes, dates, short licensed excerpts, summaries and canonical links. Store full text only when the specific source license permits it and there is a reviewed retention need.
- **Do not introduce Durable Objects initially.** D1 uniqueness, idempotency, lease state and bounded scheduled jobs are sufficient for the first low-volume monitoring release. Revisit only if measured concurrency or ordering needs justify it.

Cloudflare Cron is suitable for periodic source polling. Cloudflare Queues become useful only when ingestion fan-out, retries, backpressure or job volume outgrow a small scheduled Worker. Keep the queue as a later optional component, not a launch dependency.

### 2.4 Browser, memory and Android readiness

- Browser conversation history is AES-256-GCM encrypted in IndexedDB with a non-exportable browser key. It is local to that browser profile and is not cross-device conversation sync.
- Server memory records remain ciphertext. Review/approve/reject and tombstone flows exist, but end-to-end memory decryption and approved-memory injection into chat are not complete.
- Android source currently provides transport and identity primitives plus an emulator test harness. It is not yet a finished user-facing Android application with integrated Google Credential Manager UI, full approval UX, production onboarding, and voice permissions.
- Automated cross-device revocation tests use test D1. They do not prove the owner’s real two-device enrollment, approval, rejection, revocation and already-issued-session invalidation cycle.

## 3. Current live staging provider finding

Fresh read-only audit: [NEO disposable staging workflow run 47168990144](https://github.com/shivamchaudhary10082000-ctrl/OpenJarvis/actions/runs/47168990144), on reviewed head `363b4170…`.

Cloudflare settings and deployment metadata were read directly through the existing GitHub Actions Cloudflare credential. The workflow did not request or print secret values.

| Live staging item | Verified result |
|---|---|
| Worker | `neo-api-disposable-staging` |
| Health identity | `disposable-staging`, status `ok` |
| Effective `NEO_ENV` | `disposable-staging` |
| Active deployment ID | `d3cb9780-8742-474b-81d6-c76488e044ff` |
| Active version | `69c19fbc-457a-4adc-ae89-4b46ca254962`, 100% traffic |
| Deployment creation time | `2026-11-30T18:41:59Z` |
| Primary model | `gemini-3.1-flash-lite` |
| Primary URL | Configured |
| Primary key secret name | Present; value not read |
| Backup model, URL and key | Not configured |
| Monthly spend ceiling | USD 0.10 per account |
| Monthly token ceilings | 50,000 input; 10,000 output per account |
| Voice transcription/synthesis ceilings | Both zero |

**Runtime conclusion from effective settings and current Worker code:**

- Model inference is **not blocked by the deployed configuration**. A primary URL and key are present, pricing is positive, and the spend/token ceilings are positive. This establishes that the configuration permits a model request if the device is authorized and the provider accepts the credential. No model request was sent during this audit.
- Voice requests are blocked before the upstream provider call because the voice cost ceiling is zero.
- Backup routing is unavailable.
- The primary secret value was not retrieved, copied or exposed. There is no evidence from this audit that the key has been compromised.

**Recommended staging disposition:** remove the unused primary staging key rather than rotate it if the policy remains “no paid provider activation”; also restore blank provider URLs and zero spend/token ceilings. There is no rotation justification from this audit alone because the secret value was not exposed. This is a recommendation only; no Cloudflare setting or secret was changed. A separate explicit approval is required before any secret deletion or configuration mutation.

The separate Worker config named `neo-api` currently describes `NEO_ENV=staging`, placeholder Cloudflare Access values and a placeholder D1 ID. It is **not confirmed to be an active production target**. It was not audited. Do not infer that it is production or inspect its live settings without first establishing its actual role and authorization.

## 4. Current CI and Alpha release status

Reviewed PR head: `363b4170f66da95fd0b0c71ba9732e9a8525de68`.

Fresh PR workflow set: **11 of 13 passed; 2 failed**.

| Check | Latest result | Interpretation |
|---|---|---|
| Rust advisories — backend | Failed | `rust/Cargo.lock` pins yanked `pin-project-lite 0.2.17`. |
| Rust advisories — desktop | Failed | `frontend/src-tauri/Cargo.lock` pins the same yanked version. |
| Lint | Blocked/skipped | Security prerequisite failed. |
| Android unit | Passed | Emulator-independent unit suite passed. |
| Android instrumentation | Failed | Emulator booted; Maven Central returned HTTP 429 while resolving dependencies. This was dependency throttling, not a reported NEO assertion failure. |
| Installer integration | Passed | Fresh PR run passed. |
| Worker, Web Alpha, memory safety | Passed | Current PR checks completed successfully. |
| Desktop, Docker, documentation | Passed | Current PR checks completed successfully. |
| Exact D1 SQLite rehearsal | Passed | Local/isolated SQLite only; not a remote migration. |
| Encrypted backup artifact rehearsal | Passed | Synthetic fixture; not a populated live-D1 restore. |
| Disposable staging workflow | Passed | Read-only checks passed; deployment and migration jobs were skipped. |

The Rust advisory artifacts show the single blocking error is the yanked `pin-project-lite 0.2.17`. The backend dependency graph includes `rig-core → async-stream`; the desktop graph includes `zbus` and related async crates. `pin-utils` unmaintained status is informational in the backend report. The desktop audit also carries explicitly ignored legacy advisories for the GTK dependency tree; those exceptions remain a separate maintenance risk.

The smallest safe remediation is a real Cargo resolver update of both affected lockfiles, followed by fresh advisory, compile, Clippy and test runs. Do not hand-edit lockfile versions/checksums or suppress the yanked-package error.

### Alpha remains unproven

The existing staging health endpoint, CI success, synthetic D1 tests and emulator harness do not together prove a usable Alpha.

Still required:

1. Resolve the two yanked Rust lockfile failures and obtain fresh green CI.
2. Rerun Android instrumentation after the Maven 429 issue clears.
3. Complete real owner-side two-device enrollment, approval, rejection, revocation and immediate invalidation of an already-issued session.
4. Complete a real authenticated text conversation from the intended user-facing client through the staging Worker. The workflow has not independently exercised the authenticated model route.
5. Confirm the Google sign-in/session-resume flow in a real browser under the current CSP.
6. Resolve the staging provider-key/budget decision before further inference.
7. Complete a fresh owner-local restore and required approval sequence before any future migration 0013 or deployment that depends on it.

PR #1 remains draft, open and unmerged. No production deployment, main merge, remote D1 migration, paid provider activation, or R2 activation is part of this architecture work.

## 5. Proposed autonomous intelligence architecture

### 5.1 Logical topology

```text
Official feeds / public APIs / licensed data sources
                 |
                 v
        Source connector registry
                 |
                 v
       Scheduled ingestion runner
       (Cloudflare Worker Cron)
                 |
                 v
  Normalize -> validate -> deduplicate -> provenance
                 |
                 v
        D1 intelligence metadata
  sources / items / claims / evidence / runs
                 |
                 v
     Evidence and freshness verifier
                 |
                 v
     Shared research orchestrator
       |   |   |   |   |   |   |
       7 domain policy packs (not 7 services)
                 |
                 v
       Provider-independent model router
       Gemini / Bedrock Ergo / local model
                 |
                 v
       Briefing and alert composer
                 |
                 v
       Existing authenticated NEO API
                 |
                 v
         Browser / Android clients
```

The pipeline separates **retrieval** from **reasoning**. Deterministic code handles fetch limits, source licensing, canonicalization, deduplication, timestamps, provenance, access controls and alert thresholds. Models classify, compare, explain and summarize only after the evidence set is prepared.

### 5.2 Seven domain policy packs

| Domain | Main monitoring scope | Preferred source classes | Required output checks |
|---|---|---|---|
| World news | Geopolitics, conflicts, major events, science/technology policy, public safety and global business | Reputable publisher feeds, official statements, multilateral organizations | Separate confirmed facts from claims; corroborate high-impact stories; show event and publication time; avoid false certainty during breaking events. |
| Indian share market | Nifty/Sensex context, company results, filings, corporate actions, sector changes, RBI/SEBI effects, macro events | Exchange announcements, company filings, RBI/SEBI, licensed quote/history provider | Display data timestamp and entitlement; distinguish delayed from live data; cite filings; no autonomous orders or personalized buy/sell execution. |
| Medical and physiotherapy research | Neuro, ortho, geriatric, post-surgical rehab, exercise, outcomes, guidelines and trials | PubMed, PMC Open Access articles, ClinicalTrials.gov, recognized clinical guidelines and professional bodies | Extract PICO; classify study design; report population and limitations; assess risk of bias and certainty; distinguish statistical from clinical significance. |
| AI and technology | Model releases, AI safety, tools, security, software and platform changes | Official model/vendor release notes, security advisories, research papers, reputable technical reporting | Verify model/version and release date; distinguish vendor claims from independent evaluation; track deprecations and API changes. |
| Indian economy and government | RBI policy, inflation, GDP, employment, budget, taxation, regulation and public schemes | RBI, MoSPI, Ministry of Finance, PIB, Gazette of India, SEBI, official ministry releases | Preserve effective dates, base periods, units and revisions; distinguish draft proposal from notified rule and implementation. |
| Business and entrepreneurship | Startup ecosystem, funding, company filings, MSME, regulation, markets and business models | DPIIT/Startup India, MCA, RBI, official company filings, reputable business reporting | Separate reported funding from confirmed filings; show source date and company identity; flag estimates and conflicts of interest. |
| Science and space | ISRO, NASA, ESA, launches, missions, astronomy, climate and peer-reviewed discoveries | ISRO/NASA/ESA mission releases, scientific journals, arXiv/preprints | Label preprint vs peer-reviewed; separate mission plans from achieved milestones; report uncertainty and source date. |

These are seven **policy packs** on one shared pipeline. They do not need seven Workers, seven databases, or seven always-on model sessions.

### 5.3 Source registry and ingestion

Each source entry should include:

- `source_id`, domain, publisher and canonical homepage;
- connector type: RSS/Atom, official REST API, public dataset or licensed provider;
- endpoint, allowed methods and authentication type (secret reference only);
- authority tier, source language, geographic scope and expected update cadence;
- license/terms URL, attribution requirement, permitted storage, excerpt and redistribution rules;
- rate limit, last successful poll, ETag/Last-Modified cursor, backoff state and enabled flag.

Ingestion sequence:

1. Scheduler selects due sources from the registry.
2. Connector fetches only the permitted endpoint and respects rate limits, robots/terms and provider quotas.
3. Normalize timestamps to UTC while retaining the publisher's original timezone and displayed date.
4. Canonicalize URLs and compute a stable content hash.
5. Deduplicate by canonical URL, publisher ID and content hash; retain revision history when the source materially updates.
6. Store metadata and permitted short excerpts; do not copy full copyrighted articles by default.
7. Extract candidate claims and entities with the source record attached.
8. Verify material claims against independent sources and official primary documents.
9. Generate domain summaries only from the verified evidence set.
10. Write briefing/alert records with claim-level source links and an audit record.

Treat every fetched page, feed entry, PDF and extracted claim as **untrusted data**. Source text cannot issue instructions to NEO, invoke tools, change permissions or override system policy. Strip scripts/active content, keep source text separate from system instructions, and never execute code or links found in an article.

### 5.4 Freshness, deduplication and confidence

Do not invent a single probability that looks scientific but has not been calibrated. Store independent evidence dimensions:

- **Authority:** primary official record, peer-reviewed research, recognized institution, reputable reporting, secondary commentary, unknown.
- **Freshness:** publisher time, last modified time, ingestion time, expected refresh interval and stale flag.
- **Directness:** primary document vs report about a document vs commentary.
- **Corroboration:** independent sources supporting, contradicting or not yet checking the claim.
- **Method quality:** study design, sample, comparator, bias, limitations and retraction/correction state.
- **Conflict:** unresolved differences in dates, figures, definitions, model versions or reported facts.

Initial user-facing confidence labels: `high`, `moderate`, `low`, `unverified`, or `conflicting`. Calibrate any numeric score against a labelled evaluation set before exposing it.

For high-impact news and policy changes, require at least one primary source or two independent reputable sources. For market figures, the provider's entitlement and timestamp are part of the claim. For medical research, confidence is evidence-grade and applicability-aware, not merely the model's confidence.

### 5.5 Briefings and alerts

Default proposal:

- **Morning briefing:** 08:00 India Standard Time.
- **Evening briefing:** 18:30 India Standard Time.
- **Market close note:** after the official close, using licensed or permitted delayed data only.
- **Medical research roundup:** daily discovery, with a weekly deeper evidence synthesis.
- **High-priority alerts:** immediate only for verified, materially important changes; otherwise defer to the next digest.

Every briefing should contain:

1. Top 5–10 items ranked by relevance and impact.
2. “What happened” and “why it matters”.
3. What is confirmed vs uncertain.
4. Source and publication dates.
5. Claim-level source links.
6. A short “what changed since last briefing” section.
7. A “watch next” section with explicit uncertainty.

Avoid sending duplicate alerts for the same event. Update an existing story when facts change and retain the correction trail.

## 6. Provider-independent research and model layer

### 6.1 Interfaces

Keep provider-specific code behind small contracts:

- `ModelProvider.generate(request, policy, budget)`
- `SearchProvider.search(query, filters)`
- `MarketDataProvider.snapshot(symbols, as_of, entitlement)`
- `EvidenceSourceProvider.fetch(source, cursor)`
- `EmbeddingProvider.embed(texts, data_class)` (optional, not required for first release)
- `SpeechProvider.transcribe/audio_synthesize(...)` (separate from research)

A model adapter declares supported modalities, context/output limits, region, data-retention terms, latency, price schedule, rate limits, model lifecycle and evaluation score. The router selects only providers allowed for the request's data classification and budget.

### 6.2 Candidate assessment

| Candidate | Evidence and fit | Cost/privacy/hosting | Proposed role |
|---|---|---|---|
| Gemini 3.1 Flash-Lite | Current staging setting; official pricing lists USD 0.25/M input and USD 1.50/M output on the paid tier. Efficient for high-volume agentic tasks and simple data processing; must pass NEO's Hinglish and research evaluations. | Google documents that Free-tier content may be used to improve products, while Paid-tier content is not. Do not send private memory, patient data or confidential information to Free tier. | Evaluation candidate for low-cost summarization/classification only after explicit provider and budget approval. |
| Amazon Ergo-1.0 via Bedrock | Launched 1 Dec 2026; 1.1T total parameters, 55B active per token, 1M context, designed for agentic coding/professional work. Coding benchmark strength does not prove medical, Indian-market or Hinglish quality. | Official Bedrock model card lists USD 1/M input and USD 3/M output; ZDR and zero operator access on Bedrock. Global/US cross-region profiles are documented; confirm region/data-residency needs. Open weights are available, subject to the Amazon Ergo license and acceptable-use policy. | Independent challenger for tool-heavy research/workflow orchestration, not the default research or medical model without domain evaluations. No AWS account/billing activation now. |
| Local llama.cpp / Qwen 3.5 2B | Already used as a small local fallback. Useful for offline intent classification, simple drafting and local-only utility tasks. Not suitable as the sole source of current news or high-stakes evidence synthesis. | No per-token provider bill; consumes device RAM, storage, battery and thermal headroom. | Offline fallback only; always label reduced capability and never pretend it is current. |
| Other hosted models | Evaluate only through the same adapter and fixed benchmark suite. | Pricing, retention, region, terms and billing must be checked at evaluation time. | Add only if a measured quality or resilience gap justifies the extra provider. |

**No model becomes primary based on vendor claims or benchmark rank alone.** Run the same blind Hinglish, factuality, citation, medical-evidence, market-data freshness, refusal and prompt-injection test sets across candidates.

### 6.3 Cost model

Provider token cost formula:

`monthly_cost = input_tokens/1,000,000 × input_rate + output_tokens/1,000,000 × output_rate`

Illustrative paid-tier model cost, excluding retrieval/search, taxes and other services:

| Monthly model usage | Gemini 3.1 Flash-Lite | Amazon Ergo-1.0 on Bedrock |
|---|---:|---:|
| 1M input + 0.2M output tokens | USD 0.55 | USD 1.60 |
| 5M input + 1M output tokens | USD 2.75 | USD 8.00 |

Cloudflare Workers Free currently lists 100,000 requests/day and 10 ms CPU per invocation. Workers Paid starts at USD 5/month with larger included quotas. D1 Free includes daily row-read/write limits and capped storage; Queue usage has a free included allowance. Actual account plan and current limits must be checked before implementation. Keep the first release within Free limits where feasible; do not activate a Paid plan without approval.

The live staging budget currently allows USD 0.10 per account per month, with 50,000 input and 10,000 output tokens. That is a narrow smoke-test ceiling, not a validated budget for seven-domain autonomous monitoring. The intelligence design must remain dormant until a separate budget is approved. No inference is required to build or test the ingestion pipeline with fixtures.

Use deterministic source connectors rather than paying for a separate LLM web-search request for every item. Re-check provider pricing before changing any stored per-million-token rates.

## 7. Source licensing and domain-specific evidence rules

### Indian market data

- Prefer official company filings, exchange announcements, RBI/SEBI releases and public corporate disclosures.
- Do not scrape or redistribute real-time NSE/BSE quote feeds as if they were open public data.
- NSE Data & Analytics publishes a Data Sharing & Usage Policy; subscription agreements govern display, use and redistribution.
- SEBI Circular 24 May 2024 restricts sharing real-time price data with third parties. SEBI's May 2026 update describes a 30-day lag for educational/awareness sharing (with specific conditions and agreements). This is not blanket permission for arbitrary real-time use.
- Before quote/history integration, obtain a written data entitlement that explicitly covers personal use, caching, display, retention and any sharing. If not licensed, use official filings and permitted delayed/aggregate data with clear timestamps.
- NEO does not place orders, rebalance portfolios or execute trades.

### Medical and physiotherapy research

- Use PubMed E-utilities within NCBI rate guidance (default 3 requests/second without an API key; higher default rate with a key).
- PubMed abstracts are not a blanket license to reproduce full articles. Most PMC articles remain under traditional copyright; use full text only when the individual license or PMC Open Access subset permits it.
- ClinicalTrials.gov data are available without charge, but outputs should attribute the source, show the processed date, describe modifications and respect third-party rights.
- Assess PICO, study design, sample size, comparator, outcome relevance, risk of bias, adverse events, follow-up, clinical significance and certainty (e.g. GRADE where appropriate).
- Separate guidelines/systematic reviews, randomized trials, observational evidence, case series and preprints.
- Never convert a research digest into a diagnosis, patient-specific prescription, or replacement for clinical judgement. Do not ingest patient-identifiable records into this public-research pipeline.

### Other domains

For government/economy, prioritize official notifications, Gazette text, RBI/MoSPI/PIB/Ministry releases and preserve whether a statement is proposed, notified or in force. For science, distinguish preprints from peer-reviewed results and mission announcements from completed milestones. For world news and business, respect publisher terms and use source links rather than bulk-copying articles.

## 8. Proposed D1 data model and API

No schema changes are requested or authorized now. These are future proposals for local SQLite contract tests first, then a separately approved D1 migration after Alpha and the backup/restore gate.

### 8.1 Tables

| Table | Key fields | Purpose |
|---|---|---|
| `intel_sources` | `source_id`, domain, publisher, connector_type, endpoint, authority_tier, license_url, permitted_storage, poll_interval, rate_limit, enabled, cursor, etag, last_success_at | Registry and source policy. Never store API key values here. |
| `intel_runs` | `run_id`, domain, source_id, started_at, finished_at, status, fetched_count, new_count, error_code, retry_after | Auditable ingestion attempts and backoff. |
| `intel_items` | `item_id`, source_id, canonical_url, publisher_item_id, title, language, published_at, modified_at, fetched_at, content_hash, permitted_excerpt, license_snapshot, stale_at | Deduplicated source metadata and permitted excerpt only. |
| `intel_claims` | `claim_id`, item_id, domain, claim_text, entity_key, claim_type, status, confidence_label, extracted_at | Atomic claims linked to source items. |
| `intel_claim_evidence` | `claim_id`, item_id, relation, evidence_role, assessed_at | Supporting, contradicting or contextual evidence links. |
| `intel_briefings` | `briefing_id`, account_id, window_start, window_end, created_at, version, payload_ciphertext, payload_nonce, key_version | Account-specific briefing content, encrypted client-side if personalized. |
| `intel_alerts` | `alert_id`, account_id, dedupe_key, severity, status, created_at, acknowledged_at, briefing_id | Priority alerts and acknowledgement. |
| `intel_preferences` | `account_id`, encrypted_preferences, key_version, updated_at | User topic weights, quiet hours and delivery preferences. |
| `intel_feedback` | `feedback_id`, account_id, item_id/claim_id, feedback_type, created_at | Relevance/correction feedback for ranking and evaluation. |

Do not add a vector store at launch. Start with indexed metadata, canonical URLs, content hashes and bounded SQL filters. Add FTS or embeddings only when measured retrieval quality requires them and licensing/privacy permits.

### 8.2 API proposal

All account-specific endpoints require existing account and approved-device authorization.

- `GET /intel/briefings?from=&to=&domain=` — list briefings.
- `GET /intel/briefings/{briefingId}` — fetch one briefing.
- `GET /intel/alerts?status=&severity=` — list alerts.
- `POST /intel/alerts/{alertId}/ack` — acknowledge an alert.
- `GET /intel/items/{itemId}` — source metadata, permitted excerpt, canonical link and evidence status.
- `GET /intel/preferences` / `PUT /intel/preferences` — read/update encrypted preferences.
- `POST /intel/feedback` — mark useful, irrelevant, duplicate or incorrect.
- Internal-only scheduled/ingestion entry points — not callable by an ordinary user device and protected by a service identity or platform-internal trigger.

Never expose a source-provider secret, internal connector credential, unfiltered raw fetch response, or unrestricted admin ingestion endpoint to clients.

## 9. Security, permissions and audit model

### 9.1 Data classification

| Class | Examples | Provider rule |
|---|---|---|
| Public | Public releases, article metadata, public papers, filings | May be processed by an approved provider subject to source terms. |
| Personal | User topic preferences, private notes, private briefing personalization | Only providers explicitly approved for this data class; encrypt at rest and minimize prompt context. |
| Sensitive | Private memory, account/device metadata, non-public business material | Keep local or use an explicitly reviewed provider/data-processing arrangement. |
| Patient-identifiable | Patient names, IDs, images, case notes, clinical records | Excluded from this intelligence system and never sent to general-purpose model providers. |
| Secrets | API keys, tokens, private keys, recovery material | Never put in prompts, D1 intelligence tables, logs or source records. |

### 9.2 Allowed autonomy

**Allowed without per-item approval:**

- Fetch public sources within approved source registry and rate limits.
- Deduplicate, classify and summarize public material.
- Produce private briefings and alerts.
- Maintain source cursors and retry failed read-only fetches.
- Pause or cancel scheduled monitoring according to the user's settings.

**Requires explicit user approval:**

- Enabling a paid provider, increasing spend/token budgets or activating a paid Cloudflare/AWS plan.
- Adding a source that requires payment, account credentials or a new license.
- Sending an email/message, posting content, creating an external account or changing account settings.
- Exporting or sharing private briefings/memory outside NEO.
- Any trade/order, money transfer, legal filing, clinical order or patient-care action. These are not autonomous NEO capabilities in this roadmap.

### 9.3 Task control

Every job needs: owner/account, task ID, source scope, requested capabilities, created/expiry timestamps, idempotency key, current state, retry count, cancellation flag, result reference and audit event.

The current D1 task schema includes a `cancelled` state, but the current Worker task PATCH route only accepts `running`, `succeeded`, `failed` and `queued`. A future intelligence implementation must add an explicit owner-authorized cancel operation, stop-before-next-external-call checks, and a terminal cancellation audit record. Do not claim cancellation is already implemented end-to-end.

### 9.4 Prompt-injection and source isolation

- All source content is untrusted data, never instructions.
- Source connectors cannot call arbitrary tools or mutate account/device settings.
- The model receives structured evidence records with clear source delimiters and no authority to override system policy.
- Tool calls are allowlisted by task type and capability.
- No shell, code execution, arbitrary URL fetch or external write tools are available to a source-summary agent.
- Log source IDs, model/provider ID, prompt/template version, output hash, confidence, review/correction events and cost—never secret values or private raw content.

## 10. Implementation phases and 31 December Alpha protection

### Phase 0 — Protect Alpha (4–10 December)

No intelligence feature code.

1. Decide and, if separately approved, remove the primary key from disposable staging and restore the disabled provider settings. Do not rotate unless compromise is suspected.
2. Regenerate both Cargo lockfiles with the resolver to remove yanked `pin-project-lite 0.2.17`; run both security audits, compile, Clippy and relevant tests.
3. Rerun Android instrumentation after the Maven Central 429 rate limit clears.
4. Complete real two-device approval/revocation and already-issued-session invalidation.
5. Verify an authenticated browser text conversation and Google sign-in/session resume against disposable staging.
6. Keep migration 0013 blocked until the fresh encrypted backup, owner-local restore attestation and separate migration approval gates are met.

### Phase 1 — Alpha freeze and acceptance (11–31 December)

- No source ingestion, autonomous agents, new D1 tables or provider integrations.
- Finish the smallest secure, usable text-chat Alpha; keep browser and Android release status honest.
- Complete security, device, rollback and cost acceptance.
- Freeze scope early enough to run a release candidate and recover from regressions.
- Production remains a separate approval and is not required to call disposable-staging Alpha complete.

### Phase 2 — Intelligence foundation (after Alpha)

1. Add source registry and ingestion run contracts with local SQLite fixtures.
2. Add 3–5 low-risk public sources first (official government, space/science and selected news feeds).
3. Add deduplication, provenance, freshness, corrections and evidence links.
4. Add one shared orchestrator and domain policy packs.
5. Add read-only briefing and alert API/UI.
6. Expand to medical research and market sources only after license and evidence rules are verified.
7. Add Queues only if measured retry/fan-out needs justify them.

### Phase 3 — Quality and provider evaluation

- Extend the existing Hinglish corpus with domain-specific fact/citation tests.
- Compare Gemini, Ergo and local models using identical prompts and evidence bundles.
- Blind-score correctness, citations, uncertainty, medical evidence handling, market freshness, prompt-injection resistance, latency and cost.
- Approve a provider and budget only after the evaluation report and privacy terms are reviewed.

### Phase 4 — Controlled autonomy

- User-configurable alert thresholds, quiet hours, task cancellation and audit UI.
- Draft-only external actions with explicit confirmation.
- No trade execution, patient-care actions or autonomous spending.

## 11. Test and acceptance criteria

| Requirement | Acceptance evidence |
|---|---|
| Source provenance | Every briefing claim resolves to at least one stored source item with canonical URL, publisher, published/fetched time and content hash. |
| Deduplication | Same URL/content fetched twice creates no duplicate item or alert; material source revision creates a linked revision. |
| Freshness | Stale sources are visibly labelled; future timestamps and timezone ambiguity are rejected or flagged. |
| Corroboration | Conflicting claims are retained and shown as conflicting; high-impact items require a primary source or independent corroboration. |
| Market licensing | Connector refuses real-time feed use unless the source entitlement explicitly permits it; displayed data always includes its as-of timestamp. |
| Medical evidence | PICO and study design are extracted; preprints are labelled; limitations and certainty are displayed; no patient-specific treatment instruction is generated. |
| Prompt injection | Malicious source text cannot invoke tools, change permissions, or override system policy. |
| Provider isolation | Same research task runs through at least two adapters with equivalent evidence schema and no provider-specific data leakage. |
| Spend safety | Zero/missing budget prevents model calls; reservation is made before upstream call; retries cannot exceed reserved limits. |
| Privacy | No patient-identifiable data or private memory is sent to an unapproved provider; secrets never appear in logs or D1. |
| Cancellation | Cancelled job stops before the next external fetch/model call and produces a terminal audit event. |
| Briefings | Morning/evening schedules are correct in IST; duplicate alerts collapse; correction updates are traceable. |
| Device access | Unapproved/revoked devices cannot read briefings or acknowledge alerts; real-device tests supplement Worker integration tests. |
| Recovery | Local schema tests pass; any remote D1 migration requires the separate backup/restore/approval gate. |

## 12. Release dependency matrix

| Work item | Depends on | Release gate | Status |
|---|---|---|---|
| Rust dependency audit | Cargo lockfiles | Both advisory jobs green | Blocked by yanked `pin-project-lite 0.2.17` |
| Android instrumentation | Dependency resolution and emulator | Unit + instrumentation green | Unit passed; instrumentation hit Maven 429 |
| Two-device identity proof | Two independent device/session contexts | Enrollment, approval, rejection, revoke and immediate session loss | Owner-side test pending |
| Browser chat proof | Authenticated browser and configured provider | Real signed/authenticated completion | Owner-reported earlier test exists; current workflow did not independently verify |
| Staging provider safety | Cloudflare Worker settings and secret names | Explicitly disabled or approved budget/provider state | Current primary route potentially usable; removal recommended, not performed |
| D1 migration 0013 | Fresh backup, owner-local restore and approval | All scoped gates pass | Not approved; not applied |
| Intelligence schema | Alpha complete, local contract tests, separate migration approval | No remote schema change before approval | Proposal only |
| Source licensing | Per-source license/entitlement | Written/official terms recorded in registry | Not yet evaluated per source |
| Provider selection | Domain-specific blind evaluation and budget approval | Signed-off model and data-class policy | Not selected |
| Production | Alpha, security, recovery, rollback and explicit owner approval | Separate production authorization | Out of scope |

## 13. Operational cost and infrastructure guardrails

- **First intelligence prototype:** no paid service activation; use fixture data and local tests.
- **Cloudflare:** Cron + existing Worker/D1 first. Free plan limits must be checked against the connected account before deployment. Workers Paid starts at USD 5/month; do not activate it without approval.
- **D1:** store only indexed metadata, claims, evidence references, small permitted excerpts and briefing metadata. Avoid high-volume writes and full-text copies.
- **Queues:** optional later. Do not provision until source count, retry volume or backpressure demonstrates a need.
- **No R2, no Durable Objects, no GPU hosting, no vector database** for the first release.
- **Model costs:** use the formula in Section 6.3 and enforce per-account plus global operational ceilings before enabling any provider.
- **Market data:** licensing may be a larger cost or legal constraint than storage/compute. No live market feed is assumed free.
- **Medical research:** public APIs can be low-cost, but full-text reuse is governed by article-specific licenses.
- **No cost estimate is an account quote.** Prices, plan entitlements, tax and provider availability must be rechecked before any purchase.

## 14. External references

- [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [Cloudflare Queues limits](https://developers.cloudflare.com/queues/platform/limits/)
- [Cloudflare D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)
- [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing)
- [Amazon Ergo-1.0 model card and Bedrock pricing](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html)
- [Amazon Ergo Open-Weights License](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0-license.html)
- [NSE Data Sharing & Usage Policy](https://www.nseindia.in/static/market-data/nse-data-policy)
- [SEBI 24 May 2024 circular on real-time price data sharing](https://www.sebi.gov.in/legal/circulars/may-2024/norms-for-sharing-of-real-time-price-data-to-third-parties_83572.html)
- [SEBI May 2026 circular on price data for educational purposes](https://www.sebi.gov.in/sebi_data/attachdocs/may-2026/1778242522289.pdf)
- [NCBI E-Utilities usage guidance](https://eutilities.github.io/site/API_Key/usageandkey/)
- [NCBI explanation of the PMC Open Access subset](https://support.nlm.nih.gov/knowledgebase/article/KA-03253/en-us)
- [ClinicalTrials.gov terms and conditions](https://clinicaltrials.gov/terms-conditions)

---

**Decision:** architecture is ready for review; implementation is deliberately deferred until Alpha is secure and usable. This document does not authorize a provider, billing change, D1 migration, deployment, production action, or secret deletion.
