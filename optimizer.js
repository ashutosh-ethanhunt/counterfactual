/* Deterministic multi-variable structural decision optimizer for Counterfactual.
 * Pure, zero-dependency UMD module (browser global: CausalOptimizer, Node: module.exports).
 *
 * Evaluates a bounded exhaustive discrete Cartesian grid over explicitly selected
 * manipulable intervention nodes using canonical explicit do-interventions via
 * CausalEngine.evaluate. All recommendations are conditional structural results
 * under assumed equations, not empirical optimal policies.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const Engine = isNode ? require('./engine.js') : root.CausalEngine;
  const Schema = isNode ? require('./schema.js') : (root.CausalSchema || null);

  function getDatasetModule() {
    if (isNode) {
      try {
        return require('./dataset.js');
      } catch (_ignore) {
        return null;
      }
    }
    return root.CausalDataset || null;
  }

  const OPTIMIZER_VERSION = 1;
  const DEFAULT_MAX_COMBINATIONS = 5000;
  const DEFAULT_TOLERANCE = 1e-9;
  const DEFAULT_TOP_K = 10;
  const MAX_STORED_TIES = 100;
  const MAX_DOMAIN_INVALID_SAMPLES = 25;
  const DEFAULT_LOG_SCALE = (Schema && Schema.DEFAULT_LOG_SCALE) || 5;
  const STRUCTURAL_CAVEAT =
    'Conditional structural recommendation over the tested discrete grid under assumed equations. Not an empirical optimal policy and not a global optimum outside the searched grid.';

  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const OVERRIDABLE_ROLES = new Set(['intervention', 'context']);
  const VALID_DIRECTIONS = new Set(['maximize', 'minimize']);
  const VALID_OPS = new Set(['>=', '<=', '==']);

  /* =========================================================================
   * 1. Pure-JS FIPS 180-4 SHA-256 (with CausalDataset.sha256Hex delegation)
   * ========================================================================= */

  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function utf8Bytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i += 1) {
      let code = str.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
          i += 1;
        }
      }
      if (code < 0x80) {
        out.push(code);
      } else if (code < 0x800) {
        out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else if (code < 0x10000) {
        out.push(
          0xe0 | (code >> 12),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        );
      } else {
        out.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        );
      }
    }
    return out;
  }

  function rotr(x, n) {
    return (x >>> n) | (x << (32 - n));
  }

  function internalSha256Hex(input) {
    const bytes = utf8Bytes(String(input));
    const bitLenHi = Math.floor((bytes.length * 8) / 0x100000000);
    const bitLenLo = (bytes.length * 8) >>> 0;

    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) {
      bytes.push(0);
    }
    bytes.push(
      (bitLenHi >>> 24) & 0xff, (bitLenHi >>> 16) & 0xff, (bitLenHi >>> 8) & 0xff, bitLenHi & 0xff,
      (bitLenLo >>> 24) & 0xff, (bitLenLo >>> 16) & 0xff, (bitLenLo >>> 8) & 0xff, bitLenLo & 0xff
    );

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;

    const w = new Uint32Array(64);
    for (let offset = 0; offset < bytes.length; offset += 64) {
      for (let i = 0; i < 16; i += 1) {
        const j = offset + i * 4;
        w[i] =
          ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i += 1) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }

      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;
      let f = h5;
      let g = h6;
      let h = h7;

      for (let i = 0; i < 64; i += 1) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;

        h = g;
        g = f;
        f = e;
        e = (d + temp1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) >>> 0;
      }

      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + h) >>> 0;
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7]
      .map(function (word) { return word.toString(16).padStart(8, '0'); })
      .join('');
  }

  function sha256Hex(input) {
    const datasetMod = getDatasetModule();
    if (datasetMod && typeof datasetMod.sha256Hex === 'function') {
      return datasetMod.sha256Hex(String(input));
    }
    return internalSha256Hex(String(input));
  }

  /* =========================================================================
   * 2. Utility Helpers
   * ========================================================================= */

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function isPlainObject(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function normalizeZero(n) {
    return n === 0 ? 0 : n;
  }

  function isSafeKey(key) {
    return typeof key === 'string' && key.length > 0 && !FORBIDDEN_KEYS.has(key);
  }

  function cmpStr(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function normalizeUnit(unit) {
    if (unit === undefined || unit === null) return '';
    return String(unit).trim().replace(/\s+/g, ' ');
  }

  function formatUnitLabel(unit) {
    const norm = normalizeUnit(unit);
    return norm === '' ? '(unitless)' : norm;
  }

  function decimalPlaces(num) {
    if (!isFiniteNumber(num)) return 0;
    const str = String(num).toLowerCase();
    if (str.indexOf('e') !== -1) {
      const parts = str.split('e');
      const mantissa = parts[0];
      const exp = parseInt(parts[1], 10);
      const fracLen = mantissa.indexOf('.') !== -1 ? mantissa.split('.')[1].length : 0;
      return Math.max(0, fracLen - exp);
    }
    const dot = str.indexOf('.');
    return dot === -1 ? 0 : str.length - dot - 1;
  }

  function buildNodeMap(modelV1) {
    if (!isPlainObject(modelV1) || !Array.isArray(modelV1.nodes) || !Array.isArray(modelV1.edges)) {
      return { ok: false, code: 'INVALID_MODEL', error: 'Model must be a plain object with nodes and edges arrays.' };
    }
    const map = new Map();
    for (let i = 0; i < modelV1.nodes.length; i += 1) {
      const n = modelV1.nodes[i];
      if (!isPlainObject(n) || !isSafeKey(n.id)) {
        return { ok: false, code: 'INVALID_MODEL', error: 'Each node must be a plain object with a valid id.' };
      }
      if (map.has(n.id)) {
        return { ok: false, code: 'INVALID_MODEL', error: 'Duplicate node id "' + n.id + '".' };
      }
      map.set(n.id, n);
    }
    return { ok: true, nodeById: map };
  }

  function extractDoValue(raw) {
    if (isFiniteNumber(raw)) {
      return { ok: true, value: normalizeZero(raw) };
    }
    if (isPlainObject(raw) && raw.mode === 'do' && isFiniteNumber(raw.value)) {
      return { ok: true, value: normalizeZero(raw.value) };
    }
    return { ok: false, error: 'Expected a finite number or { mode: "do", value: <finite number> }.' };
  }

  function extractScenarioOverrides(scenario) {
    const out = {};
    if (!isPlainObject(scenario)) return out;
    if (isPlainObject(scenario.overrides)) {
      const keys = Object.keys(scenario.overrides).sort(cmpStr);
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        if (!isSafeKey(k)) continue;
        const parsed = extractDoValue(scenario.overrides[k]);
        if (parsed.ok) {
          out[k] = { mode: 'do', value: parsed.value };
        }
      }
    } else if (isPlainObject(scenario.values)) {
      const keys = Object.keys(scenario.values).sort(cmpStr);
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        if (!isSafeKey(k)) continue;
        const parsed = extractDoValue(scenario.values[k]);
        if (parsed.ok) {
          out[k] = { mode: 'do', value: parsed.value };
        }
      }
    }
    return out;
  }

  function resolveReferenceScenario(modelV1, referenceScenarioId) {
    const scenarios = Array.isArray(modelV1.scenarios) ? modelV1.scenarios : [];
    if (referenceScenarioId !== undefined && referenceScenarioId !== null && referenceScenarioId !== '') {
      if (!isSafeKey(referenceScenarioId)) {
        return { ok: false, code: 'UNKNOWN_REFERENCE_SCENARIO', error: 'Invalid referenceScenarioId.' };
      }
      for (let i = 0; i < scenarios.length; i += 1) {
        const s = scenarios[i];
        if (isPlainObject(s) && s.id === referenceScenarioId) {
          return {
            ok: true,
            scenario: {
              id: s.id,
              name: typeof s.name === 'string' && s.name ? s.name : s.id,
              overrides: extractScenarioOverrides(s)
            }
          };
        }
      }
      return {
        ok: false,
        code: 'UNKNOWN_REFERENCE_SCENARIO',
        error: 'Reference scenario "' + referenceScenarioId + '" was not found in model.scenarios.'
      };
    }

    for (let i = 0; i < scenarios.length; i += 1) {
      const s = scenarios[i];
      if (isPlainObject(s) && s.isReference === true) {
        return {
          ok: true,
          scenario: {
            id: s.id,
            name: typeof s.name === 'string' && s.name ? s.name : s.id,
            overrides: extractScenarioOverrides(s)
          }
        };
      }
    }
    for (let i = 0; i < scenarios.length; i += 1) {
      const s = scenarios[i];
      if (isPlainObject(s) && s.id === 'reference') {
        return {
          ok: true,
          scenario: {
            id: s.id,
            name: typeof s.name === 'string' && s.name ? s.name : 'Reference',
            overrides: extractScenarioOverrides(s)
          }
        };
      }
    }

    return {
      ok: true,
      scenario: {
        id: 'reference',
        name: 'Reference',
        overrides: {}
      }
    };
  }

  function sortKeysDeep(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? normalizeZero(value) : value;
    if (typeof value !== 'object' || value === null) return value;
    if (Array.isArray(value)) return value.map(sortKeysDeep);
    const out = {};
    const keys = Object.keys(value).sort(cmpStr);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (!isSafeKey(k)) continue;
      out[k] = sortKeysDeep(value[k]);
    }
    return out;
  }

  /* =========================================================================
   * 3. Versioned Non-Layout Fingerprint
   * ========================================================================= */

  function canonicalizeDecisionSpecForFingerprint(spec) {
    if (!isPlainObject(spec)) return null;
    const out = { nodeId: spec.nodeId };
    if (Array.isArray(spec.values)) {
      const seen = new Set();
      const vals = [];
      for (let i = 0; i < spec.values.length; i += 1) {
        const v = spec.values[i];
        if (isFiniteNumber(v)) {
          const norm = normalizeZero(v);
          if (!seen.has(norm)) {
            seen.add(norm);
            vals.push(norm);
          }
        }
      }
      vals.sort(function (a, b) { return a - b; });
      out.mode = 'discrete';
      out.values = vals;
    } else {
      out.mode = 'range';
      out.min = isFiniteNumber(spec.min) ? normalizeZero(spec.min) : null;
      out.max = isFiniteNumber(spec.max) ? normalizeZero(spec.max) : null;
      out.step = isFiniteNumber(spec.step) ? normalizeZero(spec.step) : null;
    }
    return out;
  }

  function canonicalizeConstraintForFingerprint(c) {
    if (!isPlainObject(c)) return null;
    if (c.type === 'variable_bound') {
      return {
        type: 'variable_bound',
        nodeId: c.nodeId,
        op: c.op,
        value: isFiniteNumber(c.value) ? normalizeZero(c.value) : null
      };
    }
    if (c.type === 'budget_sum') {
      const nodeIds = Array.isArray(c.nodeIds) ? c.nodeIds.slice().sort(cmpStr) : [];
      let weights = null;
      if (isPlainObject(c.weights)) {
        weights = {};
        const wKeys = Object.keys(c.weights).sort(cmpStr);
        for (let i = 0; i < wKeys.length; i += 1) {
          const k = wKeys[i];
          if (isSafeKey(k) && isFiniteNumber(c.weights[k])) {
            weights[k] = normalizeZero(c.weights[k]);
          }
        }
      }
      return {
        type: 'budget_sum',
        nodeIds,
        min: isFiniteNumber(c.min) ? normalizeZero(c.min) : null,
        max: isFiniteNumber(c.max) ? normalizeZero(c.max) : null,
        weights,
        unit: c.unit !== undefined && c.unit !== null ? normalizeUnit(c.unit) : null
      };
    }
    return sortKeysDeep(c);
  }

  function computeOptimizerFingerprint(modelV1, config) {
    if (!isPlainObject(modelV1)) {
      throw new TypeError('Model must be a plain object');
    }
    const cfg = isPlainObject(config) ? config : {};

    const nodes = Array.isArray(modelV1.nodes)
      ? modelV1.nodes
          .map(function (n) {
            return {
              id: n.id,
              role: n.role,
              base: isFiniteNumber(n.base) ? normalizeZero(n.base) : null,
              unit: normalizeUnit(n.unit)
            };
          })
          .sort(function (a, b) { return cmpStr(String(a.id), String(b.id)); })
      : [];

    const edges = Array.isArray(modelV1.edges)
      ? modelV1.edges
          .map(function (e) {
            const isLog = e.transform === 'log';
            const rawScale = (e.scale === undefined || e.scale === null) ? DEFAULT_LOG_SCALE : e.scale;
            return {
              id: e.id,
              from: e.from,
              to: e.to,
              transform: e.transform,
              coefficient: isFiniteNumber(e.coefficient) ? normalizeZero(e.coefficient) : null,
              scale: isLog && isFiniteNumber(rawScale) ? normalizeZero(rawScale) : null
            };
          })
          .sort(function (a, b) {
            const cId = cmpStr(String(a.id), String(b.id));
            if (cId !== 0) return cId;
            const cFrom = cmpStr(String(a.from), String(b.from));
            if (cFrom !== 0) return cFrom;
            return cmpStr(String(a.to), String(b.to));
          })
      : [];

    const refResolved = resolveReferenceScenario(modelV1, cfg.referenceScenarioId);
    const refPayload = refResolved.ok
      ? { id: refResolved.scenario.id, overrides: refResolved.scenario.overrides }
      : { id: cfg.referenceScenarioId || null, overrides: {} };

    const fixedOverrides = {};
    if (isPlainObject(cfg.fixedOverrides)) {
      const fKeys = Object.keys(cfg.fixedOverrides).sort(cmpStr);
      for (let i = 0; i < fKeys.length; i += 1) {
        const k = fKeys[i];
        if (!isSafeKey(k)) continue;
        const parsed = extractDoValue(cfg.fixedOverrides[k]);
        if (parsed.ok) {
          fixedOverrides[k] = { mode: 'do', value: parsed.value };
        }
      }
    }

    const decisionVariables = Array.isArray(cfg.decisionVariables)
      ? cfg.decisionVariables.map(canonicalizeDecisionSpecForFingerprint)
      : [];

    const constraints = Array.isArray(cfg.constraints)
      ? cfg.constraints.map(canonicalizeConstraintForFingerprint)
      : [];

    const tolerance = isFiniteNumber(cfg.tolerance) && cfg.tolerance >= 0
      ? normalizeZero(cfg.tolerance)
      : DEFAULT_TOLERANCE;
    const maxCombinations = Number.isInteger(cfg.maxCombinations) && cfg.maxCombinations >= 1
      ? cfg.maxCombinations
      : DEFAULT_MAX_COMBINATIONS;

    const payload = {
      version: OPTIMIZER_VERSION,
      kind: 'counterfactual.optimizer',
      model: { nodes, edges },
      config: {
        referenceScenario: refPayload,
        fixedOverrides,
        decisionVariables,
        objective: {
          nodeId: cfg.objectiveNodeId || null,
          direction: cfg.direction || null
        },
        constraints,
        tolerance,
        maxCombinations
      }
    };

    return sha256Hex(JSON.stringify(payload));
  }

  /* =========================================================================
   * 4. Grid Construction & Validation
   * ========================================================================= */

  function parseVariableGridPlan(node, spec) {
    const hasValues = hasOwn(spec, 'values') && spec.values !== undefined;
    const hasRange =
      (hasOwn(spec, 'min') && spec.min !== undefined) ||
      (hasOwn(spec, 'max') && spec.max !== undefined) ||
      (hasOwn(spec, 'step') && spec.step !== undefined);

    if (hasValues && hasRange) {
      return {
        ok: false,
        code: 'AMBIGUOUS_GRID_SPEC',
        nodeId: node.id,
        error: 'Decision variable "' + node.name + '" must specify either values[] OR min/max/step, not both.'
      };
    }
    if (!hasValues && !hasRange) {
      return {
        ok: false,
        code: 'INVALID_GRID_SPEC',
        nodeId: node.id,
        error: 'Decision variable "' + node.name + '" must specify either values[] or min/max/step.'
      };
    }

    if (hasValues) {
      if (!Array.isArray(spec.values) || spec.values.length === 0) {
        return {
          ok: false,
          code: 'EMPTY_CANDIDATE_VALUES',
          nodeId: node.id,
          error: 'Decision variable "' + node.name + '" must have a non-empty array of finite candidate values.'
        };
      }
      const seen = new Set();
      const sorted = [];
      for (let i = 0; i < spec.values.length; i += 1) {
        const v = spec.values[i];
        if (!isFiniteNumber(v)) {
          return {
            ok: false,
            code: 'INVALID_CANDIDATE_VALUE',
            nodeId: node.id,
            error: 'Decision variable "' + node.name + '" contains a non-finite candidate value.'
          };
        }
        const norm = normalizeZero(v);
        if (!seen.has(norm)) {
          seen.add(norm);
          sorted.push(norm);
        }
      }
      sorted.sort(function (a, b) { return a - b; });
      return {
        ok: true,
        mode: 'discrete',
        count: sorted.length,
        values: sorted,
        resolution: {
          mode: 'discrete',
          count: sorted.length,
          min: sorted[0],
          max: sorted[sorted.length - 1],
          step: null
        }
      };
    }

    // Range mode: min, max, step
    if (!isFiniteNumber(spec.min) || !isFiniteNumber(spec.max)) {
      return {
        ok: false,
        code: 'INVALID_RANGE',
        nodeId: node.id,
        error: 'Decision variable "' + node.name + '" requires finite min and max numbers.'
      };
    }
    const min = normalizeZero(spec.min);
    const max = normalizeZero(spec.max);
    if (min > max) {
      return {
        ok: false,
        code: 'INVALID_RANGE',
        nodeId: node.id,
        error: 'Decision variable "' + node.name + '" has min (' + min + ') greater than max (' + max + ').'
      };
    }

    if (min === max) {
      if (spec.step !== undefined && spec.step !== null) {
        if (!isFiniteNumber(spec.step) || spec.step < 0) {
          return {
            ok: false,
            code: 'INVALID_STEP',
            nodeId: node.id,
            error: 'Decision variable "' + node.name + '" requires a non-negative finite step.'
          };
        }
      }
      const stepVal = isFiniteNumber(spec.step) && spec.step > 0 ? normalizeZero(spec.step) : null;
      return {
        ok: true,
        mode: 'range',
        count: 1,
        min,
        max,
        step: stepVal,
        materialize: function () { return [min]; },
        resolution: { mode: 'range', count: 1, min, max, step: stepVal }
      };
    }

    if (!isFiniteNumber(spec.step) || spec.step <= 0) {
      return {
        ok: false,
        code: 'INVALID_STEP',
        nodeId: node.id,
        error: 'Decision variable "' + node.name + '" requires a positive finite step when min < max.'
      };
    }
    const step = normalizeZero(spec.step);
    const span = max - min;
    const rawSteps = span / step;
    if (!Number.isFinite(rawSteps) || rawSteps < 0) {
      return {
        ok: true,
        mode: 'range',
        count: Infinity,
        min,
        max,
        step,
        materialize: null,
        resolution: { mode: 'range', count: Infinity, min, max, step }
      };
    }

    const stepsCount = Math.floor(rawSteps + 1e-9);
    const count = stepsCount + 1;
    return {
      ok: true,
      mode: 'range',
      count,
      min,
      max,
      step,
      materialize: function () {
        const rawDecimals = Math.max(decimalPlaces(min), decimalPlaces(step), decimalPlaces(max));
        const shouldRound = rawDecimals <= 12;
        const vals = [];
        for (let i = 0; i <= stepsCount; i += 1) {
          let val = min + i * step;
          if (shouldRound && Math.abs(val) < 1e15) {
            val = Number(val.toFixed(rawDecimals));
          }
          if (val > max) {
            const clampEps = Math.max(step * 1e-9, Math.abs(max) * 1e-12);
            if (val - max <= clampEps) {
              val = max;
            } else {
              break;
            }
          }
          val = normalizeZero(val);
          if (vals.length === 0 || vals[vals.length - 1] !== val) {
            vals.push(val);
          }
        }
        return vals;
      },
      resolution: { mode: 'range', count, min, max, step }
    };
  }

  function expandCandidateGrid(modelV1, decisionVars, maxCombinations) {
    const cap = maxCombinations === undefined ? DEFAULT_MAX_COMBINATIONS : maxCombinations;
    if (!Number.isInteger(cap) || cap < 1) {
      return {
        ok: false,
        code: 'INVALID_MAX_COMBINATIONS',
        error: 'maxCombinations must be a positive integer.'
      };
    }

    const nodeCheck = buildNodeMap(modelV1);
    if (!nodeCheck.ok) return nodeCheck;
    const nodeById = nodeCheck.nodeById;

    if (!Array.isArray(decisionVars) || decisionVars.length === 0) {
      return {
        ok: false,
        code: 'EMPTY_DECISION_VARIABLES',
        error: 'At least one manipulable intervention decision variable must be selected.'
      };
    }

    const seenIds = new Set();
    const plans = [];
    let totalCombinations = 1;

    // Pass 1: validate roles, specs, and compute exact Cartesian count BEFORE materializing ranges.
    for (let i = 0; i < decisionVars.length; i += 1) {
      const spec = decisionVars[i];
      if (!isPlainObject(spec) || !isSafeKey(spec.nodeId)) {
        return {
          ok: false,
          code: 'INVALID_DECISION_VARIABLE',
          error: 'Each decision variable must be a plain object with a valid nodeId.'
        };
      }
      const nodeId = spec.nodeId;
      if (seenIds.has(nodeId)) {
        return {
          ok: false,
          code: 'DUPLICATE_DECISION_VARIABLE',
          nodeId,
          error: 'Duplicate decision variable "' + nodeId + '".'
        };
      }
      seenIds.add(nodeId);

      const node = nodeById.get(nodeId);
      if (!node) {
        return {
          ok: false,
          code: 'UNKNOWN_NODE',
          nodeId,
          error: 'Unknown decision variable "' + nodeId + '".'
        };
      }

      if (node.role !== 'intervention') {
        const displayName = node.name || node.id;
        const roleDetail =
          node.role === 'context'
            ? "Only manipulable intervention variables can be optimized; context variable '" +
              displayName +
              "' must stay fixed or be varied as a background scenario."
            : "Only manipulable intervention variables can be optimized; " +
              node.role +
              " variable '" +
              displayName +
              "' cannot be optimized directly.";
        return {
          ok: false,
          code: 'INVALID_DECISION_ROLE',
          nodeId,
          role: node.role,
          error: roleDetail
        };
      }

      const plan = parseVariableGridPlan(node, spec);
      if (!plan.ok) return plan;

      if (!Number.isFinite(plan.count) || !Number.isFinite(totalCombinations)) {
        totalCombinations = Infinity;
      } else {
        totalCombinations *= plan.count;
      }
      plans.push({ node, plan });
    }

    if (!Number.isFinite(totalCombinations) || totalCombinations > cap) {
      const countText = Number.isFinite(totalCombinations) ? String(totalCombinations) : 'an unbounded number of';
      return {
        ok: false,
        code: 'COMBINATION_CAP_EXCEEDED',
        totalCombinations,
        maxCombinations: cap,
        error:
          'Requested grid has ' +
          countText +
          ' combinations, exceeding the maximum cap of ' +
          cap +
          '. Widen step sizes, narrow ranges, or reduce the number of decision variables.'
      };
    }

    // Pass 2: materialize candidate arrays cleanly (guaranteed within cap).
    const variables = [];
    let actualTotal = 1;
    for (let i = 0; i < plans.length; i += 1) {
      const item = plans[i];
      const values = item.plan.mode === 'discrete' ? item.plan.values : item.plan.materialize();
      const resolution = {
        mode: item.plan.resolution.mode,
        count: values.length,
        min: values[0],
        max: values[values.length - 1],
        step: item.plan.resolution.step
      };
      actualTotal *= values.length;
      variables.push({
        nodeId: item.node.id,
        name: item.node.name || item.node.id,
        unit: typeof item.node.unit === 'string' ? item.node.unit : '',
        normalizedUnit: normalizeUnit(item.node.unit),
        base: isFiniteNumber(item.node.base) ? normalizeZero(item.node.base) : item.node.base,
        values,
        resolution
      });
    }

    return {
      ok: true,
      totalCombinations: actualTotal,
      maxCombinations: cap,
      variables
    };
  }

  /* =========================================================================
   * 5. Constraint Validation & Unit Safety
   * ========================================================================= */

  function validateConstraints(modelV1, rawConstraints) {
    const nodeCheck = buildNodeMap(modelV1);
    if (!nodeCheck.ok) return nodeCheck;
    const nodeById = nodeCheck.nodeById;

    if (rawConstraints === undefined || rawConstraints === null) {
      return { ok: true, constraints: [] };
    }
    if (!Array.isArray(rawConstraints)) {
      return { ok: false, code: 'INVALID_CONSTRAINTS', error: 'constraints must be an array.' };
    }

    const normalized = [];
    for (let i = 0; i < rawConstraints.length; i += 1) {
      const c = rawConstraints[i];
      if (!isPlainObject(c) || typeof c.type !== 'string') {
        return {
          ok: false,
          code: 'INVALID_CONSTRAINT',
          index: i,
          error: 'Each constraint must be a plain object with a valid type.'
        };
      }

      if (c.type === 'variable_bound') {
        if (!isSafeKey(c.nodeId) || !nodeById.has(c.nodeId)) {
          return {
            ok: false,
            code: 'UNKNOWN_CONSTRAINT_NODE',
            index: i,
            error: 'Constraint references unknown node "' + String(c.nodeId) + '".'
          };
        }
        if (!VALID_OPS.has(c.op)) {
          return {
            ok: false,
            code: 'INVALID_CONSTRAINT_OP',
            index: i,
            error: 'Constraint operator must be one of ">=", "<=", or "==".'
          };
        }
        if (!isFiniteNumber(c.value)) {
          return {
            ok: false,
            code: 'INVALID_CONSTRAINT_VALUE',
            index: i,
            error: 'Constraint threshold value must be a finite number.'
          };
        }
        const node = nodeById.get(c.nodeId);
        const unit = typeof node.unit === 'string' ? node.unit : '';
        const value = normalizeZero(c.value);
        const label =
          typeof c.label === 'string' && c.label.trim() !== ''
            ? c.label.trim()
            : (node.name || node.id) + ' ' + c.op + ' ' + value + (unit ? ' ' + unit : '');

        normalized.push({
          type: 'variable_bound',
          nodeId: node.id,
          nodeName: node.name || node.id,
          op: c.op,
          value,
          unit,
          normalizedUnit: normalizeUnit(unit),
          label
        });
        continue;
      }

      if (c.type === 'budget_sum') {
        if (!Array.isArray(c.nodeIds) || c.nodeIds.length === 0) {
          return {
            ok: false,
            code: 'INVALID_BUDGET_CONSTRAINT',
            index: i,
            error: 'budget_sum constraint requires a non-empty nodeIds array.'
          };
        }
        const seen = new Set();
        const nodes = [];
        for (let j = 0; j < c.nodeIds.length; j += 1) {
          const nid = c.nodeIds[j];
          if (!isSafeKey(nid) || !nodeById.has(nid)) {
            return {
              ok: false,
              code: 'UNKNOWN_CONSTRAINT_NODE',
              index: i,
              error: 'budget_sum constraint references unknown node "' + String(nid) + '".'
            };
          }
          if (seen.has(nid)) {
            return {
              ok: false,
              code: 'DUPLICATE_CONSTRAINT_NODE',
              index: i,
              error: 'budget_sum constraint lists duplicate node "' + nid + '".'
            };
          }
          seen.add(nid);
          nodes.push(nodeById.get(nid));
        }

        const hasMin = c.min !== undefined && c.min !== null;
        const hasMax = c.max !== undefined && c.max !== null;
        if (!hasMin && !hasMax) {
          return {
            ok: false,
            code: 'INVALID_BUDGET_CONSTRAINT',
            index: i,
            error: 'budget_sum constraint must define at least one finite min or max bound.'
          };
        }
        if (hasMin && !isFiniteNumber(c.min)) {
          return {
            ok: false,
            code: 'INVALID_CONSTRAINT_VALUE',
            index: i,
            error: 'budget_sum min bound must be a finite number.'
          };
        }
        if (hasMax && !isFiniteNumber(c.max)) {
          return {
            ok: false,
            code: 'INVALID_CONSTRAINT_VALUE',
            index: i,
            error: 'budget_sum max bound must be a finite number.'
          };
        }
        const min = hasMin ? normalizeZero(c.min) : null;
        const max = hasMax ? normalizeZero(c.max) : null;
        if (hasMin && hasMax && min > max) {
          return {
            ok: false,
            code: 'INVALID_BUDGET_CONSTRAINT',
            index: i,
            error: 'budget_sum min (' + min + ') must be less than or equal to max (' + max + ').'
          };
        }

        const firstUnit = normalizeUnit(nodes[0].unit);
        let unlikePair = null;
        for (let j = 1; j < nodes.length; j += 1) {
          if (normalizeUnit(nodes[j].unit) !== firstUnit) {
            unlikePair = [nodes[0], nodes[j]];
            break;
          }
        }

        const hasWeights = c.weights !== undefined && c.weights !== null;
        const weights = {};
        let targetUnit = '';

        if (!hasWeights) {
          if (unlikePair) {
            return {
              ok: false,
              code: 'UNLIKE_UNITS_CONSTRAINT',
              index: i,
              error:
                'Cannot sum variables with unlike units without explicit unit-converting weights: ' +
                (unlikePair[0].name || unlikePair[0].id) +
                ' (' +
                formatUnitLabel(unlikePair[0].unit) +
                ') vs ' +
                (unlikePair[1].name || unlikePair[1].id) +
                ' (' +
                formatUnitLabel(unlikePair[1].unit) +
                ').'
            };
          }
          if (c.unit !== undefined && c.unit !== null && normalizeUnit(c.unit) !== '') {
            if (normalizeUnit(c.unit) !== firstUnit) {
              return {
                ok: false,
                code: 'UNLIKE_UNITS_CONSTRAINT',
                index: i,
                error:
                  'Constraint unit (' +
                  formatUnitLabel(c.unit) +
                  ') does not match variable unit (' +
                  formatUnitLabel(firstUnit) +
                  ').'
              };
            }
          }
          for (let j = 0; j < nodes.length; j += 1) {
            weights[nodes[j].id] = 1;
          }
          targetUnit = firstUnit;
        } else {
          if (!isPlainObject(c.weights)) {
            return {
              ok: false,
              code: 'INVALID_CONSTRAINT_WEIGHTS',
              index: i,
              error: 'budget_sum weights must be a plain object mapping each nodeId to a finite number.'
            };
          }
          const wKeys = Object.keys(c.weights);
          for (let j = 0; j < wKeys.length; j += 1) {
            const wk = wKeys[j];
            if (!isSafeKey(wk) || !seen.has(wk)) {
              return {
                ok: false,
                code: 'INVALID_CONSTRAINT_WEIGHTS',
                index: i,
                error: 'budget_sum weights contains invalid or unlisted key "' + String(wk) + '".'
              };
            }
          }
          for (let j = 0; j < nodes.length; j += 1) {
            const nid = nodes[j].id;
            if (!hasOwn(c.weights, nid) || !isFiniteNumber(c.weights[nid])) {
              return {
                ok: false,
                code: 'INVALID_CONSTRAINT_WEIGHTS',
                index: i,
                error: 'budget_sum weights must provide a finite numeric weight for "' + nid + '".'
              };
            }
            weights[nid] = normalizeZero(c.weights[nid]);
          }
          const explicitUnit = c.unit !== undefined && c.unit !== null ? normalizeUnit(c.unit) : '';
          if (unlikePair && explicitUnit === '') {
            return {
              ok: false,
              code: 'UNLIKE_UNITS_CONSTRAINT',
              index: i,
              error:
                'budget_sum combining unlike units (' +
                formatUnitLabel(unlikePair[0].unit) +
                ' and ' +
                formatUnitLabel(unlikePair[1].unit) +
                ') with weights requires an explicit target unit.'
            };
          }
          targetUnit = explicitUnit !== '' ? explicitUnit : firstUnit;
        }

        const boundParts = [];
        if (hasMin) boundParts.push('>= ' + min);
        if (hasMax) boundParts.push('<= ' + max);
        const defaultLabel =
          'Sum(' +
          nodes.map(function (n) { return n.name || n.id; }).join(' + ') +
          ') ' +
          boundParts.join(' & ') +
          (targetUnit ? ' ' + targetUnit : '');
        const label =
          typeof c.label === 'string' && c.label.trim() !== '' ? c.label.trim() : defaultLabel;

        normalized.push({
          type: 'budget_sum',
          nodeIds: nodes.map(function (n) { return n.id; }),
          weights,
          min,
          max,
          unit: targetUnit,
          label
        });
        continue;
      }

      return {
        ok: false,
        code: 'UNKNOWN_CONSTRAINT_TYPE',
        index: i,
        error: 'Unsupported constraint type "' + c.type + '". Supported types: variable_bound, budget_sum.'
      };
    }

    return { ok: true, constraints: normalized };
  }

  function evaluateConstraints(constraints, evaluatedValues, tolerance) {
    let allPassed = true;
    const failedIndices = [];
    const failedLabels = [];
    const details = [];

    for (let i = 0; i < constraints.length; i += 1) {
      const c = constraints[i];
      if (c.type === 'variable_bound') {
        const actual = normalizeZero(evaluatedValues[c.nodeId]);
        let passed = false;
        let margin = 0;
        if (c.op === '>=') {
          margin = actual - c.value;
          passed = actual >= c.value - tolerance;
        } else if (c.op === '<=') {
          margin = c.value - actual;
          passed = actual <= c.value + tolerance;
        } else {
          margin = -Math.abs(actual - c.value);
          passed = Math.abs(actual - c.value) <= tolerance;
        }
        details.push({
          type: c.type,
          label: c.label,
          nodeId: c.nodeId,
          unit: c.unit,
          actual,
          target: c.value,
          op: c.op,
          margin: normalizeZero(margin),
          passed
        });
        if (!passed) {
          allPassed = false;
          failedIndices.push(i);
          failedLabels.push(c.label);
        }
      } else if (c.type === 'budget_sum') {
        let sum = 0;
        for (let j = 0; j < c.nodeIds.length; j += 1) {
          const nid = c.nodeIds[j];
          sum += c.weights[nid] * evaluatedValues[nid];
        }
        sum = normalizeZero(sum);
        let passed = true;
        if (c.min !== null && sum < c.min - tolerance) passed = false;
        if (c.max !== null && sum > c.max + tolerance) passed = false;
        details.push({
          type: c.type,
          label: c.label,
          nodeIds: c.nodeIds.slice(),
          unit: c.unit,
          actual: sum,
          min: c.min,
          max: c.max,
          passed
        });
        if (!passed) {
          allPassed = false;
          failedIndices.push(i);
          failedLabels.push(c.label);
        }
      }
    }

    return { passed: allPassed, failedIndices, failedLabels, details };
  }

  /* =========================================================================
   * 6. Deterministic Exhaustive Optimization
   * ========================================================================= */

  function validateFixedOverrides(nodeById, rawFixed, decisionNodeIds) {
    const normalized = {};
    if (rawFixed === undefined || rawFixed === null) {
      return { ok: true, fixedOverrides: normalized };
    }
    if (!isPlainObject(rawFixed)) {
      return {
        ok: false,
        code: 'INVALID_FIXED_OVERRIDES',
        error: 'fixedOverrides must be a plain object.'
      };
    }

    const keys = Object.keys(rawFixed).sort(cmpStr);
    for (let i = 0; i < keys.length; i += 1) {
      const nodeId = keys[i];
      if (!isSafeKey(nodeId)) {
        return {
          ok: false,
          code: 'INVALID_FIXED_OVERRIDE_KEY',
          error: 'Forbidden or invalid key in fixedOverrides.'
        };
      }
      const node = nodeById.get(nodeId);
      if (!node) {
        return {
          ok: false,
          code: 'UNKNOWN_FIXED_OVERRIDE_NODE',
          nodeId,
          error: 'fixedOverrides references unknown node "' + nodeId + '".'
        };
      }
      if (!OVERRIDABLE_ROLES.has(node.role)) {
        return {
          ok: false,
          code: 'INVALID_FIXED_OVERRIDE_ROLE',
          nodeId,
          role: node.role,
          error:
            'Cannot fix "' +
            (node.name || node.id) +
            '" with role "' +
            node.role +
            '"; only intervention and context variables can be set.'
        };
      }
      if (decisionNodeIds.has(nodeId)) {
        return {
          ok: false,
          code: 'FIXED_DECISION_OVERLAP',
          nodeId,
          error:
            'Variable "' +
            (node.name || node.id) +
            '" cannot be in both fixedOverrides and decisionVariables; remove it from fixedOverrides to optimize it.'
        };
      }
      const parsed = extractDoValue(rawFixed[nodeId]);
      if (!parsed.ok) {
        return {
          ok: false,
          code: 'INVALID_FIXED_OVERRIDE_VALUE',
          nodeId,
          error: 'Invalid fixedOverrides value for "' + nodeId + '": ' + parsed.error
        };
      }
      normalized[nodeId] = { mode: 'do', value: parsed.value };
    }
    return { ok: true, fixedOverrides: normalized };
  }

  function optimizeInterventions(modelV1, config, hooks) {
    const nodeCheck = buildNodeMap(modelV1);
    if (!nodeCheck.ok) return nodeCheck;
    const nodeById = nodeCheck.nodeById;

    // Validate acyclic model via CausalEngine.order
    try {
      Engine.order(modelV1);
    } catch (err) {
      return {
        ok: false,
        code: 'INVALID_MODEL',
        error: err && err.message ? err.message : String(err)
      };
    }

    if (!isPlainObject(config)) {
      return { ok: false, code: 'INVALID_CONFIG', error: 'Optimization config must be a plain object.' };
    }

    if (!isSafeKey(config.objectiveNodeId) || !nodeById.has(config.objectiveNodeId)) {
      return {
        ok: false,
        code: 'INVALID_OBJECTIVE',
        error: 'Objective node "' + String(config.objectiveNodeId) + '" does not exist in the model.'
      };
    }
    const objectiveNode = nodeById.get(config.objectiveNodeId);

    if (!VALID_DIRECTIONS.has(config.direction)) {
      return {
        ok: false,
        code: 'INVALID_DIRECTION',
        error: 'Optimization direction must be "maximize" or "minimize".'
      };
    }
    const direction = config.direction;

    const tolerance =
      config.tolerance === undefined || config.tolerance === null
        ? DEFAULT_TOLERANCE
        : config.tolerance;
    if (!isFiniteNumber(tolerance) || tolerance < 0) {
      return {
        ok: false,
        code: 'INVALID_TOLERANCE',
        error: 'Tolerance must be a non-negative finite number.'
      };
    }

    const maxCombinations =
      config.maxCombinations === undefined || config.maxCombinations === null
        ? DEFAULT_MAX_COMBINATIONS
        : config.maxCombinations;

    const topK =
      config.topK === undefined || config.topK === null
        ? DEFAULT_TOP_K
        : config.topK;
    if (!Number.isInteger(topK) || topK < 1) {
      return { ok: false, code: 'INVALID_TOP_K', error: 'topK must be a positive integer.' };
    }

    // Resolve and evaluate reference scenario
    const refRes = resolveReferenceScenario(modelV1, config.referenceScenarioId);
    if (!refRes.ok) return refRes;
    const refScenario = refRes.scenario;

    let referenceEvaluation;
    try {
      referenceEvaluation = Engine.evaluate(modelV1, refScenario.overrides);
    } catch (err) {
      return {
        ok: false,
        code: 'REFERENCE_EVALUATION_FAILED',
        error:
          'Failed to evaluate reference scenario "' +
          refScenario.name +
          '": ' +
          (err && err.message ? err.message : String(err))
      };
    }
    const referenceObjectiveValue = normalizeZero(referenceEvaluation[objectiveNode.id]);

    // Expand and validate candidate grid (strict role gate + pre-enumeration cap)
    const grid = expandCandidateGrid(modelV1, config.decisionVariables, maxCombinations);
    if (!grid.ok) return grid;

    const decisionNodeIds = new Set(grid.variables.map(function (v) { return v.nodeId; }));
    const fixedRes = validateFixedOverrides(nodeById, config.fixedOverrides, decisionNodeIds);
    if (!fixedRes.ok) return fixedRes;
    const fixedOverrides = fixedRes.fixedOverrides;

    const constraintRes = validateConstraints(modelV1, config.constraints);
    if (!constraintRes.ok) return constraintRes;
    const constraints = constraintRes.constraints;

    const fingerprint = computeOptimizerFingerprint(modelV1, {
      referenceScenarioId: refScenario.id,
      fixedOverrides,
      decisionVariables: config.decisionVariables,
      objectiveNodeId: objectiveNode.id,
      direction,
      constraints: config.constraints || [],
      tolerance,
      maxCombinations
    });

    const totalCombinations = grid.totalCombinations;
    const variables = grid.variables;
    const numVars = variables.length;
    const indices = new Array(numVars).fill(0);
    const fixedKeys = Object.keys(fixedOverrides);

    const shouldCancel = hooks && typeof hooks.shouldCancel === 'function' ? hooks.shouldCancel : null;
    const onProgress = hooks && typeof hooks.onProgress === 'function' ? hooks.onProgress : null;

    let evaluatedCount = 0;
    let feasibleCount = 0;
    let constraintFailedCount = 0;
    let domainInvalidCount = 0;
    const domainInvalidSamples = [];
    const constraintFailureCounts = new Array(constraints.length).fill(0);
    const feasibleCandidates = [];
    let strictBestObjective = direction === 'maximize' ? -Infinity : Infinity;

    for (let comboIndex = 0; comboIndex < totalCombinations; comboIndex += 1) {
      if (shouldCancel && shouldCancel()) {
        return {
          ok: false,
          cancelled: true,
          status: 'cancelled',
          evaluatedCount,
          totalCombinations,
          counts: {
            total: totalCombinations,
            evaluated: evaluatedCount,
            feasible: feasibleCount,
            constraintFailed: constraintFailedCount,
            domainInvalid: domainInvalidCount
          },
          fingerprint,
          caveat: STRUCTURAL_CAVEAT,
          reason:
            'Optimization cancelled after evaluating ' +
            evaluatedCount +
            ' of ' +
            totalCombinations +
            ' combinations.'
        };
      }

      const decisionValues = {};
      const decisionOverrides = {};
      const overrides = {};

      for (let f = 0; f < fixedKeys.length; f += 1) {
        const fk = fixedKeys[f];
        overrides[fk] = { mode: 'do', value: fixedOverrides[fk].value };
      }
      for (let v = 0; v < numVars; v += 1) {
        const variable = variables[v];
        const val = variable.values[indices[v]];
        decisionValues[variable.nodeId] = val;
        decisionOverrides[variable.nodeId] = { mode: 'do', value: val };
        overrides[variable.nodeId] = { mode: 'do', value: val };
      }

      evaluatedCount += 1;

      let evalValues = null;
      let evalError = null;
      try {
        evalValues = Engine.evaluate(modelV1, overrides);
      } catch (err) {
        evalError = err;
      }

      if (evalError !== null) {
        domainInvalidCount += 1;
        if (domainInvalidSamples.length < MAX_DOMAIN_INVALID_SAMPLES) {
          domainInvalidSamples.push({
            index: comboIndex,
            decisionValues,
            decisionOverrides,
            code:
              evalError && evalError.message && evalError.message.indexOf('Log response') !== -1
                ? 'LOG_DOMAIN_VIOLATION'
                : 'EVALUATION_ERROR',
            reason: evalError && evalError.message ? evalError.message : String(evalError)
          });
        }
      } else {
        const cEval = evaluateConstraints(constraints, evalValues, tolerance);
        if (!cEval.passed) {
          constraintFailedCount += 1;
          for (let fi = 0; fi < cEval.failedIndices.length; fi += 1) {
            constraintFailureCounts[cEval.failedIndices[fi]] += 1;
          }
        } else {
          feasibleCount += 1;
          const objVal = normalizeZero(evalValues[objectiveNode.id]);
          if (
            (direction === 'maximize' && objVal > strictBestObjective) ||
            (direction === 'minimize' && objVal < strictBestObjective)
          ) {
            strictBestObjective = objVal;
          }
          feasibleCandidates.push({
            index: comboIndex,
            decisionValues,
            decisionOverrides,
            overrides,
            values: evalValues,
            objectiveValue: objVal,
            objectiveDeltaVsReference: normalizeZero(objVal - referenceObjectiveValue),
            constraintResults: cEval.details
          });
        }
      }

      if (onProgress) {
        onProgress({
          evaluated: evaluatedCount,
          total: totalCombinations,
          feasible: feasibleCount,
          constraintFailed: constraintFailedCount,
          domainInvalid: domainInvalidCount
        });
      }

      // Advance odometer in canonical order (last variable increments fastest)
      for (let pos = numVars - 1; pos >= 0; pos -= 1) {
        indices[pos] += 1;
        if (indices[pos] < variables[pos].values.length) {
          break;
        }
        indices[pos] = 0;
      }
    }

    const searchResolution = variables.map(function (v) {
      return {
        nodeId: v.nodeId,
        name: v.name,
        unit: v.unit,
        mode: v.resolution.mode,
        count: v.resolution.count,
        min: v.resolution.min,
        max: v.resolution.max,
        step: v.resolution.step
      };
    });

    const constraintSummary = constraints.map(function (c, idx) {
      return {
        type: c.type,
        label: c.label,
        unit: c.unit,
        failedCount: constraintFailureCounts[idx]
      };
    });

    const counts = {
      total: totalCombinations,
      evaluated: evaluatedCount,
      feasible: feasibleCount,
      constraintFailed: constraintFailedCount,
      domainInvalid: domainInvalidCount
    };

    if (feasibleCount === 0) {
      let reason;
      if (domainInvalidCount === totalCombinations) {
        reason =
          'No feasible grid point found: all ' +
          totalCombinations +
          ' combinations failed domain evaluation (e.g., log-domain restriction).';
      } else if (constraintFailedCount === totalCombinations) {
        reason =
          'No feasible grid point found: all ' +
          totalCombinations +
          ' evaluated combinations violated one or more explicit constraints.';
      } else {
        reason =
          'No feasible grid point found across ' +
          totalCombinations +
          ' combinations (' +
          constraintFailedCount +
          ' failed constraints, ' +
          domainInvalidCount +
          ' invalid domain).';
      }

      return {
        ok: true,
        feasible: false,
        status: 'infeasible',
        best: null,
        ties: [],
        tieCount: 0,
        topFeasible: [],
        objectiveNodeId: objectiveNode.id,
        objectiveNodeName: objectiveNode.name || objectiveNode.id,
        objectiveUnit: typeof objectiveNode.unit === 'string' ? objectiveNode.unit : '',
        direction,
        tolerance,
        referenceScenario: refScenario,
        referenceEvaluation,
        referenceObjectiveValue,
        objectiveDeltaVsReference: null,
        counts,
        domainInvalidSamples,
        constraintSummary,
        fixedOverrides,
        searchResolution,
        fingerprint,
        caveat: STRUCTURAL_CAVEAT,
        reason
      };
    }

    // Partition exact/tolerance ties vs non-ties deterministically.
    // Because feasibleCandidates were collected in canonical enumeration order,
    // sorting by ascending `index` orders strictly by canonical decision vector tuple.
    const allTies = [];
    const nonTies = [];
    for (let i = 0; i < feasibleCandidates.length; i += 1) {
      const cand = feasibleCandidates[i];
      if (Math.abs(cand.objectiveValue - strictBestObjective) <= tolerance) {
        allTies.push(cand);
      } else {
        nonTies.push(cand);
      }
    }

    allTies.sort(function (a, b) { return a.index - b.index; });
    nonTies.sort(function (a, b) {
      const diff =
        direction === 'maximize'
          ? b.objectiveValue - a.objectiveValue
          : a.objectiveValue - b.objectiveValue;
      if (diff !== 0) return diff;
      return a.index - b.index;
    });

    const best = allTies[0];
    const ties = allTies.slice(0, MAX_STORED_TIES);
    const topFeasible = allTies.concat(nonTies).slice(0, topK);

    return {
      ok: true,
      feasible: true,
      status: 'feasible',
      best,
      ties,
      tieCount: allTies.length,
      topFeasible,
      objectiveNodeId: objectiveNode.id,
      objectiveNodeName: objectiveNode.name || objectiveNode.id,
      objectiveUnit: typeof objectiveNode.unit === 'string' ? objectiveNode.unit : '',
      direction,
      tolerance,
      referenceScenario: refScenario,
      referenceEvaluation,
      referenceObjectiveValue,
      objectiveDeltaVsReference: best.objectiveDeltaVsReference,
      counts,
      domainInvalidSamples,
      constraintSummary,
      fixedOverrides,
      searchResolution,
      fingerprint,
      caveat: STRUCTURAL_CAVEAT,
      reason: null
    };
  }

  /* =========================================================================
   * 7. Transactional Scenario Builder & Staleness Check
   * ========================================================================= */

  function slugifyScenarioId(name) {
    const base = String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
    const id = 'opt-' + (base || 'scenario');
    return FORBIDDEN_KEYS.has(id) ? 'opt-scenario' : id;
  }

  function buildScenarioFromRecommendation(modelV1, optResult, scenarioName) {
    const nodeCheck = buildNodeMap(modelV1);
    if (!nodeCheck.ok) {
      throw new Error(nodeCheck.error);
    }
    if (
      !isPlainObject(optResult) ||
      optResult.ok !== true ||
      optResult.feasible !== true ||
      !isPlainObject(optResult.best) ||
      !isPlainObject(optResult.best.decisionOverrides)
    ) {
      throw new Error('Cannot build scenario: optimization result has no feasible recommendation.');
    }

    const name =
      typeof scenarioName === 'string' && scenarioName.trim() !== ''
        ? scenarioName.trim()
        : 'Optimized recommendation';

    const existingIds = new Set();
    if (Array.isArray(modelV1.scenarios)) {
      for (let i = 0; i < modelV1.scenarios.length; i += 1) {
        const s = modelV1.scenarios[i];
        if (isPlainObject(s) && typeof s.id === 'string') {
          existingIds.add(s.id);
        }
      }
    }

    const baseId = slugifyScenarioId(name);
    let id = baseId;
    let suffix = 2;
    while (existingIds.has(id) || FORBIDDEN_KEYS.has(id)) {
      id = baseId + '-' + suffix;
      suffix += 1;
    }

    // Merge fixedOverrides + best.decisionOverrides with explicit { mode: 'do', value }
    const overrides = {};
    if (isPlainObject(optResult.fixedOverrides)) {
      const fKeys = Object.keys(optResult.fixedOverrides).sort(cmpStr);
      for (let i = 0; i < fKeys.length; i += 1) {
        const k = fKeys[i];
        if (!isSafeKey(k)) continue;
        const parsed = extractDoValue(optResult.fixedOverrides[k]);
        if (!parsed.ok) {
          throw new Error('Invalid fixed override for "' + k + '" in optimization result.');
        }
        overrides[k] = { mode: 'do', value: parsed.value };
      }
    }

    const dKeys = Object.keys(optResult.best.decisionOverrides).sort(cmpStr);
    for (let i = 0; i < dKeys.length; i += 1) {
      const k = dKeys[i];
      if (!isSafeKey(k)) continue;
      const parsed = extractDoValue(optResult.best.decisionOverrides[k]);
      if (!parsed.ok) {
        throw new Error('Invalid decision override for "' + k + '" in optimization result.');
      }
      overrides[k] = { mode: 'do', value: parsed.value };
    }

    const scenario = {
      id,
      name,
      isReference: false,
      overrides
    };

    // Validate against CausalEngine.evaluate without mutating modelV1
    const engineOverrides = Schema && typeof Schema.toEngineInterventions === 'function'
      ? Schema.toEngineInterventions(scenario)
      : overrides;
    Engine.evaluate(modelV1, engineOverrides);

    // If modelV1 is a canonical v1 model and CausalSchema is available, validate on a clone
    if (Schema && typeof Schema.validate === 'function' && modelV1.schemaVersion === Schema.SCHEMA_VERSION) {
      const cloned = Engine.clone(modelV1);
      cloned.scenarios = Array.isArray(cloned.scenarios) ? cloned.scenarios.concat([scenario]) : [scenario];
      const check = Schema.validate(cloned);
      if (!check.ok) {
        const first = check.errors && check.errors[0];
        throw new Error(
          'Generated scenario failed canonical v1 schema validation: ' +
            (first ? first.message : 'Unknown schema error.')
        );
      }
    }

    return scenario;
  }

  function isResultStale(modelV1, config, optResult) {
    if (!isPlainObject(optResult) || typeof optResult.fingerprint !== 'string') {
      return true;
    }
    return computeOptimizerFingerprint(modelV1, config) !== optResult.fingerprint;
  }

  const api = {
    OPTIMIZER_VERSION,
    DEFAULT_MAX_COMBINATIONS,
    DEFAULT_TOLERANCE,
    DEFAULT_TOP_K,
    STRUCTURAL_CAVEAT,
    sha256Hex,
    normalizeUnit,
    computeOptimizerFingerprint,
    expandCandidateGrid,
    validateConstraints,
    optimizeInterventions,
    buildScenarioFromRecommendation,
    isResultStale
  };

  if (isNode) {
    module.exports = api;
  } else {
    root.CausalOptimizer = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
