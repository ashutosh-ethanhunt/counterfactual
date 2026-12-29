# Counterfactual · Release Readiness Checklist & Operations Runbook (`0.8.0-rc.1`)

This runbook governs the Phase 8A **local release candidate** (`0.8.0-rc.1`). It does **not** authorize public deployment, remote repository creation, or exposing the local authenticated server beyond `127.0.0.1`.

## 1. Release Track & Artifact Matrix

| Artifact / Track | Exact Contents | May Contain Sensitive User Data? | Allowed Distribution |
| --- | --- | --- | --- |
| **Public Static Portfolio Demo** (`node scripts/build-static-offline.mjs <dir>`) | Strictly the **26 allowlisted browser files** (`index.html` stamped `static-offline`, `styles.css`, 19 browser `.js` modules, 5 SVG marks/favicons in `assets/`) + **1 reviewed `release-manifest.json`** (`27` files total). | **No.** Verified by exact file-set traversal, SHA-256 manifest, and forbidden-pattern scan. | Safe for future static-only portfolio hosting after Phase 8B authorization and license decision. |
| **Sanitized Dedicated-Repo Source Export** (`node scripts/build-source-export.mjs <dir>`) | Strictly allowlisted source & portfolio files: browser/server `.js`, `*.test.js`, `index.html`, `styles.css`, `package.json`, `.gitignore`, `.gitattributes`, `README.md`, `CONTEXT.md`, `assets/*.svg`, `scripts/*`, `ci/github-actions-ci.yml`, `docs/*.md`, `docs/adr/*.md`, `docs/screenshots/*.png`, plus `source-export-manifest.json` (`licenseStatus: "owner-decision-required"`). Strictly excludes `.orchestration/`, `.unlazy/`, `data/`, `backups/`, `dist*`, `scratch/`, `.DS_Store`, `C`, `COLLABORATION.md`, `CONTINUE.md`, `ANTIGRAVITY_REVIEW_AND_PLAN.md`, `GEMINI*.md`, `AGENTS.md`, `RELEASE_ROADMAP.md`, `*.sqlite*`, `.env*`, `*.log`. | **No.** Verified by `--verify` exact file-set equality, SHA-256 hashes, forbidden-entry check, and zero absolute host-home paths scan. | Clean staging export for a dedicated source repository after Phase 8B owner review and license selection. |
| **Local Runtime State** (`data/`, `backups/`, browser `localStorage`) | SQLite database (`data/counterfactual.sqlite*`), operator backups, and local browser models. | **Yes.** May hold private models, local account hashes, and session hashes. | **Never** commit, publish, or serve via a generic file server. |

## 2. Repository Boundary & Dedicated CI Installation (Post-Authorization)

- **Observed Git root on current workstation:** `git rev-parse --show-toplevel` resolves to the parent `Downloads` folder, **not** `Counterfactual/`.
- **Hard rule:** Never run `git init`, `git add`, `git commit`, `git push`, or edit `.gitignore`/workflows inside that parent directory.
- **Installing CI after a dedicated Counterfactual repository is explicitly authorized (Phase 8B):**
  1. Generate and verify a clean source export with `node scripts/build-source-export.mjs <empty-output-dir>` and `node scripts/build-source-export.mjs --verify <empty-output-dir>` (strictly excluding `data/`, `backups/`, `.orchestration/`, `.unlazy/`, `dist*`, `.DS_Store`, `C`, and internal handoff/agent files).
  2. Copy `ci/github-actions-ci.yml` to `.github/workflows/ci.yml` inside that dedicated repository and add the owner-chosen `LICENSE` file.
  3. Confirm repository settings enforce branch protection on `main` requiring all CI matrix jobs to pass before merge.
  4. Keep GitHub Actions token permissions at minimal `contents: read`; zero secrets are required for CI.

## 3. Threat Model: Localhost Workstation vs. Public Internet Exposure

