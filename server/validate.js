'use strict';

const Schema = require('../schema.js');
const WorkspaceStoreHelper = require('../workspace-store.js');
const Graph = require('../causal-graph.js');

const MAX_TITLE_LENGTH = 160;
const WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9_-]{2,63}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SOURCE_TYPE_SET = new Set(Schema.SOURCE_TYPES || ['assumption', 'literature', 'experiment', 'observational_estimate']);
const STRENGTH_SET = new Set(Schema.STRENGTHS || ['low', 'medium', 'high']);

const PROHIBITED_DATA_KEYS = new Set([
  'rawDataset',
  'rawData',
  'datasetRows',
  'rows',
  'records',
  'unitIds',
  'datasetSession',
  'empiricalSession',
  'optimizerSession',
  'experimentSession',
  'assignments',
  'csvText',
  'uploadedFile',
  'rawCsv',
  'rawJson'
]);

const MODEL_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'meta',
  'provenance',
  'nodes',
  'edges',
  'scenarios',
  'layout'
]);

const META_ALLOWED_KEYS = new Set([
  'id',
  'title',
  'description',
  'createdAt',
  'updatedAt'
]);

const PROVENANCE_ALLOWED_KEYS = new Set([
  'sourceType',
  'citation',
  'strength',
  'rationale',
  'updatedAt'
]);

const NODE_ALLOWED_KEYS = new Set([
  'id',
  'name',
  'role',
  'unit',
  'base',
  'observed',
  'bounds',
  'note',
  'provenance'
]);

const EDGE_ALLOWED_KEYS = new Set([
  'id',
  'from',
  'to',
  'coefficient',
  'transform',
  'scale',
  'bounds',
  'note',
  'provenance',
  'empiricalReceipt',
  'assumptionSnapshot'
]);

const SCENARIO_ALLOWED_KEYS = new Set([
  'id',
  'name',
  'isReference',
  'overrides'
]);

const OVERRIDE_ALLOWED_KEYS = new Set(['mode', 'value']);
const BOUNDS_ALLOWED_KEYS = new Set(['min', 'max']);
const LAYOUT_ALLOWED_KEYS = new Set(['positions', 'viewport']);
const POSITION_ALLOWED_KEYS = new Set(['x', 'y']);
const VIEWPORT_ALLOWED_KEYS = new Set(['zoom', 'panX', 'panY']);

const EMPIRICAL_RECEIPT_ALLOWED_KEYS = new Set([
  'receiptVersion',
  'method',
  'estimator',
  'estimand',
  'treatmentId',
  'outcomeId',
  'adjustmentSet',
  'graphDigest',
  'datasetFingerprint',
  'n',
  'estimate',
  'se',
  'ciLow',
  'ciHigh',
  'pValue',
  'verified',
  'generatedAt',
  'note'
]);

const ASSUMPTION_SNAPSHOT_ALLOWED_KEYS = new Set([
  'coefficient',
  'transform',
  'scale',
  'note',
  'provenance'
]);

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidWorkspaceId(id) {
  return typeof id === 'string' && WORKSPACE_ID_RE.test(id) && !FORBIDDEN_KEYS.has(id);
}

function validateTitle(rawTitle) {
  if (typeof rawTitle !== 'string') {
    return { ok: false, code: 'INVALID_TITLE', message: 'Workspace title must be a string.' };
  }
  const trimmed = rawTitle.trim();
  if (trimmed.length === 0) {
    return { ok: false, code: 'INVALID_TITLE', message: 'Workspace title must not be empty.' };
  }
  if (trimmed.length > MAX_TITLE_LENGTH) {
    return {
      ok: false,
      code: 'INVALID_TITLE',
      message: 'Workspace title must be at most ' + MAX_TITLE_LENGTH + ' characters.'
    };
  }
  return { ok: true, title: trimmed };
}

