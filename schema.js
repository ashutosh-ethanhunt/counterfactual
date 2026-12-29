/* Canonical v1 schema, migration, validation, and legacy adapter for Counterfactual.
 * Pure, zero-dependency UMD module (browser global: CausalSchema, Node: module.exports).
 *
 * Log-response domain restriction:
 *   For every edge with transform === 'log':
 *     - edge.scale MUST be a positive finite number expressed in the source variable's units.
 *     - Structural contribution is: coefficient * Math.log1p(diff / scale),
 *       where diff = sourceValue - sourceBase.
 *     - Domain restriction: diff > -scale (equivalently sourceValue > sourceBase - scale).
 *       At diff === -scale the term diverges to -Infinity; below -scale Math.log1p is undefined (NaN).
 *   For edges with transform === 'linear':
 *     - edge.scale is not required and is omitted on migrated/canonical linear edges.
 *
 * Causal semantics vs. context conditions:
 *   - Nodes with role 'context' represent exogenous contextual conditions.
 *   - Nodes with role 'intervention' represent controllable policy levers.
 *   - Both evaluate via structural override { mode: 'do', value } in v1, which cuts incoming edges
 *     and is explicitly preserved even when value === node.base.
 *   - Canvas coordinates live strictly in layout.positions[nodeId], never on semantic nodes.
 */
