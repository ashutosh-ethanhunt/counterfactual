#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildStaticOffline, verifyStaticArtifact, PROJECT_ROOT } from './build-static-offline.mjs';

const require = createRequire(import.meta.url);
const { startLocalServer, STATIC_ALLOWLIST } = require('../server/http.js');
const { openWorkspaceStore } = require('../server/store.js');
const { createAuthService } = require('../server/auth.js');

const __filename = fileURLToPath(import.meta.url);
const FAST_SCRYPT = { N: 1024, r: 8, p: 1, keylen: 32, maxmem: 16 * 1024 * 1024 };

export function findChromeExecutable() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
    );
  } else if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
    );
  } else {
    for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
      const res = spawnSync('which', [bin], { encoding: 'utf8' });
      if (res.status === 0 && res.stdout && res.stdout.trim()) {
        candidates.push(res.stdout.trim());
      }
    }
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const st = fs.statSync(candidate);
      if (st.isFile()) return candidate;
    } catch (_err) {
      // keep searching
    }
  }
  return null;
}

export async function launchChrome(chromePath, userDataDir) {
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--metrics-recording-only',
    '--disable-default-apps',
    '--mute-audio',
    '--window-size=1440,900',
    '--allow-file-access-from-files',
    'about:blank'
  ];

  if (process.platform === 'linux' && process.env.CI === 'true') {
    args.push('--no-sandbox', '--disable-dev-shm-usage');
  }

  const proc = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderrBuf = '';
  let exited = false;
  const exitPromise = new Promise((resolve) => {
    proc.once('exit', () => {
      exited = true;
      resolve();
    });
  });

  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch (_e) {}
      reject(new Error(`Timed out waiting for Chrome DevTools port. stderr: ${stderrBuf.slice(-500)}`));
    }, 15000);

    const onData = (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        proc.stderr.off('data', onData);
        resolve(Number(m[1]));
      }
    };
    proc.stderr.on('data', onData);
    proc.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely (code=${code}, signal=${signal}). stderr: ${stderrBuf.slice(-500)}`));
    });
  });

  const versionRes = await fetch(`http://127.0.0.1:${port}/json/version`);
  const versionInfo = await versionRes.json();

  let closePromise = null;
  function close() {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      if (!exited) {
        try {
          proc.kill('SIGKILL');
        } catch (_err) {
          // already dead
        }
        await Promise.race([
          exitPromise,
          new Promise((resolve) => {
            const t = setTimeout(resolve, 2000);
            if (typeof t.unref === 'function') t.unref();
          })
        ]);
      }
    })();
    return closePromise;
  }

  return {
    proc,
    port,
    chromeVersion: versionInfo.Browser || 'unknown',
    close
  };
}

export class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error('CDP WebSocket open timeout')), 10000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', (ev) => {
        clearTimeout(timer);
        reject(new Error('CDP WebSocket error: ' + (ev && ev.message ? ev.message : 'connection failed')));
      });
      ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(String(ev.data));
        } catch (_err) {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method} failed: ${msg.error.message || JSON.stringify(msg.error)}`));
          } else {
            entry.resolve(msg.result);
          }
        } else if (msg.method && this.listeners.has(msg.method)) {
          for (const fn of this.listeners.get(msg.method)) {
            try {
              fn(msg.params);
            } catch (_e) {
              // keep listener loop safe
            }
          }
        }
      });
      ws.addEventListener('close', () => {
        for (const entry of this.pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(new Error('CDP WebSocket closed before response'));
        }
        this.pending.clear();
      });
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}, timeoutMs = 15000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP socket not open for ${method}`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout waiting for ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res && res.exceptionDetails) {
      const desc =
        (res.exceptionDetails.exception && res.exceptionDetails.exception.description) ||
        res.exceptionDetails.text ||
        'Evaluation exception';
      throw new Error(`Page eval error: ${desc}`);
    }
    return res && res.result ? res.result.value : undefined;
  }

  async waitFor(expression, timeoutMs = 10000, label = 'condition') {
    const deadline = Date.now() + timeoutMs;
    let lastVal;
    while (Date.now() < deadline) {
      lastVal = await this.eval(expression);
      if (lastVal) return lastVal;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label} (last=${JSON.stringify(lastVal)})`);
  }

  close() {
    try {
      if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
        this.ws.close();
      }
    } catch (_err) {
      // ignore
    }
  }
}

export async function openTab(port, initialUrl = 'about:blank') {
  let targetRes = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(initialUrl)}`, {
    method: 'PUT'
  });
  if (!targetRes.ok) {
    targetRes = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(initialUrl)}`);
  }
  if (!targetRes.ok) {
    throw new Error(`Failed to open Chrome tab: HTTP ${targetRes.status}`);
  }
  const target = await targetRes.json();
  const cdp = new CdpSession(target.webSocketDebuggerUrl);
  await cdp.connect();

  const state = {
    targetId: target.id,
    requests: [],
    failedRequests: [],
    exceptions: [],
    consoleErrors: []
  };

  cdp.on('Network.requestWillBeSent', (params) => {
    if (params && params.request && params.request.url) {
      state.requests.push({
        requestId: params.requestId,
        url: params.request.url,
        method: params.request.method
      });
    }
  });
  cdp.on('Network.responseReceived', (params) => {
    if (params && params.response && params.response.status >= 400) {
      state.failedRequests.push({
        url: params.response.url,
        status: params.response.status
      });
    }
  });
  cdp.on('Runtime.exceptionThrown', (params) => {
    const details = params && params.exceptionDetails ? params.exceptionDetails : {};
    const msg =
      (details.exception && details.exception.description) ||
      details.text ||
      'Uncaught runtime exception';
    state.exceptions.push(msg);
  });
  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (params && params.type === 'error') {
      const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      state.consoleErrors.push(text);
    }
  });

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');

  async function navigate(url) {
    state.requests.length = 0;
    state.failedRequests.length = 0;
    await cdp.send('Page.navigate', { url });
    await cdp.waitFor('document.readyState === "complete"', 10000, `readyState for ${url}`);
  }

  async function closeTab() {
    cdp.close();
    try {
      await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`);
    } catch (_err) {
      // ignore
    }
  }

  return { cdp, state, navigate, closeTab };
}

