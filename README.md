# Counterfactual

[![Counterfactual CI](https://github.com/ashutosh-ethanhunt/counterfactual/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ashutosh-ethanhunt/counterfactual/actions/workflows/ci.yml)

A graph-first analytical workspace for causal business decisions. Counterfactual separates causal assumptions, observational identification, constrained multi-lever optimization, fixed-horizon experiment design, and deterministic decision briefs inside a zero-dependency JavaScript application.

> **Release Candidate (`0.8.0-rc.1`):** [Open the live public demo](https://counterfactual-gray.vercel.app/). The authenticated local workstation track is strictly loopback-only (`127.0.0.1`). This is not a production multi-tenant hosted service.
>
> **Deployment verification (29 December 2026):** All 27 hosted artifact files and the root response matched the accepted SHA-256 manifest (`95ab196da573245e2b14c4d30f8d89615fde20d79faf353dabe51277f3e42826`) and required security headers, including SVG-specific CSP and HTTPS HSTS. All 11 tested private/server paths returned 404. In an isolated Chrome `159.0.8154.113` live smoke check, all four primary views loaded, Learn completed Case 1 Step 1 (`1/4 verified`) and restored the original workspace untouched on exit, Decision Brief exported a `3,239`-byte deterministic Markdown brief with evidence classifications, both themes worked, compact `390×844` and `320×568` layouts showed `0px` overflow, and `0` console exceptions or external/API requests occurred. GitHub Actions CI runs SHA-pinned workflows across Ubuntu, macOS, and Windows (Node 22 and 24), plus Node `22.13.0` minimum-floor verification and headless Ubuntu Chrome E2E smoke. Manual Safari/Firefox/VoiceOver/NVDA/physical-touch QA remains separate. Production deployment: `dpl_FzekPBmUMjnrG8bDGpa2YA1oAV2f` (Hobby, no paid services enabled). For rollback, redeploy this exact verified artifact; if the initial release must be withdrawn, pause or remove its public alias in the dedicated Vercel project. There is no prior production version.

## Three Distinct Runtime & Release Tracks

Counterfactual separates browser-only portfolio usage from authenticated local storage and optional local model assistance so security and capability boundaries stay explicit:

1. **Public Static Portfolio Demo (`track: public-static-demo`, `runtimeMode: static-offline`)**
   - Packaged by `node scripts/build-static-offline.mjs <output-dir>` as strictly **26 allowlisted browser files** plus **1 verified `release-manifest.json`** (`27` files total).
   - Stamps `<meta name="counterfactual-runtime-mode" content="static-offline">` into the packaged `index.html` and blocks all `/api/v1/*` discovery probes and external network calls across `file://`, local HTTP, HTTPS origins, subdirectory paths (such as `/counterfactual/`), and hosts exposing unrelated `/api` routes.
   - Runs every analytical engine, all four synthetic business cases, the Practice Sandbox, and the deterministic **Evidence-Only Decision Brief** completely offline in the browser. Zero accounts, zero server API, zero SQLite files, zero telemetry, zero remote fonts or CDNs.
2. **Loopback-Only Authenticated Local Workstation (`track: local-authenticated-workstation`, `runtimeMode: local-server`)**
   - Runs on `http://127.0.0.1:4173/` (non-loopback bind hosts are rejected) using Node.js `>= 22.13.0` LTS built-ins (`node:sqlite`, `node:crypto`, `node:http`) with zero external npm dependencies (`dependencies: {}`).
   - Provides local operator-provisioned accounts, OWASP async `scrypt` password hashing (`N=32768, r=8, p=3`), opaque SHA-256-hashed sessions (30 min idle / 12 h absolute expiry), session-bound CSRF, optimistic revision concurrency, SQL `WHERE owner_id = ?` isolation, and WAL-safe online backups.
   - Remains strictly localhost-only. It is **not** configured or certified for public internet exposure.
3. **Optional Local Model Assist (Explicit Opt-In, Unverified Live)**
   - Available only on the authenticated local workstation when a local operator explicitly configures both `COUNTERFACTUAL_LOCAL_MODEL_URL` (literal loopback IP on a distinct port) and `COUNTERFACTUAL_LOCAL_MODEL_NAME` for an installed local Ollama daemon.
   - Disabled by default (`Local model not connected`). Only opaque IDs (`ev-01`, `n-01`, `e-01`), safe enums, and approved aggregate numbers leave the browser, and all displayed numbers are rendered deterministically from local evidence.
   - **Verification status:** The adapter contract, privacy allowlist, and deterministic fallback are verified against loopback HTTP test fixtures only. **Live local model inference is unverified / blocked** on the verification host because no local LLM runtime or model weights are installed.

## Evidence-Backed Capabilities

| Area | Implemented Scope | Verified Guardrails & Boundaries |
| --- | --- | --- |
| **Causal Canvas & v1 Schema** | Interactive DAG editor (`context`, `intervention`, `mediator`, `outcome`, `objective`), `linear` and `log` edge transforms, explicit `do(X = v)` vs `Clear` overrides, Undo/Redo, JSON import/export, Oxford Mineral & Obsidian Aurora themes. | Canonical `schemaVersion: 1` validation rejects cycles, prototype-pollution keys, non-finite inputs, and `log` domain violations before mutating state. Layout-invariant Graph Digest stays distinct from monotonic Workspace Revision. |
| **Backdoor, Attribution & Sensitivity** | Pearl backdoor path analysis, valid adjustment set checks, signed active-scenario vs Reference path attribution waterfalls, and deterministic one-at-a-time sensitivity sweeps. | Attribution reconciles exact scenario deltas under assumed equations. Sensitivity sweeps are explicitly labeled deterministic parameter sweeps, never statistical confidence intervals. |
| **Local Empirical ATE** | In-browser CSV/JSON dataset parsing, naive vs backdoor-adjusted binary ATE estimation, overlap/positivity checks, standardized mean differences (SMD), and HC2/HC3 robust standard errors. | Invalid adjustment sets block causal labeling and mark naive contrasts strictly as non-causal descriptive associations. Empirical estimates never auto-overwrite structural edge coefficients. Raw rows stay in browser RAM only. |
| **Constrained Optimization** | Bounded discrete grid search over manipulable `intervention` variables with variable bounds and unlike-unit weighted budget sums. | Reports exact ties, detects infeasible constraints (`0` feasible grid points) without fabricating recommendations, and creates scenarios only on explicit user click. |
| **Fixed-Horizon Experiments & SRM** | Two-arm 50/50 normal-approximation power/MDE sizing, attrition adjustment, recruitment vs observation window separation, pre-exclusion Pearson chi-square SRM test, and Welch ITT analysis. | Blocks rollout recommendations on SRM failure (`p < 0.01`) or underpowered samples, and treats zero-spanning 95% CIs as inconclusive rather than proof of zero effect. No live traffic assignment. |
| **Explainable Decision Brief** | On-demand synthesis of active model assumptions, scenario deltas, workbench receipts, limitations, read-only navigation jumps, and local **Export brief (.md)** plain-text Markdown download grounded in an immutable `EvidenceSnapshot`. | **Evidence-Only mode** and `.md` export are 100% deterministic, offline, and exclude raw dataset rows, unit IDs, filenames, usernames, and credentials. Optional local Ollama adapter is disabled by default and fixture-tested only (live inference unverified). |
| **4 Synthetic Business Cases & Practice Sandbox** | Guided onboarding and four original synthetic cases (**Kaveri Home Retail**, **Narmada Mart**, **Deccan Fresh**, **Sahyadri Cloud**) with oracle-checked action checkpoints and knowledge checks. | Entering practice snapshots the active workspace in memory, suspends `localStorage` and server autosave (`save()` is a no-op), and restores the original workspace verbatim on **Exit practice**. |
| **Release Packaging & Verification** | Hardened allowlisted static builder (`scripts/build-static-offline.mjs`), SHA-256 `release-manifest.json`, clean source repository exporter (`npm run build:source-export`), end-to-end release checker (`scripts/release-check.mjs`), headless browser E2E runner (`npm run e2e:browser`), reproducible benchmark runner (`npm run bench`), provider-neutral CSP header guide, and standalone CI template (`ci/github-actions-ci.yml`). | Atomic staged builds reject symlinks, runtime `data/` files, and stray files. Zero external npm dependencies (`dependencies: {}`). |

## Architecture & Privacy Boundaries

```mermaid
flowchart TB
  subgraph StaticTrack["Track 1: Public Static Portfolio Demo (static-offline)"]
    SB["26 Allowlisted Browser Files + release-manifest.json"]
    BR1["Browser Runtime (Zero /api/v1/* Probes, connect-src 'none')"]
    ENG1["Deterministic Engines: DAG, Backdoor, ATE, Optimizer, Experiments, Evidence-Only Brief, 4 Synthetic Cases"]
    RAM1["Browser RAM Only: Raw CSV/JSON Rows, Unit IDs, Active Workbench & Practice Sandbox State"]
    LS1["Browser localStorage: Single Local Demo Workspace (Non-Sensitive Data Only)"]
    SB --> BR1
    BR1 --> ENG1
    ENG1 --> RAM1
    ENG1 --> LS1
  end

  subgraph LocalTrack["Track 2: Loopback Authenticated Workstation (127.0.0.1 Only)"]
    BR2["Browser Client (Identity Epoch + AbortController + Session-Only Raw Data)"]
    SRV["Node >= 22.13 Loopback Server (127.0.0.1:4173, scrypt, SHA-256 Sessions, CSRF, owner_id Isolation)"]
    CLI["Local Operator CLI (user-create, reset, disable, legacy-adopt, backup, sessions-revoke-all)"]
    DB["SQLite WAL DB (./data/counterfactual.sqlite, 0600): Canonical Models & Account Hashes Only"]
    OLL["Track 3 (Optional Opt-In): Loopback Ollama Adapter (Opaque IDs Only; Fixture-Tested, Unverified Live)"]
    BR2 -- "Same-Origin /api/v1/* (Canonical Model JSON Only)" --> SRV
    CLI --> DB
    SRV --> DB
    SRV -. "Explicit Operator Env Only" .-> OLL
  end
```

## Supported Runtime & Verified Commands

- **Offline browser mode:** Modern desktop or mobile browser (no Node.js runtime, server, or account required). Release candidate `0.8.0-rc.1` browser QA verified on **Google Chrome `159.0.8154.113`** across static HTTP (root `/` and `/counterfactual/` subpath with decoy `/api/v1/health`), `file://`, loopback server, both themes (`Oxford Mineral` / `Obsidian Aurora`), `1440x900` / `1024x768` / `1280x680` / `390x844` / `320x568` / `200%` zoom (`0px` horizontal overflow), `prefers-reduced-motion: reduce`, and keyboard navigation with `0` console or page exceptions.
- **Local server, CLI, build & verification:** **Node.js `>= 22.13.0` LTS** with built-in `node:sqlite` and `node:crypto`. Zero external npm dependencies (`dependencies: {}`). Release candidate `0.8.0-rc.1` verified on **Node `v24.22.3`**, **Node `v26.15.0`**, and GitHub Actions (`Ubuntu`/`macOS`/`Windows` × Node `22`/`24`, plus Node `22.13.0` floor and Ubuntu Chrome E2E): `27/27` production JS modules syntax-checked, `340/340` tests passing (`0` failed, `0` skipped; measured non-VM module coverage `92.08%` lines, `80.04%` branches, `96.54%` functions — VM-loaded `app.js` is excluded from Node's coverage table).

### Run Verification & Release Checks

```sh
# 1. Syntax-check production JS modules and run the automated test suite
npm test

# 2. Full release-readiness gate: runtime floor, zero deps, syntax + tests,
#    26+1 static artifact build/manifest verification, subpath + decoy-health smoke,
#    authenticated loopback two-account isolation/backup/revocation smoke, and CI template check
npm run release:check

# 3. Export a clean dedicated source repository tree (excludes runtime data/, backups, stray files)
npm run build:source-export

# 4. Run automated headless browser end-to-end verification against the packaged static bundle
npm run e2e:browser

# 5. Run reproducible Node.js analytical engine and packaging benchmarks
npm run bench
```

### Build & Verify the Public Static Portfolio Demo

Never serve the project root directory with a generic static file server (doing so could expose `data/`, backups, or server modules). Always build and serve only the verified allowlisted bundle:

```sh
# Build into a clean nonexistent or empty directory (26 browser files + release-manifest.json)
node scripts/build-static-offline.mjs ./dist-static

# Independently verify file set, SHA-256 digests, inline CSP hash, and forbidden-pattern scan
node scripts/build-static-offline.mjs --verify ./dist-static
```

See [docs/static-hosting-headers.md](docs/static-hosting-headers.md) for the provider-neutral HTTP security headers (`Content-Security-Policy` with exact inline theme script hash `'sha256-bUzWHG61psHKNdrmp97yNAFOhiBMLlpwDAASWnXvQb0='`, `connect-src 'none'`, `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`) and subdirectory hosting notes.

### Run the Loopback-Only Authenticated Local Workstation

1. Provision a local account (interactive no-echo TTY prompt or `--password-stdin`; passwords are 12 to 128 characters and are never passed as CLI arguments):
   ```sh
   node server/index.js user-create --username analyst --display-name "Lead Analyst"
   ```
2. Start the loopback server (`127.0.0.1:4173` by default; override port with `PORT`):
   ```sh
   node server/index.js
   # or
   npm start
   ```
3. Open `http://127.0.0.1:4173/` and sign in, or select **Use browser-local workspace** to stay offline without signing in.

#### Operator CLI Commands (Local Filesystem Trust Only)

```sh
node server/index.js user-list
node server/index.js user-reset-password --username analyst
node server/index.js user-disable --username analyst
node server/index.js legacy-preview
node server/index.js legacy-adopt --username analyst --backup ./backups/pre-adopt.sqlite
node server/index.js backup --out ./backups/counterfactual-snapshot.sqlite
node server/index.js sessions-revoke-all
```

#### Optional Local Model Opt-In (Unverified Live; Fixture-Tested Contract Only)

To opt into a locally installed Ollama daemon on loopback, start the local server with both variables set:

```sh
COUNTERFACTUAL_LOCAL_MODEL_URL=http://127.0.0.1:11434 \
COUNTERFACTUAL_LOCAL_MODEL_NAME=llama3.2:3b \
node server/index.js
```

Unset either variable and restart `node server/index.js` to return to default Evidence-Only mode.

## Privacy, Storage & Scientific Scope Limits

- **Browser `localStorage` caveat:** In static/offline mode, your local demo workspace is stored in browser `localStorage` for single-profile convenience only. It is **not** encrypted storage and **not** secure cloud persistence. Use synthetic or non-sensitive data only in the public static demo.
- **Session-only analytical data:** Raw uploaded CSV/JSON datasets, unit IDs, empirical ATE sessions, optimizer searches, experiment analyses, and Practice Sandbox state stay strictly in browser RAM. They are never written to `localStorage`, `sessionStorage`, SQLite, backups, server logs, or exported model JSON.
- **Synthetic business case disclaimer:** **Kaveri Home Retail**, **Narmada Mart**, **Deccan Fresh**, and **Sahyadri Cloud** are 100% invented synthetic businesses with deterministic synthetic datasets created solely for interactive analytical practice. They do not represent real companies, real customer records, or empirical business performance.
- **Scientific scope limits:**
  - Structural DAG evaluations follow assumed equations; sensitivity sweeps are deterministic one-at-a-time parameter sweeps, not probabilistic confidence intervals.
  - Local empirical ATE estimation supports independent-unit binary treatments only (no panel, clustered, instrumental-variable, or difference-in-differences estimators). Backdoor identification is conditional on the drawn DAG and cannot eliminate unmeasured confounding.
  - Decision optimization performs bounded discrete grid search over explicitly specified candidate levels, not continuous global optimization.
  - Experiment tools perform fixed-horizon two-arm normal-approximation sizing and ITT analysis (no sequential or adaptive stopping, and no live experiment execution).

## Open Decisions & Known Verification Limits

- **MIT license:** See [LICENSE](LICENSE). The package remains `private` to prevent accidental npm publication. Historical audit documents and the source-export tooling retain the pre-license `owner-decision-required` provenance label; that is not the repository licensing status. Zero third-party company/academic logos and zero remote font CDN assets are bundled.
- **Live local model inference:** Blocked/unverified on the verification host (no local Ollama runtime or model weights installed). Only Evidence-Only mode and loopback HTTP fixture contracts are verified.
- **Manual cross-browser, assistive-tech, and touch QA still open:**
  - **Safari (macOS)** and **Firefox** require manual verification before public launch (automated browser QA covered Google Chrome `159.0.8154.113` only).
  - **Screen readers (VoiceOver / NVDA)** require manual verification across dialogs, live regions, and canvas controls; automated ARIA and keyboard checks do not constitute full WCAG 2.2 AA certification.
  - **Physical touch devices (iOS / Android)** require manual drag, pan, and scroll testing beyond Chrome device emulation.
- **Remote GitHub Actions CI:** Active on the dedicated repository with all Actions pinned to 40-character commit SHAs and `persist-credentials: false`, running the 6-job cross-platform matrix (Ubuntu/macOS/Windows × Node 22/24), exact Node `22.13.0` floor verification, and Ubuntu headless Chrome E2E smoke.
- **No blanket security certification:** Automated verification (`27/27` syntax, `340/340` tests) and Chrome QA do not constitute an external penetration test or internet-readiness certification for the local Node + SQLite server.

## Release Candidate Changelog (`0.8.0-rc.1`)

- **Release packaging & runtime track isolation:** Added hardened atomic `scripts/build-static-offline.mjs` (exact 26 allowlisted browser files + SHA-256 `release-manifest.json`), stamped `static-offline` runtime mode with loopback-only probe guard in `workspace-client.js`, added `scripts/release-check.mjs`, clean source exporter (`npm run build:source-export`), automated browser E2E (`npm run e2e:browser`), reproducible benchmark script (`npm run bench`), provider-neutral security header specification (`docs/static-hosting-headers.md`), standalone dedicated-repo CI template (`ci/github-actions-ci.yml`), and release ADR (`docs/adr/0005-release-readiness-and-deployment-tracks.md`).
- **Interactive learning & synthetic cases:** Added four independently oracle-checked synthetic business cases and an isolated in-memory Practice Sandbox (`learning-cases.js`, `learning-engine.js`, `learning-ui.js`).
- **Explainable Decision Brief:** Added deterministic Evidence-Only Decision Brief with local plain-text **Export brief (.md)** download (`copilot-evidence.js`, `copilot-ui.js`) plus opt-in loopback Ollama adapter contract (`server/copilot-adapter.js`, fixture-verified only).
- **Authenticated local workstation & analytical core:** Loopback-only Node `>= 22.13` + `node:sqlite` multi-account server with OWASP `scrypt`, SHA-256 sessions, CSRF, owner isolation, WAL-safe backups, canonical `schemaVersion: 1` DAG engine, backdoor identification, empirical ATE, bounded optimization, and fixed-horizon experiment sizing/SRM/ITT analysis.

## Documentation Index

- [docs/portfolio-walkthrough.md](docs/portfolio-walkthrough.md): End-to-end Kaveri Home Retail walkthrough, short tours of Cases 2 through 4, screenshots in both themes, click sequence, and 60 to 90 second demo script.
- [docs/interview-talking-points.md](docs/interview-talking-points.md): Portfolio summary and 3 to 5 minute technical interview talking points covering architectural trade-offs and scope boundaries.
- [docs/release-checklist.md](docs/release-checklist.md): Release track matrix, threat model comparison, local backup/restore/rollback runbook, asset rights inventory, and open manual QA checklist.
- [docs/static-hosting-headers.md](docs/static-hosting-headers.md): Provider-neutral CSP, inline script hash, and subdirectory hosting configuration.
- [docs/architecture.md](docs/architecture.md): Local authentication, SQLite v2 migration, identity-epoch frontend isolation, Decision Brief, and Practice Sandbox architecture.
- [docs/api.md](docs/api.md): `/api/v1` local authentication and owner-scoped workspace HTTP contract.
- [docs/adr/0005-release-readiness-and-deployment-tracks.md](docs/adr/0005-release-readiness-and-deployment-tracks.md): ADR governing release tracks, packaging boundaries, and repository hygiene.
- [CONTEXT.md](CONTEXT.md): Canonical domain glossary.