function scanRawSafety(value, path, seen, errors) {
  if (typeof value !== 'object' || value === null) return;
  if (seen.has(value)) {
    errors.push({
      code: 'CIRCULAR_REFERENCE',
      path,
      message: 'Payload contains a circular reference.'
    });
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      scanRawSafety(value[i], path + '[' + i + ']', seen, errors);
    }
    seen.delete(value);
    return;
  }
  const keys = Object.getOwnPropertyNames(value);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const childPath = path ? path + '.' + key : key;
    if (FORBIDDEN_KEYS.has(key)) {
      errors.push({
        code: 'PROTOTYPE_POLLUTION',
        path: childPath,
        message: 'Forbidden property "' + key + '" is not allowed.'
      });
      continue;
    }
    if (PROHIBITED_DATA_KEYS.has(key)) {
      errors.push({
        code: 'PROHIBITED_DATA_PAYLOAD',
        path: childPath,
        message: 'Prohibited raw dataset or session property "' + key + '" cannot be persisted.'
      });
      continue;
    }
    scanRawSafety(value[key], childPath, seen, errors);
  }
  seen.delete(value);
}

function checkAllowedKeys(obj, allowedSet, path, errors) {
  if (!isPlainObject(obj)) return;
  const keys = Object.getOwnPropertyNames(obj);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const childPath = path ? path + '.' + key : key;
    if (FORBIDDEN_KEYS.has(key)) {
      errors.push({
        code: 'PROTOTYPE_POLLUTION',
        path: childPath,
        message: 'Forbidden property "' + key + '" is not allowed.'
      });
    } else if (PROHIBITED_DATA_KEYS.has(key)) {
      errors.push({
        code: 'PROHIBITED_DATA_PAYLOAD',
        path: childPath,
        message: 'Prohibited raw dataset or session property "' + key + '" cannot be persisted.'
      });
    } else if (!allowedSet.has(key)) {
      errors.push({
        code: 'UNSUPPORTED_FIELD',
        path: childPath,
        message: 'Unsupported property "' + key + '" is not permitted in canonical model storage.'
      });
    }
  }
}

