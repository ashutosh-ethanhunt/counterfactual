'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');

const Engine = require('../engine.js');
const WorkspaceStoreHelper = require('../workspace-store.js');
const { validateWorkspaceModel, validateTitle, MAX_TITLE_LENGTH } = require('./validate.js');
const { openWorkspaceStore, StoreError, MAX_REVISION_HISTORY, LATEST_DB_VERSION } = require('./store.js');
const { createAuthService } = require('./auth.js');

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
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-phase5b-store-'));
      stack.push(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
      return dir;
    }
  };
}

function makeSeedModel() {
  return WorkspaceStoreHelper.createSeedModelV1();
}

async function seedTwoUsers(store) {
  const auth = createAuthService(store, { scryptParams: FAST_SCRYPT });
  const alice = await auth.createAccount({ username: 'alice', password: 'Alice-Password-1234!', displayName: 'Alice' });
  const bob = await auth.createAccount({ username: 'bob', password: 'Bob-Password-123456!', displayName: 'Bob' });
  return { auth, alice, bob };
}

test('validateWorkspaceModel accepts canonical v1 seed model and preserves explicit do(0)', () => {
  const model = makeSeedModel();
  model.scenarios[1].overrides.ads = { mode: 'do', value: 0 };
  const res = validateWorkspaceModel(model, { allowLegacy: false });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.model.schemaVersion, 1);
  assert.deepEqual(res.model.scenarios[1].overrides.ads, { mode: 'do', value: 0 });
  assert.match(res.graphDigest, /^[0-9a-f]{64}$/);
});

test('validateWorkspaceModel migrates legacy v0 only when allowLegacy is true and rejects future schemaVersion', () => {
  const legacy = Engine.seed();
  const blocked = validateWorkspaceModel(legacy, { allowLegacy: false });
  assert.equal(blocked.ok, false);
  assert.ok(blocked.errors.some(e => e.code === 'INVALID_SCHEMA_VERSION'));

  const migrated = validateWorkspaceModel(legacy, { allowLegacy: true });
  assert.equal(migrated.ok, true, JSON.stringify(migrated.errors));
  assert.equal(migrated.model.schemaVersion, 1);
  assert.ok(migrated.model.layout.positions.ads);

  const future = makeSeedModel();
  future.schemaVersion = 99;
  const futureRes = validateWorkspaceModel(future, { allowLegacy: true });
  assert.equal(futureRes.ok, false);
  assert.equal(futureRes.errors[0].code, 'UNSUPPORTED_SCHEMA_VERSION');
});

test('validateWorkspaceModel rejects unknown fields, prototype pollution, and raw dataset payloads (never silently strips)', () => {
  const withExtra = makeSeedModel();
  withExtra.extraSneakyField = 'nope';
  const r1 = validateWorkspaceModel(withExtra);
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some(e => e.code === 'UNSUPPORTED_FIELD'));

  const withRawRows = makeSeedModel();
  withRawRows.rawDataset = [{ unitId: 'SENTINEL_UNIT_001', outcome: 42 }];
  const r2 = validateWorkspaceModel(withRawRows);
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some(e => e.code === 'PROHIBITED_DATA_PAYLOAD' || e.code === 'UNSUPPORTED_FIELD'));

  const withNodeExtra = makeSeedModel();
  withNodeExtra.nodes[0].datasetRows = [1, 2, 3];
  const r3 = validateWorkspaceModel(withNodeExtra);
  assert.equal(r3.ok, false);
  assert.ok(r3.errors.some(e => e.code === 'UNSUPPORTED_FIELD' || e.code === 'PROHIBITED_DATA_PAYLOAD'));

  const polluted = JSON.parse('{"schemaVersion":1,"__proto__":{"polluted":true}}');
  const r4 = validateWorkspaceModel(polluted, { allowLegacy: true });
  assert.equal(r4.ok, false);
  assert.ok(r4.errors.some(e => e.code === 'PROTOTYPE_POLLUTION'));
});

