'use strict';

const crypto = require('node:crypto');
const { StoreError } = require('./store.js');

// OWASP Password Storage Cheat Sheet (scrypt ladder): N = 2^15 (32768), r = 8, p = 3, 32-byte key, maxmem = 64 MiB.
const SCRYPT_PARAMS = Object.freeze({
  N: 32768,
  r: 8,
  p: 3,
  keylen: 32,
  maxmem: 64 * 1024 * 1024
});

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const PASSWORD_MIN_LEN = 12;
const PASSWORD_MAX_LEN = 128;
const DISPLAY_NAME_MAX_LEN = 64;

const DEFAULT_IDLE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const DEFAULT_ABSOLUTE_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MAX_SESSION_PRUNE_BATCH = 200;

const DEFAULT_THROTTLE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_MAX_PER_USER_FAILURES = 10;
const DEFAULT_MAX_GLOBAL_FAILURES = 30;
const MAX_THROTTLE_KEYS = 500;

const MAX_CONCURRENT_HASHES = 4;
const MAX_HASH_QUEUE = 16;

let activeHashes = 0;
const hashQueue = [];

function runInHashSemaphore(fn) {
  return new Promise((resolve, reject) => {
    const start = () => {
      activeHashes += 1;
      Promise.resolve()
        .then(fn)
        .then(
          (val) => {
            activeHashes -= 1;
            const next = hashQueue.shift();
            if (next) next();
            resolve(val);
          },
          (err) => {
            activeHashes -= 1;
            const next = hashQueue.shift();
            if (next) next();
            reject(err);
          }
        );
    };

    if (activeHashes < MAX_CONCURRENT_HASHES) {
      start();
      return;
    }
    if (hashQueue.length >= MAX_HASH_QUEUE) {
      reject(new StoreError(503, 'AUTH_BUSY', 'Authentication service is temporarily busy. Try again shortly.'));
      return;
    }
    hashQueue.push(start);
  });
}

function scryptAsync(password, salt, keylen, params) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, params, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

function sha256Hex(raw) {
  return crypto.createHash('sha256').update(String(raw), 'utf8').digest('hex');
}

function timingSafeHexOrBuf(a, b) {
  const bufA = Buffer.isBuffer(a) ? a : Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.isBuffer(b) ? b : Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function validateUsername(raw) {
  if (typeof raw !== 'string') {
    throw new StoreError(422, 'INVALID_USERNAME', 'Username must be a string.');
  }
  const canonical = raw.trim().toLowerCase();
  if (!USERNAME_RE.test(canonical)) {
    throw new StoreError(
      422,
      'INVALID_USERNAME',
      'Username must be 3 to 32 lowercase letters, digits, dots, underscores, or hyphens starting with a letter or digit.'
    );
  }
  return canonical;
}

function validatePasswordPolicy(raw) {
  if (typeof raw !== 'string') {
    throw new StoreError(422, 'INVALID_PASSWORD', 'Password must be a string.');
  }
  if (raw.length < PASSWORD_MIN_LEN || raw.length > PASSWORD_MAX_LEN) {
    throw new StoreError(
      422,
      'INVALID_PASSWORD',
      'Password must be between ' + PASSWORD_MIN_LEN + ' and ' + PASSWORD_MAX_LEN + ' characters.'
    );
  }
  if (raw.trim().length === 0) {
    throw new StoreError(422, 'INVALID_PASSWORD', 'Password must not be whitespace only.');
  }
  return raw;
}

function validateDisplayName(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'string') {
    throw new StoreError(422, 'INVALID_DISPLAY_NAME', 'Display name must be a string.');
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return fallback;
  if (trimmed.length > DISPLAY_NAME_MAX_LEN) {
    throw new StoreError(422, 'INVALID_DISPLAY_NAME', 'Display name must be at most ' + DISPLAY_NAME_MAX_LEN + ' characters.');
  }
  return trimmed;
}

async function hashPassword(password, opts) {
  validatePasswordPolicy(password);
  const p = (opts && opts.scryptParams) || SCRYPT_PARAMS;
  const salt = crypto.randomBytes(16);
  const derived = await runInHashSemaphore(() =>
    scryptAsync(password, salt, p.keylen || 32, {
      N: p.N,
      r: p.r,
      p: p.p,
      maxmem: p.maxmem || 64 * 1024 * 1024
    })
  );
  return (
    'scrypt$v1$n=' + p.N + ',r=' + p.r + ',p=' + p.p + '$' +
    salt.toString('base64') + '$' +
    derived.toString('base64')
  );
}

function parseVersionedHash(storedHash) {
  if (typeof storedHash !== 'string') return null;
  const parts = storedHash.split('$');
  if (parts.length !== 5 || parts[0] !== 'scrypt' || parts[1] !== 'v1') return null;
  const paramMatch = parts[2].match(/^n=(\d+),r=(\d+),p=(\d+)$/);
  if (!paramMatch) return null;
  const N = Number(paramMatch[1]);
  const r = Number(paramMatch[2]);
  const p = Number(paramMatch[3]);
  if (N < 1024 || N > 131072 || r < 1 || r > 16 || p < 1 || p > 16) return null;
  const salt = Buffer.from(parts[3], 'base64');
  const expected = Buffer.from(parts[4], 'base64');
  if (salt.length < 16 || expected.length < 16 || expected.length > 64) return null;
  return { N, r, p, salt, expected };
}

async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || password.length === 0 || password.length > PASSWORD_MAX_LEN) {
    return false;
  }
  const parsed = parseVersionedHash(storedHash);
  if (!parsed) return false;
  const derived = await runInHashSemaphore(() =>
    scryptAsync(password, parsed.salt, parsed.expected.length, {
      N: parsed.N,
      r: parsed.r,
      p: parsed.p,
      maxmem: Math.max(64 * 1024 * 1024, 256 * parsed.N * parsed.r)
    })
  );
  return timingSafeHexOrBuf(derived, parsed.expected);
}

