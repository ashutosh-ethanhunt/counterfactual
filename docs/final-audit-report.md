# Counterfactual · Phase 8B Final Audit & Excellence Pass Report (`0.8.0-rc.1`)

**Date:** 2026-12-29  
**Release Candidate:** `0.8.0-rc.1` (`package.json`, `dependencies: {}`, Node `>= 22.13.0`)  
**Scope:** Independent final verification and prioritized remediation of Counterfactual across scientific correctness, UX & visual craft (Impeccable / Unslop / Apple Design), WCAG 2.2 AA accessibility, security & privacy, performance & reliability, and public portfolio readiness (`GEMINI_FINAL_AUDIT.md`, Step 7 of `RELEASE_ROADMAP.md`).  
**Launch Gate Status:** **Pre-launch only** (no public deployment, remote repository creation, or parent Git mutation performed). Independent Gate 4 challenger review (`56641b5d-9aab-41e7-959b-52209b6fac2b`) returned **`VERDICT: pass`** (`0` blockers). Awaiting independent **Codex GO/NO-GO** and explicit user authorization for Phase 8C.

---

## 1. Verified Release Candidate Evidence & Artifact Fingerprint

| Metric / Gate | Observed Value | Verification Method |
| --- | --- | --- |
| Host & Runtime | `macOS Darwin 27.3.0 arm64` (Apple M2), `Node v26.15.0`, `Google Chrome 159.0.8154.113` | Local command & headless CDP |
| Production JS Syntax | **27 / 27** modules passed | `node scripts/run-tests.mjs` |
| Automated Test Suite | **328 / 328** passed (`0` fail, `0` skipped; `+9` Phase 8B regressions + `+9` final-fix Ponytail/P0/P1/P2 regressions across 22 suites) | `node scripts/release-check.mjs` (TAP `# pass 328 / # fail 0`) |
| External Dependencies | **0** (`dependencies: {}`) | `package.json` + `release-check.mjs` |
| Static Public Demo Artifact | **26** allowlisted browser files + **1** reviewed `release-manifest.json` (**27** total files) | `node scripts/build-static-offline.mjs` + `--verify` |
| Inline Theme `<script>` CSP Hash | `'sha256-bUzWHG61psHKNdrmp97yNAFOhiBMLlpwDAASWnXvQb0='` (CRLF-normalized & invariant across rebuilds) | `server/http.js`, `release-manifest.json`, `docs/static-hosting-headers.md` |
| `release-manifest.json` SHA-256 | `95ab196da573245e2b14c4d30f8d89615fde20d79faf353dabe51277f3e42826` | Deterministic across clean builds (exact key-for-key HTML + SVG security headers) |
| Dedicated Source Export (`build-source-export.mjs`) | **84** sanitized source/docs/test files + **1** `source-export-manifest.json` (**85** total; excludes `.orchestration`, `.unlazy`, `data`, `backups`, `C`, private handoffs) | `node scripts/build-source-export.mjs` + `--verify` |
| Static Runtime Isolation | `0` `/api/v1/*` probes & `0` external requests across `file://`, static HTTP `/`, `/counterfactual/` subpath, and decoy `/api/v1/health` | `scripts/release-check.mjs` + Chrome 159 CDP |
| Local Server Security Headers | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`, HTML CSP + SVG sandbox CSP (`default-src 'none'; style-src 'unsafe-inline'; sandbox`) | `server/http.js`, `server/http.test.js`, `scripts/release-check.mjs` |
| Repository Boundary | Parent Git root confirmed at the broader parent `Downloads` directory outside `Counterfactual/`; zero edits, staging, commits, workflows, or `.gitignore` changes outside `Counterfactual/` | `git rev-parse --show-toplevel` + `git diff` audit |

---

## 2. Prioritized Findings & Before/After Remediation Ledger (22 Audited Findings)

Independent Wave 1 audits (`audit-core-sec` and `audit-ux-a11y`, strictly read-only) uncovered **22 verified findings** (`3 Blocking`, `11 Major`, `8 Minor`). All **21 actionable findings** (`C1`–`C10`, `F1`–`F11`) were repaired in Gate 3 with RED/GREEN regressions and verified post-fix; **1 non-blocking provenance item (`C11`, stray 0-byte file `./C`)** was intentionally left untouched per Codex's existing provenance rule and flagged for exclusion during Phase 8C dedicated repository export.

### A. Scientific, Security, Server & Packaging Findings (`C1`–`C11`)

| ID | Severity | Area | Before (Audited Defect) | After (Verified Fix & Evidence) |
| --- | --- | --- | --- | --- |
| **C1** | **BLOCKING** | Scientific / Epistemic Guard (`copilot-evidence.js`) | `validateModelResponse()` allowed `tpl_experiment_itt_supported` when citing a plan-only item (`planResult`) with zero outcome data OR even when an SRM-failed analysis (`p = 1.12e-29`) existed in the snapshot. | Tagged plan-only experiment items with `'plan_only'` in `FLAG_CODE_CATALOG`; `validateModelResponse()` now requires citing a non-plan current `EXPERIMENT_ITT` analysis item and returns `EPISTEMIC_CONTRADICTION` whenever any experiment item has `srm_failed`, `underpowered_or_tiny`, `nonsignificant_ci_includes_zero`, or non-plan `BLOCKED`/non-`current`. Verified by new tests in `copilot-eval.test.js`. |
| **C2** | **MAJOR** | Scientific / Epistemic Guard (`copilot-evidence.js`) | `CAUSAL_EMPIRICAL_TEMPLATES` allowed an observational backdoor estimate (even with covariate imbalance caution) to be framed with `tpl_empirical_rct`. | Split template validation: `tpl_empirical_rct` requires a current non-plan `EXPERIMENT_ITT` item (`source: 'empirical'`); `tpl_empirical_backdoor` requires `EMPIRICAL` and rejects `EXPERIMENT_ITT`. Verified in `copilot-eval.test.js`. |
| **C3** | **MAJOR** | Functional / Copilot Payload (`copilot-evidence.js`) | Models with `>= 100` nodes or edges emitted 3-digit refs (`n-103`), failing `NODE_EDGE_REF_RE` (`422 INVALID_COPILOT_PAYLOAD`) and degrading `subjectRef` to `'workspace'`. | Widened `NODE_EDGE_REF_RE` to `/^[ne]-[0-9]{2,4}$/` and `SUBJECT_REF_RE` to `/^(?:[ne]-[0-9]{2,4}\|workspace\|scenario)$/`. Verified with 105-node fixture (`n-105`/`e-104`) in `copilot-eval.test.js`. |
| **C4** | **MAJOR** | Security Header Parity (`server/http.js`, `docs/api.md`, `scripts/release-check.mjs`) | Local server omitted `Permissions-Policy` on all routes and omitted `Content-Security-Policy` on direct `/assets/*.svg` responses. | Added `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()` to `setBaseSecurityHeaders(res)` and `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` to `.svg` responses; updated `docs/api.md`, `server/http.test.js`, and `scripts/release-check.mjs`. |
| **C5** | **MAJOR** | Cross-OS Packaging Determinism (`.gitattributes`, `scripts/build-static-offline.mjs`) | Windows CRLF checkouts of `index.html` produced a different inline `<script>` SHA-256 CSP hash than macOS/Linux LF checkouts. | Added `.gitattributes` enforcing `eol=lf` for text assets and normalized `index.html` `\r\n` -> `\n` prior to hashing/writing in `buildStaticOffline()`. Verified via CRLF fixture test in `scripts/release.test.js`. |
| **C6** | **MAJOR** | Learning Checkpoint Honesty (`learning-engine.js`) | Clearing an explicit `do()` override (Case 1 Step 2) or deleting an optimizer-created scenario (Case 3 Step 3) left those passed checkpoints `'passed'` instead of reverting to `'stale'`. | Extended `syncStaleCheckpoints()` to re-evaluate passed `explicit_do_override_check` (scoped to passed scenario) and `optimizer_scenario_created` while preserving forward Case 1–4 progression. Verified in `learning-engine.test.js`. |
| **C7** | **MINOR** | Server Validation (`server/validate.js`) | Accepted inverted confidence intervals (`ciLow > ciHigh`) on imported `edge.empiricalReceipt`. | Rejected `ciLow > ciHigh` with `422 INVALID_EMPIRICAL_RECEIPT`. Verified in `server/store.test.js`. |
| **C8** | **MINOR** | Symlink Hardening (`server/store.js`) | `openWorkspaceStore()` followed live/dangling symlinks at `dbPath` and ran `chmodSync(0o600)` through them. | Added unconditional `fs.lstatSync(dbPath)` check (catching `ENOENT`) throwing `StoreError(400, 'INVALID_DB_PATH')` on live or dangling symlinks. Verified in `server/store.test.js`. |
| **C9** | **MINOR** | HTTP Concurrency Contract (`server/http.js`, `docs/api.md`) | `PUT /api/v1/workspaces/:id` parsed `If-Match: "rev-N"` but failed `400` when `body.expectedRevision` was omitted. | Honored valid positive-integer `If-Match` when `body.expectedRevision` is omitted (still rejecting mismatches and `rev-0` with `400`). Verified in `server/http.test.js` and documented in `docs/api.md`. |
| **C10** | **MINOR** | Release Script Fragility (`scripts/release-check.mjs`) | Counted `.` characters in dot-reporter stdout to infer `passedTests`. | Switched to `--test-reporter=tap` parsing exact `# pass (\d+)` and `# fail (\d+)` counts. |
| **C11** | **MINOR (Deferred)** | Repository Hygiene (`./C`) | Stray 0-byte file `C` (`-rw-------`) sits in project root. | **Intentionally left untouched** per Codex's provenance rule; explicitly excluded by `STATIC_ALLOWLIST` and flagged for exclusion during Phase 8C dedicated repo copy. |

### B. UX, WCAG 2.2 AA Accessibility, Reflow & Portfolio Findings (`F1`–`F11`)

| ID | Severity | Area | Before (Audited Defect) | After (Verified Fix & Evidence in Chrome `159.0.8154.113`) |
| --- | --- | --- | --- | --- |
| **F1** | **BLOCKING** | Desktop Reflow / Practice Sandbox (`styles.css`, `learning-ui.js`, `app.js`) | At `1280×680`, Case 1 `#learn-dock` grew to `342–435px`, crushing `#viewport` to `9px`/`0px` and clipping `.canvas-bottom` off-screen (`764 > 680`). | Bounded desktop `.learn-dock` (`max-height: min(32vh, 220px); overflow-y: auto`) + added `#learn-toggle-collapse` button and `min-height: 220px` canvas shell. Verified at `1280×680`: Step 1+Hint (`dock 193px`, `#viewport 220px`), Step 4+Hint (`dock 218px`, `#viewport 220px`; collapsed `dock 62px`, `#viewport 337px`), `.canvas-bottom: 680 <= 680`, `overflowX: 0`. |
| **F2** | **BLOCKING** | Auth Topbar Reflow (`styles.css`) | Signed in as `@auditor` at `1280×680`, topbar overflowed `+54px` and clipped `#auth-signout` off-screen (`right: 1334 > 1280`). | Added `@media (max-width: 1380px)` compaction (hides `.save-state`, caps `.workspace-select` at `170px`, safe `flex-wrap: wrap`). Verified at `1280×680`: `overflowX: 0`, `#auth-signout` visible at `1197..1266 <= 1280`. |
| **F3** | **MAJOR** | WCAG 2.2 SC 1.4.11 Non-Text Contrast (`styles.css`) | `.edge-hit:focus-visible` (`1.64:1`/`2.23:1`), `summary:focus-visible` (`2.51:1` dark), and form/button borders (`1.39:1`/`1.63:1`) fell below `3.0:1`. | Preserved all 13 Figma variables; added `--control-border` (`#7c879c` light / `#7985a3` dark), raised `.edge-hit:focus-visible` to `var(--focus-ring)` `0.88`, added `summary:focus-visible, [tabindex="-1"]:focus-visible`. Verified settled contrast: `3.62:1`–`7.59:1` (light) and `4.08:1`–`9.06:1` (dark). |
| **F4** | **MAJOR** | Focus Loss on Re-render (`app.js`, `index.html`) | Activating `#learn-hint`, `#learn-next`, `#learn-check-action`, `#learn-exit`, or `#onboarding-dismiss` dropped focus to `BODY`. | `renderLearnDock()` preserves/restores active control focus; `exitPracticeSandbox()` restores focus to `#open-learn`; `#onboarding-dismiss` moves focus to `#view-title` (`tabindex="-1"`). Verified in Chrome CDP + `frontend.test.js`. |
| **F5** | **MAJOR** | Modal Stacking & Dialog Focus (`app.js`) | `Cmd/Ctrl+K` stacked `#cmd-palette` over open `#copilot-dialog`/`#learn-dialog`/`#auth-dialog`/`#workspace-dialog`; Undo/Redo unguarded on auth/workspace dialogs; missing explicit opener capture/restore. | Added `hasOpenModal()` across all 7 dialogs guarding `openCommandPalette()` & `handleGlobalKeydown()`, added `learn-open`/`copilot-open` to `keepsFocus`, and wired explicit opener restore on `close`. Verified `0` stacking in Chrome CDP + `frontend.test.js`. |
| **F6** | **MAJOR** | WCAG 2.2 SC 2.5.7 Keyboard Graph Move (`app.js`) | Canvas node repositioning was pointer-drag only. | Added `ArrowUp/Down/Left/Right` (`20px`; `Shift+Arrow` `40px`) on `.node` updating coordinates, edges/pills, minimap, `save()`, and `pushHistory('Move variable')` while keeping focus on the node. Verified in Chrome CDP (`(60,235) -> (80,275)` + Undo×2 restore) and `frontend.test.js`. |
| **F7** | **MAJOR** | Mobile Nav Clipping (`styles.css`) | At `390px`/`320px`, `.left-rail` hid scrollbars and truncated `Experiments` to `Experim`. | Wrapped `.rail-nav` cleanly at `<= 860px` and hid redundant `.rail-variables #add-node`. Verified all 4 view tabs 100% readable with `0px` horizontal overflow at `390×844` and `320×568`. |
| **F8** | **MAJOR** | Walkthrough & Screenshot Accuracy (`docs/portfolio-walkthrough.md`, `docs/screenshots/`) | 6 UI label/step mismatches (`Start practice`, `Plan experiment`, `confounder_z`, omitted optimizer checkboxes/weights) and Figure 1 caption mismatch (`Marketing & revenue model` vs Kaveri). | Fixed all 6 labels/steps in `docs/portfolio-walkthrough.md`, synced test counts (`319/319`) in `README.md` & walkthrough, and re-captured clean `01-canvas-oxford-mineral.png` (Kaveri in Practice Sandbox with edge pills) and `04-mobile-390-obsidian-aurora.png` (unclipped wrapped nav). |
| **F9** | **MINOR** | Mobile Decision Brief Overflow (`styles.css`) | `#copilot-dialog` overflowed `+7px` horizontally at `320×568`. | Allowed `.copilot-action-btn` and `.copilot-dialog .dec-badge` to wrap. Verified `dlgOverflowX: 0` (`284/284`) at `320×568`. |
| **F10** | **MINOR** | A11y Errors, Spelling & 200% Zoom `⌘K` (`index.html`, `app.js`, `styles.css`) | `[role="alert"]` errors lacked `aria-invalid`/`aria-describedby`; `Colour theme`/`Modelled outcomes` mixed UK/US spelling; `#cmd-palette-btn` disappeared at `<= 860px` (`200%` zoom). | Wired `aria-invalid`/`aria-describedby` for inline errors, standardized `Color theme` and `Modeled outcomes`, and kept compact `#cmd-palette-btn` visible at `<= 860px` (`720×480` verified). |
| **F11** | **MINOR** | Canvas Edge Label Legibility (`app.js`, `styles.css`) | Dashed edge paths sliced through `+ ₹8 Cr` / `− ₹10 Cr` deltas; `.edge-label-bg` CSS was unused. | Rendered `<rect class="edge-label-bg" rx="4">` pill behind every `.edge-label` (`4/4` rendered in Campaign scenario, live-synced on drag/arrow move). Verified in Chrome CDP + `frontend.test.js`. |

---

## 3. Reproducible Performance & Memory Measurements

### Node.js Engine & Packaging Benchmarks (`macOS Darwin 27.3.0 arm64`, Apple M2, `Node v26.15.0`, `512 MB` heap cap)
| Workload | Wall Time (ms) | Heap Used (MB) | Heap Delta (MB) | RSS (MB) |
| --- | ---: | ---: | ---: | ---: |
| Full portable test suite (`scripts/run-tests.mjs`, 27 syntax + tests) | `10,084` | child | n/a | n/a |
| Static artifact build + `--verify` (`26+1` files) | `159.5` | child | n/a | n/a |
| 500-row empirical OLS HC3 ATE (`2` covariates) | `2.96` | `8.80` | `+0.82` | `24.53` |
| 100-point discrete optimizer grid (`2` levers × `10`) | `1.50` | `10.05` | `+0.49` | `26.11` |
| 1,000-row randomized experiment ITT + SRM | `0.82` | `8.82` | `+0.48` | `24.60` |
| 20-node DAG backdoor analysis + path attribution | `6.58` | `15.09` | `+0.89` | `67.74` |

### Browser Performance & Leak Check (`Google Chrome 159.0.8154.113` headless CDP, `1440×900`, clean static bundle)
- **Initial Load:** `FCP 60ms`, `DOMContentLoaded 80ms`, `load 83ms` (`758` initial DOM nodes, `0` console/page errors, `0` external requests).
- **View Switching (10 cycles, 2-rAF paint settle):** `31.7–33.4ms` mean (`p95 <= 34.2ms`) across all 4 views.
- **Practice Sandbox Enter/Exit (Cases 1–4, 2-rAF settle):** `32.5–33.8ms`.
- **Repeated Session Stress (10 full Case 1–4 enter + 4-view switch + Decision Brief open/close + exit cycles, post-GC):** `usedJSHeapSize` `4.27 MB -> 4.57 MB` (`+0.30 MB`), DOM nodes `1296 -> 1127`, CDP `JSEventListeners` `269 -> 253` (**zero DOM or listener leak**).

---

## 4. Remaining Risks, Manual QA Gates & Explicit Limitations (Honest Disclosure)

These gates remain **unverified** on the current host and must **not** be represented as passed:
1. **Live Local LLM Inference:** **Blocked / Unverified**: no local inference binary (`ollama`, `llama-server`) or weights are installed on this host. Only deterministic **Evidence-Only** mode and loopback HTTP fixture contract tests are verified.
2. **Manual Cross-Browser QA:** **Safari** (installed, WebDriver automation intentionally untouched) and **Firefox** (not installed) require manual verification of themes, `<dialog>` focus, SVG marks, and Case 1–4 workflows before any public launch claim.
3. **Manual Assistive Technology & Hardware QA:** Automated WCAG 2.2 AA contrast, target-size, heading, reflow, and keyboard checks passed in Chrome CDP, which does **not** replace manual **macOS VoiceOver / Windows NVDA** screen-reader verification or **physical iOS/Android touch** testing.
4. **Remote CI Runners:** `ci/github-actions-ci.yml` passed all local structural/policy assertions, but remote GitHub Actions matrix execution (`ubuntu`/`macos`/`windows`, Node `22`/`24`) is pending dedicated repository creation in Phase 8C.
5. **Project License & Stray File `./C`:** No `LICENSE` file exists yet (`package.json` remains `"private": true`); owner must choose an explicit license before public repo publication and omit stray 0-byte `./C` when creating the dedicated repo.
6. **Authenticated Local Workstation Boundary:** Remains strictly loopback-only (`127.0.0.1`) and is **not** approved or hardened for public internet deployment.

---

## 5. Launch Readiness Recommendation (For Codex Independent Review)

- **Public Static Portfolio Demo (`0.8.0-rc.1`, `static-offline`, `26+1` verified bundle):** **RECOMMEND CONDITIONAL GO** (pending Codex independent verification of Phase 8B, user acceptance of the open manual Safari/Firefox/VoiceOver/NVDA/touch caveats above, explicit `LICENSE` selection, and explicit Phase 8C hosting/repo/domain authorization).
- **Local Authenticated Workstation (`127.0.0.1`):** **LOCAL-ONLY READY** (explicitly **NO-GO** for public internet hosting).
- **Live Local Model Assist:** **NO-GO / UNVERIFIED** until tested against an actual operator-installed local model runtime.

---

## 6. Post-Audit Hardening & Bounded Product-Value Addendum

Following the Phase 8B audit, a focused P1/P2 remediation pass landed targeted reliability fixes, a bounded Markdown export capability, and automated packaging/verification tooling (with `index.html` inline `<script>` untouched to preserve CSP hash `'sha256-bUzWHG61psHKNdrmp97yNAFOhiBMLlpwDAASWnXvQb0='`):

| Item | Area | Implemented Change & Unit/Frontend Regression Coverage |
| --- | --- | --- |
| **P1 Session Expiry Draft Preservation** | `app.js`, `frontend.test.js` | Extracted `handleSessionExpired(message)` to park any same-owner pending/conflict draft from `serverState.queue.getDraft()` into `serverState.lockedDraft` across all `401` catch paths (`sync-save-copy`, `runLocalModelAssist`, `workspace-select`, `createWorkspace`, `sync-reload`, `savePracticeCopyAsNewWorkspace`, session hydration/revalidation). Verified by same-owner `sync-save-copy` 401 recovery regression test. |
| **P1 Dangling Receipt Cleanup on Node Delete** | `app.js`, `frontend.test.js` | Deleting a node now clears (`edge.empiricalReceipt = null`) on any remaining edge whose `empiricalReceipt.adjustmentSet` referenced the deleted node, preventing permanent HTTP `422` validation failures. Verified against `server/validate.js:validateWorkspaceModel()`. |
| **P1 Experiment MDE Headline Guard** | `copilot-evidence.js`, `copilot-eval.test.js` | Added `'below_practical_mde'` to `FLAG_CODE_CATALOG`, emitted it on `statistically_significant_not_practical` experiment analyses, and updated `renderHeadlineForTemplate()` to scan all `citedItems` rather than only `citedItems[0].detail`. Verified with `[planRef, analysisRef]` ordering regression test. |
| **P1 Workbench Default Restoration** | `app.js`, `frontend.test.js` | `clearSessionWorkbenches()` now restores the 8 default-seeded Experiment Plan / Preview fields (`exp-objective` through `exp-preview-seed`) back to `el.defaultValue` (with canonical fallback) while still clearing all private/session fields to `''`. Verified by Practice Sandbox exit -> immediate sample-size computation regression test. |
| **P1 Sensitivity Input Guard & Download Deduplication** | `app.js`, `frontend.test.js` | Custom sensitivity range addition immediately rejects `min > max` (`Min must be less than or equal to Max.`); deduplicated Blob downloads through `downloadTextFile()` and reused `applyViewportFromModel()` on model import. |
| **P2 Exportable Decision Brief (`.md`)** | `copilot-ui.js`, `app.js`, `styles.css`, `copilot-eval.test.js`, `frontend.test.js` | Added pure deterministic `renderDecisionBriefMarkdown(brief, snapshot, opts)` and `#copilot-export-md` (`Export brief (.md)`) working offline, authenticated, and in Practice Sandbox with zero network calls, zero em dashes, explicit epistemic tags (`[Synthetic]`, `[Stale]`, `[Unverified]`, `[Blocked]`, `[Non-causal]`), and privacy/scope disclaimer excluding raw dataset rows, unit IDs, usernames, and credentials. |

*Note: Combined Gate D verification (`npm run release:check`, `npm run build:source-export`, `npm run e2e:browser`, `npm run bench`) runs on the merged workspace after parallel packaging/QA updates complete.*
