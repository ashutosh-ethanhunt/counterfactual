# ADR 0004: Interactive Learning, Synthetic Business Case Laboratory & Isolated Practice Sandbox

- **Status:** Accepted (Phase 7)
- **Date:** 2026-12-29
- **Supersedes:** None (extends ADR 0001–0003 without changing workspace schema v1, SQLite migration v2, or any HTTP API route)

## 1. Context

Counterfactual provides a four-view causal workstation (Causal canvas, Scenario lab, Evidence review, Experiments) plus an evidence-grounded Decision Brief, backed by an optional loopback-only authenticated local server. To make the workstation immediately teachable for MBA/business analysts and self-directed practitioners — without turning it into a separate LMS dashboard, gamified checklist, or second fake engine — Phase 7 adds guided first-run onboarding and four progressively deeper synthetic business cases executed directly through Counterfactual's authoritative kernels.

## 2. Decision

### 2.1 Declarative Versioned Case & Checkpoint Schema (`learning-cases.js`, `learning-engine.js`)
- **Zero executable expressions or HTML inside case definitions:** Every case is a deeply frozen plain data object (`caseSchemaVersion: 1`) declaring:
  - `id`, `version`, `order`, `title`, `businessName` (invented), `difficulty` (`Foundations | Causal inference | Decision optimization | Evidence design`), `syntheticDisclosure` (explicit synthetic-data notice),
  - `decisionObjective`, `skillsPracticed`, `expectedOutcome`,
  - `seedModel` (immutable `schemaVersion: 1` model passing `CausalSchema.validate` and `CausalWorkspaceStore.validateAllScenarios`),
  - `datasets` (optional small, local, deterministic synthetic CSV/JSON fixtures),
  - `steps` (ordered array of declarative steps with unique `id`, `kind`: `'action' | 'knowledge'`, `title`, `prompt`, `targetView`, `targetSectionId`, `condition` allowlisted enum + expected parameters, `question` for choice/numeric checks with explicit `unit` & `tolerance`, `hint`, `explanation`, `limitation`),
  - `decisionMemo` (concise synthesis grounded exclusively in verified numeric oracles, explicit modeling assumptions, missing evidence, and recommended next step).
- **Real-engine checkpoint verification (never button-click credit):**
  Every action checkpoint inspects actual validated workspace state via pure allowlisted declarative evaluators using exact kernel output fields:
  1. `view_and_scenario_delta`: verifies active scenario evaluation matches canonical target value/delta (e.g., Campaign Revenue `105`, Net contribution `32`, delta `−6.8 = +3.2 − 10`).
  2. `explicit_do_override_check`: verifies explicit `do(nodeId = value)` override vs cleared structural equation in the active scenario.
  3. `fresh_sensitivity_run`: verifies `sensitivityState.result` exists, is non-stale (`!sensitivityState.stale`), targets the required variable, and has at least one valid entry (`e.valid !== false`).
  4. `empirical_blocked_naive`: verifies fresh non-stale empirical result where causal labeling is blocked (`ok === false` or `causalEligible === false`) and `descriptiveAssociation.estimate` matches the expected non-causal value (`+7 ± 0.01`).
  5. `empirical_identified_ate`: verifies fresh non-stale empirical result (`ok === true`, `causalEligible === true`) with required strategy (`backdoor` with valid adjustment set `['confounder_z']`, or `randomized_experiment`) and ATE matching `+3 ± 0.01`.
  6. `optimizer_feasible_weighted`: verifies fresh non-stale feasible optimizer result (`ok === true`, `status === 'feasible'`, `counts.feasible >= 1`) satisfying a weighted `budget_sum` constraint, matching expected `best.objectiveValue` (`±0.05`) and optional expected `tieCount`.
  7. `optimizer_scenario_created`: verifies the user explicitly created a new saved scenario in the practice model whose explicit overrides match the fresh feasible optimizer recommendation (never auto-created by hints or checkpoints).
  8. `optimizer_infeasible`: verifies fresh non-stale optimizer result with `status === 'infeasible'`, `counts.feasible === 0`, `best === null`, and `tieCount === 0`.
  9. `experiment_plan_sized`: verifies fresh non-stale fixed-horizon plan matching `sizing.nPerArm` and `sizing.nTotal` (supporting both default `393/arm`, `786 total` and attrition-adjusted variants such as `393 analyzed / 437 enrolled / 9 days`).
  10. `experiment_srm_blocked`: verifies fresh non-stale ITT analysis where pre-exclusion SRM fails (`srm.status === 'serious_mismatch'`, `srm.srmFlagged === true`, `recommendationBlocked === true`).
  11. `experiment_itt_outcome`: verifies fresh non-stale ITT analysis matching expected `decisionStatus` (`underpowered_or_tiny` with `recommendationBlocked === true`, OR `supported_positive` with `significance.ciExceedsMde === true`).