function isExternalRequest(url, allowedLocalOrigin) {
  if (!url) return false;
  if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('about:') || url.startsWith('file:')) {
    return false;
  }
  if (allowedLocalOrigin && url.startsWith(allowedLocalOrigin)) {
    return false;
  }
  return true;
}

async function startStaticDecoyServer(artifactDir) {
  const mimeByFile = new Map(Object.values(STATIC_ALLOWLIST).map((e) => [e.file, e.mime]));
  const manifest = JSON.parse(fs.readFileSync(path.join(artifactDir, 'release-manifest.json'), 'utf8'));
  let decoyApiHits = 0;

  const server = http.createServer((req, res) => {
    const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
    if (urlPath.startsWith('/api/v1/')) {
      decoyApiHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, service: 'counterfactual', apiVersion: 1, mode: 'local-authenticated' }));
      return;
    }
    let rel = urlPath.startsWith('/counterfactual/')
      ? urlPath.slice('/counterfactual/'.length)
      : urlPath.replace(/^\/+/, '');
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
  return {
    origin: `http://127.0.0.1:${port}`,
    getDecoyApiHits: () => decoyApiHits,
    close: () => new Promise((resolve) => {
      server.close(resolve);
      if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    })
  };
}

async function runStaticAndCasesSuite(chrome, staticDir) {
  const staticSrv = await startStaticDecoyServer(staticDir);
  const allExceptions = [];

  try {
    const tab = await openTab(chrome.port);
    try {
      await tab.navigate(`${staticSrv.origin}/`);
      await tab.cdp.waitFor('document.querySelectorAll("#nodes .node").length >= 4', 10000, 'canvas nodes rendered');
      // Small settle wait to confirm no delayed API probes happen
      await new Promise((r) => setTimeout(r, 350));

      const apiReqs = tab.state.requests.filter((r) => r.url.includes('/api/v1/'));
      const externalReqs = tab.state.requests.filter((r) => isExternalRequest(r.url, staticSrv.origin));
      assert.equal(staticSrv.getDecoyApiHits(), 0, 'Static offline build must never hit decoy /api/v1/health');
      assert.equal(apiReqs.length, 0, 'Static offline build must make 0 /api/v1/* requests');
      assert.equal(externalReqs.length, 0, `Static offline build must make 0 external requests: ${JSON.stringify(externalReqs)}`);

      const authClosed = await tab.cdp.eval(`(() => {
        const d = document.getElementById('auth-dialog');
        const c = document.getElementById('auth-controls');
        return Boolean(d && !d.open && c && c.classList.contains('hidden'));
      })()`);
      assert.equal(authClosed, true, '#auth-dialog must stay closed and #auth-controls hidden in static offline mode');

      // Themes: Oxford Mineral (light) & Obsidian Aurora (dark)
      const themeResult = await tab.cdp.eval(`(() => {
        const sel = document.getElementById('theme-select');
        sel.value = 'light';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        const lightTheme = document.documentElement.dataset.theme;
        sel.value = 'dark';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        const darkTheme = document.documentElement.dataset.theme;
        sel.value = 'light';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return { lightTheme, darkTheme };
      })()`);
      assert.equal(themeResult.lightTheme, 'light', 'Oxford Mineral light theme must apply');
      assert.equal(themeResult.darkTheme, 'dark', 'Obsidian Aurora dark theme must apply');

      // Horizontal overflow checks across 4 viewports
      const viewports = [
        { width: 1440, height: 900, mobile: false },
        { width: 1280, height: 680, mobile: false },
        { width: 390, height: 844, mobile: true },
        { width: 320, height: 568, mobile: true }
      ];
      const overflowPxByViewport = {};
      for (const vp of viewports) {
        await tab.cdp.send('Emulation.setDeviceMetricsOverride', {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: 1,
          mobile: vp.mobile
        });
        const overflowPx = await tab.cdp.eval(`new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => {
            resolve(Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
          }));
        })`);
        overflowPxByViewport[`${vp.width}x${vp.height}`] = overflowPx;
        assert.equal(overflowPx, 0, `Expected 0px horizontal overflow at ${vp.width}x${vp.height}, got ${overflowPx}px`);
      }
      await tab.cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false
      });

      // Rejected hostile import shows error without mutating model
      const hostileImportResult = await tab.cdp.eval(`(() => {
        const beforeNodes = document.querySelectorAll('#nodes .node').length;
        const beforeTitle = document.getElementById('project-title-text').textContent;
        const beforeLs = localStorage.getItem('counterfactual-model-v1');
        document.getElementById('import').click();
        const dlg = document.getElementById('import-dialog');
        const ta = document.getElementById('import-text');
        ta.value = '{"__proto__":{"polluted":true},"schemaVersion":1,"nodes":[]}';
        document.getElementById('import-validate').click();
        const errEl = document.getElementById('import-error');
        const errVisible = Boolean(errEl && !errEl.classList.contains('hidden') && errEl.textContent.trim().length > 0);
        const confirmDisabled = Boolean(document.getElementById('import-confirm').disabled);
        const polluted = ({}).polluted === true;
        document.getElementById('close-import-dialog').click();
        const afterNodes = document.querySelectorAll('#nodes .node').length;
        const afterTitle = document.getElementById('project-title-text').textContent;
        const afterLs = localStorage.getItem('counterfactual-model-v1');
        return {
          dialogOpened: Boolean(dlg),
          errVisible,
          confirmDisabled,
          polluted,
          unchanged: beforeNodes === afterNodes && beforeTitle === afterTitle && beforeLs === afterLs
        };
      })()`);
      assert.equal(hostileImportResult.errVisible, true, 'Hostile import must display validation error');
      assert.equal(hostileImportResult.confirmDisabled, true, 'Hostile import must keep replace button disabled');
      assert.equal(hostileImportResult.polluted, false, 'Prototype must remain unpolluted');
      assert.equal(hostileImportResult.unchanged, true, 'Hostile import must not mutate model');

      // Decision Brief stale state + #copilot-export-md valid Markdown export without network calls
      const reqCountBeforeBrief = tab.state.requests.length;
      const briefResult = await tab.cdp.eval(`(async () => {
        document.getElementById('open-copilot').click();
        const dlg = document.getElementById('copilot-dialog');
        const exportBtn = document.getElementById('copilot-export-md');
        if (!dlg || !dlg.open || !exportBtn) {
          return { opened: Boolean(dlg && dlg.open), exportBtnFound: Boolean(exportBtn) };
        }
        let capturedBlob = null;
        const origCreate = URL.createObjectURL.bind(URL);
        const origRevoke = URL.revokeObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
          capturedBlob = blob;
          return 'blob:captured-brief';
        };
        URL.revokeObjectURL = () => {};
        try {
          exportBtn.click();
        } finally {
          URL.createObjectURL = origCreate;
          URL.revokeObjectURL = origRevoke;
        }
        const mdText = capturedBlob ? await capturedBlob.text() : '';
        // Trigger stale state while dialog is open by switching active scenario
        const scenSel = document.getElementById('canvas-scenario');
        const origScen = scenSel.value;
        const altOpt = Array.from(scenSel.options).find((o) => o.value !== origScen);
        if (altOpt) {
          scenSel.value = altOpt.value;
          scenSel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const staleShown = Boolean(document.getElementById('copilot-stale-banner'));
        // Restore scenario and close dialog
        scenSel.value = origScen;
        scenSel.dispatchEvent(new Event('change', { bubbles: true }));
        document.getElementById('close-copilot-dialog').click();
        return {
          opened: true,
          exportBtnFound: true,
          mdLength: mdText.length,
          mdHasHeading: /^#\\s+/m.test(mdText),
          mdHasEvidenceRef: /\\[ev-\\d+\\]/.test(mdText),
          staleShown
        };
      })()`);
      assert.equal(briefResult.opened, true, 'Decision Brief dialog must open');
      assert.equal(briefResult.exportBtnFound, true, '#copilot-export-md button must exist inside Decision Brief');
      assert.ok(briefResult.mdLength > 100, `Exported Markdown must be non-empty (got ${briefResult.mdLength} chars)`);
      assert.equal(briefResult.mdHasHeading, true, 'Exported Markdown must include Markdown heading');
      assert.equal(briefResult.mdHasEvidenceRef, true, 'Exported Markdown must cite [ev-XX] evidence references');
      assert.equal(briefResult.staleShown, true, 'Decision Brief must show #copilot-stale-banner after workspace change');
      assert.equal(tab.state.requests.length, reqCountBeforeBrief, 'Decision Brief + Markdown export must make 0 network calls');

      // -----------------------------------------------------------------------
      // ALL 4 SYNTHETIC BUSINESS CASES END-TO-END
      // -----------------------------------------------------------------------
      // Case 1: Kaveri Home Retail
      const preCaseState = await tab.cdp.eval(`({
        title: document.getElementById('project-title-text').textContent,
        ls: localStorage.getItem('counterfactual-model-v1')
      })`);
      await tab.cdp.eval(`(() => {
        document.getElementById('open-learn').click();
        document.querySelector('[data-learn-start="case_1_retail_foundations"]').click();
      })()`);
      await tab.cdp.waitFor('!document.getElementById("learn-dock").classList.contains("hidden")', 5000, 'Case 1 dock visible');
      const case1Res = await tab.cdp.eval(`(() => {
        document.getElementById('learn-goto-target').click();
        document.getElementById('learn-check-action').click();
        const step1Progress = document.querySelector('#learn-dock .learn-progress-text')?.textContent || '';
        document.getElementById('learn-next').click();
        document.getElementById('learn-skip').click();
        const step2Progress = document.querySelector('#learn-dock .learn-progress-text')?.textContent || '';
        document.getElementById('learn-exit').click();
        const dockHidden = document.getElementById('learn-dock').classList.contains('hidden');
        const restoredTitle = document.getElementById('project-title-text').textContent;
        const restoredLs = localStorage.getItem('counterfactual-model-v1');
        return { step1Progress, step2Progress, dockHidden, restoredTitle, restoredLs };
      })()`);
      assert.ok(case1Res.step1Progress.includes('1/4 verified'), `Case 1 Step 1 expected 1/4 verified, got "${case1Res.step1Progress}"`);
      assert.ok(case1Res.step2Progress.includes('1/4 verified · 1 skipped'), `Case 1 Step 2 expected 1/4 verified · 1 skipped, got "${case1Res.step2Progress}"`);
      assert.equal(case1Res.dockHidden, true, 'Case 1 exit must hide dock');
      assert.equal(case1Res.restoredTitle, preCaseState.title, 'Case 1 exit must restore original workspace title');
      assert.equal(case1Res.restoredLs, preCaseState.ls, 'Case 1 exit must leave localStorage untouched');

      // Case 2: Narmada Mart Loyalty Coupon Confounding
      await tab.cdp.eval(`(() => {
        document.getElementById('open-learn').click();
        document.querySelector('[data-learn-start="case_2_loyalty_inference"]').click();
      })()`);
      await tab.cdp.waitFor('!document.getElementById("learn-dock").classList.contains("hidden")', 5000, 'Case 2 dock visible');
      const case2Res = await tab.cdp.eval(`(() => {
        document.getElementById('learn-goto-target').click();
        document.getElementById('emp-demo-confounded').click();
        const adjBox = document.querySelector('[data-emp-adj="confounder_z"]');
        if (adjBox && adjBox.checked) {
          adjBox.checked = false;
          adjBox.dispatchEvent(new Event('change', { bubbles: true }));
        }
        document.getElementById('emp-run').click();
        const naiveText = document.getElementById('emp-result').textContent || '';
        document.getElementById('learn-check-action').click();
        const s1Status = document.querySelector('#learn-dock .learn-step-title-wrap .dec-badge')?.textContent || '';

        // Step 2: submit WRONG choice 'b', verify fails honestly, then RIGHT choice 'a'
        document.getElementById('learn-next').click();
        const choiceB = document.querySelector('input[name="learn-choice"][value="b"]');
        choiceB.checked = true;
        document.getElementById('learn-submit-knowledge').click();
        const wrongBadge = document.querySelector('#learn-dock .learn-step-title-wrap .dec-badge')?.textContent || '';
        const wrongHasErr = Boolean(document.querySelector('#learn-feedback.learn-fb-error'));

        const choiceA = document.querySelector('input[name="learn-choice"][value="a"]');
        choiceA.checked = true;
        document.getElementById('learn-submit-knowledge').click();
        const rightBadge = document.querySelector('#learn-dock .learn-step-title-wrap .dec-badge')?.textContent || '';

        // Step 3: select confounder_z and re-run (+3), check Step 3
        document.getElementById('learn-next').click();
        const adjBox2 = document.querySelector('[data-emp-adj="confounder_z"]');
        adjBox2.checked = true;
        adjBox2.dispatchEvent(new Event('change', { bubbles: true }));
        document.getElementById('emp-run').click();
        const adjText = document.getElementById('emp-result').textContent || '';
        document.getElementById('learn-check-action').click();
        const s3Badge = document.querySelector('#learn-dock .learn-step-title-wrap .dec-badge')?.textContent || '';
        const progress = document.querySelector('#learn-dock .learn-progress-text')?.textContent || '';

        document.getElementById('learn-exit').click();
        return {
          naiveHasPlus7: /\\+?7(?:\\.0+)?/.test(naiveText),
          s1Status,
          wrongBadge,
          wrongHasErr,
          rightBadge,
          adjHasPlus3: /\\+?3(?:\\.0+)?/.test(adjText),
          s3Badge,
          progress,
          exited: document.getElementById('learn-dock').classList.contains('hidden')
        };
      })()`);
      assert.equal(case2Res.naiveHasPlus7, true, 'Case 2 unadjusted run must show +7 non-causal association');
      assert.equal(case2Res.s1Status, 'Verified', 'Case 2 Step 1 must verify');
      assert.notEqual(case2Res.wrongBadge, 'Verified', 'Case 2 Step 2 wrong choice b must fail honestly');
      assert.equal(case2Res.wrongHasErr, true, 'Case 2 Step 2 wrong choice b must show error feedback');
      assert.equal(case2Res.rightBadge, 'Verified', 'Case 2 Step 2 right choice a must verify');
      assert.equal(case2Res.adjHasPlus3, true, 'Case 2 adjusted run must recover +3 ATE');
      assert.equal(case2Res.s3Badge, 'Verified', 'Case 2 Step 3 must verify');
      assert.ok(case2Res.progress.includes('3/4 verified'), `Case 2 expected 3/4 verified, got "${case2Res.progress}"`);
      assert.equal(case2Res.exited, true, 'Case 2 must exit cleanly');

      // Case 3: Deccan Fresh Allocation
      await tab.cdp.eval(`(() => {
        document.getElementById('open-learn').click();
        document.querySelector('[data-learn-start="case_3_deccan_optimization"]').click();
      })()`);
      await tab.cdp.waitFor('!document.getElementById("learn-dock").classList.contains("hidden")', 5000, 'Case 3 dock visible');
      const case3Res = await tab.cdp.eval(`(() => {
        const dockTitle = document.querySelector('#learn-dock .learn-dock-case')?.textContent || '';
        const varListText = document.getElementById('variable-list')?.textContent || '';
        document.querySelector('[data-learn-goto="1"]').click();
        const numInput = document.getElementById('learn-num-input');
        numInput.value = '48';
        document.getElementById('learn-submit-knowledge').click();
        const wrongBadge = document.querySelector('#learn-dock .learn-step-title-wrap .dec-badge')?.textContent || '';
        const wrongHasErr = Boolean(document.querySelector('#learn-feedback.learn-fb-error'));

        document.getElementById('learn-num-input').value = '46';
        document.getElementById('learn-submit-knowledge').click();
        const rightBadge = document.querySelector('#learn-dock .learn-step-title-wrap .dec-badge')?.textContent || '';
        document.getElementById('learn-exit').click();
        return {
          seedLoaded: dockTitle.includes('Deccan Fresh') && varListText.includes('Trade promo spend') && varListText.includes('Gross margin'),
          wrongBadge,
          wrongHasErr,
          rightBadge,
          exited: document.getElementById('learn-dock').classList.contains('hidden')
        };
      })()`);
      assert.equal(case3Res.seedLoaded, true, 'Case 3 seed model must load');
      assert.notEqual(case3Res.wrongBadge, 'Verified', 'Case 3 wrong numeric 48 must fail honestly');
      assert.equal(case3Res.wrongHasErr, true, 'Case 3 wrong numeric 48 must show error feedback');
      assert.equal(case3Res.rightBadge, 'Verified', 'Case 3 right numeric 46 must verify');
      assert.equal(case3Res.exited, true, 'Case 3 must exit cleanly');

      // Case 4: Sahyadri Cloud Experiments
      await tab.cdp.eval(`(() => {
        document.getElementById('open-learn').click();
        document.querySelector('[data-learn-start="case_4_sahyadri_experiments"]').click();
      })()`);
      await tab.cdp.waitFor('!document.getElementById("learn-dock").classList.contains("hidden")', 5000, 'Case 4 dock visible');
      const case4Res = await tab.cdp.eval(`(() => {
        document.getElementById('learn-goto-target').click();
        document.getElementById('exp-compute-plan').click();
        const planText = document.getElementById('exp-plan-result').textContent || '';
        document.getElementById('learn-check-action').click();
        const s1Badge = document.querySelector('#learn-dock .learn-step-title-wrap .dec-badge')?.textContent || '';

        document.querySelector('[data-learn-goto="2"]').click();
        document.getElementById('learn-load-c4-srm').click();
        document.getElementById('exp-run-analysis').click();
        const analysisText = document.getElementById('exp-analysis-result').textContent || '';
        document.getElementById('learn-check-action').click();
        const s3Badge = document.querySelector('#learn-dock .learn-step-title-wrap .dec-badge')?.textContent || '';
        document.getElementById('learn-exit').click();
        return {
          planHas393: planText.includes('393'),
          s1Badge,
          analysisHasSrmBlock: /SRM|mismatch|blocked/i.test(analysisText),
          s3Badge,
          exited: document.getElementById('learn-dock').classList.contains('hidden')
        };
      })()`);
      assert.equal(case4Res.planHas393, true, 'Case 4 plan must compute 393/arm');
      assert.equal(case4Res.s1Badge, 'Verified', 'Case 4 Step 1 must verify');
      assert.equal(case4Res.analysisHasSrmBlock, true, 'Case 4 Step 3 SRM 300/200 must block rollout');
      assert.equal(case4Res.s3Badge, 'Verified', 'Case 4 Step 3 must verify');
      assert.equal(case4Res.exited, true, 'Case 4 must exit cleanly');

      // Subpath /counterfactual/ verification
      await tab.navigate(`${staticSrv.origin}/counterfactual/`);
      await tab.cdp.waitFor('document.querySelectorAll("#nodes .node").length >= 4', 10000, 'subpath canvas nodes');
      await new Promise((r) => setTimeout(r, 250));
      const subApiReqs = tab.state.requests.filter((r) => r.url.includes('/api/v1/'));
      const subExtReqs = tab.state.requests.filter((r) => isExternalRequest(r.url, staticSrv.origin));
      const subSvgOk = await tab.cdp.eval(`(() => {
        const img = document.querySelector('.brand-mark-light');
        return Boolean(img && img.complete && img.naturalWidth > 0);
      })()`);
      assert.equal(subApiReqs.length, 0, 'Subpath /counterfactual/ must make 0 /api/v1/* requests');
      assert.equal(subExtReqs.length, 0, 'Subpath /counterfactual/ must make 0 external requests');
      assert.equal(tab.state.failedRequests.length, 0, `Subpath had failed requests: ${JSON.stringify(tab.state.failedRequests)}`);
      assert.equal(subSvgOk, true, 'Subpath SVG brand mark must load');

      // file:// verification
      const fileUrl = pathToFileURL(path.join(staticDir, 'index.html')).href;
      await tab.navigate(fileUrl);
      await tab.cdp.waitFor('document.querySelectorAll("#nodes .node").length >= 4', 10000, 'file:// canvas nodes');
      await new Promise((r) => setTimeout(r, 250));
      const fileAuthClosed = await tab.cdp.eval('!document.getElementById("auth-dialog").open');
      const fileExtReqs = tab.state.requests.filter((r) => isExternalRequest(r.url, null));
      assert.equal(fileAuthClosed, true, 'file:// mode must keep #auth-dialog closed');
      assert.equal(fileExtReqs.length, 0, 'file:// mode must make 0 external requests');
      assert.equal(staticSrv.getDecoyApiHits(), 0, 'Decoy API must remain at 0 hits across all static tests');

      allExceptions.push(...tab.state.exceptions, ...tab.state.consoleErrors);

      return {
        staticChecks: {
          rootApiRequests: 0,
          decoyHealthHits: staticSrv.getDecoyApiHits(),
          externalRequests: 0,
          authDialogClosed: true,
          themesVerified: ['light', 'dark'],
          overflowPxByViewport,
          hostileImportRejectedWithoutMutation: true,
          decisionBriefStaleBannerVerified: true,
          decisionBriefMarkdownExportBytes: briefResult.mdLength,
          subpathVerified: true,
          fileProtocolVerified: true
        },
        allFourCases: {
          case1Kaveri: {
            step1Progress: case1Res.step1Progress,
            step2Progress: case1Res.step2Progress,
            restoredLocalStorageUntouched: true
          },
          case2Narmada: {
            naivePlus7Blocked: true,
            wrongChoiceRejected: true,
            rightChoiceVerified: true,
            adjustedPlus3Verified: true
          },
          case3DeccanFresh: {
            seedLoaded: true,
            wrongNumeric48Rejected: true,
            rightNumeric46Verified: true
          },
          case4Sahyadri: {
            plan393PerArmVerified: true,
            srm300vs200BlockedVerified: true
          }
        },
        exceptions: allExceptions
      };
    } finally {
      await tab.closeTab();
    }
  } finally {
    await staticSrv.close();
  }
}