function validateEmpiricalReceipt(receipt, path, errors, nodeIdSet) {
  if (receipt === null || receipt === undefined) return false;
  if (!isPlainObject(receipt)) {
    errors.push({
      code: 'INVALID_EMPIRICAL_RECEIPT',
      path,
      message: 'empiricalReceipt must be null or a plain object.'
    });
    return false;
  }

  checkAllowedKeys(receipt, EMPIRICAL_RECEIPT_ALLOWED_KEYS, path, errors);
  const keys = Object.getOwnPropertyNames(receipt);
  if (keys.length > EMPIRICAL_RECEIPT_ALLOWED_KEYS.size) {
    errors.push({
      code: 'INVALID_EMPIRICAL_RECEIPT',
      path,
      message: 'empiricalReceipt exceeds maximum allowed metadata fields.'
    });
  }

  if (Object.prototype.hasOwnProperty.call(receipt, 'verified') && receipt.verified !== false) {
    errors.push({
      code: 'INVALID_EMPIRICAL_RECEIPT',
      path: path + '.verified',
      message: 'Stored empiricalReceipt metadata must not assert verified: true.'
    });
  }

  const stringFields = ['method', 'estimator', 'estimand', 'treatmentId', 'outcomeId', 'graphDigest', 'datasetFingerprint'];
  for (let i = 0; i < stringFields.length; i += 1) {
    const k = stringFields[i];
    if (Object.prototype.hasOwnProperty.call(receipt, k)) {
      const v = receipt[k];
      if (v !== null && (typeof v !== 'string' || v.length > 200)) {
        errors.push({
          code: 'INVALID_EMPIRICAL_RECEIPT',
          path: path + '.' + k,
          message: k + ' must be a string (<= 200 chars) or null.'
        });
      }
    }
  }

  if (Object.prototype.hasOwnProperty.call(receipt, 'receiptVersion')) {
    const rv = receipt.receiptVersion;
    const validRv = (typeof rv === 'string' && rv.length <= 64) || (typeof rv === 'number' && Number.isInteger(rv) && rv >= 0);
    if (!validRv) {
      errors.push({
        code: 'INVALID_EMPIRICAL_RECEIPT',
        path: path + '.receiptVersion',
        message: 'receiptVersion must be a short string or non-negative integer.'
      });
    }
  }

  if (Object.prototype.hasOwnProperty.call(receipt, 'adjustmentSet')) {
    const adj = receipt.adjustmentSet;
    const validAdj = Array.isArray(adj) &&
      adj.length <= 30 &&
      adj.every(id => typeof id === 'string' && id.length > 0 && id.length <= 128 && (!nodeIdSet || nodeIdSet.has(id)));
    if (!validAdj) {
      errors.push({
        code: 'INVALID_EMPIRICAL_RECEIPT',
        path: path + '.adjustmentSet',
        message: 'adjustmentSet must be an array of at most 30 valid node IDs present in the model.'
      });
    }
  }

  if (Object.prototype.hasOwnProperty.call(receipt, 'n')) {
    if (typeof receipt.n !== 'number' || !Number.isInteger(receipt.n) || receipt.n < 0) {
      errors.push({
        code: 'INVALID_EMPIRICAL_RECEIPT',
        path: path + '.n',
        message: 'n must be a non-negative integer.'
      });
    }
  }

  for (const numKey of ['estimate', 'ciLow', 'ciHigh']) {
    if (Object.prototype.hasOwnProperty.call(receipt, numKey) && !isFiniteNumber(receipt[numKey])) {
      errors.push({
        code: 'INVALID_EMPIRICAL_RECEIPT',
        path: path + '.' + numKey,
        message: numKey + ' must be a finite number.'
      });
    }
  }

  if (
    Object.prototype.hasOwnProperty.call(receipt, 'ciLow') &&
    Object.prototype.hasOwnProperty.call(receipt, 'ciHigh') &&
    isFiniteNumber(receipt.ciLow) &&
    isFiniteNumber(receipt.ciHigh) &&
    receipt.ciLow > receipt.ciHigh
  ) {
    errors.push({
      code: 'INVALID_EMPIRICAL_RECEIPT',
      path: path + '.ciLow',
      message: 'ciLow must be less than or equal to ciHigh.'
    });
  }

  if (Object.prototype.hasOwnProperty.call(receipt, 'se')) {
    if (!isFiniteNumber(receipt.se) || receipt.se < 0) {
      errors.push({
        code: 'INVALID_EMPIRICAL_RECEIPT',
        path: path + '.se',
        message: 'se must be a non-negative finite number.'
      });
    }
  }

  if (Object.prototype.hasOwnProperty.call(receipt, 'pValue')) {
    if (!isFiniteNumber(receipt.pValue) || receipt.pValue < 0 || receipt.pValue > 1) {
      errors.push({
        code: 'INVALID_EMPIRICAL_RECEIPT',
        path: path + '.pValue',
        message: 'pValue must be a finite number in [0, 1].'
      });
    }
  }

  if (Object.prototype.hasOwnProperty.call(receipt, 'generatedAt')) {
    const ga = receipt.generatedAt;
    if (ga !== null && (typeof ga !== 'string' || ga.length > 64)) {
      errors.push({
        code: 'INVALID_EMPIRICAL_RECEIPT',
        path: path + '.generatedAt',
        message: 'generatedAt must be an ISO timestamp string or null.'
      });
    }
  }

  if (Object.prototype.hasOwnProperty.call(receipt, 'note')) {
    if (typeof receipt.note !== 'string' || receipt.note.length > 500) {
      errors.push({
        code: 'INVALID_EMPIRICAL_RECEIPT',
        path: path + '.note',
        message: 'note must be a string of at most 500 characters.'
      });
    }
  }

  return true;
}

