'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const WorkspaceStoreHelper = require('../workspace-store.js');
const { startLocalServer, MAX_BODY_BYTES, MAX_LOGIN_BODY_BYTES } = require('./http.js');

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
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-phase5b-http-'));
      stack.push(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
      return dir;
    }
  };
}

function rawRequest(port, options, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method: options.method || 'GET',
        path: options.path || '/',
        headers: options.headers || {}
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (_ignore) {
            // Non-JSON body
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (body !== undefined && body !== null) {
      req.write(body);
    }
    req.end();
  });
}

function createCookieJar(port) {
  const cookies = new Map();
  let csrfToken = '';

  function ingestSetCookies(setCookieHeaders) {
    if (!Array.isArray(setCookieHeaders)) return;
    for (const raw of setCookieHeaders) {
      const parts = raw.split(';').map((s) => s.trim());
      const [name, ...rest] = parts[0].split('=');
      const val = rest.join('=');
      const isClear = parts.some((p) => /^max-age=0$/i.test(p)) || val === '';
      if (isClear) cookies.delete(name);
      else cookies.set(name, val);
    }
  }

  function cookieHeader() {
    return [...cookies.entries()].map(([k, v]) => k + '=' + v).join('; ');
  }

  async function request(method, reqPath, bodyObj, extraHeaders) {
    const headers = Object.assign({}, extraHeaders || {});
    const ck = cookieHeader();
    if (ck && !headers.Cookie) headers.Cookie = ck;
    let payload = null;
    if (bodyObj !== undefined && bodyObj !== null) {
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
      payload = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
    }
    const res = await rawRequest(port, { method, path: reqPath, headers }, payload);
    ingestSetCookies(res.headers['set-cookie']);
    return res;
  }

  async function login(username, password) {
    const pre = await request('GET', '/api/v1/csrf');
    assert.equal(pre.status, 200);
    const res = await request(
      'POST',
      '/api/v1/auth/login',
      { username, password },
      { 'X-Counterfactual-CSRF': pre.json.csrfToken }
    );
    if (res.status === 200 && res.json && res.json.csrfToken) {
      csrfToken = res.json.csrfToken;
    }
    return res;
  }

  return {
    cookies,
    cookieHeader,
    getCsrf: () => csrfToken,
    setCsrf: (t) => { csrfToken = t; },
    request,
    login
  };
}

test('startLocalServer rejects non-loopback bind hosts', async (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  await assert.rejects(
    () => startLocalServer({ host: '0.0.0.0', port: 0, dbPath: path.join(dir, 'nope.sqlite') }),
    /loopback/i
  );
  await assert.rejects(
    () => startLocalServer({ host: '192.168.1.5', port: 0, dbPath: path.join(dir, 'nope2.sqlite') }),
    /loopback/i
  );
});

