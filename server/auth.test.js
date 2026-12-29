'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');

const { openWorkspaceStore, StoreError } = require('./store.js');
const {
  SCRYPT_PARAMS,
  PASSWORD_MIN_LEN,
  PASSWORD_MAX_LEN,
  hashPassword,
  verifyPassword,
  createAuthService
} = require('./auth.js');

const FAST_SCRYPT = { N: 1024, r: 8, p: 1, keylen: 32, maxmem: 16 * 1024 * 1024 };

function createCleanup(t) {
  const stack = [];
  t.after(async () => {
    const errors = [];
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      try {
        await stack[i]();
      } catch (err) {
        errors.push(err);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'Multiple test cleanup errors');
  });
  return {
    defer(fn) {
      stack.push(fn);
    },
    tempDir() {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-phase5b-auth-'));
      stack.push(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
      return dir;
    }
  };
}

test('default hashPassword uses OWASP scrypt N=32768, r=8, p=3 with unique salts and versioned format', async () => {
  assert.equal(SCRYPT_PARAMS.N, 32768);
  assert.equal(SCRYPT_PARAMS.r, 8);
  assert.equal(SCRYPT_PARAMS.p, 3);

  const h1 = await hashPassword('Correct-Horse-Battery-99!');
  const h2 = await hashPassword('Correct-Horse-Battery-99!');
  assert.match(h1, /^scrypt\$v1\$n=32768,r=8,p=3\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  assert.notEqual(h1, h2, 'Each password hash must use a unique random salt');
  assert.equal(await verifyPassword('Correct-Horse-Battery-99!', h1), true);
  assert.equal(await verifyPassword('Wrong-Password-Value-99!', h1), false);

  // Password policy bounds (12..128 chars, no silent truncation)
  await assert.rejects(() => hashPassword('short-11-ch'), (err) => err instanceof StoreError && err.code === 'INVALID_PASSWORD');
  await assert.rejects(() => hashPassword(' '.repeat(16)), (err) => err instanceof StoreError && err.code === 'INVALID_PASSWORD');
  await assert.rejects(() => hashPassword('x'.repeat(PASSWORD_MAX_LEN + 1)), (err) => err instanceof StoreError && err.code === 'INVALID_PASSWORD');
  assert.equal(PASSWORD_MIN_LEN, 12);
});

test('AuthService account provisioning, canonical uniqueness, password reset revocation, and disabled accounts', async (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'auth.sqlite');
  const store = openWorkspaceStore({ dbPath });
  cleanup.defer(() => store.close());

  const auth = createAuthService(store, { scryptParams: FAST_SCRYPT });

  const alice = await auth.createAccount({
    username: '  Alice_01  ',
    password: 'Alice-Strong-Password-1',
    displayName: 'Alice Researcher'
  });
  assert.match(alice.id, /^acc-[0-9a-f]{24}$/);
  assert.equal(alice.username, 'alice_01');
  assert.equal(alice.displayName, 'Alice Researcher');
  assert.equal('passwordHash' in alice, false);

  // Case-normalized duplicate rejected
  await assert.rejects(
    () => auth.createAccount({ username: 'ALICE_01', password: 'Another-Strong-Password-2' }),
    (err) => err instanceof StoreError && err.status === 409 && err.code === 'USERNAME_TAKEN'
  );

  // List accounts omits password hashes
  const accounts = auth.listAccounts();
  assert.equal(accounts.length, 1);
  assert.equal('password_hash' in accounts[0], false);
  assert.equal('passwordHash' in accounts[0], false);

  // Login succeeds and stores only hashed token in SQLite (never plaintext token)
  const loginRes = await auth.authenticate({ username: 'ALICE_01', password: 'Alice-Strong-Password-1' });
  assert.equal(loginRes.user.id, alice.id);
  assert.ok(loginRes.token.length >= 32);
  assert.ok(loginRes.csrfToken.length === 64);

  const rawDb = new DatabaseSync(dbPath, { readOnly: true });
  let sessRow;
  try {
    sessRow = rawDb.prepare('SELECT token_hash FROM sessions WHERE account_id = ?').get(alice.id);
  } finally {
    rawDb.close();
  }
  assert.ok(sessRow && sessRow.token_hash);
  assert.notEqual(sessRow.token_hash, loginRes.token, 'Raw session token must never be stored in SQLite');

  // Password reset atomically revokes active sessions
  await auth.resetPassword({ username: 'alice_01', newPassword: 'Alice-Rotated-Password-2' });
  assert.equal(auth.getSession(loginRes.token), null, 'Old session must be revoked on password reset');

  // Old password fails with generic 401; new password works
  await assert.rejects(
    () => auth.authenticate({ username: 'alice_01', password: 'Alice-Strong-Password-1' }),
    (err) => err instanceof StoreError && err.status === 401 && err.code === 'INVALID_CREDENTIALS'
  );
  const login2 = await auth.authenticate({ username: 'alice_01', password: 'Alice-Rotated-Password-2' });
  assert.ok(auth.getSession(login2.token));

  // Disabling account revokes active sessions and blocks future session lookup and login
  auth.disableAccount({ username: 'alice_01' });
  assert.equal(auth.getSession(login2.token), null, 'Disabled account session must fail immediately');
  await assert.rejects(
    () => auth.authenticate({ username: 'alice_01', password: 'Alice-Rotated-Password-2' }),
    (err) => err instanceof StoreError && err.status === 401 && err.code === 'INVALID_CREDENTIALS'
  );
});

test('AuthService enforces idle and absolute expiry, passive session checks, session rotation, throttling, and bounded pruning', async (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'sess.sqlite');
  const store = openWorkspaceStore({ dbPath });
  cleanup.defer(() => store.close());

  let fakeNow = Date.parse('2026-12-28T10:00:00.000Z');
  const auth = createAuthService(store, {
    scryptParams: FAST_SCRYPT,
    now: () => fakeNow,
    idleTtlMs: 60 * 1000, // 1 minute idle
    absoluteTtlMs: 150 * 1000, // 2.5 minutes absolute
    throttleWindowMs: 15 * 60 * 1000,
    maxPerUserFailures: 3,
    maxGlobalFailures: 5,
    maxThrottleKeys: 4
  });

  await auth.createAccount({ username: 'bob_user', password: 'Bob-Strong-Password-123!' });

  const s1 = await auth.authenticate({ username: 'bob_user', password: 'Bob-Strong-Password-123!' });
  const initialIdle = s1.session.idleExpiresAt;

  // Passive check (touchIdle: false) must NOT extend idleExpiresAt
  fakeNow += 30 * 1000;
  const passive = auth.getSession(s1.token, { touchIdle: false });
  assert.ok(passive);
  assert.equal(passive.idleExpiresAt, initialIdle);

  // Active check (touchIdle: true) extends idleExpiresAt (clamped to absolute expiresAt)
  const active = auth.getSession(s1.token, { touchIdle: true });
  assert.ok(active);
  assert.notEqual(active.idleExpiresAt, initialIdle);

  // Advance past idle TTL -> expires
  fakeNow += 61 * 1000;
  assert.equal(auth.getSession(s1.token), null, 'Session must expire after idle TTL');

  // Re-login rotates session & revokes prior valid session ONLY after new credentials verify
  const s2 = await auth.authenticate({ username: 'bob_user', password: 'Bob-Strong-Password-123!' });
  await assert.rejects(
    () => auth.authenticate({ username: 'bob_user', password: 'Wrong-Password-Here!', priorSessionToken: s2.token }),
    (err) => err.status === 401
  );
  assert.ok(auth.getSession(s2.token), 'Failed re-login must NOT revoke existing active session');

  const s3 = await auth.authenticate({ username: 'bob_user', password: 'Bob-Strong-Password-123!', priorSessionToken: s2.token });
  assert.equal(auth.getSession(s2.token), null, 'Successful re-login must revoke prior session');
  assert.ok(auth.getSession(s3.token));

  // Absolute expiry cannot be extended indefinitely
  fakeNow += 50 * 1000;
  assert.ok(auth.getSession(s3.token, { touchIdle: true }));
  fakeNow += 50 * 1000;
  assert.ok(auth.getSession(s3.token, { touchIdle: true }));
  fakeNow += 55 * 1000; // > 150s absolute
  assert.equal(auth.getSession(s3.token, { touchIdle: true }), null, 'Session must expire at absolute TTL');

  // Logout revokes session
  const s4 = await auth.authenticate({ username: 'bob_user', password: 'Bob-Strong-Password-123!' });
  assert.equal(auth.revokeSession(s4.token), true);
  assert.equal(auth.getSession(s4.token), null);

  // Bounded session pruning cleans remaining revoked/expired rows (s1..s3 were already pruned on s4 login)
  const pruned = auth.pruneExpiredSessions(10);
  assert.equal(pruned, 1);
  const remainDb = new DatabaseSync(dbPath, { readOnly: true });
  let remainCount;
  try {
    remainCount = remainDb.prepare('SELECT COUNT(*) AS c FROM sessions').get().c;
  } finally {
    remainDb.close();
  }
  assert.equal(remainCount, 0);

  // Throttling triggers 429 after maxPerUserFailures
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(
      () => auth.authenticate({ username: 'bob_user', password: 'Wrong-Password-Here!' }),
      (err) => err.status === 401
    );
  }
  await assert.rejects(
    () => auth.authenticate({ username: 'bob_user', password: 'Bob-Strong-Password-123!' }),
    (err) => err instanceof StoreError && err.status === 429 && err.code === 'TOO_MANY_REQUESTS'
  );
});

