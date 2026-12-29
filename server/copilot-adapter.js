'use strict';

const http = require('node:http');
const Copilot = require('../copilot-evidence.js');

const PROTOCOL_ID = 'ollama-chat-v1';
const MODEL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,63}$/;
const MAX_REQUEST_BYTES = 16 * 1024;
const MAX_RESPONSE_BYTES = 16 * 1024;
const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_CONCURRENCY = 2;
const DEFAULT_RATE_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_RATE_MAX_REQUESTS = 20;
const DEFAULT_MAX_THROTTLE_KEYS = 500;

class CopilotAdapterError extends Error {
  constructor(status, code, message, retryAfterSec) {
    super(message || 'Local model request failed.');
    this.name = 'CopilotAdapterError';
    this.status = status || 503;
    this.code = code || 'PROVIDER_UNAVAILABLE';
    if (typeof retryAfterSec === 'number' && retryAfterSec > 0) {
      this.retryAfter = Math.ceil(retryAfterSec);
    }
  }
}

function parseLoopbackModelUrl(rawUrl, selfPort) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, reason: 'missing' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (_err) {
    return { ok: false, reason: 'invalid_url' };
  }
  if (parsed.protocol !== 'http:') {
    return { ok: false, reason: 'non_http_protocol' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'credentials_forbidden' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, reason: 'query_or_hash_forbidden' };
  }
  if (parsed.pathname && parsed.pathname !== '/') {
    return { ok: false, reason: 'non_root_path_forbidden' };
  }
  // Literal loopback IP only (prevents DNS rebinding and external SSRF)
  const host = parsed.hostname;
  if (host !== '127.0.0.1' && host !== '[::1]' && host !== '::1') {
    return { ok: false, reason: 'non_loopback_ip' };
  }
  if (!parsed.port || !/^\d+$/.test(parsed.port)) {
    return { ok: false, reason: 'explicit_port_required' };
  }
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, reason: 'invalid_port' };
  }
  if (typeof selfPort === 'number' && selfPort > 0 && port === selfPort) {
    return { ok: false, reason: 'self_port_collision' };
  }
  return {
    ok: true,
    host: host === '[::1]' ? '::1' : host,
    port
  };
}

function resolveLocalModelConfig(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const rawUrl = opts.url !== undefined ? String(opts.url || '').trim() : String(process.env.COUNTERFACTUAL_LOCAL_MODEL_URL || '').trim();
  const rawModel = opts.model !== undefined ? String(opts.model || '').trim() : String(process.env.COUNTERFACTUAL_LOCAL_MODEL_NAME || '').trim();
  const selfPort = typeof opts.selfPort === 'number' ? opts.selfPort : null;

  if (!rawUrl && !rawModel) {
    return {
      configured: false,
      reachable: 'unavailable',
      misconfigured: false,
      protocol: PROTOCOL_ID,
      model: null,
      label: 'Local model not connected',
      note: 'Evidence-only mode is active. Set COUNTERFACTUAL_LOCAL_MODEL_URL (loopback IP only) and COUNTERFACTUAL_LOCAL_MODEL_NAME to opt into a local Ollama model.',
      _internal: null
    };
  }

  const urlCheck = parseLoopbackModelUrl(rawUrl, selfPort);
  const modelValid = typeof rawModel === 'string' && MODEL_NAME_RE.test(rawModel);
  if (!urlCheck.ok || !modelValid) {
    return {
      configured: false,
      reachable: 'unavailable',
      misconfigured: true,
      protocol: PROTOCOL_ID,
      model: null,
      label: 'Local model configuration invalid',
      note: 'Operator local model settings failed validation (loopback IP URL distinct from server port and valid model tag required). Evidence-only mode remains active.',
      _internal: null
    };
  }

  return {
    configured: true,
    reachable: 'unverified',
    misconfigured: false,
    protocol: PROTOCOL_ID,
    model: rawModel,
    label: 'Local model configured · ' + rawModel + ' (unverified)',
    note: 'Opt-in only. Counterfactual sends only opaque IDs, safe enums, and aggregate numbers and never stores prompts; your local model runtime may keep its own logs.',
    _internal: {
      host: urlCheck.host,
      port: urlCheck.port
    }
  };
}

function buildOllamaResponseSchema(payload) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['snapshotFingerprint', 'intent', 'templateId', 'citedRefs', 'rankedActionIds', 'qualifierIds'],
    properties: {
      snapshotFingerprint: { type: 'string', const: payload.snapshotFingerprint },
      intent: { type: 'string', const: payload.intent },
      templateId: { type: 'string', enum: payload.allowedTemplates },
      citedRefs: {
        type: 'array',
        minItems: 1,
        maxItems: 6,
        items: { type: 'string', enum: payload.evidenceItems.map((it) => it.ref) }
      },
      rankedActionIds: {
        type: 'array',
        minItems: 0,
        maxItems: 3,
        items: { type: 'string', enum: payload.allowedActions }
      },
      qualifierIds: {
        type: 'array',
        minItems: 0,
        maxItems: 6,
        items: { type: 'string', enum: payload.allowedQualifiers }
      }
    }
  };
}

