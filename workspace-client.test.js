'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const WorkspaceClient = require('./workspace-client.js');
const { startLocalServer } = require('./server/http.js');

const FAST_SCRYPT = { N: 1024, r: 8, p: 1, keylen: 32, maxmem: 16 * 1024 * 1024 };

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeJsonResponse(status, body, headers, extra) {
  const hdrs = new Map(Object.entries(Object.assign({ 'content-type': 'application/json; charset=utf-8' }, headers || {})).map(([k, v]) => [k.toLowerCase(), v]));
  return Object.assign({
    ok: status >= 200 && status < 300,
    status,
    redirected: false,
    headers: { get: (k) => hdrs.get(String(k).toLowerCase()) ?? null },
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body);
    }
  }, extra || {});
}

test('canProbeServer allows only loopback http: in local-server mode and strictly blocks file:, https:, public hosts, and static-offline builds', () => {
  const localDoc = { querySelector: () => ({ getAttribute: () => 'local-server' }) };
  const staticDoc = { querySelector: () => ({ getAttribute: () => 'static-offline' }) };

  assert.equal(WorkspaceClient.getRuntimeMode(localDoc), 'local-server');
  assert.equal(WorkspaceClient.getRuntimeMode(staticDoc), 'static-offline');

  // Offline file: and missing location blocked
  assert.equal(WorkspaceClient.canProbeServer({ protocol: 'file:' }, localDoc), false);
  assert.equal(WorkspaceClient.canProbeServer(null, localDoc), false);

  // Public HTTP and HTTPS origins blocked even in local-server mode
  assert.equal(WorkspaceClient.canProbeServer({ protocol: 'https:', hostname: 'portfolio.example.org' }, localDoc), false);
  assert.equal(WorkspaceClient.canProbeServer({ protocol: 'https:', hostname: '127.0.0.1' }, localDoc), false);
  assert.equal(WorkspaceClient.canProbeServer({ protocol: 'http:', hostname: 'portfolio.example.org' }, localDoc), false);

  // Explicit static-offline mode blocks probing even on loopback 127.0.0.1 / localhost
  assert.equal(WorkspaceClient.canProbeServer({ protocol: 'http:', hostname: '127.0.0.1' }, staticDoc), false);
  assert.equal(WorkspaceClient.canProbeServer({ protocol: 'http:', hostname: 'localhost' }, staticDoc), false);

  // Loopback http: in local-server mode succeeds (including hostname derived from origin)
  assert.equal(WorkspaceClient.canProbeServer({ protocol: 'http:', hostname: '127.0.0.1' }, localDoc), true);
  assert.equal(WorkspaceClient.canProbeServer({ protocol: 'http:', hostname: 'localhost' }, localDoc), true);
  assert.equal(WorkspaceClient.canProbeServer({ protocol: 'http:', origin: 'http://127.0.0.1:4173' }, localDoc), true);
});

test('probeHealth handles static-host 404, HTML responses, and network errors cleanly', async () => {
  const staticClient = WorkspaceClient.createClient({
    fetchImpl: async () => makeJsonResponse(404, { error: 'Not found' })
  });
  assert.equal((await staticClient.probeHealth()).available, false);

  const htmlClient = WorkspaceClient.createClient({
    fetchImpl: async () => makeJsonResponse(200, '<html>login</html>', { 'content-type': 'text/html' })
  });
  assert.equal((await htmlClient.probeHealth()).available, false);

  const downClient = WorkspaceClient.createClient({
    fetchImpl: async () => { throw new TypeError('Failed to fetch'); }
  });
  assert.equal((await downClient.probeHealth()).available, false);
});

