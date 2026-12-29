# ADR 0002 · Local Operator-Provisioned Accounts, Native Async `scrypt`, Opaque Hashed Sessions, and Explicit Legacy Adoption

- **Date:** 2026-12-28
- **Status:** Accepted (Phase 5B)

## Context

Phase 5A introduced a single-user loopback workspace server with SQLite persistence and a process-global CSRF token. Phase 5B requires genuine authentication, owner-level workspace isolation across multiple local accounts, safe session/CSRF boundaries, and non-destructive migration of existing Phase 5A workspaces — while remaining loopback-only, zero-dependency, and 100% compatible with standalone offline (`file://`) usage.

## Options Considered

### 1. Account Provisioning: Local Operator CLI vs. Public Web Signup / Hardcoded Demo Accounts
- **Chosen:** Local operator CLI (`node server/index.js user-create | user-reset-password | user-list | legacy-preview | legacy-adopt | backup | sessions-revoke-all`) using no-echo TTY prompt or piped stdin (`--password-stdin`).
- **Rejected:** Public web signup (creates unwanted unauthenticated account-creation surface on local workstations without email verification) and hardcoded default accounts/passwords (unacceptable credential risk).

### 2. Password Hashing: Native Async `node:crypto` `scrypt` vs. Native `argon2`/`bcrypt` npm Packages
- **Chosen:** Native asynchronous `crypto.scrypt` following the **OWASP Password Storage Cheat Sheet scrypt work-factor ladder**: `N = 32768 (2^15)`, `r = 8`, `p = 3`, `keylen = 32`, `maxmem = 64 MiB`, unique 16-byte salt, self-describing versioned format `scrypt$v1$n=32768,r=8,p=3$<salt>$<hash>`.
- **Tradeoff:** Preserves Counterfactual's zero-dependency, zero-native-compilation architecture across macOS, Linux, and Windows while meeting current OWASP minimum scrypt work factors (`32 MiB` memory per hash, `p = 3`). Versioned hash prefixes allow future parameter upgrades or migration to Argon2id without schema changes.

### 3. Sessions & CSRF: Opaque DB-Backed Hashed Sessions + Per-Session CSRF vs. Stateless JWTs
- **Chosen:** 256-bit opaque random session tokens stored in SQLite only as `SHA-256(token)` with `HttpOnly; SameSite=Strict; Path=/api/v1` cookies, explicit idle (30m) and absolute (12h) expiration, immediate atomic revocation on logout and password reset, in-transaction write re-verification, and per-session `csrf_token` (plus dedicated `cf_preauth_csrf` cookie+header for unauthenticated login).
- **Rejected:** Stateless JWTs (cannot be revoked immediately on logout or password reset without maintaining a server-side revocation list anyway) and process-global CSRF tokens (cannot defend against cross-session replay in a multi-user server).

### 4. Legacy Phase 5A Workspace Migration: Fail-Closed Isolation + Operator CLI Adoption vs. Auto-Assign to First Login
- **Chosen:** Migration v2 adds nullable `owner_id` (plus a `BEFORE INSERT` trigger forbidding `NULL` on all new workspaces). Existing Phase 5A rows remain `owner_id = NULL` — invisible to every HTTP user — until a trusted local operator explicitly runs `legacy-adopt --username <name> --backup <dest.sqlite>` (which writes a verified `VACUUM INTO` backup first and verifies row counts, model hashes, and revisions atomically).
- **Rejected:** Auto-assigning legacy rows to the first web login (violates least privilege and risks exposing prior data to the wrong account) or silently deleting legacy rows (destructive).

## Consequences

- Existing Phase 5A databases upgrade cleanly without losing data, IDs, revisions, or history.
- Every server workspace endpoint fails closed with `401` unless authenticated and filters strictly by `owner_id = ?` in SQL (returning indistinguishable `404` for both missing and foreign workspaces).
- Standalone offline (`file://` and generated static-only bundle) workflows require no account or server.
- Future Phase 5C / public deployment only needs TLS termination (`secureCookies: true`), reverse-proxy rate limiting, and optional external IdP integration without changing the owner-isolated `/api/v1` workspace contract.
