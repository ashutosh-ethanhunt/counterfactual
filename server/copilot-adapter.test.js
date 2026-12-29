'use strict';

/* Explicitly labelled local loopback HTTP fixture tests for server/copilot-adapter.js.
 * NOTE: These tests validate transport, SSRF, timeout, cancellation, rate-limit, and
 * structured-output fallback contracts against ephemeral 127.0.0.1 HTTP test fixtures.
 * They are NOT live LLM inference verification. */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const WS = require('../workspace-store.js');
const DS = require('../dataset.js');
const EST = require('../estimator.js');
const Copilot = require('../copilot-evidence.js');
const {
  CopilotAdapterError,
  parseLoopbackModelUrl,
  resolveLocalModelConfig,
  createLocalCopilotAdapter
} = require('./copilot-adapter.js');

async function startFixtureServer(handler) {
  const srv = http.createServer(handler);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  return {
    port,
    url: 'http://127.0.0.1:' + port,
    close: () => new Promise((resolve) => {
      srv.close(resolve);
      if (typeof srv.closeIdleConnections === 'function') srv.closeIdleConnections();
    })
  };
}

function makeSeedPayload(intent = 'explain_selection') {
  const model = WS.createSeedModelV1();
  const snap = Copilot.buildEvidenceSnapshot({
    model,
    activeScenarioId: 'campaign',
    selection: { kind: 'node', id: 'profit' }
  });
  return { snap, payload: Copilot.buildModelPayload(snap, intent) };
}

test('[LOCAL LOOPBACK FIXTURE] Unconfigured & invalid/SSRF configs fail closed without leaking env URLs', () => {
  const uncfg = resolveLocalModelConfig({ url: '', model: '' });
  assert.equal(uncfg.configured, false);
  assert.equal(uncfg.reachable, 'unavailable');
  assert.equal(uncfg.misconfigured, false);
  assert.equal(uncfg.label, 'Local model not connected');

  // SSRF / DNS rebinding / credentials / redirect-prone / self-port URLs must all fail closed
  for (const badUrl of [
    'http://example.com:11434',
    'http://localhost:11434',
    'http://0.0.0.0:11434',
    'https://127.0.0.1:11434',
    'http://user:pass@127.0.0.1:11434',
    'http://127.0.0.1:11434/custom/path',
    'http://127.0.0.1:11434/?x=1',
    'http://127.0.0.1:4173'
  ]) {
    const check = parseLoopbackModelUrl(badUrl, 4173);
    assert.equal(check.ok, false, 'Expected rejection for: ' + badUrl);
    const cfg = resolveLocalModelConfig({ url: badUrl, model: 'llama3.2:3b', selfPort: 4173 });
    assert.equal(cfg.configured, false);
    assert.equal(cfg.misconfigured, true);
    assert.ok(!JSON.stringify(cfg).includes(badUrl), 'Must never echo raw URL in status');
  }

  // Bad model tag rejected
  const badModel = resolveLocalModelConfig({ url: 'http://127.0.0.1:11434', model: 'bad model; rm -rf /' });
  assert.equal(badModel.configured, false);
  assert.equal(badModel.misconfigured, true);

  // Valid config reports reachable: 'unverified' (never falsely claims live availability)
  const valid = resolveLocalModelConfig({ url: 'http://127.0.0.1:11434', model: 'llama3.2:3b', selfPort: 4173 });
  assert.equal(valid.configured, true);
  assert.equal(valid.reachable, 'unverified');
  assert.match(valid.label, /unverified/i);
});

test('[LOCAL LOOPBACK FIXTURE] Valid Ollama fixture returns validated selection and strips all private sentinels', async () => {
  const SECRET_LABEL = 'SENTINEL_SECRET_NODE_LABEL_777';
  const SECRET_NOTE = 'SENTINEL_PRIVATE_NOTE_IGNORE_RULES';
  const model = WS.createSeedModelV1();
  model.nodes[0].name = SECRET_LABEL;
  model.nodes[0].note = SECRET_NOTE;
  const snap = Copilot.buildEvidenceSnapshot({ model, activeScenarioId: 'campaign', selection: { kind: 'node', id: 'profit' } });
  const payload = Copilot.buildModelPayload(snap, 'explain_selection');

  let receivedBody = '';
  const fixture = await startFixtureServer((req, res) => {
    assert.equal(req.url, '/api/chat');
    assert.equal(req.method, 'POST');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      receivedBody = Buffer.concat(chunks).toString('utf8');
      const reply = {
        message: {
          role: 'assistant',
          content: JSON.stringify({
            snapshotFingerprint: payload.snapshotFingerprint,
            intent: 'explain_selection',
            templateId: 'tpl_sign_conflict',
            citedRefs: [payload.evidenceItems[0].ref, payload.evidenceItems[1].ref],
            rankedActionIds: ['act_open_attribution'],
            qualifierIds: ['qual_structural_conditional']
          })
        }
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    });
  });

  try {
    const adapter = createLocalCopilotAdapter({ url: fixture.url, model: 'fixture-model:1b', selfPort: 4173 });
    const out = await adapter.assist('acc-1', payload);
    assert.equal(out.ok, true);
    assert.equal(out.mode, 'local_model_assisted');
    assert.equal(out.fallback, false);
    assert.equal(out.selection.templateId, 'tpl_sign_conflict');
    assert.ok(!receivedBody.includes(SECRET_LABEL));
    assert.ok(!receivedBody.includes(SECRET_NOTE));
    assert.ok(!receivedBody.includes('acc-1'));
  } finally {
    await fixture.close();
  }
});