- **Stale checkpoint semantics:** Each passed action checkpoint records the relevant semantic/workbench fingerprint at pass time; if subsequent edits invalidate or change that condition, the step transitions honestly from `passed` to `stale` and requires re-verification.
- **Honest completion semantics:** Steps track `pending | passed | skipped | stale`. Users may skip, go back, or read ahead freely; **skipped steps never count as passed**, and no fabricated mastery percentage or gamified score is displayed. Challenge mode withholds hints until explicitly revealed by the user.

### 2.2 Four Original Synthetic Business Cases & Independently Checked Numeric Oracles
1. **Case 1 — Kaveri Home Retail (*Foundations*):**
   - Canonical `schemaVersion: 1` Retail growth seed (`Reference`: Revenue `₹97 Cr`, Net contribution `₹38.8 Cr`; `Campaign` `do(ads=10)`: Revenue `₹105 Cr`, Net contribution `₹32 Cr`, exact attribution `−6.8 = +3.2 − 10`).
   - Teaches directed edges, intervention vs context, explicit `do(0)` vs `Clear`, path attribution, and structural sensitivity ranges vs 95% confidence intervals.
2. **Case 2 — Narmada Mart (*Causal Inference*):**
   - Original synthetic retail loyalty framing backed by deterministic synthetic confounded (`n=160`: naive unadjusted `+7.0` blocked non-causal; valid backdoor `['confounder_z']` recovers `+3.0`, `causalEligible: true`) and randomized (`n=80`: `+3.0`) fixtures.
   - Blocks invalid adjustment sets (`[]`, collider/mediator/unobserved) and teaches that a DAG is an assumption, not empirical proof of identification.
3. **Case 3 — Deccan Fresh (*Decision Optimization*):**
   - Original synthetic 5-node linear operational model (`cold_chain` [context, index, base `1`], `promo_spend` [intervention, `₹ Cr`, base `0`], `store_reach` [intervention, `%`, base `60`], `units_sold` [outcome, `k units`, base `100`], `gross_margin` [objective, `₹ Cr`, base `40`]) with exact linear edges:
     - `cold_chain -> units_sold` (`+5`), `promo_spend -> units_sold` (`+3.0`), `store_reach -> units_sold` (`+0.8`),
     - `units_sold -> gross_margin` (`+0.5`), `promo_spend -> gross_margin` (`-1.0`), `store_reach -> gross_margin` (`-0.2`).
   - Closed-form equations across the 9-point grid `promo_spend ∈ {0, 4, 8}`, `store_reach ∈ {60, 70, 80}`:
     - `units_sold = 100 + 3.0*promo_spend + 0.8*(store_reach - 60)`
     - `gross_margin = 40 + 0.5*promo_spend + 0.2*(store_reach - 60)`
   - Independently verified exact oracles:
     - **Reference `(0, 60)`:** `units_sold = 100 k units`, `gross_margin = ₹40 Cr`.
     - **Unconstrained grid optimum `(8, 80)`:** `units_sold = 140 k units`, `gross_margin = ₹48 Cr` (`+₹8 Cr` vs Reference).
     - **Weighted `budget_sum` constraint (`1×promo_spend + 0.5×store_reach <= 44 ₹ Cr`):** `8/9` points feasible (`(8,80)=48` excluded); exact **2-way tie (`tieCount === 2`)** at **`₹46 Cr`**: `(4, 80)` (`units_sold = 128`, budget `44`) and `(8, 70)` (`units_sold = 132`, budget `43`).
     - **Tie-breaking constraint (`weighted budget <= 44` AND `units_sold >= 130`):** unique optimum **`(8, 70)`** (`units_sold = 132`, `gross_margin = ₹46 Cr`, `tieCount === 1`).
     - **Infeasible floor (`units_sold >= 150`):** `status === 'infeasible'`, `counts.feasible === 0`, `best === null`, `tieCount === 0`.
   - Requires explicit user scenario creation from a feasible recommendation (never auto-mutated) and teaches that bounded discrete search is conditional and not a global continuous optimum.
4. **Case 4 — Sahyadri Cloud (*Evidence Design*):**
   - Original synthetic 4-node SaaS onboarding model (`onboarding_checklist`, `activation_rate`, `weekly_spend` [USD, base `50`], `net_retention` [USD, base `42`]).
   - Independently verified exact oracles (locked `α = 0.05`, equal `50/50` allocation, fixed horizon):
     - **Default plan oracle:** `SD = 10, MDE = 2, power = 0.80, attrition = 0` -> **`393 analyzed/arm` (`786 total`)**.
     - **Attrition & duration variant oracle:** `SD = 15, MDE = 3, power = 0.80, attrition = 10%, 100 units/day` -> **`393 analyzed/arm` (`786 total`), `437 enrolled/arm` (`874 total`), `9 days` recruitment** (distinct from observation window).
     - **SRM-broken fixture (`300` treated / `200` control):** Pearson `χ² = 20.0`, `p = 7.744e-6 < 0.01`, `srm.status === 'serious_mismatch'`, `recommendationBlocked === true`.
     - **Underpowered fixture (`40` treated / `40` control against `786` planned):** `decisionStatus === 'underpowered_or_tiny'`, `recommendationBlocked === true`.
     - **Balanced adequately powered fixture (`400` treated / `400` control, lift `+3.0 USD` vs `MDE = 2.0`):** SRM passes (`p = 1.0`), `significance.ciExceedsMde === true`, `decisionStatus === 'supported_positive'`.