function validateAssumptionSnapshot(snap, path, errors) {
  if (snap === null || snap === undefined) return;
  if (!isPlainObject(snap)) {
    errors.push({
      code: 'INVALID_ASSUMPTION_SNAPSHOT',
      path,
      message: 'assumptionSnapshot must be null or a plain object.'
    });
    return;
  }

  checkAllowedKeys(snap, ASSUMPTION_SNAPSHOT_ALLOWED_KEYS, path, errors);

  if (Object.prototype.hasOwnProperty.call(snap, 'coefficient') && !isFiniteNumber(snap.coefficient)) {
    errors.push({
      code: 'INVALID_ASSUMPTION_SNAPSHOT',
      path: path + '.coefficient',
      message: 'assumptionSnapshot.coefficient must be a finite number.'
    });
  }
  if (Object.prototype.hasOwnProperty.call(snap, 'transform') && snap.transform !== 'linear' && snap.transform !== 'log') {
    errors.push({
      code: 'INVALID_ASSUMPTION_SNAPSHOT',
      path: path + '.transform',
      message: 'assumptionSnapshot.transform must be "linear" or "log".'
    });
  }
  if (Object.prototype.hasOwnProperty.call(snap, 'scale')) {
    if (snap.scale !== null && (!isFiniteNumber(snap.scale) || snap.scale <= 0)) {
      errors.push({
        code: 'INVALID_ASSUMPTION_SNAPSHOT',
        path: path + '.scale',
        message: 'assumptionSnapshot.scale must be null or a positive finite number.'
      });
    }
  }
  if (Object.prototype.hasOwnProperty.call(snap, 'note') && typeof snap.note !== 'string') {
    errors.push({
      code: 'INVALID_ASSUMPTION_SNAPSHOT',
      path: path + '.note',
      message: 'assumptionSnapshot.note must be a string.'
    });
  }
  if (Object.prototype.hasOwnProperty.call(snap, 'provenance') && snap.provenance !== null) {
    if (!isPlainObject(snap.provenance)) {
      errors.push({
        code: 'INVALID_ASSUMPTION_SNAPSHOT',
        path: path + '.provenance',
        message: 'assumptionSnapshot.provenance must be a plain object.'
      });
    } else {
      const prov = snap.provenance;
      const provPath = path + '.provenance';
      checkAllowedKeys(prov, PROVENANCE_ALLOWED_KEYS, provPath, errors);
      if (Object.prototype.hasOwnProperty.call(prov, 'sourceType') && !SOURCE_TYPE_SET.has(prov.sourceType)) {
        errors.push({
          code: 'INVALID_ASSUMPTION_SNAPSHOT',
          path: provPath + '.sourceType',
          message: 'assumptionSnapshot.provenance.sourceType must be a valid provenance sourceType.'
        });
      }
      if (Object.prototype.hasOwnProperty.call(prov, 'strength') && !STRENGTH_SET.has(prov.strength)) {
        errors.push({
          code: 'INVALID_ASSUMPTION_SNAPSHOT',
          path: provPath + '.strength',
          message: 'assumptionSnapshot.provenance.strength must be low, medium, or high.'
        });
      }
      if (Object.prototype.hasOwnProperty.call(prov, 'citation') && typeof prov.citation !== 'string') {
        errors.push({
          code: 'INVALID_ASSUMPTION_SNAPSHOT',
          path: provPath + '.citation',
          message: 'assumptionSnapshot.provenance.citation must be a string.'
        });
      }
      if (Object.prototype.hasOwnProperty.call(prov, 'rationale') && typeof prov.rationale !== 'string') {
        errors.push({
          code: 'INVALID_ASSUMPTION_SNAPSHOT',
          path: provPath + '.rationale',
          message: 'assumptionSnapshot.provenance.rationale must be a string.'
        });
      }
      if (
        Object.prototype.hasOwnProperty.call(prov, 'updatedAt') &&
        prov.updatedAt !== null &&
        typeof prov.updatedAt !== 'string'
      ) {
        errors.push({
          code: 'INVALID_ASSUMPTION_SNAPSHOT',
          path: provPath + '.updatedAt',
          message: 'assumptionSnapshot.provenance.updatedAt must be a string or null.'
        });
      }
    }
  }
}

