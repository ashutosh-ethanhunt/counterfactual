/* Canonical v1 workspace store & transactional validation for Counterfactual.
 * Zero-dependency UMD module (browser global: CausalWorkspaceStore, Node: module.exports). */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const Engine = isNode ? require('./engine.js') : root.CausalEngine;
  const Schema = isNode ? require('./schema.js') : root.CausalSchema;
  const Graph = isNode ? require('./causal-graph.js') : (root.CausalGraph || null);

  const DEFAULT_LOG_SCALE = (Schema && Schema.DEFAULT_LOG_SCALE) || 5;
  const LAYOUT_MIN = 0;
  const LAYOUT_MAX = 10000;
  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const UNVERIFIED_RECEIPT_WARNING =
    'Imported empirical receipts are preserved as unverified metadata; importing JSON does not verify empirical evidence.';
  const LOG_DOMAIN_SUGGESTION =
    'Adjust the log scale, update scenario overrides, or choose a baseline within the log domain.';

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function isPlainObject(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  function normalizeZero(n) {
    return n === 0 ? 0 : n;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function cloneModel(model) {
    return Engine.clone(model);
  }

  function createSeedModelV1() {
    const legacySeed = Engine.seed();
    const migrated = Schema.migrateToV1(legacySeed, {
      id: 'seed-model',
      title: 'Marketing & revenue model',
      description:
        'Illustrative structural causal model. All relationships are unverified assumptions, not empirical estimates.',
      now: null
    });
    const model = migrated.model;
    const seedRationale = 'Illustrative structural assumption, not an empirical estimate.';

    if (isPlainObject(model.provenance)) {
      model.provenance.rationale = seedRationale;
    }
    if (Array.isArray(model.nodes)) {
      for (const n of model.nodes) {
        if (isPlainObject(n.provenance)) {
          n.provenance.rationale = seedRationale;
        }
      }
    }
    if (Array.isArray(model.edges)) {
      for (const e of model.edges) {
        if (isPlainObject(e.provenance)) {
          e.provenance.rationale = seedRationale;
        }
      }
    }
    return model;
  }

  function getScenarioInterventions(scenario) {
    if (!isPlainObject(scenario)) {
      throw new TypeError('Scenario must be a plain object');
    }
    return Schema.toEngineInterventions(scenario);
  }

  function computeEdgeContribution(edge, fromVal, fromBase) {
    if (!edge || typeof edge !== 'object') return null;
    if (
      typeof fromVal !== 'number' || !Number.isFinite(fromVal) ||
      typeof fromBase !== 'number' || !Number.isFinite(fromBase) ||
      typeof edge.coefficient !== 'number' || !Number.isFinite(edge.coefficient)
    ) {
      return null;
    }
    const diff = fromVal - fromBase;
    if (edge.transform === 'log') {
      const scale = (edge.scale === undefined || edge.scale === null) ? DEFAULT_LOG_SCALE : edge.scale;
      if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0 || diff <= -scale) {
        return null;
      }
      const val = edge.coefficient * Math.log1p(diff / scale);
      return Number.isFinite(val) ? normalizeZero(val) : null;
    }
    if (edge.transform === 'linear') {
      const val = edge.coefficient * diff;
      return Number.isFinite(val) ? normalizeZero(val) : null;
    }
    return null;
  }

  function suggestForSchemaError(err) {
    const code = err && err.code;
    if (code === 'UNSUPPORTED_SCHEMA_VERSION') {
      return 'Open this file in a newer version of Counterfactual that supports this schemaVersion.';
    }
    if (code === 'GRAPH_CYCLE') {
      return 'Remove or reverse a relationship so the graph is acyclic (DAG).';
    }
    if (code === 'INVALID_LOG_SCALE' || code === 'INVALID_EDGE_SCALE') {
      return 'Set the relationship scale to a positive finite number.';
    }
    if (code === 'PROTOTYPE_POLLUTION') {
      return 'Remove forbidden property names (__proto__, constructor, prototype) from the model JSON.';
    }
    return 'Fix the reported schema issue and try again.';
  }

  function diagnoseEvaluationFailure(modelV1, interventions, err) {
    const message = err && err.message ? err.message : String(err);
    const nodesById = Object.create(null);
    for (const n of modelV1.nodes) {
      nodesById[n.id] = n;
    }

    const isLogDomainError = message.indexOf('Log response requires a change greater than') !== -1;
    if (isLogDomainError) {
      try {
        const sorted = Engine.order(modelV1);
        const vals = Object.create(null);
        for (const id of sorted) {
          const n = nodesById[id];
          if (hasOwn(interventions, id)) {
            vals[id] = interventions[id];
            continue;
          }
          let v = n.base;
          const incoming = modelV1.edges.filter(e => e.to === id);
          for (const e of incoming) {
            const diff = vals[e.from] - nodesById[e.from].base;
            if (e.transform === 'log') {
              const scale = (e.scale === undefined || e.scale === null) ? DEFAULT_LOG_SCALE : e.scale;
              if (diff <= -scale) {
                const fromName = nodesById[e.from].name || e.from;
                const toName = n.name || e.to;
                return {
                  code: 'LOG_DOMAIN_VIOLATION',
                  edgeId: e.id,
                  fromNodeId: e.from,
                  toNodeId: e.to,
                  scale,
                  diff: normalizeZero(diff),
                  edgeLabel: fromName + ' → ' + toName + ' (scale ' + scale + ')',
                  message,
                  suggestion: LOG_DOMAIN_SUGGESTION
                };
              }
              v += e.coefficient * Math.log1p(diff / scale);
            } else {
              v += e.coefficient * diff;
            }
          }
          vals[id] = v;
        }
      } catch (_ignore) {
        // Fall through to generic log-domain descriptor below
      }
      return {
        code: 'LOG_DOMAIN_VIOLATION',
        edgeId: null,
        fromNodeId: null,
        toNodeId: null,
        scale: null,
        diff: null,
        edgeLabel: null,
        message,
        suggestion: LOG_DOMAIN_SUGGESTION
      };
    }

    if (message.indexOf('positive finite scale') !== -1) {
      return {
        code: 'INVALID_LOG_SCALE',
        edgeId: null,
        fromNodeId: null,
        toNodeId: null,
        scale: null,
        diff: null,
        edgeLabel: null,
        message,
        suggestion: 'Set the log response scale to a positive finite number.'
      };
    }

    if (message.indexOf('Non-finite model result') !== -1) {
      return {
        code: 'NON_FINITE_RESULT',
        edgeId: null,
        fromNodeId: null,
        toNodeId: null,
        scale: null,
        diff: null,
        edgeLabel: null,
        message,
        suggestion: 'Reduce extreme coefficients, baselines, or scenario override values.'
      };
    }

    return {
      code: 'EVALUATION_ERROR',
      edgeId: null,
      fromNodeId: null,
      toNodeId: null,
      scale: null,
      diff: null,
      edgeLabel: null,
      message,
      suggestion: 'Review the model equations and scenario overrides.'
    };
  }

  function buildFailureSummary(failures) {
    if (!failures || failures.length === 0) return '';
    const names = [];
    const seenNames = new Set();
    const edgeLabels = [];
    const seenEdges = new Set();
    const suggestions = [];
    const seenSuggestions = new Set();

    for (const f of failures) {
      if (f.scenarioName && !seenNames.has(f.scenarioName)) {
        seenNames.add(f.scenarioName);
        names.push(f.scenarioName);
      }
      if (f.edgeLabel && !seenEdges.has(f.edgeLabel)) {
        seenEdges.add(f.edgeLabel);
        edgeLabels.push(f.edgeLabel);
      }
      if (f.suggestion && !seenSuggestions.has(f.suggestion)) {
        seenSuggestions.add(f.suggestion);
        suggestions.push(f.suggestion);
      }
    }

    if (names.length === 0) {
      return failures[0].message + (suggestions.length ? ' ' + suggestions[0] : '');
    }

    const scenarioPart = names.length === 1
      ? 'Scenario "' + names[0] + '" failed validation'
      : names.length + ' scenarios failed validation (' + names.join(', ') + ')';
    const detailPart = edgeLabels.length > 0
      ? edgeLabels.join('; ') + ': ' + failures[0].message
      : failures[0].message;
    const suggestionPart = suggestions.length > 0 ? ' ' + suggestions[0] : '';

    return scenarioPart + ': ' + detailPart + '.' + suggestionPart;
  }

  function validateAllScenarios(modelV1) {
    const schemaCheck = Schema.validate(modelV1);
    if (!schemaCheck.ok) {
      const schemaErrors = schemaCheck.errors || [];
      const failures = schemaErrors.map(err => ({
        scenarioId: null,
        scenarioName: null,
        edgeId: null,
        edgeLabel: null,
        fromNodeId: null,
        toNodeId: null,
        code: err.code || 'SCHEMA_INVALID',
        path: err.path || '',
        message: err.message,
        suggestion: suggestForSchemaError(err)
      }));
      return {
        ok: false,
        schemaErrors,
        evaluationsByScenarioId: {},
        failures,
        summaryMessage: buildFailureSummary(failures),
        warnings: schemaCheck.warnings || []
      };
    }

    const evaluationsByScenarioId = {};
    const failures = [];

    let hasEmptyScenario = false;
    const scenarioInterventions = modelV1.scenarios.map(s => {
      const interventions = getScenarioInterventions(s);
      if (Object.keys(interventions).length === 0) {
        hasEmptyScenario = true;
      }
      return { scenario: s, interventions };
    });

    // Always validate the un-intervened Reference baseline ({})
    if (!hasEmptyScenario) {
      try {
        Engine.evaluate(modelV1, {});
      } catch (err) {
        const diag = diagnoseEvaluationFailure(modelV1, {}, err);
        failures.push({
          scenarioId: 'reference',
          scenarioName: 'Reference',
          ...diag
        });
      }
    }

    for (const item of scenarioInterventions) {
      const s = item.scenario;
      try {
        evaluationsByScenarioId[s.id] = Engine.evaluate(modelV1, item.interventions);
      } catch (err) {
        const diag = diagnoseEvaluationFailure(modelV1, item.interventions, err);
        failures.push({
          scenarioId: s.id,
          scenarioName: s.name || s.id,
          ...diag
        });
      }
    }

    return {
      ok: failures.length === 0,
      schemaErrors: [],
      evaluationsByScenarioId,
      failures,
      summaryMessage: buildFailureSummary(failures),
      warnings: schemaCheck.warnings || []
    };
  }

  function loadWorkspaceModel(rawStoredString) {
    if (
      rawStoredString === null ||
      rawStoredString === undefined ||
      (typeof rawStoredString === 'string' && rawStoredString.trim() === '')
    ) {
      return {
        model: createSeedModelV1(),
        status: 'seeded',
        migratedFrom: null,
        warnings: [],
        recovery: null
      };
    }

    if (typeof rawStoredString !== 'string') {
      return {
        model: createSeedModelV1(),
        status: 'recovered',
        migratedFrom: null,
        warnings: [],
        recovery: {
          rawText: String(rawStoredString),
          reason: 'Saved workspace data was not a JSON string.',
          code: 'INVALID_STORAGE_TYPE',
          canExportRaw: true
        }
      };
    }

    const parsed = Schema.parseAndValidate(rawStoredString);
    if (!parsed.ok) {
      const errors = parsed.errors || [];
      const first = errors[0] || { code: 'INVALID_SCHEMA', message: 'Saved model failed schema validation.' };
      return {
        model: createSeedModelV1(),
        status: 'recovered',
        migratedFrom: null,
        warnings: [],
        recovery: {
          rawText: rawStoredString,
          reason: first.message,
          code: first.code || 'INVALID_SCHEMA',
          errors,
          canExportRaw: true
        }
      };
    }

    const scenarioCheck = validateAllScenarios(parsed.model);
    if (!scenarioCheck.ok) {
      const firstFailure = scenarioCheck.failures[0];
      return {
        model: createSeedModelV1(),
        status: 'recovered',
        migratedFrom: null,
        warnings: [],
        recovery: {
          rawText: rawStoredString,
          reason: scenarioCheck.summaryMessage,
          code: (firstFailure && firstFailure.code) || 'INVALID_SCENARIO_EVALUATION',
          failures: scenarioCheck.failures,
          canExportRaw: true
        }
      };
    }

    const migratedFrom = parsed.migratedFrom === 0 ? 0 : null;
    return {
      model: parsed.model,
      status: migratedFrom === 0 ? 'migrated' : 'loaded',
      migratedFrom,
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
      recovery: null
    };
  }

  function prepareImport(jsonText) {
    const parsed = Schema.parseAndValidate(jsonText);
    if (!parsed.ok) {
      const errors = parsed.errors || [];
      return {
        ok: false,
        error: errors[0] ? errors[0].message : 'Import failed schema validation.',
        errors,
        failures: errors.map(err => ({
          code: err.code || 'SCHEMA_INVALID',
          path: err.path || '',
          message: err.message,
          suggestion: suggestForSchemaError(err)
        }))
      };
    }

    const scenarioCheck = validateAllScenarios(parsed.model);
    if (!scenarioCheck.ok) {
      return {
        ok: false,
        error: scenarioCheck.summaryMessage,
        errors: scenarioCheck.schemaErrors || [],
        failures: scenarioCheck.failures
      };
    }

    const digest = Graph && typeof Graph.graphDigest === 'function'
      ? Graph.graphDigest(parsed.model)
      : null;

    let receiptCount = 0;
    for (const e of parsed.model.edges) {
      if (e.empiricalReceipt !== null && e.empiricalReceipt !== undefined) {
        receiptCount += 1;
      }
    }

    const warnings = Array.isArray(parsed.warnings) ? parsed.warnings.slice() : [];
    const unverifiedReceiptWarning = receiptCount > 0 ? UNVERIFIED_RECEIPT_WARNING : null;
    if (unverifiedReceiptWarning) {
      warnings.push({
        code: 'UNVERIFIED_EMPIRICAL_RECEIPT',
        path: 'edges',
        message: unverifiedReceiptWarning
      });
    }

    return {
      ok: true,
      model: parsed.model,
      preview: {
        title: parsed.model.meta && parsed.model.meta.title
          ? parsed.model.meta.title
          : 'Untitled causal model',
        nodeCount: parsed.model.nodes.length,
        edgeCount: parsed.model.edges.length,
        scenarioCount: parsed.model.scenarios.length,
        migratedFrom: parsed.migratedFrom === 0 ? 0 : null,
        warnings,
        receiptCount,
        unverifiedReceiptWarning,
        digest
      }
    };
  }

  function exportWorkspaceJson(modelV1, viewport) {
    if (!isPlainObject(modelV1)) {
      throw new TypeError('Model must be a plain object');
    }
    const cloned = cloneModel(modelV1);
    if (viewport !== undefined && viewport !== null) {
      if (!isPlainObject(viewport)) {
        throw new TypeError('Viewport must be a plain object');
      }
      if (!isPlainObject(cloned.layout)) {
        cloned.layout = { positions: {}, viewport: { zoom: 1, panX: 0, panY: 0 } };
      }
      const existing = isPlainObject(cloned.layout.viewport)
        ? cloned.layout.viewport
        : { zoom: 1, panX: 0, panY: 0 };
      const zoom = hasOwn(viewport, 'zoom') ? viewport.zoom : existing.zoom;
      const panX = hasOwn(viewport, 'panX') ? viewport.panX : existing.panX;
      const panY = hasOwn(viewport, 'panY') ? viewport.panY : existing.panY;
      if (
        typeof zoom !== 'number' || !Number.isFinite(zoom) ||
        typeof panX !== 'number' || !Number.isFinite(panX) ||
        typeof panY !== 'number' || !Number.isFinite(panY)
      ) {
        throw new Error('Viewport zoom, panX, and panY must be finite numbers.');
      }
      cloned.layout.viewport = {
        zoom: normalizeZero(zoom),
        panX: normalizeZero(panX),
        panY: normalizeZero(panY)
      };
    }
    return Schema.serialize(cloned, { pretty: true });
  }

  function getNodePosition(modelV1, nodeId) {
    if (
      !isPlainObject(modelV1) ||
      !isPlainObject(modelV1.layout) ||
      !isPlainObject(modelV1.layout.positions) ||
      typeof nodeId !== 'string' ||
      FORBIDDEN_KEYS.has(nodeId)
    ) {
      return null;
    }
    if (!hasOwn(modelV1.layout.positions, nodeId)) return null;
    const pos = modelV1.layout.positions[nodeId];
    if (
      !isPlainObject(pos) ||
      typeof pos.x !== 'number' || !Number.isFinite(pos.x) ||
      typeof pos.y !== 'number' || !Number.isFinite(pos.y)
    ) {
      return null;
    }
    return { x: normalizeZero(pos.x), y: normalizeZero(pos.y) };
  }

  function setNodePosition(modelV1, nodeId, x, y) {
    if (!isPlainObject(modelV1)) {
      throw new TypeError('Model must be a plain object');
    }
    if (typeof nodeId !== 'string' || nodeId.trim() === '' || FORBIDDEN_KEYS.has(nodeId)) {
      throw new Error('Invalid node ID for layout position.');
    }
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
      throw new Error('Node position coordinates must be finite numbers.');
    }
    if (!isPlainObject(modelV1.layout)) {
      modelV1.layout = { positions: {}, viewport: { zoom: 1, panX: 0, panY: 0 } };
    }
    if (!isPlainObject(modelV1.layout.positions)) {
      modelV1.layout.positions = {};
    }
    const nextPos = {
      x: normalizeZero(clamp(x, LAYOUT_MIN, LAYOUT_MAX)),
      y: normalizeZero(clamp(y, LAYOUT_MIN, LAYOUT_MAX))
    };
    modelV1.layout.positions[nodeId] = nextPos;
    return { x: nextPos.x, y: nextPos.y };
  }

  function normalizeProvenance(input) {
    const sourceTypes = Schema.SOURCE_TYPES;
    const strengths = Schema.STRENGTHS;

    if (input === undefined || input === null) {
      return {
        sourceType: 'assumption',
        citation: '',
        strength: 'low',
        rationale: '',
        updatedAt: null
      };
    }
    if (!isPlainObject(input)) {
      throw new TypeError('Provenance must be a plain object.');
    }

    const rawSourceType = input.sourceType === undefined || input.sourceType === null || input.sourceType === ''
      ? 'assumption'
      : input.sourceType;
    if (typeof rawSourceType !== 'string' || !sourceTypes.includes(rawSourceType)) {
      throw new Error('Invalid sourceType "' + String(rawSourceType) + '". Expected one of: ' + sourceTypes.join(', ') + '.');
    }

    const rawStrength = input.strength === undefined || input.strength === null || input.strength === ''
      ? 'low'
      : input.strength;
    if (typeof rawStrength !== 'string' || !strengths.includes(rawStrength)) {
      throw new Error('Invalid strength "' + String(rawStrength) + '". Expected one of: ' + strengths.join(', ') + '.');
    }

    if (input.citation !== undefined && input.citation !== null && typeof input.citation !== 'string') {
      throw new Error('Provenance citation must be a string.');
    }
    if (input.rationale !== undefined && input.rationale !== null && typeof input.rationale !== 'string') {
      throw new Error('Provenance rationale must be a string.');
    }
    if (input.updatedAt !== undefined && input.updatedAt !== null && typeof input.updatedAt !== 'string') {
      throw new Error('Provenance updatedAt must be a string or null.');
    }

    return {
      sourceType: rawSourceType,
      citation: input.citation ? input.citation.trim() : '',
      strength: rawStrength,
      rationale: input.rationale ? input.rationale.trim() : '',
      updatedAt: input.updatedAt === undefined ? null : input.updatedAt
    };
  }

  function isEmptyBoundInput(value) {
    return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
  }

  function parseBoundNumber(value, label) {
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw new Error(label + ' bound must be a finite number.');
      }
      return normalizeZero(value);
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) {
        throw new Error(label + ' bound must be a finite number.');
      }
      return normalizeZero(parsed);
    }
    throw new Error(label + ' bound must be a finite number.');
  }

  function normalizeBoundsInput(minRaw, maxRaw) {
    const minEmpty = isEmptyBoundInput(minRaw);
    const maxEmpty = isEmptyBoundInput(maxRaw);
    if (minEmpty && maxEmpty) return null;
    if (minEmpty || maxEmpty) {
      throw new Error('Both lower and upper bounds are required, or leave both empty.');
    }
    const min = parseBoundNumber(minRaw, 'Lower');
    const max = parseBoundNumber(maxRaw, 'Upper');
    if (min > max) {
      throw new Error('Lower bound (' + min + ') must be less than or equal to upper bound (' + max + ').');
    }
    return { min, max };
  }

  const api = {
    UNVERIFIED_RECEIPT_WARNING,
    createSeedModelV1,
    getScenarioInterventions,
    computeEdgeContribution,
    validateAllScenarios,
    loadWorkspaceModel,
    prepareImport,
    exportWorkspaceJson,
    getNodePosition,
    setNodePosition,
    normalizeProvenance,
    normalizeBoundsInput
  };

  if (isNode) {
    module.exports = api;
  } else {
    root.CausalWorkspaceStore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
