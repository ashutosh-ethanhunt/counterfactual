# ADR 0005: Release Readiness, Deployment Tracks, and Repository Boundaries

## Status
Accepted (Phase 8A Release Candidate `0.8.0-rc.1`; pre-launch, no publication or deployment authorized)

## Date
2026-12-29

## Context
Counterfactual has completed Phases 0 through 7: deterministic causal DAG evaluation, canonical `schemaVersion: 1` models, backdoor identification, path attribution and sensitivity sweeps, local empirical ATE estimation, bounded multi-variable optimization, fixed-horizon experiment design and ITT/SRM analysis, a loopback-only authenticated Node + SQLite workspace server (`127.0.0.1`), an explainable Decision Brief with an optional fixture-verified loopback Ollama adapter, and four independently oracle-checked synthetic business cases running inside an isolated Practice Sandbox.

Before any portfolio publication or dedicated repository creation (Phase 8B), three release-engineering risks must be closed explicitly:
1. **Static build hygiene:** `scripts/build-static-offline.mjs` previously copied allowlisted files into any existing directory without rejecting stray pre-existing files, source subdirectories, or symlinks, and produced no cryptographic manifest.
2. **Public static runtime isolation:** `workspace-client.js:canProbeServer()` previously returned `true` for any `http:` or `https:` origin. If the static bundle were hosted on a public HTTPS origin (or a subpath such as `/counterfactual/`) that happened to answer `/api/v1/health`, the static demo would issue unintended API discovery probes.
3. **Repository boundary:** Running `git rev-parse --show-toplevel` inside `Counterfactual/` resolves to the user's broader parent `Downloads` directory rather than a dedicated project repository. No build, test, CI template, or documentation step may alter or commit into that parent Git repository.

## Decision

### 1. Three Explicitly Distinct Runtime & Release Tracks
Counterfactual separates its capabilities into three non-overlapping tracks that must never be conflated:

1. **Public Portfolio Demo Candidate (`track: public-static-demo`, `runtimeMode: static-offline`)**
   - Contains strictly the **26 allowlisted browser files** derived from `STATIC_ALLOWLIST` plus **1 explicitly reviewed `release-manifest.json`** (`27` files total), built via staged atomic assembly in `scripts/build-static-offline.mjs`.
   - Stamps `<meta name="counterfactual-runtime-mode" content="static-offline">` into the packaged `index.html` while keeping the inline theme bootstrap `<script>` byte-identical so its CSP SHA-256 hash remains invariant.
   - Guarantees **zero network probes** to `/api/v1/*` or any external origin across `file://`, local static HTTP, simulated public HTTPS origins, subdirectory base paths (e.g., `/counterfactual/`), and origins exposing a decoy `/api/v1/health` endpoint.
   - Runs every analytical engine, all four synthetic business cases, and the deterministic **Evidence-Only Decision Brief** locally in the browser. Browser `localStorage` holds only the visitor's local demo workspace and is explicitly documented as browser-local convenience storage (never cloud storage or encrypted multi-user persistence). Visitors are instructed to use synthetic or non-sensitive data only.
   - Includes zero user accounts, zero server API, zero SQLite files, zero telemetry/analytics, zero live LLM features, and zero external CDN assets.

2. **Authenticated Local Workstation (`track: local-authenticated-workstation`, `runtimeMode: local-server`)**
   - Uses the existing loopback-only Node.js (`>= 22.13` LTS) HTTP server bound strictly to `127.0.0.1` with built-in `node:sqlite`, operator-provisioned accounts (`server/index.js`), OWASP async `scrypt` (`N=32768, r=8, p=3`), opaque SHA-256-hashed sessions, session-bound CSRF, and SQL `WHERE owner_id = ?` isolation.
   - Browser auto-discovery (`CausalWorkspaceClient.canProbeServer(location, document)`) requires **both** `runtimeMode !== 'static-offline'` **and** an explicit loopback `http:` origin (`127.0.0.1` or `localhost`, matching `server/http.js` host checks). Arbitrary remote `http:` or `https:` origins are never probed.
   - Remains strictly localhost-only. It is **not** certified or configured for public internet exposure. Public multi-user hosting is deferred to a separate architectural phase requiring TLS termination, trusted reverse-proxy design, distributed rate limiting, secret/session architecture, privacy/legal review, and explicit owner authorization.

