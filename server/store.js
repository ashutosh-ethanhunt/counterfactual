'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const WorkspaceStoreHelper = require('../workspace-store.js');
const { runMigrations, LATEST_DB_VERSION } = require('./migrations.js');
const {
  isPlainObject,
  isValidWorkspaceId,
  validateTitle,
  validateWorkspaceModel
} = require('./validate.js');

const MAX_REVISION_HISTORY = 5;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 100;
const ACCOUNT_ID_RE = /^acc-[0-9a-f]{24}$/;

class StoreError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'StoreError';
    this.status = status;
    this.code = code;
    this.details = details !== undefined ? details : null;
  }
}

function loadSqlite() {
  try {
    const mod = require('node:sqlite');
    if (!mod || typeof mod.DatabaseSync !== 'function') {
      throw new Error('DatabaseSync missing');
    }
    return mod;
  } catch (_err) {
    throw new StoreError(
      500,
      'SQLITE_UNAVAILABLE',
      'Built-in node:sqlite (DatabaseSync) is required. Use Node.js >= 22.13 LTS (verified on v24.22.3 and v26.15.0).'
    );
  }
}

function applyFileMode(targetPath, mode) {
  if (process.platform === 'win32') return;
  try {
    fs.chmodSync(targetPath, mode);
  } catch (_err) {
    // Best-effort on filesystems without POSIX mode bits.
  }
}

/**
 * Create missing directories with restrictive 0700 permissions ONLY on newly
 * created directories; never chmod pre-existing external parent directories.
 */