test('Authenticated two-account isolation, IDOR 404, cross-session CSRF swaps, CAS conflicts, and restart durability', async (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'tenancy.sqlite');
  const logLines = [];

  let instance = await startLocalServer({
    port: 0,
    dbPath,
    authOptions: { scryptParams: FAST_SCRYPT },
    logger: (line) => logLines.push(line)
  });
  let port = instance.port;
  cleanup.defer(async () => {
    if (instance) await instance.close();
  });

  await instance.auth.createAccount({ username: 'alice', password: 'Alice-Secret-Pass-1!', displayName: 'Alice' });
  await instance.auth.createAccount({ username: 'bob', password: 'Bob-Secret-Pass-222!', displayName: 'Bob' });

  // Health is public and minimal
  const health = await rawRequest(port, { path: '/api/v1/health' });
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.mode, 'local-authenticated');
  assert.equal('dbPath' in health.json, false);
  assert.equal('csrfToken' in health.json, false);

  // Unauthenticated protected workspace endpoints fail closed with 401
  const unauthList = await rawRequest(port, { path: '/api/v1/workspaces' });
  assert.equal(unauthList.status, 401);
  assert.equal(unauthList.json.error.code, 'UNAUTHENTICATED');

  const unauthSession = await rawRequest(port, { path: '/api/v1/auth/session' });
  assert.equal(unauthSession.status, 200);
  assert.equal(unauthSession.json.authenticated, false);
  assert.equal(unauthSession.json.user, null);

  // Isolated cookie jars for Alice and Bob
  const jarA = createCookieJar(port);
  const jarB = createCookieJar(port);

  // Login without pre-auth CSRF cookie/header fails with 403
  const noCsrfLogin = await rawRequest(
    port,
    { method: 'POST', path: '/api/v1/auth/login', headers: { 'Content-Type': 'application/json' } },
    JSON.stringify({ username: 'alice', password: 'Alice-Secret-Pass-1!' })
  );
  assert.equal(noCsrfLogin.status, 403);
  assert.equal(noCsrfLogin.json.error.code, 'CSRF_TOKEN_INVALID');

  // Wrong password and unknown user return identical generic 401
  const preBad = await jarA.request('GET', '/api/v1/csrf');
  const badPass = await jarA.request(
    'POST',
    '/api/v1/auth/login',
    { username: 'alice', password: 'Wrong-Password-999!' },
    { 'X-Counterfactual-CSRF': preBad.json.csrfToken }
  );
  const unknownUser = await jarA.request(
    'POST',
    '/api/v1/auth/login',
    { username: 'nobody_here', password: 'Wrong-Password-999!' },
    { 'X-Counterfactual-CSRF': preBad.json.csrfToken }
  );
  assert.equal(badPass.status, 401);
  assert.equal(unknownUser.status, 401);
  assert.deepEqual(badPass.json, unknownUser.json);

  // Valid logins for Alice and Bob
  const loginA = await jarA.login('alice', 'Alice-Secret-Pass-1!');
  const loginB = await jarB.login('bob', 'Bob-Secret-Pass-222!');
  assert.equal(loginA.status, 200);
  assert.equal(loginB.status, 200);
  assert.equal(loginA.json.user.username, 'alice');
  assert.equal(loginB.json.user.username, 'bob');
  assert.notEqual(jarA.getCsrf(), jarB.getCsrf(), 'CSRF tokens must be session-bound, not process-global');

  // Alice creates Workspace A; Bob creates Workspace B
  const createA = await jarA.request(
    'POST',
    '/api/v1/workspaces',
    { fromSeed: true, title: 'Alice Private Model' },
    { 'X-Counterfactual-CSRF': jarA.getCsrf() }
  );
  const createB = await jarB.request(
    'POST',
    '/api/v1/workspaces',
    { fromSeed: true, title: 'Bob Private Model' },
    { 'X-Counterfactual-CSRF': jarB.getCsrf() }
  );
  assert.equal(createA.status, 201);
  assert.equal(createB.status, 201);
  const wsA = createA.json.workspace;
  const wsB = createB.json.workspace;

  // Each sees ONLY their own workspaces
  const listA = await jarA.request('GET', '/api/v1/workspaces');
  const listB = await jarB.request('GET', '/api/v1/workspaces');
  assert.deepEqual(listA.json.workspaces.map((w) => w.id), [wsA.id]);
  assert.deepEqual(listB.json.workspaces.map((w) => w.id), [wsB.id]);

  // IDOR checks: Alice GET/PUT on Bob's workspace MUST match nonexistent 404 identically (no 409 leak!)
  const missingGet = await jarA.request('GET', '/api/v1/workspaces/ws-000000000000000000000000');
  const foreignGet = await jarA.request('GET', '/api/v1/workspaces/' + wsB.id);
  assert.equal(missingGet.status, 404);
  assert.equal(foreignGet.status, 404);
  assert.deepEqual(foreignGet.json, missingGet.json);

  const foreignPutStale = await jarA.request(
    'PUT',
    '/api/v1/workspaces/' + wsB.id,
    { expectedRevision: 99, model: wsA.model },
    { 'X-Counterfactual-CSRF': jarA.getCsrf() }
  );
  const foreignPutValidRev = await jarA.request(
    'PUT',
    '/api/v1/workspaces/' + wsB.id,
    { expectedRevision: 1, model: wsA.model },
    { 'X-Counterfactual-CSRF': jarA.getCsrf() }
  );
  assert.equal(foreignPutStale.status, 404);
  assert.equal(foreignPutValidRev.status, 404);
  assert.equal(foreignPutStale.json.error.code, 'WORKSPACE_NOT_FOUND');
  assert.equal(foreignPutStale.json.error.details, undefined);

  // Forged ownerId in body rejected with 422
  const spoofOwner = await jarA.request(
    'POST',
    '/api/v1/workspaces',
    { fromSeed: true, title: 'Spoof', ownerId: loginB.json.user.id },
    { 'X-Counterfactual-CSRF': jarA.getCsrf() }
  );
  assert.equal(spoofOwner.status, 422);

  // Cross-session CSRF token swap (Alice's cookie + Bob's CSRF token) -> 403!
  const swapCsrf = await jarA.request(
    'POST',
    '/api/v1/workspaces',
    { fromSeed: true, title: 'Swapped CSRF' },
    { 'X-Counterfactual-CSRF': jarB.getCsrf() }
  );
  assert.equal(swapCsrf.status, 403);
  assert.equal(swapCsrf.json.error.code, 'CSRF_TOKEN_INVALID');

  // Same-owner simultaneous PUT race -> [200, 409]
  const m1 = JSON.parse(JSON.stringify(wsA.model));
  m1.scenarios[1].overrides.ads = { mode: 'do', value: 0 };
  const m2 = JSON.parse(JSON.stringify(wsA.model));
  m2.nodes[0].note = 'Race edit 2';

  const [r1, r2] = await Promise.all([
    jarA.request('PUT', '/api/v1/workspaces/' + wsA.id, { expectedRevision: 1, model: m1 }, { 'X-Counterfactual-CSRF': jarA.getCsrf() }),
    jarA.request('PUT', '/api/v1/workspaces/' + wsA.id, { expectedRevision: 1, model: m2 }, { 'X-Counterfactual-CSRF': jarA.getCsrf() })
  ]);
  assert.deepEqual([r1.status, r2.status].sort((a, b) => a - b), [200, 409]);

  // Bob's workspace is completely unaltered by Alice's IDOR attempts
  const bobCheck = await jarB.request('GET', '/api/v1/workspaces/' + wsB.id);
  assert.equal(bobCheck.status, 200);
  assert.equal(bobCheck.json.workspace.revision, 1);

  // True server restart: persistent SQLite sessions & workspaces survive!
  await instance.close();
  instance = await startLocalServer({
    port: 0,
    dbPath,
    authOptions: { scryptParams: FAST_SCRYPT },
    logger: (line) => logLines.push(line)
  });
  port = instance.port;
  const reloadedA = await rawRequest(port, {
    path: '/api/v1/workspaces/' + wsA.id,
    headers: { Cookie: jarA.cookieHeader() }
  });
  assert.equal(reloadedA.status, 200);
  assert.equal(reloadedA.json.workspace.revision, 2);

  // Logout requires JSON Content-Type (415) & valid session CSRF (403), then revokes session
  const badLogoutMime = await rawRequest(port, {
    method: 'POST',
    path: '/api/v1/auth/logout',
    headers: {
      Cookie: jarA.cookieHeader(),
      'Content-Type': 'text/plain',
      'X-Counterfactual-CSRF': jarA.getCsrf()
    }
  }, '{}');
  assert.equal(badLogoutMime.status, 415);

  const okLogout = await rawRequest(port, {
    method: 'POST',
    path: '/api/v1/auth/logout',
    headers: {
      Cookie: jarA.cookieHeader(),
      'Content-Type': 'application/json',
      'X-Counterfactual-CSRF': jarA.getCsrf()
    }
  }, '{}');
  assert.equal(okLogout.status, 200);
  assert.equal(okLogout.json.authenticated, false);

  // Replay of revoked Alice cookie -> 401
  const afterLogout = await rawRequest(port, {
    path: '/api/v1/workspaces/' + wsA.id,
    headers: { Cookie: jarA.cookieHeader() }
  });
  assert.equal(afterLogout.status, 401);

  // Logs must NEVER contain passwords, session cookies, or CSRF tokens
  const joinedLogs = logLines.join('\n');
  assert.equal(joinedLogs.includes('Alice-Secret-Pass-1!'), false);
  assert.equal(joinedLogs.includes(jarA.getCsrf()), false);
  assert.equal(joinedLogs.includes(jarB.getCsrf()), false);
});