test('validateWorkspaceModel enforces strict empiricalReceipt and assumptionSnapshot allowlists', () => {
  const valid = makeSeedModel();
  valid.edges[0].empiricalReceipt = {
    receiptVersion: 1,
    method: 'ols_backdoor_hc3',
    estimator: 'CausalEstimator',
    estimand: 'ATE',
    treatmentId: 'ads',
    outcomeId: 'revenue',
    adjustmentSet: ['season'],
    graphDigest: 'a'.repeat(64),
    datasetFingerprint: 'b'.repeat(64),
    n: 160,
    estimate: 3.0,
    se: 0.18,
    ciLow: 2.64,
    ciHigh: 3.36,
    pValue: 0.0001,
    verified: false,
    generatedAt: '2026-12-28T00:00:00.000Z',
    note: 'Imported metadata only'
  };
  valid.edges[0].assumptionSnapshot = {
    coefficient: 1.5,
    transform: 'linear',
    scale: null,
    note: 'Prior assumption',
    provenance: {
      sourceType: 'assumption',
      citation: '',
      strength: 'low',
      rationale: 'Baseline',
      updatedAt: null
    }
  };
  const okRes = validateWorkspaceModel(valid);
  assert.equal(okRes.ok, true, JSON.stringify(okRes.errors));
  assert.ok(okRes.warnings.some(w => w.code === 'UNVERIFIED_EMPIRICAL_RECEIPT'));

  const verifiedTrue = makeSeedModel();
  verifiedTrue.edges[0].empiricalReceipt = { method: 'rct', verified: true };
  const rTrue = validateWorkspaceModel(verifiedTrue);
  assert.equal(rTrue.ok, false);
  assert.ok(rTrue.errors.some(e => e.code === 'INVALID_EMPIRICAL_RECEIPT'));

  const receiptWithRows = makeSeedModel();
  receiptWithRows.edges[0].empiricalReceipt = {
    method: 'rct',
    verified: false,
    rows: [{ unitId: 'SENTINEL_UNIT_002', y: 1 }]
  };
  const rRows = validateWorkspaceModel(receiptWithRows);
  assert.equal(rRows.ok, false);
  assert.ok(rRows.errors.some(e => e.code === 'UNSUPPORTED_FIELD' || e.code === 'PROHIBITED_DATA_PAYLOAD'));

  const hostileSnap = makeSeedModel();
  hostileSnap.edges[0].assumptionSnapshot = {
    coefficient: 1.5,
    transform: 'linear',
    scale: null,
    note: 'ok',
    provenance: {
      sourceType: 'assumption',
      citation: '',
      strength: 'low',
      rationale: [{ id: 'SENTINEL_SNAP_ROW_1', spend: 999 }],
      updatedAt: null
    }
  };
  const rSnap = validateWorkspaceModel(hostileSnap);
  assert.equal(rSnap.ok, false);
  assert.ok(rSnap.errors.some(e => e.code === 'INVALID_ASSUMPTION_SNAPSHOT'));

  const badAdj = makeSeedModel();
  badAdj.edges[0].empiricalReceipt = {
    method: 'ols',
    verified: false,
    adjustmentSet: ['nonexistent_node_id']
  };
  const rAdj = validateWorkspaceModel(badAdj);
  assert.equal(rAdj.ok, false);
  assert.ok(rAdj.errors.some(e => e.code === 'INVALID_EMPIRICAL_RECEIPT'));
});

test('validateWorkspaceModel enforces all-scenario engine validation (log domain and cycle)', () => {
  const badLog = makeSeedModel();
  badLog.nodes.find(n => n.id === 'ads').base = 15;
  const rLog = validateWorkspaceModel(badLog);
  assert.equal(rLog.ok, false);
  assert.ok(rLog.errors.some(e => e.code === 'LOG_DOMAIN_VIOLATION'));

  const cyclic = makeSeedModel();
  cyclic.edges.push({
    id: 'e-cycle',
    from: 'profit',
    to: 'ads',
    coefficient: 0.1,
    transform: 'linear',
    bounds: null,
    note: '',
    provenance: { sourceType: 'assumption', citation: '', strength: 'low', rationale: '', updatedAt: null },
    empiricalReceipt: null,
    assumptionSnapshot: null
  });
  const rCycle = validateWorkspaceModel(cyclic);
  assert.equal(rCycle.ok, false);
  assert.ok(rCycle.errors.some(e => e.code === 'GRAPH_CYCLE'));
});

