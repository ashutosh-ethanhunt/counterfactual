#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROJECT_ROOT,
  sha256Buffer,
  assertDestinationNotSymlink,
  validateOutputDestination
} from './build-static-offline.mjs';

const __filename = fileURLToPath(import.meta.url);

const ALLOWED_ROOT_EXACT = new Set([
  'index.html',
  'styles.css',
  'package.json',
  '.gitignore',
  '.gitattributes',
  'README.md',
  'CONTEXT.md'
]);

const ALLOWED_DOTFILES = new Set(['.gitignore', '.gitattributes']);

const FORBIDDEN_EXACT_NAMES = new Set([
  '.orchestration',
  '.unlazy',
  '.unlazy-hook-state.json',
  'data',
  'backups',
  'scratch',
  '.DS_Store',
  'C',
  'COLLABORATION.md',
  'CONTINUE.md',
  'ANTIGRAVITY_REVIEW_AND_PLAN.md',
  'AGENTS.md',
  'RELEASE_ROADMAP.md',
  'node_modules',
  '.git'
]);

const FORBIDDEN_NAME_PATTERNS = [
  /^dist/i,
  /^GEMINI.*\.md$/i,
  /\.sqlite/i,
  /^\.env/i,
  /\.log$/i
];

const FORBIDDEN_HOST_PATH_PATTERNS = [
  new RegExp('\\/' + 'Users\\/'),
  new RegExp('C:\\\\' + 'Users\\\\')
];

const BINARY_EXTENSIONS = new Set(['.png']);

function isForbiddenSegment(segment) {
  if (FORBIDDEN_EXACT_NAMES.has(segment)) return true;
  for (const pat of FORBIDDEN_NAME_PATTERNS) {
    if (pat.test(segment)) return true;
  }
  return false;
}

export function isAllowedSourceExportPath(relPosix) {
  if (typeof relPosix !== 'string' || !relPosix || relPosix.startsWith('/') || relPosix.includes('..')) {
    return false;
  }
  const segments = relPosix.split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || isForbiddenSegment(seg)) return false;
    if (seg.startsWith('.') && !(segments.length === 1 && ALLOWED_DOTFILES.has(seg))) {
      return false;
    }
  }
  if (segments.length === 1) {
    const name = segments[0];
    if (ALLOWED_ROOT_EXACT.has(name)) return true;
    return /^[a-z0-9][a-z0-9.-]*\.js$/.test(name);
  }
  if (segments.length === 2) {
    const [dir, file] = segments;
    if (dir === 'server') return /^[a-z0-9][a-z0-9.-]*\.js$/.test(file);
    if (dir === 'scripts') return /^[a-z0-9][a-z0-9.-]*\.(?:m?js)$/.test(file);
    if (dir === 'assets') return /^[a-z0-9][a-z0-9.-]*\.svg$/.test(file);
    if (dir === 'ci') return file === 'github-actions-ci.yml';
    if (dir === 'docs') return /^[a-z0-9][a-z0-9.-]*\.md$/.test(file);
    return false;
  }
  if (segments.length === 3 && segments[0] === 'docs') {
    const [, sub, file] = segments;
    if (sub === 'adr') return /^[a-z0-9][a-z0-9.-]*\.md$/.test(file);
    if (sub === 'screenshots') return /^[a-z0-9][a-z0-9.-]*\.png$/.test(file);
  }
  return false;
}

export function getSourceExportAllowlist(projectRoot = PROJECT_ROOT) {
  const root = path.resolve(projectRoot);
  const collected = [];

  function scanDir(relDir) {
    const absDir = relDir ? path.join(root, relDir) : root;
    if (!fs.existsSync(absDir)) return;
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const name = entry.name;
      if (isForbiddenSegment(name)) continue;
      if (name.startsWith('.') && !(relDir === '' && ALLOWED_DOTFILES.has(name))) continue;
      const full = path.join(absDir, name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      const relPosix = relDir ? `${relDir}/${name}` : name;
      if (st.isDirectory()) {
        if (relDir === '' && (name === 'server' || name === 'scripts' || name === 'assets' || name === 'ci' || name === 'docs')) {
          scanDir(relPosix);
        } else if (relDir === 'docs' && (name === 'adr' || name === 'screenshots')) {
          scanDir(relPosix);
        }
      } else if (st.isFile()) {
        if (isAllowedSourceExportPath(relPosix)) {
          collected.push(relPosix);
        }
      }
    }
  }

  scanDir('');
  return collected.sort();
}

