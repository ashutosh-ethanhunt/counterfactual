'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const BUILD_SCRIPT = path.join(ROOT, 'scripts', 'build-static-offline.mjs');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-p8a-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

test('Phase 8A static builder produces exact 26+1 artifact, stamps static-offline mode, preserves CSP hash, and passes --verify', (t) => {
  const tmp = makeTempDir(t);
  const outDir = path.join(tmp, 'clean-static');

  const res = spawnSync(process.execPath, [BUILD_SCRIPT, outDir], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const info = JSON.parse(res.stdout);
  assert.equal(info.ok, true);
  assert.equal(info.fileCount, 26);
  assert.equal(info.totalArtifactFiles, 27);
  assert.equal(info.runtimeMode, 'static-offline');
  assert.equal(info.version, '0.8.0-rc.1');

  const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
  assert.match(html, /<meta name="counterfactual-runtime-mode" content="static-offline">/);
  assert.doesNotMatch(html, /<meta name="counterfactual-runtime-mode" content="local-server">/);

  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'release-manifest.json'), 'utf8'));
  assert.equal(manifest.track, 'public-static-demo');
  assert.equal(manifest.files.length, 26);
  assert.match(manifest.securityHeaders.contentSecurityPolicy, /connect-src 'none'/);
  assert.match(manifest.securityHeaders.contentSecurityPolicy, /frame-ancestors 'none'/);
  assert.ok(manifest.securityHeaders.contentSecurityPolicy.includes(manifest.inlineScriptSha256));

  // Verify empty pre-existing directory also works cleanly
  const emptyDir = path.join(tmp, 'preexisting-empty');
  fs.mkdirSync(emptyDir);
  const res2 = spawnSync(process.execPath, [BUILD_SCRIPT, emptyDir], { encoding: 'utf8' });
  assert.equal(res2.status, 0, res2.stderr);

  // CLI --verify passes on clean artifact
  const ver = spawnSync(process.execPath, [BUILD_SCRIPT, '--verify', outDir], { encoding: 'utf8' });
  assert.equal(ver.status, 0, ver.stderr);
  const verInfo = JSON.parse(ver.stdout);
  assert.equal(verInfo.ok, true);
  assert.equal(verInfo.fileCount, 26);
});

