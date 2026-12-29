#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  buildStaticOffline,
  verifyStaticArtifact,
  computeInlineScriptHash,
  getStaticSecurityHeaders,
  PROJECT_ROOT
} from './build-static-offline.mjs';
import { buildSourceExport, verifySourceExport } from './build-source-export.mjs';

const require = createRequire(import.meta.url);
const { startLocalServer, STATIC_ALLOWLIST } = require('../server/http.js');
const { openWorkspaceStore } = require('../server/store.js');
const { createAuthService } = require('../server/auth.js');
const WorkspaceClient = require('../workspace-client.js');

const __filename = fileURLToPath(import.meta.url);
const FAST_SCRYPT = { N: 1024, r: 8, p: 1, keylen: 32, maxmem: 16 * 1024 * 1024 };

function checkRuntimeFloor() {
  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj < 22 || (maj === 22 && min < 13)) {
    throw new Error(`Unsupported Node.js version ${process.versions.node}; requires >= 22.13.0`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  const depCount = Object.keys(pkg.dependencies || {}).length;
  assert.equal(depCount, 0, 'External npm dependencies must remain 0');
  return { nodeVersion: process.versions.node, packageVersion: pkg.version, dependencies: depCount };
}

function runPortableSuite() {
  const env = { ...process.env };
  if (!env.NODE_OPTIONS || !env.NODE_OPTIONS.includes('--max-old-space-size')) {
    env.NODE_OPTIONS = ((env.NODE_OPTIONS || '') + ' --max-old-space-size=512').trim();
  }
  const res = spawnSync(
    process.execPath,
    [path.join(PROJECT_ROOT, 'scripts', 'run-tests.mjs'), '--test-reporter=tap'],
    { cwd: PROJECT_ROOT, env, encoding: 'utf8' }
  );
  if (res.status !== 0) {
    process.stderr.write(res.stdout || '');
    process.stderr.write(res.stderr || '');
    throw new Error(`Portable test suite failed with exit code ${res.status}`);
  }
  const stdout = res.stdout || '';
  const syntaxMatch = stdout.match(/Syntax check passed: (\d+)\/(\d+)/);
  const passMatch = stdout.match(/^# pass (\d+)$/m);
  const failMatch = stdout.match(/^# fail (\d+)$/m);
  if (!passMatch || !failMatch) {
    throw new Error('Could not parse TAP pass/fail counts from run-tests.mjs output.');
  }
  const passedTests = Number(passMatch[1]);
  const failedTests = Number(failMatch[1]);
  assert.equal(failedTests, 0, `Expected 0 failed tests, got ${failedTests}`);
  assert.ok(passedTests > 0, 'Expected at least 1 passing test');
  return {
    syntaxModules: syntaxMatch ? Number(syntaxMatch[1]) : null,
    passedTests,
    failedTests
  };
}

async function runStaticSmokeWithDecoyHealth(artifactDir) {
  const mimeByFile = new Map(Object.values(STATIC_ALLOWLIST).map((e) => [e.file, e.mime]));
  const manifest = JSON.parse(fs.readFileSync(path.join(artifactDir, 'release-manifest.json'), 'utf8'));

  const server = http.createServer((req, res) => {
    const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
    if (urlPath === '/api/v1/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, service: 'counterfactual', apiVersion: 1, mode: 'local-authenticated' }));
      return;
    }
    // Serve both root `/` and subdirectory `/counterfactual/`
    let rel = urlPath.startsWith('/counterfactual/') ? urlPath.slice('/counterfactual/'.length) : urlPath.replace(/^\/+/, '');
    if (!rel) rel = 'index.html';
    const full = path.join(artifactDir, rel);
    if (!full.startsWith(artifactDir + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const contentType = mimeByFile.get(rel) || 'application/json; charset=utf-8';
    const cspHeader = contentType === 'image/svg+xml'
      ? manifest.securityHeaders.svgContentSecurityPolicy
      : manifest.securityHeaders.contentSecurityPolicy;
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Security-Policy': cspHeader,
      'X-Content-Type-Options': manifest.securityHeaders.xContentTypeOptions,
      'X-Frame-Options': manifest.securityHeaders.xFrameOptions,
      'Referrer-Policy': manifest.securityHeaders.referrerPolicy,
      'Cross-Origin-Resource-Policy': manifest.securityHeaders.crossOriginResourcePolicy,
      'Permissions-Policy': manifest.securityHeaders.permissionsPolicy
    });
    res.end(fs.readFileSync(full));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const rootRes = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(rootRes.status, 200);
    const rootHtml = await rootRes.text();
    assert.match(rootHtml, /name="counterfactual-runtime-mode" content="static-offline"/);

    const subRes = await fetch(`http://127.0.0.1:${port}/counterfactual/`);
    assert.equal(subRes.status, 200);
    const subAsset = await fetch(`http://127.0.0.1:${port}/counterfactual/assets/divergence-mark-oxford-mineral.svg`);
    assert.equal(subAsset.status, 200);
    assert.equal(rootRes.headers.get('content-security-policy'), manifest.securityHeaders.contentSecurityPolicy);
    assert.equal(rootRes.headers.get('x-content-type-options'), manifest.securityHeaders.xContentTypeOptions);
    assert.equal(rootRes.headers.get('x-frame-options'), manifest.securityHeaders.xFrameOptions);
    assert.equal(rootRes.headers.get('referrer-policy'), manifest.securityHeaders.referrerPolicy);
    assert.equal(rootRes.headers.get('cross-origin-resource-policy'), manifest.securityHeaders.crossOriginResourcePolicy);
    assert.equal(rootRes.headers.get('permissions-policy'), manifest.securityHeaders.permissionsPolicy);
    assert.equal(subAsset.headers.get('content-security-policy'), manifest.securityHeaders.svgContentSecurityPolicy);
    assert.equal(subAsset.headers.get('x-content-type-options'), manifest.securityHeaders.xContentTypeOptions);
    assert.equal(subAsset.headers.get('x-frame-options'), manifest.securityHeaders.xFrameOptions);
    assert.equal(subAsset.headers.get('referrer-policy'), manifest.securityHeaders.referrerPolicy);
    assert.equal(subAsset.headers.get('cross-origin-resource-policy'), manifest.securityHeaders.crossOriginResourcePolicy);
    assert.equal(subAsset.headers.get('permissions-policy'), manifest.securityHeaders.permissionsPolicy);

    // Confirm WorkspaceClient refuses to probe even on 127.0.0.1 or public HTTPS when stamped static-offline
    const fakeStaticDoc = {
      querySelector: () => ({ getAttribute: () => 'static-offline' })
    };
    assert.equal(WorkspaceClient.canProbeServer({ protocol: 'http:', hostname: '127.0.0.1' }, fakeStaticDoc), false);
    assert.equal(WorkspaceClient.canProbeServer({ protocol: 'https:', hostname: 'portfolio.example.org' }, fakeStaticDoc), false);
    assert.equal(WorkspaceClient.canProbeServer({ protocol: 'https:', hostname: 'portfolio.example.org' }, null), false);

    return {
      rootServedOk: true,
      subpathServedOk: true,
      decoyHealthIgnoredInStaticMode: true,
      cspVerified: rootRes.headers.get('content-security-policy') === manifest.securityHeaders.contentSecurityPolicy
    };
  } finally {
    if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function runAuthenticatedServerSmoke(tmpRoot) {
  const dbPath = path.join(tmpRoot, 'smoke.sqlite');
  const backupPath = path.join(tmpRoot, 'smoke-backup.sqlite');
  const store = openWorkspaceStore({ dbPath });
  const auth = createAuthService(store, { scryptParams: FAST_SCRYPT });

  const alice = await auth.createAccount({ username: 'alice_rc', displayName: 'Alice RC', password: 'Alice-RC-Password-123!' });
  const bob = await auth.createAccount({ username: 'bob_rc', displayName: 'Bob RC', password: 'Bob-RC-Password-123!' });
  const aliceWs = store.createWorkspace(alice.id, { title: 'Alice Smoke Model', fromSeed: true }).workspace;

  const started = await startLocalServer({
    host: '127.0.0.1',
    port: 0,
    store,
    auth,
    logger: () => {}
  });
  const baseUrl = started.url;

  try {
    // Reject non-loopback bind attempt
    await assert.rejects(() => startLocalServer({ host: '0.0.0.0', port: 0, store, auth, logger: () => {} }), /127\.0\.0\.1/);

    const srcIndexHtml = fs.readFileSync(path.join(PROJECT_ROOT, 'index.html'), 'utf8');
    const inlineHash = computeInlineScriptHash(srcIndexHtml);
    const canonicalStaticHeaders = getStaticSecurityHeaders(inlineHash);
    const expectedServerHtmlCsp = canonicalStaticHeaders.contentSecurityPolicy.replace("connect-src 'none'", "connect-src 'self'");

    function assertBaseHeaders(res, label) {
      assert.equal(res.headers.get('x-content-type-options'), canonicalStaticHeaders.xContentTypeOptions, `${label} X-Content-Type-Options`);
      assert.equal(res.headers.get('x-frame-options'), canonicalStaticHeaders.xFrameOptions, `${label} X-Frame-Options`);
      assert.equal(res.headers.get('referrer-policy'), canonicalStaticHeaders.referrerPolicy, `${label} Referrer-Policy`);
      assert.equal(res.headers.get('cross-origin-resource-policy'), canonicalStaticHeaders.crossOriginResourcePolicy, `${label} Cross-Origin-Resource-Policy`);
      assert.equal(res.headers.get('permissions-policy'), canonicalStaticHeaders.permissionsPolicy, `${label} Permissions-Policy`);
    }

    const indexRes = await fetch(`${baseUrl}/`);
    assert.equal(indexRes.status, 200);
    assertBaseHeaders(indexRes, 'HTML');
    assert.equal(indexRes.headers.get('content-security-policy'), expectedServerHtmlCsp, 'HTML CSP');
    assert.equal(indexRes.headers.get('cache-control'), 'no-cache', 'HTML Cache-Control');
    assert.equal(indexRes.headers.get('content-type'), 'text/html; charset=utf-8', 'HTML Content-Type');

    const svgRes = await fetch(`${baseUrl}/assets/divergence-mark.svg`);
    assert.equal(svgRes.status, 200);
    assertBaseHeaders(svgRes, 'SVG');
    assert.equal(svgRes.headers.get('content-security-policy'), canonicalStaticHeaders.svgContentSecurityPolicy, 'SVG CSP');
    assert.equal(svgRes.headers.get('cache-control'), 'no-cache', 'SVG Cache-Control');
    assert.equal(svgRes.headers.get('content-type'), 'image/svg+xml', 'SVG Content-Type');

    const healthRes = await fetch(`${baseUrl}/api/v1/health`);
    assert.equal(healthRes.status, 200);
    assertBaseHeaders(healthRes, 'API');
    assert.equal(healthRes.headers.get('cache-control'), 'no-store', 'API Cache-Control');
    assert.equal(healthRes.headers.get('pragma'), 'no-cache', 'API Pragma');
    assert.equal(healthRes.headers.get('content-type'), 'application/json; charset=utf-8', 'API Content-Type');
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'local-authenticated');

    // Authenticate Alice and Bob separately
    async function loginUser(username, password) {
      const csrfRes = await fetch(`${baseUrl}/api/v1/csrf`);
      const csrfBody = await csrfRes.json();
      const preCookie = (csrfRes.headers.get('set-cookie') || '').split(';')[0];
      const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: preCookie,
          'X-Counterfactual-CSRF': csrfBody.csrfToken
        },
        body: JSON.stringify({ username, password })
      });
      assert.equal(loginRes.status, 200);
      const setCookies = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [loginRes.headers.get('set-cookie') || ''];
      const sessCookie = setCookies.find((c) => c.startsWith('cf_session=')).split(';')[0];
      const body = await loginRes.json();
      return { cookie: sessCookie, csrf: body.csrfToken };
    }

    const aliceSess = await loginUser('alice_rc', 'Alice-RC-Password-123!');
    const bobSess = await loginUser('bob_rc', 'Bob-RC-Password-123!');

    // Alice can read her own workspace; Bob gets indistinguishable 404
    const aliceGet = await fetch(`${baseUrl}/api/v1/workspaces/${aliceWs.id}`, {
      headers: { Cookie: aliceSess.cookie }
    });
    assert.equal(aliceGet.status, 200);

    const bobGet = await fetch(`${baseUrl}/api/v1/workspaces/${aliceWs.id}`, {
      headers: { Cookie: bobSess.cookie }
    });
    assert.equal(bobGet.status, 404);

    // Online WAL-safe backup + integrity verification
    const bak = store.backupTo(backupPath);
    assert.equal(bak.integrityOk, true);
    assert.equal(bak.foreignKeyOk, true);
    assert.equal(fs.existsSync(backupPath), true);

    // Revoke all sessions -> Alice's existing session is immediately rejected (401)
    const revoked = auth.revokeAllSessions();
    assert.ok(revoked >= 2);
    const aliceAfterRevoke = await fetch(`${baseUrl}/api/v1/workspaces/${aliceWs.id}`, {
      headers: { Cookie: aliceSess.cookie }
    });
    assert.equal(aliceAfterRevoke.status, 401);

    return {
      loopbackBindOnlyVerified: true,
      securityHeadersVerified: true,
      ownerIsolation404Verified: true,
      backupIntegrityVerified: true,
      revokeAllSessionsVerified: true
    };
  } finally {
    await started.close();
    store.close();
  }
}

function checkCiTemplate() {
  const ciPath = path.join(PROJECT_ROOT, 'ci', 'github-actions-ci.yml');
  const yml = fs.readFileSync(ciPath, 'utf8');
  assert.match(yml, /permissions:\s*\n\s+contents:\s*read/);
  assert.match(yml, /actions\/checkout@[0-9a-f]{40}/);
  assert.match(yml, /actions\/setup-node@[0-9a-f]{40}/);
  assert.match(yml, /actions\/upload-artifact@[0-9a-f]{40}/);
  assert.doesNotMatch(yml, /actions\/(?:checkout|setup-node|upload-artifact)@v\d+/);
  const checkoutCount = (yml.match(/uses:\s*actions\/checkout@[0-9a-f]{40}/g) || []).length;
  const persistFalseCount = (yml.match(/persist-credentials:\s*false/g) || []).length;
  assert.ok(checkoutCount >= 3, `Expected at least 3 pinned checkout steps, got ${checkoutCount}`);
  assert.equal(persistFalseCount, checkoutCount, 'Every checkout step must set persist-credentials: false');
  assert.match(yml, /verify-node-floor:/);
  assert.match(yml, /node-version:\s*'22\.13\.0'/);
  assert.match(yml, /browser-e2e:/);
  assert.match(yml, /node scripts\/e2e-browser\.mjs/);
  assert.doesNotMatch(yml, /npm ci|eslint|tsc --noEmit|secrets\./);
  assert.doesNotMatch(yml, /git push|gh release|wrangler|vercel|netlify|firebase deploy/i);
  return { ciTemplateValid: true, pinnedActionShas: true, remoteRunnersPendingDedicatedRepo: false };
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-release-check-'));
  try {
    const runtime = checkRuntimeFloor();
    const suite = runPortableSuite();
    const staticDir = path.join(tmpRoot, 'dist-static');
    const built = buildStaticOffline(staticDir);
    const verified = verifyStaticArtifact(staticDir);
    const sourceExportDir = path.join(tmpRoot, 'dist-source-export');
    const builtExport = buildSourceExport(sourceExportDir);
    const verifiedExport = verifySourceExport(sourceExportDir);
    const staticSmoke = await runStaticSmokeWithDecoyHealth(staticDir);
    const serverSmoke = await runAuthenticatedServerSmoke(tmpRoot);
    const ci = checkCiTemplate();

    const report = {
      ok: true,
      runtime,
      suite,
      staticArtifact: {
        version: verified.version,
        track: verified.track,
        runtimeMode: verified.runtimeMode,
        fileCount: verified.fileCount,
        totalArtifactFiles: verified.totalArtifactFiles,
        inlineScriptSha256: built.inlineScriptSha256
      },
      sourceExport: {
        version: verifiedExport.version,
        track: verifiedExport.track,
        licenseStatus: verifiedExport.licenseStatus,
        fileCount: verifiedExport.fileCount,
        totalExportFiles: verifiedExport.totalExportFiles,
        manifestSha256: builtExport.manifestSha256
      },
      staticSmoke,
      serverSmoke,
      ci
    };
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

main().catch((err) => {
  process.stderr.write((err && err.stack ? err.stack : String(err)) + '\n');
  process.exit(1);
});
