# ADR 0001 · Zero-Dependency Node HTTP Server + Built-In `node:sqlite` for Local Durable Workspaces

- **Date:** 2026-12-28
- **Status:** Accepted (Phase 5A)

## Context

Counterfactual needs to evolve from a browser-only `localStorage` prototype into a locally runnable, durable, multi-workspace application with versioned REST APIs, optimistic concurrency, and reliable autosave — while preserving:
1. Direct `file://` and generic static-host offline functionality.
2. Exact reuse of the existing UMD causal modules (`schema.js`, `workspace-store.js`, `engine.js`, `causal-graph.js`) with zero duplicated math or parallel model schemas.
3. Portability across macOS, Linux, and Windows without fragile native C++ build toolchains or unnecessary third-party dependency sprawl.

## Options Considered

### Option A: Zero-dependency Node `node:http` + built-in `node:sqlite` (`DatabaseSync`) — **Chosen**
- **Pros:**
  - Zero external packages (`0` npm dependencies, zero `node_modules`, zero native `node-gyp` compilation failures across OSes).
  - Real ACID SQLite database with WAL mode, `BEGIN IMMEDIATE` atomic compare-and-swap transactions, parameterized statements, `PRAGMA user_version`, and consistent online `VACUUM INTO` backups.
  - Directly `require()`s existing CommonJS/UMD modules (`schema.js`, `workspace-store.js`, `engine.js`, `causal-graph.js`).
  - Verified present on both project runtimes (`Node v24.22.3` on Codex and `Node v26.15.0` on Antigravity; supported on Node `>= 22.13`).
- **Cons:**
  - Requires Node.js with `node:sqlite` (documented explicitly as the minimum compatible runtime; offline browser mode still works with zero Node server).
  - Manual HTTP routing and header helpers (small and transparent for 5 endpoints).

### Option B: Express/Fastify + `better-sqlite3`
- **Pros:** Mature middleware ecosystem.
- **Cons:** Adds dozens of transitive dependencies, requires native C++ ABI compilation (`better-sqlite3`) on every Node major version/OS, and pulls in framework boilerplate unnecessary for a 5-endpoint single-user local server.

### Option C: JSON Files on Disk
- **Pros:** No SQLite API needed.
- **Cons:** Fails the requirement for real relational persistence, lacks atomic multi-table compare-and-swap transactions and indexed workspace summaries, and is prone to partial-write corruption and concurrent-writer races.

### Option D: Python (`http.server` + `sqlite3`)
- **Pros:** Built-in SQLite.
- **Cons:** Cannot directly execute Counterfactual's existing JS `CausalSchema` and `CausalWorkspaceStore.validateAllScenarios()` validators without duplicating validation/evaluation logic across two languages.

## Decision

Adopt **Option A**: a minimal, dependency-free Node.js HTTP server (`server/index.js`, `server/http.js`) backed by built-in `node:sqlite` (`server/store.js`, `server/migrations.js`) and strict boundary validation (`server/validate.js`) reusing the existing UMD schema/engine modules.

## Consequences

- Minimum supported server runtime is **Node.js >= 22.13 LTS** with `node:sqlite` (verified on `v24.22.3` and `v26.15.0`); `server/store.js` fails fast with an explicit upgrade message if `node:sqlite` is unavailable.
- Offline `file://` and static-host modes remain 100% unaffected and require no Node runtime.
- Moving to Phase 5B (authentication, multi-user tenancy, or external Postgres) requires replacing only the repository/auth layers behind the stable `/api/v1` contract.
