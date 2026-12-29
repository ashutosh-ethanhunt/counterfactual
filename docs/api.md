# Counterfactual · Local Workspace & Authentication HTTP API Contract (`/api/v1`)

## 1. Transport, Canonical Host & Security Policy

- **Bind address:** Loopback only (`http://127.0.0.1:<port>`). Default port `4173` (configurable via `PORT`, or `0` for ephemeral tests). Non-loopback bind addresses are rejected at startup.
- **Canonical host:** `127.0.0.1:<port>` (and `localhost:<port>` only when matching the exact `Host` header paired with `Origin`). Cookies are scoped to `Path=/api/v1` with `HttpOnly; SameSite=Strict` (plus `; Secure` when configured for future TLS). Note: browser cookies are host-scoped, not port-isolated on localhost; use canonical `127.0.0.1` and do not run untrusted web services on the same loopback host.
- **Same-origin only:** No `Access-Control-Allow-Origin` header is ever emitted. Cross-origin `OPTIONS` preflights are rejected (`403`).
- **`Host`, `Origin`, and `Sec-Fetch-Site` validation:**
  - `Host` must match `127.0.0.1:<port>` or `localhost:<port>` (`403 FORBIDDEN_HOST` otherwise).
  - If `Origin` is present (including `Origin: null`), it must strictly equal `'http://' + req.headers.host` (`403 FORBIDDEN_ORIGIN` otherwise).
  - On all `/api/v1/*` routes, if `Sec-Fetch-Site` is present, it must be `same-origin` or `none` (`403 FORBIDDEN_ORIGIN` otherwise).
  - On top-level `GET /` (or `/index.html`) document navigation, `Sec-Fetch-Mode: navigate` with `Sec-Fetch-Dest: document` is permitted.
- **CSRF protection (two distinct scopes — NO process-global token):**
  1. **Pre-auth CSRF (only for `POST /api/v1/auth/login` when unauthenticated):**
     - `GET /api/v1/csrf` issues a random 256-bit pre-auth token in JSON `{ "csrfToken": "<64-hex>", "scope": "preauth" }` and sets `Set-Cookie: cf_preauth_csrf=<token>; HttpOnly; SameSite=Strict; Path=/api/v1`.
     - `POST /api/v1/auth/login` requires `Content-Type: application/json` (`415`), the `cf_preauth_csrf` cookie, AND matching `X-Counterfactual-CSRF` header (`403 CSRF_TOKEN_INVALID`), unless called with an already-authenticated valid session + its session-bound `X-Counterfactual-CSRF` (which rotates the session on re-login).
  2. **Authenticated Session-Bound CSRF (ALL authenticated mutations: `POST /api/v1/auth/logout`, `POST /api/v1/workspaces`, `PUT /api/v1/workspaces/:id`, `POST /api/v1/copilot/assist`):**
     - Every server-side session holds its own random 256-bit `csrf_token`.
     - `POST /api/v1/auth/login` and authenticated `GET /api/v1/csrf` return `{ "csrfToken": "<64-hex>", "scope": "session" }`.
     - Every authenticated mutation requires: (a) a valid, unrevoked, unexpired `cf_session` cookie bound to an active account (`accounts.disabled_at IS NULL`; `401 UNAUTHENTICATED` otherwise), (b) `Content-Type: application/json` (`415` on all `POST`/`PUT` routes including logout), and (c) `X-Counterfactual-CSRF` matching that exact session's `csrf_token` (`403 CSRF_TOKEN_INVALID`, length-checked `timingSafeEqual`). Cross-session token/cookie swaps fail with `403`. No unauthenticated or cookie-less shortcut exists.