async function apiLogin(baseUrl, username, password) {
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
  assert.equal(loginRes.status, 200, `API login for ${username} failed with ${loginRes.status}`);
  const setCookies = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [loginRes.headers.get('set-cookie') || ''];
  const sessCookie = setCookies.find((c) => c.startsWith('cf_session=')).split(';')[0];
  const body = await loginRes.json();
  return { cookie: sessCookie, csrf: body.csrfToken };
}

async function runAuthenticatedServerSuite(chrome, tmpRoot) {
  const dbPath = path.join(tmpRoot, 'e2e-auth.sqlite');
  const store = openWorkspaceStore({ dbPath });
  const auth = createAuthService(store, { scryptParams: FAST_SCRYPT });
  await auth.createAccount({ username: 'alice_e2e', displayName: 'Alice E2E', password: 'Alice-E2E-Password-123!' });
  await auth.createAccount({ username: 'bob_e2e', displayName: 'Bob E2E', password: 'Bob-E2E-Password-123!' });

  const started = await startLocalServer({
    host: '127.0.0.1',
    port: 0,
    store,
    auth,
    logger: () => {}
  });
  const baseUrl = started.url;
  const exceptions = [];

  try {
    const tab1 = await openTab(chrome.port);
    let tab2 = null;
    try {
      await tab1.navigate(`${baseUrl}/`);
      await tab1.cdp.waitFor('document.getElementById("auth-dialog")?.open === true', 10000, 'Tab 1 auth dialog open');

      // Alice login in Tab 1
      await tab1.cdp.eval(`(() => {
        document.getElementById('auth-username').value = 'alice_e2e';
        document.getElementById('auth-password').value = 'Alice-E2E-Password-123!';
        document.getElementById('auth-login-form').requestSubmit();
      })()`);
      await tab1.cdp.waitFor(
        '!document.getElementById("auth-dialog").open && document.getElementById("auth-user-label").textContent.includes("@alice_e2e")',
        10000,
        'Alice signed in on Tab 1'
      );

      // Alice creates a new server workspace
      await tab1.cdp.eval(`(() => {
        document.getElementById('workspace-new').click();
        document.getElementById('workspace-title-input').value = 'Alice E2E Workspace';
        document.getElementById('workspace-dialog-form').requestSubmit();
      })()`);
      await tab1.cdp.waitFor(
        'document.getElementById("save-state").textContent.includes("Rev 1") && document.getElementById("workspace-select").value !== "__local__"',
        10000,
        'Alice workspace created at Rev 1'
      );
      const aliceWsId = await tab1.cdp.eval('document.getElementById("workspace-select").value');
      assert.ok(aliceWsId && aliceWsId !== '__local__', 'Alice must have active server workspace ID');

      // Simulate 409 conflict: separate API client updates Alice workspace from Rev 1 -> Rev 2
      const aliceApi = await apiLogin(baseUrl, 'alice_e2e', 'Alice-E2E-Password-123!');
      const wsGetRes = await fetch(`${baseUrl}/api/v1/workspaces/${aliceWsId}`, {
        headers: { Cookie: aliceApi.cookie }
      });
      assert.equal(wsGetRes.status, 200);
      const wsPayload = await wsGetRes.json();
      const wsObj = wsPayload.workspace;
      const bumpedModel = structuredClone(wsObj.model);
      bumpedModel.meta.description = 'External concurrent update to trigger 409';
      const putRes = await fetch(`${baseUrl}/api/v1/workspaces/${aliceWsId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: aliceApi.cookie,
          'X-Counterfactual-CSRF': aliceApi.csrf
        },
        body: JSON.stringify({
          expectedRevision: wsObj.revision,
          title: wsObj.title,
          model: bumpedModel
        })
      });
      assert.equal(putRes.status, 200, 'Concurrent API PUT must succeed to advance revision to 2');

      // Now edit in Tab 1 (still on Rev 1) so autosave hits 409 Conflict
      await tab1.cdp.eval(`(() => {
        document.getElementById('open-scenarios').click();
        document.getElementById('add-scenario').click();
      })()`);
      await tab1.cdp.waitFor(
        '!document.getElementById("sync-banner").classList.contains("hidden") && document.getElementById("sync-title").textContent.includes("Revision conflict")',
        10000,
        '#sync-banner Revision conflict visible'
      );
      const conflictUi = await tab1.cdp.eval(`({
        bannerVisible: !document.getElementById('sync-banner').classList.contains('hidden'),
        title: document.getElementById('sync-title').textContent,
        reloadVisible: !document.getElementById('sync-reload').classList.contains('hidden'),
        saveCopyVisible: !document.getElementById('sync-save-copy').classList.contains('hidden')
      })`);
      assert.equal(conflictUi.bannerVisible, true, '#sync-banner must appear on 409 conflict');
      assert.equal(conflictUi.reloadVisible, true, '#sync-reload must be visible on 409 conflict');
      assert.equal(conflictUi.saveCopyVisible, true, '#sync-save-copy must be visible on 409 conflict');

      // Open Tab 2 on same origin -> inherits Alice's session
      tab2 = await openTab(chrome.port);
      await tab2.navigate(`${baseUrl}/`);
      await tab2.cdp.waitFor(
        '!document.getElementById("auth-dialog").open && document.getElementById("auth-user-label").textContent.includes("@alice_e2e")',
        10000,
        'Tab 2 authenticated as Alice'
      );

      // Sign out Alice in Tab 1 -> accept unsaved-conflict confirm dialog -> Tab 2 must wipe DOM/auth state
      let sawUnsavedConfirmDialog = false;
      tab1.cdp.on('Page.javascriptDialogOpening', () => {
        sawUnsavedConfirmDialog = true;
        tab1.cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      });
      await tab1.cdp.eval('document.getElementById("auth-signout").click()');
      await tab1.cdp.waitFor(
        'document.getElementById("auth-dialog").open && document.getElementById("auth-user-label").classList.contains("hidden")',
        10000,
        'Tab 1 signed out'
      );
      await tab2.cdp.waitFor(
        'document.getElementById("auth-user-label").classList.contains("hidden") && document.getElementById("auth-dialog").open',
        10000,
        'Tab 2 wiped on cross-tab signout'
      );
      const tab2HasAliceWs = await tab2.cdp.eval(`Array.from(document.getElementById('workspace-select').options).some((o) => o.value === ${JSON.stringify(aliceWsId)})`);
      assert.equal(tab2HasAliceWs, false, 'Tab 2 workspace list must not retain Alice workspace after cross-tab signout');

      // Bob logs in on Tab 1 -> sees 0 Alice workspaces and gets 404 on Alice workspace ID
      await tab1.cdp.eval(`(() => {
        document.getElementById('auth-username').value = 'bob_e2e';
        document.getElementById('auth-password').value = 'Bob-E2E-Password-123!';
        document.getElementById('auth-login-form').requestSubmit();
      })()`);
      await tab1.cdp.waitFor(
        '!document.getElementById("auth-dialog").open && document.getElementById("auth-user-label").textContent.includes("@bob_e2e")',
        10000,
        'Bob signed in on Tab 1'
      );
      const bobIsolation = await tab1.cdp.eval(`(async () => {
        const opts = Array.from(document.getElementById('workspace-select').options).map((o) => o.value);
        const res = await fetch('/api/v1/workspaces/' + encodeURIComponent(${JSON.stringify(aliceWsId)}));
        return {
          hasAliceWsInSelect: opts.includes(${JSON.stringify(aliceWsId)}),
          aliceIdStatusForBob: res.status
        };
      })()`);
      assert.equal(bobIsolation.hasAliceWsInSelect, false, 'Bob must see 0 Alice workspaces');
      assert.equal(bobIsolation.aliceIdStatusForBob, 404, 'Bob fetching Alice workspace ID must receive HTTP 404');

      exceptions.push(...tab1.state.exceptions, ...tab1.state.consoleErrors);
      if (tab2) exceptions.push(...tab2.state.exceptions, ...tab2.state.consoleErrors);

      return {
        authConflictCrossTabChecks: {
          aliceLoginAndCreateVerified: true,
          conflict409BannerVerified: true,
          conflictRecoveryActionsVisible: ['sync-reload', 'sync-save-copy'],
          crossTabSignOutWipedTab2: true,
          bobSeesZeroAliceWorkspaces: true,
          bobGetAliceWorkspaceStatus: bobIsolation.aliceIdStatusForBob
        },
        exceptions
      };
    } finally {
      if (tab2) await tab2.closeTab();
      await tab1.closeTab();
    }
  } finally {
    await started.close();
    store.close();
  }
}

export async function runBrowserE2E() {
  const chromePath = findChromeExecutable();
  if (!chromePath) {
    return { ok: false, skipped: true, reason: 'Chrome not found' };
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-e2e-browser-'));
  const userDataDir = path.join(tmpRoot, 'chrome-profile');
  const staticDir = path.join(tmpRoot, 'dist-static');
  fs.mkdirSync(userDataDir, { recursive: true });

  let chrome = null;
  try {
    buildStaticOffline(staticDir);
    verifyStaticArtifact(staticDir);

    chrome = await launchChrome(chromePath, userDataDir);
    const staticAndCases = await runStaticAndCasesSuite(chrome, staticDir);
    const authChecks = await runAuthenticatedServerSuite(chrome, tmpRoot);

    const allExceptions = [...staticAndCases.exceptions, ...authChecks.exceptions];
    assert.equal(allExceptions.length, 0, `Expected 0 console/runtime exceptions, got: ${JSON.stringify(allExceptions)}`);

    return {
      ok: true,
      chromeVersion: chrome.chromeVersion,
      staticChecks: staticAndCases.staticChecks,
      allFourCases: staticAndCases.allFourCases,
      authConflictCrossTabChecks: authChecks.authConflictCrossTabChecks,
      consoleExceptions: allExceptions.length
    };
  } finally {
    if (chrome) await chrome.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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
  runBrowserE2E()
    .then((report) => {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      if (!report.ok && !report.skipped) process.exit(1);
    })
    .catch((err) => {
      process.stderr.write((err && err.stack ? err.stack : String(err)) + '\n');
      process.exit(1);
    });
}