function createLocalCopilotAdapter(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const maxConcurrency = typeof opts.maxConcurrency === 'number' && opts.maxConcurrency > 0 ? opts.maxConcurrency : DEFAULT_MAX_CONCURRENCY;
  const rateWindowMs = typeof opts.rateWindowMs === 'number' && opts.rateWindowMs > 0 ? opts.rateWindowMs : DEFAULT_RATE_WINDOW_MS;
  const rateMaxRequests = typeof opts.rateMaxRequests === 'number' && opts.rateMaxRequests > 0 ? opts.rateMaxRequests : DEFAULT_RATE_MAX_REQUESTS;
  const maxThrottleKeys = typeof opts.maxThrottleKeys === 'number' && opts.maxThrottleKeys > 0 ? opts.maxThrottleKeys : DEFAULT_MAX_THROTTLE_KEYS;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();

  let currentConfig = resolveLocalModelConfig(opts);
  let activeCount = 0;
  const accountWindows = new Map();

  function setSelfPort(port) {
    if (typeof port === 'number' && port > 0) {
      currentConfig = resolveLocalModelConfig(Object.assign({}, opts, { selfPort: port }));
    }
  }

  function getStatus() {
    return {
      configured: currentConfig.configured,
      reachable: currentConfig.reachable,
      misconfigured: currentConfig.misconfigured,
      protocol: currentConfig.protocol,
      model: currentConfig.model,
      label: currentConfig.label,
      note: currentConfig.note
    };
  }

  function checkAndRecordRateLimit(accountId) {
    const now = nowFn();
    const key = String(accountId || 'unknown');
    // Prune expired entries if map is growing
    if (accountWindows.size >= maxThrottleKeys && !accountWindows.has(key)) {
      for (const [k, stamps] of accountWindows.entries()) {
        const fresh = stamps.filter((t) => now - t < rateWindowMs);
        if (fresh.length === 0) accountWindows.delete(k);
        else accountWindows.set(k, fresh);
      }
      while (accountWindows.size >= maxThrottleKeys) {
        const oldestKey = accountWindows.keys().next().value;
        if (oldestKey === undefined) break;
        accountWindows.delete(oldestKey);
      }
    }
    const prev = (accountWindows.get(key) || []).filter((t) => now - t < rateWindowMs);
    if (prev.length >= rateMaxRequests) {
      const retryMs = Math.max(1000, rateWindowMs - (now - prev[0]));
      accountWindows.set(key, prev);
      throw new CopilotAdapterError(
        429,
        'TOO_MANY_REQUESTS',
        'Too many local model requests. Wait before trying again.',
        Math.ceil(retryMs / 1000)
      );
    }
    prev.push(now);
    accountWindows.set(key, prev);
  }

  function postLoopbackOllama(host, port, requestBodyJson, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new CopilotAdapterError(499, 'REQUEST_CANCELLED', 'Copilot request was cancelled.'));
        return;
      }

      let settled = false;
      function done(err, result) {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (signal && onAbort) {
          try { signal.removeEventListener('abort', onAbort); } catch (_e) {}
        }
        if (err) reject(err);
        else resolve(result);
      }

      const bodyBuf = Buffer.from(requestBodyJson, 'utf8');
      const req = http.request(
        {
          host,
          port,
          path: '/api/chat',
          method: 'POST',
          agent: false,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            Accept: 'application/json',
            'Content-Length': String(bodyBuf.length)
          }
        },
        (res) => {
          const status = res.statusCode || 0;
          if (status >= 300 && status < 400) {
            res.resume();
            done(new CopilotAdapterError(502, 'PROVIDER_REDIRECT_REJECTED', 'Local model provider attempted an HTTP redirect, which is rejected.'));
            return;
          }
          if (status !== 200) {
            res.resume();
            done(new CopilotAdapterError(502, 'PROVIDER_ERROR', 'Local model provider returned an error status.'));
            return;
          }

          const chunks = [];
          let totalBytes = 0;
          res.on('data', (chunk) => {
            totalBytes += chunk.length;
            if (totalBytes > MAX_RESPONSE_BYTES) {
              req.destroy();
              res.destroy();
              done(null, { oversized: true });
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            done(null, { oversized: false, body: Buffer.concat(chunks).toString('utf8') });
          });
          res.on('error', () => {
            done(new CopilotAdapterError(503, 'PROVIDER_UNAVAILABLE', 'Local model connection interrupted.'));
          });
        }
      );

      const onAbort = () => {
        req.destroy();
        done(new CopilotAdapterError(499, 'REQUEST_CANCELLED', 'Copilot request was cancelled.'));
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        req.destroy();
        done(new CopilotAdapterError(504, 'COPILOT_TIMEOUT', 'Local model provider timed out.'));
      }, timeoutMs);
      if (timer.unref) timer.unref();

      req.on('error', () => {
        if (signal && signal.aborted) {
          done(new CopilotAdapterError(499, 'REQUEST_CANCELLED', 'Copilot request was cancelled.'));
        } else {
          done(new CopilotAdapterError(503, 'PROVIDER_UNAVAILABLE', 'Local model provider could not be reached on loopback.'));
        }
      });

      req.end(bodyBuf);
    });
  }

  async function assist(accountId, payload, optionsArg) {
    const callOpts = optionsArg && typeof optionsArg === 'object' ? optionsArg : {};

    // Re-validate closed privacy payload before any rate-limit or concurrency consumption
    const pCheck = Copilot.validateModelPayload(payload);
    if (!pCheck.ok) {
      throw new CopilotAdapterError(422, pCheck.code, pCheck.message);
    }

    if (!currentConfig.configured || !currentConfig._internal) {
      throw new CopilotAdapterError(
        503,
        'COPILOT_NOT_CONFIGURED',
        currentConfig.misconfigured
          ? 'Local model configuration is invalid. Evidence-only mode remains active.'
          : 'Local model is not connected. Evidence-only mode remains active.'
      );
    }

    checkAndRecordRateLimit(accountId);

    if (activeCount >= maxConcurrency) {
      throw new CopilotAdapterError(
        503,
        'COPILOT_BUSY',
        'Local model adapter is at capacity. Retry shortly.',
        2
      );
    }

    if (typeof callOpts.onDispatch === 'function') {
      callOpts.onDispatch();
    }

    const ollamaReq = {
      model: currentConfig.model,
      stream: false,
      format: buildOllamaResponseSchema(payload),
      options: { temperature: 0 },
      messages: [
        {
          role: 'system',
          content:
            'You are a constrained evidence ranker for Counterfactual. ' +
            'Return ONLY valid JSON matching the schema. Use ONLY opaque refs, templateId, ' +
            'rankedActionIds, and qualifierIds from the provided allowlists. Never invent refs or claim causality on non-causal or blocked evidence.'
        },
        {
          role: 'user',
          content: JSON.stringify(payload)
        }
      ]
    };

    activeCount += 1;
    let rawResult;
    try {
      rawResult = await postLoopbackOllama(
        currentConfig._internal.host,
        currentConfig._internal.port,
        JSON.stringify(ollamaReq),
        callOpts.signal || null
      );
    } finally {
      activeCount -= 1;
    }

    const providerMeta = { protocol: PROTOCOL_ID, model: currentConfig.model };
    function makeFallback(reason) {
      return {
        ok: true,
        mode: 'evidence_only',
        fallback: true,
        reason,
        message: 'Local model output did not match verified evidence; showing deterministic evidence brief.',
        provider: providerMeta,
        selection: null
      };
    }

    if (!rawResult || rawResult.oversized) {
      return makeFallback('MODEL_OUTPUT_OVERSIZED');
    }

    let envelope;
    try {
      envelope = JSON.parse(rawResult.body);
    } catch (_err) {
      return makeFallback('MALFORMED_PROVIDER_JSON');
    }

    let candidate = null;
    if (envelope && envelope.message && typeof envelope.message.content === 'string') {
      try {
        candidate = JSON.parse(envelope.message.content);
      } catch (_err) {
        return makeFallback('MALFORMED_MODEL_RESPONSE');
      }
    } else if (envelope && typeof envelope.response === 'string') {
      try {
        candidate = JSON.parse(envelope.response);
      } catch (_err) {
        return makeFallback('MALFORMED_MODEL_RESPONSE');
      }
    } else {
      return makeFallback('MALFORMED_MODEL_RESPONSE');
    }

    const valid = Copilot.validateModelResponse(candidate, payload, payload.intent);
    if (!valid.ok) {
      return makeFallback(valid.reason);
    }

    return {
      ok: true,
      mode: 'local_model_assisted',
      fallback: false,
      provider: providerMeta,
      selection: valid.selection
    };
  }

  return Object.freeze({
    PROTOCOL_ID,
    MAX_REQUEST_BYTES,
    MAX_RESPONSE_BYTES,
    getStatus,
    setSelfPort,
    assist,
    _throttleSize: () => accountWindows.size
  });
}

module.exports = Object.freeze({
  PROTOCOL_ID,
  MAX_REQUEST_BYTES,
  MAX_RESPONSE_BYTES,
  CopilotAdapterError,
  parseLoopbackModelUrl,
  resolveLocalModelConfig,
  createLocalCopilotAdapter
});
