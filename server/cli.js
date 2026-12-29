'use strict';

const readline = require('node:readline');
const { openWorkspaceStore } = require('./store.js');
const { createAuthService } = require('./auth.js');

function getFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return null;
  return args[idx + 1];
}

function readPasswordFromStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => {
      const text = chunks.join('').replace(/\r?\n$/, '');
      resolve(text);
    });
    process.stdin.on('error', reject);
  });
}

function promptPasswordNoEcho(promptText) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error('Interactive password prompt requires a TTY. Pipe the password with --password-stdin instead.'));
      return;
    }
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: true
    });
    const origWrite = rl._writeToOutput;
    let muted = false;
    rl._writeToOutput = function (str) {
      if (!muted) origWrite.call(rl, str);
    };
    process.stderr.write(promptText);
    muted = true;
    rl.question('', (answer) => {
      muted = false;
      process.stderr.write('\n');
      rl.close();
      resolve(answer);
    });
  });
}

async function readOperatorPassword(args, promptLabel) {
  if (args.includes('--password') || args.some((a) => a.startsWith('--password='))) {
    throw new Error('Command-line --password arguments are forbidden for security. Use the interactive prompt or --password-stdin.');
  }
  if (args.includes('--password-stdin')) {
    return readPasswordFromStdin();
  }
  const first = await promptPasswordNoEcho(promptLabel + ': ');
  const second = await promptPasswordNoEcho('Confirm ' + promptLabel.toLowerCase() + ': ');
  if (first !== second) {
    throw new Error('Passwords did not match.');
  }
  return first;
}

async function runOperatorCommand(cmd, args, dbPath) {
  const store = openWorkspaceStore({ dbPath });
  const auth = createAuthService(store);
  try {
    if (cmd === 'user-create') {
      const username = getFlagValue(args, '--username');
      const displayName = getFlagValue(args, '--display-name');
      if (!username) throw new Error('Usage: node server/index.js user-create --username <name> [--display-name <label>] [--password-stdin]');
      const password = await readOperatorPassword(args, 'New account password (12-128 chars)');
      const acct = await auth.createAccount({ username, password, displayName: displayName || undefined });
      return { ok: true, account: acct };
    }

    if (cmd === 'user-reset-password') {
      const username = getFlagValue(args, '--username');
      if (!username) throw new Error('Usage: node server/index.js user-reset-password --username <name> [--password-stdin]');
      const newPassword = await readOperatorPassword(args, 'Replacement password (12-128 chars)');
      const res = await auth.resetPassword({ username, newPassword });
      return { ok: true, reset: res };
    }

    if (cmd === 'user-disable') {
      const username = getFlagValue(args, '--username');
      if (!username) throw new Error('Usage: node server/index.js user-disable --username <name>');
      const res = auth.disableAccount({ username });
      return { ok: true, disabled: res };
    }

    if (cmd === 'user-list') {
      return { ok: true, accounts: auth.listAccounts() };
    }

    if (cmd === 'legacy-preview') {
      return { ok: true, legacy: store.previewLegacyWorkspaces() };
    }

    if (cmd === 'legacy-adopt') {
      const username = getFlagValue(args, '--username');
      const backupPath = getFlagValue(args, '--backup');
      if (!username) throw new Error('Usage: node server/index.js legacy-adopt --username <name> --backup <dest.sqlite>');
      const res = store.adoptLegacyWorkspaces({ username, backupPath });
      return { ok: true, adoption: res };
    }

    if (cmd === 'backup') {
      const dest = getFlagValue(args, '--out') || getFlagValue(args, '--backup');
      if (!dest) throw new Error('Usage: node server/index.js backup --out <dest.sqlite>');
      const info = store.backupTo(dest);
      return { ok: true, backup: info };
    }

    if (cmd === 'sessions-revoke-all') {
      const revoked = auth.revokeAllSessions();
      return { ok: true, revokedSessions: revoked };
    }

    throw new Error('Unknown operator command: ' + cmd);
  } finally {
    store.close();
  }
}

const OPERATOR_COMMANDS = new Set([
  'user-create',
  'user-reset-password',
  'user-disable',
  'user-list',
  'legacy-preview',
  'legacy-adopt',
  'backup',
  'sessions-revoke-all'
]);

module.exports = {
  OPERATOR_COMMANDS,
  runOperatorCommand
};