test('validateTitle enforces trimmed non-empty 1..160 length', () => {
  assert.equal(validateTitle('  Q1 Strategy  ').ok, true);
  assert.equal(validateTitle('  Q1 Strategy  ').title, 'Q1 Strategy');
  assert.equal(validateTitle('   ').ok, false);
  assert.equal(validateTitle('x'.repeat(MAX_TITLE_LENGTH + 1)).ok, false);
});

test('Owner-scoped WorkspaceStore CRUD, strict A/B isolation, layout-covered revisions, and restart durability', async (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'nested', 'counterfactual.sqlite');

  let store = openWorkspaceStore({ dbPath });
  cleanup.defer(() => { if (store) store.close(); });
  if (process.platform !== 'win32') {
    const dirMode = fs.statSync(path.dirname(dbPath)).mode & 0o777;
    const fileMode = fs.statSync(dbPath).mode & 0o777;
    assert.equal(dirMode, 0o700, 'Newly created app data directory must have 0700 permissions on POSIX');
    assert.equal(fileMode, 0o600, 'SQLite file must have 0600 permissions on POSIX');
  }

  const { alice, bob } = await seedTwoUsers(store);

  const created1 = store.createWorkspace(alice.id, { fromSeed: true, title: 'Alice Alpha' });
  assert.match(created1.workspace.id, /^ws-[0-9a-f]{24}$/);
  assert.equal(created1.workspace.revision, 1);

  const customModel = makeSeedModel();
  customModel.scenarios[1].overrides.ads = { mode: 'do', value: 0 };
  const created2 = store.createWorkspace(bob.id, { title: 'Bob Beta', model: customModel });
  assert.equal(created2.workspace.revision, 1);

  // Strict owner isolation on list, get, update, and revisions
  const aliceList = store.listWorkspaces(alice.id, { limit: 10 });
  assert.equal(aliceList.workspaces.length, 1);
  assert.equal(aliceList.workspaces[0].id, created1.workspace.id);
  assert.equal('model' in aliceList.workspaces[0], false);

  const bobList = store.listWorkspaces(bob.id, { limit: 10 });
  assert.equal(bobList.workspaces.length, 1);
  assert.equal(bobList.workspaces[0].id, created2.workspace.id);

  assert.equal(store.getWorkspace(alice.id, created2.workspace.id), null, 'Alice must not read Bob workspace');
  assert.equal(store.getWorkspace(bob.id, created1.workspace.id), null, 'Bob must not read Alice workspace');

  // Bob attempting to update Alice's workspace gets generic 404 (NEVER 409)
  assert.throws(
    () => store.updateWorkspace(bob.id, created1.workspace.id, { expectedRevision: 99, model: customModel }),
    (err) => err instanceof StoreError && err.status === 404 && err.code === 'WORKSPACE_NOT_FOUND'
  );

  // Layout-only edit increments revision while keeping graphDigest identical
  const layoutModel = JSON.parse(JSON.stringify(created1.workspace.model));
  layoutModel.layout.positions.ads = { x: 420, y: 315 };
  const updated = store.updateWorkspace(alice.id, created1.workspace.id, {
    expectedRevision: 1,
    model: layoutModel
  });
  assert.equal(updated.workspace.revision, 2);
  assert.equal(updated.workspace.graphDigest, created1.workspace.graphDigest);

  // Close and reopen completely to prove real SQLite persistence across restart
  store.close();
  store = openWorkspaceStore({ dbPath });
  const reloaded1 = store.getWorkspace(alice.id, created1.workspace.id);
  const reloaded2 = store.getWorkspace(bob.id, created2.workspace.id);
  assert.equal(reloaded1.revision, 2);
  assert.deepEqual(reloaded1.model.layout.positions.ads, { x: 420, y: 315 });
  assert.deepEqual(reloaded2.model.scenarios[1].overrides.ads, { mode: 'do', value: 0 });
  store.close();
});