function enforceStrictAllowlists(model, errors, warnings) {
  checkAllowedKeys(model, MODEL_ALLOWED_KEYS, '', errors);
  if (isPlainObject(model.meta)) {
    checkAllowedKeys(model.meta, META_ALLOWED_KEYS, 'meta', errors);
  }
  if (isPlainObject(model.provenance)) {
    checkAllowedKeys(model.provenance, PROVENANCE_ALLOWED_KEYS, 'provenance', errors);
  }

  const nodeIdSet = new Set();
  if (Array.isArray(model.nodes)) {
    for (let i = 0; i < model.nodes.length; i += 1) {
      const n = model.nodes[i];
      const p = 'nodes[' + i + ']';
      if (!isPlainObject(n)) continue;
      if (typeof n.id === 'string') nodeIdSet.add(n.id);
      checkAllowedKeys(n, NODE_ALLOWED_KEYS, p, errors);
      if (isPlainObject(n.bounds)) checkAllowedKeys(n.bounds, BOUNDS_ALLOWED_KEYS, p + '.bounds', errors);
      if (isPlainObject(n.provenance)) checkAllowedKeys(n.provenance, PROVENANCE_ALLOWED_KEYS, p + '.provenance', errors);
    }
  }

  let unverifiedReceiptCount = 0;
  if (Array.isArray(model.edges)) {
    for (let i = 0; i < model.edges.length; i += 1) {
      const e = model.edges[i];
      const p = 'edges[' + i + ']';
      if (!isPlainObject(e)) continue;
      checkAllowedKeys(e, EDGE_ALLOWED_KEYS, p, errors);
      if (isPlainObject(e.bounds)) checkAllowedKeys(e.bounds, BOUNDS_ALLOWED_KEYS, p + '.bounds', errors);
      if (isPlainObject(e.provenance)) checkAllowedKeys(e.provenance, PROVENANCE_ALLOWED_KEYS, p + '.provenance', errors);
      if (e.empiricalReceipt !== null && e.empiricalReceipt !== undefined) {
        if (validateEmpiricalReceipt(e.empiricalReceipt, p + '.empiricalReceipt', errors, nodeIdSet)) {
          unverifiedReceiptCount += 1;
        }
      }
      if (e.assumptionSnapshot !== null && e.assumptionSnapshot !== undefined) {
        validateAssumptionSnapshot(e.assumptionSnapshot, p + '.assumptionSnapshot', errors);
      }
    }
  }

  if (unverifiedReceiptCount > 0) {
    warnings.push({
      code: 'UNVERIFIED_EMPIRICAL_RECEIPT',
      path: 'edges',
      message: 'Stored empiricalReceipt metadata (' + unverifiedReceiptCount + ' edge(s)) is unverified metadata only.'
    });
  }

  if (Array.isArray(model.scenarios)) {
    for (let i = 0; i < model.scenarios.length; i += 1) {
      const s = model.scenarios[i];
      const p = 'scenarios[' + i + ']';
      if (!isPlainObject(s)) continue;
      checkAllowedKeys(s, SCENARIO_ALLOWED_KEYS, p, errors);
      if (isPlainObject(s.overrides)) {
        const oKeys = Object.getOwnPropertyNames(s.overrides);
        for (let j = 0; j < oKeys.length; j += 1) {
          const k = oKeys[j];
          const entry = s.overrides[k];
          if (isPlainObject(entry)) {
            checkAllowedKeys(entry, OVERRIDE_ALLOWED_KEYS, p + '.overrides.' + k, errors);
          }
        }
      }
    }
  }

  if (isPlainObject(model.layout)) {
    checkAllowedKeys(model.layout, LAYOUT_ALLOWED_KEYS, 'layout', errors);
    if (isPlainObject(model.layout.positions)) {
      const pKeys = Object.getOwnPropertyNames(model.layout.positions);
      for (let i = 0; i < pKeys.length; i += 1) {
        const k = pKeys[i];
        const pos = model.layout.positions[k];
        if (isPlainObject(pos)) {
          checkAllowedKeys(pos, POSITION_ALLOWED_KEYS, 'layout.positions.' + k, errors);
        }
      }
    }
    if (isPlainObject(model.layout.viewport)) {
      checkAllowedKeys(model.layout.viewport, VIEWPORT_ALLOWED_KEYS, 'layout.viewport', errors);
    }
  }
}