| Boundary | Public Static Portfolio Demo | Local Authenticated Workstation (`127.0.0.1`) | Public Authenticated Server (Deferred, NOT Built) |
| --- | --- | --- | --- |
| Network exposure | Static HTTPS files via CDN/static host (browser executes locally). | Loopback `127.0.0.1` only; non-loopback binds rejected. | Requires TLS, trusted reverse proxy, WAF/edge rate limiting, and explicit architecture review. |
| Authentication & accounts | None. Zero `/api/v1/*` requests (`static-offline` mode + loopback guard). | Operator CLI accounts, OWASP async `scrypt`, opaque SHA-256 sessions, session-bound CSRF, SQL `owner_id` isolation. | Requires hardened recovery/MFA, distributed session/throttle store, audit logging, and operational key management. |
| Data persistence & privacy | Browser `localStorage` only (single browser profile; NOT encrypted cloud storage). Uploaded CSV/JSON rows remain strictly in browser RAM. | Local SQLite (`0600`) for canonical models only; raw uploaded datasets remain strictly in browser RAM. | Requires formal privacy policy, encryption at rest/in transit, retention/deletion workflows, and legal compliance. |
| Optional local LLM | Disabled (`Evidence-Only` deterministic Decision Brief only). | Opt-in loopback Ollama only (`127.0.0.1`/`[::1]`, distinct port, opaque payload). **Live inference currently unverified.** | Deferred; requires separate provider privacy, abuse, and cost architecture. |

> **No blanket certification:** Passing automated tests and Chrome CDP QA does **not** constitute an external penetration test, compliance certification, or internet-readiness sign-off for the local Node/SQLite server.

## 4. Local Operations, Backup, Restore & Rollback Runbook

### Run & Verify Locally
```sh
# 1. Full syntax checks, unit/integration suite, static artifact + source export verification, and local server/offline smoke
npm run release:check

# 2. Build a clean verified public static-demo folder (destination must be nonexistent or empty)
node scripts/build-static-offline.mjs ./dist-static

# 3. Build and verify a sanitized dedicated-repository source export (destination must be nonexistent or empty)
node scripts/build-source-export.mjs ./dist-source-export
node scripts/build-source-export.mjs --verify ./dist-source-export

# 4. Run reproducible portable Chrome CDP browser E2E verification and performance benchmarks
npm run e2e:browser
npm run bench

# 5. Run the loopback-only authenticated local workstation
node server/index.js user-create --username analyst --display-name "Lead Analyst"
npm start
```

### Backup, Restore & Rollback (Authenticated Local Server)
1. **Online WAL-safe backup (before upgrades or schema migrations):**
   ```sh
   node server/index.js backup --out ./backups/pre-upgrade-0.8.0-rc.1.sqlite
   ```
   Verifies `PRAGMA integrity_check` and `PRAGMA foreign_key_check` automatically and sets `0600` on the created backup file without modifying existing parent directory permissions.
2. **Rollback / restore from backup:**
   - Stop the running `node server/index.js` process cleanly (`SIGINT`/`SIGTERM`).
   - Move the current `./data/counterfactual.sqlite` (and any `-wal`/`-shm` sidecars) aside to a timestamped archive file.
   - Copy the verified backup `.sqlite` file to `./data/counterfactual.sqlite` (`chmod 600`).
   - Immediately revoke all sessions carried inside the restored snapshot so stale cookies cannot be replayed (passing the same `COUNTERFACTUAL_DB_PATH` or `COUNTERFACTUAL_DATA_DIR` env var if a custom path was configured):
     ```sh
     node server/index.js sessions-revoke-all
     ```
   - Restart `node server/index.js` and verify `/api/v1/health` and sign-in.
3. **Static demo rollback:** Because the static demo is an immutable versioned folder with `release-manifest.json`, rolling back a future static deployment simply repoints the static host to the previously verified immutable artifact hash.

## 5. Future Gated CD Outline (Phase 8B: Documentation Only, Zero Live Integration)

