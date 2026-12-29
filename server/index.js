#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { OPERATOR_COMMANDS, runOperatorCommand } = require('./cli.js');
const { startLocalServer, DEFAULT_HOST, DEFAULT_PORT } = require('./http.js');

function resolveDbPath() {
  if (process.env.COUNTERFACTUAL_DB_PATH && process.env.COUNTERFACTUAL_DB_PATH.trim()) {
    return path.resolve(process.env.COUNTERFACTUAL_DB_PATH.trim());
  }
  const dataDir = process.env.COUNTERFACTUAL_DATA_DIR && process.env.COUNTERFACTUAL_DATA_DIR.trim()
    ? path.resolve(process.env.COUNTERFACTUAL_DATA_DIR.trim())
    : path.resolve(__dirname, '..', 'data');
  return path.join(dataDir, 'counterfactual.sqlite');
}

function printHelp() {
  process.stdout.write([
    'Counterfactual Local Authenticated Server & Operator CLI',
    '',
    'Server:',
    '  node server/index.js                               Start loopback server (http://127.0.0.1:4173)',
    '',
    'Optional Local Model Copilot Env (disabled by default; evidence-only works offline & online):',
    '  COUNTERFACTUAL_LOCAL_MODEL_URL=http://127.0.0.1:11434   Loopback IP Ollama endpoint (distinct port)',
    '  COUNTERFACTUAL_LOCAL_MODEL_NAME=<model-tag>             Operator-approved local Ollama model tag',
    '',
    'Operator CLI (local filesystem trust; passwords read via no-echo TTY or --password-stdin):',
    '  node server/index.js user-create --username <name> [--display-name <label>] [--password-stdin]',
    '  node server/index.js user-reset-password --username <name> [--password-stdin]',
    '  node server/index.js user-disable --username <name>',
    '  node server/index.js user-list',
    '  node server/index.js legacy-preview',
    '  node server/index.js legacy-adopt --username <name> --backup <dest.sqlite>',
    '  node server/index.js backup --out <dest.sqlite>',
    '  node server/index.js sessions-revoke-all',
    ''
  ].join('\n'));
}

async function main() {
  const args = process.argv.slice(2);
  const dbPath = resolveDbPath();

  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  // Backward-compatible --backup <dest> shortcut
  const legacyBackupIdx = args.indexOf('--backup');
  if (args.length > 0 && args[0] === '--backup' && legacyBackupIdx === 0) {
    const res = await runOperatorCommand('backup', ['--out', args[1] || ''], dbPath);
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    return;
  }

  if (args.length > 0 && OPERATOR_COMMANDS.has(args[0])) {
    const res = await runOperatorCommand(args[0], args.slice(1), dbPath);
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    return;
  }

  if (args.length > 0) {
    process.stderr.write('Unknown command: ' + args[0] + '\nRun "node server/index.js --help" for usage.\n');
    process.exit(1);
  }

  const host = process.env.HOST !== undefined ? process.env.HOST : DEFAULT_HOST;
  const port = process.env.PORT !== undefined && process.env.PORT !== ''
    ? Number(process.env.PORT)
    : DEFAULT_PORT;

  const instance = await startLocalServer({
    host,
    port,
    dbPath,
    staticRoot: path.resolve(__dirname, '..')
  });

  process.stdout.write('Counterfactual authenticated local server listening at ' + instance.url + '\n');

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    await instance.close();
    process.exit(0);
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  process.stderr.write('Error: ' + (err && err.message ? err.message : String(err)) + '\n');
  process.exit(1);
});