test('HTTP security boundaries: Host, Origin/null, Sec-Fetch-Site, traversal, allowlist, oversized login/model, and sentinel privacy', async (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'sec.sqlite');
  const logLines = [];
  const instance = await startLocalServer({
    port: 0,
    dbPath,
    authOptions: { scryptParams: FAST_SCRYPT },
    logger: (l) => logLines.push(l)
  });
  const port = instance.port;
  cleanup.defer(() => instance.close());

  await instance.auth.createAccount({ username: 'secuser', password: 'SecUser-Password-99!' });
  const jar = createCookieJar(port);
  const login = await jar.login('secuser', 'SecUser-Password-99!');
  assert.equal(login.status, 200);

  // Host / Origin / null / Sec-Fetch-Site rejections
  assert.equal((await rawRequest(port, { path: '/api/v1/health', headers: { Host: 'evil.example:' + port } })).status, 403);
  assert.equal((await rawRequest(port, { path: '/api/v1/workspaces', headers: { Origin: 'http://evil.example' } })).status, 403);
  assert.equal((await rawRequest(port, { path: '/api/v1/workspaces', headers: { Origin: 'null' } })).status, 403);
  assert.equal((await rawRequest(port, { path: '/api/v1/workspaces', headers: { Host: '127.0.0.1:' + port, Origin: 'http://localhost:' + port } })).status, 403);
  assert.equal((await rawRequest(port, { path: '/api/v1/workspaces', headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403);

  // Oversized login body (> 4 KiB) -> 413
  const pre = await rawRequest(port, { path: '/api/v1/csrf' });
  const hugeLogin = '{"username":"secuser","password":"' + 'p'.repeat(MAX_LOGIN_BODY_BYTES + 256) + '"}';
  const bigLoginRes = await rawRequest(port, {
    method: 'POST',
    path: '/api/v1/auth/login',
    headers: {
      'Content-Type': 'application/json',
      Cookie: pre.headers['set-cookie'][0].split(';')[0],
      'X-Counterfactual-CSRF': pre.json.csrfToken
    }
  }, hugeLogin);
  assert.equal(bigLoginRes.status, 413);

  // Oversized workspace body (> 2 MiB) -> 413
  const hugeModel = '{"fromSeed":true,"title":"' + 'a'.repeat(MAX_BODY_BYTES + 1024) + '"}';
  const bigWsRes = await jar.request('POST', '/api/v1/workspaces', hugeModel, { 'X-Counterfactual-CSRF': jar.getCsrf() });
  assert.equal(bigWsRes.status, 413);

  // DELETE omitted -> 405
  const delRes = await jar.request('DELETE', '/api/v1/workspaces/ws-0123456789abcdef01234567', null, { 'X-Counterfactual-CSRF': jar.getCsrf() });
  assert.equal(delRes.status, 405);

  // Static allowlist + strict SHA-256 CSP + path traversal protection
  const indexRes = await rawRequest(port, { path: '/' });
  assert.equal(indexRes.status, 200);
  assert.match(indexRes.headers['content-security-policy'], /script-src 'self' 'sha256-/);
  for (const p of ['/../package.json', '/%2e%2e/server/auth.js', '/server/auth.js', '/data/counterfactual.sqlite', '/.gitignore', '/docs/api.md', '/engine.test.js']) {
    const res = await rawRequest(port, { path: p });
    assert.equal(res.status, 404, 'Expected 404 for ' + p);
  }

  // Raw-row sentinel rejected & absent from SQLite and logs
  const sentinelModel = WorkspaceStoreHelper.createSeedModelV1();
  sentinelModel.rawDataset = [{ unitId: 'SENTINEL_5B_ROW_77777', spend: 999 }];
  const sentRes = await jar.request(
    'POST',
    '/api/v1/workspaces',
    { title: 'Sentinel Attempt', model: sentinelModel },
    { 'X-Counterfactual-CSRF': jar.getCsrf() }
  );
  assert.equal(sentRes.status, 422);
  assert.equal(JSON.stringify(sentRes.json).includes('SENTINEL_5B_ROW_77777'), false);
  assert.equal(logLines.join('\n').includes('SENTINEL_5B_ROW_77777'), false);
  for (const suffix of ['', '-wal', '-shm']) {
    const p = dbPath + suffix;
    if (fs.existsSync(p)) {
      assert.equal(fs.readFileSync(p, 'latin1').includes('SENTINEL_5B_ROW_77777'), false);
    }
  }
});

test('Phase 6 HTTP copilot boundaries: auth, passive status, CSRF, foreign workspace 404, loopback fixture assist, fallback & mid-flight logout', async (t) => {
  const Copilot = require('../copilot-evidence.js');
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'copilot.sqlite');

  // 1. Default unconfigured server
  const uncfg = await startLocalServer({
    port: 0,
    dbPath,
    authOptions: { scryptParams: FAST_SCRYPT },
    copilotOptions: { url: '', model: '' },
    logger: () => {}
  });
  cleanup.defer(() => uncfg.close());

  await uncfg.auth.createAccount({ username: 'alice', password: 'Alice-Copilot-Pass-1!' });
  await uncfg.auth.createAccount({ username: 'bob', password: 'Bob-Copilot-Pass-2!' });

  // Unauthenticated status/assist -> 401
  assert.equal((await rawRequest(uncfg.port, { path: '/api/v1/copilot/status' })).status, 401);
  assert.equal((await rawRequest(uncfg.port, { method: 'POST', path: '/api/v1/copilot/assist', headers: { 'Content-Type': 'application/json' } }, '{}')).status, 401);

  const jarA = createCookieJar(uncfg.port);
  const jarB = createCookieJar(uncfg.port);
  assert.equal((await jarA.login('alice', 'Alice-Copilot-Pass-1!')).status, 200);
  assert.equal((await jarB.login('bob', 'Bob-Copilot-Pass-2!')).status, 200);

  // Passive status: configured: false, reachable: 'unavailable'
  const stRes = await rawRequest(uncfg.port, { path: '/api/v1/copilot/status', headers: { Cookie: jarA.cookieHeader() } });
  assert.equal(stRes.status, 200);
  assert.equal(stRes.json.configured, false);
  assert.equal(stRes.json.reachable, 'unavailable');
  assert.equal(stRes.json.label, 'Local model not connected');

  // Alice creates a workspace
  const wsARes = await jarA.request('POST', '/api/v1/workspaces', { fromSeed: true, title: 'Alice Model' }, { 'X-Counterfactual-CSRF': jarA.getCsrf() });
  assert.equal(wsARes.status, 201);
  const wsAId = wsARes.json.workspace.id;

  const model = WorkspaceStoreHelper.createSeedModelV1();
  const snap = Copilot.buildEvidenceSnapshot({ model, activeScenarioId: 'campaign', selection: { kind: 'node', id: 'profit' } });
  const payload = Copilot.buildModelPayload(snap, 'explain_selection');

  // Missing CSRF -> 403; non-JSON -> 415
  const noCsrf = await jarA.request('POST', '/api/v1/copilot/assist', { intent: 'explain_selection', snapshotFingerprint: payload.snapshotFingerprint, payload });
  assert.equal(noCsrf.status, 403);
  const badMime = await rawRequest(uncfg.port, {
    method: 'POST',
    path: '/api/v1/copilot/assist',
    headers: { Cookie: jarA.cookieHeader(), 'Content-Type': 'text/plain', 'X-Counterfactual-CSRF': jarA.getCsrf() }
  }, 'hello');
  assert.equal(badMime.status, 415);

  // Prohibited note/raw key in payload -> 422
  const badPayload = Object.assign({}, payload, { notes: 'SECRET_NOTE_SENTINEL' });
  const badPRes = await jarA.request('POST', '/api/v1/copilot/assist', { intent: 'explain_selection', snapshotFingerprint: payload.snapshotFingerprint, payload: badPayload }, { 'X-Counterfactual-CSRF': jarA.getCsrf() });
  assert.equal(badPRes.status, 422);

  // Bob probing Alice's workspaceId -> indistinguishable 404 (BEFORE COPILOT_NOT_CONFIGURED)
  const bobIdor = await jarB.request('POST', '/api/v1/copilot/assist', { workspaceId: wsAId, intent: 'explain_selection', snapshotFingerprint: payload.snapshotFingerprint, payload }, { 'X-Counterfactual-CSRF': jarB.getCsrf() });
  assert.equal(bobIdor.status, 404);
  assert.equal(bobIdor.json.error.code, 'WORKSPACE_NOT_FOUND');

  // Alice on unconfigured server -> 503 COPILOT_NOT_CONFIGURED
  const notCfg = await jarA.request('POST', '/api/v1/copilot/assist', { workspaceId: wsAId, intent: 'explain_selection', snapshotFingerprint: payload.snapshotFingerprint, payload }, { 'X-Counterfactual-CSRF': jarA.getCsrf() });
  assert.equal(notCfg.status, 503);
  assert.equal(notCfg.json.error.code, 'COPILOT_NOT_CONFIGURED');

  // Static allowlist exposes copilot-evidence.js and blocks server/copilot-adapter.js
  assert.equal((await rawRequest(uncfg.port, { path: '/copilot-evidence.js' })).status, 200);
  assert.equal((await rawRequest(uncfg.port, { path: '/server/copilot-adapter.js' })).status, 404);

  // 2. Configured loopback fixture server + mid-flight logout revocation check
  let delayReply = false;
  let releaseDelayed = null;
  let fixtureMode = 'valid';
  let sawWorkspaceId = false;
  const fixtureSrv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      if (bodyStr.includes(wsAId)) sawWorkspaceId = true;
      const send = () => {
        if (res.writableEnded) return;
        const content = fixtureMode === 'valid'
          ? {
              snapshotFingerprint: payload.snapshotFingerprint,
              intent: 'explain_selection',
              templateId: 'tpl_sign_conflict',
              citedRefs: [payload.evidenceItems[0].ref, payload.evidenceItems[1].ref],
              rankedActionIds: ['act_open_attribution'],
              qualifierIds: ['qual_structural_conditional']
            }
          : {
              snapshotFingerprint: payload.snapshotFingerprint,
              intent: 'explain_selection',
              templateId: 'tpl_sign_conflict',
              citedRefs: ['ev-99'],
              rankedActionIds: [],
              qualifierIds: ['qual_structural_conditional']
            };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: { content: JSON.stringify(content) } }));
      };
      if (delayReply) {
        releaseDelayed = send;
      } else {
        send();
      }
    });
  });
  await new Promise((r) => fixtureSrv.listen(0, '127.0.0.1', r));
  cleanup.defer(() => new Promise((r) => {
    fixtureSrv.close(r);
    if (typeof fixtureSrv.closeIdleConnections === 'function') fixtureSrv.closeIdleConnections();
  }));
  const fixtureUrl = 'http://127.0.0.1:' + fixtureSrv.address().port;

  const cfgSrv = await startLocalServer({
    port: 0,
    dbPath: path.join(dir, 'copilot-cfg.sqlite'),
    authOptions: { scryptParams: FAST_SCRYPT },
    copilotOptions: { url: fixtureUrl, model: 'fixture-ollama:3b' },
    logger: () => {}
  });
  cleanup.defer(() => cfgSrv.close());

  await cfgSrv.auth.createAccount({ username: 'alice', password: 'Alice-Copilot-Pass-1!' });
  const jarCfg = createCookieJar(cfgSrv.port);
  assert.equal((await jarCfg.login('alice', 'Alice-Copilot-Pass-1!')).status, 200);
  const wsCfg = (await jarCfg.request('POST', '/api/v1/workspaces', { fromSeed: true, title: 'Alice Cfg' }, { 'X-Counterfactual-CSRF': jarCfg.getCsrf() })).json.workspace;

  // Passive status honestly reports unverified
  const stCfg = await rawRequest(cfgSrv.port, { path: '/api/v1/copilot/status', headers: { Cookie: jarCfg.cookieHeader() } });
  assert.equal(stCfg.status, 200);
  assert.equal(stCfg.json.configured, true);
  assert.equal(stCfg.json.reachable, 'unverified');

  // Valid structured assist succeeds & never forwards workspaceId
  const okAssist = await jarCfg.request('POST', '/api/v1/copilot/assist', {
    workspaceId: wsCfg.id,
    intent: 'explain_selection',
    snapshotFingerprint: payload.snapshotFingerprint,
    payload
  }, { 'X-Counterfactual-CSRF': jarCfg.getCsrf() });
  assert.equal(okAssist.status, 200);
  assert.equal(okAssist.json.mode, 'local_model_assisted');
  assert.equal(okAssist.json.fallback, false);
  assert.equal(sawWorkspaceId, false, 'workspaceId must be stripped before provider call');

  // Hallucinated ref -> 200 safe deterministic fallback
  fixtureMode = 'bad_ref';
  const fbAssist = await jarCfg.request('POST', '/api/v1/copilot/assist', {
    workspaceId: wsCfg.id,
    intent: 'explain_selection',
    snapshotFingerprint: payload.snapshotFingerprint,
    payload
  }, { 'X-Counterfactual-CSRF': jarCfg.getCsrf() });
  assert.equal(fbAssist.status, 200);
  assert.equal(fbAssist.json.fallback, true);
  assert.equal(fbAssist.json.reason, 'INVENTED_EVIDENCE_REF');

  // Mid-flight logout while model call is pending -> post-upstream check returns 401
  fixtureMode = 'valid';
  delayReply = true;
  const inflight = jarCfg.request('POST', '/api/v1/copilot/assist', {
    workspaceId: wsCfg.id,
    intent: 'explain_selection',
    snapshotFingerprint: payload.snapshotFingerprint,
    payload
  }, { 'X-Counterfactual-CSRF': jarCfg.getCsrf() });
  await new Promise((r) => setTimeout(r, 40));
  const loRes = await jarCfg.request('POST', '/api/v1/auth/logout', {}, { 'X-Counterfactual-CSRF': jarCfg.getCsrf() });
  assert.equal(loRes.status, 200);
  if (releaseDelayed) releaseDelayed();
  const afterMidFlightLogout = await inflight;
  assert.equal(afterMidFlightLogout.status, 401);
});