No automatic deployment or live hosting provider integration is active in Phase 8A. When Phase 8B authorizes static portfolio hosting:
1. **Manual approval gate:** Maintainer selects a tagged release candidate (e.g., `v0.8.0-rc.1`) after CI passes across the Node matrix.
2. **Immutable hashed artifact:** Build via `node scripts/build-static-offline.mjs` and verify `release-manifest.json` SHA-256 digests match the CI artifact.
3. **Staging / preview smoke:** Deploy the static folder to an isolated preview URL with the HTTP security headers from `docs/static-hosting-headers.md` (including `frame-ancestors 'none'` and the exact CSP inline script SHA-256 hash); verify `0` console errors, `0` `/api/v1/*` requests, `0` external network requests, both themes, and subdirectory base-path compatibility if applicable.
4. **Independent sign-off & promotion:** Confirm manual Safari/Firefox/assistive QA status is disclosed honestly, promote the verified immutable artifact, run post-deploy smoke checks, and retain the prior artifact for instant rollback.

## 6. License, Font, Brand Mark & Asset Rights Inventory

| Asset Category | Files / Origin | Current Rights / License Status | Action Needed Before Public Release (Phase 8B) |
| --- | --- | --- | --- |
| Application & server JS/HTML/CSS/tests/docs | All `*.js`, `server/*.js`, `scripts/*.mjs`, `index.html`, `styles.css`, `docs/*` | Original project code authored in this workspace. **No `LICENSE` file exists yet** (`package.json` has `"private": true` and no `"license"` field). | **Owner decision required:** Choose and add an explicit license (e.g., MIT, Apache-2.0, or All Rights Reserved) and copyright notice before making any repository public. |
| Typography / Fonts | `styles.css` references `'Space Grotesk'`, `'Inter'`, `'IBM Plex Mono'` with system font fallbacks. | **Zero font binaries bundled and zero remote font CDN calls.** Renders installed system/local fonts cleanly with native fallbacks. | None required for current local-stack setup; if self-hosted `.woff2` fonts are ever added later, bundle their OFL licenses explicitly. |
| Brand marks & favicons | `assets/divergence-mark*.svg`, `assets/favicon-*.svg` | Original project SVG marks exported from the project's Figma workspace (Oxford Mineral & Obsidian Aurora). | Confirm ownership/usage statement alongside chosen project license; no third-party company or academic logos exist. |
| Business cases & synthetic datasets | `learning-cases.js`, `dataset.js` | 100% original invented synthetic businesses (Kaveri Home Retail, Narmada Mart, Deccan Fresh, Sahyadri Cloud) and deterministic synthetic datasets. | Retain explicit synthetic disclosures; zero real company data or proprietary third-party datasets. |
| Dependencies | `package.json` (`"dependencies": {}`) | **Zero external npm dependencies.** Relies solely on Node.js built-ins and browser Web APIs. | None. |

## 7. Known Limits & Open Manual QA Checklist (Honest Disclosure)

- **Live local Ollama inference:** **Blocked / Unverified** on this workstation because no local LLM binary (`ollama`, `llama-server`, etc.) or model weights are installed. Only the Evidence-Only Decision Brief and local loopback HTTP adapter fixture contract are verified.
- **Cross-browser & assistive hardware checks still pending manual execution:**
  - **Safari (macOS):** Installed on host, but WebDriver automation (`AllowRemoteAutomation`) is disabled and intentionally left unchanged. Manual check required: open clean static candidate and local server in Safari, verify light/dark themes, SVG marks, `<dialog>` modals, Case 1–4 playthrough, and `0` console errors.
  - **Firefox:** Not installed on current host; manual verification required on a machine with Firefox.
  - **Screen readers (macOS VoiceOver / Windows NVDA):** Automated ARIA/focus/keyboard/target-size checks passed in Chrome CDP, which does **not** replace manual screen-reader navigation testing across dialogs, live regions, and canvas controls.
  - **Physical touch devices (iOS/Android):** Narrow `390px`/`320px` and `200%` zoom layouts were verified in Chrome device emulation; real capacitive touch dragging and pinch/scroll ergonomics require physical device QA.
- **Scientific scope:** Independent-unit binary ATE only (no panel/clustered/IV/DiD estimators); bounded discrete structural grid optimization (not global continuous optimization); fixed-horizon two-arm normal-approximation experiment sizing/ITT (no sequential/adaptive stopping).