function createThrottle(options) {
  const windowMs = (options && options.windowMs) || DEFAULT_THROTTLE_WINDOW_MS;
  const maxPerUser = (options && options.maxPerUser) || DEFAULT_MAX_PER_USER_FAILURES;
  const maxGlobal = (options && options.maxGlobal) || DEFAULT_MAX_GLOBAL_FAILURES;
  const maxKeys = (options && options.maxKeys) || MAX_THROTTLE_KEYS;
  const nowFn = (options && options.now) || (() => Date.now());

  const globalHits = [];
  const perUserHits = new Map();

  function pruneArray(arr, cutoff) {
    while (arr.length > 0 && arr[0] <= cutoff) {
      arr.shift();
    }
  }

  function evictIfNeeded(cutoff) {
    for (const [k, arr] of perUserHits.entries()) {
      pruneArray(arr, cutoff);
      if (arr.length === 0) perUserHits.delete(k);
    }
    while (perUserHits.size >= maxKeys) {
      const oldestKey = perUserHits.keys().next().value;
      if (oldestKey === undefined) break;
      perUserHits.delete(oldestKey);
    }
  }

  function check(canonicalUsername) {
    const now = nowFn();
    const cutoff = now - windowMs;
    pruneArray(globalHits, cutoff);
    if (globalHits.length >= maxGlobal) {
      const retryAfter = Math.max(1, Math.ceil((globalHits[0] + windowMs - now) / 1000));
      return { allowed: false, retryAfter };
    }
    const existing = perUserHits.get(canonicalUsername);
    if (existing) {
      pruneArray(existing, cutoff);
      if (existing.length === 0) {
        perUserHits.delete(canonicalUsername);
      } else if (existing.length >= maxPerUser) {
        const retryAfter = Math.max(1, Math.ceil((existing[0] + windowMs - now) / 1000));
        return { allowed: false, retryAfter };
      }
    }
    return { allowed: true, retryAfter: 0 };
  }

  function recordFailure(canonicalUsername) {
    const now = nowFn();
    const cutoff = now - windowMs;
    pruneArray(globalHits, cutoff);
    globalHits.push(now);
    if (globalHits.length > maxGlobal * 2) {
      globalHits.splice(0, globalHits.length - maxGlobal * 2);
    }

    if (!perUserHits.has(canonicalUsername)) {
      evictIfNeeded(cutoff);
      perUserHits.set(canonicalUsername, [now]);
    } else {
      const arr = perUserHits.get(canonicalUsername);
      pruneArray(arr, cutoff);
      arr.push(now);
    }
  }

  function resetUser(canonicalUsername) {
    perUserHits.delete(canonicalUsername);
  }

  return { check, recordFailure, resetUser, _size: () => perUserHits.size };
}

