#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { STATIC_ALLOWLIST } = require('../server/http.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '..');

const PROTECTED_ROOT_ENTRIES = new Set([
  'server',
  'scripts',
  'assets',
  'docs',
  'ci',
  'data',
  '.orchestration',
  '.git',
  'node_modules'
]);

const RUNTIME_MODE_LOCAL = '<meta name="counterfactual-runtime-mode" content="local-server">';
const RUNTIME_MODE_STATIC = '<meta name="counterfactual-runtime-mode" content="static-offline">';
const FORBIDDEN_ARTIFACT_PATTERNS = [
  new RegExp('\\/' + 'Users\\/[A-Za-z0-9._-]+\\/'),
  new RegExp('C:\\\\' + 'Users\\\\[A-Za-z0-9._-]+\\\\'),
  /COUNTERFACTUAL_LOCAL_MODEL_URL\s*=/,
  /process\.env\.COUNTERFACTUAL_/
];

export function getAllowlistedFiles() {
  return [...new Set(Object.values(STATIC_ALLOWLIST).map((entry) => entry.file))].sort();
}

export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function normalizeLf(text) {
  return String(text || '').replace(/\r\n/g, '\n');
}

export function computeInlineScriptHash(htmlText) {
  const match = String(htmlText || '').match(/<script>([\s\S]*?)<\/script>/);
  if (!match || !match[1]) {
    throw new Error('Could not locate inline theme bootstrap <script> in index.html');
  }
  return 'sha256-' + crypto.createHash('sha256').update(match[1], 'utf8').digest('base64');
}

export function getStaticSecurityHeaders(inlineScriptHash) {
  return {
    contentSecurityPolicy:
      "default-src 'self'; " +
      "script-src 'self' '" + inlineScriptHash + "'; " +
      "style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data:; " +
      "connect-src 'none'; " +
      "object-src 'none'; " +
      "frame-ancestors 'none'; " +
      "base-uri 'self'; " +
      "form-action 'self'",
    svgContentSecurityPolicy: "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    xContentTypeOptions: 'nosniff',
    xFrameOptions: 'DENY',
    referrerPolicy: 'no-referrer',
    crossOriginResourcePolicy: 'same-origin',
    permissionsPolicy: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
  };
}