test('Phase 8B C4 & C9 regressions: Permissions-Policy, SVG CSP, and If-Match expectedRevision fallback on PUT', async (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'headers-ifmatch.sqlite');
  const instance = await startLocalServer({
    port: 0,
    dbPath,
    authOptions: { scryptParams: FAST_SCRYPT },
    logger: () => {}
  });
  const port = instance.port;
  cleanup.defer(() => instance.close());

  const expectedPermissions = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';
  const expectedSvgCsp = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

  // C4: Permissions-Policy on HTML, SVG, and API + restrictive CSP on SVG
  const htmlRes = await rawRequest(port, { path: '/' });
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers['permissions-policy'], expectedPermissions);

  const svgRes = await rawRequest(port, { path: '/assets/divergence-mark.svg' });
  assert.equal(svgRes.status, 200);
  assert.equal(svgRes.headers['permissions-policy'], expectedPermissions);
  assert.equal(svgRes.headers['content-security-policy'], expectedSvgCsp);

  const healthRes = await rawRequest(port, { path: '/api/v1/health' });
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers['permissions-policy'], expectedPermissions);

  // C9: PUT /api/v1/workspaces/:id honors If-Match when body.expectedRevision is omitted, rejects mismatches & rev-0
  await instance.auth.createAccount({ username: 'ifmatch_user', password: 'IfMatch-Password-123!' });
  const jar = createCookieJar(port);
  assert.equal((await jar.login('ifmatch_user', 'IfMatch-Password-123!')).status, 200);

  const created = await jar.request(
    'POST',
    '/api/v1/workspaces',
    { fromSeed: true, title: 'If-Match Test' },
    { 'X-Counterfactual-CSRF': jar.getCsrf() }
  );
  assert.equal(created.status, 201);
  const ws = created.json.workspace;

  // Omit expectedRevision in body, supply valid If-Match: "rev-1" -> succeeds (200, rev 2)
  const m2 = JSON.parse(JSON.stringify(ws.model));
  m2.nodes[0].note = 'Updated via If-Match only';
  const putIfMatchOnly = await jar.request(
    'PUT',
    '/api/v1/workspaces/' + ws.id,
    { model: m2 },
    { 'X-Counterfactual-CSRF': jar.getCsrf(), 'If-Match': '"rev-1"' }
  );
  assert.equal(putIfMatchOnly.status, 200);
  assert.equal(putIfMatchOnly.json.workspace.revision, 2);
  assert.equal(putIfMatchOnly.headers.etag, '"rev-2"');

  // Stale If-Match: "rev-1" (without body expectedRevision) -> 409 REVISION_CONFLICT
  const putStaleIfMatch = await jar.request(
    'PUT',
    '/api/v1/workspaces/' + ws.id,
    { model: m2 },
    { 'X-Counterfactual-CSRF': jar.getCsrf(), 'If-Match': '"rev-1"' }
  );
  assert.equal(putStaleIfMatch.status, 409);
  assert.equal(putStaleIfMatch.json.error.code, 'REVISION_CONFLICT');

  // Disagreeing If-Match and body expectedRevision -> 400 INVALID_REVISION
  const putMismatch = await jar.request(
    'PUT',
    '/api/v1/workspaces/' + ws.id,
    { expectedRevision: 2, model: m2 },
    { 'X-Counterfactual-CSRF': jar.getCsrf(), 'If-Match': '"rev-1"' }
  );
  assert.equal(putMismatch.status, 400);
  assert.equal(putMismatch.json.error.code, 'INVALID_REVISION');

  // Invalid non-positive If-Match: "rev-0" -> 400 INVALID_REVISION
  const putZero = await jar.request(
    'PUT',
    '/api/v1/workspaces/' + ws.id,
    { model: m2 },
    { 'X-Counterfactual-CSRF': jar.getCsrf(), 'If-Match': '"rev-0"' }
  );
  assert.equal(putZero.status, 400);
  assert.equal(putZero.json.error.code, 'INVALID_REVISION');
});