- **Standard response headers:**
  - All responses: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`.
  - HTML responses: strict local `Content-Security-Policy` with computed SHA-256 hash of the pre-paint theme `<script>` (`script-src 'self' 'sha256-...'`).
  - Static SVG (`image/svg+xml`) responses: restrictive `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`.
  - All `/api/v1/*` responses: `Cache-Control: no-store`, `Pragma: no-cache`, `Content-Type: application/json; charset=utf-8`.

## 2. Explicit Request Bounds & Strict Allowlists

- **Max workspace JSON body:** `2,097,152` bytes (2 MiB) -> `413 PAYLOAD_TOO_LARGE`.
- **Max login JSON body:** `4,096` bytes (4 KiB) -> `413 PAYLOAD_TOO_LARGE`.
- **Max copilot assist JSON body:** `16,384` bytes (16 KiB) -> `413 PAYLOAD_TOO_LARGE`.
- **Login payload allowlist:** ONLY `{ username, password }` (`422 UNSUPPORTED_FIELD` on extra keys). `username`: string `1..64` chars; `password`: string `1..128` chars (provisioning enforces `12..128`).
- **Workspace ID format:** Server-generated `ws-<24-hex>` matching `^[a-z0-9][a-z0-9_-]{2,63}$` (`400 INVALID_WORKSPACE_ID` otherwise). Client-supplied `id` or `ownerId` / `accountId` on `POST` or `PUT` is rejected with `422 UNSUPPORTED_FIELD`.
- **Workspace title:** trimmed non-empty string, `1..160` characters.
- **List `limit` query param:** integer `1..100` (default `50`) -> `400 INVALID_QUERY`.
- **Strict v1 model, `edge.empiricalReceipt` (max 18 scalar/summary keys; `verified: true` and unknown `adjustmentSet` node IDs rejected), and `edge.assumptionSnapshot` (strict 5-key `provenance` value types) allowlists:** Unchanged from Phase 5A; unknown fields, forbidden prototype keys, and raw dataset/session payloads are rejected with `422`, never silently stripped.

## 3. Uniform Structured Error Schema

```json
{
  "error": {
    "code": "UNAUTHENTICATED",
    "message": "Sign in to access server workspaces."
  }
}
```

### Status Code Mapping
- `200 OK` — successful `GET`, `PUT`, `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, or `POST /api/v1/copilot/assist` (including `fallback: true` when local model output fails validation)
- `201 Created` — successful `POST /api/v1/workspaces` (includes `Location` and `ETag`)
- `400 Bad Request` — malformed JSON, invalid ID/query/revision, or `POST` supplying both/neither of `fromSeed`/`model`
- `401 Unauthorized` — missing, expired, or revoked session on protected endpoint (`UNAUTHENTICATED`), or wrong username/password on login (`INVALID_CREDENTIALS`, generic)
- `403 Forbidden` — untrusted `Host`, untrusted/`null` `Origin`, cross-site `Sec-Fetch-Site`, or missing/invalid/cross-session `X-Counterfactual-CSRF` (`CSRF_TOKEN_INVALID`)
- `404 Not Found` — unknown workspace ID **OR workspace owned by another account** (strictly indistinguishable `WORKSPACE_NOT_FOUND` with zero details), unknown API route, or non-allowlisted static asset
- `405 Method Not Allowed` — unsupported HTTP verb (includes `Allow`; `DELETE` omitted)
- `409 Conflict` — optimistic concurrency revision mismatch **within the authenticated owner's own workspace** (`REVISION_CONFLICT`, includes `workspaceId`, `expectedRevision`, `currentRevision`, `updatedAt`, `graphDigest`)
- `413 Payload Too Large` — request body exceeds route limit
- `415 Unsupported Media Type` — missing or non-`application/json` `Content-Type` on JSON mutation
- `422 Unprocessable Entity` — schema v1, unknown field, forbidden key, receipt/snapshot policy, copilot payload allowlist violation, or all-scenario evaluation failure
- `429 Too Many Requests` — login or copilot per-account rate limit exceeded (`TOO_MANY_REQUESTS`, includes `Retry-After` seconds)
- `500 Internal Server Error` — redacted generic internal failure
- `502 Bad Gateway` — local model provider returned an HTTP redirect (`PROVIDER_REDIRECT_REJECTED`) or malformed/error HTTP response (`PROVIDER_ERROR`)
- `503 Service Unavailable` — password hashing concurrency queue saturated (`AUTH_BUSY`), copilot concurrency saturated (`COPILOT_BUSY`), or local model unconfigured/unreachable (`COPILOT_NOT_CONFIGURED` / `PROVIDER_UNAVAILABLE`, includes `Retry-After` where retryable)
- `504 Gateway Timeout` — local model provider exceeded request timeout (`COPILOT_TIMEOUT`)

## 4. Endpoints

### `GET /api/v1/health` (Public, minimal readiness)
Returns zero sensitive metadata (no paths, accounts, tokens, or counts):
```json
{
  "ok": true,
  "service": "counterfactual",
  "apiVersion": 1,
  "schemaVersion": 1,
  "storage": "sqlite",
  "mode": "local-authenticated"
}
```

### `GET /api/v1/csrf` (Same-origin; pre-auth or session-bound)
- When unauthenticated: sets `Set-Cookie: cf_preauth_csrf=<64-hex>; HttpOnly; SameSite=Strict; Path=/api/v1` and returns `{ "csrfToken": "<64-hex>", "scope": "preauth" }`.
- When authenticated (valid `cf_session` cookie): returns `{ "csrfToken": "<session-bound-64-hex>", "scope": "session" }`.

### `GET /api/v1/auth/session` (Same-origin, passive)
Returns minimal authentication state (never exposes hashes, tokens, or other accounts, and does **not** extend `idleExpiresAt` so passive focus/polling checks cannot prevent idle expiration):
- Unauthenticated: `200 { "authenticated": false, "user": null }`
- Authenticated:
```json
{
  "authenticated": true,
  "user": {
    "id": "acc-8f4c1a9b2e3d0123456789ab",
    "username": "analyst",
    "displayName": "Lead Analyst"
  },
  "session": {
    "expiresAt": "2026-12-28T22:00:00.000Z",
    "idleExpiresAt": "2026-12-28T10:30:00.000Z"
  }
}
```

### `POST /api/v1/auth/login` (Pre-auth CSRF protected, throttled)
- **Validation order:** Validates `Content-Type: application/json`, CSRF, and JSON payload bounds/fields *before* throttle recording or acquiring a `scrypt` semaphore slot.
- **Headers:** `Content-Type: application/json`, `Cookie: cf_preauth_csrf=<tok>`, `X-Counterfactual-CSRF: <tok>` (or valid `cf_session` + its session `X-Counterfactual-CSRF`).
- **Body:** `{ "username": "analyst", "password": "..." }`
- **200 Response:** Atomically creates a new rotated session (revoking any previously presented `cf_session` only after new credentials verify), sets `Set-Cookie: cf_session=<opaque>; HttpOnly; SameSite=Strict; Path=/api/v1`, clears `cf_preauth_csrf` (`Max-Age=0`), and returns `{ "authenticated": true, "user": {...}, "session": {...}, "csrfToken": "<new-session-csrf>" }`.
- **401 Response:** Identical `{ "error": { "code": "INVALID_CREDENTIALS", "message": "Invalid username or password." } }` for unknown user, disabled user, or wrong password (all run constant-cost `scrypt`).

### `POST /api/v1/auth/logout` (Authenticated + session-bound CSRF)
- **Headers:** `Content-Type: application/json`, `Cookie: cf_session=<opaque>`, `X-Counterfactual-CSRF: <session-csrf>` (body `{}`; non-JSON `Content-Type` returns `415`).
- **200 Response:** Atomically revokes session in SQLite, clears `cf_session` (`Max-Age=0`), returns `{ "authenticated": false }`.

### `GET /api/v1/workspaces?limit=50` (Authenticated + active account, owner-scoped)
Verifies active session and `accounts.disabled_at IS NULL`; returns bounded summaries strictly for `WHERE owner_id = <authenticated account.id>`. Never includes full `model` JSON or unclaimed legacy rows (`owner_id IS NULL`).

### `POST /api/v1/workspaces` (Authenticated + session-bound CSRF, owner-scoped)
Derives `owner_id` exclusively from the authenticated session (verifying active session AND `accounts.disabled_at IS NULL` inside `BEGIN IMMEDIATE`). Accepts `{ fromSeed: true, title? }` OR `{ title?, model }`. Returns `201` with `Location` and `ETag: "rev-1"`.

### `GET /api/v1/workspaces/:id` (Authenticated + active account, owner-scoped)
Verifies active session and `accounts.disabled_at IS NULL`; returns `200` + `ETag: "rev-<n>"` ONLY if workspace exists AND `owner_id === session.accountId`; otherwise returns indistinguishable `404 WORKSPACE_NOT_FOUND`.

### `PUT /api/v1/workspaces/:id` (Authenticated + session-bound CSRF, owner-scoped CAS)
Supports optimistic concurrency via `expectedRevision` in the JSON body and/or the `If-Match: "rev-<positive-integer>"` header. When `If-Match` is provided and `expectedRevision` is omitted from the body, the parsed `If-Match` revision is used as `expectedRevision`; when both are provided and disagree, `400 INVALID_REVISION` is returned. Inside `BEGIN IMMEDIATE`: verifies session is still active/unrevoked AND `accounts.disabled_at IS NULL`, verifies workspace exists with `owner_id === session.accountId` (indistinguishable `404 WORKSPACE_NOT_FOUND` if missing OR owned by another user — never leaks `409` conflict metadata across accounts!), verifies `revision === expectedRevision` (`409 REVISION_CONFLICT` only for same owner), validates canonical v1 model + all scenarios, increments revision, and prunes `workspace_revisions` to 5 snapshots.

### Omitted / Operator-Only Operations
- `DELETE /api/v1/workspaces/:id`, public registration, password-reset endpoints, sharing/team endpoints, and HTTP database backup endpoints are **intentionally omitted**. Database backups, account provisioning, password resets, and Phase 5A legacy workspace adoption are local-operator CLI actions only (`node server/index.js --help`).

## 5. Phase 6: Optional Local Model Copilot Endpoints

All copilot endpoints enforce the same loopback `Host`/`Origin`/`Sec-Fetch-Site` checks, `Cache-Control: no-store`, `Pragma: no-cache`, active session + `accounts.disabled_at IS NULL` verification, and zero persistence (no prompts, payloads, or replies are stored in SQLite or written to logs).

### `GET /api/v1/copilot/status` (Authenticated + active account, passive)
Reports operator configuration state for the optional loopback model runtime. Makes **zero** outbound requests to any model server and does **not** extend session idle expiry. Never claims verified live reachability without probing.
- Unauthenticated: `401 UNAUTHENTICATED`
- Authenticated (default unconfigured host):
```json
{
  "configured": false,
  "reachable": "unavailable",
  "misconfigured": false,
  "protocol": "ollama-chat-v1",
  "model": null,
  "label": "Local model not connected",
  "note": "Evidence-only mode is active. Set COUNTERFACTUAL_LOCAL_MODEL_URL (loopback IP only) and COUNTERFACTUAL_LOCAL_MODEL_NAME to opt into a local Ollama model."
}
```
- Authenticated (partial or invalid operator env config — fails closed without leaking env values or URLs):
```json
{
  "configured": false,
  "reachable": "unavailable",
  "misconfigured": true,
  "protocol": "ollama-chat-v1",
  "model": null,
  "label": "Local model configuration invalid",
  "note": "Operator local model settings failed validation (loopback IP URL distinct from server port and valid model tag required). Evidence-only mode remains active."
}
```
- Authenticated (validly configured by local operator, not yet probed):
```json
{
  "configured": true,
  "reachable": "unverified",
  "misconfigured": false,
  "protocol": "ollama-chat-v1",
  "model": "<configured-tag>",
  "label": "Local model configured · <configured-tag> (unverified)",
  "note": "Opt-in only. Counterfactual sends only opaque IDs, safe enums, and aggregate numbers and never stores prompts; your local model runtime may keep its own logs."
}
```

### `POST /api/v1/copilot/assist` (Authenticated + active account + session-bound CSRF)
Optional bounded ranking/template-selection assist against the operator-configured loopback model.
- **Validation order (strictly before consuming rate-limit budget or a concurrency slot):**
  1. `Host`, `Origin`, `Sec-Fetch-Site` (`403`)
  2. `Content-Type: application/json` (`415`)
  3. Active unrevoked/unexpired `cf_session` cookie + `accounts.disabled_at IS NULL` (`401`, using `touchIdle: false` initially)
  4. Session-bound `X-Counterfactual-CSRF` header (`403`)
  5. Streaming body size <= `16,384` bytes (`413`) and valid JSON object (`400`)
  6. Closed payload allowlist, top-level `intent`/`snapshotFingerprint` exact equality with `payload.intent`/`payload.snapshotFingerprint`, `evidenceItems` count `1..24`, server-owned enum checks on `allowedTemplates`/`allowedActions`/`allowedQualifiers`/`flagCodes`/`metrics` keys, and zero forbidden/prohibited keys (`422`); valid `workspaceId` format if supplied (`400 INVALID_WORKSPACE_ID`)
  7. If `workspaceId` is supplied: SQL ownership check `WHERE id = ? AND owner_id = ?` (`404 WORKSPACE_NOT_FOUND` on missing or foreign workspace). `workspaceId` is **never** forwarded to the model provider.
  8. Operator configuration check (`503 COPILOT_NOT_CONFIGURED` if unconfigured/misconfigured)
  9. Bounded per-account rate limit (`20` requests / 5 min, `MAX_THROTTLE_KEYS = 500` eviction -> `429 TOO_MANY_REQUESTS` with `Retry-After`) and max concurrency `2` (`503 COPILOT_BUSY` with `Retry-After`)
  10. Extend session idle timeout (`touchSession`), dispatch bounded loopback Ollama `/api/chat` call (timeout `15,000 ms`, response cap `16,384` bytes, redirects rejected, abort wired to client disconnect)
  11. **Post-upstream session/account re-verification:** Before writing `200`, re-check that the session is still unrevoked/unexpired and `accounts.disabled_at IS NULL` (`401 UNAUTHENTICATED` if revoked mid-flight).
- **Strict Request Body Allowlist:**
  - `workspaceId` (optional valid workspace ID string; verified against SQL `owner_id`, stripped before provider call),
  - `intent` (required enum matching `payload.intent`),
  - `snapshotFingerprint` (required 64-hex SHA-256 string matching `payload.snapshotFingerprint`),
  - `payload` (required closed sanitized context object: `{ schemaVersion: 1, intent, snapshotFingerprint, selectionKind, selectionRef, evidenceItems, allowedTemplates, allowedActions, allowedQualifiers }` where `selectionRef` is `null` when `selectionKind === "none"`, `evidenceItems` has `1..24` items containing only opaque IDs, safe enums, and closed finite aggregate `metrics`, and every `allowed*` ID belongs to the server-owned catalog, up to 10 templates, 8 actions, and 12 qualifiers).
- **Fallback vs HTTP Error Semantics:**
  - Provider **model-output** rejections (invented refs, contradictory classification, mismatched fingerprint/intent, missing mandatory epistemic qualifier, non-allowlisted template/action, malformed/oversized model JSON, or model refusal) return **`200 OK` with `fallback: true`** and `selection: null`.
  - **Transport / runtime / policy** failures return explicit HTTP errors (`400`, `401`, `403`, `404`, `413`, `415`, `422`, `429`, `502`, `503`, `504`). In both cases, the browser UI falls back cleanly to Evidence-Only rendering with an honest status notice.
- **Response (`200 OK`):**
  - Validated structured selection:
    ```json
    {
      "ok": true,
      "mode": "local_model_assisted",
      "fallback": false,
      "provider": { "protocol": "ollama-chat-v1", "model": "<tag>" },
      "selection": {
        "snapshotFingerprint": "<64-hex>",
        "intent": "explain_selection",
        "templateId": "tpl_sign_conflict",
        "citedRefs": ["ev-01", "ev-02"],
        "rankedActionIds": ["act_open_attribution"],
        "qualifierIds": ["qual_structural_conditional"]
      }
    }
    ```
  - Safe deterministic fallback (`200 OK` with `fallback: true`):
    ```json
    {
      "ok": true,
      "mode": "evidence_only",
      "fallback": true,
      "reason": "MODEL_OUTPUT_REJECTED",
      "message": "Local model output did not match verified evidence; showing deterministic evidence brief.",
      "provider": { "protocol": "ollama-chat-v1", "model": "<tag>" },
      "selection": null
    }
    ```
- **Error Responses:** `400 INVALID_JSON` / `INVALID_WORKSPACE_ID`, `401 UNAUTHENTICATED`, `403 CSRF_TOKEN_INVALID` / `FORBIDDEN_ORIGIN`, `404 WORKSPACE_NOT_FOUND`, `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, `422 UNSUPPORTED_FIELD` / `INVALID_COPILOT_PAYLOAD`, `429 TOO_MANY_REQUESTS`, `502 PROVIDER_ERROR` / `PROVIDER_REDIRECT_REJECTED`, `503 COPILOT_NOT_CONFIGURED` / `COPILOT_BUSY` / `PROVIDER_UNAVAILABLE`, `504 COPILOT_TIMEOUT`.

### Static Asset Allowlist (26 Files)
- Phase 6 added `/copilot-evidence.js` and `/copilot-ui.js`; Phase 7 adds `/learning-cases.js`, `/learning-engine.js`, and `/learning-ui.js` to `STATIC_ALLOWLIST` in `server/http.js` (**26** files total, automatically mirrored by `scripts/build-static-offline.mjs`). Phase 7 adds zero new HTTP endpoints or SQLite tables; `server/*`, tests, docs, and database files remain strictly non-servable.