test('WorkspaceStore enforces atomic compare-and-swap, in-transaction session revocation check, and bounded history', async (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'cas.sqlite');
  const storeA = openWorkspaceStore({ dbPath });
  const storeB = openWorkspaceStore({ dbPath });
  cleanup.defer(() => {
    storeA.close();
    storeB.close();
  });

  const { auth, alice } = await seedTwoUsers(storeA);
  const session = await auth.authenticate({ username: 'alice', password: 'Alice-Password-1234!' });
  const sessionTokenHash = crypto.createHash('sha256').update(session.token, 'utf8').digest('hex');

  const { workspace } = storeA.createWorkspace(alice.id, { fromSeed: true, title: 'CAS Test' }, { sessionTokenHash });

  const mA = JSON.parse(JSON.stringify(workspace.model));
  mA.nodes[0].note = 'Edit from Writer A';
  const mB = JSON.parse(JSON.stringify(workspace.model));
  mB.nodes[0].note = 'Edit from Writer B';

  const resA = storeA.updateWorkspace(alice.id, workspace.id, { expectedRevision: 1, model: mA }, { sessionTokenHash });
  assert.equal(resA.workspace.revision, 2);

  assert.throws(
    () => storeB.updateWorkspace(alice.id, workspace.id, { expectedRevision: 1, model: mB }, { sessionTokenHash }),
    (err) => err instanceof StoreError && err.code === 'REVISION_CONFLICT' && err.status === 409 && err.details.currentRevision === 2
  );

  // Revoke session -> write using revoked sessionTokenHash MUST fail inside transaction with 401
  auth.revokeSession(session.token);
  const mC = JSON.parse(JSON.stringify(resA.workspace.model));
  mC.nodes[0].note = 'After logout';
  assert.throws(
    () => storeA.updateWorkspace(alice.id, workspace.id, { expectedRevision: 2, model: mC }, { sessionTokenHash }),
    (err) => err instanceof StoreError && err.status === 401 && err.code === 'UNAUTHENTICATED'
  );

  // Bounded revision history (keep only MAX_REVISION_HISTORY = 5)
  let rev = 2;
  for (let i = 0; i < 6; i += 1) {
    const nextModel = JSON.parse(JSON.stringify(resA.workspace.model));
    nextModel.nodes[0].note = 'Iteration ' + (i + 3);
    const r = storeA.updateWorkspace(alice.id, workspace.id, { expectedRevision: rev, model: nextModel });
    rev = r.workspace.revision;
  }
  assert.equal(rev, 8);
  const history = storeA.listRevisions(alice.id, workspace.id);
  assert.equal(history.length, MAX_REVISION_HISTORY);
  assert.deepEqual(history.map(h => h.revision), [8, 7, 6, 5, 4]);
});

