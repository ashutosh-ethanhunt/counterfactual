'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');

const WorkspaceStoreHelper = require('../workspace-store.js');
const { OPERATOR_COMMANDS, runOperatorCommand } = require('./cli.js');
const { openWorkspaceStore } = require('./store.js');

const INDEX_PATH = path.resolve(__dirname, 'index.js');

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
    if (errors.length > 1) throw new AggregateError(errors, 'Multiple CLI test cleanup errors');
  });
  return {
    defer(fn) {
      stack.push(fn);
    },
    tempDir() {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-phase8e-cli-'));
      stack.push(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
      return dir;
    }
  };
}

function runIndexCli(args, opts = {}) {
  const env = Object.assign({}, process.env, opts.env || {});
  delete env.COUNTERFACTUAL_LOCAL_MODEL_URL;
  delete env.COUNTERFACTUAL_LOCAL_MODEL_NAME;
  return spawnSync(process.execPath, [INDEX_PATH, ...args], {
    env,
    input: opts.input !== undefined ? opts.input : undefined,
    encoding: 'utf8',
    timeout: 15000
  });
}

function seedLegacyV1Database(dbPath) {
  const raw = new DatabaseSync(dbPath);
  try {
    const seed = WorkspaceStoreHelper.createSeedModelV1();
    const modelJson = JSON.stringify(seed);
    const ts = '2026-12-27T12:00:00.000Z';
    const digest = 'a'.repeat(64);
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
    raw.prepare('INSERT INTO workspaces VALUES (?, ?, 1, 2, ?, 6, 6, 3, ?, ?, ?)').run(
      'ws-legacy-cli-0001',
      'Legacy CLI Workspace',
      digest,
      modelJson,
      ts,
      ts
    );
    raw.prepare('INSERT INTO workspace_revisions VALUES (?, 2, ?, ?, ?)').run(
      'ws-legacy-cli-0001',
      digest,
      modelJson,
      ts
    );
  } finally {
    raw.close();
  }
}

test('CLI help flags, unknown commands, missing flags, and --password rejection fail safely without secret leakage', async (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'cli-errors.sqlite');
  const env = { COUNTERFACTUAL_DB_PATH: dbPath };

  for (const helpFlag of ['--help', '-h']) {
    const res = runIndexCli([helpFlag], { env });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /Operator CLI/);
    assert.match(res.stdout, /user-create/);
    assert.match(res.stdout, /sessions-revoke-all/);
    assert.match(res.stdout, /legacy-adopt/);
    assert.equal(res.stderr, '');
  }

  const unknown = runIndexCli(['not-a-real-cmd'], { env });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown command: not-a-real-cmd/);

  // legacy-status is not a valid command; real command is legacy-preview
  const wrongLegacy = runIndexCli(['legacy-status'], { env });
  assert.equal(wrongLegacy.status, 1);
  assert.match(wrongLegacy.stderr, /Unknown command: legacy-status/);

  // Missing required flags
  assert.match(runIndexCli(['user-create'], { env }).stderr, /Usage:.*user-create/);
  assert.match(runIndexCli(['user-reset-password'], { env }).stderr, /Usage:.*user-reset-password/);
  assert.match(runIndexCli(['user-disable'], { env }).stderr, /Usage:.*user-disable/);
  assert.match(runIndexCli(['backup'], { env }).stderr, /Usage:.*backup/);
  assert.match(runIndexCli(['legacy-adopt'], { env }).stderr, /Usage:.*legacy-adopt/);

  // --password and --password=<secret> are strictly forbidden and never echoed
  const secret1 = 'TopSecretCliPassword_991!';
  const badPwd1 = runIndexCli(['user-create', '--username', 'alice', '--password', secret1], { env });
  assert.equal(badPwd1.status, 1);
  assert.match(badPwd1.stderr, /--password arguments are forbidden/);
  assert.equal(badPwd1.stdout.includes(secret1), false);
  assert.equal(badPwd1.stderr.includes(secret1), false);

  const secret2 = 'TopSecretInlinePassword_992!';
  const badPwd2 = runIndexCli(['user-reset-password', '--username', 'alice', '--password=' + secret2], { env });
  assert.equal(badPwd2.status, 1);
  assert.match(badPwd2.stderr, /--password arguments are forbidden/);
  assert.equal(badPwd2.stdout.includes(secret2), false);
  assert.equal(badPwd2.stderr.includes(secret2), false);

  // Non-TTY without --password-stdin rejects cleanly
  const noTty = runIndexCli(['user-create', '--username', 'alice'], { env, input: '' });
  assert.equal(noTty.status, 1);
  assert.match(noTty.stderr, /requires a TTY.*--password-stdin/);

  // Direct runOperatorCommand unknown command guard
  await assert.rejects(
    () => runOperatorCommand('bogus-op', [], dbPath),
    /Unknown operator command: bogus-op/
  );
  assert.equal(OPERATOR_COMMANDS.has('user-create'), true);
  assert.equal(OPERATOR_COMMANDS.has('legacy-preview'), true);
  assert.equal(OPERATOR_COMMANDS.has('sessions-revoke-all'), true);
});