3. **Optional Local Model Assist (Explicit Operator Opt-In, Unverified Live)**
   - Available only on the authenticated local server when an operator explicitly sets both `COUNTERFACTUAL_LOCAL_MODEL_URL` (literal loopback IP + distinct port) and `COUNTERFACTUAL_LOCAL_MODEL_NAME` for a locally installed Ollama daemon.
   - Disabled by default (`Local model not connected`). Adapter contract, privacy allowlist, and fallback behavior are verified against local loopback HTTP test fixtures only; live model inference remains **unverified / blocked** until an operator installs a local runtime and weights.

### 2. Release Candidate Version Proposal
- Propose **`0.8.0-rc.1`** in `package.json` (upgrading from `0.5.1-alpha.1` set during Phase 5B).
- **Rationale:** Reflects completed Phases 5B, 6, 7, and 8A release engineering while deliberately withholding `1.0.0` until Phase 8B addresses open licensing, manual cross-browser (Safari/Firefox) and assistive-technology (VoiceOver/NVDA) QA, physical touch QA, and any authorized public demo hosting decision.

### 3. Safe Packaging & Artifact Boundaries
- **Public static demo artifact (`dist-static` or caller-specified clean directory):** Strictly the 26 allowlisted browser files + `release-manifest.json`. Retains **zero** user data, zero credentials, zero SQLite/WAL/SHM files, zero server modules, zero tests, zero private collaboration boards (`COLLABORATION.md`, `CONTINUE.md`, `GEMINI_*.md`), zero dotfiles, zero source maps, and zero absolute host paths.
- **Standalone local source/dev repository export (future dedicated repo):** Project source, tests, scripts, `assets/`, `docs/`, `ci/github-actions-ci.yml`, `README.md`, `CONTEXT.md`, `package.json`, `.gitignore`. Excludes `data/`, `backups/`, `dist*`, `.orchestration/`, `*.sqlite*`, `.env*`, `.DS_Store`, `*.log`, `scratch/`. Must never contain personal workspaces or real credentials.
- **Local runtime state (never packaged or committed):** `data/counterfactual.sqlite*`, `backups/*.sqlite`, and browser `localStorage`. These **may** retain sensitive user workspace models and local account hashes; they stay strictly excluded via `.gitignore` and build allowlists.
- **Parent Git repository safety:** Because `git rev-parse --show-toplevel` resolves outside `Counterfactual/`, no Git commands that mutate index/history/config are executed, and no workflow files are placed in the parent directory. `ci/github-actions-ci.yml` is stored inside `Counterfactual/` as a ready-to-install template for `.github/workflows/ci.yml` once a dedicated Counterfactual repository is authorized.

## Alternatives Considered
1. **Runtime-only detection via `/api/v1/health`:** Rejected because a static portfolio host sharing a domain with unrelated `/api` routes (or a reverse proxy returning JSON) could trigger unintended probes or misleading auth state. Build-time `static-offline` stamping plus loopback-only `canProbeServer()` provides defense in depth.
2. **Copying into an existing output directory with `rm -rf` cleanup:** Rejected because recursive deletion on a caller-supplied path risks destructive data loss if misconfigured (e.g., passing `..`, source directories, or symlinked folders). Requiring an empty/nonexistent verified path (or explicit clean staging with atomic rename and zero `rm -rf` on user directories) eliminates destructive failure modes.
3. **Auto-publishing or adding a deployment workflow now:** Rejected by scope boundary. Publishing, domain selection, hosting provider choice, and license selection require explicit human authorization in Phase 8B.

## Consequences
- Every static portfolio build is deterministic, self-verifying (SHA-256 manifest + traversal check), subdirectory-safe (relative asset URLs), and provably incapable of calling `/api/v1/*` or external origins.
- Local authenticated server mode retains full Phase 5B/6/7 functionality on `http://127.0.0.1:<port>` without relaxing any security invariant.
- Clear operator runbooks, CI template, and license/QA blockers are documented transparently ahead of Phase 8B.