function ensureNewlyCreatedPrivateDir(dirPath) {
  const resolved = path.resolve(dirPath);
  if (fs.existsSync(resolved)) {
    return;
  }
  const toCreate = [];
  let cursor = resolved;
  while (!fs.existsSync(cursor)) {
    toCreate.push(cursor);
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  for (let i = toCreate.length - 1; i >= 0; i -= 1) {
    fs.mkdirSync(toCreate[i], { mode: 0o700 });
    applyFileMode(toCreate[i], 0o700);
  }
}

function isValidOwnerId(ownerId) {
  return typeof ownerId === 'string' && ACCOUNT_ID_RE.test(ownerId);
}

function generateWorkspaceId() {
  return 'ws-' + crypto.randomBytes(12).toString('hex');
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function formatSummaryRow(row) {
  return {
    id: row.id,
    title: row.title,
    schemaVersion: row.schema_version,
    revision: row.revision,
    graphDigest: row.graph_digest,
    nodeCount: row.node_count,
    edgeCount: row.edge_count,
    scenarioCount: row.scenario_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function formatWorkspaceRow(row) {
  const summary = formatSummaryRow(row);
  summary.model = JSON.parse(row.model_json);
  return summary;
}

function openWorkspaceStore(options) {
  const opts = isPlainObject(options) ? options : {};
  const dbPath = typeof opts.dbPath === 'string' && opts.dbPath.trim()
    ? path.resolve(opts.dbPath)
    : path.resolve(process.cwd(), 'data', 'counterfactual.sqlite');

  const { DatabaseSync } = loadSqlite();
  ensureNewlyCreatedPrivateDir(path.dirname(dbPath));

  let existingStat = null;
  try {
    existingStat = fs.lstatSync(dbPath);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      throw new StoreError(500, 'DB_INIT_FAILED', 'Unable to inspect database path.');
    }
  }
  if (existingStat) {
    if (existingStat.isSymbolicLink()) {
      throw new StoreError(400, 'INVALID_DB_PATH', 'Refusing to open symbolic link as database path.');
    }
    if (existingStat.isDirectory()) {
      throw new StoreError(500, 'DB_CORRUPT', 'Database path points to a directory.');
    }
    if (existingStat.size > 0) {
      const fd = fs.openSync(dbPath, 'r');
      const header = Buffer.alloc(16);
      try {
        fs.readSync(fd, header, 0, 16, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (header.toString('ascii') !== 'SQLite format 3\0') {
        throw new StoreError(
          500,
          'DB_CORRUPT',
          'Existing database file does not have a valid SQLite header. Refusing to modify or overwrite.'
        );
      }
    }
  }

  let db;
  try {
    db = new DatabaseSync(dbPath);
  } catch (_err) {
    throw new StoreError(
      500,
      'DB_CORRUPT',
      'Unable to open SQLite database file cleanly.'
    );
  }

  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA foreign_keys = ON;');
    runMigrations(db, StoreError);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = FULL;');
    applyFileMode(dbPath, 0o600);
  } catch (err) {
    try {
      db.close();
    } catch (_closeErr) {
      // Ignore close error on failed init.
    }
    if (err instanceof StoreError) throw err;
    throw new StoreError(500, 'DB_INIT_FAILED', 'Failed to initialize SQLite workspace database.');
  }

  const stmts = {
    verifyActiveSession: db.prepare(`
      SELECT s.account_id
      FROM sessions s
      JOIN accounts a ON a.id = s.account_id
      WHERE s.token_hash = ?
        AND s.account_id = ?
        AND s.revoked_at IS NULL
        AND s.expires_at > ?
        AND s.idle_expires_at > ?
        AND a.disabled_at IS NULL
    `),
    verifyActiveAccount: db.prepare(`
      SELECT id FROM accounts WHERE id = ? AND disabled_at IS NULL
    `),
    listByOwner: db.prepare(`
      SELECT id, title, schema_version, revision, graph_digest,
             node_count, edge_count, scenario_count, created_at, updated_at
      FROM workspaces
      WHERE owner_id = ?
      ORDER BY updated_at DESC, id ASC
      LIMIT ?
    `),
    getByOwnerAndId: db.prepare(`
      SELECT id, title, schema_version, revision, graph_digest,
             node_count, edge_count, scenario_count, model_json, created_at, updated_at
      FROM workspaces
      WHERE id = ? AND owner_id = ?
    `),
    getMetaByOwnerAndId: db.prepare(`
      SELECT id, title, revision, graph_digest, updated_at
      FROM workspaces
      WHERE id = ? AND owner_id = ?
    `),
    insertWorkspace: db.prepare(`
      INSERT INTO workspaces (
        id, owner_id, title, schema_version, revision, graph_digest,
        node_count, edge_count, scenario_count, model_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateWorkspaceCas: db.prepare(`
      UPDATE workspaces
      SET title = ?,
          schema_version = ?,
          revision = ?,
          graph_digest = ?,
          node_count = ?,
          edge_count = ?,
          scenario_count = ?,
          model_json = ?,
          updated_at = ?
      WHERE id = ? AND owner_id = ? AND revision = ?
    `),
    insertRevision: db.prepare(`
      INSERT INTO workspace_revisions (workspace_id, revision, graph_digest, model_json, created_at)
      VALUES (?, ?, ?, ?, ?)
    `),
    pruneRevisions: db.prepare(`
      DELETE FROM workspace_revisions
      WHERE workspace_id = ?
        AND revision NOT IN (
          SELECT revision FROM workspace_revisions
          WHERE workspace_id = ?
          ORDER BY revision DESC
          LIMIT ?
        )
    `),
    listRevisionsByOwner: db.prepare(`
      SELECT wr.revision, wr.graph_digest, wr.created_at
      FROM workspace_revisions wr
      JOIN workspaces w ON w.id = wr.workspace_id
      WHERE wr.workspace_id = ? AND w.owner_id = ?
      ORDER BY wr.revision DESC
    `),
    listLegacySummaries: db.prepare(`
      SELECT id, title, schema_version, revision, graph_digest,
             node_count, edge_count, scenario_count, created_at, updated_at
      FROM workspaces
      WHERE owner_id IS NULL
      ORDER BY updated_at DESC, id ASC
    `),
    listLegacySnapshots: db.prepare(`
      SELECT id, revision, model_json,
             (SELECT COUNT(*) FROM workspace_revisions wr WHERE wr.workspace_id = workspaces.id) AS rev_count
      FROM workspaces
      WHERE owner_id IS NULL
      ORDER BY id ASC
    `),
    adoptLegacyRows: db.prepare(`
      UPDATE workspaces SET owner_id = ? WHERE owner_id IS NULL
    `),
    getAccountByCanonical: db.prepare(`
      SELECT id, username, display_name, disabled_at FROM accounts WHERE username_canonical = ?
    `)
  };

  let closed = false;

  function ensureOpen() {
    if (closed) {
      throw new StoreError(500, 'DB_CLOSED', 'Workspace database connection is closed.');
    }
  }

  function assertOwnerId(ownerId) {
    if (!isValidOwnerId(ownerId)) {
      throw new StoreError(401, 'UNAUTHENTICATED', 'Valid authenticated principal is required.');
    }
  }

  function assertSessionAndAccountInTx(ownerId, sessionOpts) {
    const nowIso = new Date(
      sessionOpts && typeof sessionOpts.nowMs === 'number' ? sessionOpts.nowMs : Date.now()
    ).toISOString();
    if (sessionOpts && typeof sessionOpts.sessionTokenHash === 'string' && sessionOpts.sessionTokenHash) {
      const active = stmts.verifyActiveSession.get(sessionOpts.sessionTokenHash, ownerId, nowIso, nowIso);
      if (!active) {
        throw new StoreError(401, 'UNAUTHENTICATED', 'Session is expired, revoked, or account is disabled.');
      }
      return;
    }
    const acct = stmts.verifyActiveAccount.get(ownerId);
    if (!acct) {
      throw new StoreError(401, 'UNAUTHENTICATED', 'Authenticated account is unavailable or disabled.');
    }
  }

  function listWorkspaces(ownerId, params) {
    ensureOpen();
    assertOwnerId(ownerId);
    const p = isPlainObject(params) ? params : {};
    let limit = DEFAULT_LIST_LIMIT;
    if (p.limit !== undefined) {
      if (typeof p.limit !== 'number' || !Number.isInteger(p.limit) || p.limit < 1 || p.limit > MAX_LIST_LIMIT) {
        throw new StoreError(
          400,
          'INVALID_QUERY',
          'limit must be an integer between 1 and ' + MAX_LIST_LIMIT + '.'
        );
      }
      limit = p.limit;
    }
    const rows = stmts.listByOwner.all(ownerId, limit + 1);
    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    return {
      workspaces: sliced.map(formatSummaryRow),
      count: sliced.length,
      limit,
      hasMore
    };
  }

  function getWorkspace(ownerId, id) {
    ensureOpen();
    assertOwnerId(ownerId);
    if (!isValidWorkspaceId(id)) {
      throw new StoreError(400, 'INVALID_WORKSPACE_ID', 'Workspace ID format is invalid.');
    }
    const row = stmts.getByOwnerAndId.get(id, ownerId);
    return row ? formatWorkspaceRow(row) : null;
  }

  function createWorkspace(ownerId, input, sessionOpts) {
    ensureOpen();
    assertOwnerId(ownerId);
    if (!isPlainObject(input)) {
      throw new StoreError(400, 'INVALID_REQUEST', 'Request body must be a JSON object.');
    }
    const hasSeed = input.fromSeed === true;
    const hasModel = Object.prototype.hasOwnProperty.call(input, 'model') && input.model !== undefined;
    if ((hasSeed && hasModel) || (!hasSeed && !hasModel)) {
      throw new StoreError(
        400,
        'INVALID_REQUEST',
        'Provide exactly one of fromSeed: true or model.'
      );
    }

    const rawModel = hasSeed ? WorkspaceStoreHelper.createSeedModelV1() : input.model;
    const checked = validateWorkspaceModel(rawModel, { allowLegacy: !hasSeed });
    if (!checked.ok) {
      throw new StoreError(422, checked.errors[0].code || 'VALIDATION_FAILED', checked.errors[0].message, {
        errors: checked.errors
      });
    }

    let resolvedTitle;
    if (Object.prototype.hasOwnProperty.call(input, 'title') && input.title !== undefined) {
      const tCheck = validateTitle(input.title);
      if (!tCheck.ok) {
        throw new StoreError(422, tCheck.code, tCheck.message);
      }
      resolvedTitle = tCheck.title;
    } else {
      const metaTitle = checked.model.meta && typeof checked.model.meta.title === 'string'
        ? checked.model.meta.title
        : '';
      const tCheck = validateTitle(metaTitle);
      if (!tCheck.ok) {
        throw new StoreError(422, tCheck.code, 'Workspace title or non-empty model.meta.title is required.');
      }
      resolvedTitle = tCheck.title;
    }

    const id = generateWorkspaceId();
    const nowIso = new Date().toISOString();
    const modelToStore = JSON.parse(JSON.stringify(checked.model));
    modelToStore.meta.id = id;
    modelToStore.meta.title = resolvedTitle;
    if (!modelToStore.meta.createdAt) modelToStore.meta.createdAt = nowIso;
    modelToStore.meta.updatedAt = nowIso;

    const modelJson = JSON.stringify(modelToStore);
    const nodeCount = modelToStore.nodes.length;
    const edgeCount = modelToStore.edges.length;
    const scenarioCount = modelToStore.scenarios.length;

    db.exec('BEGIN IMMEDIATE;');
    try {
      assertSessionAndAccountInTx(ownerId, sessionOpts);
      stmts.insertWorkspace.run(
        id,
        ownerId,
        resolvedTitle,
        modelToStore.schemaVersion,
        1,
        checked.graphDigest,
        nodeCount,
        edgeCount,
        scenarioCount,
        modelJson,
        nowIso,
        nowIso
      );
      stmts.insertRevision.run(id, 1, checked.graphDigest, modelJson, nowIso);
      db.exec('COMMIT;');
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch (_ignore) {
        // Ignore rollback error.
      }
      if (err instanceof StoreError) throw err;
      throw new StoreError(500, 'DB_WRITE_FAILED', 'Failed to persist new workspace.');
    }

    return {
      workspace: {
        id,
        title: resolvedTitle,
        schemaVersion: modelToStore.schemaVersion,
        revision: 1,
        graphDigest: checked.graphDigest,
        nodeCount,
        edgeCount,
        scenarioCount,
        createdAt: nowIso,
        updatedAt: nowIso,
        model: modelToStore
      },
      warnings: checked.warnings
    };
  }

  function updateWorkspace(ownerId, id, input, sessionOpts) {
    ensureOpen();
    assertOwnerId(ownerId);
    if (!isValidWorkspaceId(id)) {
      throw new StoreError(400, 'INVALID_WORKSPACE_ID', 'Workspace ID format is invalid.');
    }
    if (!isPlainObject(input)) {
      throw new StoreError(400, 'INVALID_REQUEST', 'Request body must be a JSON object.');
    }
    if (
      typeof input.expectedRevision !== 'number' ||
      !Number.isInteger(input.expectedRevision) ||
      input.expectedRevision < 1
    ) {
      throw new StoreError(400, 'INVALID_REVISION', 'expectedRevision must be a positive integer.');
    }

    const checked = validateWorkspaceModel(input.model, { allowLegacy: false });
    if (!checked.ok) {
      throw new StoreError(422, checked.errors[0].code || 'VALIDATION_FAILED', checked.errors[0].message, {
        errors: checked.errors
      });
    }

    let explicitTitle = null;
    if (Object.prototype.hasOwnProperty.call(input, 'title') && input.title !== undefined) {
      const tCheck = validateTitle(input.title);
      if (!tCheck.ok) {
        throw new StoreError(422, tCheck.code, tCheck.message);
      }
      explicitTitle = tCheck.title;
    }

    db.exec('BEGIN IMMEDIATE;');
    let inTx = true;
    function rollbackSafe() {
      if (!inTx) return;
      inTx = false;
      try {
        db.exec('ROLLBACK;');
      } catch (_ignore) {
        // Ignore rollback error.
      }
    }
    try {
      assertSessionAndAccountInTx(ownerId, sessionOpts);

      const existing = stmts.getMetaByOwnerAndId.get(id, ownerId);
      if (!existing) {
        rollbackSafe();
        throw new StoreError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
      }

      if (existing.revision !== input.expectedRevision) {
        rollbackSafe();
        throw new StoreError(
          409,
          'REVISION_CONFLICT',
          'Workspace has been updated to revision ' + existing.revision + '. Reload or save as a new workspace.',
          {
            workspaceId: id,
            expectedRevision: input.expectedRevision,
            currentRevision: existing.revision,
            updatedAt: existing.updated_at,
            graphDigest: existing.graph_digest
          }
        );
      }

      let resolvedTitle = explicitTitle;
      if (!resolvedTitle) {
        const metaTitle = checked.model.meta && typeof checked.model.meta.title === 'string'
          ? checked.model.meta.title.trim()
          : '';
        if (metaTitle.length > 0) {
          const mtCheck = validateTitle(metaTitle);
          if (!mtCheck.ok) {
            rollbackSafe();
            throw new StoreError(422, mtCheck.code, mtCheck.message);
          }
          resolvedTitle = mtCheck.title;
        } else {
          resolvedTitle = existing.title;
        }
      }

      const nextRevision = existing.revision + 1;
      const nowIso = new Date().toISOString();
      const modelToStore = JSON.parse(JSON.stringify(checked.model));
      modelToStore.meta.id = id;
      modelToStore.meta.title = resolvedTitle;
      modelToStore.meta.updatedAt = nowIso;

      const modelJson = JSON.stringify(modelToStore);
      const nodeCount = modelToStore.nodes.length;
      const edgeCount = modelToStore.edges.length;
      const scenarioCount = modelToStore.scenarios.length;

      const res = stmts.updateWorkspaceCas.run(
        resolvedTitle,
        modelToStore.schemaVersion,
        nextRevision,
        checked.graphDigest,
        nodeCount,
        edgeCount,
        scenarioCount,
        modelJson,
        nowIso,
        id,
        ownerId,
        input.expectedRevision
      );

      if (!res || res.changes !== 1) {
        rollbackSafe();
        const latest = stmts.getMetaByOwnerAndId.get(id, ownerId);
        if (!latest) {
          throw new StoreError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
        }
        throw new StoreError(
          409,
          'REVISION_CONFLICT',
          'Concurrent update detected while saving workspace.',
          {
            workspaceId: id,
            expectedRevision: input.expectedRevision,
            currentRevision: latest.revision,
            updatedAt: latest.updated_at,
            graphDigest: latest.graph_digest
          }
        );
      }

      stmts.insertRevision.run(id, nextRevision, checked.graphDigest, modelJson, nowIso);
      stmts.pruneRevisions.run(id, id, MAX_REVISION_HISTORY);
      db.exec('COMMIT;');
      inTx = false;

      const fresh = stmts.getByOwnerAndId.get(id, ownerId);
      return {
        workspace: formatWorkspaceRow(fresh),
        warnings: checked.warnings
      };
    } catch (err) {
      rollbackSafe();
      if (err instanceof StoreError) throw err;
      throw new StoreError(500, 'DB_WRITE_FAILED', 'Failed to update workspace.');
    }
  }

  function listRevisions(ownerId, id) {
    ensureOpen();
    assertOwnerId(ownerId);
    if (!isValidWorkspaceId(id)) {
      throw new StoreError(400, 'INVALID_WORKSPACE_ID', 'Workspace ID format is invalid.');
    }
    return stmts.listRevisionsByOwner.all(id, ownerId).map(r => ({
      revision: r.revision,
      graphDigest: r.graph_digest,
      createdAt: r.created_at
    }));
  }

  function previewLegacyWorkspaces() {
    ensureOpen();
    const rows = stmts.listLegacySummaries.all();
    return {
      count: rows.length,
      workspaces: rows.map(formatSummaryRow)
    };
  }

  function backupTo(destPath) {
    ensureOpen();
    if (typeof destPath !== 'string' || !destPath.trim()) {
      throw new StoreError(400, 'INVALID_BACKUP_PATH', 'Backup destination path must be a non-empty string.');
    }
    const resolvedDest = path.resolve(destPath);
    if (resolvedDest === dbPath) {
      throw new StoreError(400, 'INVALID_BACKUP_PATH', 'Backup destination must differ from the active database path.');
    }

    // Reject existing files or symlinks (lstat detects dangling symlinks too).
    let existsOrSymlink = false;
    try {
      fs.lstatSync(resolvedDest);
      existsOrSymlink = true;
    } catch (_enoent) {
      existsOrSymlink = false;
    }
    if (existsOrSymlink) {
      throw new StoreError(409, 'BACKUP_DESTINATION_EXISTS', 'Backup destination path already exists.');
    }

    ensureNewlyCreatedPrivateDir(path.dirname(resolvedDest));
    db.prepare('VACUUM INTO ?').run(resolvedDest);
    applyFileMode(resolvedDest, 0o600);

    const verifyDb = new DatabaseSync(resolvedDest, { readOnly: true });
    let integrityOk = false;
    let fkOk = false;
    try {
      const row = verifyDb.prepare('PRAGMA integrity_check;').get();
      integrityOk = Boolean(row && Object.values(row)[0] === 'ok');
      const fkRows = verifyDb.prepare('PRAGMA foreign_key_check;').all();
      fkOk = Array.isArray(fkRows) && fkRows.length === 0;
    } finally {
      verifyDb.close();
    }
    if (!integrityOk || !fkOk) {
      throw new StoreError(500, 'BACKUP_INTEGRITY_FAILED', 'Backup integrity or foreign key check failed.');
    }

    return {
      path: resolvedDest,
      integrityOk: true,
      foreignKeyOk: true,
      createdAt: new Date().toISOString()
    };
  }

  function adoptLegacyWorkspaces(optionsArg) {
    ensureOpen();
    const o = isPlainObject(optionsArg) ? optionsArg : {};
    const canonical = typeof o.username === 'string' ? o.username.trim().toLowerCase() : '';
    if (!canonical) {
      throw new StoreError(400, 'INVALID_USERNAME', 'Target username is required for legacy workspace adoption.');
    }

    const account = stmts.getAccountByCanonical.get(canonical);
    if (!account) {
      throw new StoreError(404, 'ACCOUNT_NOT_FOUND', 'Target account not found.');
    }
    if (account.disabled_at) {
      throw new StoreError(409, 'ACCOUNT_DISABLED', 'Cannot adopt workspaces into a disabled account.');
    }

    const preview = previewLegacyWorkspaces();
    if (preview.count === 0) {
      return {
        adoptedCount: 0,
        alreadyAdopted: true,
        verified: true,
        ownerId: account.id,
        username: account.username,
        backup: null
      };
    }

    if (typeof o.backupPath !== 'string' || !o.backupPath.trim()) {
      throw new StoreError(400, 'BACKUP_REQUIRED', 'A verified --backup destination path is required before adopting legacy workspaces.');
    }

    const backupInfo = backupTo(o.backupPath);

    db.exec('BEGIN IMMEDIATE;');
    try {
      const beforeRows = stmts.listLegacySnapshots.all();
      const expectedById = new Map();
      for (const r of beforeRows) {
        expectedById.set(r.id, {
          revision: r.revision,
          modelHash: sha256Hex(r.model_json),
          revCount: r.rev_count
        });
      }

      const updateRes = stmts.adoptLegacyRows.run(account.id);
      if (!updateRes || updateRes.changes !== beforeRows.length) {
        throw new StoreError(500, 'ADOPTION_VERIFY_FAILED', 'Adopted row count did not match pre-adoption snapshot.');
      }

      const checkStmt = db.prepare(`
        SELECT id, revision, model_json,
               (SELECT COUNT(*) FROM workspace_revisions wr WHERE wr.workspace_id = workspaces.id) AS rev_count
        FROM workspaces
        WHERE id = ? AND owner_id = ?
      `);
      for (const [wsId, exp] of expectedById.entries()) {
        const after = checkStmt.get(wsId, account.id);
        if (
          !after ||
          after.revision !== exp.revision ||
          after.rev_count !== exp.revCount ||
          sha256Hex(after.model_json) !== exp.modelHash
        ) {
          throw new StoreError(500, 'ADOPTION_VERIFY_FAILED', 'Post-adoption integrity verification failed for workspace ' + wsId + '.');
        }
      }

      const remaining = db.prepare('SELECT COUNT(*) AS c FROM workspaces WHERE owner_id IS NULL').get();
      if (!remaining || remaining.c !== 0) {
        throw new StoreError(500, 'ADOPTION_VERIFY_FAILED', 'Unclaimed legacy workspaces remained after adoption.');
      }

      db.exec('COMMIT;');
      return {
        adoptedCount: beforeRows.length,
        alreadyAdopted: false,
        verified: true,
        ownerId: account.id,
        username: account.username,
        workspaceIds: [...expectedById.keys()],
        backup: backupInfo
      };
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch (_ignore) {
        // Ignore rollback error.
      }
      if (err instanceof StoreError) throw err;
      throw new StoreError(500, 'ADOPTION_FAILED', 'Failed to adopt legacy workspaces.');
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    db.close();
  }

  return {
    dbPath,
    _db: db,
    _ensureOpen: ensureOpen,
    listWorkspaces,
    getWorkspace,
    createWorkspace,
    updateWorkspace,
    listRevisions,
    previewLegacyWorkspaces,
    adoptLegacyWorkspaces,
    backupTo,
    close
  };
}

module.exports = {
  StoreError,
  MAX_REVISION_HISTORY,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  LATEST_DB_VERSION,
  openWorkspaceStore
};