test('Phase 8D lifecycle regression: server.close() closes idle keep-alive sockets promptly, is idempotent, and LIFO cleanup closes handles before unlink', async (t) => {
  const events = [];
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  cleanup.defer(() => events.push('dir-sentinel-before-unlink'));

  const dbPath = path.join(dir, 'lifecycle.sqlite');
  const instance = await startLocalServer({
    port: 0,
    dbPath,
    authOptions: { scryptParams: FAST_SCRYPT },
    logger: () => {}
  });
  cleanup.defer(async () => {
    await instance.close();
    events.push('server-and-store-closed');
  });

  // Issue a keep-alive HTTP/1.1 request so an idle socket remains pooled on the server
  const keepAliveAgent = new http.Agent({ keepAlive: true, keepAliveMsecs: 60000 });
  cleanup.defer(() => keepAliveAgent.destroy());
  const res = await new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port: instance.port, path: '/api/v1/health', agent: keepAliveAgent },
      (r) => {
        r.resume();
        r.on('end', () => resolve(r.statusCode));
      }
    );
    req.on('error', reject);
    req.end();
  });
  assert.equal(res, 200);

  // Closing the server must not hang for keepAliveTimeout (5000ms) and must be idempotent
  const t0 = Date.now();
  await Promise.all([instance.close(), instance.close()]);
  const elapsedMs = Date.now() - t0;
  assert.ok(elapsedMs < 2000, `Expected prompt server shutdown with idle keep-alive socket, got ${elapsedMs}ms`);

  // Verify SQLite store was actually closed by instance.close() before temp directory removal
  assert.throws(() => instance.store._ensureOpen(), /closed/i);
  assert.equal(events.length, 0, 'LIFO cleanup hooks run in t.after after assertions');
});