function createAuthService(store, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const db = store._db;
  const scryptParams = opts.scryptParams || SCRYPT_PARAMS;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const idleTtlMs = typeof opts.idleTtlMs === 'number' && opts.idleTtlMs > 0 ? opts.idleTtlMs : DEFAULT_IDLE_TTL_MS;
  const absoluteTtlMs = typeof opts.absoluteTtlMs === 'number' && opts.absoluteTtlMs > 0 ? opts.absoluteTtlMs : DEFAULT_ABSOLUTE_TTL_MS;

  const throttle = createThrottle({
    windowMs: opts.throttleWindowMs || DEFAULT_THROTTLE_WINDOW_MS,
    maxPerUser: opts.maxPerUserFailures || DEFAULT_MAX_PER_USER_FAILURES,
    maxGlobal: opts.maxGlobalFailures || DEFAULT_MAX_GLOBAL_FAILURES,
    maxKeys: opts.maxThrottleKeys || MAX_THROTTLE_KEYS,
    now: nowFn
  });

  // Precomputed dummy hash with identical parameters so unknown/disabled logins do real scrypt work.
  // Clear cached promise on rejection (e.g., 503 AUTH_BUSY) so a transient saturation never creates an oracle.
  let dummyHashPromise = null;
  function getDummyHash() {
    if (!dummyHashPromise) {
      dummyHashPromise = hashPassword('Counterfactual-Dummy-NonLogin-00!', { scryptParams }).catch((err) => {
        dummyHashPromise = null;
        throw err;
      });
    }
    return dummyHashPromise;
  }

  const stmts = {
    findByIdForCommit: db.prepare(`
      SELECT id, password_hash, disabled_at FROM accounts WHERE id = ?
    `),
    findByCanonical: db.prepare(`
      SELECT id, username, username_canonical, display_name, password_hash, created_at, updated_at, disabled_at
      FROM accounts
      WHERE username_canonical = ?
    `),
    listAccounts: db.prepare(`
      SELECT id, username, display_name, created_at, updated_at, disabled_at
      FROM accounts
      ORDER BY username_canonical ASC
    `),
    insertAccount: db.prepare(`
      INSERT INTO accounts (id, username, username_canonical, display_name, password_hash, created_at, updated_at, disabled_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
    `),
    updatePassword: db.prepare(`
      UPDATE accounts SET password_hash = ?, updated_at = ? WHERE id = ?
    `),
    disableAccount: db.prepare(`
      UPDATE accounts SET disabled_at = ?, updated_at = ? WHERE id = ?
    `),
    revokeAccountSessions: db.prepare(`
      UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL
    `),
    insertSession: db.prepare(`
      INSERT INTO sessions (token_hash, account_id, csrf_token, created_at, last_seen_at, idle_expires_at, expires_at, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
    `),
    getSession: db.prepare(`
      SELECT s.token_hash, s.account_id, s.csrf_token, s.created_at, s.last_seen_at,
             s.idle_expires_at, s.expires_at, s.revoked_at,
             a.username, a.display_name, a.disabled_at
      FROM sessions s
      JOIN accounts a ON a.id = s.account_id
      WHERE s.token_hash = ?
        AND s.revoked_at IS NULL
        AND s.expires_at > ?
        AND s.idle_expires_at > ?
        AND a.disabled_at IS NULL
    `),
    touchSessionIdle: db.prepare(`
      UPDATE sessions
      SET last_seen_at = ?, idle_expires_at = ?
      WHERE token_hash = ? AND revoked_at IS NULL
    `),
    revokeSessionByHash: db.prepare(`
      UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL
    `),
    revokeAllSessions: db.prepare(`
      UPDATE sessions SET revoked_at = ? WHERE revoked_at IS NULL
    `),
    pruneSessions: db.prepare(`
      DELETE FROM sessions
      WHERE token_hash IN (
        SELECT token_hash FROM sessions
        WHERE revoked_at IS NOT NULL OR expires_at <= ? OR idle_expires_at <= ?
        LIMIT ?
      )
    `)
  };

  function generateAccountId() {
    return 'acc-' + crypto.randomBytes(12).toString('hex');
  }

  async function createAccount(input) {
    store._ensureOpen();
    const canonical = validateUsername(input && input.username);
    validatePasswordPolicy(input && input.password);
    const displayName = validateDisplayName(input && input.displayName, canonical);
    const passwordHash = await hashPassword(input.password, { scryptParams });
    const id = generateAccountId();
    const nowIso = new Date(nowFn()).toISOString();

    try {
      stmts.insertAccount.run(id, canonical, canonical, displayName, passwordHash, nowIso, nowIso);
    } catch (err) {
      if (err && String(err.message || '').includes('UNIQUE')) {
        throw new StoreError(409, 'USERNAME_TAKEN', 'An account with that username already exists.');
      }
      throw new StoreError(500, 'DB_WRITE_FAILED', 'Failed to create account.');
    }

    return {
      id,
      username: canonical,
      displayName,
      createdAt: nowIso,
      updatedAt: nowIso,
      disabledAt: null
    };
  }

  async function resetPassword(input) {
    store._ensureOpen();
    const canonical = validateUsername(input && input.username);
    validatePasswordPolicy(input && input.newPassword);
    const acct = stmts.findByCanonical.get(canonical);
    if (!acct) {
      throw new StoreError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
    }
    const newHash = await hashPassword(input.newPassword, { scryptParams });
    const nowIso = new Date(nowFn()).toISOString();

    db.exec('BEGIN IMMEDIATE;');
    try {
      stmts.updatePassword.run(newHash, nowIso, acct.id);
      const revRes = stmts.revokeAccountSessions.run(nowIso, acct.id);
      db.exec('COMMIT;');
      throttle.resetUser(canonical);
      return {
        id: acct.id,
        username: acct.username,
        revokedSessions: revRes ? revRes.changes : 0,
        updatedAt: nowIso
      };
    } catch (_err) {
      try {
        db.exec('ROLLBACK;');
      } catch (_ignore) {
        // Ignore rollback failure.
      }
      throw new StoreError(500, 'DB_WRITE_FAILED', 'Failed to reset password.');
    }
  }

  function disableAccount(input) {
    store._ensureOpen();
    const canonical = validateUsername(input && input.username);
    const acct = stmts.findByCanonical.get(canonical);
    if (!acct) {
      throw new StoreError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
    }
    const nowIso = new Date(nowFn()).toISOString();
    db.exec('BEGIN IMMEDIATE;');
    try {
      stmts.disableAccount.run(nowIso, nowIso, acct.id);
      const revRes = stmts.revokeAccountSessions.run(nowIso, acct.id);
      db.exec('COMMIT;');
      return {
        id: acct.id,
        username: acct.username,
        disabledAt: nowIso,
        revokedSessions: revRes ? revRes.changes : 0
      };
    } catch (_err) {
      try {
        db.exec('ROLLBACK;');
      } catch (_ignore) {
        // Ignore rollback failure.
      }
      throw new StoreError(500, 'DB_WRITE_FAILED', 'Failed to disable account.');
    }
  }

  function listAccounts() {
    store._ensureOpen();
    return stmts.listAccounts.all().map((r) => ({
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      disabledAt: r.disabled_at || null
    }));
  }

  function pruneExpiredSessions(limit) {
    store._ensureOpen();
    const batch = typeof limit === 'number' && Number.isInteger(limit) && limit > 0
      ? Math.min(limit, MAX_SESSION_PRUNE_BATCH)
      : MAX_SESSION_PRUNE_BATCH;
    const nowIso = new Date(nowFn()).toISOString();
    const res = stmts.pruneSessions.run(nowIso, nowIso, batch);
    return res ? res.changes : 0;
  }

  async function authenticate(input) {
    store._ensureOpen();
    const rawUser = typeof (input && input.username) === 'string' ? input.username.trim().toLowerCase() : '';
    const rawPass = typeof (input && input.password) === 'string' ? input.password : '';
    const throttleKey = rawUser || '__empty__';

    const gate = throttle.check(throttleKey);
    if (!gate.allowed) {
      throw new StoreError(
        429,
        'TOO_MANY_REQUESTS',
        'Too many failed sign-in attempts. Wait before trying again.',
        { retryAfter: gate.retryAfter }
      );
    }

    const acct = USERNAME_RE.test(rawUser) ? stmts.findByCanonical.get(rawUser) : null;
    const hashToCheck = acct ? acct.password_hash : await getDummyHash();
    const passwordOk = rawPass.length > 0 && rawPass.length <= PASSWORD_MAX_LEN
      ? await verifyPassword(rawPass, hashToCheck)
      : (await verifyPassword('invalid-length-fallback', hashToCheck), false);

    if (!acct || acct.disabled_at !== null || !passwordOk) {
      throttle.recordFailure(throttleKey);
      throw new StoreError(401, 'INVALID_CREDENTIALS', 'Invalid username or password.');
    }

    throttle.resetUser(rawUser);

    const nowMs = nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const absMs = nowMs + absoluteTtlMs;
    const idleMs = Math.min(nowMs + idleTtlMs, absMs);
    const expiresAt = new Date(absMs).toISOString();
    const idleExpiresAt = new Date(idleMs).toISOString();

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const csrfToken = crypto.randomBytes(32).toString('hex');
    const priorTokenHash = typeof (input && input.priorSessionToken) === 'string' && input.priorSessionToken
      ? sha256Hex(input.priorSessionToken)
      : null;

    db.exec('BEGIN IMMEDIATE;');
    let inTx = true;
    function rollbackSafe() {
      if (!inTx) return;
      inTx = false;
      try {
        db.exec('ROLLBACK;');
      } catch (_ignore) {
        // Ignore rollback failure.
      }
    }
    try {
      // Re-verify account status & password hash inside BEGIN IMMEDIATE to close async scrypt TOCTOU races.
      const freshAcct = stmts.findByIdForCommit.get(acct.id);
      if (!freshAcct || freshAcct.disabled_at !== null || freshAcct.password_hash !== acct.password_hash) {
        rollbackSafe();
        throttle.recordFailure(throttleKey);
        throw new StoreError(401, 'INVALID_CREDENTIALS', 'Invalid username or password.');
      }

      stmts.pruneSessions.run(nowIso, nowIso, MAX_SESSION_PRUNE_BATCH);
      if (priorTokenHash) {
        stmts.revokeSessionByHash.run(nowIso, priorTokenHash);
      }
      stmts.insertSession.run(tokenHash, acct.id, csrfToken, nowIso, nowIso, idleExpiresAt, expiresAt);
      db.exec('COMMIT;');
      inTx = false;
    } catch (err) {
      rollbackSafe();
      if (err instanceof StoreError) throw err;
      throw new StoreError(500, 'SESSION_CREATE_FAILED', 'Failed to establish authenticated session.');
    }

    return {
      token: rawToken,
      tokenHash,
      csrfToken,
      user: {
        id: acct.id,
        username: acct.username,
        displayName: acct.display_name
      },
      session: {
        expiresAt,
        idleExpiresAt
      }
    };
  }

  function getSession(rawToken, sessionOpts) {
    store._ensureOpen();
    if (typeof rawToken !== 'string' || rawToken.length < 16 || rawToken.length > 256) {
      return null;
    }
    const tokenHash = sha256Hex(rawToken);
    const nowMs = nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const row = stmts.getSession.get(tokenHash, nowIso, nowIso);
    if (!row) return null;

    let idleExpiresAt = row.idle_expires_at;
    if (sessionOpts && sessionOpts.touchIdle === true) {
      const absMs = Date.parse(row.expires_at);
      const nextIdleMs = Math.min(nowMs + idleTtlMs, absMs);
      idleExpiresAt = new Date(nextIdleMs).toISOString();
      stmts.touchSessionIdle.run(nowIso, idleExpiresAt, tokenHash);
    }

    return {
      tokenHash: row.token_hash,
      accountId: row.account_id,
      csrfToken: row.csrf_token,
      user: {
        id: row.account_id,
        username: row.username,
        displayName: row.display_name
      },
      expiresAt: row.expires_at,
      idleExpiresAt
    };
  }

  function revokeSession(rawToken) {
    store._ensureOpen();
    if (typeof rawToken !== 'string' || !rawToken) return false;
    const nowIso = new Date(nowFn()).toISOString();
    const res = stmts.revokeSessionByHash.run(nowIso, sha256Hex(rawToken));
    return Boolean(res && res.changes > 0);
  }

  function revokeAllSessions() {
    store._ensureOpen();
    const nowIso = new Date(nowFn()).toISOString();
    const res = stmts.revokeAllSessions.run(nowIso);
    return res ? res.changes : 0;
  }

  function touchSession(rawToken) {
    return getSession(rawToken, { touchIdle: true });
  }

  return {
    createAccount,
    resetPassword,
    disableAccount,
    listAccounts,
    authenticate,
    getSession,
    touchSession,
    revokeSession,
    revokeAllSessions,
    pruneExpiredSessions,
    _now: nowFn,
    _throttleSize: throttle._size
  };
}

module.exports = {
  SCRYPT_PARAMS,
  USERNAME_RE,
  PASSWORD_MIN_LEN,
  PASSWORD_MAX_LEN,
  DEFAULT_IDLE_TTL_MS,
  DEFAULT_ABSOLUTE_TTL_MS,
  MAX_SESSION_PRUNE_BATCH,
  MAX_THROTTLE_KEYS,
  MAX_CONCURRENT_HASHES,
  MAX_HASH_QUEUE,
  sha256Hex,
  timingSafeHexOrBuf,
  validateUsername,
  validatePasswordPolicy,
  hashPassword,
  verifyPassword,
  createThrottle,
  createAuthService
};
