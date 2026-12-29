# Counterfactual Portfolio Summary & Technical Interview Talking Points

## Portfolio Project Description

**Counterfactual** is a zero-dependency, graph-first analytical workspace for causal business decisions. Built with vanilla browser JavaScript, HTML/CSS, and an optional loopback-only Node.js (`>= 22.13` LTS) + `node:sqlite` backend, it brings structural causal DAG modeling, Pearl backdoor identification, local observational ATE estimation, bounded multi-lever optimization, fixed-horizon experiment sizing with Sample Ratio Mismatch (SRM) checks, and deterministic Decision Briefs into one coherent workspace.

The engineering core focuses on epistemic rigor and strict runtime boundaries. Structural assumptions are never confused with empirical estimates, deterministic sensitivity sweeps are never presented as confidence intervals, and invalid observational adjustment sets or SRM-failing experiment logs actively block causal claims. Four independently oracle-checked synthetic business cases (**Kaveri Home Retail**, **Narmada Mart**, **Deccan Fresh**, and **Sahyadri Cloud**) execute directly through the production analytical engines inside an isolated in-memory Practice Sandbox.

To keep security and privacy properties verifiable, Counterfactual splits its runtime into cleanly isolated tracks: an allowlisted, SHA-256-manifested static offline portfolio bundle (`static-offline`, zero network calls) and a separate loopback-only authenticated local workstation (`127.0.0.1`) featuring OWASP async `scrypt` authentication, opaque SHA-256-hashed sessions, session-bound CSRF, SQL `owner_id` isolation, and WAL-safe online backups. Raw uploaded datasets remain strictly in browser RAM and are never persisted to storage, backups, logs, or model exports.

---

## 3 to 5 Minute Technical Interview Talking Points