test('createClient rejects redirected or non-JSON 2xx responses and never fabricates revisions', async () => {
  const redirClient = WorkspaceClient.createClient({
    fetchImpl: async () => makeJsonResponse(200, { workspace: { id: 'ws-1', revision: 2 } }, {}, { redirected: true })
  });
  await assert.rejects(() => redirClient.getWorkspace('ws-1'), (err) => err instanceof WorkspaceClient.ClientError && err.code === 'UNEXPECTED_REDIRECT');

  // Malformed 200 missing valid monotonic revision MUST fail saveQueue (never synthesize expectedRevision + 1!)
  const badSaveClient = {
    getIdentityEpoch: () => 1,
    getPrincipalId: () => 'acc-a',
    async updateWorkspace() {
      return { ok: true }; // Missing workspace.id and workspace.revision!
    }
  };
  const q = WorkspaceClient.createSaveQueue({ client: badSaveClient });
  q.bindWorkspace({ id: 'ws-1', revision: 1, title: 'T', ownerId: 'acc-a' });
  q.enqueue({ model: { note: 'edit' }, title: 'T' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(q.getState().state, 'error', 'Malformed 2xx must enter error state, never Saved');
  assert.equal(q.getState().revision, 1, 'Revision must not be fabricated');
  assert.equal(q.isDirty(), true);
});

test('createClient CSRF retry requires identical authenticated principal and refuses cross-account replay', async () => {
  let currentUser = { id: 'acc-alice', username: 'alice', displayName: 'Alice' };
  let csrfVal = 'a'.repeat(64);
  let putCalls = 0;

  const client = WorkspaceClient.createClient({
    fetchImpl: async (url, init) => {
      if (url === '/api/v1/auth/session') {
        return makeJsonResponse(200, { authenticated: true, user: currentUser, session: { expiresAt: '2026-12-29T00:00:00Z', idleExpiresAt: '2026-12-28T12:00:00Z' } });
      }
      if (url === '/api/v1/csrf') {
        return makeJsonResponse(200, { csrfToken: csrfVal, scope: 'session' });
      }
      if (url === '/api/v1/workspaces/ws-1' && init.method === 'PUT') {
        putCalls += 1;
        if (putCalls === 1) {
          return makeJsonResponse(403, { error: { code: 'CSRF_TOKEN_INVALID', message: 'Expired' } });
        }
        return makeJsonResponse(200, { workspace: { id: 'ws-1', revision: 2, title: 'T', model: {} } });
      }
      throw new Error('Unexpected fetch: ' + url);
    }
  });

  client.setIdentity(currentUser, '0'.repeat(64));
  // Case 1: Same user still authenticated -> refreshes CSRF once and succeeds
  const ok = await client.updateWorkspace('ws-1', { expectedRevision: 1, model: {} });
  assert.equal(ok.workspace.revision, 2);
  assert.equal(putCalls, 2);

  // Case 2: Session silently switched to Bob in another tab before CSRF retry -> MUST refuse replay!
  putCalls = 0;
  const client2 = WorkspaceClient.createClient({
    fetchImpl: async (url, init) => {
      if (url === '/api/v1/auth/session') {
        return makeJsonResponse(200, { authenticated: true, user: { id: 'acc-bob', username: 'bob', displayName: 'Bob' } });
      }
      if (url === '/api/v1/csrf') {
        return makeJsonResponse(200, { csrfToken: 'b'.repeat(64), scope: 'session' });
      }
      if (url === '/api/v1/workspaces/ws-1' && init.method === 'PUT') {
        putCalls += 1;
        return makeJsonResponse(403, { error: { code: 'CSRF_TOKEN_INVALID', message: 'Wrong session' } });
      }
      throw new Error('Unexpected fetch: ' + url);
    }
  });
  client2.setIdentity({ id: 'acc-alice', username: 'alice' }, '0'.repeat(64));
  await assert.rejects(
    () => client2.updateWorkspace('ws-1', { expectedRevision: 1, model: {} }),
    (err) => err instanceof WorkspaceClient.ClientError && err.code === 'IDENTITY_CHANGED'
  );
  assert.equal(putCalls, 1, 'Must NOT replay Account A mutation under Account B session');
});

test('saveQueue discards delayed old-account replies after identity switch and captures same-owner draft on 401 expiry', async () => {
  const dDelayed = deferred();
  let epoch = 1;
  let principalId = 'acc-alice';
  let expiredPayload = null;

  const mockClient = {
    getIdentityEpoch: () => epoch,
    getPrincipalId: () => principalId,
    async updateWorkspace() {
      return dDelayed.promise;
    }
  };

  const q = WorkspaceClient.createSaveQueue({
    client: mockClient,
    onAuthExpired: (draft) => { expiredPayload = draft; }
  });

  q.bindWorkspace({ id: 'ws-alice', revision: 1, title: 'Alice Plan', ownerId: 'acc-alice' });
  q.enqueue({ model: { note: 'alice secret edit' }, title: 'Alice Plan' });

  // Account switches to Bob while Alice's PUT is in-flight
  epoch = 2;
  principalId = 'acc-bob';
  q.bindWorkspace({ id: 'ws-bob', revision: 5, title: 'Bob Plan', ownerId: 'acc-bob' });

  // Alice's delayed reply arrives -> MUST be ignored completely!
  dDelayed.resolve({ workspace: { id: 'ws-alice', revision: 2, title: 'Alice Plan', model: { note: 'alice secret edit' } } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(q.getState().workspaceId, 'ws-bob');
  assert.equal(q.getState().revision, 5);
  assert.equal(q.getState().state, 'saved');

  // Now simulate 401 session expiry on Bob's edit -> captures bounded owner-tagged draft and unbinds
  mockClient.updateWorkspace = async () => {
    throw new WorkspaceClient.ClientError(401, 'UNAUTHENTICATED', 'Session expired');
  };
  q.enqueue({ model: { note: 'bob unsaved draft' }, title: 'Bob Plan' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(expiredPayload);
  assert.equal(expiredPayload.ownerId, 'acc-bob');
  assert.equal(expiredPayload.workspaceId, 'ws-bob');
  assert.equal(expiredPayload.model.note, 'bob unsaved draft');
  assert.equal(q.getState().workspaceId, null);
});

test('workspace-client authenticates and performs owner-scoped CRUD against live Phase 5B server with cookie jar', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-phase5b-client-'));
  let instance = null;
  t.after(async () => {
    const errors = [];
    if (instance) {
      try {
        await instance.close();
      } catch (err) {
        errors.push(err);
      }
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch (err) {
      errors.push(err);
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'Multiple cleanup errors');
  });

  instance = await startLocalServer({
    port: 0,
    dbPath: path.join(dir, 'live.sqlite'),
    authOptions: { scryptParams: FAST_SCRYPT },
    logger: () => {}
  });

  await instance.auth.createAccount({ username: 'alice', password: 'Alice-Live-Password-1!' });

  // Lightweight cookie-bearing fetch wrapper mirroring browser cookie jar
  const cookieMap = new Map();
  const browserLikeFetch = async (url, init = {}) => {
    const headers = Object.assign({}, init.headers || {});
    if (cookieMap.size > 0) {
      headers.Cookie = [...cookieMap.entries()].map(([k, v]) => k + '=' + v).join('; ');
    }
    const res = await globalThis.fetch(url, Object.assign({}, init, { headers }));
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const parts = sc.split(';').map((s) => s.trim());
      const [name, ...rest] = parts[0].split('=');
      const val = rest.join('=');
      if (parts.some((p) => /^max-age=0$/i.test(p)) || val === '') cookieMap.delete(name);
      else cookieMap.set(name, val);
    }
    return res;
  };

  const client = WorkspaceClient.createClient({ baseUrl: instance.url, fetchImpl: browserLikeFetch });
  const health = await client.probeHealth();
  assert.equal(health.available, true);
  assert.equal(health.mode, 'local-authenticated');

  const sessBefore = await client.getSession();
  assert.equal(sessBefore.authenticated, false);

  const loggedIn = await client.login('alice', 'Alice-Live-Password-1!');
  assert.equal(loggedIn.authenticated, true);
  assert.equal(loggedIn.user.username, 'alice');

  const created = await client.createWorkspace({ fromSeed: true, title: 'Alice Live WS' });
  assert.equal(created.workspace.revision, 1);

  const edited = JSON.parse(JSON.stringify(created.workspace.model));
  edited.layout.positions.ads = { x: 512, y: 240 };
  const updated = await client.updateWorkspace(created.workspace.id, { expectedRevision: 1, model: edited });
  assert.equal(updated.workspace.revision, 2);

  await client.logout();
  const sessAfter = await client.getSession();
  assert.equal(sessAfter.authenticated, false);
});

test('workspace-client copilot status, assist CSRF/abort cancellation, and identity-epoch abort', async () => {
  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', hasSignal: Boolean(init.signal), csrf: init.headers?.['X-Counterfactual-CSRF'] });
    if (url.endsWith('/api/v1/copilot/status')) {
      return {
        ok: true,
        status: 200,
        redirected: false,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ configured: true, reachable: 'unverified', model: 'fixture:1b', label: 'Local model configured · fixture:1b (unverified)' })
      };
    }
    if (url.endsWith('/api/v1/copilot/assist')) {
      return new Promise((_resolve, reject) => {
        if (init.signal && init.signal.aborted) {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
          return;
        }
        if (init.signal) {
          init.signal.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          }, { once: true });
        }
      });
    }
    throw new Error('Unexpected fetch: ' + url);
  };

  const client = WorkspaceClient.createClient({ baseUrl: 'http://127.0.0.1:4173', fetchImpl: mockFetch });
  client.setIdentity({ id: 'acc-alice', username: 'alice' }, 'csrf-alice-1');

  const st = await client.getCopilotStatus();
  assert.equal(st.configured, true);
  assert.equal(st.reachable, 'unverified');

  // Caller AbortSignal cancels in-flight assist request immediately
  const ac = new AbortController();
  const p = client.requestCopilotAssist({ intent: 'explain_selection', snapshotFingerprint: 'a'.repeat(64), payload: {} }, { signal: ac.signal });
  await new Promise((r) => setTimeout(r, 10));
  ac.abort();
  await assert.rejects(() => p, (err) => err instanceof WorkspaceClient.ClientError && err.code === 'REQUEST_ABORTED');

  // Identity clear also aborts any in-flight assist request
  const p2 = client.requestCopilotAssist({ intent: 'explain_selection', snapshotFingerprint: 'a'.repeat(64), payload: {} });
  await new Promise((r) => setTimeout(r, 10));
  client.clearIdentity();
  await assert.rejects(() => p2, (err) => err instanceof WorkspaceClient.ClientError && err.code === 'REQUEST_ABORTED');
  assert.equal(calls.filter((c) => c.url.endsWith('/api/v1/copilot/assist')).every((c) => c.csrf === 'csrf-alice-1'), true);
});
