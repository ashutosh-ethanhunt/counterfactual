#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function listFiles(dir, filterFn) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(filterFn)
    .sort()
    .map((f) => path.join(dir, f));
}

const prodFiles = [
  ...listFiles(ROOT, (f) => f.endsWith('.js') && !f.endsWith('.test.js')),
  ...listFiles(path.join(ROOT, 'server'), (f) => f.endsWith('.js') && !f.endsWith('.test.js'))
];

for (const file of prodFiles) {
  const res = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (res.status !== 0) {
    process.exit(res.status || 1);
  }
}
process.stdout.write(`Syntax check passed: ${prodFiles.length}/${prodFiles.length} production JS modules\n`);

const testFiles = [
  ...listFiles(ROOT, (f) => f.endsWith('.test.js')),
  ...listFiles(path.join(ROOT, 'server'), (f) => f.endsWith('.test.js')),
  ...listFiles(path.join(ROOT, 'scripts'), (f) => f.endsWith('.test.js'))
];

const extraArgs = process.argv.slice(2);
const env = { ...process.env };
if (!env.NODE_OPTIONS || !env.NODE_OPTIONS.includes('--max-old-space-size')) {
  env.NODE_OPTIONS = ((env.NODE_OPTIONS || '') + ' --max-old-space-size=512').trim();
}

// Node 22 applies --test-timeout to each test file subprocess as a whole (not just
// individual subtests), so a 69-test file like frontend.test.js or scrypt-heavy
// server tests can exceed 5000ms on shared CI runners. Retain a strict bounded
// 30000ms default timeout so deadlocks still fail promptly without false timeouts.
const hasCustomTimeout = extraArgs.some((arg) => arg === '--test-timeout' || arg.startsWith('--test-timeout='));
const timeoutArgs = hasCustomTimeout ? [] : ['--test-timeout=30000'];

const testRes = spawnSync(
  process.execPath,
  ['--test', ...timeoutArgs, ...extraArgs, ...testFiles],
  { stdio: 'inherit', env }
);

process.exit(testRes.status === null ? 1 : testRes.status);