### 1. Structural Assumptions vs Empirical Identification (Epistemic Discipline)
- **The design problem:** Analytical tools frequently blur assumed spreadsheet formulas, observational correlations, and randomized experiment results into a single "predicted lift" number, inviting bad decisions.
- **The trade-off made:** Counterfactual enforces five explicit epistemic classifications across its engines and Decision Brief: *Structural Model Conditional*, *Descriptive Association (Non-Causal)*, *Empirical Estimate (Conditional)*, *Randomized Experiment (ITT)*, and *Blocked or Insufficient*.
- **Concrete enforcement:**
  - Structural sensitivity sweeps are explicitly labeled deterministic one-at-a-time sweeps, never probabilistic confidence intervals.
  - Observational contrasts with an open backdoor path (e.g., Narmada Mart's unadjusted `+7.0`) are blocked from causal labeling until a valid adjustment set (`['confounder_z']` -> `+3.0`) is selected, and empirical estimates are **never** auto-promoted into structural edge coefficients.
  - Fixed-horizon experiment logs failing pre-exclusion Pearson chi-square SRM (`p < 0.01`, e.g., `300/200` -> `χ² = 20.0`) or falling short of required power (`40/40` vs `393/arm`) block rollout recommendations rather than reporting a misleading p-value.

### 2. Canonical `schemaVersion: 1` & Layout-Invariant Graph Digest
- **The design problem:** Visual canvas drags, zoom changes, and theme switches happen constantly, while causal topology changes invalidate identification sets and analytical receipts. Conflating visual layout with model semantics creates noisy invalidation and brittle concurrency checks.
- **The trade-off made:** Counterfactual separates four distinct version concepts:
  1. **Model Schema Version (`1`):** Governs document migration and forward-compatibility checks.
  2. **API Contract Version (`v1`):** Governs HTTP payloads.
  3. **Storage Migration Version (`2`):** Governs SQLite table evolution (`PRAGMA user_version`).
  4. **Workspace Revision (`1, 2, 3, ...`):** Monotonically increments on every persisted write (including layout moves) to power optimistic concurrency (`expectedRevision`).
- **Graph Digest:** Fingerprints only causal topology (each variable's `id`, `role`, `observed` flag, and each edge's `from`, `to`, `transform`), remaining invariant under canvas moves, parameter edits, and scenario overrides. That is why **Workspace Revision** (never Graph Digest) guards persistence concurrency, while analytical snapshots fingerprint causal/analytical semantics so visual drags do not stale out active evidence briefs.

### 3. Deterministic Validation & Transaction Rollback
- **Client-side transactional state:** Every structural edit, scenario override (`do(X = v)` vs `Clear`), and JSON import validates against `CausalSchema` and evaluates **all** scenarios before mutating active state. Cycles, prototype-pollution keys (`__proto__`, `constructor`, `prototype`), non-finite values, invalid `log` scales, or log-domain violations (`diff <= -scale`) reject cleanly with actionable diagnostics and zero partial state corruption.
- **Server-side SQLite transactions:** All authenticated writes execute inside SQLite `BEGIN IMMEDIATE` transactions that join `sessions` and `accounts` inside the transaction itself (`revoked_at IS NULL`, `expires_at > now`, `idle_expires_at > now`, `disabled_at IS NULL`), closing TOCTOU races where logout, password reset, or account disable arrives concurrently with an in-flight `PUT`.
- **Safe migration & rollback:** Adopting unclaimed legacy workspaces runs an online `VACUUM INTO` backup first (refusing overwrite or symlink destinations and verifying `PRAGMA integrity_check` + `PRAGMA foreign_key_check`), then snapshots pre-adoption row counts, revision counts, and `SHA-256(model_json)` digests inside `BEGIN IMMEDIATE` and rolls back on any mismatch.

### 4. Local & Session-Only Privacy Architecture
- **Zero-dependency footprint:** Relying exclusively on browser Web APIs and Node.js `>= 22.13` built-ins (`node:sqlite`, `node:crypto`, `node:http`) eliminates supply-chain bloat, remote CDNs, and telemetry surfaces.
- **Strict RAM-only data boundary:** Raw uploaded CSV/JSON rows, unit IDs, empirical ATE sessions, optimizer searches, experiment analyses, and Practice Sandbox state exist strictly in browser memory. They are never written to `localStorage`, `sessionStorage`, SQLite, backups, logs, or exported JSON.
- **Multi-account browser hygiene (local server mode):** The client tracks a monotonic `identityEpoch`, `principalId`, and `AbortController` per request. On sign-out, `401` session expiry, account switch, or cross-tab logout (`storage` event + `pageshow`/`focus` revalidation), the app synchronously aborts in-flight requests and wipes active and inactive DOM, Undo/Redo history, and workbench state. Unsaved expiry drafts are tagged strictly with `ownerId` and discarded immediately if a different account signs in.

### 5. Static Portfolio Demo vs Authenticated Loopback Release-Track Separation
- **The risk solved:** Allowing browser auto-discovery (`canProbeServer`) on any `http:` or `https:` origin would let a statically hosted portfolio demo issue unintended `/api/v1/health` probes on a shared domain or subpath, or create confusing auth UI states.
- **Defense in depth:**
  - `scripts/build-static-offline.mjs` assembles a fresh staged output atomically (never running `rm -rf` on user directories; rejecting symlinks, project root, and protected source directories), writes strictly the **26 allowlisted browser files** plus **`release-manifest.json`** (SHA-256 digests + forbidden-pattern scan), and stamps `<meta name="counterfactual-runtime-mode" content="static-offline">` while keeping the inline theme bootstrap `<script>` byte-identical so its CSP SHA-256 hash stays invariant.
  - `WorkspaceClient.canProbeServer(location, document)` requires **both** `runtimeMode !== 'static-offline'` **and** an explicit loopback `http:` origin (`127.0.0.1` or `localhost`).
  - Provider-neutral static hosting headers (`docs/static-hosting-headers.md`) add `connect-src 'none'` and HTTP-header `frame-ancestors 'none'`.
  - Relative asset paths ensure both domain-root and subdirectory (`/counterfactual/`) hosting work without rewriting URLs.

### 6. Scalability & Scientific Scope Limits (Honest Engineering Trade-Offs)
- **Localhost vs internet SaaS:** The Node + SQLite workstation is intentionally scoped to loopback (`127.0.0.1`) with an in-process sliding-window login throttle (`429`) and hashing semaphore (`503`). Public multi-user internet deployment is explicitly deferred to a separate architecture phase (TLS termination, trusted reverse proxy, distributed throttle/session store, secret management, and legal/privacy review).
- **Analytical scope:** Empirical ATE covers independent-unit binary treatment only (no panel, clustered, IV, or DiD estimators). Decision optimization is bounded discrete grid search (not global continuous optimization). Experiment tooling is fixed-horizon two-arm normal approximation (no sequential/adaptive stopping).
- **Browser `localStorage`:** Documented transparently as convenience storage for non-sensitive demo models only, never encrypted or multi-user cloud persistence.

### 7. Why Live Local LLM Inference Is Honestly Marked Unverified / Blocked
- **Constrained architecture over prompt hope:** When an operator opts into a local loopback Ollama daemon, `buildModelPayload()` emits **only** opaque IDs (`ev-01`, `n-01`, `e-01`), safe enums, and approved aggregate numbers (never variable names, notes, filenames, raw rows, or credentials). The model may return only allowlisted template, citation, qualifier, and read-only navigation IDs; every displayed number is rendered deterministically from local evidence, and any schema or transport failure falls back to Evidence-Only mode.
- **Verification honesty:** Because no local Ollama binary or model weights are installed on the verification host, live inference is explicitly reported as **unverified / blocked** rather than claiming AI capabilities from fixture tests alone. Evidence-Only mode delivers full deterministic explainability offline with zero unverified dependencies.

---

## Anticipated Technical Deep-Dive Q&A

**Q: Why use zero external npm dependencies instead of React, D3, or an ORM?**  
A: The core complexity in Counterfactual is deterministic causal graph semantics, schema validation, epistemic guardrails, and isolated persistence, not DOM reconciliation or bundler choreography. Zero dependencies keep the offline bundle strictly 26 inspectable files with a static CSP hash, eliminate lockfile/supply-chain churn, and run directly on Node.js `>= 22.13` built-in `node:sqlite` and `node:crypto`. The trade-off is maintaining explicit DOM rendering and escape hygiene (`esc()`) by hand, which is verified through unit, security, and real-browser CDP tests.

**Q: How do you prevent the Practice Sandbox from corrupting a user's saved workspace?**  
A: Entering a case refuses start if a server `PUT` is actively in flight, snapshots the canonical workspace JSON, selection, active scenario, viewport, and sync/recovery state in memory, and makes `save()` a strict no-op while practicing. Exiting synchronously wipes all practice workbenches and restores the original snapshot verbatim without triggering a spurious save. Persisting practice work requires an explicit user-confirmed JSON export or `POST /api/v1/workspaces` copy.

**Q: Why not ship the authenticated local server to the internet behind a quick reverse proxy?**  
A: Loopback-only assumptions permeate the local server's threat model: HTTP without TLS (`Secure` cookie flag inactive on localhost), host-scoped cookies on `127.0.0.1`, operator CLI provisioning instead of hardened account recovery/MFA, and in-memory throttling that resets on restart. Treating public multi-user hosting as a separate architecture decision rather than a bind-address flag avoids shipping half-hardened authentication.
