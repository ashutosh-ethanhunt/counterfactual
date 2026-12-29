# ADR 0003: Explainable Evidence-Grounded Decision Copilot & Optional Local Model Boundary

- **Status:** Accepted (Phase 6)
- **Date:** 2026-12-28
- **Supersedes:** None (extends ADR 0001 and ADR 0002 without changing workspace schema v1 or SQLite migration v2)

## 1. Context

Counterfactual provides structural causal simulation, DAG diagnostics/backdoor identification, path attribution, structural sensitivity sweeps, local empirical ATE estimation, bounded multi-variable decision optimization, and fixed-horizon experiment planning/analysis, backed by an optional loopback-only authenticated multi-user server.

Users need help synthesizing what the current model and workbenches actually support, challenging weak assumptions, and deciding what defensible step to run next — **without** introducing generic AI chat clutter, fabricated causal claims, silent remote data transfers, autonomous model edits, or cross-account leakage.

## 2. Decision

### 2.1 Strict Two-Mode Separation & Passive Status Honesty
1. **Evidence-Only Mode (`evidence_only`, default, always available including offline):**
   - Pure zero-dependency deterministic engine (`copilot-evidence.js`) running in browser memory (and Node tests).
   - Never labeled "AI" or "AI-powered"; explicitly labeled **Evidence-only · Deterministic**.
   - Reuses existing authoritative engines (`CausalGraph.reviewModel/reviewNode/reviewEdge/analyzeBackdoor/graphDigest`, `CausalAnalysis.evaluateDetailed/explainSignConflict/sensitivityAnalysis`, and current session results/receipts from `CausalEstimator`, `CausalOptimizer`, `CausalExperiment`). Never reimplements math, never runs expensive analyses automatically, never promotes empirical ATEs into structural edges, and never fabricates missing results.
2. **Model-Assisted Mode (`local_model_assisted`, explicit opt-in, authenticated server only):**
   - Available **only** when running on the authenticated local Counterfactual server **and** when a local operator has explicitly configured both `COUNTERFACTUAL_LOCAL_MODEL_URL` (verified loopback literal IP `127.0.0.1` or `[::1]`) and `COUNTERFACTUAL_LOCAL_MODEL_NAME` (strict model tag `^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,63}$`).
   - **Honest passive status (zero probing on status check):** `GET /api/v1/copilot/status` never performs outbound HTTP requests.
     - Unconfigured: `{ configured: false, reachable: "unavailable", misconfigured: false, model: null, label: "Local model not connected" }`.
     - Partially set, invalid URL/port, self-loopback port collision, or invalid model name: fails closed at runtime with `{ configured: false, reachable: "unavailable", misconfigured: true, model: null, label: "Local model configuration invalid" }` (never leaking raw URLs, env var values, or paths).
     - Validly configured: `{ configured: true, reachable: "unverified", misconfigured: false, model: "<tag>", label: "Local model configured · <tag> (unverified)" }` — never claiming live reachability or model presence until an explicit opt-in request succeeds.
   - Never invoked automatically on page load, sign-in, or workspace switch. Requires explicit user opt-in, displays a live **Context preview** of the exact sanitized JSON payload before dispatch, and provides an active **Cancel** button.

### 2.2 Discriminated Evidence Classifications & Scientific Guardrails
Every evidence item inside an `EvidenceSnapshot` carries one of five strict epistemic classifications:
1. `structural_model_conditional` — deterministic consequence of assumed DAG equations, scenario overrides, structural sensitivity sweeps, or bounded discrete optimization.
2. `descriptive_association_non_causal` — observed group difference without a valid identification strategy or valid adjustment set (e.g., naive confounded difference).
3. `empirical_estimate_conditional` — observational ATE conditional on the stated DAG, valid backdoor adjustment set, overlap/positivity, and unconfoundedness assumptions.
4. `randomized_experiment_itt` — fixed-horizon randomized experiment intention-to-treat analysis subject to pre-exclusion SRM and statistical power checks.
5. `blocked_or_insufficient` — missing workbench run, stale result, invalid adjustment set, infeasible optimizer constraint set, failed SRM (`p < 0.001`), or underpowered experiment design.

Mandatory epistemic guardrails enforced in both Evidence-Only and Model-Assisted validation:
- **Structural sensitivity ranges are never probabilistic confidence intervals** (`qual_sensitivity_not_ci` required whenever sensitivity evidence is cited).
- **Imported receipts and metadata remain unverified** (`unverified: true`, `qual_unverified_import` required; never elevated to verified empirical proof).
- **Synthetic demo datasets and previews are explicitly labeled** (`synthetic: true`, `qual_synthetic_demo` required).
- **Bounded discrete optimizer recommendations never imply global continuous optimality** (`qual_bounded_grid_only` required); infeasible or stale recommendations are classified `blocked_or_insufficient` and never promoted as actionable optima.
- **Nonsignificant experiment results are never proof of no effect** (`qual_nonsignificant_not_null` required); failed SRM or underpowered designs are classified `blocked_or_insufficient` and block positive ship recommendations.