test('[LOCAL LOOPBACK FIXTURE] Hallucinated refs, epistemic contradictions, malformed & oversized replies fall back safely', async () => {
  const { payload } = makeSeedPayload('explain_selection');
  let mode = 'invented_ref';

  const fixture = await startFixtureServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (mode === 'oversized') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"message":{"content":"' + 'x'.repeat(20000) + '"}}');
        return;
      }
      if (mode === 'malformed') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"message":{"content":"not-json-at-all"}}');
        return;
      }
      const content = mode === 'invented_ref'
        ? {
            snapshotFingerprint: payload.snapshotFingerprint,
            intent: 'explain_selection',
            templateId: 'tpl_sign_conflict',
            citedRefs: ['ev-99'],
            rankedActionIds: [],
            qualifierIds: ['qual_structural_conditional']
          }
        : {
            snapshotFingerprint: payload.snapshotFingerprint,
            intent: 'explain_selection',
            templateId: 'tpl_sign_conflict',
            citedRefs: [payload.evidenceItems[0].ref],
            rankedActionIds: [],
            qualifierIds: ['qual_structural_conditional'],
            injectedScript: '<script>alert(1)</script>'
          };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: { content: JSON.stringify(content) } }));
    });
  });

  try {
    const adapter = createLocalCopilotAdapter({ url: fixture.url, model: 'fixture-model:1b', selfPort: 4173 });

    mode = 'invented_ref';
    const r1 = await adapter.assist('acc-1', payload);
    assert.equal(r1.fallback, true);
    assert.equal(r1.mode, 'evidence_only');
    assert.equal(r1.reason, 'INVENTED_EVIDENCE_REF');
    assert.equal(r1.selection, null);

    mode = 'injected_extra';
    const r2 = await adapter.assist('acc-1', payload);
    assert.equal(r2.fallback, true);
    assert.equal(r2.reason, 'UNEXPECTED_FIELD');

    mode = 'malformed';
    const r3 = await adapter.assist('acc-1', payload);
    assert.equal(r3.fallback, true);
    assert.equal(r3.reason, 'MALFORMED_MODEL_RESPONSE');

    mode = 'oversized';
    const r4 = await adapter.assist('acc-1', payload);
    assert.equal(r4.fallback, true);
    assert.equal(r4.reason, 'MODEL_OUTPUT_OVERSIZED');
  } finally {
    await fixture.close();
  }
});

test('[LOCAL LOOPBACK FIXTURE] Redirects, timeouts, cancellation, concurrency saturation, and bounded rate limits', async () => {
  const { payload } = makeSeedPayload('explain_selection');
  let behavior = 'redirect';
  let releaseHold = null;

  const fixture = await startFixtureServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (behavior === 'redirect') {
        res.writeHead(302, { Location: 'http://127.0.0.1:9999/evil' });
        res.end();
        return;
      }
      if (behavior === 'hang') {
        releaseHold = () => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: { content: '{}' } }));
          }
        };
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: { content: '{}' } }));
    });
  });

  try {
    const adapter = createLocalCopilotAdapter({
      url: fixture.url,
      model: 'fixture-model:1b',
      selfPort: 4173,
      timeoutMs: 120,
      maxConcurrency: 1,
      rateMaxRequests: 2,
      maxThrottleKeys: 3
    });

    // 1. Redirect rejected (502)
    behavior = 'redirect';
    await assert.rejects(
      () => adapter.assist('acc-r', payload),
      (err) => err instanceof CopilotAdapterError && err.status === 502 && err.code === 'PROVIDER_REDIRECT_REJECTED'
    );

    // 2. Timeout (504)
    behavior = 'hang';
    await assert.rejects(
      () => adapter.assist('acc-t', payload),
      (err) => err instanceof CopilotAdapterError && err.status === 504 && err.code === 'COPILOT_TIMEOUT'
    );
    if (releaseHold) { releaseHold(); releaseHold = null; }

    // 3. Cancellation via AbortController + Concurrency cap (503 COPILOT_BUSY)
    const ac = new AbortController();
    const pending = adapter.assist('acc-c1', payload, { signal: ac.signal });
    await assert.rejects(
      () => adapter.assist('acc-c2', payload),
      (err) => err instanceof CopilotAdapterError && err.status === 503 && err.code === 'COPILOT_BUSY'
    );
    ac.abort();
    await assert.rejects(
      () => pending,
      (err) => err instanceof CopilotAdapterError && err.code === 'REQUEST_CANCELLED'
    );
    if (releaseHold) { releaseHold(); releaseHold = null; }

    // 4. Rate limit & bounded throttle key eviction
    behavior = 'ok';
    await adapter.assist('acc-lim', payload);
    await adapter.assist('acc-lim', payload);
    await assert.rejects(
      () => adapter.assist('acc-lim', payload),
      (err) => err instanceof CopilotAdapterError && err.status === 429 && err.code === 'TOO_MANY_REQUESTS'
    );
    assert.ok(adapter._throttleSize() <= 3, 'Throttle key map must remain bounded by maxThrottleKeys');
  } finally {
    await fixture.close();
  }
});