test('CLI end-to-end operator lifecycle via --password-stdin, legacy adoption, backup, and revoke-all', async (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  const dbPath = path.join(dataDir, 'counterfactual.sqlite');
  seedLegacyV1Database(dbPath);

  // Exercise COUNTERFACTUAL_DATA_DIR resolution (without COUNTERFACTUAL_DB_PATH)
  const env = { COUNTERFACTUAL_DATA_DIR: dataDir };
  delete env.COUNTERFACTUAL_DB_PATH;

  // 1. user-create --password-stdin (never echo password)
  const initialPassword = 'AliceInitialCliPassword!2026';
  const createRes = runIndexCli(
    ['user-create', '--username', 'alice', '--display-name', 'Alice Operator', '--password-stdin'],
    { env, input: initialPassword + '\n' }
  );
  assert.equal(createRes.status, 0, createRes.stderr);
  assert.equal(createRes.stdout.includes(initialPassword), false);
  assert.equal(createRes.stderr.includes(initialPassword), false);
  const created = JSON.parse(createRes.stdout);
  assert.equal(created.ok, true);
  assert.equal(created.account.username, 'alice');
  assert.equal(created.account.displayName, 'Alice Operator');
  assert.equal('passwordHash' in created.account, false);
  assert.equal('password' in created.account, false);

  // 2. user-list
  const listRes = runIndexCli(['user-list'], { env });
  assert.equal(listRes.status, 0, listRes.stderr);
  const listed = JSON.parse(listRes.stdout);
  assert.equal(listed.ok, true);
  assert.equal(listed.accounts.length, 1);
  assert.equal(listed.accounts[0].username, 'alice');
  assert.equal(listed.accounts[0].disabledAt, null);

  // 3. legacy-preview before adoption
  const previewRes = runIndexCli(['legacy-preview'], { env });
  assert.equal(previewRes.status, 0, previewRes.stderr);
  const preview = JSON.parse(previewRes.stdout);
  assert.equal(preview.ok, true);
  assert.equal(preview.legacy.count, 1);
  assert.equal(preview.legacy.workspaces[0].id, 'ws-legacy-cli-0001');
  assert.equal('model' in preview.legacy.workspaces[0], false);

  // 4. legacy-adopt --username alice --backup <path>
  const adoptBackup = path.join(dir, 'pre-adopt.sqlite');
  const adoptRes = runIndexCli(['legacy-adopt', '--username', 'alice', '--backup', adoptBackup], { env });
  assert.equal(adoptRes.status, 0, adoptRes.stderr);
  const adopted = JSON.parse(adoptRes.stdout);
  assert.equal(adopted.ok, true);
  assert.equal(adopted.adoption.adoptedCount, 1);
  assert.equal(adopted.adoption.verified, true);
  assert.equal(fs.existsSync(adoptBackup), true);

  // 5. backup --out <path> and backward-compatible --backup <path> shortcut
  const outBackup = path.join(dir, 'manual-backup.sqlite');
  const backupRes = runIndexCli(['backup', '--out', outBackup], { env });
  assert.equal(backupRes.status, 0, backupRes.stderr);
  const backupJson = JSON.parse(backupRes.stdout);
  assert.equal(backupJson.ok, true);
  assert.equal(backupJson.backup.integrityOk, true);
  assert.equal(backupJson.backup.foreignKeyOk, true);
  assert.equal(fs.existsSync(outBackup), true);

  const shortcutBackup = path.join(dir, 'shortcut-backup.sqlite');
  const shortcutRes = runIndexCli(['--backup', shortcutBackup], { env });
  assert.equal(shortcutRes.status, 0, shortcutRes.stderr);
  const shortcutJson = JSON.parse(shortcutRes.stdout);
  assert.equal(shortcutJson.ok, true);
  assert.equal(fs.existsSync(shortcutBackup), true);

  // 6. user-reset-password --password-stdin (never echo new password)
  const replacementPassword = 'AliceReplacedCliPassword!2027';
  const resetRes = runIndexCli(
    ['user-reset-password', '--username', 'alice', '--password-stdin'],
    { env, input: replacementPassword + '\r\n' }
  );
  assert.equal(resetRes.status, 0, resetRes.stderr);
  assert.equal(resetRes.stdout.includes(replacementPassword), false);
  assert.equal(resetRes.stderr.includes(replacementPassword), false);
  const resetJson = JSON.parse(resetRes.stdout);
  assert.equal(resetJson.ok, true);
  assert.equal(resetJson.reset.username, 'alice');

  // 7. sessions-revoke-all (with zero active sessions)
  const revokeRes = runIndexCli(['sessions-revoke-all'], { env });
  assert.equal(revokeRes.status, 0, revokeRes.stderr);
  const revokeJson = JSON.parse(revokeRes.stdout);
  assert.equal(revokeJson.ok, true);
  assert.equal(typeof revokeJson.revokedSessions, 'number');

  // 8. user-disable
  const disableRes = runIndexCli(['user-disable', '--username', 'alice'], { env });
  assert.equal(disableRes.status, 0, disableRes.stderr);
  const disableJson = JSON.parse(disableRes.stdout);
  assert.equal(disableJson.ok, true);
  assert.equal(disableJson.disabled.username, 'alice');

  // Verify account now reports disabledAt timestamp and unknown-user errors return non-zero
  const listAfter = JSON.parse(runIndexCli(['user-list'], { env }).stdout);
  assert.equal(typeof listAfter.accounts[0].disabledAt, 'string');
  const missingDisable = runIndexCli(['user-disable', '--username', 'nobody'], { env });
  assert.equal(missingDisable.status, 1);
  assert.match(missingDisable.stderr, /Account not found/);
  const missingReset = runIndexCli(['user-reset-password', '--username', 'nobody', '--password-stdin'], { env, input: 'ValidLongPassword!99\n' });
  assert.equal(missingReset.status, 1);
  assert.match(missingReset.stderr, /Account not found/);

  // Backup refuses overwriting active DB path and existing backup files
  const samePathBackup = runIndexCli(['backup', '--out', dbPath], { env });
  assert.equal(samePathBackup.status, 1);
  assert.match(samePathBackup.stderr, /must differ from the active database path/);

  const overwriteBackup = runIndexCli(['backup', '--out', outBackup], { env });
  assert.equal(overwriteBackup.status, 1);
  assert.match(overwriteBackup.stderr, /already exists|refus/i);

  // legacy-adopt refuses disabled account and missing account
  const adoptDisabled = runIndexCli(['legacy-adopt', '--username', 'alice', '--backup', path.join(dir, 'unused-disabled.sqlite')], { env });
  assert.equal(adoptDisabled.status, 1);
  assert.match(adoptDisabled.stderr, /disabled/i);

  const adoptMissing = runIndexCli(['legacy-adopt', '--username', 'nobody', '--backup', path.join(dir, 'unused-missing.sqlite')], { env });
  assert.equal(adoptMissing.status, 1);
  assert.match(adoptMissing.stderr, /Account not found/i);

  // Verify final persisted DB state cleanly via runOperatorCommand + openWorkspaceStore
  const store = openWorkspaceStore({ dbPath });
  cleanup.defer(() => store.close());
  assert.equal(store.previewLegacyWorkspaces().count, 0);
  const afterList = store.listWorkspaces(created.account.id);
  assert.equal(afterList.workspaces.length, 1);
  assert.equal(afterList.workspaces[0].id, 'ws-legacy-cli-0001');

  // Calling runOperatorCommand directly exercises store & cli error paths (invalid backup path, missing legacy adoption username)
  await assert.rejects(() => runOperatorCommand('backup', ['--out', ''], dbPath), /Usage:.*backup/);
  await assert.rejects(() => runOperatorCommand('legacy-adopt', ['--backup', path.join(dir, 'x.sqlite')], dbPath), /Usage:.*legacy-adopt/);
  assert.equal((await runOperatorCommand('legacy-preview', [], dbPath)).legacy.count, 0);
  assert.equal((await runOperatorCommand('sessions-revoke-all', [], dbPath)).revokedSessions, 0);

  // Password policy & username policy enforced cleanly by CLI (never echoes rejected short password)
  const shortPwd = 'too-short';
  const shortRes = runIndexCli(['user-create', '--username', 'bob', '--password-stdin'], { env, input: shortPwd + '\n' });
  assert.equal(shortRes.status, 1);
  assert.equal(shortRes.stdout.includes(shortPwd), false);
  assert.equal(shortRes.stderr.includes(shortPwd), false);
  assert.match(shortRes.stderr, /12/);

  const badUserRes = runIndexCli(['user-create', '--username', 'X', '--password-stdin'], { env, input: 'ValidLongPassword!99\n' });
  assert.equal(badUserRes.status, 1);

  const dupUserRes = runIndexCli(['user-create', '--username', 'alice', '--password-stdin'], { env, input: 'ValidLongPassword!99\n' });
  assert.equal(dupUserRes.status, 1);

  // backup via --backup flag inside `backup` subcommand works and refuses duplicate path
  const altBackup = path.join(dir, 'alt-backup.sqlite');
  assert.equal((await runOperatorCommand('backup', ['--backup', altBackup], dbPath)).backup.integrityOk, true);
  await assert.rejects(() => runOperatorCommand('backup', ['--backup', altBackup], dbPath), /exists|refus/i);
  assert.throws(() => store.backupTo(''), /non-empty/);
  assert.throws(() => store.adoptLegacyWorkspaces({ username: '   ' }), /required/i);

  // Store validation & query guards on real persisted workspace
  const wsId = 'ws-legacy-cli-0001';
  assert.equal(store.getWorkspace(created.account.id, 'does-not-exist'), null);
  assert.equal(store.listRevisions(created.account.id, 'does-not-exist').length, 0);
  assert.equal(store.listWorkspaces(created.account.id, { limit: 1 }).workspaces.length, 1);
  assert.equal(store.getWorkspace(created.account.id, wsId).id, wsId);

  // Direct store.backupTo refuses symlink destinations
  const symlinkPath = path.join(dir, 'symlink-backup.sqlite');
  if (process.platform !== 'win32') {
    fs.symlinkSync(outBackup, symlinkPath);
    assert.throws(() => store.backupTo(symlinkPath), /exists|symlink|refus/i);
  }

  // Closing store makes subsequent calls fail deterministically and close() is idempotent
  store.close();
  store.close();
  assert.throws(() => store.listWorkspaces(created.account.id), /closed/i);
});

test('CLI starts loopback HTTP server with PORT=0, serves /api/v1/health, and exits cleanly', async (t) => {
  const cleanup = createCleanup(t);
  const dir = cleanup.tempDir();
  const dbPath = path.join(dir, 'server-start.sqlite');

  const child = spawn(process.execPath, [INDEX_PATH], {
    env: Object.assign({}, process.env, {
      COUNTERFACTUAL_DB_PATH: dbPath,
      HOST: '127.0.0.1',
      PORT: '0'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });

  cleanup.defer(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  });

  let stdout = '';
  let stderr = '';
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for server startup. stderr=' + stderr)), 8000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      const m = stdout.match(/listening at (http:\/\/127\.0\.0\.1:\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('Server exited early with code ' + code + ' stderr=' + stderr));
    });
  });

  const healthRes = await fetch(url + '/api/v1/health');
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.service, 'counterfactual');

  const exitCode = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 5000);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve(process.platform === 'win32' ? (signal || code) : code);
    });
    child.kill('SIGTERM');
  });
  if (process.platform !== 'win32') {
    assert.equal(exitCode, 0, 'POSIX SIGTERM shutdown should exit 0');
  }
});