(function (root) {
  'use strict';

  const SCHEMA_VERSION = 1;
  const ROLES = Object.freeze(['context', 'intervention', 'mediator', 'outcome', 'objective']);
  const OVERRIDABLE_ROLES = Object.freeze(['context', 'intervention']);
  const TRANSFORMS = Object.freeze(['linear', 'log']);
  const SOURCE_TYPES = Object.freeze(['assumption', 'literature', 'experiment', 'observational_estimate']);
  const STRENGTHS = Object.freeze(['low', 'medium', 'high']);
  const DEFAULT_LOG_SCALE = 5;

  const LAYOUT_MIN = 0;
  const LAYOUT_MAX = 10000;
  const ZOOM_MIN = 0.35;
  const ZOOM_MAX = 1.5;
  const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
  const MAX_ID_LENGTH = 128;

  const ROLE_SET = new Set(ROLES);
  const OVERRIDABLE_ROLE_SET = new Set(OVERRIDABLE_ROLES);
  const TRANSFORM_SET = new Set(TRANSFORMS);
  const SOURCE_TYPE_SET = new Set(SOURCE_TYPES);
  const STRENGTH_SET = new Set(STRENGTHS);
  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  function isPlainObject(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function normalizeNumber(x) {
    if (!isFiniteNumber(x)) {
      throw new TypeError('Expected a finite number');
    }
    return x === 0 ? 0 : x;
  }

  function isValidId(id) {
    return (
      typeof id === 'string' &&
      id.length > 0 &&
      id.length <= MAX_ID_LENGTH &&
      id === id.trim() &&
      !FORBIDDEN_KEYS.has(id)
    );
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function scanSecurity(value, path, seen, errors) {
    if (typeof value !== 'object' || value === null) return;
    if (seen.has(value)) {
      errors.push({
        code: 'CIRCULAR_REFERENCE',
        path,
        message: 'Object graph contains a circular JavaScript reference.'
      });
      return;
    }
    seen.add(value);

    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        scanSecurity(value[i], path + '[' + i + ']', seen, errors);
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
          message: 'Forbidden property name "' + key + '" is not allowed.'
        });
        continue;
      }
      scanSecurity(value[key], childPath, seen, errors);
    }
    seen.delete(value);
  }

  function deepClonePlain(value, seen = new WeakSet()) {
    if (typeof value === 'number') return Number.isFinite(value) ? normalizeNumber(value) : value;
    if (typeof value !== 'object' || value === null) return value;
    if (seen.has(value)) {
      throw new Error('Cannot clone circular JavaScript reference');
    }
    seen.add(value);

    if (Array.isArray(value)) {
      const arr = value.map((item) => deepClonePlain(item, seen));
      seen.delete(value);
      return arr;
    }

    if (!isPlainObject(value)) {
      seen.delete(value);
      throw new TypeError('Expected a plain object');
    }

    const out = {};
    const keys = Object.getOwnPropertyNames(value);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (FORBIDDEN_KEYS.has(key)) {
        seen.delete(value);
        throw new Error('Forbidden property name "' + key + '" is not allowed');
      }
      out[key] = deepClonePlain(value[key], seen);
    }
    seen.delete(value);
    return out;
  }

  function defaultProvenance(rationale, updatedAt) {
    return {
      sourceType: 'assumption',
      citation: '',
      strength: 'low',
      rationale: rationale,
      updatedAt: updatedAt
    };
  }

  function fallbackPosition(index) {
    return {
      x: 60 + (index % 4) * 280,
      y: 80 + Math.floor(index / 4) * 160
    };
  }

  function isLegacyModel(raw) {
    if (!isPlainObject(raw)) return false;
    const version = hasOwn(raw, 'schemaVersion') ? raw.schemaVersion : undefined;
    if (version !== undefined && version !== null && version !== 0) return false;
    return Array.isArray(raw.nodes) && Array.isArray(raw.edges);
  }

  function validateProvenance(prov, path, errors, warnings) {
    if (!isPlainObject(prov)) {
      errors.push({
        code: 'INVALID_PROVENANCE',
        path,
        message: 'Provenance must be a plain object.'
      });
      return;
    }

    if (!SOURCE_TYPE_SET.has(prov.sourceType)) {
      errors.push({
        code: 'INVALID_SOURCE_TYPE',
        path: path + '.sourceType',
        message: 'sourceType must be one of: ' + SOURCE_TYPES.join(', ') + '.'
      });
    }

    if (typeof prov.citation !== 'string') {
      errors.push({
        code: 'INVALID_CITATION',
        path: path + '.citation',
        message: 'citation must be a string.'
      });
    } else if (
      SOURCE_TYPE_SET.has(prov.sourceType) &&
      prov.sourceType !== 'assumption' &&
      prov.citation.trim() === ''
    ) {
      warnings.push({
        code: 'MISSING_CITATION',
        path: path + '.citation',
        message: 'Non-assumption provenance ("' + prov.sourceType + '") should include a citation.'
      });
    }

    if (!STRENGTH_SET.has(prov.strength)) {
      errors.push({
        code: 'INVALID_STRENGTH',
        path: path + '.strength',
        message: 'strength must be one of: ' + STRENGTHS.join(', ') + '.'
      });
    }

    if (typeof prov.rationale !== 'string') {
      errors.push({
        code: 'INVALID_RATIONALE',
        path: path + '.rationale',
        message: 'rationale must be a string.'
      });
    }

    if (prov.updatedAt !== null && typeof prov.updatedAt !== 'string') {
      errors.push({
        code: 'INVALID_TIMESTAMP',
        path: path + '.updatedAt',
        message: 'updatedAt must be a string or null.'
      });
    }
  }

  function validateBounds(bounds, path, errors) {
    if (bounds === null || bounds === undefined) return;
    if (!isPlainObject(bounds)) {
      errors.push({
        code: 'INVALID_BOUNDS',
        path,
        message: 'bounds must be null or a plain object with optional min and max numbers.'
      });
      return;
    }

    const hasMin = bounds.min !== undefined && bounds.min !== null;
    const hasMax = bounds.max !== undefined && bounds.max !== null;

    if (hasMin && !isFiniteNumber(bounds.min)) {
      errors.push({
        code: 'INVALID_BOUNDS',
        path: path + '.min',
        message: 'bounds.min must be a finite number or null.'
      });
    }
    if (hasMax && !isFiniteNumber(bounds.max)) {
      errors.push({
        code: 'INVALID_BOUNDS',
        path: path + '.max',
        message: 'bounds.max must be a finite number or null.'
      });
    }
    if (hasMin && hasMax && isFiniteNumber(bounds.min) && isFiniteNumber(bounds.max) && bounds.min > bounds.max) {
      errors.push({
        code: 'INVALID_BOUNDS',
        path,
        message: 'bounds.min (' + bounds.min + ') must be less than or equal to bounds.max (' + bounds.max + ').'
      });
    }
  }

  function migrateToV1(raw, opts) {
    const options = isPlainObject(opts) ? opts : {};
    const securityErrors = [];
    scanSecurity(raw, '', new WeakSet(), securityErrors);
    if (securityErrors.length > 0) {
      const err = new Error(securityErrors[0].message);
      err.errors = securityErrors;
      throw err;
    }

    if (!isPlainObject(raw)) {
      throw new TypeError('Model to migrate must be a plain object');
    }

    if (raw.schemaVersion === SCHEMA_VERSION) {
      return {
        model: deepClonePlain(raw),
        migratedFrom: SCHEMA_VERSION,
        warnings: []
      };
    }

    if (!isLegacyModel(raw)) {
      throw new Error('Unsupported model format or schemaVersion for migration');
    }

    const now = options.now === undefined ? null : options.now;
    const warnings = [];
    const positions = {};

    const rawNodes = raw.nodes;
    const nodes = rawNodes.map((n, index) => {
      if (!isPlainObject(n)) return n;

      const nodeId = n.id;
      const hasX = hasOwn(n, 'x') && isFiniteNumber(n.x);
      const hasY = hasOwn(n, 'y') && isFiniteNumber(n.y);
      let pos;

      if (hasX && hasY) {
        const clampedX = normalizeNumber(clamp(n.x, LAYOUT_MIN, LAYOUT_MAX));
        const clampedY = normalizeNumber(clamp(n.y, LAYOUT_MIN, LAYOUT_MAX));
        if (clampedX !== normalizeNumber(n.x) || clampedY !== normalizeNumber(n.y)) {
          warnings.push({
            code: 'CLAMPED_LAYOUT_POSITION',
            path: 'nodes[' + index + ']',
            message: 'Position for node "' + String(nodeId) + '" was clamped to [' + LAYOUT_MIN + ', ' + LAYOUT_MAX + '].'
          });
        }
        pos = { x: clampedX, y: clampedY };
      } else {
        pos = fallbackPosition(index);
        warnings.push({
          code: 'SYNTHESIZED_LAYOUT_POSITION',
          path: 'nodes[' + index + ']',
          message: 'Missing or non-finite canvas coordinates for node "' + String(nodeId) + '"; placed at (' + pos.x + ', ' + pos.y + ').'
        });
      }

      if (isValidId(nodeId)) {
        positions[nodeId] = pos;
      }

      return {
        id: n.id,
        name: n.name,
        role: n.role,
        unit: typeof n.unit === 'string' ? n.unit : '',
        base: isFiniteNumber(n.base) ? normalizeNumber(n.base) : n.base,
        observed: typeof n.observed === 'boolean' ? n.observed : true,
        bounds: n.bounds === undefined ? null : deepClonePlain(n.bounds),
        note: typeof n.note === 'string' ? n.note : '',
        provenance: isPlainObject(n.provenance)
          ? deepClonePlain(n.provenance)
          : defaultProvenance('Migrated from legacy v0 model as an unverified assumption.', now)
      };
    });

    const edges = raw.edges.map((e, index) => {
      if (!isPlainObject(e)) return e;

      const edge = {
        id: e.id,
        from: e.from,
        to: e.to,
        transform: e.transform,
        coefficient: isFiniteNumber(e.coefficient) ? normalizeNumber(e.coefficient) : e.coefficient
      };

      if (e.transform === 'log') {
        if (e.scale === undefined || e.scale === null) {
          edge.scale = DEFAULT_LOG_SCALE;
          warnings.push({
            code: 'DEFAULT_LOG_SCALE_APPLIED',
            path: 'edges[' + index + '].scale',
            message: 'Applied default log scale ' + DEFAULT_LOG_SCALE + ' to legacy log edge "' + String(e.id) + '".'
          });
        } else {
          edge.scale = isFiniteNumber(e.scale) ? normalizeNumber(e.scale) : e.scale;
        }
      } else if (e.scale !== undefined && e.scale !== null) {
        warnings.push({
          code: 'UNUSED_EDGE_SCALE_OMITTED',
          path: 'edges[' + index + '].scale',
          message: 'Omitted unused scale property on linear edge "' + String(e.id) + '".'
        });
      }

      edge.bounds = e.bounds === undefined ? null : deepClonePlain(e.bounds);
      edge.note = typeof e.note === 'string' ? e.note : '';
      edge.provenance = isPlainObject(e.provenance)
        ? deepClonePlain(e.provenance)
        : defaultProvenance('Migrated from legacy v0 model as an unverified assumption.', now);
      edge.empiricalReceipt = e.empiricalReceipt === undefined ? null : deepClonePlain(e.empiricalReceipt);
      edge.assumptionSnapshot = e.assumptionSnapshot === undefined ? null : deepClonePlain(e.assumptionSnapshot);

      return edge;
    });

    let scenarios;
    if (Array.isArray(raw.scenarios)) {
      let referenceId = null;
      for (let i = 0; i < raw.scenarios.length; i += 1) {
        const s = raw.scenarios[i];
        if (isPlainObject(s) && s.isReference === true) {
          referenceId = s.id;
          break;
        }
      }
      if (referenceId === null) {
        for (let i = 0; i < raw.scenarios.length; i += 1) {
          const s = raw.scenarios[i];
          if (isPlainObject(s) && s.id === 'reference') {
            referenceId = s.id;
            break;
          }
        }
      }
      if (referenceId === null && raw.scenarios.length > 0 && isPlainObject(raw.scenarios[0])) {
        referenceId = raw.scenarios[0].id;
      }

      scenarios = raw.scenarios.map((s) => {
        if (!isPlainObject(s)) return s;

        const overrides = {};
        if (isPlainObject(s.overrides)) {
          const keys = Object.keys(s.overrides);
          for (let i = 0; i < keys.length; i += 1) {
            const nodeId = keys[i];
            const entry = s.overrides[nodeId];
            if (isPlainObject(entry)) {
              overrides[nodeId] = {
                mode: entry.mode,
                value: isFiniteNumber(entry.value) ? normalizeNumber(entry.value) : entry.value
              };
            } else {
              overrides[nodeId] = deepClonePlain(entry);
            }
          }
        } else if (isPlainObject(s.values)) {
          const keys = Object.keys(s.values);
          for (let i = 0; i < keys.length; i += 1) {
            const nodeId = keys[i];
            const val = s.values[nodeId];
            // Explicitly preserve every override, including values equal to node.base.
            overrides[nodeId] = {
              mode: 'do',
              value: isFiniteNumber(val) ? normalizeNumber(val) : val
            };
          }
        }

        return {
          id: s.id,
          name: s.name,
          isReference: typeof s.isReference === 'boolean' ? s.isReference : s.id === referenceId,
          overrides
        };
      });
    } else if (raw.scenarios === undefined) {
      scenarios = [
        {
          id: 'reference',
          name: 'Reference',
          isReference: true,
          overrides: {}
        }
      ];
      warnings.push({
        code: 'SYNTHESIZED_REFERENCE_SCENARIO',
        path: 'scenarios',
        message: 'No scenarios found in legacy model; added default Reference scenario.'
      });
    } else {
      scenarios = deepClonePlain(raw.scenarios);
    }

    const layout = isPlainObject(raw.layout)
      ? deepClonePlain(raw.layout)
      : {
          positions,
          viewport: { zoom: 1, panX: 0, panY: 0 }
        };

    const meta = isPlainObject(raw.meta)
      ? {
          id: typeof raw.meta.id === 'string' && raw.meta.id.trim() ? raw.meta.id : 'migrated-model',
          title: typeof raw.meta.title === 'string' ? raw.meta.title : 'Untitled causal model',
          description: typeof raw.meta.description === 'string' ? raw.meta.description : '',
          createdAt: raw.meta.createdAt === undefined ? now : raw.meta.createdAt,
          updatedAt: raw.meta.updatedAt === undefined ? now : raw.meta.updatedAt
        }
      : {
          id: typeof options.id === 'string' && options.id.trim() ? options.id : 'migrated-model',
          title: typeof options.title === 'string' ? options.title : 'Untitled causal model',
          description: typeof options.description === 'string'
            ? options.description
            : 'Migrated from legacy v0 model format.',
          createdAt: now,
          updatedAt: now
        };

    const provenance = isPlainObject(raw.provenance)
      ? deepClonePlain(raw.provenance)
      : defaultProvenance(
          'Migrated from legacy v0 model. All relationships are structural assumptions, not empirically estimated effects.',
          now
        );

    const model = {
      schemaVersion: SCHEMA_VERSION,
      meta,
      nodes,
      edges,
      scenarios,
      layout,
      provenance
    };

    const migratedFrom = raw.schemaVersion === 0 ? 0 : 0;
    return { model, migratedFrom, warnings };
  }

  function validate(model) {
    const errors = [];
    const warnings = [];

    if (!isPlainObject(model)) {
      errors.push({
        code: 'INVALID_MODEL',
        path: '',
        message: 'Model must be a plain object.'
      });
      return { ok: false, errors, warnings };
    }

    scanSecurity(model, '', new WeakSet(), errors);
    if (errors.length > 0) {
      return { ok: false, errors, warnings };
    }

    if (typeof model.schemaVersion !== 'number' || !Number.isInteger(model.schemaVersion)) {
      errors.push({
        code: 'INVALID_SCHEMA_VERSION',
        path: 'schemaVersion',
        message: 'schemaVersion must be integer ' + SCHEMA_VERSION + '. Migrate legacy v0 models with migrateToV1().'
      });
    } else if (model.schemaVersion > SCHEMA_VERSION) {
      errors.push({
        code: 'UNSUPPORTED_SCHEMA_VERSION',
        path: 'schemaVersion',
        message: 'Unsupported future schemaVersion: ' + model.schemaVersion + ' (max supported: ' + SCHEMA_VERSION + ').'
      });
    } else if (model.schemaVersion !== SCHEMA_VERSION) {
      errors.push({
        code: 'INVALID_SCHEMA_VERSION',
        path: 'schemaVersion',
        message: 'schemaVersion must equal ' + SCHEMA_VERSION + ' (got ' + model.schemaVersion + ').'
      });
    }

    if (!isPlainObject(model.meta)) {
      errors.push({
        code: 'INVALID_META',
        path: 'meta',
        message: 'meta must be a plain object.'
      });
    } else {
      if (!isValidId(model.meta.id)) {
        errors.push({
          code: 'INVALID_META_ID',
          path: 'meta.id',
          message: 'meta.id must be a non-empty valid identifier.'
        });
      }
      if (typeof model.meta.title !== 'string') {
        errors.push({
          code: 'INVALID_META_TITLE',
          path: 'meta.title',
          message: 'meta.title must be a string.'
        });
      }
      if (typeof model.meta.description !== 'string') {
        errors.push({
          code: 'INVALID_META_DESCRIPTION',
          path: 'meta.description',
          message: 'meta.description must be a string.'
        });
      }
      if (model.meta.createdAt !== null && typeof model.meta.createdAt !== 'string') {
        errors.push({
          code: 'INVALID_TIMESTAMP',
          path: 'meta.createdAt',
          message: 'meta.createdAt must be a string or null.'
        });
      }
      if (model.meta.updatedAt !== null && typeof model.meta.updatedAt !== 'string') {
        errors.push({
          code: 'INVALID_TIMESTAMP',
          path: 'meta.updatedAt',
          message: 'meta.updatedAt must be a string or null.'
        });
      }
    }

    validateProvenance(model.provenance, 'provenance', errors, warnings);

    const nodeMap = new Map();
    if (!Array.isArray(model.nodes)) {
      errors.push({
        code: 'INVALID_NODES',
        path: 'nodes',
        message: 'nodes must be an array.'
      });
    } else {
      for (let i = 0; i < model.nodes.length; i += 1) {
        const n = model.nodes[i];
        const path = 'nodes[' + i + ']';
        if (!isPlainObject(n)) {
          errors.push({
            code: 'INVALID_NODE',
            path,
            message: 'Each node must be a plain object.'
          });
          continue;
        }

        if (!isValidId(n.id)) {
          errors.push({
            code: 'INVALID_NODE_ID',
            path: path + '.id',
            message: 'Node id must be a non-empty valid identifier.'
          });
        } else if (nodeMap.has(n.id)) {
          errors.push({
            code: 'DUPLICATE_NODE_ID',
            path: path + '.id',
            message: 'Duplicate node id "' + n.id + '".'
          });
        } else {
          nodeMap.set(n.id, n);
        }

        if (typeof n.name !== 'string' || n.name.trim() === '') {
          errors.push({
            code: 'INVALID_NODE_NAME',
            path: path + '.name',
            message: 'Node name must be a non-empty string.'
          });
        }

        if (!ROLE_SET.has(n.role)) {
          errors.push({
            code: 'INVALID_ROLE',
            path: path + '.role',
            message: 'Node role must be one of: ' + ROLES.join(', ') + '.'
          });
        }

        if (typeof n.unit !== 'string') {
          errors.push({
            code: 'INVALID_UNIT',
            path: path + '.unit',
            message: 'Node unit must be a string.'
          });
        }

        if (!isFiniteNumber(n.base)) {
          errors.push({
            code: 'INVALID_BASE',
            path: path + '.base',
            message: 'Node base value must be a finite number.'
          });
        }

        if (typeof n.observed !== 'boolean') {
          errors.push({
            code: 'INVALID_OBSERVED',
            path: path + '.observed',
            message: 'Node observed flag must be a boolean (true if observed, false if latent/unobserved).'
          });
        }

        validateBounds(n.bounds, path + '.bounds', errors);

        if (typeof n.note !== 'string') {
          errors.push({
            code: 'INVALID_NOTE',
            path: path + '.note',
            message: 'Node note must be a string.'
          });
        }

        validateProvenance(n.provenance, path + '.provenance', errors, warnings);

        if (hasOwn(n, 'x') || hasOwn(n, 'y')) {
          warnings.push({
            code: 'LEGACY_INLINE_POSITION',
            path,
            message: 'Node "' + String(n.id) + '" carries legacy inline x/y coordinates; canvas positions belong in layout.positions.'
          });
        }
      }
    }

    const edgeIds = new Set();
    const edgePairs = new Set();
    const validEdgesForTopo = [];

    if (!Array.isArray(model.edges)) {
      errors.push({
        code: 'INVALID_EDGES',
        path: 'edges',
        message: 'edges must be an array.'
      });
    } else {
      for (let i = 0; i < model.edges.length; i += 1) {
        const e = model.edges[i];
        const path = 'edges[' + i + ']';
        if (!isPlainObject(e)) {
          errors.push({
            code: 'INVALID_EDGE',
            path,
            message: 'Each edge must be a plain object.'
          });
          continue;
        }

        if (!isValidId(e.id)) {
          errors.push({
            code: 'INVALID_EDGE_ID',
            path: path + '.id',
            message: 'Edge id must be a non-empty valid identifier.'
          });
        } else if (edgeIds.has(e.id)) {
          errors.push({
            code: 'DUPLICATE_EDGE_ID',
            path: path + '.id',
            message: 'Duplicate edge id "' + e.id + '".'
          });
        } else {
          edgeIds.add(e.id);
        }

        const hasValidFrom = isValidId(e.from) && nodeMap.has(e.from);
        const hasValidTo = isValidId(e.to) && nodeMap.has(e.to);

        if (!isValidId(e.from) || !nodeMap.has(e.from)) {
          errors.push({
            code: 'MISSING_NODE_REF',
            path: path + '.from',
            message: 'Edge source "' + String(e.from) + '" does not match an existing node.'
          });
        }
        if (!isValidId(e.to) || !nodeMap.has(e.to)) {
          errors.push({
            code: 'MISSING_NODE_REF',
            path: path + '.to',
            message: 'Edge target "' + String(e.to) + '" does not match an existing node.'
          });
        }

        if (hasValidFrom && hasValidTo) {
          if (e.from === e.to) {
            errors.push({
              code: 'SELF_LOOP',
              path,
              message: 'Edge "' + String(e.id) + '" creates a self-loop on "' + e.from + '".'
            });
          } else {
            const pairKey = e.from + '\0' + e.to;
            if (edgePairs.has(pairKey)) {
              errors.push({
                code: 'DUPLICATE_EDGE_PAIR',
                path,
                message: 'Duplicate parallel edge from "' + e.from + '" to "' + e.to + '".'
              });
            } else {
              edgePairs.add(pairKey);
              validEdgesForTopo.push(e);
            }
          }
        }

        if (!TRANSFORM_SET.has(e.transform)) {
          errors.push({
            code: 'INVALID_TRANSFORM',
            path: path + '.transform',
            message: 'Edge transform must be one of: ' + TRANSFORMS.join(', ') + '.'
          });
        }

        if (!isFiniteNumber(e.coefficient)) {
          errors.push({
            code: 'INVALID_COEFFICIENT',
            path: path + '.coefficient',
            message: 'Edge coefficient must be a finite number.'
          });
        }

        if (e.transform === 'log') {
          if (!isFiniteNumber(e.scale) || e.scale <= 0) {
            errors.push({
              code: 'INVALID_LOG_SCALE',
              path: path + '.scale',
              message: 'Log edge "' + String(e.id) + '" requires a positive finite scale in the source variable\'s units.'
            });
          }
        } else if (e.transform === 'linear' && e.scale !== undefined) {
          if (e.scale === null) {
            warnings.push({
              code: 'UNUSED_EDGE_SCALE',
              path: path + '.scale',
              message: 'Linear edge "' + String(e.id) + '" should omit scale.'
            });
          } else if (!isFiniteNumber(e.scale) || e.scale <= 0) {
            errors.push({
              code: 'INVALID_EDGE_SCALE',
              path: path + '.scale',
              message: 'Edge scale, if provided on a linear edge, must be a positive finite number.'
            });
          } else {
            warnings.push({
              code: 'UNUSED_EDGE_SCALE',
              path: path + '.scale',
              message: 'Linear edge "' + String(e.id) + '" should omit scale.'
            });
          }
        }

        validateBounds(e.bounds, path + '.bounds', errors);

        if (typeof e.note !== 'string') {
          errors.push({
            code: 'INVALID_NOTE',
            path: path + '.note',
            message: 'Edge note must be a string.'
          });
        }

        validateProvenance(e.provenance, path + '.provenance', errors, warnings);

        if (e.empiricalReceipt !== null && e.empiricalReceipt !== undefined && !isPlainObject(e.empiricalReceipt)) {
          errors.push({
            code: 'INVALID_EMPIRICAL_RECEIPT',
            path: path + '.empiricalReceipt',
            message: 'empiricalReceipt must be null or a plain object.'
          });
        }

        if (e.assumptionSnapshot !== null && e.assumptionSnapshot !== undefined && !isPlainObject(e.assumptionSnapshot)) {
          errors.push({
            code: 'INVALID_ASSUMPTION_SNAPSHOT',
            path: path + '.assumptionSnapshot',
            message: 'assumptionSnapshot must be null or a plain object.'
          });
        }
      }
    }

    // Topological sort cycle check across valid unique nodes and edges.
    if (nodeMap.size > 0 && validEdgesForTopo.length > 0) {
      const indegree = new Map();
      const outgoing = new Map();
      for (const id of nodeMap.keys()) {
        indegree.set(id, 0);
        outgoing.set(id, []);
      }
      for (let i = 0; i < validEdgesForTopo.length; i += 1) {
        const e = validEdgesForTopo[i];
        indegree.set(e.to, indegree.get(e.to) + 1);
        outgoing.get(e.from).push(e.to);
      }
      const queue = [];
      for (const [id, deg] of indegree.entries()) {
        if (deg === 0) queue.push(id);
      }
      let visited = 0;
      let head = 0;
      while (head < queue.length) {
        const id = queue[head++];
        visited += 1;
        const targets = outgoing.get(id);
        for (let j = 0; j < targets.length; j += 1) {
          const target = targets[j];
          const nextDeg = indegree.get(target) - 1;
          indegree.set(target, nextDeg);
          if (nextDeg === 0) queue.push(target);
        }
      }
      if (visited !== nodeMap.size) {
        errors.push({
          code: 'GRAPH_CYCLE',
          path: 'edges',
          message: 'Causal graph contains a cycle; v1 structural models must be acyclic (DAG).'
        });
      }
    }

    if (!Array.isArray(model.scenarios)) {
      errors.push({
        code: 'INVALID_SCENARIOS',
        path: 'scenarios',
        message: 'scenarios must be an array.'
      });
    } else if (model.scenarios.length === 0) {
      errors.push({
        code: 'MISSING_SCENARIOS',
        path: 'scenarios',
        message: 'Model must define at least one scenario including a reference scenario.'
      });
    } else {
      const scenarioIds = new Set();
      let referenceCount = 0;

      for (let i = 0; i < model.scenarios.length; i += 1) {
        const s = model.scenarios[i];
        const path = 'scenarios[' + i + ']';
        if (!isPlainObject(s)) {
          errors.push({
            code: 'INVALID_SCENARIO',
            path,
            message: 'Each scenario must be a plain object.'
          });
          continue;
        }

        if (!isValidId(s.id)) {
          errors.push({
            code: 'INVALID_SCENARIO_ID',
            path: path + '.id',
            message: 'Scenario id must be a non-empty valid identifier.'
          });
        } else if (scenarioIds.has(s.id)) {
          errors.push({
            code: 'DUPLICATE_SCENARIO_ID',
            path: path + '.id',
            message: 'Duplicate scenario id "' + s.id + '".'
          });
        } else {
          scenarioIds.add(s.id);
        }

        if (typeof s.name !== 'string' || s.name.trim() === '') {
          errors.push({
            code: 'INVALID_SCENARIO_NAME',
            path: path + '.name',
            message: 'Scenario name must be a non-empty string.'
          });
        }

        if (typeof s.isReference !== 'boolean') {
          errors.push({
            code: 'INVALID_IS_REFERENCE',
            path: path + '.isReference',
            message: 'Scenario isReference must be a boolean.'
          });
        } else if (s.isReference) {
          referenceCount += 1;
        }

        if (!isPlainObject(s.overrides)) {
          errors.push({
            code: 'INVALID_OVERRIDES',
            path: path + '.overrides',
            message: 'Scenario overrides must be a plain object.'
          });
        } else {
          const overrideKeys = Object.keys(s.overrides);
          for (let j = 0; j < overrideKeys.length; j += 1) {
            const nodeId = overrideKeys[j];
            const overridePath = path + '.overrides.' + nodeId;
            const node = nodeMap.get(nodeId);
            if (!node) {
              errors.push({
                code: 'UNKNOWN_OVERRIDE_NODE',
                path: overridePath,
                message: 'Override references unknown node "' + nodeId + '".'
              });
            } else if (!OVERRIDABLE_ROLE_SET.has(node.role)) {
              errors.push({
                code: 'INVALID_OVERRIDE_ROLE',
                path: overridePath,
                message: 'Cannot override "' + nodeId + '" with role "' + node.role + '"; only context and intervention nodes are overridable.'
              });
            }

            const entry = s.overrides[nodeId];
            if (!isPlainObject(entry) || entry.mode !== 'do' || !isFiniteNumber(entry.value)) {
              errors.push({
                code: 'INVALID_OVERRIDE_VALUE',
                path: overridePath,
                message: 'Override for "' + nodeId + '" must be { mode: "do", value: <finite number> }.'
              });
            }
          }
        }
      }

      if (referenceCount === 0) {
        errors.push({
          code: 'MISSING_REFERENCE_SCENARIO',
          path: 'scenarios',
          message: 'Model must designate exactly one reference scenario (isReference: true).'
        });
      } else if (referenceCount > 1) {
        errors.push({
          code: 'MULTIPLE_REFERENCE_SCENARIOS',
          path: 'scenarios',
          message: 'Model must designate exactly one reference scenario (found ' + referenceCount + ').'
        });
      }
    }

    if (!isPlainObject(model.layout)) {
      errors.push({
        code: 'INVALID_LAYOUT',
        path: 'layout',
        message: 'layout must be a plain object.'
      });
    } else {
      if (!isPlainObject(model.layout.positions)) {
        errors.push({
          code: 'INVALID_LAYOUT_POSITIONS',
          path: 'layout.positions',
          message: 'layout.positions must be a plain object.'
        });
      } else {
        const posKeys = Object.keys(model.layout.positions);
        for (let i = 0; i < posKeys.length; i += 1) {
          const nodeId = posKeys[i];
          const posPath = 'layout.positions.' + nodeId;
          const pos = model.layout.positions[nodeId];
          if (!isPlainObject(pos)) {
            errors.push({
              code: 'INVALID_LAYOUT_POSITION',
              path: posPath,
              message: 'Position for "' + nodeId + '" must be a plain object with finite x and y.'
            });
            continue;
          }
          if (!isFiniteNumber(pos.x) || pos.x < LAYOUT_MIN || pos.x > LAYOUT_MAX) {
            errors.push({
              code: 'INVALID_LAYOUT_POSITION',
              path: posPath + '.x',
              message: 'Position x for "' + nodeId + '" must be a finite number in [' + LAYOUT_MIN + ', ' + LAYOUT_MAX + '].'
            });
          }
          if (!isFiniteNumber(pos.y) || pos.y < LAYOUT_MIN || pos.y > LAYOUT_MAX) {
            errors.push({
              code: 'INVALID_LAYOUT_POSITION',
              path: posPath + '.y',
              message: 'Position y for "' + nodeId + '" must be a finite number in [' + LAYOUT_MIN + ', ' + LAYOUT_MAX + '].'
            });
          }
          if (!nodeMap.has(nodeId)) {
            warnings.push({
              code: 'ORPHAN_LAYOUT_POSITION',
              path: posPath,
              message: 'Layout position exists for unknown node "' + nodeId + '".'
            });
          }
        }
      }

      if (!isPlainObject(model.layout.viewport)) {
        errors.push({
          code: 'INVALID_LAYOUT_VIEWPORT',
          path: 'layout.viewport',
          message: 'layout.viewport must be a plain object.'
        });
      } else {
        const vp = model.layout.viewport;
        if (!isFiniteNumber(vp.zoom) || vp.zoom < ZOOM_MIN || vp.zoom > ZOOM_MAX) {
          errors.push({
            code: 'INVALID_VIEWPORT_ZOOM',
            path: 'layout.viewport.zoom',
            message: 'viewport.zoom must be a finite number in [' + ZOOM_MIN + ', ' + ZOOM_MAX + '].'
          });
        }
        if (!isFiniteNumber(vp.panX)) {
          errors.push({
            code: 'INVALID_VIEWPORT_PAN',
            path: 'layout.viewport.panX',
            message: 'viewport.panX must be a finite number.'
          });
        }
        if (!isFiniteNumber(vp.panY)) {
          errors.push({
            code: 'INVALID_VIEWPORT_PAN',
            path: 'layout.viewport.panY',
            message: 'viewport.panY must be a finite number.'
          });
        }
      }
    }

    return { ok: errors.length === 0, errors, warnings };
  }

  function byteLengthUtf8(text) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(text).length;
    }
    return text.length;
  }

  function parseAndValidate(jsonText, opts) {
    const options = isPlainObject(opts) ? opts : {};
    const maxBytes = isFiniteNumber(options.maxBytes) && options.maxBytes > 0
      ? options.maxBytes
      : DEFAULT_MAX_BYTES;

    if (typeof jsonText !== 'string') {
      return {
        ok: false,
        errors: [{ code: 'INVALID_INPUT', path: '', message: 'Expected JSON string input.' }]
      };
    }

    if (byteLengthUtf8(jsonText) > maxBytes) {
      return {
        ok: false,
        errors: [{
          code: 'PAYLOAD_TOO_LARGE',
          path: '',
          message: 'JSON payload exceeds maximum allowed size of ' + maxBytes + ' bytes.'
        }]
      };
    }

    let raw;
    try {
      raw = JSON.parse(jsonText);
    } catch (err) {
      return {
        ok: false,
        errors: [{ code: 'INVALID_JSON', path: '', message: 'Invalid JSON: ' + err.message }]
      };
    }

    const securityErrors = [];
    scanSecurity(raw, '', new WeakSet(), securityErrors);
    if (securityErrors.length > 0) {
      return { ok: false, errors: securityErrors };
    }

    if (!isPlainObject(raw)) {
      return {
        ok: false,
        errors: [{ code: 'INVALID_MODEL', path: '', message: 'Model must be a plain JSON object.' }]
      };
    }

    if (hasOwn(raw, 'schemaVersion') && typeof raw.schemaVersion === 'number' && raw.schemaVersion > SCHEMA_VERSION) {
      return {
        ok: false,
        errors: [{
          code: 'UNSUPPORTED_SCHEMA_VERSION',
          path: 'schemaVersion',
          message: 'Unsupported future schemaVersion: ' + raw.schemaVersion + ' (max supported: ' + SCHEMA_VERSION + ').'
        }]
      };
    }

    if (isLegacyModel(raw)) {
      let migrated;
      try {
        migrated = migrateToV1(raw, options);
      } catch (err) {
        return {
          ok: false,
          errors: err.errors || [{ code: 'MIGRATION_FAILED', path: '', message: err.message }]
        };
      }
      const checked = validate(migrated.model, options);
      const warnings = migrated.warnings.concat(checked.warnings);
      if (!checked.ok) {
        return { ok: false, errors: checked.errors, warnings };
      }
      return {
        ok: true,
        model: migrated.model,
        migratedFrom: migrated.migratedFrom,
        warnings
      };
    }

    const checked = validate(raw, options);
    if (!checked.ok) {
      return { ok: false, errors: checked.errors, warnings: checked.warnings };
    }
    return {
      ok: true,
      model: deepClonePlain(raw),
      migratedFrom: null,
      warnings: checked.warnings
    };
  }

  function serialize(model, opts) {
    const options = isPlainObject(opts) ? opts : {};
    if (!options.skipValidation) {
      const checked = validate(model, options);
      if (!checked.ok) {
        const first = checked.errors[0];
        const err = new Error('Cannot serialize invalid model: [' + first.code + '] ' + (first.path ? first.path + ': ' : '') + first.message);
        err.errors = checked.errors;
        throw err;
      }
    } else {
      const securityErrors = [];
      scanSecurity(model, '', new WeakSet(), securityErrors);
      if (securityErrors.length > 0) {
        const err = new Error(securityErrors[0].message);
        err.errors = securityErrors;
        throw err;
      }
    }

    const clean = deepClonePlain(model);
    return options.pretty === false ? JSON.stringify(clean) : JSON.stringify(clean, null, 2);
  }

  function toEngineInterventions(scenario) {
    if (!isPlainObject(scenario)) {
      throw new TypeError('Scenario must be a plain object');
    }
    const securityErrors = [];
    scanSecurity(scenario, '', new WeakSet(), securityErrors);
    if (securityErrors.length > 0) {
      const err = new Error(securityErrors[0].message);
      err.errors = securityErrors;
      throw err;
    }

    const out = {};
    if (isPlainObject(scenario.overrides)) {
      const keys = Object.keys(scenario.overrides);
      for (let i = 0; i < keys.length; i += 1) {
        const nodeId = keys[i];
        const entry = scenario.overrides[nodeId];
        if (!isPlainObject(entry) || entry.mode !== 'do') {
          throw new Error('Invalid override for "' + nodeId + '": expected { mode: "do", value }');
        }
        out[nodeId] = normalizeNumber(entry.value);
      }
      return out;
    }

    if (isPlainObject(scenario.values)) {
      const keys = Object.keys(scenario.values);
      for (let i = 0; i < keys.length; i += 1) {
        const nodeId = keys[i];
        out[nodeId] = normalizeNumber(scenario.values[nodeId]);
      }
      return out;
    }

    return out;
  }

  function toLegacyV0(modelV1) {
    if (!isPlainObject(modelV1)) {
      throw new TypeError('Model must be a plain object');
    }
    const securityErrors = [];
    scanSecurity(modelV1, '', new WeakSet(), securityErrors);
    if (securityErrors.length > 0) {
      const err = new Error(securityErrors[0].message);
      err.errors = securityErrors;
      throw err;
    }
    if (!Array.isArray(modelV1.nodes) || !Array.isArray(modelV1.edges) || !Array.isArray(modelV1.scenarios)) {
      throw new Error('Invalid v1 model structure: expected nodes, edges, and scenarios arrays');
    }

    const positions = isPlainObject(modelV1.layout) && isPlainObject(modelV1.layout.positions)
      ? modelV1.layout.positions
      : {};

    const nodes = modelV1.nodes.map((n, index) => {
      const pos = hasOwn(positions, n.id) && isPlainObject(positions[n.id]) && isFiniteNumber(positions[n.id].x) && isFiniteNumber(positions[n.id].y)
        ? positions[n.id]
        : fallbackPosition(index);

      const legacyNode = {
        id: n.id,
        name: n.name,
        role: n.role,
        unit: typeof n.unit === 'string' ? n.unit : '',
        base: isFiniteNumber(n.base) ? normalizeNumber(n.base) : n.base,
        x: normalizeNumber(pos.x),
        y: normalizeNumber(pos.y),
        note: typeof n.note === 'string' ? n.note : ''
      };
      if (n.observed !== undefined) {
        legacyNode.observed = n.observed;
      }
      if (n.bounds !== undefined) {
        legacyNode.bounds = deepClonePlain(n.bounds);
      }
      if (n.provenance !== undefined) {
        legacyNode.provenance = deepClonePlain(n.provenance);
      }
      return legacyNode;
    });

    const edges = modelV1.edges.map((e) => {
      const legacyEdge = {
        id: e.id,
        from: e.from,
        to: e.to,
        coefficient: isFiniteNumber(e.coefficient) ? normalizeNumber(e.coefficient) : e.coefficient,
        transform: e.transform,
        note: typeof e.note === 'string' ? e.note : ''
      };
      if (e.transform === 'log') {
        legacyEdge.scale = isFiniteNumber(e.scale) && e.scale > 0
          ? normalizeNumber(e.scale)
          : DEFAULT_LOG_SCALE;
      }
      return legacyEdge;
    });

    const scenarios = modelV1.scenarios.map((s) => ({
      id: s.id,
      name: s.name,
      isReference: Boolean(s.isReference),
      values: toEngineInterventions(s)
    }));

    return { nodes, edges, scenarios };
  }

  function sortKeysDeep(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? normalizeNumber(value) : value;
    if (typeof value !== 'object' || value === null) return value;
    if (Array.isArray(value)) return value.map(sortKeysDeep);

    const out = {};
    const keys = Object.keys(value).sort();
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      out[key] = sortKeysDeep(value[key]);
    }
    return out;
  }

  function stripProvenanceTimestamp(prov) {
    if (!isPlainObject(prov)) return prov;
    const out = {};
    const keys = Object.keys(prov).sort();
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (key === 'updatedAt') continue;
      out[key] = sortKeysDeep(prov[key]);
    }
    return out;
  }

  function canonicalCausalPayload(modelV1) {
    if (!isPlainObject(modelV1)) {
      throw new TypeError('Model must be a plain object');
    }
    const securityErrors = [];
    scanSecurity(modelV1, '', new WeakSet(), securityErrors);
    if (securityErrors.length > 0) {
      const err = new Error(securityErrors[0].message);
      err.errors = securityErrors;
      throw err;
    }

    const compareById = (a, b) => {
      const idA = a && typeof a.id === 'string' ? a.id : '';
      const idB = b && typeof b.id === 'string' ? b.id : '';
      return idA < idB ? -1 : idA > idB ? 1 : 0;
    };

    const meta = isPlainObject(modelV1.meta)
      ? {
          id: modelV1.meta.id,
          title: modelV1.meta.title,
          description: modelV1.meta.description
        }
      : modelV1.meta;

    const nodes = Array.isArray(modelV1.nodes)
      ? modelV1.nodes.slice().sort(compareById).map((n) => ({
          id: n.id,
          name: n.name,
          role: n.role,
          unit: n.unit,
          base: isFiniteNumber(n.base) ? normalizeNumber(n.base) : n.base,
          observed: n.observed === undefined ? true : n.observed,
          bounds: sortKeysDeep(n.bounds === undefined ? null : n.bounds),
          note: n.note,
          provenance: stripProvenanceTimestamp(n.provenance)
        }))
      : [];

    const edges = Array.isArray(modelV1.edges)
      ? modelV1.edges.slice().sort(compareById).map((e) => {
          const item = {
            id: e.id,
            from: e.from,
            to: e.to,
            transform: e.transform,
            coefficient: isFiniteNumber(e.coefficient) ? normalizeNumber(e.coefficient) : e.coefficient
          };
          if (e.transform === 'log') {
            item.scale = isFiniteNumber(e.scale) ? normalizeNumber(e.scale) : e.scale;
          }
          item.bounds = sortKeysDeep(e.bounds === undefined ? null : e.bounds);
          item.note = e.note;
          item.provenance = stripProvenanceTimestamp(e.provenance);
          item.empiricalReceipt = sortKeysDeep(e.empiricalReceipt === undefined ? null : e.empiricalReceipt);
          item.assumptionSnapshot = sortKeysDeep(e.assumptionSnapshot === undefined ? null : e.assumptionSnapshot);
          return item;
        })
      : [];

    const scenarios = Array.isArray(modelV1.scenarios)
      ? modelV1.scenarios.slice().sort(compareById).map((s) => ({
          id: s.id,
          name: s.name,
          isReference: s.isReference,
          overrides: sortKeysDeep(s.overrides)
        }))
      : [];

    return {
      schemaVersion: modelV1.schemaVersion,
      meta,
      nodes,
      edges,
      scenarios,
      provenance: stripProvenanceTimestamp(modelV1.provenance)
    };
  }

  const api = {
    SCHEMA_VERSION,
    ROLES,
    OVERRIDABLE_ROLES,
    TRANSFORMS,
    SOURCE_TYPES,
    STRENGTHS,
    DEFAULT_LOG_SCALE,
    normalizeNumber,
    isLegacyModel,
    migrateToV1,
    validate,
    parseAndValidate,
    serialize,
    toEngineInterventions,
    toLegacyV0,
    canonicalCausalPayload
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CausalSchema = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