### 2.3 No New Persistent Schema or Tables
- Copilot snapshots, briefs, explanation receipts, and optional model responses exist **strictly in transient memory**.
- No changes to canonical workspace `schemaVersion: 1`, SQLite `PRAGMA user_version = 2`, `localStorage`, `sessionStorage`, Undo/Redo history, model exports, or database backups.

### 2.4 Closed Privacy-Preserving Model Payload & Server-Owned Catalogs
When model-assisted mode is explicitly invoked, `CausalCopilot.buildModelPayload(snapshot, intent)` constructs a closed, allowlisted JSON object with **exact** top-level keys:
- `schemaVersion`: `1`
- `intent`: one of `explain_selection | challenge_assumptions | interpret_empirical | explain_optimizer | explain_experiment | next_action`
- `snapshotFingerprint`: 64-hex SHA-256 string
- `selectionKind`: `none | node | edge`
- `selectionRef`: opaque ref (`n-01`..`n-99` or `e-01`..`e-99`) or `null` when `selectionKind === "none"`
- `evidenceItems`: bounded array (`1..24` items); each item allows **only**:
  - `ref` (`^ev-[0-9]{2}$`), `type` (one of the 5 classification enums), `source` (`graph_review | scenario_eval | attribution | sensitivity | backdoor | empirical | optimizer | experiment | workspace_state`), `freshness` (`current | stale | missing`), `subjectRef` (`^([ne]-[0-9]{2}|workspace|scenario)$`), `role` (optional node role enum), `transform` (optional `linear | log`), `strength` (optional `low | medium | high`), `unverified` (boolean), `synthetic` (boolean), `flagCodes` (bounded `0..8` strings from fixed server-owned `FLAG_CODE_CATALOG`), and `metrics` (optional plain object whose keys are restricted to the closed finite-number allowlist: `value`, `referenceValue`, `delta`, `directDelta`, `indirectDelta`, `minValue`, `maxValue`, `ate`, `se`, `ciLow`, `ciHigh`, `pValue`, `nTotal`, `nTreated`, `nControl`, `samplePerArm`, `totalSample`, `mde`, `power`, `srmPValue`, `combinationCount`, `feasibleCount`, `gapCount`, `warningCount`, `errorCount`, `edgeCount`, `nodeCount`).
- `allowedTemplates`: bounded `1..10` strings, every entry validated server-side against fixed server-owned `TEMPLATE_CATALOG` for `intent`.
- `allowedActions`: bounded `0..8` strings, every entry validated server-side against fixed server-owned `ACTION_CATALOG`.
- `allowedQualifiers`: bounded `0..12` strings, every entry validated server-side against fixed server-owned `QUALIFIER_CATALOG`.

**Explicitly excluded from the model payload (enforced client-side AND rejected server-side with `422`):**
- Raw dataset rows, unit IDs, filenames, filesystem paths, column names,
- Variable names/labels, scenario names, user notes, free-text rationales, provenance source text, imported user-controlled strings,
- Account usernames, display names, IDs, session cookies, CSRF tokens, passwords, workspace titles, or hidden session state.
- When `POST /api/v1/copilot/assist` receives an optional `workspaceId`, it is used **solely** for SQL ownership verification (`WHERE id = ? AND owner_id = ?`) and is **strictly stripped** before calling the model provider.

Browser-side deterministic UI (`copilot-ui.js`) re-hydrates opaque refs (`ev-01`, `n-01`, `e-01`) back to user-friendly labels and canonical formatted numbers/units directly from the authoritative local `EvidenceSnapshot`. Counterfactual itself never stores or logs prompts or model outputs, and explicitly discloses that an external local model runtime (e.g., Ollama) may maintain its own logs or configuration outside Counterfactual's control.

### 2.5 Single Fixed Local Runtime Protocol & Anti-SSRF Controls
- Server-side adapter (`server/copilot-adapter.js`) implements **one** documented local loopback protocol: **Ollama `/api/chat`** (`stream: false`, `options: { temperature: 0 }`, structured JSON schema `format`).
- **Anti-SSRF & Transport Hardening:**
  - Operator-only env config (`COUNTERFACTUAL_LOCAL_MODEL_URL`, `COUNTERFACTUAL_LOCAL_MODEL_NAME`); zero client-supplied URL, host, port, path, or model overrides.
  - Strict URL validation requiring `http:` protocol, literal loopback IP (`127.0.0.1` or `[::1]` — rejecting hostnames/DNS to prevent DNS rebinding), explicit numeric port `1..65535` **distinct from Counterfactual's own listening loopback port** (preventing self-recursion), no userinfo/credentials, no query/fragment, and empty/`/` base path.
  - Uses Node's built-in `node:http` directly with explicit `host`/`port` (ignoring HTTP proxy env vars) and **never follows HTTP redirects** (`3xx` rejected as `502 PROVIDER_REDIRECT_REJECTED`).
  - CSP `connect-src 'self'` remains unchanged; browser never contacts any local model port directly.