test('Operator CLI rejects --password flags, provisions via --password-stdin, and static-offline builder exports only 26 allowlisted assets', (t) => {
  const { spawnSync } = require('node:child_process');
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'cli.sqlite');
  const staticOut = path.join(dir, 'static-dist');
  const rootDir = path.resolve(__dirname, '..');

  // --password CLI argument MUST be rejected
  const badFlag = spawnSync(process.execPath, [path.join(rootDir, 'server', 'index.js'), 'user-create', '--username', 'cliuser', '--password', 'Nope-Password-123!'], {
    env: { ...process.env, COUNTERFACTUAL_DB_PATH: dbPath },
    encoding: 'utf8'
  });
  assert.notEqual(badFlag.status, 0);
  assert.match(badFlag.stderr, /forbidden/i);

  // Provision via --password-stdin succeeds without leaking password in stdout
  const okCreate = spawnSync(process.execPath, [path.join(rootDir, 'server', 'index.js'), 'user-create', '--username', 'cliuser', '--display-name', 'CLI User', '--password-stdin'], {
    env: { ...process.env, COUNTERFACTUAL_DB_PATH: dbPath },
    input: 'Cli-Safe-Password-123!\n',
    encoding: 'utf8'
  });
  assert.equal(okCreate.status, 0, okCreate.stderr);
  assert.equal(okCreate.stdout.includes('Cli-Safe-Password-123!'), false);
  assert.match(okCreate.stdout, /"username": "cliuser"/);

  // Static-only offline builder exports strictly 26 allowlisted browser files and zero DB/server/docs/test files
  const buildStatic = spawnSync(process.execPath, [path.join(rootDir, 'scripts', 'build-static-offline.mjs'), staticOut], {
    encoding: 'utf8'
  });
  assert.equal(buildStatic.status, 0, buildStatic.stderr);
  const info = JSON.parse(buildStatic.stdout);
  assert.equal(info.fileCount, 26);
  assert.equal(info.totalArtifactFiles, 27);
  assert.equal(info.runtimeMode, 'static-offline');
  assert.equal(fs.existsSync(path.join(staticOut, 'release-manifest.json')), true);
  assert.equal(fs.existsSync(path.join(staticOut, 'index.html')), true);
  assert.equal(fs.existsSync(path.join(staticOut, 'copilot-evidence.js')), true);
  assert.equal(fs.existsSync(path.join(staticOut, 'copilot-ui.js')), true);
  assert.equal(fs.existsSync(path.join(staticOut, 'learning-cases.js')), true);
  assert.equal(fs.existsSync(path.join(staticOut, 'learning-engine.js')), true);
  assert.equal(fs.existsSync(path.join(staticOut, 'learning-ui.js')), true);
  assert.equal(fs.existsSync(path.join(staticOut, 'server')), false);
  assert.equal(fs.existsSync(path.join(staticOut, 'data')), false);
  assert.equal(fs.existsSync(path.join(staticOut, 'engine.test.js')), false);
});