function isPathInsideOrEqual(candidate, parentDir) {
  const rel = path.relative(parentDir, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function assertDestinationNotSymlink(targetPath, rootResolved = PROJECT_ROOT) {
  const resolved = path.resolve(targetPath);
  const resolvedRoot = path.resolve(rootResolved || PROJECT_ROOT);
  // Reject if the final target itself is a symlink (including dangling symlinks where existsSync is false)
  try {
    const finalStat = fs.lstatSync(resolved);
    if (finalStat.isSymbolicLink()) {
      throw new Error('Refusing symlink output destination.');
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err;
  }
  // Reject symlinked parent components relative to rootResolved (without falsely rejecting OS symlinks like macOS /var -> /private/var)
  const relFromRoot = path.relative(resolvedRoot, resolved);
  if (relFromRoot && !relFromRoot.startsWith('..') && !path.isAbsolute(relFromRoot)) {
    let cursor = resolvedRoot;
    for (const part of relFromRoot.split(path.sep).filter(Boolean)) {
      cursor = path.join(cursor, part);
      try {
        if (fs.lstatSync(cursor).isSymbolicLink()) {
          throw new Error(`Refusing symlink path component inside project: ${part}`);
        }
      } catch (err) {
        if (err && err.code === 'ENOENT') break;
        throw err;
      }
    }
  }
  // Reject if the deepest existing parent directory of targetPath is itself a symlink
  let deepestParent = path.dirname(resolved);
  while (deepestParent && deepestParent !== path.dirname(deepestParent)) {
    try {
      const parentStat = fs.lstatSync(deepestParent);
      if (parentStat.isSymbolicLink()) {
        throw new Error(`Refusing symlink parent directory: ${path.basename(deepestParent)}`);
      }
      break;
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        deepestParent = path.dirname(deepestParent);
        continue;
      }
      throw err;
    }
  }
}

export function validateOutputDestination(destArg, projectRoot = PROJECT_ROOT) {
  if (typeof destArg !== 'string' || !destArg.trim()) {
    throw new Error('Output directory argument is required.');
  }
  if (destArg.includes('\0')) {
    throw new Error('Output directory path contains null bytes.');
  }
  const destRoot = path.resolve(destArg);
  const rootResolved = path.resolve(projectRoot);
  const realRoot = fs.realpathSync(rootResolved);

  if (destRoot === rootResolved || destRoot === realRoot) {
    throw new Error('Output directory must be distinct from the project root.');
  }
  // Never allow writing into an ancestor of the project root (e.g. parent workspace folder or /tmp/.. -> /)
  if (isPathInsideOrEqual(rootResolved, destRoot) || isPathInsideOrEqual(realRoot, destRoot)) {
    throw new Error('Output directory must not be an ancestor of the project root.');
  }

  // If placed inside project root, reject protected source/runtime subdirectories or files
  if (isPathInsideOrEqual(destRoot, rootResolved)) {
    const rel = path.relative(rootResolved, destRoot);
    const firstSegment = rel.split(path.sep)[0];
    if (PROTECTED_ROOT_ENTRIES.has(firstSegment) || firstSegment.startsWith('.')) {
      throw new Error(`Output directory must not target protected project path "${firstSegment}".`);
    }
  }

  assertDestinationNotSymlink(destRoot, rootResolved);

  // Check parent directory exists or can be created safely without symlinks
  let destExistedEmpty = false;
  try {
    const st = fs.lstatSync(destRoot);
    if (!st.isDirectory()) {
      throw new Error('Output destination already exists and is not a directory.');
    }
    const existing = fs.readdirSync(destRoot);
    if (existing.length > 0) {
      throw new Error(
        `Output directory is not empty (${existing.length} existing item(s)). Provide a fresh or empty output directory; existing files are never recursively deleted.`
      );
    }
    destExistedEmpty = true;
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err;
  }

  // Ensure realpath of existing ancestor doesn't alias project root or protected dirs
  let existingParent = path.dirname(destRoot);
  while (!fs.existsSync(existingParent)) {
    const up = path.dirname(existingParent);
    if (up === existingParent) break;
    existingParent = up;
  }
  const realParent = fs.realpathSync(existingParent);
  const remainder = path.relative(existingParent, destRoot);
  const canonicalDest = path.resolve(realParent, remainder);
  if (canonicalDest === realRoot || isPathInsideOrEqual(realRoot, canonicalDest)) {
    throw new Error('Canonical output directory aliases or contains the project root.');
  }
  if (isPathInsideOrEqual(canonicalDest, realRoot)) {
    const rel = path.relative(realRoot, canonicalDest);
    const firstSegment = rel.split(path.sep)[0];
    if (PROTECTED_ROOT_ENTRIES.has(firstSegment) || firstSegment.startsWith('.')) {
      throw new Error(`Canonical output directory aliases protected project path "${firstSegment}".`);
    }
  }

  return { destRoot, destExistedEmpty };
}

function walkRelativeFiles(baseDir) {
  const found = [];
  function walk(currDir) {
    const entries = fs.readdirSync(currDir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(currDir, entry.name);
      const st = fs.lstatSync(full);
      const rel = path.relative(baseDir, full).split(path.sep).join('/');
      if (st.isSymbolicLink()) {
        throw new Error(`Artifact contains forbidden symlink: ${rel}`);
      }
      if (entry.name.startsWith('.')) {
        throw new Error(`Artifact contains forbidden dotfile or hidden directory: ${rel}`);
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        found.push(rel);
      } else {
        throw new Error(`Artifact contains unsupported filesystem entry: ${rel}`);
      }
    }
  }
  walk(baseDir);
  return found.sort();
}

export function verifyStaticArtifact(artifactDir, options = {}) {
  const dir = path.resolve(artifactDir);
  const rootResolved = path.resolve(options.projectRoot || PROJECT_ROOT);
  assertDestinationNotSymlink(dir, rootResolved);
  let st;
  try {
    st = fs.lstatSync(dir);
  } catch (_err) {
    throw new Error(`Artifact directory does not exist: ${dir}`);
  }
  if (!st.isDirectory()) {
    throw new Error(`Artifact path is not a directory: ${dir}`);
  }

  const allowlisted = getAllowlistedFiles();
  const expectedAll = [...allowlisted, 'release-manifest.json'].sort();
  const actualAll = walkRelativeFiles(dir);

  const missing = expectedAll.filter((f) => !actualAll.includes(f));
  const extras = actualAll.filter((f) => !expectedAll.includes(f));
  if (missing.length > 0 || extras.length > 0) {
    throw new Error(
      `Artifact file-set mismatch. Missing: [${missing.join(', ')}]; Extra: [${extras.join(', ')}]`
    );
  }

  const manifestPath = path.join(dir, 'release-manifest.json');
  const manifestRaw = fs.readFileSync(manifestPath, 'utf8');
  let manifest;
  try {
    manifest = JSON.parse(manifestRaw);
  } catch (_err) {
    throw new Error('release-manifest.json is not valid JSON.');
  }

  if (manifest.track !== 'public-static-demo' || manifest.runtimeMode !== 'static-offline') {
    throw new Error('release-manifest.json has invalid track or runtimeMode.');
  }
  if (manifest.fileCount !== allowlisted.length || manifest.totalArtifactFiles !== expectedAll.length) {
    throw new Error('release-manifest.json file counts do not match allowlist.');
  }
  if (!Array.isArray(manifest.files) || manifest.files.length !== allowlisted.length) {
    throw new Error('release-manifest.json files array length mismatch.');
  }

  const manifestMap = new Map(manifest.files.map((entry) => [entry.path, entry]));
  for (const rel of allowlisted) {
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
    const text = buf.toString('utf8');
    for (const pat of FORBIDDEN_ARTIFACT_PATTERNS) {
      if (pat.test(text)) {
        throw new Error(`Artifact file ${rel} matched forbidden content pattern ${pat}`);
      }
    }
    if (options.forbiddenSentinel && text.includes(options.forbiddenSentinel)) {
      throw new Error(`Artifact file ${rel} leaked forbidden sentinel.`);
    }
  }

  // Verify index.html static-offline stamp, zero remote URLs, and inline CSP hash
  const indexHtml = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  if (!indexHtml.includes(RUNTIME_MODE_STATIC) || indexHtml.includes(RUNTIME_MODE_LOCAL)) {
    throw new Error('Packaged index.html must declare counterfactual-runtime-mode=static-offline.');
  }
  if (/https?:\/\//i.test(indexHtml)) {
    throw new Error('Packaged index.html contains a remote http(s) URL.');
  }
  const actualInlineHash = computeInlineScriptHash(indexHtml);
  if (manifest.inlineScriptSha256 !== actualInlineHash) {
    throw new Error('Manifest inlineScriptSha256 does not match packaged index.html.');
  }
  const expectedHeaders = getStaticSecurityHeaders(actualInlineHash);
  if (!manifest.securityHeaders || typeof manifest.securityHeaders !== 'object' || Array.isArray(manifest.securityHeaders)) {
    throw new Error('Manifest securityHeaders must be a plain object.');
  }
  const expectedKeys = Object.keys(expectedHeaders).sort();
  const actualKeys = Object.keys(manifest.securityHeaders).sort();
  if (
    expectedKeys.length !== actualKeys.length ||
    expectedKeys.some((k, idx) => k !== actualKeys[idx])
  ) {
    const missingKeys = expectedKeys.filter((k) => !actualKeys.includes(k));
    const extraKeys = actualKeys.filter((k) => !expectedKeys.includes(k));
    throw new Error(
      `Manifest securityHeaders keys mismatch. Missing: [${missingKeys.join(', ')}]; Extra: [${extraKeys.join(', ')}]`
    );
  }
  for (const key of expectedKeys) {
    if (manifest.securityHeaders[key] !== expectedHeaders[key]) {
      throw new Error(`Manifest securityHeaders.${key} does not match expected canonical value.`);
    }
  }

  // Verify manifest itself contains no absolute host paths
  for (const pat of FORBIDDEN_ARTIFACT_PATTERNS) {
    if (pat.test(manifestRaw)) {
      throw new Error(`release-manifest.json matched forbidden pattern ${pat}`);
    }
  }

  return {
    ok: true,
    version: manifest.version,
    track: manifest.track,
    runtimeMode: manifest.runtimeMode,
    fileCount: allowlisted.length,
    totalArtifactFiles: expectedAll.length,
    inlineScriptSha256: actualInlineHash,
    files: allowlisted
  };
}

export function buildStaticOffline(destArg, options = {}) {
  const projectRoot = path.resolve(options.projectRoot || PROJECT_ROOT);
  const { destRoot, destExistedEmpty } = validateOutputDestination(destArg, projectRoot);
  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  const allowlisted = getAllowlistedFiles();

  const destParent = path.dirname(destRoot);
  fs.mkdirSync(destParent, { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(destParent, '.cf-static-stage-'));

  let moved = false;
  try {
    const srcIndexHtml = normalizeLf(fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8'));
    const srcInlineHash = computeInlineScriptHash(srcIndexHtml);
    const fileEntries = [];

    for (const rel of allowlisted) {
      const src = path.join(projectRoot, rel);
      const dst = path.join(stageDir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });

      if (rel === 'index.html') {
        if (!srcIndexHtml.includes(RUNTIME_MODE_LOCAL)) {
          throw new Error('Source index.html is missing counterfactual-runtime-mode=local-server meta tag.');
        }
        const stamped = srcIndexHtml.replace(RUNTIME_MODE_LOCAL, RUNTIME_MODE_STATIC);
        if (computeInlineScriptHash(stamped) !== srcInlineHash) {
          throw new Error('Stamping static-offline mode altered inline script CSP hash.');
        }
        const buf = Buffer.from(stamped, 'utf8');
        fs.writeFileSync(dst, buf);
        fileEntries.push({ path: rel, bytes: buf.length, sha256: sha256Buffer(buf) });
      } else {
        const buf = fs.readFileSync(src);
        fs.writeFileSync(dst, buf);
        fileEntries.push({ path: rel, bytes: buf.length, sha256: sha256Buffer(buf) });
      }
    }

    const manifest = {
      schemaVersion: 1,
      name: pkg.name || 'counterfactual',
      version: pkg.version || '0.8.0-rc.1',
      track: 'public-static-demo',
      runtimeMode: 'static-offline',
      fileCount: allowlisted.length,
      totalArtifactFiles: allowlisted.length + 1,
      inlineScriptSha256: srcInlineHash,
      securityHeaders: getStaticSecurityHeaders(srcInlineHash),
      files: fileEntries
    };
    fs.writeFileSync(
      path.join(stageDir, 'release-manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
      'utf8'
    );

    // Self-verify staged artifact completely BEFORE atomic install
    verifyStaticArtifact(stageDir, { projectRoot });

    if (destExistedEmpty) {
      // Safe: rmdirSync ONLY succeeds if the directory is still strictly empty.
      fs.rmdirSync(destRoot);
    }
    fs.renameSync(stageDir, destRoot);
    moved = true;

    return {
      ok: true,
      outputDir: destRoot,
      version: manifest.version,
      track: manifest.track,
      runtimeMode: manifest.runtimeMode,
      fileCount: allowlisted.length,
      totalArtifactFiles: allowlisted.length + 1,
      manifestFile: 'release-manifest.json',
      inlineScriptSha256: srcInlineHash,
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
        process.stderr.write('Usage: node scripts/build-static-offline.mjs --verify <artifact-dir>\n');
        process.exit(1);
      }
      const verified = verifyStaticArtifact(args[1]);
      process.stdout.write(JSON.stringify(verified) + '\n');
    } else {
      if (!args[0]) {
        process.stderr.write('Usage: node scripts/build-static-offline.mjs <empty-or-new-output-dir>\n');
        process.stderr.write('   or: node scripts/build-static-offline.mjs --verify <artifact-dir>\n');
        process.exit(1);
      }
      const result = buildStaticOffline(args[0]);
      process.stdout.write(JSON.stringify(result) + '\n');
    }
  } catch (err) {
    process.stderr.write((err && err.message ? err.message : String(err)) + '\n');
    process.exit(1);
  }
}