- **Resource & Abuse Bounds:**
  - Request payload <= `16 KiB` (`413`), provider response <= `16 KiB` (aborted/rejected on overflow), timeout `15,000 ms` (`504`), max in-flight concurrency `2` (`503 COPILOT_BUSY`), per-account sliding rate limit `20` requests / 5 minutes with bounded map `MAX_THROTTLE_KEYS = 500` (`429`), full `AbortController` cancellation on client disconnect/cancel, redacted generic errors, and post-upstream session + `accounts.disabled_at IS NULL` re-verification before returning `200` (returning `401` if revoked mid-flight).

### 2.6 Constrained Structured Output, Contradiction Rules & Deterministic Fallback
- The local model is constrained to return a closed JSON object with exact keys:
  - `snapshotFingerprint` (exact match to request snapshot),
  - `intent` (exact match to request intent),
  - `templateId` (in `allowedTemplates` for `intent`),
  - `citedRefs` (`1..6` unique `ev-XX` refs present in the snapshot),
  - `rankedActionIds` (`0..3` unique IDs in `allowedActions`),
  - `qualifierIds` (`0..6` unique IDs in `allowedQualifiers`).
- **Contradiction rules (trigger immediate rejection & safe deterministic fallback):**
  - Selecting an empirical-causal or randomized-ITT template when all cited refs are `descriptive_association_non_causal` or `blocked_or_insufficient` (or citing a `descriptive_association_non_causal` item as primary evidence for a causal-effect template).
  - Selecting a feasible-recommendation template when optimizer evidence is `blocked_or_insufficient` (infeasible or stale), or selecting a ship-ready experiment template when SRM failed or power is insufficient.
  - Omitting required epistemic qualifiers when corresponding evidence flags are present (e.g., `qual_sensitivity_not_ci`, `qual_unverified_import`, `qual_synthetic_demo`, `qual_bounded_grid_only`, `qual_nonsignificant_not_null`).
- **Zero free-form model prose, numbers, URLs, or executable strings are rendered.** Any invalid/unknown/contradictory ref, stale fingerprint, extra/prototype key, malformed/oversized JSON, refusal, timeout, or provider failure triggers safe deterministic Evidence-Only rendering with an honest non-misleading status notice.

### 2.7 Semantic Fingerprinting & Identity-Boundary Invalidation
- `computeCopilotFingerprint(ctx)` hashes semantic graph state (`nodes` IDs/labels/roles/units/base/observed/bounds/notes/provenance, `edges` IDs/from/to/coef/transform/scale/bounds/notes/provenance/assumptionSnapshot/unverified-receipt, excluding `layout` coordinates and UI theme), active & reference scenario names and overrides, selection ref, and current workbench result/receipt fingerprints. (Labels and notes enter ONLY the local SHA-256 hash — never the outbound model payload.)
- Moving a node on canvas or switching Oxford Mineral / Obsidian Aurora does **not** mark the brief stale.
- Any semantic edit, scenario switch/edit, workbench recomputation, dataset replacement, workspace switch/import/reset, `identityEpoch` change, sign-out, session expiry, or cross-tab logout synchronously aborts any in-flight copilot request and clears brief, receipt, preview, and DOM via `clearSessionWorkbenches()` and `clearAuthenticatedClientState()`.

### 2.8 Evaluation & Separate Acceptance Reporting Contract
- Reproducible adversarial evaluation suite (`copilot-eval.test.js`) asserts deterministic golden correctness (never subjective AI scores) across all required causal, empirical, optimizer, experiment, empty/stale/unverified, prompt-injection, malformed-output, and sentinel privacy cases.
- Adapter contract tests (`server/copilot-adapter.test.js`) run strictly against explicitly labelled local loopback HTTP test fixtures and are **never** reported as live LLM verification.
- **Evidence-only acceptance** and **live local-model acceptance** are reported separately. When no local model runtime is installed on the host, live local-model verification is reported honestly as **blocked (missing local runtime prerequisite)** — never `passed`.

## 3. Consequences

- **Positive:** Immediate, grounded, inspectable causal decision briefs offline and online with zero hallucinated figures, zero raw-data or note exfiltration, zero AI slop, and full alignment with Phase 5B's authentication and tenant-isolation boundaries.
- **Deferred:** Open-ended free-text chat, persistent conversation transcripts, autonomous graph edits, remote LLM APIs, embeddings/vector stores, and live local-model E2E until an operator installs a local Ollama instance and configures the two loopback env vars.