test('Phase 5A v1 DB migrates non-destructively to v2, isolates legacy rows, and adopts explicitly with verified backup', async (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'legacy-v1.sqlite');

  // Create an authentic Phase 5A v1 SQLite database (no accounts/sessions, no owner_id)
  const raw = new DatabaseSync(dbPath);
  cleanup.defer(() => { try { raw.close(); } catch (_e) {} });
  const seed = makeSeedModel();
  seed.scenarios[1].overrides.ads = { mode: 'do', value: 0 };
  const modelJson = JSON.stringify(seed);
  const legacyId = 'ws-111111111111111111111111';
  const legacyDigest = 'a'.repeat(64);
  const ts = '2026-12-27T12:00:00.000Z';
  raw.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
    CREATE TABLE workspaces (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, schema_version INTEGER NOT NULL, revision INTEGER NOT NULL,
      graph_digest TEXT NOT NULL, node_count INTEGER NOT NULL, edge_count INTEGER NOT NULL,
      scenario_count INTEGER NOT NULL, model_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE workspace_revisions (
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, graph_digest TEXT NOT NULL, model_json TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY (workspace_id, revision)
    );
    INSERT INTO schema_migrations VALUES (1, 'initial_workspaces_and_revisions', '${ts}');
    PRAGMA user_version = 1;
  `);
  raw.prepare('INSERT INTO workspaces VALUES (?, ?, 1, 3, ?, 6, 6, 3, ?, ?, ?)').run(legacyId, 'Legacy Model', legacyDigest, modelJson, ts, ts);
  raw.prepare('INSERT INTO workspace_revisions VALUES (?, 3, ?, ?, ?)').run(legacyId, legacyDigest, modelJson, ts);
  raw.close();

  // Open under Phase 5B -> auto-migrates to v2 without exposing or dropping legacy row
  const store = openWorkspaceStore({ dbPath });
  cleanup.defer(() => store.close());

  const { alice, bob } = await seedTwoUsers(store);

  // Unclaimed legacy workspace is 100% invisible to all accounts
  assert.equal(store.listWorkspaces(alice.id).workspaces.length, 0);
  assert.equal(store.getWorkspace(alice.id, legacyId), null);
  assert.equal(store.getWorkspace(bob.id, legacyId), null);

  // Preview reports ID/count without leaking model JSON
  const preview = store.previewLegacyWorkspaces();
  assert.equal(preview.count, 1);
  assert.equal(preview.workspaces[0].id, legacyId);
  assert.equal('model' in preview.workspaces[0], false);
  assert.equal('model_json' in preview.workspaces[0], false);

  // Pre-existing external backup parent dir permissions MUST be preserved!
  const externalParent = path.join(dir, 'external-parent');
  fs.mkdirSync(externalParent, { mode: 0o755 });
  if (process.platform !== 'win32') fs.chmodSync(externalParent, 0o755);
  const backupPath = path.join(externalParent, 'pre-adopt-backup.sqlite');

  // Adopt legacy workspace into Alice with verified backup
  const adopted = store.adoptLegacyWorkspaces({ username: 'alice', backupPath });
  assert.equal(adopted.adoptedCount, 1);
  assert.equal(adopted.verified, true);
  assert.ok(fs.existsSync(backupPath));

  if (process.platform !== 'win32') {
    const parentMode = fs.statSync(externalParent).mode & 0o777;
    assert.equal(parentMode, 0o755, 'Pre-existing backup parent directory permissions must NOT be modified');
    const backupFileMode = fs.statSync(backupPath).mode & 0o777;
    assert.equal(backupFileMode, 0o600, 'Created backup SQLite file must be 0600');
  }

  // Alice now owns legacy workspace with exact ID, revision 3, do(0), and history; Bob still gets null
  const loaded = store.getWorkspace(alice.id, legacyId);
  assert.ok(loaded);
  assert.equal(loaded.revision, 3);
  assert.deepEqual(loaded.model.scenarios[1].overrides.ads, { mode: 'do', value: 0 });
  assert.equal(store.listRevisions(alice.id, legacyId).length, 1);
  assert.equal(store.getWorkspace(bob.id, legacyId), null);

  // Repeat adoption is idempotent 0-row no-op
  const repeat = store.adoptLegacyWorkspaces({ username: 'alice', backupPath: path.join(externalParent, 'unused.sqlite') });
  assert.equal(repeat.adoptedCount, 0);
  assert.equal(repeat.alreadyAdopted, true);
});

test('WorkspaceStore fails non-destructively on future DB version and corrupt DB files', (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();

  const futureDbPath = path.join(dir, 'future.sqlite');
  const rawDb = new DatabaseSync(futureDbPath);
  try {
    rawDb.exec('CREATE TABLE keep_me (id INTEGER PRIMARY KEY); INSERT INTO keep_me VALUES (42);');
    rawDb.exec('PRAGMA user_version = ' + (LATEST_DB_VERSION + 5) + ';');
  } finally {
    rawDb.close();
  }
  const futureBefore = fs.readFileSync(futureDbPath);

  assert.throws(
    () => openWorkspaceStore({ dbPath: futureDbPath }),
    (err) => err instanceof StoreError && err.code === 'DB_FUTURE_VERSION'
  );
  assert.deepEqual(fs.readFileSync(futureDbPath), futureBefore, 'Future DB must not be modified');

  const corruptDbPath = path.join(dir, 'corrupt.sqlite');
  const garbage = Buffer.from('NOT A VALID SQLITE DATABASE HEADER -- DO NOT DESTROY', 'utf8');
  fs.writeFileSync(corruptDbPath, garbage);

  assert.throws(
    () => openWorkspaceStore({ dbPath: corruptDbPath }),
    (err) => err instanceof StoreError && err.code === 'DB_CORRUPT'
  );
  assert.deepEqual(fs.readFileSync(corruptDbPath), garbage, 'Corrupt DB must not be deleted or overwritten');
});

test('Phase 8B C7 & C8 regressions: reject inverted empiricalReceipt CI and live/dangling DB path symlinks', async (t) => {
  // C7: Inverted confidence interval (ciLow > ciHigh) rejected with 422 INVALID_EMPIRICAL_RECEIPT
  const invertedModel = makeSeedModel();
  invertedModel.edges[0].empiricalReceipt = {
    method: 'backdoor_ols_hc',
    estimate: 1.5,
    se: 0.2,
    ciLow: 10,
    ciHigh: -10,
    n: 100,
    adjustmentSet: [],
    verified: false
  };
  const invRes = validateWorkspaceModel(invertedModel);
  assert.equal(invRes.ok, false);
  assert.ok(invRes.errors.some(e => e.code === 'INVALID_EMPIRICAL_RECEIPT'));

  // Degenerate equal interval (ciLow === ciHigh) remains valid
  const equalCiModel = makeSeedModel();
  equalCiModel.edges[0].empiricalReceipt = {
    method: 'backdoor_ols_hc',
    estimate: 2.0,
    se: 0,
    ciLow: 2.0,
    ciHigh: 2.0,
    n: 100,
    adjustmentSet: [],
    verified: false
  };
  assert.equal(validateWorkspaceModel(equalCiModel).ok, true);

  // Store createWorkspace propagates 422 INVALID_EMPIRICAL_RECEIPT
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const realDbPath = path.join(dir, 'real.sqlite');
  const store = openWorkspaceStore({ dbPath: realDbPath });
  cleanup.defer(() => store.close());
  const { alice } = await seedTwoUsers(store);
  assert.throws(
    () => store.createWorkspace(alice.id, { title: 'Bad CI', model: invertedModel }),
    (err) => err instanceof StoreError && err.status === 422 && err.code === 'INVALID_EMPIRICAL_RECEIPT'
  );
  store.close();

  // C8: openWorkspaceStore rejects BOTH live symlinks and dangling symlinks before opening or chmodding
  if (process.platform !== 'win32') {
    fs.chmodSync(realDbPath, 0o644);
  }
  const liveLinkPath = path.join(dir, 'live-link.sqlite');
  fs.symlinkSync(realDbPath, liveLinkPath);
  assert.throws(
    () => openWorkspaceStore({ dbPath: liveLinkPath }),
    (err) => err instanceof StoreError && err.status === 400 && err.code === 'INVALID_DB_PATH'
  );
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(realDbPath).mode & 0o777, 0o644, 'Symlink target permissions must not be modified');
  }

  const missingTarget = path.join(dir, 'does-not-exist.sqlite');
  const danglingLinkPath = path.join(dir, 'dangling-link.sqlite');
  fs.symlinkSync(missingTarget, danglingLinkPath);
  assert.throws(
    () => openWorkspaceStore({ dbPath: danglingLinkPath }),
    (err) => err instanceof StoreError && err.status === 400 && err.code === 'INVALID_DB_PATH'
  );
  assert.equal(fs.existsSync(missingTarget), false, 'Dangling symlink target must not be created');
});

test('Phase 8D LIFO cleanup regression: SQLite store closes strictly before temp directory removal even when earlier hook throws', async () => {
  const order = [];
  const fakeHooks = [];
  const fakeT = { after(fn) { fakeHooks.push(fn); } };
  const cleanup = createCleanup(fakeT);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'order.sqlite');
  const store = openWorkspaceStore({ dbPath });
  cleanup.defer(() => {
    order.push('close-store');
    store.close();
    assert.throws(() => store._ensureOpen(), /closed/i);
  });
  cleanup.defer(() => {
    order.push('earlier-hook-throws');
    throw new Error('simulated cleanup failure');
  });

  // Running the registered t.after hook must execute LIFO, close store despite earlier throw, and still unlink dir
  assert.equal(fakeHooks.length, 1);
  await assert.rejects(() => fakeHooks[0](), /simulated cleanup failure/);
  assert.deepEqual(order, ['earlier-hook-throws', 'close-store']);
  assert.equal(fs.existsSync(dir), false, 'Temp dir must be removed strictly after store.close()');
});