### 2.3 Isolated In-Memory Practice Sandbox & Non-Destructive Exit
- **Why in-memory sandbox instead of auto-creating server workspaces:** Creating hidden server workspaces on tutorial start would pollute private user accounts, trigger unnecessary server writes, fail offline, and risk clobbering active drafts.
- **Exact entry, in-flight save, and runtime isolation guarantees:**
  - **In-flight save refusal:** If `serverState.mode === 'server'` and `serverState.queue?.getState().inFlight === true`, Counterfactual blocks sandbox entry and prompts the user to wait for the in-flight save to finish so no concurrent `PUT` can settle with a new revision or conflict banner during practice.
  - **Dirty/unsaved draft prompt:** If `!inFlight` and `serverState.queue?.isDirty()` (e.g., unresolved `409` conflict or failed save retry), Counterfactual requires explicit confirmation before entering, keeps `serverState.queue` untouched (never rebinding a stale revision on exit!), and hides the real workspace's `#sync-banner` until exit.
  - **Preserved origin snapshot (`practiceSandbox.savedOrigin`):** Captures exact canonical JSON (`W.exportWorkspaceJson(model, getCurrentViewportSnapshot())`), `selection`, `activeScenarioId`, `recoveryState`, and `serverState.mode` (including `signed-out` or `local` or `server`).
  - **Strict suppression while `practiceSandbox.active === true`:**
    - `save()` is a strict no-op (zero writes to `localStorage['counterfactual-workspace-v1']`, zero `serverState.queue.enqueue()` calls).
    - Clicking `#reset` resets only the active practice case back to its immutable seed model.
    - Selecting another server workspace in `#workspace-select` exits practice cleanly first before loading the selected workspace.
    - Decision Brief (`#copilot-dialog`) runs strictly in **Evidence-Only** mode while inside the Practice Sandbox (never sends private `serverState.activeId` and never calls `/api/v1/copilot/assist`).
    - All case models, practice Undo/Redo history, synthetic datasets, workbench results, and step progress live strictly in transient memory.
  - **Safe Exit (`exitPracticeSandbox()`):** Synchronously clears all practice datasets, workbenches, copilot state, and learning state; restores the exact canonical `savedOrigin` model JSON, `selection`, `activeScenarioId`, viewport, `recoveryState`, and `serverState.mode`; resets Undo/Redo history cleanly to the restored pre-practice snapshot baseline; and restores `renderSyncStatus(serverState.queue?.getState())` without overwriting `serverState.queue`'s authoritative live revision or firing a spurious save.
  - **Explicit Save-as-Copy (user-confirmed only):** Users may click **Export practice JSON** (offline or online) or **Save copy as new workspace** (authenticated server only, via explicit `POST /api/v1/workspaces`). On `201 Created`, Counterfactual exits the Practice Sandbox, discards `savedOrigin`, and activates the newly created user-owned workspace while leaving the prior original workspace untouched on the server.
  - **Identity-Boundary Teardown:** Sign-out, `401` expiry, account switch, or cross-tab logout invokes `clearAuthenticatedClientState()`, which immediately destroys `practiceSandbox`, `savedOrigin`, practice progress, and closes `#learn-dialog` / `#learn-dock` so zero prior-account state ever replays under a new identity.
  - **Known limitation (disclosed honestly):** Because practice sandbox state and step progress are session-only in memory, a hard browser reload exits practice mode and returns cleanly to the persisted workspace (preserving the real workspace untouched while discarding unsaved practice progress).

### 2.4 Static Allowlist & Zero External Dependencies
- `STATIC_ALLOWLIST` in `server/http.js` expands cleanly from **23** to **26** browser assets (`+ /learning-cases.js`, `+ /learning-engine.js`, `+ /learning-ui.js`), automatically mirrored by `scripts/build-static-offline.mjs`. Zero network fetches in offline `file://` or static bundle modes; zero new server endpoints, database tables, or external npm packages.

## 3. Consequences

- **Positive:** Learners experience Counterfactual's real analytical engines on progressively harder, independently verified business decisions with zero workspace corruption risk, zero AI slop, and full Phase 5B/6 privacy and auth isolation.
- **Deferred:** Cross-session persisted learning progress across devices, custom user-authored case imports, live experimentation, and remote model tutoring remain out of scope.