test('Phase 8A static builder rejects non-empty dirs without deleting stray files, rejects root/ancestors/protected subdirs/symlinks, and catches tampering', (t) => {
  const tmp = makeTempDir(t);

  // 1. Non-empty destination with stray file MUST fail AND preserve the stray file untouched
  const dirtyDir = path.join(tmp, 'dirty-out');
  fs.mkdirSync(dirtyDir);
  const strayFile = path.join(dirtyDir, 'keep-me.txt');
  fs.writeFileSync(strayFile, 'SENTINEL_KEEP_USER_FILE', 'utf8');
  const dirtyRes = spawnSync(process.execPath, [BUILD_SCRIPT, dirtyDir], { encoding: 'utf8' });
  assert.notEqual(dirtyRes.status, 0);
  assert.match(dirtyRes.stderr, /not empty/i);
  assert.equal(fs.readFileSync(strayFile, 'utf8'), 'SENTINEL_KEEP_USER_FILE');

  // 2. Project root, ancestor of project root, and protected subdirectories MUST fail
  for (const badPath of [ROOT, path.dirname(ROOT), path.join(ROOT, 'server'), path.join(ROOT, 'assets'), path.join(ROOT, 'docs')]) {
    const r = spawnSync(process.execPath, [BUILD_SCRIPT, badPath], { encoding: 'utf8' });
    assert.notEqual(r.status, 0, `Must reject ${badPath}`);
  }

  // 3. Symlink destination MUST fail
  const realTarget = path.join(tmp, 'real-empty');
  fs.mkdirSync(realTarget);
  const linkDest = path.join(tmp, 'symlink-out');
  fs.symlinkSync(realTarget, linkDest);
  const linkRes = spawnSync(process.execPath, [BUILD_SCRIPT, linkDest], { encoding: 'utf8' });
  assert.notEqual(linkRes.status, 0);
  assert.match(linkRes.stderr, /symlink/i);

  // 4. --verify rejects stray file, dotfile, and tampered file SHA-256
  const goodDir = path.join(tmp, 'good-then-tampered');
  assert.equal(spawnSync(process.execPath, [BUILD_SCRIPT, goodDir], { encoding: 'utf8' }).status, 0);

  fs.writeFileSync(path.join(goodDir, 'counterfactual.sqlite'), 'nope');
  const strayVer = spawnSync(process.execPath, [BUILD_SCRIPT, '--verify', goodDir], { encoding: 'utf8' });
  assert.notEqual(strayVer.status, 0);
  assert.match(strayVer.stderr, /Extra:.*counterfactual\.sqlite/);
  fs.unlinkSync(path.join(goodDir, 'counterfactual.sqlite'));

  fs.writeFileSync(path.join(goodDir, '.env'), 'SECRET=1');
  const dotVer = spawnSync(process.execPath, [BUILD_SCRIPT, '--verify', goodDir], { encoding: 'utf8' });
  assert.notEqual(dotVer.status, 0);
  assert.match(dotVer.stderr, /dotfile/i);
  fs.unlinkSync(path.join(goodDir, '.env'));

  fs.appendFileSync(path.join(goodDir, 'app.js'), '\n// tamper\n');
  const tamperVer = spawnSync(process.execPath, [BUILD_SCRIPT, '--verify', goodDir], { encoding: 'utf8' });
  assert.notEqual(tamperVer.status, 0);
  assert.match(tamperVer.stderr, /Byte size mismatch|SHA-256 mismatch/);
});

test('Phase 8A CI template and .gitignore stay scoped to Counterfactual with pinned SHAs, zero secrets, zero auto-deploy, and no invented npm ci/lint/tsc gates', () => {
  const ciYml = fs.readFileSync(path.join(ROOT, 'ci', 'github-actions-ci.yml'), 'utf8');
  assert.match(ciYml, /permissions:\s*\n\s+contents:\s*read/);
  assert.match(ciYml, /actions\/checkout@[0-9a-f]{40}/);
  assert.match(ciYml, /actions\/setup-node@[0-9a-f]{40}/);
  assert.match(ciYml, /actions\/upload-artifact@[0-9a-f]{40}/);
  assert.doesNotMatch(ciYml, /actions\/(?:checkout|setup-node|upload-artifact)@v\d+/);
  const checkoutCount = (ciYml.match(/uses:\s*actions\/checkout@[0-9a-f]{40}/g) || []).length;
  const persistFalseCount = (ciYml.match(/persist-credentials:\s*false/g) || []).length;
  assert.ok(checkoutCount >= 3, `Expected at least 3 pinned checkout steps, got ${checkoutCount}`);
  assert.equal(persistFalseCount, checkoutCount, 'Every checkout step must set persist-credentials: false');
  assert.match(ciYml, /verify-node-floor:/);
  assert.match(ciYml, /node-version:\s*'22\.13\.0'/);
  assert.match(ciYml, /browser-e2e:/);
  assert.match(ciYml, /node scripts\/e2e-browser\.mjs/);
  assert.match(ciYml, /node scripts\/run-tests\.mjs/);
  assert.match(ciYml, /node scripts\/release-check\.mjs/);
  assert.doesNotMatch(ciYml, /npm ci|eslint|tsc --noEmit|secrets\./);
  assert.doesNotMatch(ciYml, /git push|gh release|wrangler|vercel|netlify|firebase deploy/i);

  const gi = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  for (const pat of ['data/', 'backups/', 'dist-static/', '.orchestration/', '*.sqlite', '.env']) {
    assert.ok(gi.includes(pat), `.gitignore must exclude ${pat}`);
  }

  // Phase 8D: test runner retains a strict bounded timeout and explicit heap cap (no infinite hang)
  const runnerSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'run-tests.mjs'), 'utf8');
  const timeoutMatch = runnerSrc.match(/--test-timeout=(\d+)/);
  assert.ok(timeoutMatch, 'run-tests.mjs must retain a bounded --test-timeout default');
  const timeoutMs = Number(timeoutMatch[1]);
  assert.ok(timeoutMs >= 15000 && timeoutMs <= 60000, `Bounded runner timeout out of range: ${timeoutMs}ms`);
  assert.match(runnerSrc, /--max-old-space-size=512/);
});