function validateWorkspaceModel(rawModel, options) {
  const opts = isPlainObject(options) ? options : {};
  const allowLegacy = opts.allowLegacy === true;
  const errors = [];
  const warnings = [];

  if (!isPlainObject(rawModel)) {
    return {
      ok: false,
      errors: [{ code: 'INVALID_MODEL', path: '', message: 'Model must be a plain JSON object.' }],
      warnings: []
    };
  }

  // Step 1: Reject circular refs, forbidden prototype keys, and raw dataset/session keys on raw input first.
  scanRawSafety(rawModel, '', new WeakSet(), errors);
  if (errors.length > 0) {
    return { ok: false, errors, warnings };
  }

  // Step 2: Handle future schema versions non-destructively and optional legacy v0 migration.
  if (
    typeof rawModel.schemaVersion === 'number' &&
    Number.isInteger(rawModel.schemaVersion) &&
    rawModel.schemaVersion > Schema.SCHEMA_VERSION
  ) {
    return {
      ok: false,
      errors: [{
        code: 'UNSUPPORTED_SCHEMA_VERSION',
        path: 'schemaVersion',
        message: 'Unsupported future schemaVersion ' + rawModel.schemaVersion + ' (max supported: ' + Schema.SCHEMA_VERSION + ').'
      }],
      warnings: []
    };
  }

  let candidate = rawModel;
  let migrated = false;
  if (allowLegacy && Schema.isLegacyModel(rawModel)) {
    try {
      const mig = Schema.migrateToV1(rawModel, { now: null });
      candidate = mig.model;
      migrated = true;
      if (Array.isArray(mig.warnings)) {
        for (const w of mig.warnings) warnings.push(w);
      }
    } catch (err) {
      return {
        ok: false,
        errors: [{
          code: 'MIGRATION_FAILED',
          path: '',
          message: err && err.message ? err.message : 'Legacy model migration failed.'
        }],
        warnings
      };
    }
  }

  // Step 3: Require canonical schemaVersion 1 before checking strict v1 property allowlists.
  if (candidate.schemaVersion !== Schema.SCHEMA_VERSION) {
    return {
      ok: false,
      errors: [{
        code: 'INVALID_SCHEMA_VERSION',
        path: 'schemaVersion',
        message: 'schemaVersion must equal ' + Schema.SCHEMA_VERSION + '.'
      }],
      warnings
    };
  }

  enforceStrictAllowlists(candidate, errors, warnings);
  if (errors.length > 0) {
    return { ok: false, errors, warnings };
  }

  // Step 4: Canonical schema validation + all-scenario structural engine validation.
  const allCheck = WorkspaceStoreHelper.validateAllScenarios(candidate);
  if (!allCheck.ok) {
    const outErrors = [];
    if (Array.isArray(allCheck.schemaErrors)) {
      for (const e of allCheck.schemaErrors) outErrors.push(e);
    }
    if (Array.isArray(allCheck.failures)) {
      for (const f of allCheck.failures) {
        outErrors.push({
          code: f.code || 'SCENARIO_VALIDATION_FAILED',
          path: f.scenarioId ? 'scenarios.' + f.scenarioId : 'scenarios',
          message: f.message || 'Scenario validation failed.',
          scenarioName: f.scenarioName || null,
          edgeLabel: f.edgeLabel || null,
          suggestion: f.suggestion || null
        });
      }
    }
    return {
      ok: false,
      errors: outErrors.length > 0 ? outErrors : [{ code: 'VALIDATION_FAILED', path: '', message: allCheck.summary || 'Model validation failed.' }],
      warnings
    };
  }

  if (Array.isArray(allCheck.warnings)) {
    for (const w of allCheck.warnings) warnings.push(w);
  }

  const canonical = JSON.parse(Schema.serialize(candidate, { pretty: false }));
  const graphDigest = Graph.graphDigest(canonical);

  return {
    ok: true,
    model: canonical,
    graphDigest,
    migrated,
    warnings
  };
}

module.exports = {
  MAX_TITLE_LENGTH,
  WORKSPACE_ID_RE,
  FORBIDDEN_KEYS,
  PROHIBITED_DATA_KEYS,
  EMPIRICAL_RECEIPT_ALLOWED_KEYS,
  ASSUMPTION_SNAPSHOT_ALLOWED_KEYS,
  isPlainObject,
  isValidWorkspaceId,
  validateTitle,
  validateWorkspaceModel
};
