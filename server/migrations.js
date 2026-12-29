'use strict';

const LATEST_DB_VERSION = 2;

function hasColumn(db, tableName, columnName) {
  const rows = db.prepare('PRAGMA table_info(' + tableName + ');').all();
  return rows.some((r) => r && r.name === columnName);
}

const MIGRATIONS = Object.freeze([
  Object.freeze({
    version: 1,
    name: 'initial_workspaces_and_revisions',
    up(db, nowIso) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS workspaces (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          schema_version INTEGER NOT NULL,
          revision INTEGER NOT NULL CHECK (revision >= 1),
          graph_digest TEXT NOT NULL,
          node_count INTEGER NOT NULL CHECK (node_count >= 0),
          edge_count INTEGER NOT NULL CHECK (edge_count >= 0),
          scenario_count INTEGER NOT NULL CHECK (scenario_count >= 1),
          model_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_workspaces_updated
          ON workspaces (updated_at DESC, id ASC);

        CREATE TABLE IF NOT EXISTS workspace_revisions (
          workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
          revision INTEGER NOT NULL CHECK (revision >= 1),
          graph_digest TEXT NOT NULL,
          model_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (workspace_id, revision)
        );
      `);

      db.prepare(
        'INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)'
      ).run(1, 'initial_workspaces_and_revisions', nowIso);
    }
  }),
  Object.freeze({
    version: 2,
    name: 'accounts_sessions_and_workspace_ownership',
    up(db, nowIso) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS accounts (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL,
          username_canonical TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          disabled_at TEXT
        );

        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY,
          account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          csrf_token TEXT NOT NULL,
          created_at TEXT NOT NULL,
          last_seen_at TEXT NOT NULL,
          idle_expires_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          revoked_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_sessions_account
          ON sessions (account_id);

        CREATE INDEX IF NOT EXISTS idx_sessions_expires
          ON sessions (expires_at, idle_expires_at, revoked_at);
      `);

      if (!hasColumn(db, 'workspaces', 'owner_id')) {
        db.exec('ALTER TABLE workspaces ADD COLUMN owner_id TEXT REFERENCES accounts(id);');
      }

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_workspaces_owner_updated
          ON workspaces (owner_id, updated_at DESC, id ASC);

        CREATE TRIGGER IF NOT EXISTS trg_workspaces_require_owner
        BEFORE INSERT ON workspaces
        FOR EACH ROW
        WHEN NEW.owner_id IS NULL
        BEGIN
          SELECT RAISE(ABORT, 'WORKSPACE_OWNER_REQUIRED');
        END;

        CREATE TRIGGER IF NOT EXISTS trg_workspaces_immutable_owner
        BEFORE UPDATE OF owner_id ON workspaces
        FOR EACH ROW
        WHEN NEW.owner_id IS NULL OR (OLD.owner_id IS NOT NULL AND NEW.owner_id != OLD.owner_id)
        BEGIN
          SELECT RAISE(ABORT, 'WORKSPACE_OWNER_IMMUTABLE');
        END;
      `);

      const fkIssues = db.prepare('PRAGMA foreign_key_check;').all();
      if (Array.isArray(fkIssues) && fkIssues.length > 0) {
        throw new Error('Foreign key integrity check failed during migration v2.');
      }

      db.prepare(
        'INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)'
      ).run(2, 'accounts_sessions_and_workspace_ownership', nowIso);
    }
  })
]);

function checkDatabaseIntegrity(db, StoreError) {
  let row;
  try {
    row = db.prepare('PRAGMA quick_check;').get();
  } catch (_err) {
    throw new StoreError(
      500,
      'DB_CORRUPT',
      'Database file is unreadable or corrupted. Refusing to overwrite existing data.'
    );
  }
  const status = row ? Object.values(row)[0] : null;
  if (status !== 'ok') {
    throw new StoreError(
      500,
      'DB_CORRUPT',
      'Database integrity check failed. Refusing to overwrite existing data.'
    );
  }
}

function runMigrations(db, StoreError) {
  checkDatabaseIntegrity(db, StoreError);

  let currentVersion = 0;
  try {
    const verRow = db.prepare('PRAGMA user_version;').get();
    currentVersion = verRow && typeof verRow.user_version === 'number' ? verRow.user_version : 0;
  } catch (_err) {
    throw new StoreError(
      500,
      'DB_CORRUPT',
      'Could not read database schema version. Refusing to modify database.'
    );
  }

  if (currentVersion > LATEST_DB_VERSION) {
    throw new StoreError(
      500,
      'DB_FUTURE_VERSION',
      'Database migration version ' + currentVersion + ' is newer than supported version ' + LATEST_DB_VERSION + '. Refusing to downgrade or reset.',
      { currentVersion, supportedVersion: LATEST_DB_VERSION }
    );
  }

  if (currentVersion < 0 || !Number.isInteger(currentVersion)) {
    throw new StoreError(
      500,
      'DB_CORRUPT',
      'Database schema version is invalid. Refusing to modify database.'
    );
  }

  for (let i = 0; i < MIGRATIONS.length; i += 1) {
    const mig = MIGRATIONS[i];
    if (mig.version <= currentVersion) continue;
    const nowIso = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE;');
    try {
      mig.up(db, nowIso);
      db.exec('PRAGMA user_version = ' + mig.version + ';');
      db.exec('COMMIT;');
    } catch (_err) {
      try {
        db.exec('ROLLBACK;');
      } catch (_rollbackErr) {
        // Ignore rollback failure after transaction abort.
      }
      throw new StoreError(
        500,
        'DB_MIGRATION_FAILED',
        'Failed to apply database migration v' + mig.version + '.'
      );
    }
  }

  return LATEST_DB_VERSION;
}

module.exports = {
  LATEST_DB_VERSION,
  MIGRATIONS,
  runMigrations
};
