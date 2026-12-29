/* Counterfactual Phase 6: Deterministic Evidence Engine & Privacy-Preserving Copilot Contract.
 * Zero-dependency UMD module (browser global: CausalCopilot, Node: module.exports).
 *
 * Scientific & privacy invariants:
 *   - Authoritative engines only: reuses CausalGraph, CausalAnalysis, CausalEstimator,
 *     CausalOptimizer, and CausalExperiment. Never reimplements math or causal ID.
 *   - Never auto-runs expensive analyses, never promotes empirical ATEs into edges,
 *     and never fabricates missing results or confidence intervals.
 *   - Evidence-only mode is 100% deterministic and never labeled AI.
 *   - Outbound model payload contains ONLY opaque local refs (ev-XX, n-XX, e-XX),
 *     fixed enums, and closed finite aggregate numeric fields — zero labels, notes,
 *     filenames, column names, raw dataset rows, unit IDs, or account credentials.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;

  function resolveDep(globalName, relPath) {
    if (root && root[globalName]) return root[globalName];
    if (isNode) {
      try {
        return require(relPath);
      } catch (_err) {
        return null;
      }
    }
    return null;
  }

  const SNAPSHOT_VERSION = 1;
  const MAX_EVIDENCE_ITEMS = 24;
  const MAX_CITED_REFS = 6;
  const MAX_RANKED_ACTIONS = 3;
  const MAX_QUALIFIERS = 6;
  const MAX_FLAGS_PER_ITEM = 8;

  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const PROHIBITED_PAYLOAD_KEYS = new Set([
    'rows', 'rawRows', 'rawCsv', 'rawJson', 'dataset', 'unitId', 'unitIds',
    'filename', 'filePath', 'path', 'columns', 'columnName', 'columnNames',
    'note', 'notes', 'name', 'label', 'title', 'rationale', 'sourceText',
    'username', 'displayName', 'accountId', 'ownerId', 'password', 'passwordHash',
    'token', 'csrfToken', 'cookie', 'session', 'url', 'endpoint', 'host', 'model'
  ]);

  const INTENTS = Object.freeze([
    'explain_selection',
    'challenge_assumptions',
    'interpret_empirical',
    'explain_optimizer',
    'explain_experiment',
    'next_action'
  ]);
  const INTENT_SET = new Set(INTENTS);

  const INTENT_LABELS = Object.freeze({
    explain_selection: 'Explain selection & scenario',
    challenge_assumptions: 'Challenge assumptions',
    interpret_empirical: 'Interpret empirical estimate',
    explain_optimizer: 'Explain optimizer result',
    explain_experiment: 'Explain experiment plan & ITT',
    next_action: 'Suggest next step'
  });

  const EVIDENCE_TYPES = Object.freeze({
    STRUCTURAL: 'structural_model_conditional',
    ASSOCIATION: 'descriptive_association_non_causal',
    EMPIRICAL: 'empirical_estimate_conditional',
    EXPERIMENT_ITT: 'randomized_experiment_itt',
    BLOCKED: 'blocked_or_insufficient'
  });
  const EVIDENCE_TYPE_SET = new Set(Object.values(EVIDENCE_TYPES));

  const EVIDENCE_TYPE_LABELS = Object.freeze({
    structural_model_conditional: 'Structural model (conditional)',
    descriptive_association_non_causal: 'Descriptive association (non-causal)',
    empirical_estimate_conditional: 'Empirical estimate (conditional)',
    randomized_experiment_itt: 'Randomized experiment (ITT)',
    blocked_or_insufficient: 'Blocked or insufficient'
  });

  const EVIDENCE_SOURCES = Object.freeze([
    'graph_review',
    'scenario_eval',
    'attribution',
    'sensitivity',
    'backdoor',
    'empirical',
    'optimizer',
    'experiment',
    'workspace_state'
  ]);
  const EVIDENCE_SOURCE_SET = new Set(EVIDENCE_SOURCES);

  const FRESHNESS_STATES = Object.freeze(['current', 'stale', 'missing']);
  const FRESHNESS_SET = new Set(FRESHNESS_STATES);

  const SELECTION_KINDS = new Set(['none', 'node', 'edge']);
  const ROLE_SET = new Set(['context', 'intervention', 'mediator', 'outcome', 'objective']);
  const TRANSFORM_SET = new Set(['linear', 'log']);
  const STRENGTH_SET = new Set(['low', 'medium', 'high']);

  const TEMPLATE_CATALOG = Object.freeze({
    explain_selection: Object.freeze([
      'tpl_sign_conflict',
      'tpl_selection_structural',
      'tpl_scenario_summary',
      'tpl_empty_graph'
    ]),
    challenge_assumptions: Object.freeze([
      'tpl_assumption_gaps',
      'tpl_identification_risk',
      'tpl_unverified_imports',
      'tpl_empty_graph'
    ]),
    interpret_empirical: Object.freeze([
      'tpl_empirical_rct',
      'tpl_empirical_backdoor',
      'tpl_empirical_non_causal',
      'tpl_empirical_blocked_or_missing'
    ]),
    explain_optimizer: Object.freeze([
      'tpl_optimizer_feasible',
      'tpl_optimizer_infeasible',
      'tpl_optimizer_blocked_or_missing'
    ]),
    explain_experiment: Object.freeze([
      'tpl_experiment_itt_supported',
      'tpl_experiment_itt_inconclusive',
      'tpl_experiment_blocked',
      'tpl_experiment_plan_only',
      'tpl_experiment_missing'
    ]),
    next_action: Object.freeze([
      'tpl_next_inspect_assumptions',
      'tpl_next_run_sensitivity',
      'tpl_next_test_backdoor',
      'tpl_next_map_empirical',
      'tpl_next_run_optimizer',
      'tpl_next_plan_experiment',
      'tpl_next_refresh_stale'
    ])
  });

  const ALL_TEMPLATE_IDS = new Set(
    Object.values(TEMPLATE_CATALOG).reduce(function (acc, list) {
      return acc.concat(list);
    }, [])
  );

  // Templates that require non-blocked, causal-eligible or feasible evidence
  const CAUSAL_EMPIRICAL_TEMPLATES = new Set(['tpl_empirical_rct', 'tpl_empirical_backdoor']);
  const FEASIBLE_OPTIMIZER_TEMPLATES = new Set(['tpl_optimizer_feasible']);
  const SUPPORTED_EXPERIMENT_TEMPLATES = new Set(['tpl_experiment_itt_supported']);

  const ACTION_CATALOG = Object.freeze({
    act_inspect_selection: Object.freeze({
      id: 'act_inspect_selection',
      label: 'Inspect selected variable or edge',
      view: 'canvas',
      sectionId: null
    }),
    act_open_attribution: Object.freeze({
      id: 'act_open_attribution',
      label: 'Open path attribution waterfall',
      view: 'scenario',
      sectionId: 'attribution-section'
    }),
    act_open_sensitivity: Object.freeze({
      id: 'act_open_sensitivity',
      label: 'Open structural sensitivity',
      view: 'scenario',
      sectionId: 'sensitivity-section'
    }),
    act_open_optimizer: Object.freeze({
      id: 'act_open_optimizer',
      label: 'Open decision optimizer',
      view: 'scenario',
      sectionId: 'optimizer-section'
    }),
    act_open_diagnostics: Object.freeze({
      id: 'act_open_diagnostics',
      label: 'Review graph diagnostics & provenance',
      view: 'evidence',
      sectionId: 'diagnostics-section'
    }),
    act_open_backdoor: Object.freeze({
      id: 'act_open_backdoor',
      label: 'Test backdoor adjustment set',
      view: 'evidence',
      sectionId: 'backdoor-section'
    }),
    act_open_empirical: Object.freeze({
      id: 'act_open_empirical',
      label: 'Open empirical ATE workbench',
      view: 'evidence',
      sectionId: 'empirical-section'
    }),
    act_open_experiments: Object.freeze({
      id: 'act_open_experiments',
      label: 'Open experiment planner & ITT analysis',
      view: 'experiments',
      sectionId: 'exp-plan-section'
    }),
    act_open_experiment_analysis: Object.freeze({
      id: 'act_open_experiment_analysis',
      label: 'Inspect experiment SRM & ITT results',
      view: 'experiments',
      sectionId: 'exp-analysis-section'
    }),
    act_open_canvas: Object.freeze({
      id: 'act_open_canvas',
      label: 'Return to causal canvas',
      view: 'canvas',
      sectionId: null
    })
  });
  const ALL_ACTION_IDS = new Set(Object.keys(ACTION_CATALOG));

  const QUALIFIER_CATALOG = Object.freeze({
    qual_structural_conditional: 'Conditional on assumed structural equations and inputs; not an empirically verified causal effect.',
    qual_sensitivity_not_ci: 'Structural sensitivity ranges are deterministic parameter sweeps, not probabilistic confidence intervals.',
    qual_unverified_import: 'Imported edge receipts and metadata are unverified and are never elevated to verified empirical proof.',
    qual_synthetic_demo: 'Based on an explicitly labelled synthetic demo dataset for learning and verification only.',
    qual_bounded_grid_only: 'Bounded discrete grid search over manipulable interventions only; not a global continuous optimum.',
    qual_nonsignificant_not_null: 'A non-significant confidence interval that includes zero is not proof of zero effect.',
    qual_non_causal_association: 'Descriptive unadjusted association only; do not interpret as a causal effect without valid identification.',
    qual_empirical_conditional: 'Observational ATE is conditional on the specified DAG, adjustment set, positivity/overlap, and unconfoundedness.',
    qual_experiment_itt: 'Fixed-horizon Intention-to-Treat (ITT) estimate subject to pre-exclusion SRM, attrition, and power checks.',
    qual_stale_workbench: 'One or more workbench results are stale after recent model or input changes; re-run before relying on them.',
    qual_missing_workbench: 'No computed result exists yet in this workbench; run the workbench directly rather than inferring an answer.',
    qual_blocked_validity: 'Causal or ship recommendation is blocked by a validity, identification, feasibility, SRM, or power gate.'
  });
  const ALL_QUALIFIER_IDS = new Set(Object.keys(QUALIFIER_CATALOG));

  const FLAG_CODE_CATALOG = Object.freeze([
    'opposite_sign_conflict',
    'log_transform',
    'assumption_only',
    'low_strength',
    'missing_bounds',
    'unobserved_node',
    'unobserved_confounder',
    'mediator_warning',
    'collider_or_mbias',
    'unverified_import_receipt',
    'sensitivity_not_ci',
    'synthetic_demo',
    'non_causal_association',
    'invalid_adjustment_set',
    'positivity_violation',
    'imbalance_caution',
    'tiny_sample',
    'bounded_grid_only',
    'weighted_budget_constraint',
    'infeasible_grid',
    'tie_present',
    'srm_failed',
    'srm_caution',
    'plan_only',
    'underpowered_or_tiny',
    'severe_attrition',
    'nonsignificant_ci_includes_zero',
    'below_practical_mde',
    'secondary_exploratory',
    'stale_result',
    'missing_result',
    'empty_graph'
  ]);
  const FLAG_CODE_SET = new Set(FLAG_CODE_CATALOG);

  const METRIC_KEYS = Object.freeze([
    'value',
    'referenceValue',
    'delta',
    'directDelta',
    'indirectDelta',
    'minValue',
    'maxValue',
    'ate',
    'se',
    'ciLow',
    'ciHigh',
    'pValue',
    'nTotal',
    'nTreated',
    'nControl',
    'samplePerArm',
    'totalSample',
    'mde',
    'power',
    'srmPValue',
    'combinationCount',
    'feasibleCount',
    'gapCount',
    'warningCount',
    'errorCount',
    'edgeCount',
    'nodeCount'
  ]);
  const METRIC_KEY_SET = new Set(METRIC_KEYS);

  const PAYLOAD_TOP_KEYS = new Set([
    'schemaVersion',
    'intent',
    'snapshotFingerprint',
    'selectionKind',
    'selectionRef',
    'evidenceItems',
    'allowedTemplates',
    'allowedActions',
    'allowedQualifiers'
  ]);

  const PAYLOAD_ITEM_KEYS = new Set([
    'ref',
    'type',
    'source',
    'freshness',
    'subjectRef',
    'role',
    'transform',
    'strength',
    'unverified',
    'synthetic',
    'flagCodes',
    'metrics'
  ]);

  const MODEL_RESPONSE_KEYS = new Set([
    'snapshotFingerprint',
    'intent',
    'templateId',
    'citedRefs',
    'rankedActionIds',
    'qualifierIds'
  ]);

  const EV_REF_RE = /^ev-[0-9]{2}$/;
  const SUBJECT_REF_RE = /^(?:[ne]-[0-9]{2,4}|workspace|scenario)$/;
  const NODE_EDGE_REF_RE = /^[ne]-[0-9]{2,4}$/;
  const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

  /* =========================================================================
   * Helpers: Pure SHA-256 fallback, canonical serialization, deep freeze
   * ========================================================================= */

  function sha256Hex(input) {
    const ds = resolveDep('CausalDataset', './dataset.js');
    if (ds && typeof ds.sha256Hex === 'function') {
      return ds.sha256Hex(String(input ?? ''));
    }
    const opt = resolveDep('CausalOptimizer', './optimizer.js');
    if (opt && typeof opt.sha256Hex === 'function') {
      return opt.sha256Hex(String(input ?? ''));
    }
    if (isNode) {
      const crypto = require('node:crypto');
      return crypto.createHash('sha256').update(String(input ?? ''), 'utf8').digest('hex');
    }
    throw new Error('SHA-256 implementation unavailable');
  }

  function canonicalStringify(value) {
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return 'null';
      const clean = Object.is(value, -0) ? 0 : value;
      return String(clean);
    }
    if (typeof value === 'string') return JSON.stringify(value);
    if (Array.isArray(value)) {
      return '[' + value.map(canonicalStringify).join(',') + ']';
    }
    if (typeof value === 'object') {
      const keys = Object.keys(value).sort();
      const parts = [];
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        if (value[k] === undefined) continue;
        parts.push(JSON.stringify(k) + ':' + canonicalStringify(value[k]));
      }
      return '{' + parts.join(',') + '}';
    }
    return 'null';
  }

  function deepFreeze(obj) {
    if (!obj || typeof obj !== 'object' || Object.isFrozen(obj)) return obj;
    Object.freeze(obj);
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i += 1) {
      deepFreeze(obj[keys[i]]);
    }
    return obj;
  }

  function isPlainObject(val) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
    const proto = Object.getPrototypeOf(val);
    return proto === Object.prototype || proto === null;
  }

  function hasForbiddenKeysDeep(val, depth) {
    if (depth > 8 || !val || typeof val !== 'object') return false;
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i += 1) {
        if (hasForbiddenKeysDeep(val[i], depth + 1)) return true;
      }
      return false;
    }
    const keys = Object.keys(val);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (FORBIDDEN_KEYS.has(k)) return true;
      if (hasForbiddenKeysDeep(val[k], depth + 1)) return true;
    }
    return false;
  }

  function cleanNum(x) {
    if (typeof x !== 'number' || !Number.isFinite(x)) return null;
    const v = Math.abs(x) < 1e-12 ? 0 : x;
    return Math.round(v * 1e6) / 1e6;
  }

  function fmtNum(x, digits) {
    if (typeof x !== 'number' || !Number.isFinite(x)) return 'N/A';
    const clean = Math.abs(x) < 1e-12 ? 0 : x;
    if (typeof digits === 'number') {
      return clean.toFixed(digits);
    }
    return String(Math.round(clean * 100) / 100);
  }

  function fmtVal(val, unit) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
    const clean = Math.abs(val) < 0.005 ? 0 : val;
    const sign = clean < 0 ? '-' : '';
    const absNum = Math.round(Math.abs(clean) * 100) / 100;
    const u = String(unit || '').trim();
    if (u.startsWith('\u20B9')) {
      const rest = u.slice(1).trim();
      return sign + '\u20B9' + absNum + (rest ? ' ' + rest : '');
    }
    if (u === '%') return sign + absNum + '%';
    if (!u || u.toLowerCase() === 'index') return sign + absNum;
    return sign + absNum + ' ' + u;
  }

  function fmtDelta(val, unit) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
    const clean = Math.abs(val) < 0.005 ? 0 : val;
    if (clean === 0) return fmtVal(0, unit);
    return (clean > 0 ? '+' : '') + fmtVal(clean, unit);
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function uniquePush(arr, val) {
    if (val && arr.indexOf(val) === -1) arr.push(val);
  }

  /* =========================================================================
   * 1. Semantic Fingerprint (invariant to layout coordinates & visual theme)
   * ========================================================================= */

  function extractSemanticModelForHash(model) {
    if (!model || typeof model !== 'object') {
      return { nodes: [], edges: [], scenarios: [] };
    }
    const nodes = Array.isArray(model.nodes)
      ? model.nodes.map(function (n) {
          return {
            id: String(n.id || ''),
            name: String(n.name || ''),
            role: String(n.role || ''),
            unit: String(n.unit || ''),
            base: cleanNum(n.base),
            observed: n.observed !== false,
            bounds: n.bounds && typeof n.bounds === 'object'
              ? { min: cleanNum(n.bounds.min), max: cleanNum(n.bounds.max) }
              : null,
            note: String(n.note || ''),
            provenance: n.provenance && typeof n.provenance === 'object' ? n.provenance : null
          };
        }).sort(function (a, b) { return a.id.localeCompare(b.id); })
      : [];

    const edges = Array.isArray(model.edges)
      ? model.edges.map(function (e) {
          return {
            id: String(e.id || ''),
            from: String(e.from || ''),
            to: String(e.to || ''),
            coefficient: cleanNum(e.coefficient),
            transform: String(e.transform || 'linear'),
            scale: e.transform === 'log' ? cleanNum(e.scale) : null,
            bounds: e.bounds && typeof e.bounds === 'object'
              ? { min: cleanNum(e.bounds.min), max: cleanNum(e.bounds.max) }
              : null,
            note: String(e.note || ''),
            provenance: e.provenance && typeof e.provenance === 'object' ? e.provenance : null,
            assumptionSnapshot: e.assumptionSnapshot && typeof e.assumptionSnapshot === 'object'
              ? e.assumptionSnapshot
              : null,
            empiricalReceipt: e.empiricalReceipt && typeof e.empiricalReceipt === 'object'
              ? e.empiricalReceipt
              : null
          };
        }).sort(function (a, b) { return a.id.localeCompare(b.id); })
      : [];

    const scenarios = Array.isArray(model.scenarios)
      ? model.scenarios.map(function (s) {
          return {
            id: String(s.id || ''),
            name: String(s.name || ''),
            isReference: Boolean(s.isReference),
            overrides: s.overrides || s.values || {}
          };
        }).sort(function (a, b) { return a.id.localeCompare(b.id); })
      : [];

    return {
      schemaVersion: model.schemaVersion || 1,
      nodes,
      edges,
      scenarios
    };
  }

  function computeCopilotFingerprint(ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const sel = c.selection && typeof c.selection === 'object' ? c.selection : { kind: 'none', id: null };
    const sens = c.sensitivityState && typeof c.sensitivityState === 'object' ? c.sensitivityState : null;
    const emp = c.empiricalSession && typeof c.empiricalSession === 'object' ? c.empiricalSession : null;
    const opt = c.optimizerSession && typeof c.optimizerSession === 'object' ? c.optimizerSession : null;
    const exp = c.experimentSession && typeof c.experimentSession === 'object' ? c.experimentSession : null;

    const payload = {
      snapshotVersion: SNAPSHOT_VERSION,
      model: extractSemanticModelForHash(c.model),
      activeScenarioId: String(c.activeScenarioId || 'reference'),
      selection: {
        kind: SELECTION_KINDS.has(sel.kind) ? sel.kind : 'none',
        id: sel.kind === 'node' || sel.kind === 'edge' ? String(sel.id || '') : null
      },
      sensitivity: sens && sens.result
        ? {
            stale: Boolean(sens.stale),
            targetId: String(sens.targetId || sens.result.targetId || ''),
            mode: String(sens.mode || sens.result.mode || 'absolute'),
            scenarioId: String(sens.scenarioId || ''),
            baselineOutput: cleanNum(sens.result.baselineOutput),
            entryCount: Array.isArray(sens.result.entries) ? sens.result.entries.length : 0,
            sourceLabel: String(sens.sourceLabel || '')
          }
        : null,
      empirical: emp && emp.result
        ? {
            configFingerprint: String(emp.result.configFingerprint || ''),
            datasetSha256: String(emp.result.datasetSha256 || ''),
            classification: String(emp.result.classification || ''),
            ok: Boolean(emp.result.ok),
            stale: Boolean(c.empiricalStale),
            isSyntheticDemo: Boolean(emp.isSyntheticDemo)
          }
        : (emp && emp.dataset ? { datasetSha256: String(emp.dataset.rawSha256 || ''), hasResult: false } : null),
      optimizer: opt && opt.result
        ? {
            fingerprint: String(opt.result.fingerprint || ''),
            ok: Boolean(opt.result.ok),
            status: String(opt.result.status || ''),
            stale: Boolean(c.optimizerStale)
          }
        : null,
      experiment: {
        plan: exp && exp.planResult
          ? {
              ok: Boolean(exp.planResult.ok),
              planFingerprint: String(exp.planResult.planFingerprint || ''),
              stale: Boolean(c.experimentPlanStale)
            }
          : null,
        analysis: exp && exp.analysisResult
          ? {
              ok: Boolean(exp.analysisResult.ok),
              analysisFingerprint: String(exp.analysisResult.analysisFingerprint || ''),
              decisionStatus: String(exp.analysisResult.decisionStatus || ''),
              stale: Boolean(c.experimentAnalysisStale)
            }
          : null
      }
    };

    return sha256Hex(canonicalStringify(payload));
  }

  /* =========================================================================
   * 2. Evidence Snapshot Builder (reuses authoritative engines only)
   * ========================================================================= */

  function findReferenceScenario(model) {
    if (!model || !Array.isArray(model.scenarios) || model.scenarios.length === 0) return null;
    return model.scenarios.find(function (s) { return s.isReference || s.id === 'reference'; }) || model.scenarios[0];
  }

  function findActiveScenario(model, activeScenarioId) {
    if (!model || !Array.isArray(model.scenarios) || model.scenarios.length === 0) return null;
    if (activeScenarioId) {
      const hit = model.scenarios.find(function (s) { return s.id === activeScenarioId; });
      if (hit) return hit;
    }
    return findReferenceScenario(model);
  }

  function buildEvidenceSnapshot(ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const model = c.model && typeof c.model === 'object' ? c.model : { schemaVersion: 1, nodes: [], edges: [], scenarios: [] };
    const nodes = Array.isArray(model.nodes) ? model.nodes : [];
    const edges = Array.isArray(model.edges) ? model.edges : [];
    const CG = resolveDep('CausalGraph', './causal-graph.js');
    const CA = resolveDep('CausalAnalysis', './analysis.js');
    const EST = resolveDep('CausalEstimator', './estimator.js');
    const OPT = resolveDep('CausalOptimizer', './optimizer.js');
    const EXP = resolveDep('CausalExperiment', './experiment.js');

    const refScenario = findReferenceScenario(model);
    const activeScenario = findActiveScenario(model, c.activeScenarioId);
    const activeScenarioId = activeScenario ? activeScenario.id : 'reference';

    const nodeById = new Map();
    const nodeOpaqueById = new Map();
    const sortedNodes = nodes.slice().sort(function (a, b) { return String(a.id).localeCompare(String(b.id)); });
    for (let i = 0; i < sortedNodes.length; i += 1) {
      const n = sortedNodes[i];
      nodeById.set(n.id, n);
      nodeOpaqueById.set(n.id, 'n-' + pad2(i + 1));
    }

    const edgeById = new Map();
    const edgeOpaqueById = new Map();
    const sortedEdges = edges.slice().sort(function (a, b) { return String(a.id).localeCompare(String(b.id)); });
    for (let i = 0; i < sortedEdges.length; i += 1) {
      const e = sortedEdges[i];
      edgeById.set(e.id, e);
      edgeOpaqueById.set(e.id, 'e-' + pad2(i + 1));
    }

    const rawSel = c.selection && typeof c.selection === 'object' ? c.selection : { kind: 'none', id: null };
    let selectionKind = 'none';
    let selectionId = null;
    let selectionRef = null;
    if (rawSel.kind === 'node' && nodeById.has(rawSel.id)) {
      selectionKind = 'node';
      selectionId = rawSel.id;
      selectionRef = nodeOpaqueById.get(rawSel.id);
    } else if (rawSel.kind === 'edge' && edgeById.has(rawSel.id)) {
      selectionKind = 'edge';
      selectionId = rawSel.id;
      selectionRef = edgeOpaqueById.get(rawSel.id);
    }

    // Determine staleness of active session workbenches using exact authoritative helper signatures
    const emp = c.empiricalSession && typeof c.empiricalSession === 'object' ? c.empiricalSession : null;
    let empiricalStale = Boolean(c.empiricalStale);
    if (
      !empiricalStale &&
      emp &&
      emp.result &&
      (emp.spec || (emp.strategy && emp.mapping)) &&
      EST &&
      typeof EST.isReceiptStale === 'function'
    ) {
      try {
        if (!emp.dataset) {
          empiricalStale = true;
        } else {
          const empModel = emp.modelSource === 'demo' && emp.demoModel ? emp.demoModel : model;
          const empSpec = emp.spec || {
            strategy: emp.strategy,
            mapping: emp.mapping,
            adjustmentSet: emp.adjustmentSet,
            seType: emp.seType,
            designEvidence: {
              explicitAssignmentConfirmed: Boolean(emp.explicitAssignmentConfirmed),
              randomizationProtocol: emp.randomizationProtocol || ''
            }
          };
          const staleCheck = EST.isReceiptStale(emp.result, emp.dataset, empModel, empSpec);
          if (staleCheck && staleCheck.stale) empiricalStale = true;
        }
      } catch (_ignore) {
        // Ignore if partial session context
      }
    }

    const opt = c.optimizerSession && typeof c.optimizerSession === 'object' ? c.optimizerSession : null;
    let optimizerStale = Boolean(c.optimizerStale);
    if (!optimizerStale && opt && opt.result && opt.lastConfig && OPT && typeof OPT.isResultStale === 'function') {
      try {
        if (OPT.isResultStale(model, opt.lastConfig, opt.result) === true) {
          optimizerStale = true;
        }
      } catch (_ignore) {
        // Ignore
      }
    }

    const exp = c.experimentSession && typeof c.experimentSession === 'object' ? c.experimentSession : null;
    let experimentPlanStale = Boolean(c.experimentPlanStale);
    let experimentAnalysisStale = Boolean(c.experimentAnalysisStale) || experimentPlanStale;
    if (
      !experimentAnalysisStale &&
      exp &&
      exp.analysisResult &&
      exp.planResult &&
      exp.dataset &&
      exp.mapping &&
      EXP &&
      typeof EXP.isAnalysisStale === 'function'
    ) {
      try {
        if (
          EXP.isAnalysisStale(exp.analysisResult, {
            dataset: exp.dataset,
            planResult: exp.planResult,
            mapping: exp.mapping
          }) === true
        ) {
          experimentAnalysisStale = true;
        }
      } catch (_ignore) {
        // Ignore
      }
    }

    const sens = c.sensitivityState && typeof c.sensitivityState === 'object' ? c.sensitivityState : null;
    const sensitivityStale = Boolean(sens && sens.result && sens.stale);

    const fingerprint = computeCopilotFingerprint(Object.assign({}, c, {
      activeScenarioId,
      selection: { kind: selectionKind, id: selectionId },
      empiricalStale,
      optimizerStale,
      experimentPlanStale,
      experimentAnalysisStale
    }));

    const graphDigest = CG && typeof CG.graphDigest === 'function' && nodes.length > 0
      ? CG.graphDigest(model)
      : sha256Hex('empty-graph');

    const items = [];
    function addItem(spec) {
      if (items.length >= MAX_EVIDENCE_ITEMS) return null;
      const ref = 'ev-' + pad2(items.length + 1);
      const flags = [];
      if (Array.isArray(spec.flagCodes)) {
        for (let i = 0; i < spec.flagCodes.length && flags.length < MAX_FLAGS_PER_ITEM; i += 1) {
          if (FLAG_CODE_SET.has(spec.flagCodes[i]) && flags.indexOf(spec.flagCodes[i]) === -1) {
            flags.push(spec.flagCodes[i]);
          }
        }
      }
      const metrics = {};
      if (spec.metrics && typeof spec.metrics === 'object') {
        const mKeys = Object.keys(spec.metrics);
        for (let i = 0; i < mKeys.length; i += 1) {
          const k = mKeys[i];
          if (METRIC_KEY_SET.has(k)) {
            const v = cleanNum(spec.metrics[k]);
            if (v !== null) metrics[k] = v;
          }
        }
      }
      const item = {
        ref,
        type: EVIDENCE_TYPE_SET.has(spec.type) ? spec.type : EVIDENCE_TYPES.BLOCKED,
        classification: EVIDENCE_TYPE_LABELS[spec.type] || EVIDENCE_TYPE_LABELS.blocked_or_insufficient,
        source: EVIDENCE_SOURCE_SET.has(spec.source) ? spec.source : 'workspace_state',
        freshness: FRESHNESS_SET.has(spec.freshness) ? spec.freshness : 'current',
        subjectRef: SUBJECT_REF_RE.test(spec.subjectRef || '') ? spec.subjectRef : 'workspace',
        subjectLabel: String(spec.subjectLabel || 'Workspace'),
        title: String(spec.title || 'Evidence item'),
        detail: String(spec.detail || ''),
        unit: String(spec.unit || ''),
        role: ROLE_SET.has(spec.role) ? spec.role : undefined,
        transform: TRANSFORM_SET.has(spec.transform) ? spec.transform : undefined,
        strength: STRENGTH_SET.has(spec.strength) ? spec.strength : undefined,
        unverified: Boolean(spec.unverified),
        synthetic: Boolean(spec.synthetic),
        flagCodes: flags,
        metrics,
        assumptions: Array.isArray(spec.assumptions) ? spec.assumptions.slice(0, 6) : [],
        limitations: Array.isArray(spec.limitations) ? spec.limitations.slice(0, 6) : [],
        fingerprint: String(spec.fingerprint || fingerprint),
        target: spec.target && typeof spec.target === 'object' ? spec.target : { view: 'canvas', sectionId: null }
      };
      items.push(item);
      return item;
    }

    // A. Empty graph guard
    if (nodes.length === 0) {
      addItem({
        type: EVIDENCE_TYPES.BLOCKED,
        source: 'workspace_state',
        freshness: 'missing',
        subjectRef: 'workspace',
        subjectLabel: 'Empty model',
        title: 'No variables in causal graph',
        detail: 'Add variables and directed relationships on the Causal canvas before running scenario, attribution, or identification checks.',
        flagCodes: ['empty_graph', 'missing_result'],
        metrics: { nodeCount: 0, edgeCount: 0 },
        limitations: ['No structural equations exist to evaluate.'],
        target: { view: 'canvas', sectionId: null }
      });
    }

    // B. Authoritative Scenario Evaluation & Sign-Conflict Attribution (CausalAnalysis)
    let evalRef = null;
    let evalActive = null;
    let signConflict = null;
    if (nodes.length > 0 && CA && typeof CA.evaluateDetailed === 'function') {
      try {
        evalRef = CA.evaluateDetailed(model, refScenario || {});
        evalActive = CA.evaluateDetailed(model, activeScenario || refScenario || {});
      } catch (_err) {
        evalRef = null;
        evalActive = null;
      }
    }

    const outcomeNode = nodes.find(function (n) { return n.role === 'outcome'; }) || null;
    const objectiveNode = nodes.find(function (n) { return n.role === 'objective'; }) || null;

    if (evalActive && evalRef && outcomeNode && objectiveNode && CA && typeof CA.explainSignConflict === 'function') {
      try {
        signConflict = CA.explainSignConflict(model, activeScenario || refScenario || {}, outcomeNode.id, objectiveNode.id);
      } catch (_err) {
        signConflict = null;
      }
    }

    if (evalActive && evalRef) {
      const scenName = activeScenario ? activeScenario.name : 'Reference';
      const refName = refScenario ? refScenario.name : 'Reference';

      // Outcome summary item
      if (outcomeNode && typeof evalActive.values[outcomeNode.id] === 'number') {
        const val = evalActive.values[outcomeNode.id];
        const refVal = evalRef.values[outcomeNode.id];
        const delta = evalActive.deltas[outcomeNode.id];
        addItem({
          type: EVIDENCE_TYPES.STRUCTURAL,
          source: 'scenario_eval',
          freshness: 'current',
          subjectRef: nodeOpaqueById.get(outcomeNode.id),
          subjectLabel: outcomeNode.name,
          title: outcomeNode.name + ' (' + scenName + ' vs ' + refName + ')',
          detail: outcomeNode.name + ' is ' + fmtVal(val, outcomeNode.unit) +
            ' in ' + scenName + ' (Reference: ' + fmtVal(refVal, outcomeNode.unit) +
            ', delta ' + fmtDelta(delta, outcomeNode.unit) + ').',
          unit: outcomeNode.unit || '',
          role: outcomeNode.role,
          flagCodes: signConflict && signConflict.oppositeSigns ? ['opposite_sign_conflict'] : [],
          metrics: { value: val, referenceValue: refVal, delta },
          assumptions: ['Evaluated deterministically under assumed structural equations in ' + scenName + '.'],
          limitations: ['Conditional on modeled variables and functional forms; external costs or unmodeled factors are excluded.'],
          target: { view: 'scenario', sectionId: 'attribution-section', selectNodeId: outcomeNode.id }
        });
      }

      // Objective & Sign-Conflict decomposition item
      if (objectiveNode && typeof evalActive.values[objectiveNode.id] === 'number') {
        const val = evalActive.values[objectiveNode.id];
        const refVal = evalRef.values[objectiveNode.id];
        const delta = evalActive.deltas[objectiveNode.id];
        const flags = [];
        let detail = objectiveNode.name + ' is ' + fmtVal(val, objectiveNode.unit) +
          ' in ' + scenName + ' (Reference: ' + fmtVal(refVal, objectiveNode.unit) +
          ', delta ' + fmtDelta(delta, objectiveNode.unit) + ').';
        const metrics = { value: val, referenceValue: refVal, delta };
        if (signConflict && signConflict.oppositeSigns) {
          flags.push('opposite_sign_conflict');
          metrics.directDelta = signConflict.negativeSum;
          metrics.indirectDelta = signConflict.positiveSum;
          const negPart = signConflict.negativeSum < 0
            ? (' - ' + fmtVal(Math.abs(signConflict.negativeSum), objectiveNode.unit))
            : (' + ' + fmtVal(signConflict.negativeSum, objectiveNode.unit));
          detail = signConflict.summary + ' (' +
            fmtVal(refVal, objectiveNode.unit) + ' -> ' + fmtVal(val, objectiveNode.unit) +
            ', ' + fmtDelta(delta, objectiveNode.unit) + ' = ' +
            fmtDelta(signConflict.positiveSum, objectiveNode.unit) + negPart + ').';
        }
        addItem({
          type: EVIDENCE_TYPES.STRUCTURAL,
          source: signConflict && signConflict.oppositeSigns ? 'attribution' : 'scenario_eval',
          freshness: 'current',
          subjectRef: nodeOpaqueById.get(objectiveNode.id),
          subjectLabel: objectiveNode.name,
          title: signConflict && signConflict.oppositeSigns
            ? 'Opposite-sign attribution: ' + outcomeNode.name + ' vs ' + objectiveNode.name
            : objectiveNode.name + ' (' + scenName + ' vs ' + refName + ')',
          detail,
          unit: objectiveNode.unit || '',
          role: objectiveNode.role,
          flagCodes: flags,
          metrics,
          assumptions: [
            signConflict && signConflict.objective && signConflict.objective.disclosure
              ? signConflict.objective.disclosure
              : 'Evaluated deterministically under assumed structural equations.'
          ],
          limitations: [
            (signConflict && signConflict.qualification) ||
              'Conditional on assumed structural equations and inputs; costs or effects outside this graph are excluded.'
          ],
          target: { view: 'scenario', sectionId: 'attribution-section', selectNodeId: objectiveNode.id }
        });
      }

      // Selected node or edge detail item
      if (selectionKind === 'node') {
        const selNode = nodeById.get(selectionId);
        const val = evalActive.values[selNode.id];
        const refVal = evalRef.values[selNode.id];
        const delta = evalActive.deltas[selNode.id];
        const prov = selNode.provenance || {};
        const flags = [];
        if (selNode.observed === false) flags.push('unobserved_node');
        if (!prov.sourceType || prov.sourceType === 'assumption') flags.push('assumption_only');
        if (!prov.strength || prov.strength === 'low') flags.push('low_strength');
        if (!selNode.bounds) flags.push('missing_bounds');
        addItem({
          type: EVIDENCE_TYPES.STRUCTURAL,
          source: 'scenario_eval',
          freshness: 'current',
          subjectRef: selectionRef,
          subjectLabel: selNode.name,
          title: 'Selected variable: ' + selNode.name + ' (' + selNode.role + ')',
          detail: selNode.name + ' evaluates to ' + fmtVal(val, selNode.unit) +
            ' (Reference ' + fmtVal(refVal, selNode.unit) + ', delta ' + fmtDelta(delta, selNode.unit) +
            '; provenance: ' + (prov.sourceType || 'assumption') + ', strength: ' + (prov.strength || 'low') + ').',
          unit: selNode.unit || '',
          role: selNode.role,
          strength: STRENGTH_SET.has(prov.strength) ? prov.strength : 'low',
          flagCodes: flags,
          metrics: { value: val, referenceValue: refVal, delta },
          assumptions: [
            selNode.observed === false
              ? 'Marked unobserved (latent) in the causal graph.'
              : 'Marked observed; baseline ' + fmtVal(selNode.base, selNode.unit) + '.'
          ],
          limitations: ['Variable specification represents an explicit modeling assumption unless backed by verified evidence.'],
          target: { view: 'canvas', sectionId: null, selectNodeId: selNode.id }
        });
      } else if (selectionKind === 'edge') {
        const selEdge = edgeById.get(selectionId);
        const fromNode = nodeById.get(selEdge.from);
        const toNode = nodeById.get(selEdge.to);
        const fromName = fromNode ? fromNode.name : selEdge.from;
        const toName = toNode ? toNode.name : selEdge.to;
        const contrib = evalActive.edgeContributions && evalActive.edgeContributions[selEdge.id];
        const contribVal = contrib && typeof contrib.contribution === 'number' ? contrib.contribution : null;
        const prov = selEdge.provenance || {};
        const hasUnverifiedReceipt = Boolean(selEdge.empiricalReceipt);
        const flags = [];
        if (selEdge.transform === 'log') flags.push('log_transform');
        if (!prov.sourceType || prov.sourceType === 'assumption') flags.push('assumption_only');
        if (!prov.strength || prov.strength === 'low') flags.push('low_strength');
        if (!selEdge.bounds) flags.push('missing_bounds');
        if (hasUnverifiedReceipt) flags.push('unverified_import_receipt');
        addItem({
          type: EVIDENCE_TYPES.STRUCTURAL,
          source: 'attribution',
          freshness: 'current',
          subjectRef: selectionRef,
          subjectLabel: fromName + ' -> ' + toName,
          title: 'Selected relationship: ' + fromName + ' -> ' + toName,
          detail: 'Assumed ' + selEdge.transform + ' edge (coef ' + fmtNum(selEdge.coefficient) +
            (selEdge.transform === 'log' ? ', scale ' + fmtNum(selEdge.scale) : '') + ')' +
            (contribVal !== null ? ' contributes ' + fmtDelta(contribVal, toNode ? toNode.unit : '') + ' in ' + scenName : '') +
            '. Provenance: ' + (prov.sourceType || 'assumption') + ' (' + (prov.strength || 'low') + ').',
          unit: toNode ? (toNode.unit || '') : '',
          transform: selEdge.transform,
          strength: STRENGTH_SET.has(prov.strength) ? prov.strength : 'low',
          unverified: hasUnverifiedReceipt,
          flagCodes: flags,
          metrics: { value: selEdge.coefficient, delta: contribVal },
          assumptions: [
            selEdge.transform === 'log'
              ? 'Logarithmic response requires source delta > -' + fmtNum(selEdge.scale) + '.'
              : 'Linear response proportional to source delta from baseline.'
          ],
          limitations: hasUnverifiedReceipt
            ? ['Attached imported empirical receipt is unverified metadata and does not prove this edge coefficient.']
            : ['Directed arrow represents a modeling assumption, not an empirically identified effect.'],
          target: { view: 'canvas', sectionId: null, selectEdgeId: selEdge.id }
        });
      }
    }

    // C. Authoritative Graph Diagnostics, Provenance Gaps & Backdoor Identification (CausalGraph)
    if (nodes.length > 0 && CG && typeof CG.reviewModel === 'function') {
      const review = CG.reviewModel(model);
      const diags = Array.isArray(review.diagnostics) ? review.diagnostics : [];
      const errors = review.summary ? review.summary.errors : 0;
      const warnings = review.summary ? review.summary.warnings : 0;
      const assumptionGaps = diags.filter(function (d) { return d.category === 'provenance'; });
      const unverifiedEdges = edges.filter(function (e) { return Boolean(e.empiricalReceipt); });
      const unobservedNodes = nodes.filter(function (n) { return n.observed === false; });

      const flags = [];
      if (assumptionGaps.length > 0) flags.push('assumption_only');
      if (unobservedNodes.length > 0) flags.push('unobserved_node');
      if (unverifiedEdges.length > 0) flags.push('unverified_import_receipt');

      addItem({
        type: EVIDENCE_TYPES.STRUCTURAL,
        source: 'graph_review',
        freshness: 'current',
        subjectRef: 'workspace',
        subjectLabel: 'Graph diagnostics',
        title: 'Structural & provenance audit (' + errors + ' errors, ' + warnings + ' warnings, ' + assumptionGaps.length + ' assumption flags)',
        detail: 'Rules-based graph review found ' + errors + ' error(s), ' + warnings + ' warning(s), ' +
          assumptionGaps.length + ' assumption-based specification(s), ' + unobservedNodes.length +
          ' unobserved variable(s), and ' + unverifiedEdges.length + ' edge(s) with unverified imported receipts.',
        unverified: unverifiedEdges.length > 0,
        flagCodes: flags,
        metrics: {
          errorCount: errors,
          warningCount: warnings,
          gapCount: assumptionGaps.length,
          nodeCount: nodes.length,
          edgeCount: edges.length
        },
        assumptions: ['Rules-based structural and metadata check over the current DAG.'],
        limitations: [review.disclaimer || 'Structural audit checks graph logic and provenance fields; it cannot prove missing confounders do not exist.'],
        target: { view: 'evidence', sectionId: 'diagnostics-section' }
      });

      // Backdoor identification for relevant pair (selection or first intervention -> outcome)
      const interventionNode = (selectionKind === 'node' && nodeById.get(selectionId).role === 'intervention')
        ? nodeById.get(selectionId)
        : (nodes.find(function (n) { return n.role === 'intervention'; }) || null);
      const bdOutcome = (selectionKind === 'node' && (nodeById.get(selectionId).role === 'outcome' || nodeById.get(selectionId).role === 'objective'))
        ? nodeById.get(selectionId)
        : (outcomeNode || objectiveNode);

      if (interventionNode && bdOutcome && interventionNode.id !== bdOutcome.id && typeof CG.analyzeBackdoor === 'function') {
        const bd = CG.analyzeBackdoor(model, interventionNode.id, bdOutcome.id);
        const bdFlags = [];
        if (Array.isArray(bd.unobservedConfounders) && bd.unobservedConfounders.length > 0) bdFlags.push('unobserved_confounder');
        if (Array.isArray(bd.mediators) && bd.mediators.length > 0) bdFlags.push('mediator_warning');
        if ((Array.isArray(bd.colliders) && bd.colliders.length > 0) || (Array.isArray(bd.mBiasWarnings) && bd.mBiasWarnings.length > 0)) {
          bdFlags.push('collider_or_mbias');
        }
        const sets = Array.isArray(bd.minimalAdjustmentSets) ? bd.minimalAdjustmentSets : [];
        const setDesc = bd.identifiable
          ? (sets.length > 0 && sets[0].length === 0
              ? 'No open backdoor paths under this DAG (empty adjustment set {} is valid).'
              : 'Minimal valid adjustment set(s): ' + sets.slice(0, 3).map(function (s) {
                  return '{' + s.map(function (id) { return nodeById.has(id) ? nodeById.get(id).name : id; }).join(', ') + '}';
                }).join(' or ') + '.')
          : 'Not backdoor-identifiable under this DAG (' + String(bd.reason || 'unobserved confounding') + ').';
        const mediatorNote = Array.isArray(bd.mediators) && bd.mediators.length > 0
          ? ' Do not adjust for mediator(s): ' + bd.mediators.map(function (id) { return nodeById.has(id) ? nodeById.get(id).name : id; }).join(', ') + '.'
          : '';
        const colliderNote = Array.isArray(bd.colliders) && bd.colliders.length > 0
          ? ' Avoid conditioning on collider(s): ' + bd.colliders.map(function (id) { return nodeById.has(id) ? nodeById.get(id).name : id; }).join(', ') + '.'
          : '';
        addItem({
          type: bd.identifiable ? EVIDENCE_TYPES.STRUCTURAL : EVIDENCE_TYPES.BLOCKED,
          source: 'backdoor',
          freshness: 'current',
          subjectRef: nodeOpaqueById.get(interventionNode.id),
          subjectLabel: interventionNode.name + ' -> ' + bdOutcome.name,
          title: 'Backdoor identification: ' + interventionNode.name + ' -> ' + bdOutcome.name,
          detail: setDesc + mediatorNote + colliderNote,
          flagCodes: bdFlags,
          metrics: {
            gapCount: Array.isArray(bd.unobservedConfounders) ? bd.unobservedConfounders.length : 0
          },
          assumptions: ['Structural d-separation assumes the drawn DAG is complete and omits no unmodeled confounders.'],
          limitations: [bd.disclaimer || 'Logical property of the graph, not empirical proof of identification.'],
          target: { view: 'evidence', sectionId: 'backdoor-section' }
        });
      }
    }

    // D. Current Structural Sensitivity (never auto-run; strictly not a CI; requires valid entry)
    if (sens && sens.result && Array.isArray(sens.result.entries) && sens.result.entries.length > 0) {
      const topEntry = sens.result.entries.find(function (e) { return e && e.valid !== false; }) || null;
      const tNode = nodeById.get(sens.result.targetId);
      const tUnit = sens.result.targetUnit || (tNode ? tNode.unit : '');
      const tName = sens.result.targetName || (tNode ? tNode.name : sens.result.targetId);
      if (!topEntry) {
        addItem({
          type: EVIDENCE_TYPES.BLOCKED,
          source: 'sensitivity',
          freshness: sensitivityStale ? 'stale' : 'current',
          subjectRef: tNode ? nodeOpaqueById.get(tNode.id) : 'workspace',
          subjectLabel: tName,
          title: 'Sensitivity sweep had no valid parameter ranges: ' + tName,
          detail: 'All configured sensitivity sweep targets failed validation or log-domain checks. Adjust parameter bounds and re-run.',
          unit: tUnit,
          flagCodes: sensitivityStale ? ['sensitivity_not_ci', 'stale_result'] : ['sensitivity_not_ci'],
          limitations: ['Structural sensitivity ranges are not probabilistic confidence intervals.'],
          target: { view: 'scenario', sectionId: 'sensitivity-section' }
        });
      } else {
        const minVal = typeof topEntry.low === 'number' ? topEntry.low
          : (typeof topEntry.minOutput === 'number' ? topEntry.minOutput : topEntry.min);
        const maxVal = typeof topEntry.high === 'number' ? topEntry.high
          : (typeof topEntry.maxOutput === 'number' ? topEntry.maxOutput : topEntry.max);
        addItem({
          type: sensitivityStale ? EVIDENCE_TYPES.BLOCKED : EVIDENCE_TYPES.STRUCTURAL,
          source: 'sensitivity',
          freshness: sensitivityStale ? 'stale' : 'current',
          subjectRef: tNode ? nodeOpaqueById.get(tNode.id) : 'workspace',
          subjectLabel: tName,
          title: (sensitivityStale ? 'Stale sensitivity sweep: ' : 'Structural sensitivity: ') + tName,
          detail: 'Top driver "' + String(topEntry.name || topEntry.label || topEntry.id || 'parameter') + '" moves ' + tName +
            ' from ' + fmtVal(minVal, tUnit) + ' to ' + fmtVal(maxVal, tUnit) +
            ' (baseline ' + fmtVal(sens.result.baselineOutput, tUnit) + '). ' +
            (CA && CA.SENSITIVITY_LABEL ? CA.SENSITIVITY_LABEL : 'Sensitivity bounds under the structural model (not probabilistic confidence intervals).'),
          unit: tUnit,
          flagCodes: sensitivityStale ? ['sensitivity_not_ci', 'stale_result'] : ['sensitivity_not_ci'],
          metrics: {
            value: sens.result.baselineOutput,
            minValue: minVal,
            maxValue: maxVal
          },
          assumptions: ['One-at-a-time deterministic sweep across ' + (sens.sourceLabel || 'selected parameter bounds') + '.'],
          limitations: [
            'Structural sensitivity ranges are not probabilistic confidence intervals.',
            sensitivityStale ? 'Model changed after this sweep ran; re-run sensitivity to refresh.' : 'Does not capture joint nonlinear parameter uncertainty.'
          ],
          target: { view: 'scenario', sectionId: 'sensitivity-section' }
        });
      }
    } else {
      addItem({
        type: EVIDENCE_TYPES.BLOCKED,
        source: 'sensitivity',
        freshness: 'missing',
        subjectRef: 'workspace',
        subjectLabel: 'Structural sensitivity',
        title: 'Sensitivity sweep not yet run',
        detail: 'No structural sensitivity sweep is currently loaded in this session. Open Structural sensitivity to test parameter bounds.',
        flagCodes: ['missing_result', 'sensitivity_not_ci'],
        limitations: ['Counterfactual does not auto-run sweeps or invent sensitivity ranges.'],
        target: { view: 'scenario', sectionId: 'sensitivity-section' }
      });
    }

    // E. Current Empirical Inference Session (never auto-run; never elevates non-causal association)
    if (emp && emp.result) {
      const r = emp.result;
      const isSynth = Boolean(emp.isSyntheticDemo);
      const outcomeUnit = (r.units && r.units.outcome) || '';
      const estTitle = (r.estimand && r.estimand.treatmentLabel && r.estimand.outcomeLabel)
        ? (r.estimand.treatmentLabel + ' -> ' + r.estimand.outcomeLabel)
        : 'Empirical ATE';
      const nTotal = r.sampleSummary ? r.sampleSummary.nTotal : null;
      const nTreated = r.sampleSummary ? r.sampleSummary.nTreated : null;
      const nControl = r.sampleSummary ? r.sampleSummary.nControl : null;

      if (empiricalStale) {
        addItem({
          type: EVIDENCE_TYPES.BLOCKED,
          source: 'empirical',
          freshness: 'stale',
          subjectRef: 'workspace',
          subjectLabel: estTitle,
          title: 'Stale empirical estimate: ' + estTitle,
          detail: 'Graph, dataset, or estimation settings changed after this empirical estimate ran. Re-run empirical estimation before relying on it.',
          unit: outcomeUnit,
          synthetic: isSynth,
          flagCodes: isSynth ? ['stale_result', 'synthetic_demo'] : ['stale_result'],
          metrics: { nTotal, nTreated, nControl },
          limitations: ['Stale empirical receipt cannot be used for causal claims until recomputed.'],
          fingerprint: r.configFingerprint || fingerprint,
          target: { view: 'evidence', sectionId: 'empirical-section' }
        });
      } else if (!r.ok || r.classification === 'blocked' || r.causalEligible === false) {
        // Check if descriptive association is present (e.g. naive confounded +7)
        const assoc = r.descriptiveAssociation;
        const isAssoc = Boolean(assoc && typeof assoc.estimate === 'number');
        const errMsgs = Array.isArray(r.errors) ? r.errors.map(function (e) { return typeof e === 'string' ? e : (e && e.message) || ''; }).filter(Boolean) : [];
        const flags = [];
        if (isAssoc) flags.push('non_causal_association');
        if (r.diagnostics && r.diagnostics.overlap && r.diagnostics.overlap.positivityViolated) flags.push('positivity_violation');
        if (errMsgs.some(function (m) { return /adjust|backdoor|confound|identif/i.test(m); })) flags.push('invalid_adjustment_set');
        if (isSynth) flags.push('synthetic_demo');

        addItem({
          type: isAssoc ? EVIDENCE_TYPES.ASSOCIATION : EVIDENCE_TYPES.BLOCKED,
          source: 'empirical',
          freshness: 'current',
          subjectRef: 'workspace',
          subjectLabel: estTitle,
          title: isAssoc
            ? 'Unidentified descriptive association (non-causal): ' + estTitle
            : 'Empirical causal estimate blocked: ' + estTitle,
          detail: (isAssoc
            ? 'Unadjusted observational difference is ' + fmtDelta(assoc.estimate, outcomeUnit) +
              (Array.isArray(assoc.ci95) ? ' (95% CI [' + fmtNum(assoc.ci95[0], 3) + ', ' + fmtNum(assoc.ci95[1], 3) + '])' : '') +
              '. Marked strictly non-causal because causal identification is not satisfied. '
            : 'Causal estimation is blocked. ') +
            (errMsgs.length > 0 ? errMsgs[0] : 'Provide a valid identification strategy or valid backdoor adjustment set.'),
          unit: outcomeUnit,
          synthetic: isSynth,
          flagCodes: flags,
          metrics: isAssoc
            ? {
                ate: assoc.estimate,
                se: assoc.se,
                ciLow: Array.isArray(assoc.ci95) ? assoc.ci95[0] : null,
                ciHigh: Array.isArray(assoc.ci95) ? assoc.ci95[1] : null,
                pValue: assoc.pValue,
                nTotal,
                nTreated: assoc.nTreated ?? nTreated,
                nControl: assoc.nControl ?? nControl
              }
            : { nTotal, nTreated, nControl },
          assumptions: [],
          limitations: [
            isAssoc
              ? 'Descriptive association only; confounding can severely bias this contrast. Do not interpret as a causal effect.'
              : (errMsgs[0] || 'Identification or overlap requirements were not met.'),
            'Raw dataset rows stay in browser session memory and are never persisted or sent to any model.'
          ],
          fingerprint: r.configFingerprint || fingerprint,
          target: { view: 'evidence', sectionId: 'empirical-section' }
        });
      } else {
        const isRct = r.strategy === 'randomized_experiment' || r.strategy === 'randomized' || r.classification === 'randomized_experiment';
        const flags = [];
        if (isSynth) flags.push('synthetic_demo');
        if (r.diagnostics && r.diagnostics.tinySample && r.diagnostics.tinySample.flagged) flags.push('tiny_sample');
        if (r.diagnostics && r.diagnostics.overlap && r.diagnostics.overlap.extrapolationRisk) flags.push('imbalance_caution');
        if (Array.isArray(r.ci95) && r.ci95[0] <= 0 && r.ci95[1] >= 0) flags.push('nonsignificant_ci_includes_zero');
        const adjStr = Array.isArray(r.adjustmentSet) && r.adjustmentSet.length > 0
          ? ' adjusting for {' + r.adjustmentSet.join(', ') + '}'
          : '';
        addItem({
          type: isRct ? EVIDENCE_TYPES.EXPERIMENT_ITT : EVIDENCE_TYPES.EMPIRICAL,
          source: 'empirical',
          freshness: 'current',
          subjectRef: 'workspace',
          subjectLabel: estTitle,
          title: (isRct ? 'Randomized empirical ATE: ' : 'Backdoor-adjusted empirical ATE: ') + estTitle,
          detail: 'Estimated ATE is ' + fmtDelta(r.estimate, outcomeUnit) +
            (Array.isArray(r.ci95) ? ' (statistical 95% CI [' + fmtNum(r.ci95[0], 3) + ', ' + fmtNum(r.ci95[1], 3) + ']' : '') +
            ', SE ' + fmtNum(r.se, 4) + ', p = ' + (typeof r.pValue === 'number' ? fmtNum(r.pValue, 4) : 'N/A') + ')' +
            adjStr + '. Distinct from structural graph assumptions (no automatic ATE-to-edge promotion).',
          unit: outcomeUnit,
          synthetic: isSynth,
          flagCodes: flags,
          metrics: {
            ate: r.estimate,
            se: r.se,
            ciLow: Array.isArray(r.ci95) ? r.ci95[0] : null,
            ciHigh: Array.isArray(r.ci95) ? r.ci95[1] : null,
            pValue: r.pValue,
            nTotal,
            nTreated,
            nControl
          },
          assumptions: Array.isArray(r.assumptions) ? r.assumptions.slice(0, 4) : [],
          limitations: Array.isArray(r.caveats) && r.caveats.length > 0
            ? r.caveats.slice(0, 4)
            : ['Conditional on stated design/DAG assumptions; no automatic edge coefficient promotion.'],
          fingerprint: r.configFingerprint || fingerprint,
          target: { view: 'evidence', sectionId: 'empirical-section' }
        });
      }
    } else {
      addItem({
        type: EVIDENCE_TYPES.BLOCKED,
        source: 'empirical',
        freshness: 'missing',
        subjectRef: 'workspace',
        subjectLabel: 'Empirical ATE',
        title: 'No empirical estimate in session',
        detail: 'Upload a local CSV/JSON dataset or load a synthetic demo in Evidence review to run identification-gated ATE estimation.',
        flagCodes: ['missing_result'],
        limitations: ['Without local data and a valid identification strategy, causal effects remain structural model assumptions only.'],
        target: { view: 'evidence', sectionId: 'empirical-section' }
      });
    }

    // F. Current Decision Optimizer Session
    if (opt && opt.result) {
      const or = opt.result;
      const objNode = nodeById.get(or.objectiveNodeId);
      const objName = or.objectiveNodeName || (objNode ? objNode.name : (or.objectiveNodeId || 'Objective'));
      const objUnit = or.objectiveUnit || (objNode ? objNode.unit : '');
      const tested = or.counts && typeof or.counts.evaluated === 'number' ? or.counts.evaluated : null;
      const feasibleCount = or.counts && typeof or.counts.feasible === 'number' ? or.counts.feasible : 0;

      if (optimizerStale) {
        addItem({
          type: EVIDENCE_TYPES.BLOCKED,
          source: 'optimizer',
          freshness: 'stale',
          subjectRef: objNode ? nodeOpaqueById.get(objNode.id) : 'workspace',
          subjectLabel: objName,
          title: 'Stale optimizer result: ' + objName,
          detail: 'Model parameters, overrides, or constraints changed since optimization ran. Re-run optimization before creating a scenario.',
          unit: objUnit,
          flagCodes: ['stale_result', 'bounded_grid_only'],
          metrics: { combinationCount: tested, feasibleCount },
          limitations: ['Stale recommendation is blocked from scenario creation until recomputed.'],
          fingerprint: or.fingerprint || fingerprint,
          target: { view: 'scenario', sectionId: 'optimizer-section' }
        });
      } else if (!or.ok || or.status === 'infeasible' || or.feasible === false || !or.best) {
        const failDetail = or.reason || or.error ||
          ('0 of ' + (tested ?? 0) + ' tested discrete grid points satisfied all constraints and log-domain restrictions.');
        addItem({
          type: EVIDENCE_TYPES.BLOCKED,
          source: 'optimizer',
          freshness: 'current',
          subjectRef: objNode ? nodeOpaqueById.get(objNode.id) : 'workspace',
          subjectLabel: objName,
          title: 'No feasible optimizer solution for ' + objName,
          detail: failDetail + ' No recommendation is fabricated.',
          unit: objUnit,
          flagCodes: ['infeasible_grid', 'bounded_grid_only'],
          metrics: { combinationCount: tested, feasibleCount: 0 },
          limitations: [
            'Tested only a finite discrete grid; relaxing constraints or widening candidate values may reveal feasible options.',
            or.caveat || 'Bounded discrete structural search only.'
          ],
          fingerprint: or.fingerprint || fingerprint,
          target: { view: 'scenario', sectionId: 'optimizer-section' }
        });
      } else {
        const best = or.best;
        const deltaRef = best.objectiveDeltaVsReference !== undefined
          ? best.objectiveDeltaVsReference
          : or.objectiveDeltaVsReference;
        const dvEntries = Object.entries(best.decisionValues || {}).map(function (kv) {
          const dn = nodeById.get(kv[0]);
          return (dn ? dn.name : kv[0]) + '=' + fmtVal(kv[1], dn ? dn.unit : '');
        });
        const cResults = Array.isArray(best.constraintResults) ? best.constraintResults : [];
        const hasWeighted = cResults.some(function (cr) { return cr && cr.weights && Object.keys(cr.weights).length > 0; }) ||
          (Array.isArray(opt.constraints) && opt.constraints.some(function (cc) { return cc && cc.type === 'budget_sum' && cc.weights; }));
        const constraintText = cResults.length > 0
          ? ' Satisfies constraints: ' + cResults.map(function (cr) { return (cr.label || cr.nodeId) + ' (' + fmtVal(cr.actual, cr.unit || '') + ')'; }).join('; ') + '.'
          : '';
        const flags = ['bounded_grid_only'];
        if (hasWeighted) flags.push('weighted_budget_constraint');
        if (or.tieCount > 1) flags.push('tie_present');
        addItem({
          type: EVIDENCE_TYPES.STRUCTURAL,
          source: 'optimizer',
          freshness: 'current',
          subjectRef: objNode ? nodeOpaqueById.get(objNode.id) : 'workspace',
          subjectLabel: objName,
          title: 'Bounded discrete optimum for ' + objName + ': ' + fmtVal(best.objectiveValue, objUnit),
          detail: 'Best feasible grid point (' + dvEntries.join(', ') + ') reaches ' +
            fmtVal(best.objectiveValue, objUnit) + ' (' + fmtDelta(deltaRef, objUnit) + ' vs Reference) across ' +
            feasibleCount + ' feasible of ' + tested + ' tested discrete combinations.' + constraintText,
          unit: objUnit,
          flagCodes: flags,
          metrics: {
            value: best.objectiveValue,
            referenceValue: or.referenceObjectiveValue,
            delta: deltaRef,
            combinationCount: tested,
            feasibleCount
          },
          assumptions: ['Manipulable intervention variables only; context variables remain fixed at their reference/override values.'],
          limitations: [
            or.caveat || 'Conditional structural recommendation over the tested discrete grid under assumed equations. Not a global continuous optimum.'
          ],
          fingerprint: or.fingerprint || fingerprint,
          target: { view: 'scenario', sectionId: 'optimizer-section' }
        });
      }
    } else {
      addItem({
        type: EVIDENCE_TYPES.BLOCKED,
        source: 'optimizer',
        freshness: 'missing',
        subjectRef: 'workspace',
        subjectLabel: 'Decision optimizer',
        title: 'Decision optimizer not yet run',
        detail: 'Open Decision optimizer in Scenario lab to search a bounded discrete grid over manipulable interventions with optional constraints.',
        flagCodes: ['missing_result', 'bounded_grid_only'],
        limitations: ['No optimum is claimed without running a bounded search under explicit constraints.'],
        target: { view: 'scenario', sectionId: 'optimizer-section' }
      });
    }

    // G. Current Experiment Plan & ITT Analysis Session
    if (exp && exp.planResult && exp.planResult.ok && exp.planResult.sizing) {
      const p = exp.planResult;
      const sz = p.sizing;
      const planSpec = p.plan || {};
      const perArm = sz.nPerArm ?? sz.requiredAnalyzedPerArm ?? sz.sampleSizePerArm ?? sz.perArm;
      const totalSample = sz.nTotal ?? sz.totalRequiredAnalyzed ?? sz.totalSampleSize ?? (typeof perArm === 'number' ? perArm * 2 : null);
      const enrollTotal = sz.nTotalWithAttrition ?? sz.totalEnrollmentWithAttrition ?? sz.totalEnrollmentRequired ?? totalSample;
      addItem({
        type: experimentPlanStale ? EVIDENCE_TYPES.BLOCKED : EVIDENCE_TYPES.EXPERIMENT_ITT,
        source: 'experiment',
        freshness: experimentPlanStale ? 'stale' : 'current',
        subjectRef: 'workspace',
        subjectLabel: planSpec.primaryOutcome || 'Experiment plan',
        title: (experimentPlanStale ? 'Stale experiment plan: ' : 'Fixed-horizon experiment plan: ') +
          (typeof perArm === 'number' ? perArm + '/arm (' + totalSample + ' total)' : 'configured'),
        detail: 'Locked two-sided alpha=0.05, 50/50 allocation, power ' + fmtNum((planSpec.power ?? 0.8) * 100, 0) +
          '%, MDE ' + fmtVal(planSpec.mde, planSpec.outcomeUnit || '') +
          ' requires ' + perArm + ' analyzed units/arm (' + totalSample + ' total' +
          (enrollTotal && enrollTotal !== totalSample ? '; ' + enrollTotal + ' enrolled accounting for attrition' : '') + ').',
        unit: planSpec.outcomeUnit || '',
        flagCodes: experimentPlanStale ? ['plan_only', 'stale_result'] : ['plan_only'],
        metrics: {
          samplePerArm: perArm,
          totalSample,
          mde: planSpec.mde,
          power: planSpec.power
        },
        assumptions: Array.isArray(p.assumptions) ? p.assumptions.slice(0, 3) : ['Fixed-horizon normal approximation; no optional stopping/peeking.'],
        limitations: experimentPlanStale
          ? ['Plan inputs changed since sizing ran; re-run plan before analyzing outcomes.']
          : ['Sizing relies on assumed baseline SD and fixed-horizon evaluation.'],
        fingerprint: p.planFingerprint || fingerprint,
        target: { view: 'experiments', sectionId: 'exp-plan-section' }
      });
    }

    if (exp && exp.analysisResult) {
      const a = exp.analysisResult;
      const isSynth = Boolean(exp.isSyntheticDemo);
      const pSum = a.planSummary || {};
      const oUnit = pSum.outcomeUnit || '';
      const srm = a.srm || null;
      const primary = a.primary || null;
      const sig = a.significance || {};
      const blocked = !a.ok || Boolean(a.recommendationBlocked) || a.decisionStatus === 'blocked_validity' || a.decisionStatus === 'underpowered_or_tiny';
      const flags = [];
      if (experimentAnalysisStale) flags.push('stale_result');
      if (isSynth) flags.push('synthetic_demo');
      if (srm && (srm.srmFlagged === true || srm.status === 'serious_mismatch' || srm.status === 'fail' || srm.status === 'alert' || srm.failed)) flags.push('srm_failed');
      else if (srm && srm.status === 'caution') flags.push('srm_caution');
      if (a.decisionStatus === 'underpowered_or_tiny' || (Array.isArray(a.blockReasons) && a.blockReasons.some(function (r) { return /underpower|tiny|sample/i.test(String(r)); }))) {
        flags.push('underpowered_or_tiny');
      }
      if (a.attrition && a.attrition.severeAttritionFlag) flags.push('severe_attrition');
      if (a.ok && !sig.statisticallySignificant) flags.push('nonsignificant_ci_includes_zero');
      if (a.decisionStatus === 'statistically_significant_not_practical') flags.push('below_practical_mde');
      if (Array.isArray(a.secondaryOutcomes) && a.secondaryOutcomes.length > 0) flags.push('secondary_exploratory');

      const reasons = Array.isArray(a.blockReasons) && a.blockReasons.length > 0
        ? a.blockReasons
        : (Array.isArray(a.errors) ? a.errors : []);

      let detail = '';
      if (experimentAnalysisStale) {
        detail = 'Experiment plan, dataset, or mapping changed since this ITT analysis ran. Re-run analysis before acting on it.';
      } else if (!a.ok) {
        detail = 'Experiment ITT analysis blocked: ' + (reasons[0] || 'validity gate failed (SRM or data integrity).');
      } else {
        detail = 'ITT difference is ' + fmtDelta(primary && primary.estimate, oUnit) +
          (primary && Array.isArray(primary.ci95) ? ' (95% CI [' + fmtNum(primary.ci95[0], 3) + ', ' + fmtNum(primary.ci95[1], 3) + ']' : '') +
          ', p = ' + (primary && typeof primary.pValue === 'number' ? fmtNum(primary.pValue, 4) : 'N/A') + '). ' +
          (blocked
            ? 'Recommendation blocked: ' + (reasons.join('; ') || a.decisionStatus) + '. '
            : '') +
          (!sig.statisticallySignificant
            ? 'Confidence interval includes zero; this is inconclusive and is NOT proof of zero effect.'
            : (sig.ciExceedsMde
                ? 'Statistically significant and entire 95% CI exceeds pre-specified practical MDE.'
                : (sig.practicallyMeaningfulPoint
                    ? 'Statistically significant; point estimate exceeds practical MDE, though the 95% CI overlaps the MDE threshold.'
                    : 'Statistically significant, but point estimate is below the pre-specified practical MDE.')));
      }

      addItem({
        type: (experimentAnalysisStale || blocked) ? EVIDENCE_TYPES.BLOCKED : EVIDENCE_TYPES.EXPERIMENT_ITT,
        source: 'experiment',
        freshness: experimentAnalysisStale ? 'stale' : 'current',
        subjectRef: 'workspace',
        subjectLabel: pSum.primaryOutcome || 'Experiment ITT analysis',
        title: (blocked ? 'Experiment ITT (recommendation blocked): ' : 'Experiment ITT analysis: ') + (pSum.primaryOutcome || 'Primary outcome'),
        detail,
        unit: oUnit,
        synthetic: isSynth,
        flagCodes: flags,
        metrics: {
          ate: primary ? primary.estimate : null,
          se: primary ? primary.se : null,
          ciLow: primary && Array.isArray(primary.ci95) ? primary.ci95[0] : null,
          ciHigh: primary && Array.isArray(primary.ci95) ? primary.ci95[1] : null,
          pValue: primary ? primary.pValue : null,
          nTreated: primary ? primary.nTreated : null,
          nControl: primary ? primary.nControl : null,
          srmPValue: srm ? srm.pValue : null
        },
        assumptions: Array.isArray(a.assumptions) ? a.assumptions.slice(0, 3) : ['Intention-to-Treat by original randomized assignment.'],
        limitations: [
          !sig.statisticallySignificant && a.ok
            ? 'Non-significant result is not proof of no effect.'
            : (blocked ? (reasons[0] || 'Validity or power gate blocked recommendation.') : 'Fixed-horizon ITT interpretation only.'),
          Array.isArray(a.secondaryOutcomes) && a.secondaryOutcomes.length > 0
            ? 'Secondary outcomes are exploratory and unadjusted for multiple testing.'
            : 'Pre-exclusion SRM and attrition govern internal validity.'
        ],
        fingerprint: a.analysisFingerprint || fingerprint,
        target: { view: 'experiments', sectionId: 'exp-analysis-section' }
      });
    } else if (!(exp && exp.planResult && exp.planResult.ok)) {
      addItem({
        type: EVIDENCE_TYPES.BLOCKED,
        source: 'experiment',
        freshness: 'missing',
        subjectRef: 'workspace',
        subjectLabel: 'Experiments',
        title: 'No experiment plan or ITT analysis in session',
        detail: 'Open Experiments to calculate fixed-horizon sample size (50/50, alpha=0.05) and run SRM + ITT outcome analysis.',
        flagCodes: ['missing_result'],
        limitations: ['No experimental validation has been planned or analyzed in this session.'],
        target: { view: 'experiments', sectionId: 'exp-plan-section' }
      });
    }

    // Build validated allowlisted actions relevant to this snapshot
    const actions = [];
    function pushAction(actionId, targetOverride, reason) {
      const base = ACTION_CATALOG[actionId];
      if (!base) return;
      if (actions.some(function (a) { return a.id === actionId; })) return;
      const t = Object.assign({ view: base.view, sectionId: base.sectionId }, targetOverride || {});
      actions.push({
        id: base.id,
        label: base.label,
        reason: String(reason || ''),
        target: t
      });
    }

    if (selectionKind === 'node') {
      pushAction('act_inspect_selection', { view: 'canvas', selectNodeId: selectionId }, 'Review selected variable specification and provenance.');
    } else if (selectionKind === 'edge') {
      pushAction('act_inspect_selection', { view: 'canvas', selectEdgeId: selectionId }, 'Review selected relationship coefficient, transform, and provenance.');
    }
    if (signConflict && signConflict.oppositeSigns) {
      pushAction('act_open_attribution', null, 'Inspect exact path decomposition behind the opposite-sign delta.');
    }
    pushAction('act_open_diagnostics', null, 'Audit assumption-only specifications, unobserved nodes, and unverified receipts.');
    pushAction('act_open_backdoor', null, 'Check minimal backdoor adjustment sets, mediators, and colliders.');
    pushAction('act_open_sensitivity', null, 'Run deterministic parameter sweeps over saved or custom bounds.');
    pushAction('act_open_empirical', null, 'Upload local data or synthetic demo to run identification-gated ATE estimation.');
    pushAction('act_open_optimizer', null, 'Search a bounded discrete grid over manipulable interventions.');
    pushAction('act_open_experiments', null, 'Plan fixed-horizon sample size and MDE.');
    if (exp && exp.analysisResult) {
      pushAction('act_open_experiment_analysis', null, 'Inspect SRM, attrition, and ITT interval.');
    }

    const snapshot = {
      snapshotVersion: SNAPSHOT_VERSION,
      fingerprint,
      graphDigest,
      activeScenarioId,
      activeScenarioName: activeScenario ? activeScenario.name : 'Reference',
      referenceScenarioName: refScenario ? refScenario.name : 'Reference',
      selection: {
        kind: selectionKind,
        id: selectionId,
        ref: selectionRef
      },
      nodeCount: nodes.length,
      edgeCount: edges.length,
      items,
      actions
    };

    return deepFreeze(snapshot);
  }

  /* =========================================================================
   * 3. Closed Privacy-Preserving Model Payload Builder & Validator
   * ========================================================================= */

  function computeRequiredQualifiersForItems(citedItems) {
    const req = [];
    for (let i = 0; i < citedItems.length; i += 1) {
      const it = citedItems[i];
      if (!it) continue;
      const flags = Array.isArray(it.flagCodes) ? it.flagCodes : [];
      if (it.source === 'sensitivity' || flags.indexOf('sensitivity_not_ci') !== -1) {
        uniquePush(req, 'qual_sensitivity_not_ci');
      }
      if (it.unverified || flags.indexOf('unverified_import_receipt') !== -1) {
        uniquePush(req, 'qual_unverified_import');
      }
      if (it.synthetic || flags.indexOf('synthetic_demo') !== -1) {
        uniquePush(req, 'qual_synthetic_demo');
      }
      if (it.source === 'optimizer' || flags.indexOf('bounded_grid_only') !== -1) {
        uniquePush(req, 'qual_bounded_grid_only');
      }
      if (flags.indexOf('nonsignificant_ci_includes_zero') !== -1) {
        uniquePush(req, 'qual_nonsignificant_not_null');
      }
      if (it.type === EVIDENCE_TYPES.ASSOCIATION || flags.indexOf('non_causal_association') !== -1) {
        uniquePush(req, 'qual_non_causal_association');
      }
      if (it.type === EVIDENCE_TYPES.STRUCTURAL) {
        uniquePush(req, 'qual_structural_conditional');
      }
      if (it.type === EVIDENCE_TYPES.EMPIRICAL) {
        uniquePush(req, 'qual_empirical_conditional');
      }
      if (it.type === EVIDENCE_TYPES.EXPERIMENT_ITT) {
        uniquePush(req, 'qual_experiment_itt');
      }
      if (it.freshness === 'stale') {
        uniquePush(req, 'qual_stale_workbench');
      }
      if (it.freshness === 'missing') {
        uniquePush(req, 'qual_missing_workbench');
      }
      if (it.type === EVIDENCE_TYPES.BLOCKED && it.freshness === 'current') {
        uniquePush(req, 'qual_blocked_validity');
      }
    }
    return req.slice(0, MAX_QUALIFIERS);
  }

  function buildModelPayload(snapshot, intent) {
    if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.items)) {
      throw new Error('Valid EvidenceSnapshot is required');
    }
    const safeIntent = INTENT_SET.has(intent) ? intent : 'explain_selection';
    const evidenceItems = snapshot.items.slice(0, MAX_EVIDENCE_ITEMS).map(function (it) {
      const out = {
        ref: it.ref,
        type: it.type,
        source: it.source,
        freshness: it.freshness,
        subjectRef: it.subjectRef,
        unverified: Boolean(it.unverified),
        synthetic: Boolean(it.synthetic),
        flagCodes: Array.isArray(it.flagCodes) ? it.flagCodes.slice(0, MAX_FLAGS_PER_ITEM) : []
      };
      if (ROLE_SET.has(it.role)) out.role = it.role;
      if (TRANSFORM_SET.has(it.transform)) out.transform = it.transform;
      if (STRENGTH_SET.has(it.strength)) out.strength = it.strength;
      if (it.metrics && typeof it.metrics === 'object' && Object.keys(it.metrics).length > 0) {
        const cleanMetrics = {};
        const keys = Object.keys(it.metrics);
        for (let i = 0; i < keys.length; i += 1) {
          const k = keys[i];
          if (METRIC_KEY_SET.has(k) && typeof it.metrics[k] === 'number' && Number.isFinite(it.metrics[k])) {
            cleanMetrics[k] = it.metrics[k];
          }
        }
        if (Object.keys(cleanMetrics).length > 0) out.metrics = cleanMetrics;
      }
      return out;
    });

    const allowedTemplates = TEMPLATE_CATALOG[safeIntent].slice();
    const allowedActions = (Array.isArray(snapshot.actions) ? snapshot.actions : [])
      .map(function (a) { return a.id; })
      .filter(function (id) { return ALL_ACTION_IDS.has(id); })
      .slice(0, 8);
    const allowedQualifiers = Object.keys(QUALIFIER_CATALOG).slice(0, 12);

    return deepFreeze({
      schemaVersion: SNAPSHOT_VERSION,
      intent: safeIntent,
      snapshotFingerprint: snapshot.fingerprint,
      selectionKind: snapshot.selection ? snapshot.selection.kind : 'none',
      selectionRef: snapshot.selection && snapshot.selection.kind !== 'none' ? snapshot.selection.ref : null,
      evidenceItems,
      allowedTemplates,
      allowedActions,
      allowedQualifiers
    });
  }

  function validateModelPayload(payload) {
    if (!isPlainObject(payload)) {
      return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Copilot payload must be a plain JSON object.' };
    }
    if (hasForbiddenKeysDeep(payload, 0)) {
      return { ok: false, code: 'UNSUPPORTED_FIELD', message: 'Forbidden object key in copilot payload.' };
    }
    const topKeys = Object.keys(payload);
    for (let i = 0; i < topKeys.length; i += 1) {
      const k = topKeys[i];
      if (PROHIBITED_PAYLOAD_KEYS.has(k) || !PAYLOAD_TOP_KEYS.has(k)) {
        return { ok: false, code: 'UNSUPPORTED_FIELD', message: 'Unsupported field in copilot payload: ' + k };
      }
    }
    if (payload.schemaVersion !== SNAPSHOT_VERSION) {
      return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Unsupported copilot payload schemaVersion.' };
    }
    if (!INTENT_SET.has(payload.intent)) {
      return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Unsupported copilot intent.' };
    }
    if (typeof payload.snapshotFingerprint !== 'string' || !SHA256_HEX_RE.test(payload.snapshotFingerprint)) {
      return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Invalid snapshotFingerprint.' };
    }
    if (!SELECTION_KINDS.has(payload.selectionKind)) {
      return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Invalid selectionKind.' };
    }
    if (payload.selectionKind === 'none') {
      if (payload.selectionRef !== null) {
        return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'selectionRef must be null when selectionKind is none.' };
      }
    } else if (typeof payload.selectionRef !== 'string' || !NODE_EDGE_REF_RE.test(payload.selectionRef)) {
      return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Invalid opaque selectionRef.' };
    }

    // Validate evidenceItems
    if (!Array.isArray(payload.evidenceItems) || payload.evidenceItems.length < 1 || payload.evidenceItems.length > MAX_EVIDENCE_ITEMS) {
      return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'evidenceItems must contain 1 to 24 items.' };
    }
    const seenRefs = new Set();
    for (let i = 0; i < payload.evidenceItems.length; i += 1) {
      const it = payload.evidenceItems[i];
      if (!isPlainObject(it)) {
        return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Evidence item must be an object.' };
      }
      const ikeys = Object.keys(it);
      for (let j = 0; j < ikeys.length; j += 1) {
        const k = ikeys[j];
        if (PROHIBITED_PAYLOAD_KEYS.has(k) || !PAYLOAD_ITEM_KEYS.has(k)) {
          return { ok: false, code: 'UNSUPPORTED_FIELD', message: 'Unsupported field on evidence item: ' + k };
        }
      }
      if (typeof it.ref !== 'string' || !EV_REF_RE.test(it.ref) || seenRefs.has(it.ref)) {
        return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Invalid or duplicate evidence ref.' };
      }
      seenRefs.add(it.ref);
      if (!EVIDENCE_TYPE_SET.has(it.type)) {
        return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Invalid evidence type.' };
      }
      if (!EVIDENCE_SOURCE_SET.has(it.source)) {
        return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Invalid evidence source.' };
      }
      if (!FRESHNESS_SET.has(it.freshness)) {
        return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Invalid evidence freshness.' };
      }
      if (typeof it.subjectRef !== 'string' || !SUBJECT_REF_RE.test(it.subjectRef)) {
        return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Invalid opaque subjectRef.' };
      }
      if (it.role !== undefined && !ROLE_SET.has(it.role)) {
        return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Invalid node role enum.' };
      }
      if (it.transform !== undefined && !TRANSFORM_SET.has(it.transform)) {
        return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Invalid transform enum.' };
      }
      if (it.strength !== undefined && !STRENGTH_SET.has(it.strength)) {
        return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Invalid strength enum.' };
      }
      if (typeof it.unverified !== 'boolean' || typeof it.synthetic !== 'boolean') {
        return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'unverified and synthetic must be booleans.' };
      }
      if (!Array.isArray(it.flagCodes) || it.flagCodes.length > MAX_FLAGS_PER_ITEM) {
        return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Invalid flagCodes array.' };
      }
      for (let j = 0; j < it.flagCodes.length; j += 1) {
        if (typeof it.flagCodes[j] !== 'string' || !FLAG_CODE_SET.has(it.flagCodes[j])) {
          return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Unsupported flagCode.' };
        }
      }
      if (it.metrics !== undefined) {
        if (!isPlainObject(it.metrics)) {
          return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'metrics must be a plain object.' };
        }
        const mkeys = Object.keys(it.metrics);
        for (let j = 0; j < mkeys.length; j += 1) {
          const mk = mkeys[j];
          if (!METRIC_KEY_SET.has(mk)) {
            return { ok: false, code: 'UNSUPPORTED_FIELD', message: 'Unsupported metric field: ' + mk };
          }
          if (typeof it.metrics[mk] !== 'number' || !Number.isFinite(it.metrics[mk])) {
            return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'Metric value must be a finite number.' };
          }
        }
      }
    }

    // Validate server-owned catalogs for allowedTemplates, allowedActions, allowedQualifiers
    const intentTemplates = new Set(TEMPLATE_CATALOG[payload.intent]);
    if (!Array.isArray(payload.allowedTemplates) || payload.allowedTemplates.length < 1 || payload.allowedTemplates.length > 10) {
      return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'allowedTemplates must contain 1 to 10 entries.' };
    }
    for (let i = 0; i < payload.allowedTemplates.length; i += 1) {
      if (typeof payload.allowedTemplates[i] !== 'string' || !intentTemplates.has(payload.allowedTemplates[i])) {
        return { ok: false, code: 'UNSUPPORTED_FIELD', message: 'Unsupported template in allowedTemplates.' };
      }
    }

    if (!Array.isArray(payload.allowedActions) || payload.allowedActions.length > 8) {
      return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'allowedActions must contain 0 to 8 entries.' };
    }
    for (let i = 0; i < payload.allowedActions.length; i += 1) {
      if (typeof payload.allowedActions[i] !== 'string' || !ALL_ACTION_IDS.has(payload.allowedActions[i])) {
        return { ok: false, code: 'UNSUPPORTED_FIELD', message: 'Unsupported action in allowedActions.' };
      }
    }

    if (!Array.isArray(payload.allowedQualifiers) || payload.allowedQualifiers.length > 12) {
      return { ok: false, code: 'INVALID_COPILOT_PAYLOAD', message: 'allowedQualifiers must contain 0 to 12 entries.' };
    }
    for (let i = 0; i < payload.allowedQualifiers.length; i += 1) {
      if (typeof payload.allowedQualifiers[i] !== 'string' || !ALL_QUALIFIER_IDS.has(payload.allowedQualifiers[i])) {
        return { ok: false, code: 'UNSUPPORTED_FIELD', message: 'Unsupported qualifier in allowedQualifiers.' };
      }
    }

    return { ok: true };
  }

  /* =========================================================================
   * 4. Constrained Model Response Validator (with epistemic contradiction checks)
   * ========================================================================= */

  function validateModelResponse(rawSelection, snapshotOrPayload, expectedIntent) {
    if (!isPlainObject(rawSelection)) {
      return { ok: false, reason: 'MALFORMED_MODEL_RESPONSE', message: 'Model response must be a JSON object.' };
    }
    if (hasForbiddenKeysDeep(rawSelection, 0)) {
      return { ok: false, reason: 'FORBIDDEN_KEY', message: 'Model response contained a forbidden object key.' };
    }
    const keys = Object.keys(rawSelection);
    for (let i = 0; i < keys.length; i += 1) {
      if (!MODEL_RESPONSE_KEYS.has(keys[i])) {
        return { ok: false, reason: 'UNEXPECTED_FIELD', message: 'Model response contained unexpected field: ' + keys[i] };
      }
    }

    const expectedFp = snapshotOrPayload.fingerprint || snapshotOrPayload.snapshotFingerprint;
    const intent = expectedIntent || snapshotOrPayload.intent;
    if (!INTENT_SET.has(intent)) {
      return { ok: false, reason: 'UNSUPPORTED_INTENT', message: 'Unsupported intent.' };
    }
    if (rawSelection.snapshotFingerprint !== expectedFp) {
      return { ok: false, reason: 'STALE_SNAPSHOT_MISMATCH', message: 'Model response snapshotFingerprint does not match current snapshot.' };
    }
    if (rawSelection.intent !== intent) {
      return { ok: false, reason: 'INTENT_MISMATCH', message: 'Model response intent does not match requested intent.' };
    }

    const itemsArr = Array.isArray(snapshotOrPayload.items)
      ? snapshotOrPayload.items
      : (Array.isArray(snapshotOrPayload.evidenceItems) ? snapshotOrPayload.evidenceItems : []);
    const itemByRef = new Map();
    for (let i = 0; i < itemsArr.length; i += 1) {
      itemByRef.set(itemsArr[i].ref, itemsArr[i]);
    }

    const allowedTemplates = Array.isArray(snapshotOrPayload.allowedTemplates)
      ? new Set(snapshotOrPayload.allowedTemplates)
      : new Set(TEMPLATE_CATALOG[intent]);
    if (typeof rawSelection.templateId !== 'string' || !allowedTemplates.has(rawSelection.templateId)) {
      return { ok: false, reason: 'UNSUPPORTED_TEMPLATE', message: 'Model selected an unapproved template.' };
    }

    if (!Array.isArray(rawSelection.citedRefs) || rawSelection.citedRefs.length < 1 || rawSelection.citedRefs.length > MAX_CITED_REFS) {
      return { ok: false, reason: 'INVALID_CITED_REFS', message: 'Model must cite 1 to 6 verified evidence refs.' };
    }
    const seenCite = new Set();
    const citedItems = [];
    for (let i = 0; i < rawSelection.citedRefs.length; i += 1) {
      const ref = rawSelection.citedRefs[i];
      if (typeof ref !== 'string' || !EV_REF_RE.test(ref) || seenCite.has(ref) || !itemByRef.has(ref)) {
        return { ok: false, reason: 'INVENTED_EVIDENCE_REF', message: 'Model cited an unknown or duplicate evidence ref.' };
      }
      seenCite.add(ref);
      citedItems.push(itemByRef.get(ref));
    }

    const allowedActionSet = Array.isArray(snapshotOrPayload.allowedActions)
      ? new Set(snapshotOrPayload.allowedActions)
      : new Set((Array.isArray(snapshotOrPayload.actions) ? snapshotOrPayload.actions : []).map(function (a) { return a.id; }));
    if (!Array.isArray(rawSelection.rankedActionIds) || rawSelection.rankedActionIds.length > MAX_RANKED_ACTIONS) {
      return { ok: false, reason: 'INVALID_ACTIONS', message: 'Model rankedActionIds must contain 0 to 3 entries.' };
    }
    const seenAct = new Set();
    for (let i = 0; i < rawSelection.rankedActionIds.length; i += 1) {
      const aid = rawSelection.rankedActionIds[i];
      if (typeof aid !== 'string' || seenAct.has(aid) || !ALL_ACTION_IDS.has(aid) || !allowedActionSet.has(aid)) {
        return { ok: false, reason: 'UNSUPPORTED_ACTION', message: 'Model selected an unapproved or unavailable action.' };
      }
      seenAct.add(aid);
    }

    const allowedQualSet = Array.isArray(snapshotOrPayload.allowedQualifiers)
      ? new Set(snapshotOrPayload.allowedQualifiers)
      : ALL_QUALIFIER_IDS;
    if (!Array.isArray(rawSelection.qualifierIds) || rawSelection.qualifierIds.length > MAX_QUALIFIERS) {
      return { ok: false, reason: 'INVALID_QUALIFIERS', message: 'Model qualifierIds must contain 0 to 6 entries.' };
    }
    const seenQual = new Set();
    for (let i = 0; i < rawSelection.qualifierIds.length; i += 1) {
      const qid = rawSelection.qualifierIds[i];
      if (typeof qid !== 'string' || seenQual.has(qid) || !ALL_QUALIFIER_IDS.has(qid) || !allowedQualSet.has(qid)) {
        return { ok: false, reason: 'UNSUPPORTED_QUALIFIER', message: 'Model selected an unapproved qualifier.' };
      }
      seenQual.add(qid);
    }

    // Epistemic contradiction checks (ADR 0003 Section 2.6)
    const primaryItem = citedItems[0];
    if (rawSelection.templateId === 'tpl_empirical_rct') {
      const hasValidRct = citedItems.some(function (it) {
        return it.source === 'empirical' &&
          it.freshness === 'current' &&
          it.type === EVIDENCE_TYPES.EXPERIMENT_ITT &&
          it.flagCodes.indexOf('plan_only') === -1;
      });
      if (
        !hasValidRct ||
        primaryItem.type === EVIDENCE_TYPES.ASSOCIATION ||
        primaryItem.type === EVIDENCE_TYPES.BLOCKED ||
        primaryItem.type === EVIDENCE_TYPES.EMPIRICAL ||
        primaryItem.flagCodes.indexOf('plan_only') !== -1
      ) {
        return { ok: false, reason: 'EPISTEMIC_CONTRADICTION', message: 'Model attempted randomized empirical template without current randomized experiment evidence.' };
      }
    }

    if (rawSelection.templateId === 'tpl_empirical_backdoor') {
      const hasValidBackdoor = citedItems.some(function (it) {
        return it.source === 'empirical' &&
          it.freshness === 'current' &&
          it.type === EVIDENCE_TYPES.EMPIRICAL;
      });
      if (
        !hasValidBackdoor ||
        primaryItem.type === EVIDENCE_TYPES.ASSOCIATION ||
        primaryItem.type === EVIDENCE_TYPES.BLOCKED ||
        primaryItem.type === EVIDENCE_TYPES.EXPERIMENT_ITT
      ) {
        return { ok: false, reason: 'EPISTEMIC_CONTRADICTION', message: 'Model attempted backdoor empirical template without current backdoor-adjusted empirical evidence.' };
      }
    }

    if (FEASIBLE_OPTIMIZER_TEMPLATES.has(rawSelection.templateId)) {
      const hasFeasibleOpt = citedItems.some(function (it) {
        return it.source === 'optimizer' &&
          it.freshness === 'current' &&
          it.type === EVIDENCE_TYPES.STRUCTURAL &&
          it.flagCodes.indexOf('infeasible_grid') === -1;
      });
      if (!hasFeasibleOpt) {
        return { ok: false, reason: 'EPISTEMIC_CONTRADICTION', message: 'Model selected feasible optimizer template when optimizer result is blocked, stale, or missing.' };
      }
    }

    if (SUPPORTED_EXPERIMENT_TEMPLATES.has(rawSelection.templateId)) {
      const hasDisqualifyingExpInSnapshot = itemsArr.some(function (it) {
        return it.source === 'experiment' && (
          it.flagCodes.indexOf('srm_failed') !== -1 ||
          it.flagCodes.indexOf('underpowered_or_tiny') !== -1 ||
          it.flagCodes.indexOf('nonsignificant_ci_includes_zero') !== -1 ||
          (it.flagCodes.indexOf('plan_only') === -1 && (it.type === EVIDENCE_TYPES.BLOCKED || it.freshness !== 'current'))
        );
      });
      const hasValidExp = citedItems.some(function (it) {
        return it.source === 'experiment' &&
          it.freshness === 'current' &&
          it.type === EVIDENCE_TYPES.EXPERIMENT_ITT &&
          it.flagCodes.indexOf('plan_only') === -1 &&
          it.flagCodes.indexOf('srm_failed') === -1 &&
          it.flagCodes.indexOf('underpowered_or_tiny') === -1 &&
          it.flagCodes.indexOf('nonsignificant_ci_includes_zero') === -1;
      });
      if (hasDisqualifyingExpInSnapshot || !hasValidExp) {
        return { ok: false, reason: 'EPISTEMIC_CONTRADICTION', message: 'Model selected supported experiment template despite plan-only, blocked, stale, or non-significant evidence.' };
      }
    }

    // Mandatory epistemic qualifiers whenever matching cited evidence flags are present
    const mandatoryGuards = [
      { check: function (it) { return it.source === 'sensitivity' || it.flagCodes.indexOf('sensitivity_not_ci') !== -1; }, q: 'qual_sensitivity_not_ci' },
      { check: function (it) { return it.unverified || it.flagCodes.indexOf('unverified_import_receipt') !== -1; }, q: 'qual_unverified_import' },
      { check: function (it) { return it.synthetic || it.flagCodes.indexOf('synthetic_demo') !== -1; }, q: 'qual_synthetic_demo' },
      { check: function (it) { return it.source === 'optimizer' || it.flagCodes.indexOf('bounded_grid_only') !== -1; }, q: 'qual_bounded_grid_only' },
      { check: function (it) { return it.flagCodes.indexOf('nonsignificant_ci_includes_zero') !== -1; }, q: 'qual_nonsignificant_not_null' },
      { check: function (it) { return it.type === EVIDENCE_TYPES.ASSOCIATION || it.flagCodes.indexOf('non_causal_association') !== -1; }, q: 'qual_non_causal_association' }
    ];
    for (let g = 0; g < mandatoryGuards.length; g += 1) {
      if (citedItems.some(mandatoryGuards[g].check) && !seenQual.has(mandatoryGuards[g].q)) {
        return {
          ok: false,
          reason: 'MISSING_REQUIRED_QUALIFIER',
          message: 'Model omitted mandatory epistemic qualifier: ' + mandatoryGuards[g].q
        };
      }
    }

    return {
      ok: true,
      selection: Object.freeze({
        snapshotFingerprint: rawSelection.snapshotFingerprint,
        intent: rawSelection.intent,
        templateId: rawSelection.templateId,
        citedRefs: Object.freeze(rawSelection.citedRefs.slice()),
        rankedActionIds: Object.freeze(rawSelection.rankedActionIds.slice()),
        qualifierIds: Object.freeze(rawSelection.qualifierIds.slice())
      })
    };
  }

  /* =========================================================================
   * 5. Deterministic Decision Brief & Explanation Receipt Builder
   * ========================================================================= */

  function selectDeterministicPlan(snapshot, intent) {
    const items = snapshot.items;
    const findAll = function (pred) { return items.filter(pred); };

    if (snapshot.nodeCount === 0) {
      return {
        templateId: 'tpl_empty_graph',
        citedRefs: items.slice(0, 2).map(function (it) { return it.ref; }),
        rankedActionIds: ['act_open_canvas']
      };
    }

    if (intent === 'explain_selection') {
      const conflictItem = items.find(function (it) { return it.source === 'attribution' && it.flagCodes.indexOf('opposite_sign_conflict') !== -1; });
      const selItem = snapshot.selection.ref
        ? items.find(function (it) { return it.subjectRef === snapshot.selection.ref && (it.source === 'scenario_eval' || it.source === 'attribution'); })
        : null;
      const evalItems = findAll(function (it) { return it.source === 'scenario_eval' || it.source === 'attribution'; });
      const chosen = [];
      if (selItem) chosen.push(selItem.ref);
      if (conflictItem && chosen.indexOf(conflictItem.ref) === -1) chosen.push(conflictItem.ref);
      for (let i = 0; i < evalItems.length && chosen.length < 4; i += 1) {
        if (chosen.indexOf(evalItems[i].ref) === -1) chosen.push(evalItems[i].ref);
      }
      const templateId = conflictItem
        ? 'tpl_sign_conflict'
        : (selItem ? 'tpl_selection_structural' : 'tpl_scenario_summary');
      const actions = [];
      if (conflictItem) actions.push('act_open_attribution');
      if (snapshot.selection.kind !== 'none') actions.push('act_inspect_selection');
      actions.push('act_open_sensitivity');
      return { templateId, citedRefs: chosen.slice(0, MAX_CITED_REFS), rankedActionIds: actions.slice(0, MAX_RANKED_ACTIONS) };
    }

    if (intent === 'challenge_assumptions') {
      const diag = items.find(function (it) { return it.source === 'graph_review'; });
      const bd = items.find(function (it) { return it.source === 'backdoor'; });
      const sensItem = items.find(function (it) { return it.source === 'sensitivity'; });
      const selItem = snapshot.selection.ref
        ? items.find(function (it) { return it.subjectRef === snapshot.selection.ref && (it.source === 'scenario_eval' || it.source === 'attribution'); })
        : null;
      const chosen = [];
      if (diag) chosen.push(diag.ref);
      if (bd) chosen.push(bd.ref);
      if (selItem && chosen.indexOf(selItem.ref) === -1) chosen.push(selItem.ref);
      if (sensItem && chosen.indexOf(sensItem.ref) === -1) chosen.push(sensItem.ref);
      const hasUnverified = chosen.some(function (ref) {
        const it = items.find(function (x) { return x.ref === ref; });
        return it && it.unverified;
      });
      const templateId = hasUnverified
        ? 'tpl_unverified_imports'
        : (bd && bd.type === EVIDENCE_TYPES.BLOCKED ? 'tpl_identification_risk' : 'tpl_assumption_gaps');
      return {
        templateId,
        citedRefs: chosen.slice(0, MAX_CITED_REFS),
        rankedActionIds: ['act_open_diagnostics', 'act_open_backdoor', 'act_open_sensitivity']
      };
    }

    if (intent === 'interpret_empirical') {
      const empItem = items.find(function (it) { return it.source === 'empirical'; });
      const bd = items.find(function (it) { return it.source === 'backdoor'; });
      const chosen = [];
      if (empItem) chosen.push(empItem.ref);
      if (bd && chosen.indexOf(bd.ref) === -1) chosen.push(bd.ref);
      let templateId = 'tpl_empirical_blocked_or_missing';
      if (empItem && empItem.freshness === 'current') {
        if (empItem.type === EVIDENCE_TYPES.EXPERIMENT_ITT) templateId = 'tpl_empirical_rct';
        else if (empItem.type === EVIDENCE_TYPES.EMPIRICAL) templateId = 'tpl_empirical_backdoor';
        else if (empItem.type === EVIDENCE_TYPES.ASSOCIATION) templateId = 'tpl_empirical_non_causal';
      }
      return {
        templateId,
        citedRefs: chosen.slice(0, MAX_CITED_REFS),
        rankedActionIds: ['act_open_empirical', 'act_open_backdoor', 'act_open_experiments']
      };
    }

    if (intent === 'explain_optimizer') {
      const optItem = items.find(function (it) { return it.source === 'optimizer'; });
      const conflictItem = items.find(function (it) { return it.source === 'attribution'; });
      const chosen = [];
      if (optItem) chosen.push(optItem.ref);
      if (conflictItem && chosen.indexOf(conflictItem.ref) === -1) chosen.push(conflictItem.ref);
      let templateId = 'tpl_optimizer_blocked_or_missing';
      if (optItem && optItem.freshness === 'current') {
        if (optItem.flagCodes.indexOf('infeasible_grid') !== -1) templateId = 'tpl_optimizer_infeasible';
        else if (optItem.type === EVIDENCE_TYPES.STRUCTURAL) templateId = 'tpl_optimizer_feasible';
      }
      return {
        templateId,
        citedRefs: chosen.slice(0, MAX_CITED_REFS),
        rankedActionIds: ['act_open_optimizer', 'act_open_sensitivity', 'act_open_experiments']
      };
    }

    if (intent === 'explain_experiment') {
      const expItems = findAll(function (it) { return it.source === 'experiment'; });
      const analysisItem = expItems.find(function (it) { return it.target && it.target.sectionId === 'exp-analysis-section'; });
      const planItem = expItems.find(function (it) { return it.target && it.target.sectionId === 'exp-plan-section'; });
      const chosen = [];
      if (analysisItem) chosen.push(analysisItem.ref);
      if (planItem && chosen.indexOf(planItem.ref) === -1) chosen.push(planItem.ref);
      if (chosen.length === 0 && expItems[0]) chosen.push(expItems[0].ref);

      let templateId = 'tpl_experiment_missing';
      if (analysisItem && analysisItem.freshness === 'current') {
        if (analysisItem.type === EVIDENCE_TYPES.BLOCKED) templateId = 'tpl_experiment_blocked';
        else if (analysisItem.flagCodes.indexOf('nonsignificant_ci_includes_zero') !== -1) templateId = 'tpl_experiment_itt_inconclusive';
        else templateId = 'tpl_experiment_itt_supported';
      } else if (planItem && planItem.freshness === 'current') {
        templateId = 'tpl_experiment_plan_only';
      } else if ((analysisItem && analysisItem.freshness === 'stale') || (planItem && planItem.freshness === 'stale')) {
        templateId = 'tpl_experiment_blocked';
      }
      const actions = analysisItem ? ['act_open_experiment_analysis', 'act_open_experiments'] : ['act_open_experiments', 'act_open_empirical'];
      return { templateId, citedRefs: chosen.slice(0, MAX_CITED_REFS), rankedActionIds: actions.slice(0, MAX_RANKED_ACTIONS) };
    }

    // intent === 'next_action'
    const staleItem = items.find(function (it) { return it.freshness === 'stale'; });
    if (staleItem) {
      const act = staleItem.source === 'sensitivity' ? 'act_open_sensitivity'
        : staleItem.source === 'empirical' ? 'act_open_empirical'
        : staleItem.source === 'optimizer' ? 'act_open_optimizer'
        : 'act_open_experiments';
      return { templateId: 'tpl_next_refresh_stale', citedRefs: [staleItem.ref], rankedActionIds: [act] };
    }
    const diagItem = items.find(function (it) { return it.source === 'graph_review'; });
    const sensMissing = items.find(function (it) { return it.source === 'sensitivity' && it.freshness === 'missing'; });
    const empMissing = items.find(function (it) { return it.source === 'empirical' && it.freshness === 'missing'; });
    const expMissing = items.find(function (it) { return it.source === 'experiment' && it.freshness === 'missing'; });
    if (sensMissing) {
      return {
        templateId: 'tpl_next_run_sensitivity',
        citedRefs: [sensMissing.ref].concat(diagItem ? [diagItem.ref] : []),
        rankedActionIds: ['act_open_sensitivity', 'act_open_diagnostics', 'act_open_empirical']
      };
    }
    if (empMissing) {
      return {
        templateId: 'tpl_next_map_empirical',
        citedRefs: [empMissing.ref].concat(diagItem ? [diagItem.ref] : []),
        rankedActionIds: ['act_open_empirical', 'act_open_backdoor', 'act_open_experiments']
      };
    }
    if (expMissing) {
      return {
        templateId: 'tpl_next_plan_experiment',
        citedRefs: [expMissing.ref].concat(diagItem ? [diagItem.ref] : []),
        rankedActionIds: ['act_open_experiments', 'act_open_optimizer', 'act_open_diagnostics']
      };
    }
    return {
      templateId: 'tpl_next_inspect_assumptions',
      citedRefs: items.slice(0, 3).map(function (it) { return it.ref; }),
      rankedActionIds: ['act_open_diagnostics', 'act_open_backdoor', 'act_open_experiments']
    };
  }

  function renderHeadlineForTemplate(templateId, snapshot, citedItems) {
    const primary = citedItems[0];
    switch (templateId) {
      case 'tpl_empty_graph':
        return 'Causal graph is empty';
      case 'tpl_sign_conflict':
        return 'Why outcome and objective move in opposite directions';
      case 'tpl_selection_structural':
        return primary ? primary.title : 'Selected structural element';
      case 'tpl_scenario_summary':
        return snapshot.activeScenarioName + ' compared with ' + snapshot.referenceScenarioName;
      case 'tpl_assumption_gaps':
        return 'Structural assumptions and provenance gaps to challenge';
      case 'tpl_identification_risk':
        return 'Structural identification risk detected in current DAG';
      case 'tpl_unverified_imports':
        return 'Imported edge receipts remain unverified metadata';
      case 'tpl_empirical_rct':
        return 'Randomized empirical ATE estimate (session result)';
      case 'tpl_empirical_backdoor':
        return 'Backdoor-adjusted empirical ATE (conditional on DAG)';
      case 'tpl_empirical_non_causal':
        return 'Observed difference is a non-causal association';
      case 'tpl_empirical_blocked_or_missing':
        return primary && primary.freshness === 'missing'
          ? 'No empirical estimate available yet'
          : 'Empirical causal claim is blocked or stale';
      case 'tpl_optimizer_feasible':
        return 'Bounded discrete structural recommendation';
      case 'tpl_optimizer_infeasible':
        return 'No feasible candidate on the tested discrete grid';
      case 'tpl_optimizer_blocked_or_missing':
        return primary && primary.freshness === 'missing'
          ? 'Decision optimizer has not been run'
          : 'Optimizer recommendation is stale or blocked';
      case 'tpl_experiment_itt_supported':
        return Array.isArray(citedItems) && citedItems.some(function (it) {
          return it && Array.isArray(it.flagCodes) && it.flagCodes.indexOf('below_practical_mde') !== -1;
        })
          ? 'Fixed-horizon ITT estimate is statistically significant (below practical MDE)'
          : 'Fixed-horizon ITT estimate passed SRM and practical MDE checks';
      case 'tpl_experiment_itt_inconclusive':
        return 'Experiment ITT interval includes zero (inconclusive, not proof of no effect)';
      case 'tpl_experiment_blocked':
        return 'Experiment recommendation is blocked by validity, power, or staleness';
      case 'tpl_experiment_plan_only':
        return 'Fixed-horizon experiment plan sized; awaiting outcome data';
      case 'tpl_experiment_missing':
        return 'No experiment plan or ITT analysis in session';
      case 'tpl_next_refresh_stale':
        return 'Recommended next step: refresh stale workbench results';
      case 'tpl_next_run_sensitivity':
        return 'Recommended next step: test structural sensitivity bounds';
      case 'tpl_next_test_backdoor':
        return 'Recommended next step: verify backdoor adjustment set';
      case 'tpl_next_map_empirical':
        return 'Recommended next step: map local data for empirical ATE';
      case 'tpl_next_run_optimizer':
        return 'Recommended next step: run bounded discrete optimization';
      case 'tpl_next_plan_experiment':
        return 'Recommended next step: size a fixed-horizon experiment';
      default:
        return 'Recommended next step: inspect model assumptions';
    }
  }

  function buildDecisionBrief(ctxOrSnapshot, intent, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const snapshot = ctxOrSnapshot && ctxOrSnapshot.snapshotVersion === SNAPSHOT_VERSION && Array.isArray(ctxOrSnapshot.items)
      ? ctxOrSnapshot
      : buildEvidenceSnapshot(ctxOrSnapshot);

    const safeIntent = INTENT_SET.has(intent) ? intent : 'explain_selection';
    const fallbackPlan = selectDeterministicPlan(snapshot, safeIntent);

    let mode = 'evidence_only';
    let fallback = false;
    let fallbackReason = null;
    let fallbackMessage = null;
    let templateId = fallbackPlan.templateId;
    let citedRefs = fallbackPlan.citedRefs;
    let rankedActionIds = fallbackPlan.rankedActionIds;
    let qualifierIds = null;

    if (opts.modelSelection !== undefined && opts.modelSelection !== null) {
      const check = validateModelResponse(opts.modelSelection, snapshot, safeIntent);
      if (check.ok) {
        mode = 'local_model_assisted';
        templateId = check.selection.templateId;
        citedRefs = check.selection.citedRefs.slice();
        rankedActionIds = check.selection.rankedActionIds.slice();
        qualifierIds = check.selection.qualifierIds.slice();
      } else {
        mode = 'evidence_only';
        fallback = true;
        fallbackReason = check.reason;
        fallbackMessage = 'Local model output rejected (' + check.reason + '); showing deterministic evidence brief.';
      }
    } else if (opts.fallbackReason) {
      mode = 'evidence_only';
      fallback = true;
      fallbackReason = String(opts.fallbackReason);
      fallbackMessage = String(opts.fallbackMessage || 'Local model unavailable; showing deterministic evidence brief.');
    }

    const itemByRef = new Map();
    for (let i = 0; i < snapshot.items.length; i += 1) {
      itemByRef.set(snapshot.items[i].ref, snapshot.items[i]);
    }
    const citedEvidence = citedRefs.map(function (ref) { return itemByRef.get(ref); }).filter(Boolean);
    const requiredQualifiers = computeRequiredQualifiersForItems(citedEvidence);
    const finalQualifierIds = qualifierIds
      ? requiredQualifiers.reduce(function (acc, q) { uniquePush(acc, q); return acc; }, qualifierIds.slice()).slice(0, MAX_QUALIFIERS)
      : requiredQualifiers;

    const actionById = new Map();
    for (let i = 0; i < snapshot.actions.length; i += 1) {
      actionById.set(snapshot.actions[i].id, snapshot.actions[i]);
    }
    const nextActions = rankedActionIds
      .map(function (id) { return actionById.get(id); })
      .filter(Boolean);
    if (nextActions.length === 0 && snapshot.actions.length > 0) {
      nextActions.push(snapshot.actions[0]);
    }

    const headline = renderHeadlineForTemplate(templateId, snapshot, citedEvidence);
    const summaryParts = citedEvidence.map(function (it) {
      return '[' + it.ref + '] ' + it.detail;
    });
    const summary = summaryParts.length > 0
      ? summaryParts.join(' ')
      : 'No verified evidence items are available for this selection.';

    const assumptions = [];
    const limitations = [];
    for (let i = 0; i < citedEvidence.length; i += 1) {
      const it = citedEvidence[i];
      for (let j = 0; j < it.assumptions.length; j += 1) uniquePush(assumptions, it.assumptions[j]);
      for (let j = 0; j < it.limitations.length; j += 1) uniquePush(limitations, it.limitations[j]);
    }
    const qualifiers = finalQualifierIds
      .map(function (qid) { return { id: qid, text: QUALIFIER_CATALOG[qid] }; })
      .filter(function (q) { return Boolean(q.text); });

    const briefId = 'brief-' + sha256Hex(snapshot.fingerprint + ':' + safeIntent + ':' + templateId + ':' + mode).slice(0, 16);
    const receipt = {
      briefId,
      snapshotVersion: SNAPSHOT_VERSION,
      snapshotFingerprint: snapshot.fingerprint,
      graphDigest: snapshot.graphDigest,
      intent: safeIntent,
      templateId,
      mode,
      fallback,
      fallbackReason,
      provider: mode === 'local_model_assisted' && opts.provider ? opts.provider : null,
      citedRefs: citedEvidence.map(function (it) { return it.ref; }),
      qualifierIds: finalQualifierIds,
      inMemoryOnly: true,
      privacyNote: 'In-memory explanation receipt only; excludes raw dataset rows, unit IDs, filenames, notes, and credentials.'
    };

    return deepFreeze({
      briefId,
      intent: safeIntent,
      intentLabel: INTENT_LABELS[safeIntent],
      mode,
      modeLabel: mode === 'local_model_assisted' && opts.provider && opts.provider.model
        ? ('Local model · ' + String(opts.provider.model) + ' (evidence rendered deterministically)')
        : 'Evidence-only · Deterministic',
      fallback,
      fallbackReason,
      fallbackMessage,
      templateId,
      headline,
      summary,
      citedEvidence,
      assumptions,
      limitations,
      qualifiers,
      nextActions,
      snapshotFingerprint: snapshot.fingerprint,
      graphDigest: snapshot.graphDigest,
      stale: false,
      receipt
    });
  }

  function isBriefStale(brief, ctx) {
    if (!brief || typeof brief !== 'object' || typeof brief.snapshotFingerprint !== 'string') return true;
    const currentFp = computeCopilotFingerprint(ctx);
    return currentFp !== brief.snapshotFingerprint;
  }

  const api = Object.freeze({
    SNAPSHOT_VERSION,
    MAX_EVIDENCE_ITEMS,
    INTENTS,
    INTENT_LABELS,
    EVIDENCE_TYPES,
    EVIDENCE_TYPE_LABELS,
    EVIDENCE_SOURCES,
    FRESHNESS_STATES,
    TEMPLATE_CATALOG,
    ACTION_CATALOG,
    QUALIFIER_CATALOG,
    FLAG_CODE_CATALOG,
    METRIC_KEYS,
    computeCopilotFingerprint,
    buildEvidenceSnapshot,
    buildModelPayload,
    validateModelPayload,
    validateModelResponse,
    buildDecisionBrief,
    isBriefStale
  });

  if (isNode) {
    module.exports = api;
  } else {
    root.CausalCopilot = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