test('AuthService closes scrypt-vs-reset/disable TOCTOU race and enforces bounded throttle map eviction', async (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'race.sqlite');
  const store = openWorkspaceStore({ dbPath });
  cleanup.defer(() => store.close());

  // Use real OWASP scrypt latency (~180ms) so disableAccount/resetPassword runs mid-authenticate()
  const auth = createAuthService(store, {
    maxPerUserFailures: 10,
    maxGlobalFailures: 20,
    maxThrottleKeys: 3
  });

  await auth.createAccount({ username: 'racer', password: 'Racer-Old-Password-1!' });

  // Launch login, then immediately disable the account while async scrypt is still running
  const loginPromise = auth.authenticate({ username: 'racer', password: 'Racer-Old-Password-1!' });
  auth.disableAccount({ username: 'racer' });

  await assert.rejects(
    () => loginPromise,
    (err) => err instanceof StoreError && err.status === 401 && err.code === 'INVALID_CREDENTIALS',
    'Login must fail inside BEGIN IMMEDIATE if account was disabled mid-scrypt'
  );

  // Verify zero sessions were inserted for the disabled account
  const rawDb = new DatabaseSync(dbPath, { readOnly: true });
  let count;
  try {
    count = rawDb.prepare('SELECT COUNT(*) AS c FROM sessions').get().c;
  } finally {
    rawDb.close();
  }
  assert.equal(count, 0);

  // Bounded throttle key map must never exceed maxThrottleKeys (3) even across 6 distinct unknown usernames
  const fastAuth = createAuthService(store, {
    scryptParams: FAST_SCRYPT,
    maxPerUserFailures: 10,
    maxGlobalFailures: 50,
    maxThrottleKeys: 3
  });
  for (let i = 0; i < 6; i += 1) {
    await assert.rejects(
      () => fastAuth.authenticate({ username: 'unknown_u' + i, password: 'Wrong-Password-123!' }),
      (err) => err.status === 401
    );
  }
  assert.ok(fastAuth._throttleSize() <= 3, 'Per-username throttle map must stay strictly bounded at maxThrottleKeys');
});