test('Phase 8B C5 & C10 regressions: .gitattributes LF policy, Windows CRLF index.html hash determinism, and TAP parser', async (t) => {
  // C5a: .gitattributes enforces eol=lf for all required text asset extensions
  const gaPath = path.join(ROOT, '.gitattributes');
  assert.equal(fs.existsSync(gaPath), true, '.gitattributes must exist');
  const ga = fs.readFileSync(gaPath, 'utf8');
  assert.match(ga, /\* text=auto eol=lf/);
  for (const ext of ['.html', '.css', '.js', '.mjs', '.json', '.svg', '.md', '.yml']) {
    assert.ok(ga.includes(`*${ext} text eol=lf`), `.gitattributes must enforce eol=lf for ${ext}`);
  }

  // C5b: Windows CRLF checkout of index.html produces exact identical SHA-256 CSP hash and LF output
  const { buildStaticOffline, verifyStaticArtifact, getAllowlistedFiles } = await import('./build-static-offline.mjs');
  const tmp = makeTempDir(t);
  const crlfRoot = path.join(tmp, 'crlf-project');
  fs.mkdirSync(crlfRoot, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(crlfRoot, 'package.json'));
  for (const rel of getAllowlistedFiles()) {
    const src = path.join(ROOT, rel);
    const dst = path.join(crlfRoot, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (rel === 'index.html') {
      const lfHtml = fs.readFileSync(src, 'utf8').replace(/\r\n/g, '\n');
      const crlfHtml = lfHtml.replace(/\n/g, '\r\n');
      assert.ok(crlfHtml.includes('\r\n'), 'Fixture index.html must contain CRLF');
      fs.writeFileSync(dst, crlfHtml, 'utf8');
    } else {
      fs.copyFileSync(src, dst);
    }
  }

  const outCrlf = path.join(tmp, 'out-crlf');
  const builtCrlf = buildStaticOffline(outCrlf, { projectRoot: crlfRoot });
  assert.equal(
    builtCrlf.inlineScriptSha256,
    'sha256-bUzWHG61psHKNdrmp97yNAFOhiBMLlpwDAASWnXvQb0=',
    'CRLF index.html must yield the exact canonical LF inline script CSP hash'
  );
  const writtenHtml = fs.readFileSync(path.join(outCrlf, 'index.html'), 'utf8');
  assert.equal(writtenHtml.includes('\r\n'), false, 'Packaged index.html must normalize CRLF to LF');
  assert.equal(verifyStaticArtifact(outCrlf).ok, true);

  // C10: release-check.mjs parses TAP # pass / # fail instead of fragile dot counting
  const rcSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'release-check.mjs'), 'utf8');
  assert.match(rcSrc, /--test-reporter=tap/);
  assert.match(rcSrc, /# pass/);
  assert.match(rcSrc, /# fail/);
  assert.doesNotMatch(rcSrc, /dotCount/);
});

test('Ponytail #5/#6/#7: svgContentSecurityPolicy, exact securityHeaders equality, and custom projectRoot symlinked parent rejection', async (t) => {
  const {
    buildStaticOffline,
    verifyStaticArtifact,
    getStaticSecurityHeaders,
    getAllowlistedFiles
  } = await import('./build-static-offline.mjs');
  const tmp = makeTempDir(t);
  const outDir = path.join(tmp, 'static-sec');
  const built = buildStaticOffline(outDir);
  const expectedHeaders = getStaticSecurityHeaders(built.inlineScriptSha256);

  // #5: svgContentSecurityPolicy present in canonical headers and release-manifest.json
  assert.equal(expectedHeaders.svgContentSecurityPolicy, "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  const manifestPath = path.join(outDir, 'release-manifest.json');
  const origManifestText = fs.readFileSync(manifestPath, 'utf8');
  const origManifest = JSON.parse(origManifestText);
  assert.deepEqual(origManifest.securityHeaders, expectedHeaders);
  assert.equal(verifyStaticArtifact(outDir).ok, true);

  // #6a: weakened header value is rejected
  const weakened = structuredClone(origManifest);
  weakened.securityHeaders.xFrameOptions = 'SAMEORIGIN';
  fs.writeFileSync(manifestPath, JSON.stringify(weakened, null, 2) + '\n', 'utf8');
  assert.throws(() => verifyStaticArtifact(outDir), /securityHeaders\.xFrameOptions/);

  // #6b: weakened svgContentSecurityPolicy is rejected
  const weakSvg = structuredClone(origManifest);
  weakSvg.securityHeaders.svgContentSecurityPolicy = "default-src 'self'";
  fs.writeFileSync(manifestPath, JSON.stringify(weakSvg, null, 2) + '\n', 'utf8');
  assert.throws(() => verifyStaticArtifact(outDir), /securityHeaders\.svgContentSecurityPolicy/);

  // #6c: missing header key is rejected
  const missingKey = structuredClone(origManifest);
  delete missingKey.securityHeaders.svgContentSecurityPolicy;
  fs.writeFileSync(manifestPath, JSON.stringify(missingKey, null, 2) + '\n', 'utf8');
  assert.throws(() => verifyStaticArtifact(outDir), /Missing: \[svgContentSecurityPolicy\]/);

  // #6d: extra unexpected header key is rejected
  const extraKey = structuredClone(origManifest);
  extraKey.securityHeaders.xUnexpected = '1';
  fs.writeFileSync(manifestPath, JSON.stringify(extraKey, null, 2) + '\n', 'utf8');
  assert.throws(() => verifyStaticArtifact(outDir), /Extra: \[xUnexpected\]/);

  // Restore clean manifest and verify OK again
  fs.writeFileSync(manifestPath, origManifestText, 'utf8');
  assert.equal(verifyStaticArtifact(outDir).ok, true);

  // #7: custom projectRoot with symlinked parent component MUST be rejected
  const customRoot = path.join(tmp, 'custom-project');
  fs.mkdirSync(customRoot, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(customRoot, 'package.json'));
  for (const rel of getAllowlistedFiles()) {
    const dst = path.join(customRoot, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), dst);
  }
  const externalTarget = path.join(tmp, 'external-dir');
  fs.mkdirSync(externalTarget, { recursive: true });
  const symlinkedParentInsideCustomRoot = path.join(customRoot, 'linked-out');
  fs.symlinkSync(externalTarget, symlinkedParentInsideCustomRoot);
  assert.throws(
    () => buildStaticOffline(path.join(symlinkedParentInsideCustomRoot, 'nested-dist'), { projectRoot: customRoot }),
    /symlink/i
  );

  // Also reject deepest existing symlinked parent outside projectRoot
  const outsideLinkParent = path.join(tmp, 'outside-link-parent');
  fs.symlinkSync(externalTarget, outsideLinkParent);
  assert.throws(
    () => buildStaticOffline(path.join(outsideLinkParent, 'new-child', 'leaf')),
    /symlink/i
  );
});

test('P0 sanitized source export allowlists clean project files, excludes private/runtime artifacts, and verifies integrity & host-path hygiene', (t) => {
  const SOURCE_EXPORT_SCRIPT = path.join(ROOT, 'scripts', 'build-source-export.mjs');
  const tmp = makeTempDir(t);
  const exportDir = path.join(tmp, 'clean-source-export');

  const res = spawnSync(process.execPath, [SOURCE_EXPORT_SCRIPT, exportDir], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const info = JSON.parse(res.stdout);
  assert.equal(info.ok, true);
  assert.equal(info.track, 'sanitized-source-export');
  assert.equal(info.licenseStatus, 'owner-decision-required');
  assert.ok(info.fileCount >= 50, `Expected full clean source export, got ${info.fileCount}`);
  assert.equal(info.totalExportFiles, info.fileCount + 1);
  assert.match(info.manifestSha256, /^[0-9a-f]{64}$/);

  // Must include expected clean source/portfolio files
  for (const required of [
    'index.html',
    'styles.css',
    'package.json',
    '.gitignore',
    '.gitattributes',
    'README.md',
    'CONTEXT.md',
    'app.js',
    'server/http.js',
    'scripts/build-static-offline.mjs',
    'scripts/build-source-export.mjs',
    'ci/github-actions-ci.yml',
    'docs/release-checklist.md',
    'docs/static-hosting-headers.md',
    'assets/divergence-mark.svg'
  ]) {
    assert.ok(info.files.includes(required), `Source export must include ${required}`);
    assert.equal(fs.existsSync(path.join(exportDir, required)), true);
  }

  // Must strictly exclude private/internal/runtime entries
  const forbiddenChecks = [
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
    'GEMINI.md',
    'GEMINI_FINAL_FIX.md',
    'AGENTS.md',
    'RELEASE_ROADMAP.md'
  ];
  for (const bad of forbiddenChecks) {
    assert.equal(fs.existsSync(path.join(exportDir, bad)), false, `Source export must exclude ${bad}`);
  }

  const manifestRaw = fs.readFileSync(path.join(exportDir, 'source-export-manifest.json'), 'utf8');
  assert.equal(manifestRaw.includes('/' + 'Users/'), false, 'Manifest must not contain host user paths');

  // CLI --verify passes on clean export
  const ver = spawnSync(process.execPath, [SOURCE_EXPORT_SCRIPT, '--verify', exportDir], { encoding: 'utf8' });
  assert.equal(ver.status, 0, ver.stderr);
  const verInfo = JSON.parse(ver.stdout);
  assert.equal(verInfo.ok, true);
  assert.equal(verInfo.fileCount, info.fileCount);

  // Reject non-empty destination without deleting stray file
  const dirtyDir = path.join(tmp, 'dirty-source-out');
  fs.mkdirSync(dirtyDir);
  fs.writeFileSync(path.join(dirtyDir, 'preserve.txt'), 'KEEP', 'utf8');
  const dirtyRes = spawnSync(process.execPath, [SOURCE_EXPORT_SCRIPT, dirtyDir], { encoding: 'utf8' });
  assert.notEqual(dirtyRes.status, 0);
  assert.equal(fs.readFileSync(path.join(dirtyDir, 'preserve.txt'), 'utf8'), 'KEEP');

  // --verify catches injected forbidden file, tampered file, and host path leak
  fs.writeFileSync(path.join(exportDir, 'GEMINI.md'), '# leaked');
  assert.notEqual(spawnSync(process.execPath, [SOURCE_EXPORT_SCRIPT, '--verify', exportDir], { encoding: 'utf8' }).status, 0);
  fs.unlinkSync(path.join(exportDir, 'GEMINI.md'));

  const ctxPath = path.join(exportDir, 'CONTEXT.md');
  const origCtx = fs.readFileSync(ctxPath, 'utf8');
  fs.appendFileSync(ctxPath, '\n// tamper\n');
  assert.notEqual(spawnSync(process.execPath, [SOURCE_EXPORT_SCRIPT, '--verify', exportDir], { encoding: 'utf8' }).status, 0);
  fs.writeFileSync(ctxPath, origCtx, 'utf8');
});