function walkExportFiles(baseDir) {
  const found = [];
  function walk(currDir) {
    const entries = fs.readdirSync(currDir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(currDir, entry.name);
      const st = fs.lstatSync(full);
      const rel = path.relative(baseDir, full).split(path.sep).join('/');
      if (st.isSymbolicLink()) {
        throw new Error(`Source export contains forbidden symlink: ${rel}`);
      }
      if (isForbiddenSegment(entry.name)) {
        throw new Error(`Source export contains forbidden file or directory: ${rel}`);
      }
      if (entry.name.startsWith('.') && !(currDir === baseDir && ALLOWED_DOTFILES.has(entry.name))) {
        throw new Error(`Source export contains forbidden dotfile or hidden directory: ${rel}`);
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        found.push(rel);
      } else {
        throw new Error(`Source export contains unsupported filesystem entry: ${rel}`);
      }
    }
  }
  walk(baseDir);
  return found.sort();
}

export function verifySourceExport(exportDir, options = {}) {
  const dir = path.resolve(exportDir);
  const rootResolved = path.resolve(options.projectRoot || PROJECT_ROOT);
  assertDestinationNotSymlink(dir, rootResolved);

  let st;
  try {
    st = fs.lstatSync(dir);
  } catch (_err) {
    throw new Error(`Source export directory does not exist: ${dir}`);
  }
  if (!st.isDirectory()) {
    throw new Error(`Source export path is not a directory: ${dir}`);
  }

  const actualAll = walkExportFiles(dir);
  const manifestPath = path.join(dir, 'source-export-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('source-export-manifest.json is missing from source export.');
  }
  const manifestBuf = fs.readFileSync(manifestPath);
  const manifestRaw = manifestBuf.toString('utf8');
  let manifest;
  try {
    manifest = JSON.parse(manifestRaw);
  } catch (_err) {
    throw new Error('source-export-manifest.json is not valid JSON.');
  }

  if (manifest.schemaVersion !== 1 || manifest.track !== 'sanitized-source-export') {
    throw new Error('source-export-manifest.json has invalid schemaVersion or track.');
  }
  if (manifest.licenseStatus !== 'owner-decision-required') {
    throw new Error('source-export-manifest.json must record licenseStatus="owner-decision-required".');
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error('source-export-manifest.json files array must be non-empty.');
  }

  const manifestPaths = manifest.files.map((e) => e && e.path);
  const uniquePaths = [...new Set(manifestPaths)].sort();
  if (uniquePaths.length !== manifest.files.length) {
    throw new Error('source-export-manifest.json contains duplicate file paths.');
  }
  if (manifest.fileCount !== uniquePaths.length || manifest.totalExportFiles !== uniquePaths.length + 1) {
    throw new Error('source-export-manifest.json file counts do not match manifest entries.');
  }

  for (const rel of uniquePaths) {
    if (!isAllowedSourceExportPath(rel)) {
      throw new Error(`Manifest lists disallowed path: ${rel}`);
    }
  }

  const expectedAll = [...uniquePaths, 'source-export-manifest.json'].sort();
  const missing = expectedAll.filter((f) => !actualAll.includes(f));
  const extras = actualAll.filter((f) => !expectedAll.includes(f));
  if (missing.length > 0 || extras.length > 0) {
    throw new Error(
      `Source export file-set mismatch. Missing: [${missing.join(', ')}]; Extra: [${extras.join(', ')}]`
    );
  }

  for (const pat of FORBIDDEN_HOST_PATH_PATTERNS) {
    if (pat.test(manifestRaw)) {
      throw new Error(`source-export-manifest.json matched forbidden host path pattern ${pat}`);
    }
  }

  const manifestMap = new Map(manifest.files.map((e) => [e.path, e]));
  for (const rel of uniquePaths) {
    const entry = manifestMap.get(rel);
    if (!entry || typeof entry.sha256 !== 'string' || typeof entry.bytes !== 'number') {
      throw new Error(`Manifest missing valid entry for ${rel}`);
    }
    const buf = fs.readFileSync(path.join(dir, rel));
    if (buf.length !== entry.bytes) {
      throw new Error(`Byte size mismatch for ${rel}: expected ${entry.bytes}, got ${buf.length}`);
    }
    const actualHash = sha256Buffer(buf);
    if (actualHash !== entry.sha256) {
      throw new Error(`SHA-256 mismatch for ${rel}`);
    }
    const ext = path.extname(rel).toLowerCase();
    if (!BINARY_EXTENSIONS.has(ext)) {
      const text = buf.toString('utf8');
      for (const pat of FORBIDDEN_HOST_PATH_PATTERNS) {
        if (pat.test(text)) {
          throw new Error(`Exported file ${rel} contains forbidden host path pattern ${pat}`);
        }
      }
      if (options.forbiddenSentinel && text.includes(options.forbiddenSentinel)) {
        throw new Error(`Exported file ${rel} leaked forbidden sentinel.`);
      }
    }
  }

  if (options.expectedFiles) {
    const expectedSorted = [...options.expectedFiles].sort();
    const missExp = expectedSorted.filter((f) => !uniquePaths.includes(f));
    const extraExp = uniquePaths.filter((f) => !expectedSorted.includes(f));
    if (missExp.length > 0 || extraExp.length > 0) {
      throw new Error(
        `Source export differs from expected allowlist. Missing: [${missExp.join(', ')}]; Extra: [${extraExp.join(', ')}]`
      );
    }
  }

  return {
    ok: true,
    version: manifest.version,
    track: manifest.track,
    licenseStatus: manifest.licenseStatus,
    fileCount: uniquePaths.length,
    totalExportFiles: expectedAll.length,
    manifestSha256: sha256Buffer(manifestBuf),
    files: uniquePaths
  };
}

export function buildSourceExport(destArg, options = {}) {
  const projectRoot = path.resolve(options.projectRoot || PROJECT_ROOT);
  const { destRoot, destExistedEmpty } = validateOutputDestination(destArg, projectRoot);
  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  const allowlisted = getSourceExportAllowlist(projectRoot);
  if (allowlisted.length === 0) {
    throw new Error('Source export allowlist resolved to 0 files.');
  }

  const destParent = path.dirname(destRoot);
  fs.mkdirSync(destParent, { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(destParent, '.cf-source-export-stage-'));

  let moved = false;
  try {
    const fileEntries = [];
    for (const rel of allowlisted) {
      const src = path.join(projectRoot, rel);
      const dst = path.join(stageDir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      const buf = fs.readFileSync(src);
      fs.writeFileSync(dst, buf);
      fileEntries.push({
        path: rel,
        bytes: buf.length,
        sha256: sha256Buffer(buf)
      });
    }

    const manifest = {
      schemaVersion: 1,
      name: pkg.name || 'counterfactual',
      version: pkg.version || '0.8.0-rc.1',
      track: 'sanitized-source-export',
      licenseStatus: 'owner-decision-required',
      fileCount: allowlisted.length,
      totalExportFiles: allowlisted.length + 1,
      files: fileEntries
    };
    const manifestPath = path.join(stageDir, 'source-export-manifest.json');
    const manifestContent = JSON.stringify(manifest, null, 2) + '\n';
    fs.writeFileSync(manifestPath, manifestContent, 'utf8');

    const verified = verifySourceExport(stageDir, { projectRoot, expectedFiles: allowlisted });

    if (destExistedEmpty) {
      fs.rmdirSync(destRoot);
    }
    fs.renameSync(stageDir, destRoot);
    moved = true;

    return {
      ok: true,
      outputDir: destRoot,
      version: manifest.version,
      track: manifest.track,
      licenseStatus: manifest.licenseStatus,
      fileCount: allowlisted.length,
      totalExportFiles: allowlisted.length + 1,
      manifestFile: 'source-export-manifest.json',
      manifestSha256: verified.manifestSha256,
      files: allowlisted
    };
  } finally {
    if (!moved && fs.existsSync(stageDir)) {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }
}

function isDirectCliRun() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch (_err) {
    return path.resolve(process.argv[1]) === __filename;
  }
}

if (isDirectCliRun()) {
  try {
    const args = process.argv.slice(2);
    if (args[0] === '--verify') {
      if (!args[1]) {
        process.stderr.write('Usage: node scripts/build-source-export.mjs --verify <export-dir>\n');
        process.exit(1);
      }
      const verified = verifySourceExport(args[1]);
      process.stdout.write(JSON.stringify(verified) + '\n');
    } else {
      if (!args[0]) {
        process.stderr.write('Usage: node scripts/build-source-export.mjs <empty-or-new-output-dir>\n');
        process.stderr.write('   or: node scripts/build-source-export.mjs --verify <export-dir>\n');
        process.exit(1);
      }
      const result = buildSourceExport(args[0]);
      process.stdout.write(JSON.stringify(result) + '\n');
    }
  } catch (err) {
    process.stderr.write((err && err.message ? err.message : String(err)) + '\n');
    process.exit(1);
  }
}
