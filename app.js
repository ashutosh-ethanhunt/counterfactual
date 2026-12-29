'use strict';

(function () {
  const E = CausalEngine;
  const S = CausalSchema;
  const G = typeof CausalGraph !== 'undefined' ? CausalGraph : null;
  const A = typeof CausalAnalysis !== 'undefined' ? CausalAnalysis : null;
  const UI = typeof CausalAnalyticsUI !== 'undefined' ? CausalAnalyticsUI : null;
  const D = typeof CausalDataset !== 'undefined' ? CausalDataset : null;
  const Est = typeof CausalEstimator !== 'undefined' ? CausalEstimator : null;
  const Opt = typeof CausalOptimizer !== 'undefined' ? CausalOptimizer : null;
  const Exp = typeof CausalExperiment !== 'undefined' ? CausalExperiment : null;
  const DecUI = typeof CausalDecisionUI !== 'undefined' ? CausalDecisionUI : null;
  const Copilot = typeof CausalCopilot !== 'undefined' ? CausalCopilot : null;
  const CopilotUI = typeof CausalCopilotUI !== 'undefined' ? CausalCopilotUI : null;
  const LearnCases = typeof CausalLearningCases !== 'undefined' ? CausalLearningCases : null;
  const LearnEngine = typeof CausalLearningEngine !== 'undefined' ? CausalLearningEngine : null;
  const LearnUI = typeof CausalLearningUI !== 'undefined' ? CausalLearningUI : null;
  const W = CausalWorkspaceStore;
  const M = typeof CausalMotion !== 'undefined' ? CausalMotion : null;
  const WSClient = typeof CausalWorkspaceClient !== 'undefined' ? CausalWorkspaceClient : null;
  const $ = id => document.getElementById(id);
  const nowMs = () =>
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();

  const MODEL_KEY = 'counterfactual-workspace-v1';
  const THEME_KEY = 'counterfactual-theme-v1';
  const AUTH_EVENT_KEY = 'counterfactual-auth-event-v1';
  const LEGACY_ACTIVE_WS_KEY = 'counterfactual-active-ws-v1';
  const ROLES = S.ROLES;
  const OVERRIDABLE_ROLES = S.OVERRIDABLE_ROLES;
  const SOURCE_TYPES = S.SOURCE_TYPES;
  const STRENGTHS = S.STRENGTHS;
  const DEFAULT_LOG_SCALE = S.DEFAULT_LOG_SCALE || 5;
  const THEMES = ['system', 'light', 'dark'];
  const NODE_W = 208;
  const NODE_H = 116;

  const SOURCE_LABELS = {
    assumption: 'Assumption (unfitted)',
    literature: 'Literature',
    experiment: 'Experiment',
    observational_estimate: 'Observational estimate',
  };
  const SOURCE_BADGES = {
    assumption: 'Assumed',
    literature: 'Literature',
    experiment: 'Experiment',
    observational_estimate: 'Observational estimate',
  };
  const STRENGTH_LABELS = {
    low: 'Low',
    medium: 'Medium',
    high: 'High',
  };

  const VIEW_META = {
    canvas: ['Causal canvas', 'Edit variables and directed assumptions, then inspect how interventions propagate.'],
    scenario: ['Scenario lab', 'Compare hypothetical scenarios, path contributions, sensitivity ranges, and constrained interventions against Reference.'],
    evidence: ['Evidence review', 'Inspect DAG diagnostics, backdoor identification, local empirical ATE estimates, and provenance metadata.'],
    experiments: ['Experiments', 'Size fixed-horizon two-arm randomized trials, preview synthetic splits, and run local ITT and SRM analysis.'],
  };

  const cap = s => (s ? s[0].toUpperCase() + s.slice(1) : '');
  const safeRole = r => (ROLES.includes(r) ? r : 'context');
  const safeCoord = (v, fallback = 0) => (Number.isFinite(v) && v >= 0 ? Math.min(10000, v) : fallback);
  const normalizeZero = n => (Math.abs(n) < 1e-9 ? 0 : n);
  const isOverridableRole = r => OVERRIDABLE_ROLES.includes(r);
  const getEdgeScale = e =>
    e && e.transform === 'log'
      ? (Number.isFinite(e.scale) && e.scale > 0 ? e.scale : DEFAULT_LOG_SCALE)
      : null;
  const defaultProvenance = () =>
    W.normalizeProvenance({
      sourceType: 'assumption',
      strength: 'low',
      citation: '',
      rationale: '',
      updatedAt: null,
    });
  const getSourceLabel = st => SOURCE_LABELS[st] || 'Assumption (unfitted)';
  const getSourceBadge = st => SOURCE_BADGES[st] || 'Assumed';
  const getStrengthLabel = st => STRENGTH_LABELS[st] || 'Low';
  const currentGraphDigest = () =>
    G && typeof G.graphDigest === 'function' ? G.graphDigest(model) : null;

  function fmt(x) {
    const n = Number(x);
    if (!Number.isFinite(n)) return '—';
    const clean = Math.abs(n) < 0.005 ? 0 : n;
    return clean.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }

  function formatValue(val, unit = '') {
    const n = Number(val);
    if (!Number.isFinite(n)) return '—';
    const u = String(unit ?? '').trim();
    if (u.startsWith('₹')) {
      const rest = u.slice(1).trim();
      return '₹' + fmt(n) + (rest ? ' ' + rest : '');
    }
    if (u === '%') return fmt(n) + '%';
    if (!u || u.toLowerCase() === 'index') {
      const clean = Math.abs(n) < 0.005 ? 0 : n;
      if (Number.isInteger(clean) && Math.abs(clean) > 0 && Math.abs(clean) < 10) {
        return clean.toFixed(1);
      }
      return fmt(clean);
    }
    return fmt(n) + ' ' + u;
  }

  function formatDelta(delta, unit = '', spaced = false) {
    const n = normalizeZero(Number(delta));
    if (!Number.isFinite(n)) return '—';
    const absStr = formatValue(Math.abs(n), unit);
    if (Math.abs(n) < 0.005) return absStr;
    const sign = n > 0 ? '+' : '−';
    return spaced ? `${sign} ${absStr}` : `${sign}${absStr}`;
  }

  const esc = s =>
    String(s ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));

  const uid = () =>
    globalThis.crypto?.randomUUID?.() ||
    'id-' + Date.now() + '-' + Math.random().toString(36).slice(2);

  let model = W.createSeedModelV1();
  let selection = { kind: 'node', id: 'ads' };
  let activeScenarioId = 'campaign';
  let view = 'canvas';
  let zoom = 1;
  let toastTimer;
  let themeTransTimer;
  let viewEnterTimer;
  let enteringNodeId = null;
  let enteringNodeTimer;
  let recoveryState = null;
  const serverState = {
    available: false,
    authRequired: false,
    user: null,
    mode: 'local', // 'local' | 'server'
    workspaces: [],
    activeId: null,
    activeTitle: '',
    client: null,
    queue: null,
    lockedDraft: null, // In-memory only, strictly tagged with ownerId on unexpected 401 expiry
  };
  let lastInspectorError = '';
  let pendingImportResult = null;
  let lastImportOpener = null;
  let dialogAction;
  let lastDialogOpener = null;
  let lastCmdOpener = null;
  let lastAuthOpener = null;
  let lastWorkspaceOpener = null;
  let lastCopilotOpener = null;
  let lastLearnOpener = null;
  let cmdActiveIndex = 0;
  let filteredCommands = [];
  let zoomAnchor = null;

  // Phase 3B analytical UI state
  let diagFilterSeverity = 'all';
  let bdTreatmentId = null;
  let bdOutcomeId = null;
  let bdCustomAdjustIds = [];
  let attributionTargetId = null;
  let sensitivityState = {
    result: null,
    stale: false,
    sourceLabel: '',
    scenarioId: null,
    targetId: null,
    mode: 'absolute',
    steps: 5,
    customTargets: [],
  };

  function markSensitivityStale() {
    if (sensitivityState.result) {
      sensitivityState.stale = true;
    }
  }

  function resetSensitivityState() {
    sensitivityState.result = null;
    sensitivityState.stale = false;
    sensitivityState.sourceLabel = '';
    sensitivityState.scenarioId = null;
    sensitivityState.customTargets = [];
  }

  // Strictly in-memory session workbenches (NEVER persisted to localStorage,
  // Undo/Redo history, exported workspace JSON, console, or network).
  function createEmptyEmpiricalSession() {
    return {
      dataset: null,
      profiles: null,
      filename: '',
      isSyntheticDemo: false,
      demoModel: null,
      modelSource: 'active',
      strategy: 'backdoor',
      treatmentNodeId: '',
      treatmentCol: '',
      treatedVal: '1',
      controlVal: '0',
      outcomeNodeId: '',
      outcomeCol: '',
      outcomeUnit: '',
      unitIdCol: '',
      population: '',
      period: '',
      seType: 'HC3',
      explicitAssignmentConfirmed: false,
      randomizationProtocol: '',
      adjustmentSet: [],
      covColMap: {},
      result: null,
      parseError: '',
    };
  }

  function createEmptyOptimizerSession() {
    return {
      objectiveNodeId: null,
      direction: 'maximize',
      referenceScenarioId: 'reference',
      maxCombinations: 5000,
      varConfigs: {},
      constraints: [],
      budgetDraft: {
        nodeIds: [],
        useWeights: false,
        weights: {},
        unit: '',
        min: '',
        max: '',
      },
      result: null,
      lastConfig: null,
      constraintError: '',
    };
  }

  function createEmptyExperimentSession() {
    return {
      planResult: null,
      previewResult: null,
      dataset: null,
      profiles: null,
      filename: '',
      isSyntheticDemo: false,
      dataError: '',
      mapping: {
        unitIdColumn: '',
        assignmentColumn: '',
        treatedValue: '1',
        controlValue: '0',
        outcomeColumn: '',
        complianceColumn: '',
        secondaryOutcomeColumn: '',
      },
      analysisResult: null,
    };
  }

  let empiricalSession = createEmptyEmpiricalSession();
  let optimizerSession = createEmptyOptimizerSession();
  let experimentSession = createEmptyExperimentSession();

  // Phase 6: Strictly in-memory Decision Brief state (never persisted to storage, history, exports, or DB).
  let copilotState = {
    intent: 'explain_selection',
    snapshot: null,
    brief: null,
    previewPayload: null,
    status: null,
    loading: false,
    abortController: null,
    error: '',
    reqSeq: 0,
  };

  function clearCopilotState(opts = {}) {
    if (copilotState.abortController) {
      try { copilotState.abortController.abort(); } catch { /* ignore */ }
      copilotState.abortController = null;
    }
    copilotState.reqSeq += 1;
    copilotState.snapshot = null;
    copilotState.brief = null;
    copilotState.previewPayload = null;
    copilotState.loading = false;
    copilotState.error = '';
    if (opts.clearStatus) {
      copilotState.status = null;
    }
    const body = $('copilot-body');
    if (body) body.innerHTML = '';
    if (opts.closeDialog) {
      const dlg = $('copilot-dialog');
      if (dlg) {
        if (typeof dlg.close === 'function') {
          try { dlg.close(); } catch { /* ignore */ }
        }
        dlg.removeAttribute?.('open');
      }
    }
  }

  const EXP_DEFAULT_FIELD_VALUES = {
    'exp-objective': 'Evaluate intervention lift on primary outcome',
    'exp-estimand': 'ITT average treatment effect (Treatment vs Control)',
    'exp-unit': 'store',
    'exp-primary-outcome': 'Primary outcome',
    'exp-outcome-unit': 'units',
    'exp-treatment-label': 'Treatment',
    'exp-control-label': 'Control',
    'exp-preview-seed': 'plan-seed-1',
  };

  function clearSessionWorkbenches() {
    clearCopilotState({ closeDialog: false, clearStatus: false });
    empiricalSession = createEmptyEmpiricalSession();
    optimizerSession = createEmptyOptimizerSession();
    experimentSession = createEmptyExperimentSession();
    for (const id of [
      'emp-file',
      'emp-paste',
      'emp-population',
      'emp-period',
      'emp-protocol',
      'emp-outcome-unit',
      'exp-file',
      'exp-paste',
      'exp-eligibility',
      'exp-window',
      'exp-daily-units',
      'exp-guardrails',
      'exp-secondary',
    ]) {
      const el = $(id);
      if (el) el.value = '';
    }
    for (const [id, fallbackDefault] of Object.entries(EXP_DEFAULT_FIELD_VALUES)) {
      const el = $(id);
      if (el) {
        el.value = typeof el.defaultValue === 'string' && el.defaultValue !== '' ? el.defaultValue : fallbackDefault;
      }
    }
    if ($('opt-budget-min')) $('opt-budget-min').value = '';
    if ($('opt-budget-max')) $('opt-budget-max').value = '';
    if ($('opt-budget-unit')) $('opt-budget-unit').value = '';
    if ($('opt-budget-use-weights')) $('opt-budget-use-weights').checked = false;
    for (const id of [
      'emp-profile',
      'emp-result',
      'emp-error',
      'exp-data-profile',
      'exp-plan-result',
      'exp-preview-result',
      'exp-analysis-result',
      'exp-data-error',
      'opt-result',
      'opt-constraints-list',
      'opt-constraint-error',
      'opt-budget-expr',
      'opt-grid-summary',
    ]) {
      const el = $(id);
      if (el) el.innerHTML = '';
    }
    for (const id of [
      'emp-controls',
      'emp-error',
      'exp-mapping-controls',
      'exp-data-error',
      'opt-constraint-error',
      'opt-budget-weights-wrap',
    ]) {
      const el = $(id);
      if (el) el.classList.add('hidden');
    }
  }

  function clearInactiveViewDom() {
    for (const id of [
      'scenario-list',
      'comparison',
      'attribution-content',
      'attribution-target',
      'sens-target',
      'sens-custom-param',
      'sens-custom-list',
      'sensitivity-content',
      'opt-objective',
      'opt-reference',
      'opt-vars-list',
      'opt-fixed-summary',
      'opt-constraint-node',
      'opt-budget-vars',
      'evidence-digest',
      'diagnostics-content',
      'bd-treatment',
      'bd-outcome',
      'bd-adjust-list',
      'backdoor-content',
      'evidence-list',
      'evidence-variables',
      'review-result',
    ]) {
      const el = $(id);
      if (el) el.innerHTML = '';
    }
  }

  function downloadTextFile(text, filename, mimeType = 'text/plain;charset=utf-8') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([String(text ?? '')], { type: mimeType }));
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function downloadJsonObject(payload, filename) {
    downloadTextFile(JSON.stringify(payload, null, 2), filename, 'application/json');
  }

  function slugifyFilename(title, fallback = 'counterfactual') {
    const slug = String(title || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    return slug || fallback;
  }

  function parseLocalDatasetText(text, filenameHint = '') {
    if (!D) throw new Error('Dataset ingestion module unavailable.');
    const raw = String(text ?? '');
    const trimmed = raw.trim();
    if (!trimmed) throw new Error('Provide CSV or JSON dataset text first.');
    const lowerName = String(filenameHint || '').toLowerCase();
    const useJson = lowerName.endsWith('.json') || trimmed.startsWith('[') || trimmed.startsWith('{');
    const dataset = useJson ? D.parseJSON(raw) : D.parseCSV(raw);
    const profiles = D.profileColumns(dataset);
    return { dataset, profiles };
  }

  function readUploadedFileText(file, onLoaded) {
    if (!file) return;
    if (typeof file.text === 'function') {
      Promise.resolve(file.text()).then(text => onLoaded(String(text ?? ''), file.name || 'Uploaded file'));
    } else if (typeof FileReader !== 'undefined') {
      const reader = new FileReader();
      reader.onload = () => onLoaded(String(reader.result || ''), file.name || 'Uploaded file');
      reader.readAsText(file);
    }
  }

  function guessColumnName(columns, patterns, exclude = new Set()) {
    const lowerMap = columns.map(c => ({ orig: c, low: c.toLowerCase() }));
    for (const pat of patterns) {
      const exact = lowerMap.find(item => !exclude.has(item.orig) && item.low === pat);
      if (exact) return exact.orig;
    }
    for (const pat of patterns) {
      const partial = lowerMap.find(item => !exclude.has(item.orig) && item.low.includes(pat));
      if (partial) return partial.orig;
    }
    const fallback = columns.find(c => !exclude.has(c));
    return fallback || '';
  }

  function focusSection(id) {
    const el = $(id);
    if (!el) return;
    el.scrollIntoView?.({ behavior: isReducedMotion() ? 'auto' : 'smooth', block: 'start' });
    restoreFocusElement(el);
  }

  function getParamLabel(spec) {
    if (!spec) return '';
    if (spec.kind === 'node_base') {
      const n = node(spec.id);
      return (n?.name || spec.id) + ' (base)';
    }
    const e = edge(spec.id);
    if (!e) return String(spec.id || '');
    const src = node(e.from);
    const dst = node(e.to);
    const pair = (src?.name || e.from) + ' → ' + (dst?.name || e.to);
    return spec.kind === 'edge_scale' ? pair + ' (log scale)' : pair + ' (coefficient)';
  }

  function syncBackdoorSelection() {
    if (model.nodes.length === 0) {
      bdTreatmentId = null;
      bdOutcomeId = null;
      bdCustomAdjustIds = [];
      return;
    }
    if (!bdTreatmentId || !node(bdTreatmentId)) {
      bdTreatmentId =
        model.nodes.find(n => n.id === 'ads')?.id ??
        model.nodes.find(n => n.role === 'intervention')?.id ??
        model.nodes[0]?.id ??
        null;
    }
    if (!bdOutcomeId || !node(bdOutcomeId) || (model.nodes.length > 1 && bdOutcomeId === bdTreatmentId)) {
      const fallback =
        model.nodes.find(n => n.id === 'profit' && n.id !== bdTreatmentId)?.id ??
        model.nodes.find(n => n.role === 'objective' && n.id !== bdTreatmentId)?.id ??
        model.nodes.find(n => n.role === 'outcome' && n.id !== bdTreatmentId)?.id ??
        [...model.nodes].reverse().find(n => n.id !== bdTreatmentId)?.id ??
        model.nodes[0]?.id ??
        null;
      bdOutcomeId = fallback;
    }
    bdCustomAdjustIds = bdCustomAdjustIds.filter(
      id => Boolean(node(id)) && id !== bdTreatmentId && id !== bdOutcomeId
    );
  }

  function syncAttributionTarget() {
    const candidates = model.nodes.filter(n => ['mediator', 'outcome', 'objective'].includes(n.role));
    const pool = candidates.length > 0 ? candidates : model.nodes;
    if (pool.length === 0) {
      attributionTargetId = null;
      return pool;
    }
    if (!attributionTargetId || !pool.some(n => n.id === attributionTargetId)) {
      attributionTargetId =
        pool.find(n => n.id === 'profit')?.id ??
        pool.find(n => n.role === 'objective')?.id ??
        pool.find(n => n.role === 'outcome')?.id ??
        pool[0]?.id ??
        null;
    }
    return pool;
  }

  function syncSensitivityTarget() {
    const candidates = model.nodes.filter(n => ['mediator', 'outcome', 'objective'].includes(n.role));
    const pool = candidates.length > 0 ? candidates : model.nodes;
    if (pool.length === 0) {
      sensitivityState.targetId = null;
      return pool;
    }
    if (!sensitivityState.targetId || !pool.some(n => n.id === sensitivityState.targetId)) {
      sensitivityState.targetId =
        pool.find(n => n.id === 'profit')?.id ??
        pool.find(n => n.role === 'objective')?.id ??
        pool.find(n => n.role === 'outcome')?.id ??
        pool[pool.length - 1]?.id ??
        null;
    }
    return pool;
  }

  const getNodePos = id => {
    const pos = W.getNodePosition(model, id);
    return pos ? { x: safeCoord(pos.x), y: safeCoord(pos.y) } : { x: 0, y: 0 };
  };
  const setNodePos = (m, id, x, y) => W.setNodePosition(m, id, safeCoord(x), safeCoord(y));
  const hasOverride = (s, nodeId) => Boolean(s && s.overrides && Object.hasOwn(s.overrides, nodeId));
  const getOverrides = s => (s ? W.getScenarioInterventions(s) : {});
  const isRefScenario = s => Boolean(s && s.isReference);
  const refScenario = () => model.scenarios.find(s => s.isReference) || model.scenarios[0];

  const boundMatchMedia = typeof globalThis.matchMedia === 'function'
    ? q => globalThis.matchMedia(q)
    : null;
  const motionPref = M && typeof M.createMotionPreference === 'function'
    ? M.createMotionPreference(boundMatchMedia, document.documentElement)
    : { isReduced: () => false, subscribe: () => () => {}, destroy: () => {} };
  const isReducedMotion = () => Boolean(motionPref.isReduced());

  function createSpring(initial, options) {
    if (M && typeof M.createSpringController === 'function') {
      return M.createSpringController(initial, options);
    }
    let value = initial;
    let target = initial;
    const onUpdate = options?.onUpdate;
    const onComplete = options?.onComplete;
    return {
      getState: () => ({ value, velocity: 0, target, running: false }),
      setTarget(next) {
        value = next;
        target = next;
        if (onUpdate) onUpdate(value, 0);
        if (onComplete) onComplete(value);
      },
      jump(val) {
        value = val;
        target = val;
        if (onUpdate) onUpdate(value, 0);
      },
      stop() {
        target = value;
      },
      destroy() {},
    };
  }

  const rippleScheduler = M && typeof M.createRippleScheduler === 'function'
    ? M.createRippleScheduler()
    : { run: () => false, cancel: () => {}, isActive: () => false };

  function makeFallbackHistory(initialSnapshot) {
    const cloneSnap = s => JSON.parse(JSON.stringify(s));
    let cur = cloneSnap(initialSnapshot);
    return {
      push(s) { cur = cloneSnap(s); return true; },
      undo: () => null,
      redo: () => null,
      canUndo: () => false,
      canRedo: () => false,
      size: () => 1,
      current: () => ({ snapshot: cloneSnap(cur), label: 'Initial' }),
      reset(s) { cur = cloneSnap(s); },
    };
  }

  // Phase 7: Strictly in-memory Practice Sandbox & Learning Session (never persisted to localStorage or SQLite).
  let practiceSandbox = {
    active: false,
    caseId: null,
    session: null,
    savedOrigin: null,
    challengeMode: false,
    onboardingDismissed: false,
    dockCollapsed: false,
  };

  function loadStoredModel() {
    let stored = null;
    try {
      stored = localStorage.getItem(MODEL_KEY);
    } catch {
      return;
    }
    const loaded = W.loadWorkspaceModel(stored);
    model = loaded.model;
    if (loaded.status === 'recovered') {
      recoveryState = loaded.recovery;
    } else {
      recoveryState = null;
    }
    selection = {
      kind: 'node',
      id: model.nodes.find(n => n.id === 'ads')?.id ?? model.nodes[0]?.id,
    };
    if (loaded.status === 'migrated') {
      save();
    }
  }

  function applyTheme(pref) {
    const valid = THEMES.includes(pref) ? pref : 'system';
    const root = document.documentElement;
    if (valid === 'light' || valid === 'dark') {
      root.dataset.theme = valid;
    } else {
      delete root.dataset.theme;
    }
    const effective = valid === 'system'
      ? (globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : valid;
    const favicon = $('theme-favicon');
    if (favicon) favicon.setAttribute('href', 'assets/favicon-' + (effective === 'dark' ? 'obsidian-aurora' : 'oxford-mineral') + '.svg');
    return valid;
  }

  function triggerThemeTransition() {
    if (isReducedMotion()) return;
    const root = document.documentElement;
    root.classList.add('theme-transitioning');
    clearTimeout(themeTransTimer);
    themeTransTimer = setTimeout(() => {
      root.classList.remove('theme-transitioning');
    }, 220);
  }

  function setThemePreference(pref, opts = {}) {
    if (opts.animate) triggerThemeTransition();
    const next = applyTheme(pref);
    const select = $('theme-select');
    if (select) select.value = next;
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Ignore storage errors (e.g., private browsing quota)
    }
    return next;
  }

  function initTheme() {
    let pref = 'system';
    try {
      const stored = localStorage.getItem(THEME_KEY);
      if (THEMES.includes(stored)) pref = stored;
    } catch {
      pref = 'system';
    }
    applyTheme(pref);
    globalThis.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
      if ($('theme-select')?.value === 'system') applyTheme('system');
    });
    const select = $('theme-select');
    if (!select) return;
    select.value = pref;
    select.addEventListener('change', () => {
      setThemePreference(select.value, { animate: true });
    });
  }

  function syncActiveScenario() {
    if (model.scenarios.some(s => s.id === activeScenarioId)) return;
    activeScenarioId =
      model.scenarios.find(s => s.id === 'campaign')?.id ??
      model.scenarios[1]?.id ??
      model.scenarios[0]?.id ??
      'reference';
  }

  loadStoredModel();
  syncActiveScenario();
  initTheme();

  function makeSnapshot() {
    return {
      model: E.clone(model),
      selection: { ...selection },
      activeScenarioId,
    };
  }

  const history = M && typeof M.createHistory === 'function'
    ? M.createHistory(makeSnapshot(), 40)
    : makeFallbackHistory(makeSnapshot());

  function syncHistoryButtons() {
    const undoBtn = $('undo-btn');
    const redoBtn = $('redo-btn');
    if (undoBtn) undoBtn.disabled = !history.canUndo();
    if (redoBtn) redoBtn.disabled = !history.canRedo();
  }

  function pushHistory(label = '') {
    const pushed = history.push(makeSnapshot(), label);
    syncHistoryButtons();
    return pushed;
  }

  const cameraPreset = M?.SPRING_PRESETS?.camera || { response: 0.32, dampingRatio: 1.0, restDelta: 0.0005, restVelocity: 0.002 };

  function applyZoomFrame(z) {
    zoom = Math.min(1.5, Math.max(0.35, z));
    const stage = $('stage');
    const viewport = $('viewport');
    if (stage) {
      stage.style.zoom = String(zoom);
      if (stage.dataset) stage.dataset.zoom = zoom.toFixed(4);
    }
    const label = $('zoom-label');
    if (label) label.textContent = Math.round(zoom * 100) + '%';
    if (zoomAnchor && viewport) {
      viewport.scrollLeft = Math.max(0, zoomAnchor.stageX * zoom - zoomAnchor.anchorX);
      viewport.scrollTop = Math.max(0, zoomAnchor.stageY * zoom - zoomAnchor.anchorY);
    }
    syncMinimapViewport();
  }

  const zoomSpring = createSpring(zoom, {
    ...cameraPreset,
    isReducedMotion,
    onUpdate: applyZoomFrame,
    onComplete: () => {
      zoomAnchor = null;
    },
  });

  const panXSpring = createSpring(0, {
    ...cameraPreset,
    restDelta: 0.5,
    restVelocity: 1.5,
    isReducedMotion,
    onUpdate: val => {
      const viewport = $('viewport');
      if (viewport) viewport.scrollLeft = Math.max(0, val);
      syncMinimapViewport();
    },
  });

  const panYSpring = createSpring(0, {
    ...cameraPreset,
    restDelta: 0.5,
    restVelocity: 1.5,
    isReducedMotion,
    onUpdate: val => {
      const viewport = $('viewport');
      if (viewport) viewport.scrollTop = Math.max(0, val);
      syncMinimapViewport();
    },
  });

  const momentumXSpring = createSpring(0, {
    response: 0.36,
    dampingRatio: 0.85,
    restDelta: 0.5,
    restVelocity: 2.0,
    isReducedMotion,
    onUpdate: val => {
      const viewport = $('viewport');
      if (viewport) viewport.scrollLeft = Math.max(0, val);
      syncMinimapViewport();
    },
  });

  const momentumYSpring = createSpring(0, {
    response: 0.36,
    dampingRatio: 0.85,
    restDelta: 0.5,
    restVelocity: 2.0,
    isReducedMotion,
    onUpdate: val => {
      const viewport = $('viewport');
      if (viewport) viewport.scrollTop = Math.max(0, val);
      syncMinimapViewport();
    },
  });

  function stopCameraSprings() {
    zoomAnchor = null;
    zoomSpring.stop();
    panXSpring.stop();
    panYSpring.stop();
    momentumXSpring.stop();
    momentumYSpring.stop();
  }

  function settleCameraSprings() {
    momentumXSpring.stop();
    momentumYSpring.stop();
    if (zoomSpring.getState().running) {
      zoomSpring.setTarget(zoomSpring.getState().target, { immediate: true });
    }
    if (panXSpring.getState().running) {
      panXSpring.setTarget(panXSpring.getState().target, { immediate: true });
    }
    if (panYSpring.getState().running) {
      panYSpring.setTarget(panYSpring.getState().target, { immediate: true });
    }
    zoomAnchor = null;
  }

  function clearRippleClasses() {
    const stage = $('stage');
    if (stage && stage.dataset) stage.dataset.rippleActive = 'false';
    const nodesEl = $('nodes');
    if (nodesEl) {
      nodesEl.querySelectorAll('.node').forEach(el => {
        el.classList.remove('ripple-hit', 'ripple-positive', 'ripple-negative', 'ripple-structural');
      });
    }
    const svg = $('edges');
    if (svg) {
      svg.querySelectorAll('.edge-line, .edge-label').forEach(el => {
        el.classList.remove('ripple-active', 'ripple-positive', 'ripple-negative', 'ripple-structural');
      });
    }
  }

  function cancelRipple() {
    rippleScheduler.cancel();
    clearRippleClasses();
  }

  function getActiveEvalState() {
    const active = activeScenario();
    const res = evaluateScenario(active);
    return {
      evalValues: res.values || null,
      overrides: active ? getOverrides(active) : {},
    };
  }

  function triggerCausalRipple(before, after, targetModel = model) {
    cancelRipple();
    if (!M || typeof M.computeCausalRipple !== 'function') return false;
    if (!before?.evalValues || !after?.evalValues) return false;
    const ripple = M.computeCausalRipple(
      targetModel,
      before.evalValues,
      after.evalValues,
      before.overrides,
      after.overrides
    );
    if (!ripple || !ripple.active || ripple.isNoOp) return false;

    const nodeDir = new Map(ripple.affectedNodes.map(n => [n.id, n.direction]));
    const edgeDir = new Map(ripple.affectedEdges.map(e => [e.id, e.direction]));
    const stage = $('stage');

    return rippleScheduler.run(ripple, {
      reducedMotion: isReducedMotion(),
      onWave(wave) {
        if (stage && stage.dataset) stage.dataset.rippleActive = 'true';
        const nodesEl = $('nodes');
        if (nodesEl) {
          const allNodes = nodesEl.querySelectorAll('.node');
          for (const nodeId of wave.nodes || []) {
            const dir = nodeDir.get(nodeId) || 'structural';
            for (const el of allNodes) {
              if (el.dataset?.node === nodeId) {
                el.classList.add('ripple-hit', 'ripple-' + dir);
                break;
              }
            }
          }
        }
        const svg = $('edges');
        if (svg) {
          const allLines = svg.querySelectorAll('.edge-line');
          const allLabels = svg.querySelectorAll('.edge-label');
          for (const edgeId of wave.edges || []) {
            const dir = edgeDir.get(edgeId) || 'structural';
            for (const el of allLines) {
              if (el.getAttribute('data-edge-line') === edgeId) {
                el.classList.add('ripple-active', 'ripple-' + dir);
                break;
              }
            }
            for (const el of allLabels) {
              if (el.getAttribute('data-edge-label') === edgeId) {
                el.classList.add('ripple-active', 'ripple-' + dir);
                break;
              }
            }
          }
        }
      },
      onSettle() {
        clearRippleClasses();
      },
    });
  }

  motionPref.subscribe(reduced => {
    if (reduced) {
      settleCameraSprings();
      cancelRipple();
    }
  });

  function toast(message) {
    const el = $('toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('visible'), 2700);
  }

  function setFieldValidationError(fields, errorId, isInvalid) {
    const list = Array.isArray(fields) ? fields : [fields];
    for (const field of list) {
      if (!field || typeof field.setAttribute !== 'function') continue;
      if (isInvalid) {
        field.setAttribute('aria-invalid', 'true');
        const cur = String(field.getAttribute?.('aria-describedby') || '').trim();
        const tokens = cur ? cur.split(/\s+/) : [];
        if (errorId && !tokens.includes(errorId)) tokens.push(errorId);
        if (tokens.length > 0) field.setAttribute('aria-describedby', tokens.join(' '));
      } else {
        field.removeAttribute?.('aria-invalid');
        const cur = String(field.getAttribute?.('aria-describedby') || '').trim();
        if (cur && errorId) {
          const next = cur.split(/\s+/).filter(t => t !== errorId).join(' ');
          if (next) field.setAttribute('aria-describedby', next);
          else field.removeAttribute?.('aria-describedby');
        }
      }
    }
  }

  function showInspectorError(message, invalidFields = null) {
    const el = $('inspector-error');
    const allInspectorFields = [
      $('f-name'),
      $('f-base'),
      $('f-coefficient'),
      $('f-scale'),
      $('f-scenario-val'),
      $('f-bound-min'),
      $('f-bound-max'),
    ].filter(Boolean);
    setFieldValidationError(allInspectorFields, 'inspector-error', false);
    if (!el) return;
    const text = message ? String(message) : '';
    el.textContent = text;
    el.classList.toggle('hidden', !text);
    if (text) {
      const targets = invalidFields
        ? (Array.isArray(invalidFields) ? invalidFields : [invalidFields]).filter(Boolean)
        : allInspectorFields;
      setFieldValidationError(targets, 'inspector-error', true);
    }
  }

  function renderRecoveryBanner() {
    const banner = $('recovery-banner');
    const reasonEl = $('recovery-reason');
    const status = $('save-state');
    if (recoveryState) {
      if (banner) banner.classList.remove('hidden');
      if (reasonEl) {
        reasonEl.textContent =
          (recoveryState.reason || 'Saved workspace could not be loaded.') +
          ' Your original backup is preserved.';
      }
      if (status) status.textContent = 'Recovery mode · backup preserved';
    } else {
      if (banner) banner.classList.add('hidden');
      if (reasonEl) reasonEl.textContent = '';
    }
  }

  function getCurrentViewportSnapshot() {
    const vpEl = $('viewport');
    return {
      zoom: Number.isFinite(zoom) ? zoom : 1,
      panX: vpEl?.scrollLeft || 0,
      panY: vpEl?.scrollTop || 0,
    };
  }

  function applyViewportFromModel(m) {
    const vp = m?.layout?.viewport;
    const vpEl = $('viewport');
    if (vp && Number.isFinite(vp.zoom)) {
      const nextZoom = Math.min(1.5, Math.max(0.35, vp.zoom));
      zoomAnchor = null;
      momentumXSpring.stop();
      momentumYSpring.stop();
      zoomSpring.jump(nextZoom);
      const px = Math.max(0, Number.isFinite(vp.panX) ? vp.panX : 0);
      const py = Math.max(0, Number.isFinite(vp.panY) ? vp.panY : 0);
      panXSpring.jump(px);
      panYSpring.jump(py);
      if (vpEl) {
        vpEl.scrollLeft = px;
        vpEl.scrollTop = py;
      }
      syncMinimapViewport();
    } else {
      fit({ immediate: true });
    }
  }

  function sessionWsKeyForUser(userId) {
    return userId ? 'counterfactual-session-ws:' + userId : null;
  }

  function emitCrossTabAuthSignal(type) {
    try {
      localStorage.setItem(AUTH_EVENT_KEY, JSON.stringify({ type, ts: Date.now() }));
    } catch {
      // Ignore storage errors
    }
  }

  function renderAuthControls() {
    const wrap = $('auth-controls');
    const signInBtn = $('auth-open-signin');
    const userLabel = $('auth-user-label');
    const signOutBtn = $('auth-signout');
    if (!wrap) return;
    if (!serverState.available || !serverState.authRequired) {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');
    if (serverState.user) {
      if (signInBtn) signInBtn.classList.add('hidden');
      if (userLabel) {
        userLabel.textContent = '@' + serverState.user.username;
        userLabel.setAttribute('title', serverState.user.displayName || serverState.user.username);
        userLabel.classList.remove('hidden');
      }
      if (signOutBtn) signOutBtn.classList.remove('hidden');
    } else {
      if (signInBtn) signInBtn.classList.remove('hidden');
      if (userLabel) {
        userLabel.textContent = '';
        userLabel.classList.add('hidden');
      }
      if (signOutBtn) signOutBtn.classList.add('hidden');
    }
  }

  function renderWorkspaceControls() {
    renderAuthControls();
    const bar = $('workspace-bar');
    const titleSpan = $('project-title-text');
    const sel = $('workspace-select');
    const newBtn = $('workspace-new');
    const canManageServerWs = serverState.available && (!serverState.authRequired || Boolean(serverState.user));
    if (!canManageServerWs) {
      if (bar) bar.classList.remove('server-active');
      if (titleSpan) {
        titleSpan.classList.remove('hidden');
        titleSpan.textContent = model?.meta?.title || 'Retail growth strategy';
      }
      if (sel) {
        sel.innerHTML = '<option value="__local__">Browser local</option>';
        sel.value = '__local__';
        sel.classList.add('hidden');
      }
      if (newBtn) newBtn.classList.add('hidden');
      return;
    }

    if (bar) bar.classList.add('server-active');
    if (titleSpan) titleSpan.classList.add('hidden');
    if (sel) {
      const localLabel = 'Browser local';
      const serverOptions = serverState.workspaces
        .map(w => '<option value="' + esc(w.id) + '">' + esc(w.title) + ' (Rev ' + esc(String(w.revision)) + ')</option>')
        .join('');
      sel.innerHTML =
        '<option value="__local__">' + esc(localLabel) + '</option>' +
        (serverOptions ? '<optgroup label="Your server workspaces">' + serverOptions + '</optgroup>' : '');
      sel.value = serverState.mode === 'server' && serverState.activeId ? serverState.activeId : '__local__';
      sel.classList.remove('hidden');
    }
    if (newBtn) newBtn.classList.remove('hidden');
  }

  function destroyPracticeSandboxForIdentityBoundary() {
    practiceSandbox.active = false;
    practiceSandbox.caseId = null;
    practiceSandbox.session = null;
    practiceSandbox.savedOrigin = null;
    practiceSandbox.dockCollapsed = false;
    const dock = $('learn-dock');
    if (dock) {
      dock.innerHTML = '';
      dock.classList.add('hidden');
    }
    const ob = $('onboarding-banner');
    if (ob) {
      ob.innerHTML = '';
      ob.classList.add('hidden');
    }
    const dlg = $('learn-dialog');
    if (dlg) {
      if (typeof dlg.close === 'function') {
        try { dlg.close(); } catch { /* ignore */ }
      }
      dlg.removeAttribute?.('open');
    }
    const body = $('learn-dialog-body');
    if (body) body.innerHTML = '';
  }

  function renderSyncStatus(queueState) {
    const statusEl = $('save-state');
    const banner = $('sync-banner');
    if (practiceSandbox.active) {
      if (banner) banner.classList.add('hidden');
      if (statusEl) statusEl.textContent = 'Practice sandbox · Not saved to workspace';
      return;
    }
    const titleEl = $('sync-title');
    const reasonEl = $('sync-reason');
    const retryBtn = $('sync-retry');
    const reloadBtn = $('sync-reload');
    const copyBtn = $('sync-save-copy');
    const restoreBtn = $('sync-restore-draft');
    const discardBtn = $('sync-discard-draft');

    // Same-owner expiry draft recovery banner (only shown after same user re-authenticates)
    if (serverState.user && serverState.lockedDraft && serverState.lockedDraft.ownerId === serverState.user.id) {
      if (banner) {
        banner.classList.remove('hidden', 'is-error');
        if (titleEl) titleEl.textContent = 'Unsaved draft recovered';
        if (reasonEl) {
          reasonEl.textContent =
            'Your previous session expired with unsaved edits to "' +
            (serverState.lockedDraft.title || 'your workspace') +
            '". Restore, export, or discard this draft.';
        }
        if (retryBtn) retryBtn.classList.add('hidden');
        if (reloadBtn) reloadBtn.classList.add('hidden');
        if (copyBtn) copyBtn.classList.add('hidden');
        if (restoreBtn) restoreBtn.classList.remove('hidden');
        if (discardBtn) discardBtn.classList.remove('hidden');
      }
      return;
    }

    if (restoreBtn) restoreBtn.classList.add('hidden');
    if (discardBtn) discardBtn.classList.add('hidden');

    if (serverState.mode !== 'server' || !queueState) {
      if (banner) {
        banner.classList.add('hidden');
        banner.classList.remove('is-error');
      }
      return;
    }

    const revText = Number.isInteger(queueState.revision) ? 'Rev ' + queueState.revision : '';
    if (queueState.state === 'saving') {
      if (statusEl) statusEl.textContent = 'Server · Saving…';
      if (banner) banner.classList.add('hidden');
    } else if (queueState.state === 'saved') {
      if (statusEl) statusEl.textContent = 'Server · ' + revText + ' · Saved';
      if (banner) {
        banner.classList.add('hidden');
        banner.classList.remove('is-error');
      }
    } else if (queueState.state === 'conflict' && queueState.conflict) {
      const c = queueState.conflict;
      if (statusEl) statusEl.textContent = 'Server · Conflict (' + revText + ')';
      if (banner) {
        banner.classList.remove('hidden', 'is-error');
        if (titleEl) titleEl.textContent = 'Revision conflict';
        if (reasonEl) {
          reasonEl.textContent =
            'Server is at Rev ' +
            (c.currentRevision ?? '?') +
            ' while your edits were based on Rev ' +
            (c.expectedRevision ?? '?') +
            '. Your draft is preserved locally.';
        }
        if (retryBtn) retryBtn.classList.add('hidden');
        if (reloadBtn) reloadBtn.classList.remove('hidden');
        if (copyBtn) copyBtn.classList.remove('hidden');
      }
    } else if (queueState.state === 'error') {
      if (statusEl) statusEl.textContent = 'Server · Unsaved draft';
      if (banner) {
        banner.classList.remove('hidden');
        banner.classList.add('is-error');
        if (titleEl) titleEl.textContent = 'Save failed';
        if (reasonEl) {
          reasonEl.textContent =
            (queueState.lastError?.message || 'Could not reach the local server.') +
            ' Your edits remain in memory and can be retried or exported.';
        }
        if (retryBtn) retryBtn.classList.remove('hidden');
        if (reloadBtn) reloadBtn.classList.add('hidden');
        if (copyBtn) copyBtn.classList.add('hidden');
      }
    }
  }

  function updateWorkspaceSummaryInList(ws) {
    if (!ws || !ws.id) return;
    const summary = {
      id: ws.id,
      title: ws.title,
      schemaVersion: ws.schemaVersion || 1,
      revision: ws.revision,
      graphDigest: ws.graphDigest,
      nodeCount: ws.nodeCount,
      edgeCount: ws.edgeCount,
      scenarioCount: ws.scenarioCount,
      createdAt: ws.createdAt,
      updatedAt: ws.updatedAt,
    };
    const rest = serverState.workspaces.filter(item => item.id !== ws.id);
    serverState.workspaces = [summary, ...rest];
    renderWorkspaceControls();
  }

  let workspaceSwitchSeq = 0;

  function activateServerWorkspace(ws, opts = {}) {
    destroyPracticeSandboxForIdentityBoundary();
    cancelRipple();
    recoveryState = null;
    lastInspectorError = '';
    model = E.clone(ws.model);
    serverState.mode = 'server';
    serverState.activeId = ws.id;
    serverState.activeTitle = ws.title;
    try {
      const sk = sessionWsKeyForUser(serverState.user?.id);
      if (sk && typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(sk, ws.id);
      }
    } catch {
      // Ignore storage errors
    }
    if (serverState.queue) {
      serverState.queue.bindWorkspace({
        id: ws.id,
        ownerId: serverState.user?.id || null,
        title: ws.title,
        revision: ws.revision,
      });
    }
    updateWorkspaceSummaryInList(ws);
    selection = {
      kind: 'node',
      id: model.nodes.find(n => n.id === 'ads')?.id ?? model.nodes[0]?.id,
    };
    activeScenarioId =
      model.scenarios.find(s => !isRefScenario(s))?.id ??
      refScenario()?.id ??
      'reference';
    syncActiveScenario();
    resetSensitivityState();
    clearSessionWorkbenches();
    clearInactiveViewDom();
    history.reset(makeSnapshot(), 'Loaded ' + ws.title);
    syncHistoryButtons();
    renderRecoveryBanner();
    renderSyncStatus(serverState.queue?.getState() || null);
    renderOnboardingBanner();
    renderAll();
    applyViewportFromModel(model);
    if (!opts.silent) toast('Opened ' + ws.title + ' (Rev ' + ws.revision + ')');
  }

  function switchToBrowserLocalWorkspace(opts = {}) {
    destroyPracticeSandboxForIdentityBoundary();
    cancelRipple();
    const prevUserId = serverState.user?.id;
    serverState.mode = 'local';
    serverState.activeId = null;
    serverState.activeTitle = '';
    if (!opts.keepLockedDraft) {
      serverState.lockedDraft = null;
    }
    if (serverState.queue) serverState.queue.unbind();
    try {
      const sk = sessionWsKeyForUser(prevUserId);
      if (sk && typeof sessionStorage !== 'undefined') sessionStorage.removeItem(sk);
    } catch {
      // Ignore storage errors
    }
    loadStoredModel();
    activeScenarioId =
      model.scenarios.find(s => !isRefScenario(s))?.id ??
      refScenario()?.id ??
      'reference';
    syncActiveScenario();
    resetSensitivityState();
    clearSessionWorkbenches();
    clearInactiveViewDom();
    history.reset(makeSnapshot(), 'Browser local');
    syncHistoryButtons();
    renderRecoveryBanner();
    renderSyncStatus(null);
    renderWorkspaceControls();
    renderOnboardingBanner();
    renderAll();
    applyViewportFromModel(model);
    const status = $('save-state');
    if (status && !recoveryState) status.textContent = 'Browser local';
    if (!opts.silent) toast('Switched to browser-local workspace');
  }

  function closeAllModalsForIdentityBoundary() {
    clearCopilotState({ closeDialog: true, clearStatus: true });
    destroyPracticeSandboxForIdentityBoundary();
    for (const id of ['workspace-dialog', 'import-dialog', 'dialog', 'cmd-palette', 'copilot-dialog', 'learn-dialog']) {
      const dlg = $(id);
      if (!dlg) continue;
      if (typeof dlg.close === 'function') {
        try { dlg.close(); } catch { /* ignore */ }
      }
      dlg.removeAttribute?.('open');
    }
    pendingImportResult = null;
    for (const id of ['import-text', 'import-file', 'workspace-title-input', 'cmd-input']) {
      const el = $(id);
      if (el) el.value = '';
    }
    for (const id of ['import-preview', 'import-error', 'workspace-dialog-error', 'dialog-body', 'dialog-error', 'cmd-list']) {
      const el = $(id);
      if (el) el.innerHTML = '';
    }
    for (const id of ['import-preview', 'import-error', 'workspace-dialog-error']) {
      const el = $(id);
      if (el) el.classList.add('hidden');
    }
    if ($('import-confirm')) $('import-confirm').disabled = true;
  }

  function clearAuthenticatedClientState(opts = {}) {
    cancelRipple();
    workspaceSwitchSeq += 1;
    const prevUserId = serverState.user?.id;
    if (serverState.client) {
      serverState.client.clearIdentity();
    }
    if (serverState.queue) {
      serverState.queue.unbind();
    }
    try {
      const sk = sessionWsKeyForUser(prevUserId);
      if (sk && typeof sessionStorage !== 'undefined') sessionStorage.removeItem(sk);
      localStorage.removeItem(LEGACY_ACTIVE_WS_KEY);
    } catch {
      // Ignore storage errors
    }

    serverState.user = null;
    serverState.workspaces = [];
    serverState.activeId = null;
    serverState.activeTitle = '';
    serverState.mode = serverState.available && serverState.authRequired ? 'signed-out' : 'local';
    if (!opts.keepLockedDraft) {
      serverState.lockedDraft = null;
    }

    closeAllModalsForIdentityBoundary();
    lastInspectorError = '';
    recoveryState = null;
    resetSensitivityState();
    clearSessionWorkbenches();
    clearInactiveViewDom();

    // Load neutral example model into memory without writing anything to browser-local localStorage.
    model = W.createSeedModelV1();
    selection = { kind: 'node', id: model.nodes.find(n => n.id === 'ads')?.id ?? model.nodes[0]?.id };
    activeScenarioId = model.scenarios.find(s => !isRefScenario(s))?.id ?? refScenario()?.id ?? 'reference';
    syncActiveScenario();
    history.reset(makeSnapshot(), 'Signed out');
    syncHistoryButtons();
    renderRecoveryBanner();
    renderSyncStatus(null);
    renderWorkspaceControls();
    renderOnboardingBanner();
    renderAll();
    fit({ immediate: true });

    const status = $('save-state');
    if (status) status.textContent = opts.statusLabel || 'Signed out';
  }

  function save() {
    const status = $('save-state');
    if (practiceSandbox.active) {
      if (status) status.textContent = 'Practice sandbox · Not saved to workspace';
      return false;
    }
    if (serverState.mode === 'signed-out') {
      if (status) status.textContent = 'Sign in or choose browser-local to save';
      return false;
    }
    if (serverState.mode === 'server' && serverState.activeId && serverState.queue) {
      const snapshot = JSON.parse(W.exportWorkspaceJson(model, getCurrentViewportSnapshot()));
      serverState.queue.enqueue({
        model: snapshot,
        title: serverState.activeTitle || model.meta?.title || 'Untitled workspace',
      });
      return true;
    }
    if (recoveryState) {
      if (status) status.textContent = 'Recovery mode · backup preserved';
      return false;
    }
    try {
      const json = S.serialize(model);
      localStorage.setItem(MODEL_KEY, json);
      if (status) status.textContent = 'Saved locally';
      return true;
    } catch {
      if (status) status.textContent = 'Export to save';
      return false;
    }
  }

  const node = id => model.nodes.find(n => n.id === id);
  const edge = id => model.edges.find(e => e.id === id);
  const scenario = id => model.scenarios.find(s => s.id === id);
  const activeScenario = () => {
    syncActiveScenario();
    return scenario(activeScenarioId) || refScenario();
  };
  const selected = () => (selection.kind === 'node' ? node(selection.id) : edge(selection.id));

  function evaluateScenario(s) {
    if (!s) return { error: 'Scenario not found' };
    try {
      return { values: E.evaluate(model, getOverrides(s)) };
    } catch (e) {
      return { error: e.message };
    }
  }

  function edgeContribution(e, evalValues) {
    if (!evalValues) return null;
    const src = node(e.from);
    if (!src) return null;
    return W.computeEdgeContribution(e, evalValues[e.from], src.base);
  }

  function findPath(m, startId, targetId) {
    if (startId === targetId) return [startId];
    const adj = new Map(m.nodes.map(n => [n.id, []]));
    for (const e of m.edges) {
      if (adj.has(e.from)) adj.get(e.from).push(e.to);
    }
    const queue = [[startId]];
    const seen = new Set([startId]);
    while (queue.length) {
      const path = queue.shift();
      const curr = path[path.length - 1];
      for (const nxt of adj.get(curr) || []) {
        if (nxt === targetId) return [...path, nxt];
        if (!seen.has(nxt)) {
          seen.add(nxt);
          queue.push([...path, nxt]);
        }
      }
    }
    return null;
  }

  function captureFocus(container) {
    if (!container) return null;
    const active = document.activeElement;
    if (!active || !container.contains(active)) return null;
    if (active.dataset?.node) return { attr: 'data-node', value: active.dataset.node };
    if (active.dataset?.edge) return { attr: 'data-edge', value: active.dataset.edge };
    return null;
  }

  function restoreFocus(container, token) {
    if (!container || !token) return;
    const targets = container.querySelectorAll('[' + token.attr + ']');
    for (const el of targets) {
      if (el.getAttribute(token.attr) === token.value) {
        if (typeof el.focus === 'function') {
          try {
            el.focus({ preventScroll: true });
          } catch {
            el.focus();
          }
        }
        return;
      }
    }
  }

  function addField(label, id, value, type = 'text', extra = '') {
    return (
      '<label class="field">' +
      esc(label) +
      '<input id="' +
      esc(id) +
      '" type="' +
      esc(type) +
      '" value="' +
      esc(value) +
      '" ' +
      extra +
      '></label>'
    );
  }

  function roleField(value, id = 'f-role') {
    const safe = safeRole(value);
    return (
      '<label class="field">Role<select id="' +
      esc(id) +
      '">' +
      ROLES.map(r => '<option value="' + r + '" ' + (r === safe ? 'selected' : '') + '>' + cap(r) + '</option>').join('') +
      '</select></label>'
    );
  }

  function selectItem(kind, id) {
    lastInspectorError = '';
    selection = { kind, id };
    renderGraph();
    renderInspector();
  }

  function ensureActiveNavVisible(opts = {}) {
    const rail = document.querySelector('.left-rail');
    const activeBtn = document.querySelector('.nav.active');
    if (!rail || !activeBtn || typeof rail.scrollTo !== 'function') return;
    const scrollW = Number(rail.scrollWidth) || 0;
    const clientW = Number(rail.clientWidth) || 0;
    if (scrollW <= clientW + 1) return;
    const railRect = rail.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();
    if (!railRect || !btnRect || btnRect.width === 0) return;
    const pad = 10;
    const currentLeft = Number(rail.scrollLeft) || 0;
    const maxScroll = Math.max(0, scrollW - clientW);
    let targetLeft = null;
    if (btnRect.left < railRect.left + pad) {
      targetLeft = Math.max(0, currentLeft - (railRect.left + pad - btnRect.left));
    } else if (btnRect.right > railRect.right - pad) {
      targetLeft = Math.min(maxScroll, currentLeft + (btnRect.right - (railRect.right - pad)));
    }
    if (targetLeft !== null && Math.abs(targetLeft - currentLeft) >= 1) {
      rail.scrollTo({
        left: Math.round(targetLeft),
        behavior: opts.immediate || isReducedMotion() ? 'auto' : 'smooth',
      });
    }
  }

  function switchView(next) {
    if (!VIEW_META[next]) return;
    const changed = next !== view;
    view = next;
    document.querySelectorAll('.view').forEach(el => {
      const show = el.id === 'view-' + view;
      el.classList.toggle('visible', show);
      el.classList.remove('view-enter');
      if (show && changed && !isReducedMotion()) {
        el.classList.add('view-enter');
        clearTimeout(viewEnterTimer);
        viewEnterTimer = setTimeout(() => {
          el.classList.remove('view-enter');
        }, 220);
      }
    });
    document.querySelectorAll('.nav').forEach(el => {
      const isCurrent = el.dataset.view === view;
      el.classList.toggle('active', isCurrent);
      if (isCurrent) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
    $('canvas-tools')?.classList.toggle('hidden', view !== 'canvas');
    $('scenario-tools')?.classList.toggle('hidden', view !== 'scenario');
    $('evidence-tools')?.classList.toggle('hidden', view !== 'evidence');
    $('view-title').textContent = VIEW_META[view][0];
    $('view-sub').textContent = VIEW_META[view][1];
    ensureActiveNavVisible();
    renderAll();
  }

  function pathFor(e) {
    const a = node(e.from);
    const b = node(e.to);
    if (!a || !b) return null;

    const posA = getNodePos(e.from);
    const posB = getNodePos(e.to);
    const ax = posA.x;
    const ay = posA.y;
    const bx = posB.x;
    const by = posB.y;
    const aCx = ax + NODE_W / 2;
    const aCy = ay + NODE_H / 2;
    const bCx = bx + NODE_W / 2;
    const bCy = by + NODE_H / 2;

    let x1, y1, cx1, cy1, cx2, cy2, x2, y2, labelDx = 0, labelDy = -10;

    if (bx >= ax + NODE_W - 24) {
      x1 = ax + NODE_W;
      y1 = aCy;
      x2 = bx;
      y2 = bCy;
      const curve = Math.max(44, Math.abs(x2 - x1) * 0.45);
      cx1 = x1 + curve;
      cy1 = y1;
      cx2 = x2 - curve;
      cy2 = y2;
    } else if (ax >= bx + NODE_W - 24) {
      x1 = ax;
      y1 = aCy;
      x2 = bx + NODE_W;
      y2 = bCy;
      const curve = Math.max(44, Math.abs(x1 - x2) * 0.45);
      cx1 = x1 - curve;
      cy1 = y1;
      cx2 = x2 + curve;
      cy2 = y2;
    } else if (bCy >= aCy) {
      x1 = aCx;
      y1 = ay + NODE_H;
      x2 = bCx;
      y2 = by;
      const curve = Math.max(36, Math.abs(y2 - y1) * 0.48);
      cx1 = x1;
      cy1 = y1 + curve;
      cx2 = x2;
      cy2 = y2 - curve;
      labelDx = 44;
      labelDy = 4;
    } else {
      x1 = aCx;
      y1 = ay;
      x2 = bCx;
      y2 = by + NODE_H;
      const curve = Math.max(36, Math.abs(y1 - y2) * 0.48);
      cx1 = x1;
      cy1 = y1 - curve;
      cx2 = x2;
      cy2 = y2 + curve;
      labelDx = 44;
      labelDy = 4;
    }

    const d = `M${x1} ${y1} C${cx1} ${cy1} ${cx2} ${cy2} ${x2} ${y2}`;
    const lx = 0.125 * x1 + 0.375 * cx1 + 0.375 * cx2 + 0.125 * x2 + labelDx;
    const ly = 0.125 * y1 + 0.375 * cy1 + 0.375 * cy2 + 0.125 * y2 + labelDy;
    return { d, lx, ly };
  }

  function updateStageBounds() {
    const maxX = Math.max(1260, ...model.nodes.map(n => getNodePos(n.id).x + NODE_W + 48));
    const maxY = Math.max(600, ...model.nodes.map(n => getNodePos(n.id).y + NODE_H + 48));
    const stage = $('stage');
    const svg = $('edges');
    const mmSvg = $('minimap-svg');
    if (stage) {
      stage.style.width = maxX + 'px';
      stage.style.height = maxY + 'px';
    }
    if (svg) {
      svg.setAttribute('width', String(maxX));
      svg.setAttribute('height', String(maxY));
      svg.setAttribute('viewBox', '0 0 ' + maxX + ' ' + maxY);
    }
    if (mmSvg) {
      mmSvg.setAttribute('viewBox', '0 0 ' + maxX + ' ' + maxY);
    }
    return { w: maxX, h: maxY };
  }

  function syncMinimapNodes() {
    const group = $('minimap-nodes');
    if (!group) return;
    updateStageBounds();
    group.innerHTML = model.nodes
      .map(n => {
        const role = safeRole(n.role);
        const pos = getNodePos(n.id);
        const isSelected = selection.kind === 'node' && selection.id === n.id;
        return (
          '<rect class="minimap-node ' +
          role +
          (isSelected ? ' selected' : '') +
          '" data-minimap-node="' +
          esc(n.id) +
          '" x="' +
          Math.round(pos.x) +
          '" y="' +
          Math.round(pos.y) +
          '" width="' +
          NODE_W +
          '" height="' +
          NODE_H +
          '" rx="18"></rect>'
        );
      })
      .join('');
    syncMinimapViewport();
  }

  function syncMinimapViewport() {
    const rect = $('minimap-viewport');
    const viewport = $('viewport');
    const stage = $('stage');
    if (!rect || !viewport) return;
    const stageW = parseFloat(stage?.style.width) || 1260;
    const stageH = parseFloat(stage?.style.height) || 600;
    const z = zoom || 1;
    const vx = Math.max(0, (viewport.scrollLeft || 0) / z);
    const vy = Math.max(0, (viewport.scrollTop || 0) / z);
    const vw = Math.min(stageW, (viewport.clientWidth || 1000) / z);
    const vh = Math.min(stageH, (viewport.clientHeight || 620) / z);
    rect.setAttribute('x', String(Math.round(Math.min(vx, Math.max(0, stageW - vw)))));
    rect.setAttribute('y', String(Math.round(Math.min(vy, Math.max(0, stageH - vh)))));
    rect.setAttribute('width', String(Math.max(40, Math.round(vw))));
    rect.setAttribute('height', String(Math.max(30, Math.round(vh))));
  }

  function updateIncidentEdges(nodeId) {
    const svg = $('edges');
    if (!svg) return;
    const lines = svg.querySelectorAll('.edge-line');
    const hits = svg.querySelectorAll('.edge-hit');
    const labelBgs = svg.querySelectorAll('.edge-label-bg');
    const labels = svg.querySelectorAll('.edge-label');
    for (const e of model.edges) {
      if (e.from !== nodeId && e.to !== nodeId) continue;
      const geom = pathFor(e);
      if (!geom) continue;
      for (const el of lines) {
        if (el.getAttribute('data-edge-line') === e.id) {
          el.setAttribute('d', geom.d);
          break;
        }
      }
      for (const el of hits) {
        if (el.getAttribute('data-edge') === e.id) {
          el.setAttribute('d', geom.d);
          break;
        }
      }
      for (const el of labelBgs) {
        if (el.getAttribute('data-edge-label-bg') === e.id) {
          const w = Number(el.getAttribute('width')) || 48;
          const h = Number(el.getAttribute('height')) || 22;
          el.setAttribute('x', String(Math.round(geom.lx - w / 2)));
          el.setAttribute('y', String(Math.round(geom.ly - h + 7)));
          break;
        }
      }
      for (const el of labels) {
        if (el.getAttribute('data-edge-label') === e.id) {
          el.setAttribute('x', String(Math.round(geom.lx)));
          el.setAttribute('y', String(Math.round(geom.ly)));
          break;
        }
      }
    }
  }

  function buildArrowDefs() {
    const colors = {
      context: 'var(--muted)',
      intervention: 'var(--amethyst)',
      mediator: 'var(--petrol)',
      outcome: 'var(--iris)',
      objective: 'var(--brass)',
      selected: 'var(--action)',
    };
    return (
      '<title>Causal graph relationships</title><defs>' +
      Object.entries(colors)
        .map(
          ([k, color]) =>
            '<marker id="arrow-' +
            k +
            '" markerWidth="8" markerHeight="9" refX="7" refY="4.5" orient="auto" markerUnits="strokeWidth">' +
            '<path d="M1 1L7 4.5L1 8" fill="none" stroke="' +
            color +
            '" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
            '</marker>'
        )
        .join('') +
      '</defs>'
    );
  }

  function renderScenarioPicker() {
    const picker = $('canvas-scenario');
    if (!picker) return;
    syncActiveScenario();
    picker.innerHTML = model.scenarios
      .map(s => '<option value="' + esc(s.id) + '"' + (s.id === activeScenarioId ? ' selected' : '') + '>' + esc(s.name) + '</option>')
      .join('');
    picker.value = activeScenarioId;
  }

  function renderEdges(activeEval) {
    const svg = $('edges');
    if (!svg) return;
    const focusToken = captureFocus(svg);
    const active = activeScenario();
    const isRef = isRefScenario(active);

    let markup = buildArrowDefs();
    for (const e of model.edges) {
      const geom = pathFor(e);
      if (!geom) continue;
      const src = node(e.from);
      const dst = node(e.to);
      const srcRole = safeRole(src?.role);
      const isSelected = selection.kind === 'edge' && selection.id === e.id;
      const markerKey = isSelected ? 'selected' : srcRole;
      const label = esc((src?.name || e.from) + ' to ' + (dst?.name || e.to));

      markup +=
        '<path class="edge-line ' +
        srcRole +
        (isSelected ? ' selected' : '') +
        '" data-edge-line="' +
        esc(e.id) +
        '" d="' +
        geom.d +
        '" marker-end="url(#arrow-' +
        markerKey +
        ')"/>' +
        '<path class="edge-hit" data-edge="' +
        esc(e.id) +
        '" d="' +
        geom.d +
        '" tabindex="0" role="button" aria-label="' +
        label +
        '" aria-pressed="' +
        (isSelected ? 'true' : 'false') +
        '"/>';

      if (!isRef && activeEval?.values && !hasOverride(active, e.to)) {
        const contrib = edgeContribution(e, activeEval.values);
        if (contrib !== null && Math.abs(contrib) >= 0.005) {
          const cls = contrib > 0 ? 'positive' : 'negative';
          const labelText = formatDelta(contrib, dst?.unit, true);
          const lx = Math.round(geom.lx);
          const ly = Math.round(geom.ly);
          const pillW = Math.max(36, Math.ceil(labelText.length * 8.2 + 12));
          const pillH = 22;
          const pillX = Math.round(lx - pillW / 2);
          const pillY = Math.round(ly - 15);
          markup +=
            '<rect class="edge-label-bg" data-edge-label-bg="' +
            esc(e.id) +
            '" x="' +
            pillX +
            '" y="' +
            pillY +
            '" width="' +
            pillW +
            '" height="' +
            pillH +
            '" rx="4"/>' +
            '<text class="edge-label ' +
            cls +
            '" data-edge-label="' +
            esc(e.id) +
            '" x="' +
            lx +
            '" y="' +
            ly +
            '" text-anchor="middle">' +
            esc(labelText) +
            '</text>';
        }
      }
    }

    svg.innerHTML = markup;
    svg.querySelectorAll('.edge-label').forEach(textEl => {
      if (typeof textEl.getBBox !== 'function') return;
      try {
        const bb = textEl.getBBox();
        if (!bb || !bb.width || !bb.height) return;
        const edgeId = textEl.getAttribute('data-edge-label');
        const bgEl = [...svg.querySelectorAll('.edge-label-bg')].find(
          r => r.getAttribute('data-edge-label-bg') === edgeId
        );
        if (bgEl) {
          const padX = 6;
          const padY = 3;
          bgEl.setAttribute('x', String(Math.round(bb.x - padX)));
          bgEl.setAttribute('y', String(Math.round(bb.y - padY)));
          bgEl.setAttribute('width', String(Math.round(bb.width + padX * 2)));
          bgEl.setAttribute('height', String(Math.round(bb.height + padY * 2)));
        }
      } catch {
        // Ignore SVG measurement errors when canvas is hidden
      }
    });
    svg.querySelectorAll('.edge-hit').forEach(el => {
      el.addEventListener('click', () => selectItem('edge', el.dataset.edge));
      el.addEventListener('keydown', ev => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectItem('edge', el.dataset.edge);
        }
      });
    });
    restoreFocus(svg, focusToken);
  }

  function renderCanvasBottom(active, activeEval, refEval) {
    const caption = $('selection-caption');
    const summary = $('canvas-summary');
    const isRef = isRefScenario(active);

    if (caption) {
      if (isRef) {
        caption.textContent = 'Reference baseline · select any variable or arrow to edit';
      } else {
        caption.textContent = 'Compared with Reference';
      }
    }

    if (!summary) return;
    const obj = model.nodes.find(n => n.role === 'objective');
    if (!obj || !activeEval?.values) {
      summary.innerHTML = '';
      return;
    }

    if (!isRef && refEval?.values) {
      const delta = normalizeZero(activeEval.values[obj.id] - refEval.values[obj.id]);
      const cls = Math.abs(delta) < 0.005 ? '' : delta > 0 ? 'positive' : 'negative';
      summary.innerHTML =
        esc(obj.name) +
        ' <span class="summary-value' +
        (cls ? ' ' + cls : '') +
        '">' +
        esc(formatDelta(delta, obj.unit)) +
        '</span>';
    } else {
      summary.innerHTML =
        esc(obj.name) +
        ' <span class="summary-value">' +
        esc(formatValue(activeEval.values[obj.id], obj.unit)) +
        '</span>';
    }
  }

  function renderGraph() {
    renderScenarioPicker();
    const active = activeScenario();
    const reference = refScenario();
    const refEval = evaluateScenario(reference);
    const activeEval = isRefScenario(active) ? refEval : evaluateScenario(active);
    const isRef = isRefScenario(active);

    const varList = $('variable-list');
    if (varList) {
      const varFocus = captureFocus(varList);
      varList.innerHTML = model.nodes
        .map(n => {
          const role = safeRole(n.role);
          const isSelected = selection.kind === 'node' && selection.id === n.id;
          return (
            '<button type="button" class="variable' +
            (isSelected ? ' selected' : '') +
            '" data-node="' +
            esc(n.id) +
            '" aria-pressed="' +
            (isSelected ? 'true' : 'false') +
            '"><span class="role-marker ' +
            role +
            '" aria-hidden="true"></span><span>' +
            esc(n.name) +
            '</span></button>'
          );
        })
        .join('');
      varList.querySelectorAll('button').forEach(el => {
        el.onclick = () => selectItem('node', el.dataset.node);
      });
      restoreFocus(varList, varFocus);
    }

    updateStageBounds();

    const pendingEnterId = enteringNodeId;
    enteringNodeId = null;

    const nodesEl = $('nodes');
    if (nodesEl) {
      const nodeFocus = captureFocus(nodesEl);
      nodesEl.innerHTML = model.nodes
        .map(n => {
          const role = safeRole(n.role);
          const isSelected = selection.kind === 'node' && selection.id === n.id;
          const isEntering = pendingEnterId && n.id === pendingEnterId;
          const pos = getNodePos(n.id);
          const x = pos.x;
          const y = pos.y;
          const val = activeEval.values ? activeEval.values[n.id] : n.base;
          const overridden = !isRef && hasOverride(active, n.id);
          let metaText = n.observed === false ? 'Latent · Reference' : 'Reference';
          if (activeEval.error) {
            metaText = 'Evaluation error';
          } else if (overridden) {
            metaText = n.observed === false ? 'Override · Latent' : 'Override active';
          } else if (!isRef && refEval.values && Math.abs(val - refEval.values[n.id]) >= 0.005) {
            metaText =
              'Ref: ' +
              formatValue(refEval.values[n.id], n.unit) +
              (n.observed === false ? ' · Latent' : '');
          }

          return (
            '<button type="button" class="node ' +
            role +
            (isSelected ? ' selected' : '') +
            (isEntering ? ' node-entering' : '') +
            '" style="left:' +
            x +
            'px;top:' +
            y +
            'px" data-node="' +
            esc(n.id) +
            '" aria-pressed="' +
            (isSelected ? 'true' : 'false') +
            '" aria-description="Use arrow keys to move variable on canvas (hold Shift for larger steps)" title="Drag or use arrow keys to move (Shift for 40px)">' +
            '<span class="node-role-row"><span class="role-marker ' +
            role +
            '" aria-hidden="true"></span><span class="node-role">' +
            cap(role) +
            '</span></span>' +
            '<span class="node-name">' +
            esc(n.name) +
            '</span>' +
            '<span class="node-value">' +
            esc(activeEval.error ? '—' : formatValue(val, n.unit)) +
            '</span>' +
            '<span class="node-meta">' +
            esc(metaText) +
            '</span>' +
            '</button>'
          );
        })
        .join('');

      if (pendingEnterId) {
        const enteredEl = [...nodesEl.querySelectorAll('.node')].find(
          el => el.dataset?.node === pendingEnterId
        );
        if (enteredEl) {
          const cleanupEnter = () => enteredEl.classList.remove('node-entering');
          enteredEl.addEventListener?.('animationend', cleanupEnter, { once: true });
          clearTimeout(enteringNodeTimer);
          enteringNodeTimer = setTimeout(cleanupEnter, 240);
        }
      }

      nodesEl.querySelectorAll('.node').forEach(el => {
        let suppressNextClick = false;
        el.addEventListener('click', ev => {
          if (suppressNextClick) {
            suppressNextClick = false;
            ev.preventDefault();
            return;
          }
          selectItem('node', el.dataset.node);
        });
        el.addEventListener('keydown', ev => {
          const deltas = {
            ArrowUp: [0, -1],
            ArrowDown: [0, 1],
            ArrowLeft: [-1, 0],
            ArrowRight: [1, 0],
          };
          const dir = deltas[ev.key];
          if (!dir) return;
          const n = node(el.dataset.node);
          if (!n) return;
          ev.preventDefault?.();
          ev.stopPropagation?.();
          stopCameraSprings();
          const step = ev.shiftKey ? 40 : 20;
          const cur = getNodePos(n.id);
          const nextPos = setNodePos(model, n.id, cur.x + dir[0] * step, cur.y + dir[1] * step);
          if (nextPos.x === cur.x && nextPos.y === cur.y) return;
          el.style.left = nextPos.x + 'px';
          el.style.top = nextPos.y + 'px';
          updateStageBounds();
          updateIncidentEdges(n.id);
          syncMinimapNodes();
          save();
          pushHistory('Move variable');
          if (selection.kind !== 'node' || selection.id !== n.id) {
            selectItem('node', n.id);
          }
          const liveEl = [...($('nodes')?.querySelectorAll('.node') || [])].find(
            btn => btn.dataset?.node === n.id
          );
          restoreFocusElement(liveEl || el);
        });
        el.addEventListener('pointerdown', ev => {
          if (ev.button !== 0) return;
          stopCameraSprings();
          if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
          suppressNextClick = false;
          const n = node(el.dataset.node);
          if (!n) return;
          const startX = ev.clientX;
          const startY = ev.clientY;
          const startPos = getNodePos(n.id);
          const oldX = startPos.x;
          const oldY = startPos.y;
          let moved = false;
          if (typeof el.setPointerCapture === 'function') {
            try {
              el.setPointerCapture(ev.pointerId);
            } catch {
              // Ignore synthetic pointer events without capture
            }
          }
          const cleanup = () => {
            el.removeEventListener('pointermove', move);
            el.removeEventListener('pointerup', end);
            el.removeEventListener('pointercancel', cancel);
            el.classList.remove('dragging');
            if (typeof el.releasePointerCapture === 'function') {
              try {
                el.releasePointerCapture(ev.pointerId);
              } catch {
                // Ignore if capture already released
              }
            }
          };
          const move = e => {
            if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) > 4) {
              moved = true;
              el.classList.add('dragging');
            }
            if (moved) {
              const nextPos = setNodePos(model, n.id, oldX + (e.clientX - startX) / zoom, oldY + (e.clientY - startY) / zoom);
              el.style.left = nextPos.x + 'px';
              el.style.top = nextPos.y + 'px';
              updateStageBounds();
              updateIncidentEdges(n.id);
              syncMinimapNodes();
            }
          };
          const end = () => {
            cleanup();
            if (moved) {
              suppressNextClick = true;
              save();
              pushHistory('Move variable');
              selectItem('node', n.id);
            }
          };
          const cancel = () => {
            cleanup();
            suppressNextClick = false;
            setNodePos(model, n.id, oldX, oldY);
            el.style.left = oldX + 'px';
            el.style.top = oldY + 'px';
            updateStageBounds();
            updateIncidentEdges(n.id);
            syncMinimapNodes();
          };
          el.addEventListener('pointermove', move);
          el.addEventListener('pointerup', end);
          el.addEventListener('pointercancel', cancel);
        });
      });
      restoreFocus(nodesEl, nodeFocus);
    }

    renderEdges(activeEval);
    renderCanvasBottom(active, activeEval, refEval);
    syncMinimapNodes();

    const status = $('graph-status');
    if (status) {
      try {
        E.order(model);
        status.textContent = 'Acyclic model · ' + model.nodes.length + ' variables';
      } catch (e) {
        status.textContent = e.message;
      }
    }
  }

  function commit(change, label = 'Edit model', opts = {}) {
    const prev = E.clone(model);
    const prevSelection = { ...selection };
    const prevScenarioId = activeScenarioId;
    const before = getActiveEvalState();
    try {
      change();
      const validation = W.validateAllScenarios(model);
      if (!validation.ok) {
        model = prev;
        selection = prevSelection;
        activeScenarioId = prevScenarioId;
        cancelRipple();
        const msg =
          validation.summaryMessage ||
          validation.failures?.[0]?.message ||
          'Validation failed.';
        if (!opts.suppressInspectorError) {
          lastInspectorError = msg;
          showInspectorError(msg);
        }
        toast(msg);
        return { ok: false, error: msg, validation };
      }
      lastInspectorError = '';
      showInspectorError('');
      syncActiveScenario();
      markSensitivityStale();
      save();
      pushHistory(label);
      renderAll();
      const after = getActiveEvalState();
      triggerCausalRipple(before, after);
      return { ok: true, validation };
    } catch (e) {
      model = prev;
      selection = prevSelection;
      activeScenarioId = prevScenarioId;
      cancelRipple();
      const msg = e.message || String(e);
      if (!opts.suppressInspectorError) {
        lastInspectorError = msg;
        showInspectorError(msg);
      }
      toast(msg);
      return { ok: false, error: msg };
    }
  }

  function renderProvenanceDetails(item, boundsLabel) {
    const prov = item.provenance && typeof item.provenance === 'object'
      ? item.provenance
      : defaultProvenance();
    const minVal = item.bounds && item.bounds.min !== null && item.bounds.min !== undefined ? item.bounds.min : '';
    const maxVal = item.bounds && item.bounds.max !== null && item.bounds.max !== undefined ? item.bounds.max : '';
    return (
      '<details class="inspector-details">' +
      '<summary>Evidence, provenance &amp; bounds</summary>' +
      '<label class="field">Source type<select id="f-source-type">' +
      SOURCE_TYPES.map(
        st =>
          '<option value="' +
          esc(st) +
          '"' +
          (prov.sourceType === st ? ' selected' : '') +
          '>' +
          esc(getSourceLabel(st)) +
          '</option>'
      ).join('') +
      '</select></label>' +
      '<label class="field">Evidence strength<select id="f-strength">' +
      STRENGTHS.map(
        st =>
          '<option value="' +
          esc(st) +
          '"' +
          (prov.strength === st ? ' selected' : '') +
          '>' +
          esc(getStrengthLabel(st)) +
          '</option>'
      ).join('') +
      '</select></label>' +
      addField('Citation', 'f-citation', prov.citation || '', 'text', 'placeholder="Source or study reference"') +
      '<label class="field">Rationale<textarea id="f-rationale">' +
      esc(prov.rationale || '') +
      '</textarea></label>' +
      '<div class="inline-fields">' +
      addField('Min ' + boundsLabel, 'f-bound-min', minVal, 'number', 'step="any" placeholder="Optional"') +
      addField('Max ' + boundsLabel, 'f-bound-max', maxVal, 'number', 'step="any" placeholder="Optional"') +
      '</div>' +
      '</details>'
    );
  }

  function readProvenanceFromInspector(prevProv) {
    const nextSourceType = $('f-source-type')?.value || 'assumption';
    const nextStrength = $('f-strength')?.value || 'low';
    const nextCitation = $('f-citation')?.value ?? '';
    const nextRationale = $('f-rationale')?.value ?? '';
    const base = prevProv && typeof prevProv === 'object' ? prevProv : defaultProvenance();
    const changed =
      base.sourceType !== nextSourceType ||
      base.strength !== nextStrength ||
      (base.citation || '') !== nextCitation.trim() ||
      (base.rationale || '') !== nextRationale.trim();
    return W.normalizeProvenance({
      sourceType: nextSourceType,
      strength: nextStrength,
      citation: nextCitation,
      rationale: nextRationale,
      updatedAt: changed ? new Date().toISOString() : (base.updatedAt ?? null),
    });
  }

  function renderReceiptNotice(receipt) {
    if (!receipt || typeof receipt !== 'object') return '';
    const digest = currentGraphDigest();
    const receiptDigest = typeof receipt.graphDigest === 'string' ? receipt.graphDigest : '';
    const isStale = !digest || !receiptDigest || receiptDigest !== digest;
    const methodLabel = receipt.method || receipt.estimator || 'Unspecified method';
    const digestText = receiptDigest ? receiptDigest.slice(0, 12) + '…' : 'missing';
    return (
      '<div class="receipt-notice' +
      (isStale ? ' stale' : '') +
      '">' +
      '<strong>' +
      (isStale ? 'Stale unverified receipt metadata' : 'Unverified receipt metadata') +
      '</strong> · ' +
      esc(methodLabel) +
      ' · <span class="mono">digest ' +
      esc(digestText) +
      '</span><br>' +
      (isStale
        ? 'Receipt digest does not match the current graph. Re-estimate after graph changes; this UI does not verify empirical evidence.'
        : 'Stored metadata only. Importing or displaying a receipt does not verify empirical evidence.') +
      '</div>'
    );
  }

  function applyScenarioOverrideEdit(s, n, rawValue, inputEl, revertValue, inInspector) {
    if (!s || isRefScenario(s) || !n) return false;
    if (rawValue === '' || !Number.isFinite(Number(rawValue))) {
      cancelRipple();
      const msg = 'Enter a finite number.';
      if (inInspector) {
        lastInspectorError = msg;
        showInspectorError(msg);
      }
      toast(msg);
      if (inputEl) inputEl.value = String(revertValue);
      return false;
    }
    const before = getActiveEvalState();
    const prevOverrides = E.clone(s.overrides);
    s.overrides[n.id] = { mode: 'do', value: Number(rawValue) };
    const validation = W.validateAllScenarios(model);
    if (!validation.ok) {
      s.overrides = prevOverrides;
      cancelRipple();
      const msg = validation.summaryMessage || validation.failures?.[0]?.message || 'Validation failed.';
      if (inInspector) {
        lastInspectorError = msg;
        showInspectorError(msg);
      }
      toast(msg);
      if (inputEl) inputEl.value = String(revertValue);
      return false;
    }
    lastInspectorError = '';
    activeScenarioId = s.id;
    markSensitivityStale();
    save();
    pushHistory('Update ' + n.name);
    renderAll();
    triggerCausalRipple(before, getActiveEvalState());
    return true;
  }

  function clearScenarioOverride(s, nodeId, label = 'Clear override', inInspector = false) {
    if (!s || isRefScenario(s)) return false;
    const before = getActiveEvalState();
    const prevOverrides = E.clone(s.overrides);
    delete s.overrides[nodeId];
    const validation = W.validateAllScenarios(model);
    if (!validation.ok) {
      s.overrides = prevOverrides;
      cancelRipple();
      const msg = validation.summaryMessage || validation.failures?.[0]?.message || 'Validation failed.';
      if (inInspector) {
        lastInspectorError = msg;
        showInspectorError(msg);
      }
      toast(msg);
      return false;
    }
    lastInspectorError = '';
    activeScenarioId = s.id;
    markSensitivityStale();
    save();
    pushHistory(label);
    renderAll();
    triggerCausalRipple(before, getActiveEvalState());
    return true;
  }

  function renderScenarioOverrideSection(item) {
    if (!isOverridableRole(item.role)) return '';
    const active = activeScenario();
    const isRef = isRefScenario(active);

    if (isRef) {
      const firstAlt = model.scenarios.find(s => !isRefScenario(s));
      return (
        '<div class="inspector-section">' +
        '<div class="section-row"><span class="meta-label">In ' +
        esc(active.name) +
        '</span></div>' +
        '<p class="inspector-readout">Baseline readout: <strong class="mono">' +
        esc(formatValue(item.base, item.unit)) +
        '</strong></p>' +
        (firstAlt
          ? '<button type="button" class="soft-button full-width" id="f-jump-scenario">Adjust in ' +
            esc(firstAlt.name) +
            '</button>'
          : '') +
        '</div>'
      );
    }

    const activeEval = evaluateScenario(active);
    const isOverridden = hasOverride(active, item.id);
    const currentVal = isOverridden
      ? active.overrides[item.id].value
      : activeEval.values?.[item.id] ?? item.base;
    const labelText =
      item.role === 'intervention' ? 'Intervention value (do)' : 'Context condition';
    const unitHint = item.unit ? ' (' + item.unit + ')' : '';

    return (
      '<div class="inspector-section">' +
      '<div class="section-row"><span class="meta-label">In ' +
      esc(active.name) +
      '</span></div>' +
      '<label class="field">' +
      esc(labelText + unitHint) +
      '<input id="f-scenario-val" type="number" step="any" value="' +
      esc(currentVal) +
      '">' +
      '</label>' +
      '<div class="override-row">' +
      '<small>' +
      (isOverridden ? 'Override active' : 'Follows model') +
      '</small>' +
      '<button type="button" class="ghost-button compact-button" id="f-scenario-clear" ' +
      (isOverridden ? '' : 'disabled') +
      '>Clear</button>' +
      '</div>' +
      '</div>'
    );
  }

  function renderInspector() {
    const item = selected();
    const box = $('inspector-content');
    if (!box) return;
    box.className = 'inspector-content';
    $('selection-type').textContent = selection.kind === 'node' ? 'Variable' : 'Relationship';

    if (!item) {
      box.innerHTML = '<p>Select a variable or connection.</p>';
      $('review-text').textContent = 'Select an element to review its assumptions.';
      return;
    }

    if (selection.kind === 'node') {
      const role = safeRole(item.role);
      const isObserved = item.observed !== false;
      const boundsLabel = item.unit ? '(' + item.unit + ')' : 'bound';
      box.innerHTML =
        '<h2>' +
        esc(item.name) +
        '</h2>' +
        '<p class="inspector-subtitle">' +
        '<span class="role-marker ' +
        role +
        '" aria-hidden="true"></span><span>' +
        cap(role) +
        (isObserved ? '' : ' · Latent') +
        '</span></p>' +
        renderScenarioOverrideSection(item) +
        addField('Variable name', 'f-name', item.name) +
        roleField(role) +
        '<div class="inline-fields">' +
        addField('Reference value', 'f-base', item.base, 'number', 'step="any"') +
        addField('Unit', 'f-unit', item.unit) +
        '</div>' +
        '<label class="checkbox-field">' +
        '<input id="f-observed" type="checkbox"' +
        (isObserved ? ' checked' : '') +
        '><span>Observed variable</span></label>' +
        '<label class="field">Notes<textarea id="f-note">' +
        esc(item.note) +
        '</textarea></label>' +
        renderProvenanceDetails(item, boundsLabel) +
        '<div class="assumption">These values come from the example model. No campaign data has been fitted.</div>' +
        '<div id="inspector-error" class="inline-error' +
        (lastInspectorError ? '' : ' hidden') +
        '" role="alert">' +
        esc(lastInspectorError) +
        '</div>' +
        '<div class="inspector-buttons">' +
        '<button type="button" class="primary" id="save-edit">Save changes</button>' +
        '<button type="button" id="delete-item" class="danger">Delete</button>' +
        '</div>';

      const jumpBtn = $('f-jump-scenario');
      if (jumpBtn) {
        jumpBtn.onclick = () => {
          const firstAlt = model.scenarios.find(s => !isRefScenario(s));
          if (!firstAlt) return;
          const before = getActiveEvalState();
          lastInspectorError = '';
          activeScenarioId = firstAlt.id;
          markSensitivityStale();
          renderAll();
          triggerCausalRipple(before, getActiveEvalState());
        };
      }

      const itemId = item.id;
      const scenInput = $('f-scenario-val');
      if (scenInput) {
        scenInput.addEventListener('change', () => {
          const liveActive = activeScenario();
          const liveNode = node(itemId);
          if (!liveActive || !liveNode) return;
          const liveEval = evaluateScenario(liveActive);
          const revertVal = hasOverride(liveActive, liveNode.id)
            ? liveActive.overrides[liveNode.id].value
            : liveEval.values?.[liveNode.id] ?? liveNode.base;
          applyScenarioOverrideEdit(liveActive, liveNode, scenInput.value, scenInput, revertVal, true);
        });
      }

      const clearBtn = $('f-scenario-clear');
      if (clearBtn) {
        clearBtn.onclick = () => {
          const liveNode = node(itemId);
          clearScenarioOverride(activeScenario(), itemId, 'Clear ' + (liveNode?.name || itemId), true);
        };
      }

      $('save-edit').onclick = () => {
        const liveNode = node(itemId);
        if (!liveNode) return;
        const name = $('f-name').value.trim();
        const raw = $('f-base').value;
        const nextRole = $('f-role').value;
        if (!name || raw === '' || !Number.isFinite(Number(raw))) {
          const msg = 'Enter a name and valid reference value.';
          lastInspectorError = msg;
          const bad = [];
          if (!name && $('f-name')) bad.push($('f-name'));
          if ((raw === '' || !Number.isFinite(Number(raw))) && $('f-base')) bad.push($('f-base'));
          showInspectorError(msg, bad);
          toast(msg);
          return;
        }
        let nextBounds;
        let nextProv;
        try {
          nextBounds = W.normalizeBoundsInput($('f-bound-min')?.value, $('f-bound-max')?.value);
          nextProv = readProvenanceFromInspector(liveNode.provenance);
        } catch (err) {
          const msg = err.message || String(err);
          lastInspectorError = msg;
          showInspectorError(msg, [$('f-bound-min'), $('f-bound-max')]);
          toast(msg);
          return;
        }
        const res = commit(() => {
          const target = node(itemId);
          if (!target) throw Error('Variable no longer exists.');
          Object.assign(target, {
            name,
            role: nextRole,
            base: Number(raw),
            unit: $('f-unit').value,
            note: $('f-note').value,
            observed: Boolean($('f-observed')?.checked),
            bounds: nextBounds,
            provenance: nextProv,
          });
          if (!isOverridableRole(nextRole)) {
            for (const s of model.scenarios) delete s.overrides[target.id];
          }
        }, 'Update variable');
        if (res.ok) {
          toast('Variable updated');
        }
      };

      $('review-text').textContent =
        'Live structural checks for ' + item.name + '. Inspect confounding, observability, and provenance below.';
    } else {
      const src = node(item.from);
      const dst = node(item.to);
      const prov = item.provenance && typeof item.provenance === 'object'
        ? item.provenance
        : defaultProvenance();
      const currentScale = getEdgeScale(item) ?? DEFAULT_LOG_SCALE;
      const unitLabel = src?.unit || 'units';
      const logScaleNote =
        'Valid for change > −' + fmt(currentScale) + ' ' + unitLabel;
      const assumptionText =
        item.transform === 'log'
          ? 'Coefficient applies to log(1 + change/' + fmt(currentScale) + ') from the source reference value.'
          : 'Coefficient applies linearly to the change from the source reference value.';
      box.innerHTML =
        '<h2>Edit relationship</h2>' +
        '<p class="inspector-subtitle">' +
        esc(src?.name || item.from) +
        ' → ' +
        esc(dst?.name || item.to) +
        ' · ' +
        esc(getSourceBadge(prov.sourceType)) +
        '</p>' +
        '<label class="field">Response function<select id="f-transform">' +
        '<option value="linear" ' +
        (item.transform === 'linear' ? 'selected' : '') +
        '>Linear</option>' +
        '<option value="log" ' +
        (item.transform === 'log' ? 'selected' : '') +
        '>Logarithmic</option>' +
        '</select></label>' +
        addField('Coefficient', 'f-coefficient', item.coefficient, 'number', 'step="any"') +
        '<div id="f-scale-wrap"' +
        (item.transform === 'log' ? '' : ' style="display:none"') +
        '>' +
        addField('Log scale (' + unitLabel + ')', 'f-scale', currentScale, 'number', 'step="any"') +
        '<p id="f-log-scale" class="mono log-scale-note">' +
        esc(logScaleNote) +
        '</p>' +
        '</div>' +
        '<label class="field">Mechanism / evidence<textarea id="f-note">' +
        esc(item.note) +
        '</textarea></label>' +
        renderProvenanceDetails(item, 'coeff') +
        renderReceiptNotice(item.empiricalReceipt) +
        '<div id="f-assumption-note" class="assumption">' +
        esc(assumptionText) +
        '</div>' +
        '<div id="inspector-error" class="inline-error' +
        (lastInspectorError ? '' : ' hidden') +
        '" role="alert">' +
        esc(lastInspectorError) +
        '</div>' +
        '<div class="inspector-buttons">' +
        '<button type="button" class="primary" id="save-edit">Save changes</button>' +
        '<button type="button" class="danger" id="delete-item">Delete</button>' +
        '</div>';

      const transformSel = $('f-transform');
      const scaleWrap = $('f-scale-wrap');
      const scaleInput = $('f-scale');
      const scaleEl = $('f-log-scale');
      const assumptionEl = $('f-assumption-note');
      const syncScaleUI = () => {
        const isLog = transformSel?.value === 'log';
        if (scaleWrap) scaleWrap.style.display = isLog ? '' : 'none';
        const rawScale = scaleInput?.value;
        const parsedScale = rawScale !== '' && Number.isFinite(Number(rawScale)) ? Number(rawScale) : null;
        if (scaleEl) {
          scaleEl.textContent =
            parsedScale !== null && parsedScale > 0
              ? 'Valid for change > −' + fmt(parsedScale) + ' ' + unitLabel
              : 'Enter a positive finite log scale (' + unitLabel + ').';
        }
        if (assumptionEl) {
          assumptionEl.textContent = isLog
            ? 'Coefficient applies to log(1 + change/' +
              (parsedScale !== null && parsedScale > 0 ? fmt(parsedScale) : '?') +
              ') from the source reference value.'
            : 'Coefficient applies linearly to the change from the source reference value.';
        }
      };
      if (transformSel) {
        transformSel.addEventListener('change', () => {
          if (transformSel.value === 'log' && scaleInput && scaleInput.value === '') {
            scaleInput.value = String(DEFAULT_LOG_SCALE);
          }
          syncScaleUI();
        });
      }
      if (scaleInput) {
        scaleInput.addEventListener('input', syncScaleUI);
      }

      const edgeId = item.id;
      $('save-edit').onclick = () => {
        const liveEdge = edge(edgeId);
        if (!liveEdge) return;
        const raw = $('f-coefficient').value;
        if (raw === '' || !Number.isFinite(Number(raw))) {
          const msg = 'Enter a finite coefficient.';
          lastInspectorError = msg;
          showInspectorError(msg, [$('f-coefficient')]);
          toast(msg);
          return;
        }
        const nextTransform = $('f-transform').value;
        let nextScale;
        if (nextTransform === 'log') {
          const rawScale = $('f-scale')?.value;
          const numScale = rawScale === '' ? NaN : Number(rawScale);
          if (!Number.isFinite(numScale) || numScale <= 0) {
            const msg = 'Log scale must be a positive finite number.';
            lastInspectorError = msg;
            showInspectorError(msg, [$('f-scale')]);
            toast(msg);
            return;
          }
          nextScale = numScale;
        }
        let nextBounds;
        let nextProv;
        try {
          nextBounds = W.normalizeBoundsInput($('f-bound-min')?.value, $('f-bound-max')?.value);
          nextProv = readProvenanceFromInspector(liveEdge.provenance);
        } catch (err) {
          const msg = err.message || String(err);
          lastInspectorError = msg;
          showInspectorError(msg, [$('f-bound-min'), $('f-bound-max')]);
          toast(msg);
          return;
        }
        const res = commit(() => {
          const target = edge(edgeId);
          if (!target) throw Error('Relationship no longer exists.');
          target.coefficient = Number(raw);
          target.transform = nextTransform;
          if (nextTransform === 'log') {
            target.scale = nextScale;
          } else {
            delete target.scale;
          }
          target.note = $('f-note').value;
          target.bounds = nextBounds;
          target.provenance = nextProv;
        }, 'Update relationship');
        if (res.ok) {
          toast('Relationship updated');
        }
      };

      $('review-text').textContent =
        'Live structural checks for this relationship. Inspect provenance, log domain, and confounding below.';
    }

    $('delete-item').onclick = () => {
      if (!confirm('Delete this ' + selection.kind + '?')) return;
      const old = selection;
      commit(() => {
        if (old.kind === 'node') {
          model.nodes = model.nodes.filter(n => n.id !== old.id);
          model.edges = model.edges.filter(e => e.from !== old.id && e.to !== old.id);
          for (const e of model.edges) {
            if (
              e.empiricalReceipt &&
              Array.isArray(e.empiricalReceipt.adjustmentSet) &&
              e.empiricalReceipt.adjustmentSet.includes(old.id)
            ) {
              e.empiricalReceipt = null;
            }
          }
          for (const s of model.scenarios) delete s.overrides[old.id];
          if (model.layout?.positions) delete model.layout.positions[old.id];
        } else {
          model.edges = model.edges.filter(e => e.id !== old.id);
        }
        selection = { kind: 'node', id: model.nodes[0]?.id };
      }, 'Delete ' + old.kind);
    };

    renderReviewResult(item);
  }

  function renderReviewResult(item) {
    const box = $('review-result');
    if (!box) return;
    if (!item) {
      box.textContent = 'Select a variable or connection first.';
      return;
    }
    if (G && UI && typeof G.reviewModel === 'function' && typeof UI.renderDiagnosticsPanel === 'function') {
      const itemReview = selection.kind === 'edge'
        ? G.reviewEdge(model, item.id)
        : G.reviewNode(model, item.id);
      const fullReview = G.reviewModel(model);
      const summary = fullReview.summary || { errors: 0, warnings: 0, info: 0 };
      const totalIssues = (summary.errors || 0) + (summary.warnings || 0);
      const metaHtml =
        '<p class="review-model-count">Model total: <strong class="mono">' +
        esc(String(totalIssues)) +
        '</strong> issue' + (totalIssues === 1 ? '' : 's') +
        ' (<span class="mono">' + esc(String(summary.errors || 0)) + '</span> errors, <span class="mono">' +
        esc(String(summary.warnings || 0)) + '</span> warnings)</p>';
      box.innerHTML =
        metaHtml +
        UI.renderDiagnosticsPanel(itemReview, model, { compact: true, maxItems: 4 }) +
        '<div class="review-footer-actions">' +
        '<button type="button" class="ghost-button compact-button" id="open-full-diagnostics">Open full diagnostics</button>' +
        '</div>' +
        '<p class="diag-disclaimer">This is a rule-based checklist, not AI analysis.</p>';
      box.querySelectorAll('[data-diag-kind]').forEach(btn => {
        btn.onclick = () => {
          selectItem(btn.dataset.diagKind, btn.dataset.diagId);
        };
      });
      const openBtn = $('open-full-diagnostics');
      if (openBtn) {
        openBtn.onclick = () => {
          switchView('evidence');
          focusSection('diagnostics-section');
        };
      }
      return;
    }
    box.textContent =
      selection.kind === 'edge'
        ? 'Identify potential confounders, record the mechanism, establish an identification strategy, and test the response on independent evidence. This is a rule-based checklist, not AI analysis.'
        : 'Check data provenance, valid units and range, and whether the variable is an intervention, confounder, outcome or mediator. This is a rule-based checklist, not AI analysis.';
  }

  function renderScenarios() {
    syncActiveScenario();
    const changeable = model.nodes.filter(n => ['intervention', 'context'].includes(n.role));
    const listEl = $('scenario-list');
    if (!listEl) return;
    const focused = document.activeElement;
    const focusKey = focused && listEl.contains(focused) && focused.dataset?.var
      ? { scenario: focused.dataset.scenario, variable: focused.dataset.var } : null;

    listEl.innerHTML =
      '<div class="scenario-grid">' +
      model.scenarios
        .map(s => {
          const isRef = isRefScenario(s);
          const isActive = s.id === activeScenarioId;
          const ev = evaluateScenario(s);
          return (
            '<section class="scenario-card' +
            (isActive ? ' active' : '') +
            '" data-scenario-card="' +
            esc(s.id) +
            '" data-active="' +
            (isActive ? 'true' : 'false') +
            '">' +
            '<div class="section-row">' +
            '<input class="scenario-name" aria-label="Scenario name" data-name="' +
            esc(s.id) +
            '" value="' +
            esc(s.name) +
            '" ' +
            (isRef ? 'readonly' : '') +
            '>' +
            (isRef
              ? ''
              : '<button type="button" class="danger" data-remove="' +
                esc(s.id) +
                '" aria-label="Delete scenario ' +
                esc(s.name) +
                '">×</button>') +
            '</div>' +
            changeable
              .map(n => {
                const role = safeRole(n.role);
                const overridden = hasOverride(s, n.id);
                const displayVal = overridden
                  ? s.overrides[n.id].value
                  : ev.values?.[n.id] ?? n.base;
                return (
                  '<label class="field">' +
                  '<span>' +
                  esc(n.name) +
                  (n.unit ? ' (' + esc(n.unit) + ')' : '') +
                  '<span class="scenario-role-tag"><span class="role-marker ' +
                  role +
                  '" aria-hidden="true"></span>' +
                  cap(role) +
                  '</span></span>' +
                  '<input type="number" step="any" data-scenario="' +
                  esc(s.id) +
                  '" data-var="' +
                  esc(n.id) +
                  '" value="' +
                  esc(displayVal) +
                  '" ' +
                  (isRef ? 'readonly' : '') +
                  '>' +
                  (isRef
                    ? ''
                    : '<span class="override-row"><small>' +
                      (overridden ? 'Override active' : 'Follows model') +
                      '</small><button type="button" data-clear="' +
                      esc(s.id) +
                      '" data-clear-var="' +
                      esc(n.id) +
                      '" ' +
                      (overridden ? '' : 'disabled') +
                      '>Clear</button></span>') +
                  '</label>'
                );
              })
              .join('') +
            (isRef
              ? '<p class="scenario-note">Reference baseline (no overrides).</p>'
              : '') +
            '</section>'
          );
        })
        .join('') +
      '</div>';

    listEl.querySelectorAll('[data-scenario-card]').forEach(card => {
      card.addEventListener('click', ev => {
        if (ev.target.closest('button, input, select, textarea, label')) return;
        const id = card.dataset.scenarioCard;
        if (id && id !== activeScenarioId) {
          const before = getActiveEvalState();
          activeScenarioId = id;
          markSensitivityStale();
          renderScenarioPicker();
          renderGraph();
          renderScenarios();
          triggerCausalRipple(before, getActiveEvalState());
        }
      });
    });

    listEl.querySelectorAll('[data-var]').forEach(el => {
      el.addEventListener('change', () => {
        const s = scenario(el.dataset.scenario);
        const n = node(el.dataset.var);
        if (!s || !n) return;
        const ev = evaluateScenario(s);
        const revertVal = hasOverride(s, n.id)
          ? s.overrides[n.id].value
          : ev.values?.[n.id] ?? n.base;
        applyScenarioOverrideEdit(s, n, el.value, el, revertVal, false);
      });
    });

    listEl.querySelectorAll('[data-clear]').forEach(el => {
      el.onclick = () => {
        const s = scenario(el.dataset.clear);
        if (!s) return;
        clearScenarioOverride(s, el.dataset.clearVar, 'Clear override', false);
      };
    });

    listEl.querySelectorAll('[data-name]').forEach(el => {
      el.addEventListener('change', () => {
        const s = scenario(el.dataset.name);
        if (!s || isRefScenario(s)) return;
        s.name = el.value.trim() || 'Unnamed';
        markSensitivityStale();
        save();
        pushHistory('Rename scenario');
        renderScenarioPicker();
        renderComparison();
        renderAttributionSection();
        renderSensitivityContent();
      });
    });

    listEl.querySelectorAll('[data-remove]').forEach(el => {
      el.onclick = () => {
        if (isRefScenario(scenario(el.dataset.remove))) return;
        const before = getActiveEvalState();
        model.scenarios = model.scenarios.filter(s => s.id !== el.dataset.remove);
        syncActiveScenario();
        markSensitivityStale();
        save();
        pushHistory('Delete scenario');
        renderAll();
        triggerCausalRipple(before, getActiveEvalState());
      };
    });

    renderComparison();
    renderAttributionSection();
    renderSensitivitySection();
    renderOptimizerSection();
    if (focusKey) {
      const next = Array.from(listEl.querySelectorAll('[data-var]')).find(el =>
        el.dataset.scenario === focusKey.scenario && el.dataset.var === focusKey.variable);
      if (next) next.focus({ preventScroll: true });
    }
  }

  function buildInsightBlock(results, base) {
    const obj = model.nodes.find(n => n.role === 'objective');
    if (!obj || !base) return '';

    let idx = model.scenarios.findIndex(s => s.id === activeScenarioId && !isRefScenario(s));
    if (idx < 0) idx = model.scenarios.findIndex(s => !isRefScenario(s));
    if (idx < 0) return '';

    const s = model.scenarios[idx];
    const r = results[idx];
    if (!r?.values) return '';

    const objDelta = normalizeZero(r.values[obj.id] - base[obj.id]);
    const outcome = model.nodes.find(n => n.role === 'outcome');
    const outcomeDelta = outcome ? normalizeZero(r.values[outcome.id] - base[outcome.id]) : null;
    const cls = Math.abs(objDelta) < 0.005 ? '' : objDelta > 0 ? 'positive' : 'negative';
    const outcomeCls =
      outcomeDelta === null || Math.abs(outcomeDelta) < 0.005
        ? ''
        : outcomeDelta > 0
          ? 'positive'
          : 'negative';
    const heading =
      objDelta < -0.005
        ? 'Why ' + obj.name.toLowerCase() + ' fell'
        : objDelta > 0.005
          ? 'Why ' + obj.name.toLowerCase() + ' rose'
          : 'Scenario summary';

    const incoming = model.edges.filter(e => e.to === obj.id);
    const parts = incoming
      .map(e => ({ e, src: node(e.from), c: edgeContribution(e, r.values) }))
      .filter(item => item.src && item.c !== null && Math.abs(item.c) >= 0.005);

    let explanation;
    if (parts.length === 2) {
      const pos = parts.find(p => p.c > 0);
      const neg = parts.find(p => p.c < 0);
      if (pos && neg) {
        const marginPct =
          pos.e.transform === 'linear' && pos.e.coefficient > 0 && pos.e.coefficient <= 1
            ? Math.round(pos.e.coefficient * 100) + '% margin, '
            : '';
        explanation =
          (marginPct ? 'At the assumed ' + marginPct : 'Under current assumptions, ') +
          'extra ' +
          pos.src.name.toLowerCase() +
          ' contributes ' +
          formatValue(pos.c, obj.unit) +
          ' against ' +
          formatValue(Math.abs(neg.c), obj.unit) +
          ' in ' +
          neg.src.name.toLowerCase() +
          '.';
      } else {
        explanation = parts
          .map(p => p.src.name + ' contributes ' + formatDelta(p.c, obj.unit))
          .join(', ') + '.';
      }
    } else if (parts.length > 0) {
      explanation = parts
        .map(p => p.src.name + ' contributes ' + formatDelta(p.c, obj.unit))
        .join(', ') + '.';
    } else {
      explanation = 'No incoming assumptions change ' + obj.name.toLowerCase() + ' in this scenario.';
    }

    return (
      '<section class="result-block insight-block">' +
      '<div class="insight-copy">' +
      '<div class="insight-head">' +
      '<h2>' +
      esc(heading) +
      '</h2>' +
      '<span class="insight-context">' +
      esc(s.name) +
      ' vs Reference</span>' +
      '</div>' +
      '<p>' +
      esc(explanation) +
      '</p>' +
      '</div>' +
      '<div class="insight-metrics">' +
      '<div class="insight-metric">' +
      '<div class="summary-value insight-metric-value' +
      (cls ? ' ' + cls : '') +
      '">' +
      esc(formatDelta(objDelta, obj.unit)) +
      '</div>' +
      '<div class="insight-metric-label">' +
      esc(obj.name) +
      ' vs Reference</div>' +
      '</div>' +
      (outcome && outcomeDelta !== null && Math.abs(outcomeDelta) >= 0.005
        ? '<div class="insight-metric-secondary">' +
          '<div class="mono insight-metric-secondary-value' +
          (outcomeCls ? ' ' + outcomeCls : '') +
          '">' +
          esc(formatDelta(outcomeDelta, outcome.unit)) +
          '</div>' +
          '<div class="insight-metric-label">' +
          esc(outcome.name.toLowerCase()) +
          '</div>' +
          '</div>'
        : '') +
      '</div>' +
      '</section>'
    );
  }

  function renderComparison() {
    const comp = $('comparison');
    if (!comp) return;
    const results = model.scenarios.map(s => evaluateScenario(s));
    const refIdx = Math.max(0, model.scenarios.findIndex(s => isRefScenario(s)));
    const base = results[refIdx]?.values;
    const metrics = model.nodes.filter(n => ['mediator', 'outcome', 'objective'].includes(n.role));
    const errors = results
      .map((r, i) => (r.error ? '<p class="error">' + esc(model.scenarios[i].name) + ': ' + esc(r.error) + '</p>' : ''))
      .join('');

    const insightHtml = buildInsightBlock(results, base);

    const tableHtml =
      '<div class="table-scroll"><table><thead><tr><th>Variable</th>' +
      model.scenarios
        .map(s => {
          const isActive = s.id === activeScenarioId;
          return (
            '<th' +
            (isActive ? ' class="col-active-head" aria-current="true"' : '') +
            '>' +
            esc(s.name) +
            '</th>'
          );
        })
        .join('') +
      '</tr></thead><tbody>' +
      metrics
        .map(
          n =>
            '<tr><td>' +
            esc(n.name) +
            (n.unit ? ' (' + esc(n.unit) + ')' : '') +
            '</td>' +
            results
              .map((r, i) => {
                const s = model.scenarios[i];
                const isActive = s.id === activeScenarioId;
                const cellClasses = [];
                if (isActive) cellClasses.push('col-active-cell');
                if (!r.values) {
                  return '<td' + (cellClasses.length ? ' class="' + cellClasses.join(' ') + '"' : '') + '>—</td>';
                }
                const v = r.values[n.id];
                const d = base ? normalizeZero(v - base[n.id]) : 0;
                if (n.role === 'objective' && !isRefScenario(s) && Math.abs(d) >= 0.005) {
                  cellClasses.push(d > 0 ? 'good' : 'bad');
                }
                return (
                  '<td' +
                  (cellClasses.length ? ' class="' + cellClasses.join(' ') + '"' : '') +
                  '>' +
                  esc(fmt(v)) +
                  (!isRefScenario(s) && base
                    ? ' <small>(' + esc((d >= 0 ? '+' : '−') + fmt(Math.abs(d))) + ')</small>'
                    : '') +
                  '</td>'
                );
              })
              .join('') +
            '</tr>'
        )
        .join('') +
      '</tbody></table></div>';

    comp.innerHTML =
      insightHtml +
      '<section class="result-block"><h2>Modeled outcomes</h2>' +
      errors +
      tableHtml +
      '<p class="scenario-note">Changes in parentheses are relative to the reference. Outputs come from assumed structural equations; there are no confidence intervals or causal estimates yet.</p></section>';
  }

  function formatBoundsText(bounds, unit) {
    if (!bounds || (bounds.min === null && bounds.max === null)) return '';
    const suffix = unit ? ' ' + unit : '';
    const minText = bounds.min !== null && bounds.min !== undefined ? fmt(bounds.min) : '−∞';
    const maxText = bounds.max !== null && bounds.max !== undefined ? fmt(bounds.max) : '+∞';
    return 'Bounds: [' + minText + ', ' + maxText + ']' + suffix;
  }

  function renderAttributionSection() {
    const targetSel = $('attribution-target');
    const contentEl = $('attribution-content');
    if (!contentEl) return;
    const pool = syncAttributionTarget();
    if (targetSel) {
      targetSel.innerHTML = pool
        .map(
          n =>
            '<option value="' +
            esc(n.id) +
            '"' +
            (n.id === attributionTargetId ? ' selected' : '') +
            '>' +
            esc(n.name) +
            '</option>'
        )
        .join('');
      if (attributionTargetId) targetSel.value = attributionTargetId;
    }
    if (!A || !UI || !attributionTargetId) {
      contentEl.innerHTML = '<p class="wf-empty">No attribution breakdown available.</p>';
      return;
    }
    const active = activeScenario();
    if (!active) {
      contentEl.innerHTML = '<p class="wf-empty">Select a scenario to inspect path contributions.</p>';
      return;
    }
    try {
      const detail = A.evaluateDetailed(model, getOverrides(active));
      const outcome = model.nodes.find(n => n.role === 'outcome');
      const objective = model.nodes.find(n => n.role === 'objective');
      const conflict = outcome && objective
        ? A.explainSignConflict(detail, null, outcome.id, objective.id)
        : null;
      contentEl.innerHTML = UI.renderAttributionWaterfall(
        detail,
        conflict,
        model,
        attributionTargetId,
        active.name
      );
    } catch (err) {
      contentEl.innerHTML =
        '<div class="error" role="alert">Could not compute attribution: ' +
        esc(err?.message || String(err)) +
        '</div>';
    }
  }

  function renderSensitivityCustomList() {
    const listEl = $('sens-custom-list');
    if (!listEl) return;
    if (sensitivityState.customTargets.length === 0) {
      listEl.innerHTML = '';
      return;
    }
    listEl.innerHTML = sensitivityState.customTargets
      .map((spec, idx) => {
        const label = getParamLabel(spec);
        const r = Array.isArray(spec.range)
          ? '[' + spec.range[0] + ', ' + spec.range[1] + ']'
          : 'invalid';
        return (
          '<span class="sens-custom-chip">' +
          '<span>' + esc(label) + ' <span class="mono">' + esc(r) + '</span></span>' +
          '<button type="button" data-remove-custom-idx="' + idx + '" aria-label="Remove custom range for ' + esc(label) + '">×</button>' +
          '</span>'
        );
      })
      .join('');
    listEl.querySelectorAll('[data-remove-custom-idx]').forEach(btn => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.removeCustomIdx);
        if (Number.isInteger(idx) && idx >= 0 && idx < sensitivityState.customTargets.length) {
          sensitivityState.customTargets.splice(idx, 1);
          markSensitivityStale();
          renderSensitivityCustomList();
          renderSensitivityContent();
        }
      };
    });
  }

  function renderSensitivityContent() {
    const contentEl = $('sensitivity-content');
    if (!contentEl) return;
    if (!UI || typeof UI.renderSensitivityPanel !== 'function') {
      contentEl.innerHTML = '<p class="sens-empty">Sensitivity module unavailable.</p>';
      return;
    }
    const modelTargets = UI.buildDefaultSensitivityTargets(model);
    const active = activeScenario();
    const scenarioName = sensitivityState.result
      ? (scenario(sensitivityState.scenarioId)?.name || active?.name || '')
      : (active?.name || '');
    contentEl.innerHTML = UI.renderSensitivityPanel(sensitivityState.result, model, {
      stale: sensitivityState.stale,
      sourceLabel: sensitivityState.sourceLabel,
      scenarioName,
      hasModelBounds: modelTargets.length > 0,
    });
  }

  function renderSensitivitySection() {
    const targetSel = $('sens-target');
    const modeSel = $('sens-mode');
    const stepsSel = $('sens-steps');
    const paramSel = $('sens-custom-param');
    const pool = syncSensitivityTarget();

    if (targetSel) {
      targetSel.innerHTML = pool
        .map(
          n =>
            '<option value="' +
            esc(n.id) +
            '"' +
            (n.id === sensitivityState.targetId ? ' selected' : '') +
            '>' +
            esc(n.name) +
            '</option>'
        )
        .join('');
      if (sensitivityState.targetId) targetSel.value = sensitivityState.targetId;
    }
    if (modeSel) modeSel.value = sensitivityState.mode;
    if (stepsSel) stepsSel.value = String(sensitivityState.steps);

    if (paramSel) {
      const prevVal = paramSel.value;
      const options = [];
      for (const e of model.edges) {
        const src = node(e.from);
        const dst = node(e.to);
        const pair = (src?.name || e.from) + ' → ' + (dst?.name || e.to);
        options.push(
          '<option value="' +
            esc('edge_coefficient::' + e.id) +
            '">' +
            esc(pair + ' (coefficient, current ' + fmt(e.coefficient) + ')') +
            '</option>'
        );
        if (e.transform === 'log') {
          const sc = getEdgeScale(e) ?? DEFAULT_LOG_SCALE;
          options.push(
            '<option value="' +
              esc('edge_scale::' + e.id) +
              '">' +
              esc(pair + ' (log scale, current ' + fmt(sc) + ')') +
              '</option>'
          );
        }
      }
      for (const n of model.nodes) {
        options.push(
          '<option value="' +
            esc('node_base::' + n.id) +
            '">' +
            esc(n.name + ' (base, current ' + fmt(n.base) + ')') +
            '</option>'
        );
      }
      paramSel.innerHTML = options.join('');
      if (prevVal && options.some(o => o.includes('value="' + esc(prevVal) + '"'))) {
        paramSel.value = prevVal;
      }
    }

    renderSensitivityCustomList();
    renderSensitivityContent();
  }

  function showSensCustomError(message) {
    const el = $('sens-custom-error');
    if (!el) return;
    const text = message ? String(message) : '';
    el.textContent = text;
    el.classList.toggle('hidden', !text);
  }

  function executeSensitivityRun(modeType) {
    showSensCustomError('');
    if (!A || !UI || typeof A.sensitivityAnalysis !== 'function') {
      showSensCustomError('Sensitivity engine unavailable.');
      return;
    }
    syncSensitivityTarget();
    const targetId = sensitivityState.targetId;
    if (!targetId) {
      showSensCustomError('Add a target variable before running sensitivity analysis.');
      return;
    }
    const active = activeScenario();
    const reference = refScenario();
    let targets = [];
    let sourceLabel = '';

    if (modeType === 'illustrative') {
      const ill = UI.buildIllustrativeSensitivityTargets(model);
      targets = [...ill.targets];
      sourceLabel = UI.ILLUSTRATIVE_DISCLOSURE;
      if (targets.length === 0) {
        showSensCustomError('No non-zero relationship coefficients available for exploratory ±25% ranges.');
        return;
      }
    } else {
      const modelTargets = UI.buildDefaultSensitivityTargets(model);
      const customTargets = sensitivityState.customTargets.slice();
      targets = [...modelTargets, ...customTargets];
      if (targets.length === 0) {
        showSensCustomError('No saved parameter bounds or custom ranges to sweep. Add a range above or run Exploratory ±25%.');
        toast('Add parameter bounds or use Exploratory ±25%.');
        return;
      }
      if (modelTargets.length > 0 && customTargets.length > 0) {
        sourceLabel = 'Saved model bounds + custom ranges';
      } else if (modelTargets.length > 0) {
        sourceLabel = 'Saved model bounds';
      } else {
        sourceLabel = 'Custom sweep ranges';
      }
    }

    try {
      const result = A.sensitivityAnalysis(model, getOverrides(active), targetId, {
        mode: sensitivityState.mode,
        steps: sensitivityState.steps,
        referenceInterventions: getOverrides(reference),
        targets,
      });
      sensitivityState.result = result;
      sensitivityState.stale = false;
      sensitivityState.sourceLabel = sourceLabel;
      sensitivityState.scenarioId = active?.id ?? null;
      renderSensitivityContent();
    } catch (err) {
      showSensCustomError(err?.message || String(err));
    }
  }

  function renderDiagnosticsSection() {
    const contentEl = $('diagnostics-content');
    if (!contentEl) return;
    const filterMap = [
      ['diag-filter-all', 'all'],
      ['diag-filter-issues', 'issues'],
      ['diag-filter-info', 'info'],
    ];
    for (const [id, key] of filterMap) {
      const btn = $(id);
      if (!btn) continue;
      const active = diagFilterSeverity === key;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (!G || !UI || typeof G.reviewModel !== 'function' || typeof UI.renderDiagnosticsPanel !== 'function') {
      contentEl.innerHTML = '<p class="diag-empty">Diagnostics module unavailable.</p>';
      return;
    }
    const review = G.reviewModel(model);
    contentEl.innerHTML = UI.renderDiagnosticsPanel(review, model, {
      filterSeverity: diagFilterSeverity,
    });
    contentEl.querySelectorAll('[data-diag-kind]').forEach(btn => {
      btn.onclick = () => {
        const kind = btn.dataset.diagKind;
        const id = btn.dataset.diagId;
        switchView('canvas');
        selectItem(kind, id);
        const match = Array.from(
          document.querySelectorAll(kind === 'edge' ? '.edge-hit' : '.node')
        ).find(el => (kind === 'edge' ? el.dataset.edge : el.dataset.node) === id);
        if (match) {
          match.scrollIntoView?.({ behavior: isReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
          restoreFocusElement(match);
        }
      };
    });
  }

  function renderBackdoorContent() {
    const contentEl = $('backdoor-content');
    if (!contentEl) return;
    if (!UI || typeof UI.renderBackdoorPanel !== 'function') {
      contentEl.innerHTML = '<p class="bd-empty">Backdoor analysis module unavailable.</p>';
      return;
    }
    contentEl.innerHTML = UI.renderBackdoorPanel(model, bdTreatmentId, bdOutcomeId, bdCustomAdjustIds);
  }

  function renderBackdoorSection() {
    const tSel = $('bd-treatment');
    const oSel = $('bd-outcome');
    const listEl = $('bd-adjust-list');
    syncBackdoorSelection();

    const buildOpts = selectedId =>
      model.nodes
        .map(
          n =>
            '<option value="' +
            esc(n.id) +
            '"' +
            (n.id === selectedId ? ' selected' : '') +
            '>' +
            esc(n.name) +
            (n.observed === false ? ' (latent)' : '') +
            '</option>'
        )
        .join('');

    if (tSel) {
      tSel.innerHTML = buildOpts(bdTreatmentId);
      if (bdTreatmentId) tSel.value = bdTreatmentId;
    }
    if (oSel) {
      oSel.innerHTML = buildOpts(bdOutcomeId);
      if (bdOutcomeId) oSel.value = bdOutcomeId;
    }
    if (listEl) {
      const candidates = model.nodes.filter(n => n.id !== bdTreatmentId && n.id !== bdOutcomeId);
      if (candidates.length === 0) {
        listEl.innerHTML = '<span class="bd-none">No candidate adjustment variables.</span>';
      } else {
        listEl.innerHTML = candidates
          .map(n => {
            const checked = bdCustomAdjustIds.includes(n.id);
            return (
              '<label class="bd-adjust-chip">' +
              '<input type="checkbox" data-bd-adjust="' + esc(n.id) + '"' + (checked ? ' checked' : '') + '>' +
              '<span>' + esc(n.name) + '</span>' +
              (n.observed === false ? '<span class="bd-latent-tag">(latent)</span>' : '') +
              '</label>'
            );
          })
          .join('');
        listEl.querySelectorAll('[data-bd-adjust]').forEach(cb => {
          cb.addEventListener('change', () => {
            const id = cb.dataset.bdAdjust;
            if (cb.checked) {
              if (!bdCustomAdjustIds.includes(id)) bdCustomAdjustIds.push(id);
            } else {
              bdCustomAdjustIds = bdCustomAdjustIds.filter(x => x !== id);
            }
            const clearBtn = $('bd-adjust-clear');
            if (clearBtn) clearBtn.disabled = bdCustomAdjustIds.length === 0;
            renderBackdoorContent();
            if (empiricalSession.modelSource === 'active') {
              empiricalSession.adjustmentSet = bdCustomAdjustIds.slice();
              renderEmpiricalSection();
            }
          });
        });
      }
    }
    const clearBtn = $('bd-adjust-clear');
    if (clearBtn) clearBtn.disabled = bdCustomAdjustIds.length === 0;
    renderBackdoorContent();
  }

  function renderEvidence() {
    renderDiagnosticsSection();
    renderBackdoorSection();
    renderEmpiricalSection();
    const el = $('evidence-list');
    if (!el) return;
    const digest = currentGraphDigest();
    const digestEl = $('evidence-digest');
    if (digestEl) {
      if (digest) {
        digestEl.textContent = 'Graph digest: ' + digest.slice(0, 12) + '…';
        digestEl.setAttribute('title', digest);
      } else {
        digestEl.textContent = '';
      }
    }

    el.innerHTML =
      '<div class="review-row"><h2>Evidence standard</h2><p>An acyclic graph checks structure, not causal identification. Provenance labels reflect user-entered metadata; structural edge parameters remain separate from empirical ATE estimates.</p></div>' +
      model.edges
        .map(e => {
          const src = node(e.from);
          const dst = node(e.to);
          const title = (src?.name || e.from) + ' → ' + (dst?.name || e.to);
          const prov = e.provenance && typeof e.provenance === 'object'
            ? e.provenance
            : defaultProvenance();
          const badge = getSourceBadge(prov.sourceType);
          const strengthText = 'Strength: ' + getStrengthLabel(prov.strength);
          const missingCitation = prov.sourceType !== 'assumption' && !String(prov.citation || '').trim();
          const citationHtml = prov.citation
            ? '<span>Citation: ' + esc(prov.citation) + '</span>'
            : missingCitation
              ? '<span class="evidence-warning">Missing citation</span>'
              : '';
          const scale = getEdgeScale(e);
          const responseDesc =
            e.transform === 'log'
              ? 'Response: log · coefficient ' +
                fmt(e.coefficient) +
                ' · scale ' +
                fmt(scale) +
                ' ' +
                (src?.unit || 'units') +
                ' (valid for change > −' +
                fmt(scale) +
                ')'
              : 'Response: linear · coefficient ' + fmt(e.coefficient);
          const boundsText = formatBoundsText(e.bounds, '');
          return (
            '<div class="review-row">' +
            '<div class="section-row"><h3>' +
            esc(title) +
            '</h3><span class="tag">' +
            esc(badge) +
            '</span></div>' +
            '<p>' +
            esc(e.note || 'No mechanism recorded.') +
            '</p>' +
            '<div class="evidence-meta"><span>' +
            esc(strengthText) +
            '</span>' +
            citationHtml +
            (boundsText ? '<span class="mono">' + esc(boundsText) + '</span>' : '') +
            '</div>' +
            (prov.rationale ? '<p>Rationale: ' + esc(prov.rationale) + '</p>' : '') +
            '<p class="mono">' +
            esc(responseDesc) +
            '</p>' +
            renderReceiptNotice(e.empiricalReceipt) +
            '<button type="button" class="soft-button" data-review="' +
            esc(e.id) +
            '" aria-label="Inspect relationship: ' +
            esc((src?.name || e.from) + ' to ' + (dst?.name || e.to)) +
            '">Inspect relationship</button>' +
            '</div>'
          );
        })
        .join('');

    el.querySelectorAll('[data-review]').forEach(btn => {
      btn.onclick = () => {
        switchView('canvas');
        selectItem('edge', btn.dataset.review);
      };
    });

    const varEl = $('evidence-variables');
    if (varEl) {
      varEl.innerHTML =
        '<h2 class="evidence-subheading">Variable provenance and observability</h2>' +
        model.nodes
          .map(n => {
            const prov = n.provenance && typeof n.provenance === 'object'
              ? n.provenance
              : defaultProvenance();
            const isObserved = n.observed !== false;
            const missingCitation = prov.sourceType !== 'assumption' && !String(prov.citation || '').trim();
            const citationHtml = prov.citation
              ? '<span>Citation: ' + esc(prov.citation) + '</span>'
              : missingCitation
                ? '<span class="evidence-warning">Missing citation</span>'
                : '';
            const boundsText = formatBoundsText(n.bounds, n.unit);
            return (
              '<div class="evidence-var-row">' +
              '<div class="section-row"><h3>' +
              esc(n.name) +
              '</h3><span class="tag">' +
              esc(isObserved ? 'Observed' : 'Latent (unobserved)') +
              '</span></div>' +
              '<div class="evidence-meta">' +
              '<span>Role: ' + esc(cap(safeRole(n.role))) + '</span>' +
              '<span>Source: ' + esc(getSourceBadge(prov.sourceType)) + '</span>' +
              '<span>Strength: ' + esc(getStrengthLabel(prov.strength)) + '</span>' +
              citationHtml +
              (boundsText ? '<span class="mono">' + esc(boundsText) + '</span>' : '') +
              '</div>' +
              (prov.rationale ? '<p>Rationale: ' + esc(prov.rationale) + '</p>' : '') +
              '<button type="button" class="soft-button" data-review-node="' +
              esc(n.id) +
              '" aria-label="Inspect variable: ' +
              esc(n.name) +
              '">Inspect variable</button>' +
              '</div>'
            );
          })
          .join('');

      varEl.querySelectorAll('[data-review-node]').forEach(btn => {
        btn.onclick = () => {
          switchView('canvas');
          selectItem('node', btn.dataset.reviewNode);
        };
      });
    }
  }

  /* =========================================================================
   * Phase 2B: Empirical Inference Workbench (#empirical-section)
   * ========================================================================= */

  function getEmpiricalModel() {
    if (empiricalSession.modelSource === 'demo' && empiricalSession.demoModel) {
      return empiricalSession.demoModel;
    }
    return model;
  }

  function syncEmpiricalState() {
    if (empiricalSession.modelSource === 'demo' && !empiricalSession.demoModel) {
      empiricalSession.modelSource = 'active';
    }
    const activeModel = getEmpiricalModel();
    const nodes = activeModel.nodes || [];
    if (nodes.length === 0) {
      empiricalSession.treatmentNodeId = '';
      empiricalSession.outcomeNodeId = '';
      empiricalSession.adjustmentSet = [];
    } else {
      if (!nodes.some(n => n.id === empiricalSession.treatmentNodeId)) {
        empiricalSession.treatmentNodeId =
          (empiricalSession.modelSource === 'active' && bdTreatmentId && nodes.some(n => n.id === bdTreatmentId)
            ? bdTreatmentId
            : null) ||
          nodes.find(n => n.role === 'intervention')?.id ||
          nodes[0].id;
      }
      if (
        !nodes.some(n => n.id === empiricalSession.outcomeNodeId) ||
        (nodes.length > 1 && empiricalSession.outcomeNodeId === empiricalSession.treatmentNodeId)
      ) {
        empiricalSession.outcomeNodeId =
          (empiricalSession.modelSource === 'active' &&
          bdOutcomeId &&
          bdOutcomeId !== empiricalSession.treatmentNodeId &&
          nodes.some(n => n.id === bdOutcomeId)
            ? bdOutcomeId
            : null) ||
          nodes.find(n => (n.role === 'objective' || n.role === 'outcome') && n.id !== empiricalSession.treatmentNodeId)?.id ||
          nodes.find(n => n.id !== empiricalSession.treatmentNodeId)?.id ||
          nodes[0].id;
      }
      empiricalSession.adjustmentSet = empiricalSession.adjustmentSet.filter(
        id => nodes.some(n => n.id === id) && id !== empiricalSession.treatmentNodeId && id !== empiricalSession.outcomeNodeId
      );
      if (!empiricalSession.outcomeUnit) {
        const oNode = nodes.find(n => n.id === empiricalSession.outcomeNodeId);
        if (oNode?.unit) empiricalSession.outcomeUnit = oNode.unit;
      }
    }

    if (empiricalSession.dataset) {
      const cols = empiricalSession.dataset.columns || [];
      const colSet = new Set(cols);
      if (!colSet.has(empiricalSession.treatmentCol)) {
        empiricalSession.treatmentCol = guessColumnName(cols, ['treatment', 'treat', 'arm', 't', empiricalSession.treatmentNodeId.toLowerCase()]);
      }
      if (!colSet.has(empiricalSession.outcomeCol)) {
        const used = new Set([empiricalSession.treatmentCol]);
        empiricalSession.outcomeCol = guessColumnName(cols, ['outcome', 'y', 'metric', empiricalSession.outcomeNodeId.toLowerCase()], used);
      }
      if (empiricalSession.unitIdCol && !colSet.has(empiricalSession.unitIdCol)) {
        empiricalSession.unitIdCol = '';
      }
      for (const k of Object.keys(empiricalSession.covColMap)) {
        if (empiricalSession.covColMap[k] && !colSet.has(empiricalSession.covColMap[k])) {
          delete empiricalSession.covColMap[k];
        }
      }
    }
  }

  function buildEmpiricalSpec() {
    syncEmpiricalState();
    const activeModel = getEmpiricalModel();
    const tNode = activeModel.nodes.find(n => n.id === empiricalSession.treatmentNodeId);
    const oNode = activeModel.nodes.find(n => n.id === empiricalSession.outcomeNodeId);
    const isRct = empiricalSession.strategy === 'randomized_experiment';
    const adjSet = isRct ? [] : empiricalSession.adjustmentSet.slice();
    const covariates = isRct
      ? []
      : adjSet
          .map(nid => {
            const col = empiricalSession.covColMap[nid] || '';
            if (!col) return null;
            const cn = activeModel.nodes.find(n => n.id === nid);
            return { nodeId: nid, column: col, unit: cn?.unit || '' };
          })
          .filter(Boolean);

    return {
      estimand: Est ? Est.SUPPORTED_ESTIMAND : 'ATE_BINARY_1_VS_0',
      strategy: empiricalSession.strategy,
      seType: isRct ? 'welch' : empiricalSession.seType,
      adjustmentSet: adjSet,
      computeDescriptiveContrast: true,
      designEvidence: isRct
        ? {
            explicitAssignmentConfirmed: Boolean(empiricalSession.explicitAssignmentConfirmed),
            randomizationProtocol: String(empiricalSession.randomizationProtocol || '').trim(),
          }
        : null,
      mapping: {
        treatment: {
          nodeId: empiricalSession.treatmentNodeId,
          column: empiricalSession.treatmentCol,
          treatedValue: empiricalSession.treatedVal,
          controlValue: empiricalSession.controlVal,
          unit: tNode?.unit || '',
        },
        outcome: {
          nodeId: empiricalSession.outcomeNodeId,
          column: empiricalSession.outcomeCol,
          unit: String(empiricalSession.outcomeUnit || oNode?.unit || '').trim(),
        },
        covariates,
        unitIdColumn: empiricalSession.unitIdCol || null,
        designStructure: 'independent_units',
        population: String(empiricalSession.population || '').trim(),
        period: String(empiricalSession.period || '').trim(),
      },
    };
  }

  function renderEmpiricalResultOnly() {
    const resEl = $('emp-result');
    if (!resEl || !DecUI) return;
    let staleInfo = { stale: false, reasons: [] };
    if (empiricalSession.result && Est) {
      if (!empiricalSession.dataset) {
        staleInfo = { stale: true, reasons: ['dataset_changed'] };
      } else {
        staleInfo = Est.isReceiptStale(
          empiricalSession.result,
          empiricalSession.dataset,
          getEmpiricalModel(),
          buildEmpiricalSpec()
        );
      }
    }
    resEl.innerHTML = DecUI.renderEmpiricalResult(empiricalSession.result, {
      stale: staleInfo.stale,
      staleReasons: staleInfo.reasons,
      model: getEmpiricalModel(),
    });
    syncLearningStaleState();
    const exportBtn = $('emp-export-receipt');
    if (exportBtn) {
      exportBtn.onclick = () => {
        if (!empiricalSession.result || !Est) return;
        const sanitized = Est.sanitizeReceiptForExport(empiricalSession.result);
        downloadJsonObject(sanitized, 'counterfactual-empirical-receipt.json');
        toast('Sanitized empirical receipt exported');
      };
    }
  }

  function renderEmpiricalSection() {
    const profileEl = $('emp-profile');
    const controlsEl = $('emp-controls');
    const errEl = $('emp-error');
    if (!profileEl) return;

    syncEmpiricalState();

    if (errEl) {
      errEl.textContent = empiricalSession.parseError || '';
      errEl.classList.toggle('hidden', !empiricalSession.parseError);
    }

    const srcSel = $('emp-model-source');
    if (srcSel) {
      srcSel.value = empiricalSession.modelSource;
    }

    if (DecUI) {
      profileEl.innerHTML = DecUI.renderDatasetProfile(empiricalSession.dataset, empiricalSession.profiles, {
        filename: empiricalSession.filename,
        isSyntheticDemo: empiricalSession.isSyntheticDemo,
      });
    }

    if (controlsEl) {
      controlsEl.classList.toggle('hidden', !empiricalSession.dataset);
    }

    if (empiricalSession.dataset) {
      const activeModel = getEmpiricalModel();
      const cols = empiricalSession.dataset.columns || [];
      const buildNodeOpts = selectedId =>
        activeModel.nodes
          .map(
            n =>
              '<option value="' +
              esc(n.id) +
              '"' +
              (n.id === selectedId ? ' selected' : '') +
              '>' +
              esc(n.name) +
              (n.observed === false ? ' (latent)' : '') +
              '</option>'
          )
          .join('');
      const buildColOpts = (selectedCol, includeNone) =>
        (includeNone ? '<option value="">(None)</option>' : '') +
        cols
          .map(
            c =>
              '<option value="' +
              esc(c) +
              '"' +
              (c === selectedCol ? ' selected' : '') +
              '>' +
              esc(c) +
              '</option>'
          )
          .join('');

      const stratSel = $('emp-strategy');
      if (stratSel) stratSel.value = empiricalSession.strategy;
      const seSel = $('emp-se-type');
      if (seSel) seSel.value = empiricalSession.seType;

      const tNodeSel = $('emp-treatment-node');
      if (tNodeSel) {
        tNodeSel.innerHTML = buildNodeOpts(empiricalSession.treatmentNodeId);
        tNodeSel.value = empiricalSession.treatmentNodeId;
      }
      const tColSel = $('emp-treatment-col');
      if (tColSel) {
        tColSel.innerHTML = buildColOpts(empiricalSession.treatmentCol, false);
        tColSel.value = empiricalSession.treatmentCol;
      }
      if ($('emp-treated-val')) $('emp-treated-val').value = empiricalSession.treatedVal;
      if ($('emp-control-val')) $('emp-control-val').value = empiricalSession.controlVal;

      const oNodeSel = $('emp-outcome-node');
      if (oNodeSel) {
        oNodeSel.innerHTML = buildNodeOpts(empiricalSession.outcomeNodeId);
        oNodeSel.value = empiricalSession.outcomeNodeId;
      }
      const oColSel = $('emp-outcome-col');
      if (oColSel) {
        oColSel.innerHTML = buildColOpts(empiricalSession.outcomeCol, false);
        oColSel.value = empiricalSession.outcomeCol;
      }
      if ($('emp-outcome-unit')) $('emp-outcome-unit').value = empiricalSession.outcomeUnit;

      const unitColSel = $('emp-unit-id-col');
      if (unitColSel) {
        unitColSel.innerHTML = buildColOpts(empiricalSession.unitIdCol, true);
        unitColSel.value = empiricalSession.unitIdCol;
      }
      if ($('emp-population')) $('emp-population').value = empiricalSession.population;
      if ($('emp-period')) $('emp-period').value = empiricalSession.period;

      const isRct = empiricalSession.strategy === 'randomized_experiment';
      $('emp-se-wrap')?.classList.toggle('hidden', isRct);
      $('emp-rct-evidence')?.classList.toggle('hidden', !isRct);
      $('emp-adj-container')?.classList.toggle('hidden', isRct);

      if ($('emp-explicit-assignment')) {
        $('emp-explicit-assignment').checked = Boolean(empiricalSession.explicitAssignmentConfirmed);
      }
      if ($('emp-protocol')) {
        $('emp-protocol').value = empiricalSession.randomizationProtocol;
      }

      const adjContainer = $('emp-adj-container');
      if (adjContainer && !isRct) {
        const candidates = activeModel.nodes.filter(
          n => n.id !== empiricalSession.treatmentNodeId && n.id !== empiricalSession.outcomeNodeId
        );
        if (candidates.length === 0) {
          adjContainer.innerHTML = '<h3>Adjustment covariates</h3><p class="dec-muted">No candidate covariates in the selected graph.</p>';
        } else {
          adjContainer.innerHTML =
            '<h3>Adjustment set &amp; covariate column mapping</h3>' +
            '<div class="emp-adj-list">' +
            candidates
              .map(n => {
                const checked = empiricalSession.adjustmentSet.includes(n.id);
                const mappedCol = empiricalSession.covColMap[n.id] || '';
                return (
                  '<div class="emp-adj-row">' +
                  '<label class="checkbox-field">' +
                  '<input type="checkbox" data-emp-adj="' +
                  esc(n.id) +
                  '"' +
                  (checked ? ' checked' : '') +
                  '>' +
                  '<span>' +
                  esc(n.name) +
                  (n.observed === false ? ' (latent)' : '') +
                  '</span></label>' +
                  '<select data-emp-cov-col="' +
                  esc(n.id) +
                  '" aria-label="Dataset column for ' +
                  esc(n.name) +
                  '">' +
                  buildColOpts(mappedCol, true) +
                  '</select>' +
                  '</div>'
                );
              })
              .join('') +
            '</div>';

          adjContainer.querySelectorAll('[data-emp-adj]').forEach(cb => {
            cb.addEventListener('change', () => {
              const nid = cb.dataset.empAdj;
              if (cb.checked) {
                if (!empiricalSession.adjustmentSet.includes(nid)) empiricalSession.adjustmentSet.push(nid);
                if (!empiricalSession.covColMap[nid]) {
                  const used = new Set([empiricalSession.treatmentCol, empiricalSession.outcomeCol, empiricalSession.unitIdCol]);
                  const exact = cols.find(c => c.toLowerCase() === nid.toLowerCase() && !used.has(c));
                  if (exact) {
                    empiricalSession.covColMap[nid] = exact;
                    const sel = Array.from(adjContainer.querySelectorAll('[data-emp-cov-col]')).find(
                      s => s.dataset.empCovCol === nid
                    );
                    if (sel) sel.value = exact;
                  }
                }
              } else {
                empiricalSession.adjustmentSet = empiricalSession.adjustmentSet.filter(x => x !== nid);
              }
              renderEmpiricalResultOnly();
            });
          });

          adjContainer.querySelectorAll('[data-emp-cov-col]').forEach(sel => {
            sel.addEventListener('change', () => {
              empiricalSession.covColMap[sel.dataset.empCovCol] = sel.value;
              renderEmpiricalResultOnly();
            });
          });
        }
      }
    }

    renderEmpiricalResultOnly();
  }

  function loadEmpiricalUserDataset(text, label) {
    try {
      const { dataset, profiles } = parseLocalDatasetText(text, label);
      const cols = dataset.columns || [];
      empiricalSession.dataset = dataset;
      empiricalSession.profiles = profiles;
      empiricalSession.filename = label || 'Pasted dataset';
      empiricalSession.isSyntheticDemo = false;
      empiricalSession.demoModel = null;
      empiricalSession.modelSource = 'active';
      empiricalSession.parseError = '';
      empiricalSession.result = null;

      syncBackdoorSelection();
      empiricalSession.treatmentNodeId = bdTreatmentId || model.nodes[0]?.id || '';
      empiricalSession.outcomeNodeId = bdOutcomeId || model.nodes[model.nodes.length - 1]?.id || '';
      empiricalSession.adjustmentSet = bdCustomAdjustIds.slice();
      const oNode = node(empiricalSession.outcomeNodeId);
      empiricalSession.outcomeUnit = oNode?.unit || '';

      const used = new Set();
      const unitGuess = cols.find(c => /^(unit_?id|id|subject_?id|store_?id)$/i.test(c)) || '';
      empiricalSession.unitIdCol = unitGuess;
      if (unitGuess) used.add(unitGuess);

      empiricalSession.treatmentCol = guessColumnName(cols, ['treatment', 'treat', 'arm', 't', empiricalSession.treatmentNodeId.toLowerCase()], used);
      if (empiricalSession.treatmentCol) used.add(empiricalSession.treatmentCol);

      empiricalSession.outcomeCol = guessColumnName(cols, ['outcome', 'y', 'metric', empiricalSession.outcomeNodeId.toLowerCase()], used);
      if (empiricalSession.outcomeCol) used.add(empiricalSession.outcomeCol);

      empiricalSession.treatedVal = '1';
      empiricalSession.controlVal = '0';
      empiricalSession.covColMap = {};
      for (const n of model.nodes) {
        if (n.id === empiricalSession.treatmentNodeId || n.id === empiricalSession.outcomeNodeId) continue;
        const match = cols.find(c => !used.has(c) && (c.toLowerCase() === n.id.toLowerCase() || c.toLowerCase() === n.name.toLowerCase()));
        if (match) empiricalSession.covColMap[n.id] = match;
      }

      renderEmpiricalSection();
      toast('Loaded local dataset into session memory');
    } catch (err) {
      empiricalSession.parseError = err?.message || String(err);
      renderEmpiricalSection();
      toast(empiricalSession.parseError);
    }
  }

  /* =========================================================================
   * Phase 4A: Multi-Variable Decision Optimizer (#optimizer-section)
   * ========================================================================= */

  function syncOptimizerState() {
    const objPool = model.nodes.filter(n => ['mediator', 'outcome', 'objective'].includes(n.role));
    const pool = objPool.length > 0 ? objPool : model.nodes;
    if (!optimizerSession.objectiveNodeId || !model.nodes.some(n => n.id === optimizerSession.objectiveNodeId)) {
      optimizerSession.objectiveNodeId =
        pool.find(n => n.id === 'profit')?.id ||
        pool.find(n => n.role === 'objective')?.id ||
        pool.find(n => n.role === 'outcome')?.id ||
        pool[pool.length - 1]?.id ||
        null;
    }

    if (!model.scenarios.some(s => s.id === optimizerSession.referenceScenarioId)) {
      optimizerSession.referenceScenarioId = refScenario()?.id || model.scenarios[0]?.id || 'reference';
    }

    const interventions = model.nodes.filter(n => n.role === 'intervention');
    const validIds = new Set(interventions.map(n => n.id));
    for (const k of Object.keys(optimizerSession.varConfigs)) {
      if (!validIds.has(k)) delete optimizerSession.varConfigs[k];
    }
    for (const n of interventions) {
      if (!optimizerSession.varConfigs[n.id]) {
        if (n.id === 'ads') {
          optimizerSession.varConfigs[n.id] = { enabled: true, valuesText: '0, 5, 10', min: '', max: '', step: '' };
        } else if (n.id === 'distribution') {
          optimizerSession.varConfigs[n.id] = { enabled: true, valuesText: '65, 75', min: '', max: '', step: '' };
        } else {
          optimizerSession.varConfigs[n.id] = { enabled: false, valuesText: String(n.base), min: '', max: '', step: '' };
        }
      }
    }

    optimizerSession.constraints = optimizerSession.constraints.filter(c => {
      if (c.type === 'budget_sum') {
        return Array.isArray(c.nodeIds) && c.nodeIds.length > 0 && c.nodeIds.every(id => Boolean(node(id)));
      }
      return Boolean(node(c.nodeId));
    });
    if (!optimizerSession.budgetDraft) {
      optimizerSession.budgetDraft = { nodeIds: [], useWeights: false, weights: {}, unit: '', min: '', max: '' };
    }
    optimizerSession.budgetDraft.nodeIds = optimizerSession.budgetDraft.nodeIds.filter(id => Boolean(node(id)));
  }

  function getOptimizerFixedOverrides() {
    const fixed = {};
    const active = activeScenario();
    if (!active || isRefScenario(active)) return fixed;
    for (const [nid, ov] of Object.entries(active.overrides || {})) {
      const n = node(nid);
      if (n && n.role === 'context' && ov && Number.isFinite(ov.value)) {
        fixed[nid] = { mode: 'do', value: ov.value };
      }
    }
    return fixed;
  }

  function buildOptimizerConfig() {
    syncOptimizerState();
    const interventions = model.nodes.filter(n => n.role === 'intervention');
    const decisionVariables = [];
    for (const n of interventions) {
      const cfg = optimizerSession.varConfigs[n.id];
      if (!cfg || !cfg.enabled) continue;
      const rawText = String(cfg.valuesText ?? '').trim();
      if (rawText !== '') {
        const parts = rawText.split(',').map(s => s.trim()).filter(Boolean);
        if (parts.length === 0) {
          return { ok: false, error: 'Enter at least one finite value for "' + n.name + '".' };
        }
        const vals = [];
        for (const p of parts) {
          const num = Number(p);
          if (!Number.isFinite(num)) {
            return { ok: false, error: 'Non-numeric candidate value "' + p + '" for "' + n.name + '".' };
          }
          vals.push(num);
        }
        decisionVariables.push({ nodeId: n.id, values: vals });
      } else {
        const min = cfg.min === '' ? NaN : Number(cfg.min);
        const max = cfg.max === '' ? NaN : Number(cfg.max);
        const step = cfg.step === '' ? NaN : Number(cfg.step);
        decisionVariables.push({ nodeId: n.id, min, max, step });
      }
    }

    const maxCombos = Number(optimizerSession.maxCombinations);
    return {
      ok: true,
      config: {
        objectiveNodeId: optimizerSession.objectiveNodeId,
        direction: optimizerSession.direction,
        referenceScenarioId: optimizerSession.referenceScenarioId,
        maxCombinations: Number.isInteger(maxCombos) && maxCombos >= 1 ? maxCombos : 5000,
        decisionVariables,
        fixedOverrides: getOptimizerFixedOverrides(),
        constraints: optimizerSession.constraints.map(c => {
          if (c.type === 'budget_sum') {
            const out = {
              type: 'budget_sum',
              nodeIds: c.nodeIds.slice(),
            };
            if (c.min !== null && c.min !== undefined) out.min = c.min;
            if (c.max !== null && c.max !== undefined) out.max = c.max;
            if (c.weights) out.weights = { ...c.weights };
            if (c.unit) out.unit = c.unit;
            if (c.label) out.label = c.label;
            return out;
          }
          return {
            type: 'variable_bound',
            nodeId: c.nodeId,
            op: c.op,
            value: c.value,
          };
        }),
      },
    };
  }

  function updateOptimizerGridSummary() {
    const summaryEl = $('opt-grid-summary');
    if (!summaryEl || !Opt) return;
    const built = buildOptimizerConfig();
    if (!built.ok) {
      summaryEl.textContent = built.error;
      return;
    }
    const grid = Opt.expandCandidateGrid(model, built.config.decisionVariables, built.config.maxCombinations);
    if (!grid.ok) {
      summaryEl.textContent = grid.code === 'COMBINATION_CAP_EXCEEDED'
        ? 'Grid exceeds cap (' + built.config.maxCombinations + ' max)'
        : grid.error;
      return;
    }
    summaryEl.textContent =
      grid.totalCombinations.toLocaleString('en-IN') +
      ' of ' +
      grid.maxCombinations.toLocaleString('en-IN') +
      ' max combinations';
  }

  function buildBudgetSumCandidateFromDraft() {
    const draft = optimizerSession.budgetDraft || { nodeIds: [], useWeights: false, weights: {}, unit: '', min: '', max: '' };
    const nodeIds = Array.isArray(draft.nodeIds) ? draft.nodeIds.slice() : [];
    const rawMin = String($('opt-budget-min')?.value ?? draft.min ?? '').trim();
    const rawMax = String($('opt-budget-max')?.value ?? draft.max ?? '').trim();
    const candidate = {
      type: 'budget_sum',
      nodeIds,
    };
    if (rawMin !== '') candidate.min = Number(rawMin);
    if (rawMax !== '') candidate.max = Number(rawMax);
    if (draft.useWeights) {
      const weights = {};
      const terms = [];
      for (const nid of nodeIds) {
        const rawW = String(draft.weights?.[nid] ?? '').trim();
        const numW = rawW === '' ? NaN : Number(rawW);
        weights[nid] = numW;
        const nName = node(nid)?.name || nid;
        terms.push((rawW || '?') + ' * ' + nName);
      }
      candidate.weights = weights;
      const targetUnit = String($('opt-budget-unit')?.value ?? draft.unit ?? '').trim();
      if (targetUnit !== '') candidate.unit = targetUnit;
      const boundParts = [];
      if (rawMin !== '') boundParts.push('>= ' + rawMin);
      if (rawMax !== '') boundParts.push('<= ' + rawMax);
      if (terms.length > 0 && boundParts.length > 0) {
        candidate.label = terms.join(' + ') + ' ' + boundParts.join(' & ') + (targetUnit ? ' ' + targetUnit : '');
      }
    }
    return candidate;
  }

  function formatBudgetExpressionPreview() {
    const draft = optimizerSession.budgetDraft || { nodeIds: [], useWeights: false, weights: {}, unit: '' };
    const ids = draft.nodeIds || [];
    if (ids.length === 0) return 'Select two or more variables to build a combined sum.';
    const terms = ids.map(nid => {
      const n = node(nid);
      const name = n?.name || nid;
      if (draft.useWeights) {
        const wRaw = String(draft.weights?.[nid] ?? '1').trim();
        return (wRaw || '?') + ' * ' + name;
      }
      return name;
    });
    const rawMin = String($('opt-budget-min')?.value ?? '').trim();
    const rawMax = String($('opt-budget-max')?.value ?? '').trim();
    const unitSet = new Set(ids.map(nid => String(node(nid)?.unit || '').trim()));
    const unitText = draft.useWeights
      ? String($('opt-budget-unit')?.value ?? draft.unit ?? '').trim()
      : unitSet.size === 1
        ? [...unitSet][0]
        : '(unlike units: enable conversion weights)';
    const bounds = [];
    if (rawMin !== '') bounds.push('>= ' + rawMin);
    if (rawMax !== '') bounds.push('<= ' + rawMax);
    const expr = terms.join(' + ');
    return bounds.length > 0
      ? expr + ' ' + bounds.join(' and ') + (unitText ? ' ' + unitText : '')
      : expr + (unitText ? ' (' + unitText + ')' : '');
  }

  function renderBudgetDraftControls() {
    const varsWrap = $('opt-budget-vars');
    const weightsWrap = $('opt-budget-weights-wrap');
    const weightsList = $('opt-budget-weights-list');
    const useWeightsEl = $('opt-budget-use-weights');
    const unitEl = $('opt-budget-unit');
    const exprEl = $('opt-budget-expr');
    if (!varsWrap) return;

    const draft = optimizerSession.budgetDraft;
    varsWrap.innerHTML = model.nodes
      .map(n => {
        const checked = draft.nodeIds.includes(n.id);
        const u = String(n.unit || '').trim();
        return (
          '<label class="opt-budget-var-chip">' +
          '<input type="checkbox" data-opt-budget-var="' +
          esc(n.id) +
          '"' +
          (checked ? ' checked' : '') +
          '>' +
          '<span>' +
          esc(n.name) +
          '</span>' +
          (u ? '<span class="opt-budget-var-unit mono">(' + esc(u) + ')</span>' : '') +
          '</label>'
        );
      })
      .join('');

    varsWrap.querySelectorAll('[data-opt-budget-var]').forEach(cb => {
      cb.addEventListener('change', () => {
        const nid = cb.dataset.optBudgetVar;
        if (cb.checked) {
          if (!draft.nodeIds.includes(nid)) draft.nodeIds.push(nid);
          if (draft.weights[nid] === undefined) draft.weights[nid] = '1';
        } else {
          draft.nodeIds = draft.nodeIds.filter(id => id !== nid);
        }
        renderBudgetWeightsAndExpr();
      });
    });

    if (useWeightsEl) useWeightsEl.checked = Boolean(draft.useWeights);
    if (unitEl && document.activeElement !== unitEl) unitEl.value = draft.unit || '';
    renderBudgetWeightsAndExpr();
  }

  function renderBudgetWeightsAndExpr() {
    const draft = optimizerSession.budgetDraft;
    const weightsWrap = $('opt-budget-weights-wrap');
    const weightsList = $('opt-budget-weights-list');
    const exprEl = $('opt-budget-expr');
    if (weightsWrap) weightsWrap.classList.toggle('hidden', !draft.useWeights);
    if (weightsList && draft.useWeights) {
      if (draft.nodeIds.length === 0) {
        weightsList.innerHTML = '<span class="opt-hint">Select variables above to assign conversion weights.</span>';
      } else {
        weightsList.innerHTML = draft.nodeIds
          .map(nid => {
            const n = node(nid);
            const wVal = draft.weights[nid] !== undefined ? draft.weights[nid] : '1';
            return (
              '<label class="field">' +
              esc(n?.name || nid) +
              ' weight' +
              '<input type="number" step="any" data-opt-budget-weight="' +
              esc(nid) +
              '" value="' +
              esc(wVal) +
              '" aria-label="Conversion weight for ' +
              esc(n?.name || nid) +
              '"></label>'
            );
          })
          .join('');
        weightsList.querySelectorAll('[data-opt-budget-weight]').forEach(inp => {
          const onW = () => {
            draft.weights[inp.dataset.optBudgetWeight] = inp.value;
            if (exprEl) exprEl.textContent = formatBudgetExpressionPreview();
          };
          inp.addEventListener('input', onW);
          inp.addEventListener('change', onW);
        });
      }
    }
    if (exprEl) exprEl.textContent = formatBudgetExpressionPreview();
  }

  function renderOptimizerResultOnly() {
    updateOptimizerGridSummary();
    const resEl = $('opt-result');
    if (!resEl || !DecUI) return;
    let isStale = false;
    if (optimizerSession.result && Opt) {
      const built = buildOptimizerConfig();
      isStale = !built.ok || Opt.isResultStale(model, built.config, optimizerSession.result);
    }
    resEl.innerHTML = DecUI.renderOptimizerResult(optimizerSession.result, model, { stale: isStale });
    syncLearningStaleState();

    const createBtn = $('opt-create-scenario');
    if (createBtn) {
      createBtn.disabled = isStale;
      createBtn.onclick = () => {
        if (!optimizerSession.result || !optimizerSession.result.feasible || !Opt) return;
        const current = buildOptimizerConfig();
        if (!current.ok || Opt.isResultStale(model, current.config, optimizerSession.result)) {
          renderOptimizerResultOnly();
          toast('Optimization result is stale. Re-run optimization before creating a scenario.');
          return;
        }
        const objNode = node(optimizerSession.result.objectiveNodeId);
        const label = 'Optimized ' + (objNode?.name || 'recommendation');
        try {
          const newScen = Opt.buildScenarioFromRecommendation(model, optimizerSession.result, label);
          const res = commit(
            () => {
              model.scenarios.push(newScen);
              activeScenarioId = newScen.id;
            },
            'Create optimized scenario',
            { suppressInspectorError: true }
          );
          if (res.ok) {
            toast('Scenario created: ' + newScen.name);
          }
        } catch (err) {
          toast(err?.message || String(err));
        }
      };
    }
  }

  function renderOptimizerSection() {
    const objSel = $('opt-objective');
    const dirSel = $('opt-direction');
    const refSel = $('opt-reference');
    const maxInput = $('opt-max-combos');
    const varsEl = $('opt-vars-list');
    const fixedEl = $('opt-fixed-summary');
    const cNodeSel = $('opt-constraint-node');
    const cErrEl = $('opt-constraint-error');
    const cListEl = $('opt-constraints-list');
    if (!varsEl) return;

    syncOptimizerState();

    if (objSel) {
      objSel.innerHTML = model.nodes
        .map(
          n =>
            '<option value="' +
            esc(n.id) +
            '"' +
            (n.id === optimizerSession.objectiveNodeId ? ' selected' : '') +
            '>' +
            esc(n.name) +
            '</option>'
        )
        .join('');
      if (optimizerSession.objectiveNodeId) objSel.value = optimizerSession.objectiveNodeId;
    }
    if (dirSel) dirSel.value = optimizerSession.direction;
    if (refSel) {
      refSel.innerHTML = model.scenarios
        .map(
          s =>
            '<option value="' +
            esc(s.id) +
            '"' +
            (s.id === optimizerSession.referenceScenarioId ? ' selected' : '') +
            '>' +
            esc(s.name) +
            '</option>'
        )
        .join('');
      refSel.value = optimizerSession.referenceScenarioId;
    }
    if (maxInput) maxInput.value = String(optimizerSession.maxCombinations);

    const interventions = model.nodes.filter(n => n.role === 'intervention');
    if (interventions.length === 0) {
      varsEl.innerHTML = '<p class="dec-empty">Add at least one intervention variable to run optimization.</p>';
    } else {
      varsEl.innerHTML = interventions
        .map(n => {
          const cfg = optimizerSession.varConfigs[n.id];
          return (
            '<div class="opt-var-row">' +
            '<div class="opt-var-head">' +
            '<label class="checkbox-field">' +
            '<input type="checkbox" data-opt-var="' +
            esc(n.id) +
            '"' +
            (cfg.enabled ? ' checked' : '') +
            '>' +
            '<span>' +
            esc(n.name) +
            '</span></label>' +
            '<span class="opt-var-unit mono">Ref: ' +
            esc(formatValue(n.base, n.unit)) +
            '</span>' +
            '</div>' +
            '<div class="opt-var-inputs">' +
            '<label class="field">Discrete values<input type="text" class="mono" data-opt-values="' +
            esc(n.id) +
            '" value="' +
            esc(cfg.valuesText) +
            '" placeholder="e.g. 0, 5, 10"></label>' +
            '<label class="field">Min<input type="number" step="any" data-opt-min="' +
            esc(n.id) +
            '" value="' +
            esc(cfg.min) +
            '" placeholder="Min"></label>' +
            '<label class="field">Max<input type="number" step="any" data-opt-max="' +
            esc(n.id) +
            '" value="' +
            esc(cfg.max) +
            '" placeholder="Max"></label>' +
            '<label class="field">Step<input type="number" step="any" data-opt-step="' +
            esc(n.id) +
            '" value="' +
            esc(cfg.step) +
            '" placeholder="Step"></label>' +
            '</div>' +
            '</div>'
          );
        })
        .join('');

      varsEl.querySelectorAll('[data-opt-var]').forEach(cb => {
        cb.addEventListener('change', () => {
          const nid = cb.dataset.optVar;
          if (optimizerSession.varConfigs[nid]) {
            optimizerSession.varConfigs[nid].enabled = Boolean(cb.checked);
            renderOptimizerResultOnly();
          }
        });
      });
      varsEl.querySelectorAll('[data-opt-values]').forEach(inp => {
        const update = () => {
          const nid = inp.dataset.optValues;
          if (optimizerSession.varConfigs[nid]) {
            optimizerSession.varConfigs[nid].valuesText = inp.value;
            renderOptimizerResultOnly();
          }
        };
        inp.addEventListener('change', update);
        inp.addEventListener('input', update);
      });
      for (const [attr, prop] of [
        ['data-opt-min', 'min'],
        ['data-opt-max', 'max'],
        ['data-opt-step', 'step'],
      ]) {
        varsEl.querySelectorAll('[' + attr + ']').forEach(inp => {
          const update = () => {
            const nid = inp.getAttribute(attr);
            if (optimizerSession.varConfigs[nid]) {
              optimizerSession.varConfigs[nid][prop] = inp.value;
              renderOptimizerResultOnly();
            }
          };
          inp.addEventListener('change', update);
          inp.addEventListener('input', update);
        });
      }
    }

    if (fixedEl) {
      const fixed = getOptimizerFixedOverrides();
      const entries = Object.entries(fixed);
      const contextNames = model.nodes.filter(n => n.role === 'context').map(n => n.name);
      if (entries.length > 0) {
        const list = entries
          .map(([nid, ov]) => {
            const n = node(nid);
            return esc(n?.name || nid) + ' = <span class="mono">' + esc(formatValue(ov.value, n?.unit)) + '</span>';
          })
          .join(', ');
        fixedEl.innerHTML =
          '<strong>Fixed background context:</strong> ' +
          list +
          '. Context variables stay fixed and are not optimized.';
      } else {
        const ctxNote = contextNames.length > 0 ? ' (' + esc(contextNames.join(', ')) + ')' : '';
        fixedEl.innerHTML =
          '<strong>Fixed background context:</strong> Reference baseline' +
          ctxNote +
          '. Context variables stay fixed and are not optimized.';
      }
    }

    if (cNodeSel) {
      const prevC = cNodeSel.value;
      cNodeSel.innerHTML = model.nodes
        .map(n => '<option value="' + esc(n.id) + '">' + esc(n.name) + (n.unit ? ' (' + esc(n.unit) + ')' : '') + '</option>')
        .join('');
      if (prevC && model.nodes.some(n => n.id === prevC)) {
        cNodeSel.value = prevC;
      } else if (model.nodes.some(n => n.id === 'revenue')) {
        cNodeSel.value = 'revenue';
      }
    }

    renderBudgetDraftControls();

    if (cErrEl) {
      cErrEl.textContent = optimizerSession.constraintError || '';
      cErrEl.classList.toggle('hidden', !optimizerSession.constraintError);
    }

    if (cListEl) {
      if (optimizerSession.constraints.length === 0) {
        cListEl.innerHTML = '';
      } else {
        cListEl.innerHTML = optimizerSession.constraints
          .map((c, idx) => {
            let label = c.label || '';
            if (!label) {
              if (c.type === 'budget_sum') {
                const names = (c.nodeIds || []).map(id => node(id)?.name || id).join(' + ');
                const bParts = [];
                if (c.min !== null && c.min !== undefined) bParts.push('>= ' + c.min);
                if (c.max !== null && c.max !== undefined) bParts.push('<= ' + c.max);
                label = 'Sum(' + names + ') ' + bParts.join(' & ') + (c.unit ? ' ' + c.unit : '');
              } else {
                const n = node(c.nodeId);
                label = (n?.name || c.nodeId) + ' ' + c.op + ' ' + formatValue(c.value, n?.unit);
              }
            }
            return (
              '<span class="sens-custom-chip">' +
              '<span class="mono">' +
              esc(label) +
              '</span>' +
              '<button type="button" data-opt-remove-constraint="' +
              idx +
              '" aria-label="Remove constraint ' +
              esc(label) +
              '">×</button>' +
              '</span>'
            );
          })
          .join('');
        cListEl.querySelectorAll('[data-opt-remove-constraint]').forEach(btn => {
          btn.onclick = () => {
            const idx = Number(btn.dataset.optRemoveConstraint);
            if (Number.isInteger(idx) && idx >= 0 && idx < optimizerSession.constraints.length) {
              optimizerSession.constraints.splice(idx, 1);
              renderOptimizerSection();
            }
          };
        });
      }
    }

    renderOptimizerResultOnly();
  }

  /* =========================================================================
   * Phase 4B: Experiment Design & Analysis Workbench (#view-experiments)
   * ========================================================================= */

  function splitCommaList(raw) {
    return String(raw ?? '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
  }

  function readExperimentPlanSpecFromDOM() {
    const rawDaily = $('exp-daily-units')?.value ?? '';
    const dailyNum = rawDaily.trim() === '' ? null : Number(rawDaily);
    const rawAttr = $('exp-attrition')?.value ?? '0';
    const attrNum = rawAttr.trim() === '' ? 0 : Number(rawAttr);
    const rawMde = $('exp-mde')?.value ?? '';
    const rawSd = $('exp-sd')?.value ?? '';
    const rawPow = $('exp-power')?.value ?? '';
    return {
      designType: 'two_arm_fixed_horizon',
      objective: String($('exp-objective')?.value ?? '').trim(),
      estimand: String($('exp-estimand')?.value ?? '').trim(),
      randomizationUnit: String($('exp-unit')?.value ?? '').trim(),
      eligibility: String($('exp-eligibility')?.value ?? '').trim() || null,
      window: String($('exp-window')?.value ?? '').trim() || null,
      primaryOutcome: String($('exp-primary-outcome')?.value ?? '').trim(),
      outcomeUnit: String($('exp-outcome-unit')?.value ?? '').trim(),
      treatmentLabel: String($('exp-treatment-label')?.value ?? '').trim(),
      controlLabel: String($('exp-control-label')?.value ?? '').trim(),
      alpha: 0.05,
      allocation: 0.5,
      mde: rawMde === '' ? NaN : Number(rawMde),
      baselineSd: rawSd === '' ? NaN : Number(rawSd),
      power: rawPow === '' ? NaN : Number(rawPow),
      attritionRate: attrNum,
      eligibleUnitsPerDay: dailyNum,
      guardrails: splitCommaList($('exp-guardrails')?.value),
      secondaryOutcomes: splitCommaList($('exp-secondary')?.value),
    };
  }

  function getExperimentMappingFromSession() {
    const m = experimentSession.mapping;
    return {
      unitIdColumn: m.unitIdColumn,
      assignmentColumn: m.assignmentColumn,
      treatedValue: m.treatedValue,
      controlValue: m.controlValue,
      outcomeColumn: m.outcomeColumn,
      complianceColumn: m.complianceColumn || null,
      secondaryOutcomeColumns: m.secondaryOutcomeColumn ? [m.secondaryOutcomeColumn] : [],
      designStructure: 'independent_units',
    };
  }

  function isExperimentPlanDraftStale() {
    return Boolean(
      experimentSession.planResult &&
        experimentSession.planResult.ok &&
        Exp &&
        Exp.isPlanStale(experimentSession.planResult, readExperimentPlanSpecFromDOM())
    );
  }

  function renderExperimentPlanResultOnly() {
    const el = $('exp-plan-result');
    if (!el || !DecUI) return;
    const stale = isExperimentPlanDraftStale();
    el.innerHTML = DecUI.renderExperimentPlan(experimentSession.planResult, { stale });
    syncLearningStaleState();
    const exportBtn = $('exp-export-plan');
    if (exportBtn) {
      exportBtn.disabled = stale;
      exportBtn.onclick = () => {
        if (!experimentSession.planResult?.ok || !Exp || isExperimentPlanDraftStale()) return;
        const summary = Exp.exportPlanSummary(experimentSession.planResult);
        downloadJsonObject(summary, 'counterfactual-experiment-plan.json');
        toast('Experiment plan summary exported');
      };
    }
  }

  function renderExperimentPreviewResultOnly() {
    const el = $('exp-preview-result');
    if (!el || !DecUI) return;
    el.innerHTML = DecUI.renderSyntheticAssignmentPreview(experimentSession.previewResult);
  }

  function renderExperimentAnalysisResultOnly() {
    const el = $('exp-analysis-result');
    if (!el || !DecUI) return;
    let stale = false;
    if (experimentSession.analysisResult && Exp) {
      stale = isExperimentPlanDraftStale() || Exp.isAnalysisStale(experimentSession.analysisResult, {
        dataset: experimentSession.dataset,
        planResult: experimentSession.planResult,
        mapping: getExperimentMappingFromSession(),
      });
    }
    el.innerHTML = DecUI.renderExperimentAnalysis(experimentSession.analysisResult, { stale });
    syncLearningStaleState();
    const exportBtn = $('exp-export-receipt');
    if (exportBtn) {
      exportBtn.disabled = stale;
      exportBtn.onclick = () => {
        if (!experimentSession.analysisResult || !Exp || isExperimentPlanDraftStale() ||
            Exp.isAnalysisStale(experimentSession.analysisResult, {
              dataset: experimentSession.dataset,
              planResult: experimentSession.planResult,
              mapping: getExperimentMappingFromSession(),
            })) return;
        const receipt = Exp.exportAnalysisReceipt(experimentSession.analysisResult);
        downloadJsonObject(receipt, 'counterfactual-experiment-receipt.json');
        toast('Sanitized experiment analysis receipt exported');
      };
    }
  }

  function renderExperiments() {
    const errEl = $('exp-data-error');
    const profileEl = $('exp-data-profile');
    const mapWrap = $('exp-mapping-controls');

    if (errEl) {
      errEl.textContent = experimentSession.dataError || '';
      errEl.classList.toggle('hidden', !experimentSession.dataError);
    }

    if (profileEl && DecUI) {
      profileEl.innerHTML = DecUI.renderDatasetProfile(experimentSession.dataset, experimentSession.profiles, {
        filename: experimentSession.filename,
        isSyntheticDemo: experimentSession.isSyntheticDemo,
      });
    }

    if (mapWrap) {
      mapWrap.classList.toggle('hidden', !experimentSession.dataset);
    }

    if (experimentSession.dataset) {
      const cols = experimentSession.dataset.columns || [];
      const colSet = new Set(cols);
      const m = experimentSession.mapping;
      if (!colSet.has(m.unitIdColumn)) {
        m.unitIdColumn = guessColumnName(cols, ['unit_id', 'unitid', 'id', 'store_id', 'user_id']);
      }
      if (!colSet.has(m.assignmentColumn)) {
        m.assignmentColumn = guessColumnName(cols, ['treatment', 'arm', 'assignment', 'assigned', 'group', 't'], new Set([m.unitIdColumn]));
      }
      if (!colSet.has(m.outcomeColumn)) {
        m.outcomeColumn = guessColumnName(cols, ['outcome', 'y', 'metric', 'revenue', 'value'], new Set([m.unitIdColumn, m.assignmentColumn]));
      }
      if (m.complianceColumn && !colSet.has(m.complianceColumn)) m.complianceColumn = '';
      if (m.secondaryOutcomeColumn && !colSet.has(m.secondaryOutcomeColumn)) m.secondaryOutcomeColumn = '';

      const buildColOpts = (selectedCol, includeNone) =>
        (includeNone ? '<option value="">(None)</option>' : '') +
        cols
          .map(
            c =>
              '<option value="' +
              esc(c) +
              '"' +
              (c === selectedCol ? ' selected' : '') +
              '>' +
              esc(c) +
              '</option>'
          )
          .join('');

      if ($('exp-col-unit')) {
        $('exp-col-unit').innerHTML = buildColOpts(m.unitIdColumn, false);
        $('exp-col-unit').value = m.unitIdColumn;
      }
      if ($('exp-col-arm')) {
        $('exp-col-arm').innerHTML = buildColOpts(m.assignmentColumn, false);
        $('exp-col-arm').value = m.assignmentColumn;
      }
      if ($('exp-val-treated')) $('exp-val-treated').value = m.treatedValue;
      if ($('exp-val-control')) $('exp-val-control').value = m.controlValue;
      if ($('exp-col-outcome')) {
        $('exp-col-outcome').innerHTML = buildColOpts(m.outcomeColumn, false);
        $('exp-col-outcome').value = m.outcomeColumn;
      }
      if ($('exp-col-compliance')) {
        $('exp-col-compliance').innerHTML = buildColOpts(m.complianceColumn, true);
        $('exp-col-compliance').value = m.complianceColumn;
      }
      if ($('exp-col-secondary')) {
        $('exp-col-secondary').innerHTML = buildColOpts(m.secondaryOutcomeColumn, true);
        $('exp-col-secondary').value = m.secondaryOutcomeColumn;
      }
    }

    renderExperimentPlanResultOnly();
    renderExperimentPreviewResultOnly();
    renderExperimentAnalysisResultOnly();
  }

  function loadExperimentDataset(text, label, isSyntheticDemo = false) {
    try {
      const { dataset, profiles } = parseLocalDatasetText(text, label);
      const cols = dataset.columns || [];
      experimentSession.dataset = dataset;
      experimentSession.profiles = profiles;
      experimentSession.filename = label || 'Pasted experiment dataset';
      experimentSession.isSyntheticDemo = isSyntheticDemo;
      experimentSession.dataError = '';
      experimentSession.analysisResult = null;

      const used = new Set();
      const unitCol = guessColumnName(cols, ['unit_id', 'unitid', 'id', 'store_id', 'user_id']);
      if (unitCol) used.add(unitCol);
      const armCol = guessColumnName(cols, ['treatment', 'arm', 'assignment', 'assigned', 'group', 't'], used);
      if (armCol) used.add(armCol);
      const outCol = guessColumnName(cols, ['outcome', 'y', 'metric', 'revenue', 'value'], used);
      if (outCol) used.add(outCol);
      const compCol = cols.find(c => !used.has(c) && /compl/i.test(c)) || '';

      experimentSession.mapping = {
        unitIdColumn: unitCol,
        assignmentColumn: armCol,
        treatedValue: '1',
        controlValue: '0',
        outcomeColumn: outCol,
        complianceColumn: compCol,
        secondaryOutcomeColumn: '',
      };

      renderExperiments();
      toast('Loaded experiment dataset into session memory');
    } catch (err) {
      experimentSession.dataError = err?.message || String(err);
      renderExperiments();
      toast(experimentSession.dataError);
    }
  }

  function renderAll() {
    renderGraph();
    renderInspector();
    if (view === 'scenario') renderScenarios();
    if (view === 'evidence') renderEvidence();
    if (view === 'experiments') renderExperiments();
    syncCopilotStaleState();
    syncLearningStaleState();
  }

  function setZoom(z, opts = {}) {
    const targetZoom = Math.min(1.5, Math.max(0.35, z));
    panXSpring.stop();
    panYSpring.stop();
    momentumXSpring.stop();
    momentumYSpring.stop();

    const viewport = $('viewport');
    if (viewport) {
      const vw = viewport.clientWidth || 1000;
      const vh = viewport.clientHeight || 620;
      let anchorX = vw / 2;
      let anchorY = vh / 2;
      if (Number.isFinite(opts.clientX) && Number.isFinite(opts.clientY)) {
        const rect = typeof viewport.getBoundingClientRect === 'function'
          ? viewport.getBoundingClientRect()
          : { left: 0, top: 0, width: vw, height: vh };
        anchorX = opts.clientX - rect.left;
        anchorY = opts.clientY - rect.top;
      }
      zoomAnchor = {
        stageX: ((viewport.scrollLeft || 0) + anchorX) / (zoom || 1),
        stageY: ((viewport.scrollTop || 0) + anchorY) / (zoom || 1),
        anchorX,
        anchorY,
      };
    }

    zoomSpring.setTarget(targetZoom, { immediate: Boolean(opts.immediate) });
  }

  function fit(opts = {}) {
    const stage = $('stage');
    const viewport = $('viewport');
    const w = parseFloat(stage?.style.width) || 1260;
    const h = parseFloat(stage?.style.height) || 600;
    const vw = viewport?.clientWidth || 1000;
    const vh = viewport?.clientHeight || 620;
    let targetZoom = Math.min(1, Math.max(0.35, Math.min((vw - 22) / w, (vh - 22) / h)));
    let targetX = 0;
    let targetY = 0;

    if (model.nodes.length > 0) {
      const pad = 36;
      const minX = Math.max(0, Math.min(...model.nodes.map(n => getNodePos(n.id).x)) - pad);
      const minY = Math.max(0, Math.min(...model.nodes.map(n => getNodePos(n.id).y)) - pad);
      const maxX = Math.max(...model.nodes.map(n => getNodePos(n.id).x + NODE_W)) + pad;
      const maxY = Math.max(...model.nodes.map(n => getNodePos(n.id).y + NODE_H)) + pad;
      const bw = Math.max(NODE_W, maxX - minX);
      const bh = Math.max(NODE_H, maxY - minY);
      targetZoom = Math.min(1, Math.max(0.35, Math.min((vw - 22) / bw, (vh - 22) / bh)));
      targetX = Math.max(0, minX * targetZoom - Math.max(0, (vw - bw * targetZoom) / 2));
      targetY = Math.max(0, minY * targetZoom - Math.max(0, (vh - bh * targetZoom) / 2));
    }

    zoomAnchor = null;
    momentumXSpring.stop();
    momentumYSpring.stop();

    if (opts.immediate || isReducedMotion()) {
      zoomSpring.jump(targetZoom);
      panXSpring.jump(targetX);
      panYSpring.jump(targetY);
      if (viewport) {
        viewport.scrollLeft = targetX;
        viewport.scrollTop = targetY;
        if (typeof viewport.scrollTo === 'function') viewport.scrollTo(targetX, targetY);
      }
      syncMinimapViewport();
    } else {
      const curX = viewport?.scrollLeft || 0;
      const curY = viewport?.scrollTop || 0;
      panXSpring.jump(curX);
      panYSpring.jump(curY);
      zoomSpring.setTarget(targetZoom);
      panXSpring.setTarget(targetX);
      panYSpring.setTarget(targetY);
    }
  }

  function applyHistoryEntry(entry, verb, labelOverride) {
    if (!entry?.snapshot?.model) return;
    const validation = W.validateAllScenarios(entry.snapshot.model);
    if (!validation.ok) return;
    const before = getActiveEvalState();
    lastInspectorError = '';
    model = E.clone(entry.snapshot.model);
    activeScenarioId = entry.snapshot.activeScenarioId;
    syncActiveScenario();
    const sel = entry.snapshot.selection || {};
    if (sel.kind === 'node' && node(sel.id)) selection = { kind: 'node', id: sel.id };
    else if (sel.kind === 'edge' && edge(sel.id)) selection = { kind: 'edge', id: sel.id };
    else selection = { kind: 'node', id: model.nodes[0]?.id };
    save();
    markSensitivityStale();
    syncHistoryButtons();
    renderAll();
    triggerCausalRipple(before, getActiveEvalState());
    const label = labelOverride !== undefined ? labelOverride : entry.label;
    toast(verb + (label ? ': ' + label : ''));
  }

  function performUndo() {
    const undoneLabel = history.current()?.label || '';
    const entry = history.undo();
    if (!entry) return false;
    applyHistoryEntry(entry, 'Undid', undoneLabel);
    return true;
  }

  function performRedo() {
    const entry = history.redo();
    if (!entry) return false;
    applyHistoryEntry(entry, 'Redid', entry.label);
    return true;
  }

  const MODAL_DIALOG_IDS = [
    'dialog',
    'import-dialog',
    'cmd-palette',
    'auth-dialog',
    'workspace-dialog',
    'copilot-dialog',
    'learn-dialog',
  ];

  function hasOpenModal(excludeId = null) {
    return MODAL_DIALOG_IDS.some(id => id !== excludeId && Boolean($(id)?.open));
  }

  function restoreFocusElement(el) {
    if (el && typeof el.focus === 'function') {
      try {
        el.focus({ preventScroll: true });
      } catch {
        el.focus();
      }
    }
  }

  function openDialog(title, body, action, openerOverride) {
    lastDialogOpener = openerOverride !== undefined ? openerOverride : document.activeElement;
    $('dialog-title').textContent = title;
    $('dialog-body').innerHTML = body;
    $('dialog-error').textContent = '';
    dialogAction = action;
    $('dialog').showModal();
  }

  function closeDialog() {
    const dlg = $('dialog');
    if (dlg?.open) dlg.close();
    const opener = lastDialogOpener;
    lastDialogOpener = null;
    restoreFocusElement(opener);
  }

  function openAddNodeDialog(openerOverride) {
    openDialog(
      'Add a variable',
      addField('Variable name', 'new-name', '') +
        roleField('context', 'new-role') +
        addField('Unit', 'new-unit', 'index') +
        addField('Reference value', 'new-base', 0, 'number', 'step="any"'),
      () => {
        const name = $('new-name').value.trim();
        const raw = $('new-base').value;
        if (!name || raw === '' || !Number.isFinite(Number(raw))) {
          throw Error('Enter a name and finite value.');
        }
        const id = uid();
        const nextNode = {
          id,
          name,
          role: $('new-role').value,
          unit: $('new-unit').value,
          base: Number(raw),
          observed: true,
          bounds: null,
          note: '',
          provenance: defaultProvenance(),
        };
        const nextX = 100 + (model.nodes.length % 4) * 220;
        const nextY = 490;
        const wasCanvas = view === 'canvas';
        if (wasCanvas) enteringNodeId = id;
        const res = commit(() => {
          model.nodes.push(nextNode);
          setNodePos(model, id, nextX, nextY);
          selection = { kind: 'node', id };
        }, 'Add variable', { suppressInspectorError: true });
        if (!res.ok) {
          enteringNodeId = null;
          throw Error(res.error || 'Could not add variable.');
        }
        if (!wasCanvas) {
          enteringNodeId = id;
          switchView('canvas');
        }
      },
      openerOverride
    );
  }

  function openAddEdgeDialog(openerOverride) {
    if (model.nodes.length < 2) {
      toast('Add at least two variables first.');
      return;
    }
    const opts = model.nodes
      .map(n => '<option value="' + esc(n.id) + '">' + esc(n.name) + '</option>')
      .join('');
    openDialog(
      'Add relationship',
      '<label class="field">Cause<select id="new-from">' +
        opts +
        '</select></label>' +
        '<label class="field">Effect<select id="new-to">' +
        opts +
        '</select></label>' +
        '<label class="field">Response function<select id="new-transform">' +
        '<option value="linear" selected>Linear</option>' +
        '<option value="log">Logarithmic</option>' +
        '</select></label>' +
        addField('Coefficient', 'new-coeff', 1, 'number', 'step="any"') +
        '<div id="new-scale-wrap" style="display:none">' +
        addField('Log scale', 'new-scale', DEFAULT_LOG_SCALE, 'number', 'step="any"') +
        '</div>',
      () => {
        const from = $('new-from').value;
        const to = $('new-to').value;
        const raw = $('new-coeff').value;
        const transform = $('new-transform')?.value || 'linear';
        if (from === to) throw Error('Choose different variables.');
        if (model.edges.some(e => e.from === from && e.to === to)) {
          throw Error('Relationship already exists.');
        }
        if (raw === '' || !Number.isFinite(Number(raw))) {
          throw Error('Enter a finite coefficient.');
        }
        let scale;
        if (transform === 'log') {
          const rawScale = $('new-scale')?.value;
          const numScale = rawScale === '' ? NaN : Number(rawScale);
          if (!Number.isFinite(numScale) || numScale <= 0) {
            throw Error('Log scale must be a positive finite number.');
          }
          scale = numScale;
        }
        const existingPath = findPath(model, to, from);
        if (existingPath) {
          const pathNames = existingPath.map(id => node(id)?.name || id).join(' → ');
          throw Error(
            'This relationship creates a cycle (' +
              pathNames +
              ' already runs in the opposite direction). The current engine requires an acyclic graph.'
          );
        }
        const id = uid();
        const nextEdge = {
          id,
          from,
          to,
          transform,
          coefficient: Number(raw),
          bounds: null,
          note: '',
          provenance: defaultProvenance(),
          empiricalReceipt: null,
          assumptionSnapshot: null,
        };
        if (transform === 'log') nextEdge.scale = scale;
        const res = commit(() => {
          model.edges.push(nextEdge);
          selection = { kind: 'edge', id };
        }, 'Add relationship', { suppressInspectorError: true });
        if (!res.ok) {
          throw Error(res.error || 'Could not save relationship.');
        }
      },
      openerOverride
    );
    $('new-to').selectedIndex = 1;
    const newTransform = $('new-transform');
    const newScaleWrap = $('new-scale-wrap');
    if (newTransform && newScaleWrap) {
      newTransform.addEventListener('change', () => {
        newScaleWrap.style.display = newTransform.value === 'log' ? '' : 'none';
      });
    }
  }

  $('dialog-form').onsubmit = ev => {
    ev.preventDefault();
    const fields = [...($('dialog-body')?.querySelectorAll('input, select, textarea') || [])];
    setFieldValidationError(fields, 'dialog-error', false);
    try {
      dialogAction();
      closeDialog();
    } catch (e) {
      $('dialog-error').textContent = e.message;
      setFieldValidationError(fields, 'dialog-error', true);
    }
  };
  $('close-dialog').onclick = closeDialog;
  $('dialog').addEventListener?.('close', () => {
    const opener = lastDialogOpener;
    lastDialogOpener = null;
    restoreFocusElement(opener);
  });

  function buildCommands() {
    const cmds = [
      { id: 'learn-open', group: 'Learning', label: 'Open learning case library (4 synthetic cases)', run: opener => openLearnDialog(null, opener) },
      ...(practiceSandbox.active
        ? [{ id: 'learn-exit', group: 'Learning', label: 'Exit practice sandbox & restore workspace', run: () => exitPracticeSandbox() }]
        : []),
      { id: 'copilot-open', group: 'Analysis', label: 'Open Decision Brief (evidence-grounded)', run: opener => openCopilotDialog(null, opener) },
      { id: 'view-canvas', group: 'View', label: 'Go to Causal canvas', run: () => switchView('canvas') },
      { id: 'view-scenario', group: 'View', label: 'Go to Scenario lab', run: () => switchView('scenario') },
      { id: 'view-evidence', group: 'View', label: 'Go to Evidence review', run: () => switchView('evidence') },
      { id: 'view-experiments', group: 'View', label: 'Go to Experiments', run: () => switchView('experiments') },
      { id: 'diag-open', group: 'Analysis', label: 'Inspect graph diagnostics', run: () => { switchView('evidence'); focusSection('diagnostics-section'); } },
      { id: 'backdoor-open', group: 'Analysis', label: 'Open backdoor analysis', run: () => { switchView('evidence'); focusSection('backdoor-section'); } },
      { id: 'empirical-open', group: 'Analysis', label: 'Open empirical inference', run: () => { switchView('evidence'); focusSection('empirical-section'); } },
      { id: 'waterfall-open', group: 'Analysis', label: 'View contribution waterfall', run: () => { switchView('scenario'); focusSection('attribution-section'); } },
      { id: 'sensitivity-open', group: 'Analysis', label: 'Open sensitivity analysis', run: () => { switchView('scenario'); focusSection('sensitivity-section'); } },
      { id: 'optimizer-open', group: 'Analysis', label: 'Open decision optimizer', run: () => { switchView('scenario'); focusSection('optimizer-section'); } },
      { id: 'add-node', group: 'Action', label: 'Add variable', run: opener => openAddNodeDialog(opener) },
      { id: 'add-edge', group: 'Action', label: 'Add relationship', run: opener => openAddEdgeDialog(opener) },
      { id: 'fit', group: 'Canvas', label: 'Fit canvas', run: () => { switchView('canvas'); fit(); } },
      { id: 'zoom-in', group: 'Canvas', label: 'Zoom in', run: () => setZoom((zoomSpring.getState().running ? zoomSpring.getState().target : zoom) + 0.15) },
      { id: 'zoom-out', group: 'Canvas', label: 'Zoom out', run: () => setZoom((zoomSpring.getState().running ? zoomSpring.getState().target : zoom) - 0.15) },
    ];
    if (history.canUndo()) {
      cmds.push({ id: 'undo', group: 'History', label: 'Undo last change', run: performUndo });
    }
    if (history.canRedo()) {
      cmds.push({ id: 'redo', group: 'History', label: 'Redo last change', run: performRedo });
    }
    cmds.push(
      { id: 'review', group: 'Action', label: 'Review assumptions', run: () => $('review')?.click() },
      { id: 'import', group: 'Action', label: 'Import model JSON', run: opener => openImportDialog(opener) },
      { id: 'export', group: 'Action', label: 'Export model', run: () => $('export')?.click() },
      { id: 'theme-system', group: 'Theme', label: 'Theme: System', run: () => setThemePreference('system', { animate: true }) },
      { id: 'theme-light', group: 'Theme', label: 'Theme: Oxford Mineral (Light)', run: () => setThemePreference('light', { animate: true }) },
      { id: 'theme-dark', group: 'Theme', label: 'Theme: Obsidian Aurora (Dark)', run: () => setThemePreference('dark', { animate: true }) }
    );
    for (const s of model.scenarios) {
      cmds.push({
        id: 'scenario-' + s.id,
        group: 'Scenario',
        label: 'Switch to scenario: ' + s.name,
        run: () => {
          const before = getActiveEvalState();
          activeScenarioId = s.id;
          markSensitivityStale();
          renderAll();
          triggerCausalRipple(before, getActiveEvalState());
        },
      });
    }
    for (const n of model.nodes) {
      cmds.push({
        id: 'node-' + n.id,
        group: 'Variable',
        label: n.name,
        run: () => {
          switchView('canvas');
          selectItem('node', n.id);
        },
      });
    }
    return cmds;
  }

  function renderCommandList() {
    const list = $('cmd-list');
    const input = $('cmd-input');
    if (!list) return;
    const query = (input?.value || '').trim().toLowerCase();
    const all = buildCommands();
    filteredCommands = query
      ? all.filter(c => c.label.toLowerCase().includes(query) || c.group.toLowerCase().includes(query))
      : all;
    if (cmdActiveIndex >= filteredCommands.length) cmdActiveIndex = 0;
    if (cmdActiveIndex < 0) cmdActiveIndex = 0;

    if (filteredCommands.length === 0) {
      list.innerHTML = '<div class="cmd-empty">No matching commands</div>';
      if (input) input.removeAttribute('aria-activedescendant');
      return;
    }

    list.innerHTML = filteredCommands
      .map((c, idx) =>
        '<button type="button" id="cmd-opt-' +
        idx +
        '" class="cmd-item' +
        (idx === cmdActiveIndex ? ' active' : '') +
        '" role="option" data-cmd-idx="' +
        idx +
        '" aria-selected="' +
        (idx === cmdActiveIndex ? 'true' : 'false') +
        '"><span>' +
        esc(c.label) +
        '</span><span class="cmd-item-group">' +
        esc(c.group) +
        '</span></button>'
      )
      .join('');

    if (input) input.setAttribute('aria-activedescendant', 'cmd-opt-' + cmdActiveIndex);

    list.querySelectorAll('.cmd-item').forEach(btn => {
      btn.onclick = () => executeCommandAt(Number(btn.dataset.cmdIdx));
    });
    list.querySelector('.cmd-item.active')?.scrollIntoView?.({ block: 'nearest' });
  }

  function executeCommandAt(idx) {
    const cmd = filteredCommands[idx];
    if (!cmd) return;
    const opener = lastCmdOpener;
    const keepsFocus =
      cmd.id === 'learn-open' ||
      cmd.id === 'copilot-open' ||
      cmd.id === 'add-node' ||
      cmd.id === 'add-edge' ||
      cmd.id === 'import' ||
      cmd.id === 'diag-open' ||
      cmd.id === 'backdoor-open' ||
      cmd.id === 'empirical-open' ||
      cmd.id === 'waterfall-open' ||
      cmd.id === 'sensitivity-open' ||
      cmd.id === 'optimizer-open';
    closeCommandPalette({ skipRestoreFocus: true });
    cmd.run(opener);
    if (!keepsFocus) restoreFocusElement(opener);
  }

  function openCommandPalette() {
    const palette = $('cmd-palette');
    if (!palette) return;
    if (hasOpenModal()) return;
    lastCmdOpener = document.activeElement;
    const input = $('cmd-input');
    if (input) input.value = '';
    cmdActiveIndex = 0;
    renderCommandList();
    palette.showModal?.();
    if (input && typeof input.focus === 'function') input.focus();
  }

  function closeCommandPalette(opts = {}) {
    const palette = $('cmd-palette');
    const opener = lastCmdOpener;
    lastCmdOpener = null;
    if (palette?.open) palette.close?.();
    if (!opts.skipRestoreFocus) restoreFocusElement(opener);
  }

  const cmdPalette = $('cmd-palette');
  const cmdInput = $('cmd-input');
  const cmdBtn = $('cmd-palette-btn');
  if (cmdBtn) cmdBtn.onclick = openCommandPalette;
  if ($('close-cmd-palette')) $('close-cmd-palette').onclick = () => closeCommandPalette();
  if (cmdInput) {
    cmdInput.addEventListener('input', () => {
      cmdActiveIndex = 0;
      renderCommandList();
    });
  }
  if (cmdPalette) {
    cmdPalette.addEventListener?.('close', () => {
      const opener = lastCmdOpener;
      lastCmdOpener = null;
      restoreFocusElement(opener);
    });
    cmdPalette.addEventListener('keydown', ev => {
      if (ev.key === 'ArrowDown') {
        ev.preventDefault?.();
        if (filteredCommands.length > 0) {
          cmdActiveIndex = (cmdActiveIndex + 1) % filteredCommands.length;
          renderCommandList();
        }
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault?.();
        if (filteredCommands.length > 0) {
          cmdActiveIndex = (cmdActiveIndex - 1 + filteredCommands.length) % filteredCommands.length;
          renderCommandList();
        }
      } else if (ev.key === 'Enter') {
        ev.preventDefault?.();
        executeCommandAt(cmdActiveIndex);
      } else if (ev.key === 'Escape') {
        ev.preventDefault?.();
        closeCommandPalette();
      }
    });
  }

  function isTypingTarget(target) {
    if (!target) return false;
    const tag = String(target.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target.isContentEditable);
  }

  function handleGlobalKeydown(ev) {
    const mod = Boolean(ev.metaKey || ev.ctrlKey) && !ev.altKey;
    const key = String(ev.key || '').toLowerCase();
    if (mod && key === 'k') {
      ev.preventDefault?.();
      if ($('cmd-palette')?.open) closeCommandPalette();
      else if (!hasOpenModal()) openCommandPalette();
      return;
    }
    if (isTypingTarget(ev.target) || hasOpenModal()) return;
    if (!mod) return;
    if (key === 'z' && !ev.shiftKey) {
      ev.preventDefault?.();
      performUndo();
    } else if ((key === 'z' && ev.shiftKey) || (key === 'y' && ev.ctrlKey && !ev.metaKey)) {
      ev.preventDefault?.();
      performRedo();
    }
  }

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', handleGlobalKeydown);
  }

  if ($('undo-btn')) $('undo-btn').onclick = performUndo;
  if ($('redo-btn')) $('redo-btn').onclick = performRedo;

  const viewportEl = $('viewport');
  if (viewportEl) {
    viewportEl.addEventListener('scroll', syncMinimapViewport);
    viewportEl.addEventListener(
      'wheel',
      ev => {
        if (ev.ctrlKey || ev.metaKey) {
          ev.preventDefault?.();
          const baseTarget = zoomSpring.getState().running ? zoomSpring.getState().target : zoom;
          const delta = Math.max(-180, Math.min(180, Number(ev.deltaY) || 0));
          const factor = Math.exp(-delta * 0.004);
          setZoom(baseTarget * factor, { clientX: ev.clientX, clientY: ev.clientY });
        } else {
          stopCameraSprings();
        }
      },
      { passive: false }
    );
    viewportEl.addEventListener('pointerdown', ev => {
      stopCameraSprings();
      if (ev.button !== 0) return;
      if (ev.target?.closest?.('.node, .edge-hit, .minimap, button, input, select, textarea, a, label')) return;
      const startX = ev.clientX;
      const startY = ev.clientY;
      const startLeft = viewportEl.scrollLeft || 0;
      const startTop = viewportEl.scrollTop || 0;
      let draggingPan = false;
      const tracker = M && typeof M.createVelocityTracker === 'function'
        ? M.createVelocityTracker(100)
        : null;
      if (tracker) tracker.add(startX, startY, nowMs());
      if (typeof viewportEl.setPointerCapture === 'function') {
        try {
          viewportEl.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore synthetic pointer events
        }
      }
      const cleanup = () => {
        viewportEl.removeEventListener('pointermove', move);
        viewportEl.removeEventListener('pointerup', end);
        viewportEl.removeEventListener('pointercancel', cancel);
        viewportEl.classList.remove('panning');
        if (typeof viewportEl.releasePointerCapture === 'function') {
          try {
            viewportEl.releasePointerCapture(ev.pointerId);
          } catch {
            // Ignore if already released
          }
        }
      };
      const move = e => {
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!draggingPan && Math.hypot(dx, dy) > 2) {
          draggingPan = true;
          viewportEl.classList.add('panning');
        }
        viewportEl.scrollLeft = Math.max(0, startLeft - dx);
        viewportEl.scrollTop = Math.max(0, startTop - dy);
        if (tracker) tracker.add(e.clientX, e.clientY, nowMs());
        syncMinimapViewport();
      };
      const end = () => {
        cleanup();
        if (!draggingPan || !tracker || isReducedMotion()) return;
        const v = tracker.getVelocity(nowMs());
        if (Math.hypot(v.vx, v.vy) < 120) return;
        const rawPx = M.projectMomentum(-v.vx, 0.992);
        const rawPy = M.projectMomentum(-v.vy, 0.992);
        const clampedX = Math.max(-260, Math.min(260, rawPx));
        const clampedY = Math.max(-260, Math.min(260, rawPy));
        const stage = $('stage');
        const stageW = parseFloat(stage?.style.width) || 1260;
        const stageH = parseFloat(stage?.style.height) || 600;
        const maxLeft = Math.max(0, stageW * zoom - (viewportEl.clientWidth || 0));
        const maxTop = Math.max(0, stageH * zoom - (viewportEl.clientHeight || 0));
        const curX = viewportEl.scrollLeft || 0;
        const curY = viewportEl.scrollTop || 0;
        momentumXSpring.jump(curX);
        momentumYSpring.jump(curY);
        momentumXSpring.setTarget(Math.max(0, Math.min(maxLeft, curX + clampedX)), { velocity: -v.vx });
        momentumYSpring.setTarget(Math.max(0, Math.min(maxTop, curY + clampedY)), { velocity: -v.vy });
      };
      const cancel = () => {
        cleanup();
        if (tracker) tracker.reset();
        stopCameraSprings();
      };
      viewportEl.addEventListener('pointermove', move);
      viewportEl.addEventListener('pointerup', end);
      viewportEl.addEventListener('pointercancel', cancel);
    });
  }

  const minimapEl = $('minimap');
  if (minimapEl) {
    const panToMinimapEvent = (ev, immediate = false) => {
      const vp = $('viewport');
      const stage = $('stage');
      if (!vp) return;
      const rect = typeof minimapEl.getBoundingClientRect === 'function'
        ? minimapEl.getBoundingClientRect()
        : { left: 0, top: 0, width: 172, height: 100 };
      const stageW = parseFloat(stage?.style.width) || 1260;
      const stageH = parseFloat(stage?.style.height) || 600;
      const rx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / (rect.width || 172)));
      const ry = Math.max(0, Math.min(1, (ev.clientY - rect.top) / (rect.height || 100)));
      const maxLeft = Math.max(0, stageW * zoom - (vp.clientWidth || 0));
      const maxTop = Math.max(0, stageH * zoom - (vp.clientHeight || 0));
      const targetLeft = Math.max(0, Math.min(maxLeft, rx * stageW * zoom - (vp.clientWidth || 0) / 2));
      const targetTop = Math.max(0, Math.min(maxTop, ry * stageH * zoom - (vp.clientHeight || 0) / 2));
      zoomAnchor = null;
      momentumXSpring.stop();
      momentumYSpring.stop();
      if (immediate || isReducedMotion()) {
        panXSpring.jump(targetLeft);
        panYSpring.jump(targetTop);
        vp.scrollLeft = targetLeft;
        vp.scrollTop = targetTop;
        syncMinimapViewport();
      } else {
        panXSpring.jump(vp.scrollLeft || 0);
        panYSpring.jump(vp.scrollTop || 0);
        panXSpring.setTarget(targetLeft);
        panYSpring.setTarget(targetTop);
      }
    };

    minimapEl.addEventListener('pointerdown', ev => {
      if (ev.button !== 0) return;
      if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
      if (typeof minimapEl.setPointerCapture === 'function') {
        try {
          minimapEl.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore synthetic pointer events
        }
      }
      panToMinimapEvent(ev, false);
      const move = e => panToMinimapEvent(e, true);
      const end = () => {
        minimapEl.removeEventListener('pointermove', move);
        minimapEl.removeEventListener('pointerup', end);
        minimapEl.removeEventListener('pointercancel', end);
        if (typeof minimapEl.releasePointerCapture === 'function') {
          try {
            minimapEl.releasePointerCapture(ev.pointerId);
          } catch {
            // Ignore if already released
          }
        }
      };
      minimapEl.addEventListener('pointermove', move);
      minimapEl.addEventListener('pointerup', end);
      minimapEl.addEventListener('pointercancel', end);
    });

    minimapEl.addEventListener('keydown', ev => {
      const vp = $('viewport');
      if (!vp) return;
      const step = 120;
      if (ev.key === 'ArrowLeft') {
        ev.preventDefault?.();
        stopCameraSprings();
        vp.scrollLeft = Math.max(0, (vp.scrollLeft || 0) - step);
        syncMinimapViewport();
      } else if (ev.key === 'ArrowRight') {
        ev.preventDefault?.();
        stopCameraSprings();
        vp.scrollLeft = Math.max(0, (vp.scrollLeft || 0) + step);
        syncMinimapViewport();
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault?.();
        stopCameraSprings();
        vp.scrollTop = Math.max(0, (vp.scrollTop || 0) - step);
        syncMinimapViewport();
      } else if (ev.key === 'ArrowDown') {
        ev.preventDefault?.();
        stopCameraSprings();
        vp.scrollTop = Math.max(0, (vp.scrollTop || 0) + step);
        syncMinimapViewport();
      } else if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault?.();
        fit();
      }
    });
  }

  const jumpInspector = $('jump-inspector');
  if (jumpInspector) {
    jumpInspector.onclick = () => {
      const inspector = document.querySelector?.('.inspector');
      if (!inspector) return;
      inspector.scrollIntoView?.({ behavior: isReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      restoreFocusElement(inspector);
    };
  }

  const canvasPicker = $('canvas-scenario');
  if (canvasPicker) {
    canvasPicker.addEventListener('change', () => {
      if (!scenario(canvasPicker.value)) return;
      const before = getActiveEvalState();
      activeScenarioId = canvasPicker.value;
      markSensitivityStale();
      renderAll();
      triggerCausalRipple(before, getActiveEvalState());
    });
  }

  $('add-node').onclick = () => openAddNodeDialog();
  if ($('add-node-toolbar')) $('add-node-toolbar').onclick = () => openAddNodeDialog();
  $('add-edge').onclick = () => openAddEdgeDialog();

  $('add-scenario').onclick = () => {
    const id = uid();
    model.scenarios.push({
      id,
      name: 'Scenario ' + model.scenarios.length,
      isReference: false,
      overrides: {},
    });
    activeScenarioId = id;
    markSensitivityStale();
    save();
    pushHistory('Add scenario');
    renderAll();
  };

  $('review').onclick = () => {
    renderReviewResult(selected());
  };

  // Phase 3B controls wiring
  for (const [id, key] of [
    ['diag-filter-all', 'all'],
    ['diag-filter-issues', 'issues'],
    ['diag-filter-info', 'info'],
  ]) {
    const btn = $(id);
    if (btn) {
      btn.onclick = () => {
        diagFilterSeverity = key;
        renderDiagnosticsSection();
      };
    }
  }

  if ($('bd-treatment')) {
    $('bd-treatment').addEventListener('change', () => {
      bdTreatmentId = $('bd-treatment').value;
      bdCustomAdjustIds = bdCustomAdjustIds.filter(id => id !== bdTreatmentId && id !== bdOutcomeId);
      renderBackdoorSection();
      if (empiricalSession.modelSource === 'active') {
        empiricalSession.treatmentNodeId = bdTreatmentId;
        empiricalSession.adjustmentSet = bdCustomAdjustIds.slice();
        renderEmpiricalSection();
      }
    });
  }
  if ($('bd-outcome')) {
    $('bd-outcome').addEventListener('change', () => {
      bdOutcomeId = $('bd-outcome').value;
      bdCustomAdjustIds = bdCustomAdjustIds.filter(id => id !== bdTreatmentId && id !== bdOutcomeId);
      renderBackdoorSection();
      if (empiricalSession.modelSource === 'active') {
        empiricalSession.outcomeNodeId = bdOutcomeId;
        empiricalSession.outcomeUnit = node(bdOutcomeId)?.unit || '';
        empiricalSession.adjustmentSet = bdCustomAdjustIds.slice();
        renderEmpiricalSection();
      }
    });
  }
  if ($('bd-adjust-clear')) {
    $('bd-adjust-clear').onclick = () => {
      bdCustomAdjustIds = [];
      renderBackdoorSection();
      if (empiricalSession.modelSource === 'active') {
        empiricalSession.adjustmentSet = [];
        renderEmpiricalSection();
      }
    };
  }

  if ($('attribution-target')) {
    $('attribution-target').addEventListener('change', () => {
      attributionTargetId = $('attribution-target').value;
      renderAttributionSection();
    });
  }

  if ($('sens-target')) {
    $('sens-target').addEventListener('change', () => {
      sensitivityState.targetId = $('sens-target').value;
      markSensitivityStale();
      renderSensitivityContent();
    });
  }
  if ($('sens-mode')) {
    $('sens-mode').addEventListener('change', () => {
      sensitivityState.mode = $('sens-mode').value === 'delta_from_reference'
        ? 'delta_from_reference'
        : 'absolute';
      markSensitivityStale();
      renderSensitivityContent();
    });
  }
  if ($('sens-steps')) {
    $('sens-steps').addEventListener('change', () => {
      const n = Number($('sens-steps').value);
      sensitivityState.steps = Number.isInteger(n) && n >= 2 ? n : 5;
      markSensitivityStale();
      renderSensitivityContent();
    });
  }
  if ($('sens-add-range')) {
    $('sens-add-range').onclick = () => {
      const rawParam = $('sens-custom-param')?.value || '';
      const sepIdx = rawParam.indexOf('::');
      if (sepIdx < 0) {
        showSensCustomError('Select a parameter to add a range.');
        return;
      }
      const kind = rawParam.slice(0, sepIdx);
      const id = rawParam.slice(sepIdx + 2);
      const rawMin = $('sens-custom-min')?.value ?? '';
      const rawMax = $('sens-custom-max')?.value ?? '';
      const numMin = rawMin === '' ? NaN : Number(rawMin);
      const numMax = rawMax === '' ? NaN : Number(rawMax);
      if (!Number.isFinite(numMin) || !Number.isFinite(numMax)) {
        showSensCustomError('Enter finite numbers for both Min and Max.');
        return;
      }
      if (numMin > numMax) {
        showSensCustomError('Min must be less than or equal to Max.');
        return;
      }
      showSensCustomError('');
      sensitivityState.customTargets.push({ kind, id, range: [numMin, numMax] });
      if ($('sens-custom-min')) $('sens-custom-min').value = '';
      if ($('sens-custom-max')) $('sens-custom-max').value = '';
      markSensitivityStale();
      renderSensitivityCustomList();
      renderSensitivityContent();
    };
  }
  if ($('run-sensitivity')) {
    $('run-sensitivity').onclick = () => executeSensitivityRun('bounds');
  }
  if ($('run-illustrative-sensitivity')) {
    $('run-illustrative-sensitivity').onclick = () => executeSensitivityRun('illustrative');
  }

  // Phase 2B Empirical Inference controls wiring
  if ($('emp-file')) {
    $('emp-file').addEventListener('change', ev => {
      const file = ev.target?.files?.[0];
      if (!file) return;
      readUploadedFileText(file, (text, name) => {
        loadEmpiricalUserDataset(text, name);
      });
    });
  }
  if ($('emp-load-paste')) {
    $('emp-load-paste').onclick = () => {
      loadEmpiricalUserDataset($('emp-paste')?.value || '', 'Pasted dataset');
    };
  }
  if ($('emp-demo-rct')) {
    $('emp-demo-rct').onclick = () => {
      if (!D) return;
      const demo = D.createSyntheticRandomizedDataset();
      empiricalSession.dataset = demo.dataset;
      empiricalSession.profiles = D.profileColumns(demo.dataset);
      empiricalSession.filename = demo.label;
      empiricalSession.isSyntheticDemo = true;
      empiricalSession.demoModel = demo.model;
      empiricalSession.modelSource = 'demo';
      empiricalSession.strategy = 'randomized_experiment';
      empiricalSession.treatmentNodeId = demo.mapping.treatment.nodeId;
      empiricalSession.treatmentCol = demo.mapping.treatment.column;
      empiricalSession.treatedVal = demo.mapping.treatment.treatedValue;
      empiricalSession.controlVal = demo.mapping.treatment.controlValue;
      empiricalSession.outcomeNodeId = demo.mapping.outcome.nodeId;
      empiricalSession.outcomeCol = demo.mapping.outcome.column;
      empiricalSession.outcomeUnit = demo.mapping.outcome.unit;
      empiricalSession.unitIdCol = demo.mapping.unitIdColumn || '';
      empiricalSession.population = demo.mapping.population || '';
      empiricalSession.period = demo.mapping.period || '';
      empiricalSession.seType = 'HC3';
      empiricalSession.explicitAssignmentConfirmed = true;
      empiricalSession.randomizationProtocol = 'Synthetic balanced 40/40 randomized demo (Y = 10 + 3*T + eps)';
      empiricalSession.adjustmentSet = [];
      empiricalSession.covColMap = {};
      empiricalSession.result = null;
      empiricalSession.parseError = '';
      renderEmpiricalSection();
      toast('Loaded synthetic RCT demo (separate from workspace model)');
    };
  }
  if ($('emp-demo-confounded')) {
    $('emp-demo-confounded').onclick = () => {
      if (!D) return;
      const demo = D.createSyntheticConfoundedDataset();
      empiricalSession.dataset = demo.dataset;
      empiricalSession.profiles = D.profileColumns(demo.dataset);
      empiricalSession.filename = demo.label;
      empiricalSession.isSyntheticDemo = true;
      empiricalSession.demoModel = demo.model;
      empiricalSession.modelSource = 'demo';
      empiricalSession.strategy = 'backdoor';
      empiricalSession.treatmentNodeId = demo.mapping.treatment.nodeId;
      empiricalSession.treatmentCol = demo.mapping.treatment.column;
      empiricalSession.treatedVal = demo.mapping.treatment.treatedValue;
      empiricalSession.controlVal = demo.mapping.treatment.controlValue;
      empiricalSession.outcomeNodeId = demo.mapping.outcome.nodeId;
      empiricalSession.outcomeCol = demo.mapping.outcome.column;
      empiricalSession.outcomeUnit = demo.mapping.outcome.unit;
      empiricalSession.unitIdCol = demo.mapping.unitIdColumn || '';
      empiricalSession.population = demo.mapping.population || '';
      empiricalSession.period = demo.mapping.period || '';
      empiricalSession.seType = 'HC3';
      empiricalSession.explicitAssignmentConfirmed = false;
      empiricalSession.randomizationProtocol = '';
      empiricalSession.adjustmentSet = [];
      empiricalSession.covColMap = {};
      for (const c of demo.mapping.covariates || []) {
        empiricalSession.covColMap[c.nodeId] = c.column;
      }
      empiricalSession.result = null;
      empiricalSession.parseError = '';
      renderEmpiricalSection();
      toast('Loaded synthetic confounded demo (separate from workspace model)');
    };
  }
  if ($('emp-clear-data')) {
    $('emp-clear-data').onclick = () => {
      empiricalSession = createEmptyEmpiricalSession();
      if ($('emp-file')) $('emp-file').value = '';
      if ($('emp-paste')) $('emp-paste').value = '';
      renderEmpiricalSection();
      toast('Cleared empirical session data');
    };
  }
  if ($('emp-model-source')) {
    $('emp-model-source').addEventListener('change', () => {
      const next = $('emp-model-source').value === 'demo' && empiricalSession.demoModel ? 'demo' : 'active';
      empiricalSession.modelSource = next;
      if (next === 'active') {
        syncBackdoorSelection();
        empiricalSession.treatmentNodeId = bdTreatmentId || model.nodes[0]?.id || '';
        empiricalSession.outcomeNodeId = bdOutcomeId || model.nodes[model.nodes.length - 1]?.id || '';
        empiricalSession.adjustmentSet = bdCustomAdjustIds.slice();
      }
      renderEmpiricalSection();
    });
  }
  if ($('emp-strategy')) {
    $('emp-strategy').addEventListener('change', () => {
      empiricalSession.strategy =
        $('emp-strategy').value === 'randomized_experiment' ? 'randomized_experiment' : 'backdoor';
      renderEmpiricalSection();
    });
  }
  if ($('emp-se-type')) {
    $('emp-se-type').addEventListener('change', () => {
      empiricalSession.seType = $('emp-se-type').value === 'HC2' ? 'HC2' : 'HC3';
      renderEmpiricalResultOnly();
    });
  }
  if ($('emp-treatment-node')) {
    $('emp-treatment-node').addEventListener('change', () => {
      empiricalSession.treatmentNodeId = $('emp-treatment-node').value;
      renderEmpiricalSection();
    });
  }
  if ($('emp-treatment-col')) {
    $('emp-treatment-col').addEventListener('change', () => {
      empiricalSession.treatmentCol = $('emp-treatment-col').value;
      renderEmpiricalResultOnly();
    });
  }
  if ($('emp-treated-val')) {
    $('emp-treated-val').addEventListener('change', () => {
      empiricalSession.treatedVal = $('emp-treated-val').value;
      renderEmpiricalResultOnly();
    });
  }
  if ($('emp-control-val')) {
    $('emp-control-val').addEventListener('change', () => {
      empiricalSession.controlVal = $('emp-control-val').value;
      renderEmpiricalResultOnly();
    });
  }
  if ($('emp-outcome-node')) {
    $('emp-outcome-node').addEventListener('change', () => {
      empiricalSession.outcomeNodeId = $('emp-outcome-node').value;
      const oNode = getEmpiricalModel().nodes.find(n => n.id === empiricalSession.outcomeNodeId);
      if (oNode && typeof oNode.unit === 'string') {
        empiricalSession.outcomeUnit = oNode.unit;
      }
      renderEmpiricalSection();
    });
  }
  if ($('emp-outcome-col')) {
    $('emp-outcome-col').addEventListener('change', () => {
      empiricalSession.outcomeCol = $('emp-outcome-col').value;
      renderEmpiricalResultOnly();
    });
  }
  if ($('emp-outcome-unit')) {
    $('emp-outcome-unit').addEventListener('change', () => {
      empiricalSession.outcomeUnit = $('emp-outcome-unit').value;
      renderEmpiricalResultOnly();
    });
  }
  if ($('emp-unit-id-col')) {
    $('emp-unit-id-col').addEventListener('change', () => {
      empiricalSession.unitIdCol = $('emp-unit-id-col').value;
      renderEmpiricalResultOnly();
    });
  }
  if ($('emp-population')) {
    $('emp-population').addEventListener('change', () => {
      empiricalSession.population = $('emp-population').value;
      renderEmpiricalResultOnly();
    });
  }
  if ($('emp-period')) {
    $('emp-period').addEventListener('change', () => {
      empiricalSession.period = $('emp-period').value;
      renderEmpiricalResultOnly();
    });
  }
  if ($('emp-explicit-assignment')) {
    $('emp-explicit-assignment').addEventListener('change', () => {
      empiricalSession.explicitAssignmentConfirmed = Boolean($('emp-explicit-assignment').checked);
      renderEmpiricalResultOnly();
    });
  }
  if ($('emp-protocol')) {
    $('emp-protocol').addEventListener('change', () => {
      empiricalSession.randomizationProtocol = $('emp-protocol').value;
      renderEmpiricalResultOnly();
    });
  }
  if ($('emp-run')) {
    $('emp-run').onclick = () => {
      if (!Est || !empiricalSession.dataset) {
        toast('Load a local dataset first.');
        return;
      }
      // Sync live text inputs in case change event has not fired yet
      if ($('emp-treated-val')) empiricalSession.treatedVal = $('emp-treated-val').value;
      if ($('emp-control-val')) empiricalSession.controlVal = $('emp-control-val').value;
      if ($('emp-outcome-unit')) empiricalSession.outcomeUnit = $('emp-outcome-unit').value;
      if ($('emp-population')) empiricalSession.population = $('emp-population').value;
      if ($('emp-period')) empiricalSession.period = $('emp-period').value;
      if ($('emp-explicit-assignment')) {
        empiricalSession.explicitAssignmentConfirmed = Boolean($('emp-explicit-assignment').checked);
      }
      if ($('emp-protocol')) empiricalSession.randomizationProtocol = $('emp-protocol').value;

      const spec = buildEmpiricalSpec();
      empiricalSession.result = Est.estimateATE(empiricalSession.dataset, getEmpiricalModel(), spec);
      renderEmpiricalResultOnly();
    };
  }
  if ($('emp-clear-result')) {
    $('emp-clear-result').onclick = () => {
      empiricalSession.result = null;
      renderEmpiricalResultOnly();
    };
  }

  // Phase 4A Decision Optimizer controls wiring
  if ($('opt-objective')) {
    $('opt-objective').addEventListener('change', () => {
      optimizerSession.objectiveNodeId = $('opt-objective').value;
      renderOptimizerResultOnly();
    });
  }
  if ($('opt-direction')) {
    $('opt-direction').addEventListener('change', () => {
      optimizerSession.direction = $('opt-direction').value === 'minimize' ? 'minimize' : 'maximize';
      renderOptimizerResultOnly();
    });
  }
  if ($('opt-reference')) {
    $('opt-reference').addEventListener('change', () => {
      optimizerSession.referenceScenarioId = $('opt-reference').value;
      renderOptimizerResultOnly();
    });
  }
  if ($('opt-max-combos')) {
    $('opt-max-combos').addEventListener('change', () => {
      const n = Number($('opt-max-combos').value);
      optimizerSession.maxCombinations = Number.isInteger(n) && n >= 1 ? Math.min(50000, n) : 5000;
      renderOptimizerResultOnly();
    });
  }
  if ($('opt-add-constraint')) {
    $('opt-add-constraint').onclick = () => {
      const nodeId = $('opt-constraint-node')?.value || '';
      const op = $('opt-constraint-op')?.value || '>=';
      const rawVal = $('opt-constraint-val')?.value ?? '';
      const numVal = rawVal === '' ? NaN : Number(rawVal);
      const candidate = { type: 'variable_bound', nodeId, op, value: numVal };
      if (Opt && typeof Opt.validateConstraints === 'function') {
        const checked = Opt.validateConstraints(model, [candidate]);
        if (!checked.ok) {
          optimizerSession.constraintError = checked.error || 'Invalid variable constraint.';
          renderOptimizerSection();
          return;
        }
        optimizerSession.constraintError = '';
        optimizerSession.constraints.push(checked.constraints[0]);
      } else {
        if (!node(nodeId) || !Number.isFinite(numVal)) {
          optimizerSession.constraintError = 'Select a valid variable and finite threshold.';
          renderOptimizerSection();
          return;
        }
        optimizerSession.constraintError = '';
        optimizerSession.constraints.push(candidate);
      }
      if ($('opt-constraint-val')) $('opt-constraint-val').value = '';
      renderOptimizerSection();
    };
  }
  if ($('opt-budget-use-weights')) {
    $('opt-budget-use-weights').addEventListener('change', () => {
      optimizerSession.budgetDraft.useWeights = Boolean($('opt-budget-use-weights').checked);
      renderBudgetWeightsAndExpr();
    });
  }
  for (const id of ['opt-budget-min', 'opt-budget-max', 'opt-budget-unit']) {
    const el = $(id);
    if (el) {
      const onDraft = () => {
        if (id === 'opt-budget-min') optimizerSession.budgetDraft.min = el.value;
        if (id === 'opt-budget-max') optimizerSession.budgetDraft.max = el.value;
        if (id === 'opt-budget-unit') optimizerSession.budgetDraft.unit = el.value;
        if ($('opt-budget-expr')) $('opt-budget-expr').textContent = formatBudgetExpressionPreview();
      };
      el.addEventListener('input', onDraft);
      el.addEventListener('change', onDraft);
    }
  }
  if ($('opt-add-budget')) {
    $('opt-add-budget').onclick = () => {
      if (!Opt || typeof Opt.validateConstraints !== 'function') return;
      const candidate = buildBudgetSumCandidateFromDraft();
      const checked = Opt.validateConstraints(model, [candidate]);
      if (!checked.ok) {
        optimizerSession.constraintError = checked.error || 'Invalid budget sum constraint.';
        renderOptimizerSection();
        return;
      }
      const norm = checked.constraints[0];
      const stored = {
        type: 'budget_sum',
        nodeIds: norm.nodeIds.slice(),
        min: norm.min,
        max: norm.max,
        unit: norm.unit,
        label: norm.label,
      };
      if (candidate.weights) stored.weights = { ...norm.weights };
      optimizerSession.constraintError = '';
      optimizerSession.constraints.push(stored);
      optimizerSession.budgetDraft = {
        nodeIds: [],
        useWeights: false,
        weights: {},
        unit: '',
        min: '',
        max: '',
      };
      if ($('opt-budget-min')) $('opt-budget-min').value = '';
      if ($('opt-budget-max')) $('opt-budget-max').value = '';
      if ($('opt-budget-unit')) $('opt-budget-unit').value = '';
      if ($('opt-budget-use-weights')) $('opt-budget-use-weights').checked = false;
      renderOptimizerSection();
    };
  }
  if ($('opt-run')) {
    $('opt-run').onclick = () => {
      if (!Opt) return;
      if ($('opt-max-combos')) {
        const n = Number($('opt-max-combos').value);
        if (Number.isInteger(n) && n >= 1) optimizerSession.maxCombinations = Math.min(50000, n);
      }
      const built = buildOptimizerConfig();
      if (!built.ok) {
        optimizerSession.result = {
          ok: false,
          code: 'INVALID_GRID_INPUT',
          error: built.error,
          caveat: Opt.STRUCTURAL_CAVEAT,
        };
        optimizerSession.lastConfig = null;
        renderOptimizerResultOnly();
        return;
      }
      const res = Opt.optimizeInterventions(model, built.config);
      optimizerSession.result = res;
      optimizerSession.lastConfig = built.config;
      renderOptimizerResultOnly();
    };
  }

  // Phase 4B Experiments controls wiring
  const expPlanInputIds = [
    'exp-objective',
    'exp-estimand',
    'exp-unit',
    'exp-eligibility',
    'exp-window',
    'exp-primary-outcome',
    'exp-outcome-unit',
    'exp-treatment-label',
    'exp-control-label',
    'exp-mde',
    'exp-sd',
    'exp-power',
    'exp-attrition',
    'exp-daily-units',
    'exp-guardrails',
    'exp-secondary',
  ];
  for (const id of expPlanInputIds) {
    const el = $(id);
    if (el) {
      const onPlanDraftChange = () => {
        renderExperimentPlanResultOnly();
        renderExperimentAnalysisResultOnly();
      };
      el.addEventListener('input', onPlanDraftChange);
      el.addEventListener('change', onPlanDraftChange);
    }
  }
  if ($('exp-compute-plan')) {
    $('exp-compute-plan').onclick = () => {
      if (!Exp) return;
      experimentSession.planResult = Exp.planExperiment(readExperimentPlanSpecFromDOM());
      renderExperimentPlanResultOnly();
      renderExperimentAnalysisResultOnly();
    };
  }
  if ($('exp-run-preview')) {
    $('exp-run-preview').onclick = () => {
      if (!Exp) return;
      const rawCount = Number($('exp-preview-count')?.value);
      const count = Number.isInteger(rawCount) && rawCount >= 1 ? Math.min(50000, rawCount) : 0;
      const seed = String($('exp-preview-seed')?.value ?? '').trim();
      const unitIds = [];
      for (let i = 1; i <= count; i += 1) {
        unitIds.push('SYN-' + String(i).padStart(4, '0'));
      }
      experimentSession.previewResult = Exp.previewSyntheticAssignment(unitIds, seed, 0.5);
      renderExperimentPreviewResultOnly();
    };
  }
  if ($('exp-file')) {
    $('exp-file').addEventListener('change', ev => {
      const file = ev.target?.files?.[0];
      if (!file) return;
      readUploadedFileText(file, (text, name) => {
        loadExperimentDataset(text, name, false);
      });
    });
  }
  if ($('exp-load-paste')) {
    $('exp-load-paste').onclick = () => {
      loadExperimentDataset($('exp-paste')?.value || '', 'Pasted experiment dataset', false);
    };
  }
  if ($('exp-load-synthetic')) {
    $('exp-load-synthetic').onclick = () => {
      if (!D) return;
      const demo = D.createSyntheticRandomizedDataset();
      loadExperimentDataset(demo.csv, 'Synthetic ITT Demo (n=80, 40/arm)', true);
    };
  }
  if ($('exp-clear-data')) {
    $('exp-clear-data').onclick = () => {
      experimentSession.dataset = null;
      experimentSession.profiles = null;
      experimentSession.filename = '';
      experimentSession.isSyntheticDemo = false;
      experimentSession.dataError = '';
      experimentSession.analysisResult = null;
      if ($('exp-file')) $('exp-file').value = '';
      if ($('exp-paste')) $('exp-paste').value = '';
      renderExperiments();
      toast('Cleared experiment dataset from session memory');
    };
  }
  for (const [elId, prop] of [
    ['exp-col-unit', 'unitIdColumn'],
    ['exp-col-arm', 'assignmentColumn'],
    ['exp-val-treated', 'treatedValue'],
    ['exp-val-control', 'controlValue'],
    ['exp-col-outcome', 'outcomeColumn'],
    ['exp-col-compliance', 'complianceColumn'],
    ['exp-col-secondary', 'secondaryOutcomeColumn'],
  ]) {
    const el = $(elId);
    if (el) {
      el.addEventListener('change', () => {
        experimentSession.mapping[prop] = el.value;
        renderExperimentAnalysisResultOnly();
      });
    }
  }
  if ($('exp-run-analysis')) {
    $('exp-run-analysis').onclick = () => {
      if (!Exp || !experimentSession.dataset) {
        toast('Load an experiment dataset first.');
        return;
      }
      if ($('exp-val-treated')) experimentSession.mapping.treatedValue = $('exp-val-treated').value;
      if ($('exp-val-control')) experimentSession.mapping.controlValue = $('exp-val-control').value;
      if ($('exp-col-unit')) experimentSession.mapping.unitIdColumn = $('exp-col-unit').value;
      if ($('exp-col-arm')) experimentSession.mapping.assignmentColumn = $('exp-col-arm').value;
      if ($('exp-col-outcome')) experimentSession.mapping.outcomeColumn = $('exp-col-outcome').value;
      if ($('exp-col-compliance')) experimentSession.mapping.complianceColumn = $('exp-col-compliance').value;
      if ($('exp-col-secondary')) experimentSession.mapping.secondaryOutcomeColumn = $('exp-col-secondary').value;

      if (isExperimentPlanDraftStale()) {
        renderExperimentPlanResultOnly();
        renderExperimentAnalysisResultOnly();
        toast('Experiment plan inputs changed. Recompute the plan before running analysis.');
        return;
      }
      if (!experimentSession.planResult || !experimentSession.planResult.ok) {
        experimentSession.planResult = Exp.planExperiment(readExperimentPlanSpecFromDOM());
        renderExperimentPlanResultOnly();
      }
      experimentSession.analysisResult = Exp.analyzeExperiment(
        experimentSession.dataset,
        experimentSession.planResult,
        getExperimentMappingFromSession()
      );
      renderExperimentAnalysisResultOnly();
    };
  }

  document.querySelectorAll('.nav').forEach(el => {
    el.onclick = () => switchView(el.dataset.view);
  });
  document.querySelectorAll('[data-jump-section]').forEach(el => {
    el.onclick = () => focusSection(el.dataset.jumpSection);
  });
  $('open-scenarios').onclick = () => switchView('scenario');

  let resizeTimer;
  let lastLayout = globalThis.innerWidth > 1180 ? 'desktop' : globalThis.innerWidth > 860 ? 'compact' : 'mobile';
  globalThis.addEventListener?.('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const layout = globalThis.innerWidth > 1180 ? 'desktop' : globalThis.innerWidth > 860 ? 'compact' : 'mobile';
      if (layout !== lastLayout) {
        lastLayout = layout;
        if (view === 'canvas') fit();
      }
      ensureActiveNavVisible({ immediate: true });
    }, 120);
  });
  $('fit').onclick = () => fit();
  $('zoom-in').onclick = () => {
    const baseTarget = zoomSpring.getState().running ? zoomSpring.getState().target : zoom;
    setZoom(baseTarget + 0.15);
  };
  $('zoom-out').onclick = () => {
    const baseTarget = zoomSpring.getState().running ? zoomSpring.getState().target : zoom;
    setZoom(baseTarget - 0.15);
  };

  function validateImportText(text) {
    const errorEl = $('import-error');
    const importTextEl = $('import-text');
    const previewEl = $('import-preview');
    const confirmBtn = $('import-confirm');
    const raw = String(text ?? '');
    if (raw.trim() === '') {
      pendingImportResult = null;
      setFieldValidationError(importTextEl, 'import-error', false);
      if (errorEl) {
        errorEl.textContent = '';
        errorEl.classList.add('hidden');
      }
      if (previewEl) {
        previewEl.innerHTML = '';
        previewEl.classList.add('hidden');
      }
      if (confirmBtn) confirmBtn.disabled = true;
      return null;
    }

    const res = W.prepareImport(raw);
    if (!res.ok) {
      pendingImportResult = null;
      if (confirmBtn) confirmBtn.disabled = true;
      if (previewEl) {
        previewEl.innerHTML = '';
        previewEl.classList.add('hidden');
      }
      setFieldValidationError(importTextEl, 'import-error', true);
      if (errorEl) {
        const hasScenarioFailure =
          Array.isArray(res.failures) && res.failures.some(f => f && f.scenarioName);
        const items = hasScenarioFailure && res.error
          ? [esc(res.error)]
          : Array.isArray(res.failures) && res.failures.length > 0
            ? res.failures.slice(0, 5).map(f =>
                esc(
                  (f.scenarioName ? f.scenarioName + ': ' : '') +
                    (f.message || res.error)
                )
              )
            : [esc(res.error || 'Import failed validation.')];
        errorEl.innerHTML = items.join('<br>');
        errorEl.classList.remove('hidden');
      }
      return res;
    }

    pendingImportResult = res;
    setFieldValidationError(importTextEl, 'import-error', false);
    if (errorEl) {
      errorEl.textContent = '';
      errorEl.classList.add('hidden');
    }
    if (confirmBtn) confirmBtn.disabled = false;
    if (previewEl) {
      const p = res.preview;
      const digestHtml = p.digest
        ? '<p class="import-preview-note mono">Graph digest: ' + esc(p.digest.slice(0, 12)) + '…</p>'
        : '';
      const migratedHtml =
        p.migratedFrom === 0
          ? '<p class="import-preview-note">Legacy v0 format detected: will migrate cleanly to canonical v1.</p>'
          : '';
      const receiptHtml =
        p.receiptCount > 0
          ? '<div class="import-warning">' +
            esc(p.unverifiedReceiptWarning) +
            ' (' +
            esc(String(p.receiptCount)) +
            ' receipt' +
            (p.receiptCount === 1 ? '' : 's') +
            ')</div>'
          : '';
      const otherWarnings = (p.warnings || []).filter(w => w.code !== 'UNVERIFIED_EMPIRICAL_RECEIPT');
      const warningsHtml =
        otherWarnings.length > 0
          ? '<p class="import-preview-note">Warnings: ' +
            otherWarnings.slice(0, 4).map(w => esc(w.message)).join(' · ') +
            '</p>'
          : '';
      previewEl.innerHTML =
        '<div class="import-preview-title">' +
        esc(p.title) +
        '</div>' +
        '<div class="import-preview-stats">' +
        esc(
          p.nodeCount +
            ' variables · ' +
            p.edgeCount +
            ' relationships · ' +
            p.scenarioCount +
            ' scenarios'
        ) +
        '</div>' +
        migratedHtml +
        digestHtml +
        warningsHtml +
        receiptHtml;
      previewEl.classList.remove('hidden');
    }
    return res;
  }

  function openImportDialog(openerOverride) {
    const dlg = $('import-dialog');
    if (!dlg) return;
    lastImportOpener = openerOverride !== undefined ? openerOverride : document.activeElement;
    pendingImportResult = null;
    if ($('import-text')) {
      $('import-text').value = '';
      setFieldValidationError($('import-text'), 'import-error', false);
    }
    if ($('import-file')) $('import-file').value = '';
    if ($('import-error')) {
      $('import-error').textContent = '';
      $('import-error').classList.add('hidden');
    }
    if ($('import-preview')) {
      $('import-preview').innerHTML = '';
      $('import-preview').classList.add('hidden');
    }
    if ($('import-confirm')) $('import-confirm').disabled = true;
    dlg.showModal?.();
    if ($('import-text') && typeof $('import-text').focus === 'function') {
      $('import-text').focus();
    }
  }

  function closeImportDialog() {
    const dlg = $('import-dialog');
    if (dlg?.open) dlg.close?.();
    const opener = lastImportOpener;
    lastImportOpener = null;
    restoreFocusElement(opener);
  }

  if ($('import')) $('import').onclick = () => openImportDialog();
  if ($('close-import-dialog')) $('close-import-dialog').onclick = closeImportDialog;
  if ($('import-dialog')) {
    $('import-dialog').addEventListener?.('close', () => {
      const opener = lastImportOpener;
      lastImportOpener = null;
      restoreFocusElement(opener);
    });
  }
  if ($('import-text')) {
    $('import-text').addEventListener('input', () => {
      validateImportText($('import-text').value);
    });
  }
  if ($('import-validate')) {
    $('import-validate').onclick = () => {
      validateImportText($('import-text')?.value || '');
    };
  }
  if ($('import-file')) {
    $('import-file').addEventListener('change', ev => {
      const file = ev.target?.files?.[0];
      if (!file) return;
      if (typeof file.text === 'function') {
        Promise.resolve(file.text()).then(text => {
          if ($('import-text')) $('import-text').value = text;
          validateImportText(text);
        });
      } else if (typeof FileReader !== 'undefined') {
        const reader = new FileReader();
        reader.onload = () => {
          const text = String(reader.result || '');
          if ($('import-text')) $('import-text').value = text;
          validateImportText(text);
        };
        reader.readAsText(file);
      }
    });
  }
  if ($('import-confirm')) {
    $('import-confirm').onclick = () => {
      if (!pendingImportResult?.ok || !pendingImportResult.model) return;
      const check = W.validateAllScenarios(pendingImportResult.model);
      if (!check.ok) {
        validateImportText($('import-text')?.value || '');
        return;
      }
      cancelRipple();
      model = E.clone(pendingImportResult.model);
      recoveryState = null;
      lastInspectorError = '';
      renderRecoveryBanner();
      selection = {
        kind: 'node',
        id: model.nodes.find(n => n.id === 'ads')?.id ?? model.nodes[0]?.id,
      };
      activeScenarioId =
        model.scenarios.find(s => !isRefScenario(s))?.id ??
        refScenario()?.id ??
        'reference';
      syncActiveScenario();
      resetSensitivityState();
      clearSessionWorkbenches();
      save();
      pushHistory('Import model');
      renderAll();
      applyViewportFromModel(model);

      const importedTitle = model.meta?.title || 'model';
      closeImportDialog();
      toast('Imported ' + importedTitle);
    };
  }

  if ($('recovery-export')) {
    $('recovery-export').onclick = () => {
      if (!recoveryState) return;
      const raw = String(recoveryState.rawText ?? '');
      let ext = 'txt';
      let mime = 'text/plain;charset=utf-8';
      try {
        JSON.parse(raw);
        ext = 'json';
        mime = 'application/json';
      } catch {
        // Keep .txt for malformed JSON backup
      }
      downloadTextFile(raw, 'counterfactual-recovery-backup.' + ext, mime);
      toast('Raw backup downloaded');
    };
  }

  if ($('recovery-dismiss')) {
    $('recovery-dismiss').onclick = () => {
      cancelRipple();
      recoveryState = null;
      lastInspectorError = '';
      model = W.createSeedModelV1();
      selection = { kind: 'node', id: 'ads' };
      activeScenarioId = 'campaign';
      resetSensitivityState();
      clearSessionWorkbenches();
      save();
      history.reset(makeSnapshot(), 'Initial');
      syncHistoryButtons();
      renderRecoveryBanner();
      renderAll();
      fit({ immediate: true });
      toast('Started fresh workspace');
    };
  }

  $('reset').onclick = () => {
    if (practiceSandbox.active) {
      if (confirm('Reset this practice case to its initial synthetic seed model? Your real workspace is unaffected.')) {
        resetActivePracticeCase();
      }
      return;
    }
    const promptMsg = serverState.mode === 'server'
      ? 'Reset this server workspace to the worked example model?'
      : 'Reset all local model changes and scenarios?';
    if (confirm(promptMsg)) {
      cancelRipple();
      recoveryState = null;
      lastInspectorError = '';
      model = W.createSeedModelV1();
      selection = { kind: 'node', id: 'ads' };
      activeScenarioId = 'campaign';
      resetSensitivityState();
      clearSessionWorkbenches();
      renderRecoveryBanner();
      save();
      pushHistory('Reset model');
      switchView('canvas');
      fit();
    }
  };

  $('export').onclick = () => {
    const vpEl = $('viewport');
    const json = W.exportWorkspaceJson(model, {
      zoom,
      panX: vpEl?.scrollLeft || 0,
      panY: vpEl?.scrollTop || 0,
    });
    downloadTextFile(json, 'counterfactual-model.json', 'application/json');
    toast('Model exported');
  };

  function openWorkspaceDialog(openerOverride) {
    const dlg = $('workspace-dialog');
    if (!dlg || !serverState.available) return;
    if (!dlg.open) {
      lastWorkspaceOpener = openerOverride !== undefined ? openerOverride : document.activeElement;
    }
    const titleInput = $('workspace-title-input');
    const errEl = $('workspace-dialog-error');
    const srcCurrent = $('ws-source-current');
    setFieldValidationError(titleInput, 'workspace-dialog-error', false);
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
    if (titleInput) {
      const suggested = serverState.mode === 'server'
        ? (serverState.activeTitle || 'Workspace') + ' (Copy)'
        : (model?.meta?.title || 'Retail growth strategy');
      titleInput.value = suggested;
    }
    if (srcCurrent) srcCurrent.checked = true;
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', 'open');
    titleInput?.focus?.();
  }

  function closeWorkspaceDialog(opts = {}) {
    const dlg = $('workspace-dialog');
    const opener = lastWorkspaceOpener;
    lastWorkspaceOpener = null;
    if (dlg) {
      if (typeof dlg.close === 'function') {
        try { dlg.close(); } catch { /* ignore */ }
      }
      dlg.removeAttribute?.('open');
    }
    if (!opts.skipRestoreFocus) restoreFocusElement(opener);
  }

  function openAuthDialog(leadMessage, openerOverride) {
    const dlg = $('auth-dialog');
    if (!dlg || !serverState.available) return;
    if (!dlg.open) {
      lastAuthOpener = openerOverride !== undefined ? openerOverride : document.activeElement;
    }
    const leadEl = $('auth-dialog-lead');
    const errEl = $('auth-error');
    const passEl = $('auth-password');
    const userEl = $('auth-username');
    setFieldValidationError([userEl, passEl], 'auth-error', false);
    if (leadEl) {
      leadEl.textContent = leadMessage || 'Sign in with a local account to access your private server workspaces.';
    }
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
    if (passEl) passEl.value = '';
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', 'open');
    }
    userEl?.focus?.();
  }

  function closeAuthDialog(opts = {}) {
    const dlg = $('auth-dialog');
    const passEl = $('auth-password');
    const opener = lastAuthOpener;
    lastAuthOpener = null;
    if (passEl) passEl.value = '';
    if (dlg) {
      if (typeof dlg.close === 'function') {
        try { dlg.close(); } catch { /* ignore */ }
      }
      dlg.removeAttribute?.('open');
    }
    if (!opts.skipRestoreFocus) restoreFocusElement(opener);
  }

  function handleSessionExpired(message = 'Your session expired. Sign in again to continue.') {
    const ownerId = serverState.user?.id || null;
    if (!serverState.lockedDraft && ownerId && serverState.mode === 'server' && serverState.activeId) {
      const draft = serverState.queue?.getDraft();
      if (draft && draft.ownerId === ownerId) {
        serverState.lockedDraft = {
          ownerId,
          workspaceId: serverState.activeId,
          expectedRevision: serverState.queue?.getState()?.revision || 1,
          model: draft.model,
          title: draft.title,
        };
      }
    }
    clearAuthenticatedClientState({
      keepLockedDraft: Boolean(serverState.lockedDraft),
      statusLabel: 'Session expired',
    });
    openAuthDialog(message);
  }

  async function hydrateAuthenticatedSession(user, opts = {}) {
    if (!serverState.client || !user || !user.id) return;
    destroyPracticeSandboxForIdentityBoundary();
    const myEpoch = serverState.client.setIdentity(user, opts.csrfToken || null);
    serverState.user = user;

    // Discard any locked draft belonging to a different user immediately!
    if (serverState.lockedDraft && serverState.lockedDraft.ownerId !== user.id) {
      serverState.lockedDraft = null;
    }

    let list;
    try {
      list = await serverState.client.listWorkspaces(50);
    } catch (err) {
      if (!serverState.client || serverState.client.getIdentityEpoch() !== myEpoch || serverState.user?.id !== user.id) {
        return;
      }
      if (err && (err.status === 401 || err.code === 'UNAUTHENTICATED')) {
        handleSessionExpired('Your session expired. Sign in again to continue.');
        return;
      }
      list = { workspaces: [] };
    }
    if (!serverState.client || serverState.client.getIdentityEpoch() !== myEpoch || serverState.user?.id !== user.id) {
      return;
    }
    serverState.workspaces = Array.isArray(list?.workspaces) ? list.workspaces : [];

    // Restore per-user session workspace pointer only (never global unscoped localStorage!)
    let rememberedId = null;
    try {
      const sk = sessionWsKeyForUser(user.id);
      rememberedId = sk && typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(sk) : null;
    } catch {
      rememberedId = null;
    }

    const targetId =
      (serverState.lockedDraft && serverState.lockedDraft.ownerId === user.id && serverState.workspaces.some(w => w.id === serverState.lockedDraft.workspaceId)
        ? serverState.lockedDraft.workspaceId
        : null) ||
      (rememberedId && serverState.workspaces.some(w => w.id === rememberedId) ? rememberedId : null) ||
      (serverState.workspaces[0]?.id || null);

    if (targetId) {
      try {
        const loaded = await serverState.client.getWorkspace(targetId);
        if (!serverState.client || serverState.client.getIdentityEpoch() !== myEpoch || serverState.user?.id !== user.id) {
          return;
        }
        if (loaded?.workspace) {
          activateServerWorkspace(loaded.workspace, { silent: Boolean(opts.silent) });
          return;
        }
      } catch (err) {
        if (!serverState.client || serverState.client.getIdentityEpoch() !== myEpoch || serverState.user?.id !== user.id) {
          return;
        }
        if (err && (err.status === 401 || err.code === 'UNAUTHENTICATED')) {
          handleSessionExpired('Your session expired. Sign in again to continue.');
          return;
        }
      }
    }

    renderWorkspaceControls();
    renderSyncStatus(null);
    renderOnboardingBanner();
    const statusEl = $('save-state');
    if (statusEl) statusEl.textContent = 'Signed in · ' + user.username;
  }

  async function revalidateServerSession() {
    if (!serverState.available || !serverState.authRequired || !serverState.client) return;
    const prevUserId = serverState.user?.id || null;
    const prevEpoch = serverState.client.getIdentityEpoch();
    let sess;
    try {
      sess = await serverState.client.getSession();
    } catch {
      return; // Network outage is NOT authentication success or identity change.
    }
    if (serverState.client.getIdentityEpoch() !== prevEpoch) return;

    if (!sess.authenticated || !sess.user) {
      if (prevUserId) {
        handleSessionExpired('You were signed out or your session expired. Sign in again to continue.');
      }
      return;
    }

    if (prevUserId && sess.user.id !== prevUserId) {
      clearAuthenticatedClientState({ keepLockedDraft: false, statusLabel: 'Account changed' });
      await hydrateAuthenticatedSession(sess.user, { silent: false });
      toast('Switched to signed-in account @' + sess.user.username);
    } else if (!prevUserId && serverState.mode === 'signed-out') {
      closeAuthDialog();
      await hydrateAuthenticatedSession(sess.user, { silent: true });
    }
  }

  function wireServerWorkspaceControls() {
    const sel = $('workspace-select');
    const newBtn = $('workspace-new');
    const closeBtn = $('close-workspace-dialog');
    const cancelBtn = $('workspace-dialog-cancel');
    const form = $('workspace-dialog-form');
    const retryBtn = $('sync-retry');
    const reloadBtn = $('sync-reload');
    const copyBtn = $('sync-save-copy');
    const restoreBtn = $('sync-restore-draft');
    const discardBtn = $('sync-discard-draft');
    const exportBtn = $('sync-export');

    const authOpenBtn = $('auth-open-signin');
    const authSignOutBtn = $('auth-signout');
    const authCloseBtn = $('close-auth-dialog');
    const authOfflineBtn = $('auth-use-offline');
    const authForm = $('auth-login-form');

    if (authOpenBtn) authOpenBtn.onclick = () => openAuthDialog();
    if (authCloseBtn) authCloseBtn.onclick = () => closeAuthDialog();
    $('auth-dialog')?.addEventListener?.('close', () => {
      const passEl = $('auth-password');
      if (passEl) passEl.value = '';
      const opener = lastAuthOpener;
      lastAuthOpener = null;
      restoreFocusElement(opener);
    });
    if (authOfflineBtn) {
      authOfflineBtn.onclick = () => {
        closeAuthDialog();
        switchToBrowserLocalWorkspace();
      };
    }

    if (authForm) {
      authForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        if (!serverState.available || !serverState.client) return;
        const userEl = $('auth-username');
        const passEl = $('auth-password');
        const errEl = $('auth-error');
        const submitBtn = $('auth-submit');
        const username = String(userEl?.value || '').trim();
        const password = String(passEl?.value || '');
        if (passEl) passEl.value = '';
        if (!username || !password) {
          setFieldValidationError([!username ? userEl : null, !password ? passEl : null], 'auth-error', true);
          if (errEl) {
            errEl.textContent = 'Enter both username and password.';
            errEl.classList.remove('hidden');
          }
          return;
        }
        setFieldValidationError([userEl, passEl], 'auth-error', false);
        if (submitBtn) submitBtn.disabled = true;
        if (errEl) {
          errEl.textContent = '';
          errEl.classList.add('hidden');
        }
        try {
          const prevId = serverState.user?.id || null;
          const res = await serverState.client.login(username, password);
          if (prevId && prevId !== res.user.id) {
            clearAuthenticatedClientState({ keepLockedDraft: false, statusLabel: 'Account changed' });
          }
          closeAuthDialog();
          emitCrossTabAuthSignal('login');
          await hydrateAuthenticatedSession(res.user, { csrfToken: res.csrfToken, silent: true });
          toast('Signed in as @' + res.user.username);
        } catch (err) {
          setFieldValidationError([userEl, passEl], 'auth-error', true);
          if (errEl) {
            errEl.textContent = err?.message || 'Sign-in failed.';
            errEl.classList.remove('hidden');
          }
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      });
    }

    if (authSignOutBtn) {
      authSignOutBtn.onclick = async () => {
        if (!serverState.client || !serverState.user) return;
        if (serverState.mode === 'server' && serverState.queue?.isDirty()) {
          if (!confirm('You have unsaved edits. Sign out and discard unsaved changes? (Choose Cancel to save or export first.)')) {
            return;
          }
        }
        authSignOutBtn.disabled = true;
        try {
          await serverState.client.logout();
        } catch {
          // Always clear local authenticated state even if server unreachable.
        } finally {
          authSignOutBtn.disabled = false;
        }
        emitCrossTabAuthSignal('logout');
        clearAuthenticatedClientState({ keepLockedDraft: false, statusLabel: 'Signed out' });
        openAuthDialog('Signed out. Sign in again or use the browser-local workspace.');
      };
    }

    if (sel) {
      sel.addEventListener('change', async () => {
        const targetId = sel.value;
        if (practiceSandbox.active) {
          exitPracticeSandbox({ silent: true });
        }
        const currentVal = serverState.mode === 'server' && serverState.activeId ? serverState.activeId : '__local__';
        if (targetId === currentVal) return;

        if (serverState.mode === 'server' && serverState.queue?.isDirty()) {
          if (!confirm('You have unsaved server edits or a conflict. Switch workspace and discard unsaved changes?')) {
            sel.value = currentVal;
            return;
          }
        }

        const mySeq = ++workspaceSwitchSeq;
        const myEpoch = serverState.client ? serverState.client.getIdentityEpoch() : 0;
        const myUserId = serverState.user?.id || null;
        if (targetId === '__local__') {
          switchToBrowserLocalWorkspace();
          return;
        }
        try {
          const res = await serverState.client.getWorkspace(targetId);
          if (mySeq !== workspaceSwitchSeq) return;
          if (!serverState.client || serverState.client.getIdentityEpoch() !== myEpoch || serverState.user?.id !== myUserId) return;
          if (res?.workspace) {
            activateServerWorkspace(res.workspace);
          }
        } catch (err) {
          if (mySeq !== workspaceSwitchSeq) return;
          if (!serverState.client || serverState.client.getIdentityEpoch() !== myEpoch || serverState.user?.id !== myUserId) return;
          if (err && (err.status === 401 || err.code === 'UNAUTHENTICATED')) {
            handleSessionExpired('Your session expired. Sign in again to continue.');
            return;
          }
          sel.value = currentVal;
          toast(err?.message || 'Could not load workspace from local server');
        }
      });
    }

    if (newBtn) newBtn.onclick = () => openWorkspaceDialog();
    if (closeBtn) closeBtn.onclick = () => closeWorkspaceDialog();
    if (cancelBtn) cancelBtn.onclick = () => closeWorkspaceDialog();
    $('workspace-dialog')?.addEventListener?.('close', () => {
      const opener = lastWorkspaceOpener;
      lastWorkspaceOpener = null;
      restoreFocusElement(opener);
    });

    if (form) {
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        if (!serverState.available || !serverState.client) return;
        const myEpoch = serverState.client.getIdentityEpoch();
        const myUserId = serverState.user?.id || null;
        const titleInput = $('workspace-title-input');
        const errEl = $('workspace-dialog-error');
        const submitBtn = $('workspace-dialog-submit');
        const title = String(titleInput?.value || '').trim();
        if (!title) {
          setFieldValidationError(titleInput, 'workspace-dialog-error', true);
          if (errEl) {
            errEl.textContent = 'Enter a workspace title.';
            errEl.classList.remove('hidden');
          }
          return;
        }
        setFieldValidationError(titleInput, 'workspace-dialog-error', false);
        const useSeed = Boolean($('ws-source-seed')?.checked);
        if (submitBtn) submitBtn.disabled = true;
        try {
          const payload = useSeed
            ? { fromSeed: true, title }
            : { title, model: JSON.parse(W.exportWorkspaceJson(model, getCurrentViewportSnapshot())) };
          const created = await serverState.client.createWorkspace(payload);
          if (!serverState.client || serverState.client.getIdentityEpoch() !== myEpoch || serverState.user?.id !== myUserId) return;
          closeWorkspaceDialog();
          if (created?.workspace) {
            activateServerWorkspace(created.workspace);
            if (Array.isArray(created.warnings) && created.warnings.length > 0) {
              toast('Created workspace with ' + created.warnings.length + ' metadata notice(s)');
            }
          }
        } catch (err) {
          if (!serverState.client || serverState.client.getIdentityEpoch() !== myEpoch || serverState.user?.id !== myUserId) return;
          if (err && (err.status === 401 || err.code === 'UNAUTHENTICATED')) {
            closeWorkspaceDialog({ skipRestoreFocus: true });
            handleSessionExpired('Your session expired. Sign in again to continue.');
            return;
          }
          setFieldValidationError(titleInput, 'workspace-dialog-error', true);
          if (errEl) {
            errEl.textContent = err?.message || 'Failed to create workspace.';
            errEl.classList.remove('hidden');
          }
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      });
    }

    if (retryBtn) {
      retryBtn.onclick = async () => {
        if (!serverState.queue) return;
        const ok = await serverState.queue.retry();
        if (ok) toast('Saved to local server');
      };
    }

    if (reloadBtn) {
      reloadBtn.onclick = async () => {
        if (!serverState.client || !serverState.activeId) return;
        const myEpoch = serverState.client.getIdentityEpoch();
        const myUserId = serverState.user?.id || null;
        try {
          const res = await serverState.client.getWorkspace(serverState.activeId);
          if (!serverState.client || serverState.client.getIdentityEpoch() !== myEpoch || serverState.user?.id !== myUserId) return;
          if (res?.workspace) {
            activateServerWorkspace(res.workspace, { silent: true });
            toast('Reloaded server Rev ' + res.workspace.revision);
          }
        } catch (err) {
          if (!serverState.client || serverState.client.getIdentityEpoch() !== myEpoch || serverState.user?.id !== myUserId) return;
          if (err && (err.status === 401 || err.code === 'UNAUTHENTICATED')) {
            handleSessionExpired('Your session expired. Sign in again to continue.');
            return;
          }
          toast(err?.message || 'Failed to reload server workspace');
        }
      };
    }

    if (copyBtn) {
      copyBtn.onclick = async () => {
        if (!serverState.queue || !serverState.client || copyBtn.disabled) return;
        const myEpoch = serverState.client.getIdentityEpoch();
        const myUserId = serverState.user?.id || null;
        const nextTitle = (serverState.activeTitle || 'Workspace') + ' (Draft copy)';
        copyBtn.disabled = true;
        try {
          const created = await serverState.queue.saveDraftAsNew(nextTitle);
          if (!serverState.client || serverState.client.getIdentityEpoch() !== myEpoch || serverState.user?.id !== myUserId) return;
          if (created?.workspace) {
            activateServerWorkspace(created.workspace, { silent: true });
            toast('Saved draft as new workspace: ' + created.workspace.title);
          }
        } catch (err) {
          if (!serverState.client || serverState.client.getIdentityEpoch() !== myEpoch || serverState.user?.id !== myUserId) return;
          if (err && (err.status === 401 || err.code === 'UNAUTHENTICATED')) {
            handleSessionExpired('Your session expired. Sign in again to continue.');
            return;
          }
          toast(err?.message || 'Failed to save draft as new workspace');
        } finally {
          copyBtn.disabled = false;
        }
      };
    }

    if (restoreBtn) {
      restoreBtn.onclick = () => {
        const ld = serverState.lockedDraft;
        if (!ld || !serverState.user || ld.ownerId !== serverState.user.id) {
          serverState.lockedDraft = null;
          renderSyncStatus(serverState.queue?.getState() || null);
          return;
        }
        // Strictly refuse restoring a private server draft into browser-local localStorage!
        if (serverState.mode !== 'server' || serverState.activeId !== ld.workspaceId || !serverState.queue) {
          toast('Open the original server workspace or use Export draft JSON (never saved to browser-local storage)');
          return;
        }
        serverState.lockedDraft = null;
        model = E.clone(ld.model);
        selection = { kind: 'node', id: model.nodes.find(n => n.id === 'ads')?.id ?? model.nodes[0]?.id };
        activeScenarioId = model.scenarios.find(s => !isRefScenario(s))?.id ?? refScenario()?.id ?? 'reference';
        syncActiveScenario();
        renderAll();
        applyViewportFromModel(model);
        // Bind strictly to ld.expectedRevision so any newer server revision triggers an honest 409 conflict instead of blind overwrite!
        serverState.queue.bindWorkspace({
          id: ld.workspaceId,
          ownerId: serverState.user.id,
          title: ld.title || serverState.activeTitle,
          revision: ld.expectedRevision,
        });
        serverState.queue.enqueue({
          model: JSON.parse(W.exportWorkspaceJson(model, getCurrentViewportSnapshot())),
          title: ld.title || serverState.activeTitle,
        });
        toast('Restoring unsaved draft against Rev ' + ld.expectedRevision);
      };
    }

    if (discardBtn) {
      discardBtn.onclick = () => {
        serverState.lockedDraft = null;
        renderSyncStatus(serverState.queue?.getState() || null);
        toast('Discarded unsaved draft');
      };
    }

    if (exportBtn) {
      exportBtn.onclick = () => {
        const draft = (serverState.user && serverState.lockedDraft && serverState.lockedDraft.ownerId === serverState.user.id)
          ? serverState.lockedDraft
          : serverState.queue?.getDraft();
        const toExport = draft?.model || model;
        const json = W.exportWorkspaceJson(toExport, getCurrentViewportSnapshot());
        downloadTextFile(json, 'counterfactual-draft.json', 'application/json');
        toast('Unsaved draft exported as JSON');
      };
    }

    globalThis.addEventListener?.('beforeunload', (ev) => {
      if (serverState.mode === 'server' && serverState.queue?.isDirty()) {
        ev.preventDefault();
        ev.returnValue = '';
      }
    });

    globalThis.addEventListener?.('storage', (ev) => {
      if (ev && ev.key === AUTH_EVENT_KEY) {
        void revalidateServerSession();
      }
    });

    globalThis.addEventListener?.('pageshow', (ev) => {
      if (ev && ev.persisted) {
        void revalidateServerSession();
      }
    });

    globalThis.addEventListener?.('focus', () => {
      if (serverState.available && serverState.authRequired && serverState.user) {
        void revalidateServerSession();
      }
    });
  }

  async function initServerMode() {
    if (!WSClient || !WSClient.canProbeServer(globalThis.location, document)) {
      renderWorkspaceControls();
      renderOnboardingBanner();
      return;
    }
    const client = WSClient.createClient();
    const health = await client.probeHealth();
    if (!health.available) {
      renderWorkspaceControls();
      return;
    }

    // Remove any legacy unscoped Phase 5A active-workspace pointer from shared localStorage.
    try {
      localStorage.removeItem(LEGACY_ACTIVE_WS_KEY);
    } catch {
      // Ignore storage error
    }

    serverState.available = true;
    serverState.authRequired = health.mode === 'local-authenticated';
    serverState.client = client;
    serverState.queue = WSClient.createSaveQueue({
      client,
      onStatus: (qs) => renderSyncStatus(qs),
      onSaved: (ws) => {
        serverState.activeTitle = ws.title;
        updateWorkspaceSummaryInList(ws);
      },
      onAuthExpired: (expiredDraft) => {
        serverState.lockedDraft = expiredDraft;
        handleSessionExpired('Your session expired. Sign in again to recover or discard your unsaved draft.');
      },
    });

    if (serverState.authRequired) {
      serverState.mode = 'signed-out';
      try {
        const sess = await client.getSession();
        if (sess.authenticated && sess.user) {
          await hydrateAuthenticatedSession(sess.user, { silent: true });
          return;
        }
      } catch {
        // Stay signed out cleanly
      }
      renderWorkspaceControls();
      renderOnboardingBanner();
      const statusEl = $('save-state');
      if (statusEl) statusEl.textContent = 'Sign in required for server';
      openAuthDialog();
      return;
    }

    renderWorkspaceControls();
    renderOnboardingBanner();
  }

  // =========================================================================
  // Phase 6: Explainable Decision Brief Controller
  // =========================================================================

  function buildCopilotContext() {
    let empStale = false;
    if (empiricalSession.result && Est && typeof Est.isReceiptStale === 'function') {
      try {
        if (!empiricalSession.dataset) {
          empStale = true;
        } else {
          const s = Est.isReceiptStale(
            empiricalSession.result,
            empiricalSession.dataset,
            getEmpiricalModel(),
            buildEmpiricalSpec()
          );
          empStale = Boolean(s && s.stale);
        }
      } catch {
        empStale = false;
      }
    }
    let optStale = false;
    if (optimizerSession.result && Opt && typeof Opt.isResultStale === 'function') {
      try {
        const built = buildOptimizerConfig();
        optStale = !built.ok || Boolean(Opt.isResultStale(model, built.config, optimizerSession.result));
      } catch {
        optStale = false;
      }
    }
    const expPlanStale = typeof isExperimentPlanDraftStale === 'function' ? isExperimentPlanDraftStale() : false;
    let expAnalysisStale = expPlanStale;
    if (!expAnalysisStale && experimentSession.analysisResult && Exp && typeof Exp.isAnalysisStale === 'function') {
      try {
        expAnalysisStale = Boolean(
          Exp.isAnalysisStale(experimentSession.analysisResult, {
            dataset: experimentSession.dataset,
            planResult: experimentSession.planResult,
            mapping: getExperimentMappingFromSession(),
          })
        );
      } catch {
        expAnalysisStale = false;
      }
    }
    return {
      model,
      activeScenarioId,
      selection,
      sensitivityState,
      empiricalSession,
      optimizerSession,
      experimentSession,
      empiricalStale: empStale,
      optimizerStale: optStale,
      experimentPlanStale: expPlanStale,
      experimentAnalysisStale: expAnalysisStale,
    };
  }

  function renderCopilotPanel() {
    const body = $('copilot-body');
    if (!body || !CopilotUI) return;
    const isAuthServer = !practiceSandbox.active && Boolean(serverState.available && serverState.client && serverState.user);
    const stale = Boolean(copilotState.brief && Copilot && Copilot.isBriefStale(copilotState.brief, buildCopilotContext()));
    body.innerHTML = CopilotUI.renderDecisionBrief(copilotState.brief, {
      stale,
      loading: copilotState.loading,
      error: copilotState.error,
      modelStatus: isAuthServer ? copilotState.status : null,
      serverAuthenticated: isAuthServer,
      previewPayload: copilotState.previewPayload,
    });
  }

  function syncCopilotStaleState() {
    const dlg = $('copilot-dialog');
    if (!dlg || !dlg.open || !copilotState.brief || !Copilot) return;
    renderCopilotPanel();
  }

  function refreshCopilotBrief(intentOverride) {
    if (!Copilot) return;
    if (copilotState.abortController) {
      try { copilotState.abortController.abort(); } catch { /* ignore */ }
      copilotState.abortController = null;
    }
    copilotState.reqSeq += 1;
    copilotState.loading = false;
    copilotState.error = '';

    const intentSelect = $('copilot-intent');
    const chosenIntent = intentOverride || intentSelect?.value || copilotState.intent || 'explain_selection';
    copilotState.intent = Copilot.INTENTS.includes(chosenIntent) ? chosenIntent : 'explain_selection';
    if (intentSelect) intentSelect.value = copilotState.intent;

    const snapshot = Copilot.buildEvidenceSnapshot(buildCopilotContext());
    copilotState.snapshot = snapshot;
    copilotState.previewPayload = Copilot.buildModelPayload(snapshot, copilotState.intent);
    copilotState.brief = Copilot.buildDecisionBrief(snapshot, copilotState.intent);
    renderCopilotPanel();
  }

  async function refreshCopilotServerStatusIfAuth() {
    if (!serverState.available || !serverState.client || !serverState.user) {
      copilotState.status = null;
      return;
    }
    const reqEpoch = serverState.client.getIdentityEpoch();
    const reqUserId = serverState.user.id;
    try {
      const st = await serverState.client.getCopilotStatus();
      if (serverState.client.getIdentityEpoch() !== reqEpoch || serverState.user?.id !== reqUserId) return;
      copilotState.status = st;
      if ($('copilot-dialog')?.open) renderCopilotPanel();
    } catch {
      if (serverState.client.getIdentityEpoch() !== reqEpoch || serverState.user?.id !== reqUserId) return;
      copilotState.status = null;
    }
  }

  function openCopilotDialog(intentOverride, openerOverride) {
    const dlg = $('copilot-dialog');
    if (!dlg || !Copilot) return;
    if (!dlg.open) {
      lastCopilotOpener = openerOverride !== undefined ? openerOverride : document.activeElement;
    }
    let defaultIntent = intentOverride;
    if (!defaultIntent) {
      if (view === 'experiments') defaultIntent = 'explain_experiment';
      else if (view === 'evidence' && empiricalSession.result) defaultIntent = 'interpret_empirical';
      else if (view === 'evidence') defaultIntent = 'challenge_assumptions';
      else if (view === 'scenario' && optimizerSession.result) defaultIntent = 'explain_optimizer';
      else defaultIntent = 'explain_selection';
    }
    refreshCopilotBrief(defaultIntent);
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute?.('open', '');
    }
    $('copilot-intent')?.focus?.();
    if (!practiceSandbox.active && serverState.available && serverState.client && serverState.user) {
      void refreshCopilotServerStatusIfAuth();
    }
  }

  function closeCopilotDialog(opts = {}) {
    if (copilotState.abortController) {
      try { copilotState.abortController.abort(); } catch { /* ignore */ }
      copilotState.abortController = null;
    }
    copilotState.loading = false;
    const dlg = $('copilot-dialog');
    const opener = lastCopilotOpener;
    lastCopilotOpener = null;
    if (dlg) {
      if (typeof dlg.close === 'function') {
        try { dlg.close(); } catch { /* ignore */ }
      }
      dlg.removeAttribute?.('open');
    }
    if (!opts.skipRestoreFocus) restoreFocusElement(opener);
  }

  async function runLocalModelAssist() {
    if (copilotState.loading) return;
    if (practiceSandbox.active) {
      copilotState.error = 'Practice sandbox uses deterministic Evidence-Only briefs.';
      renderCopilotPanel();
      return;
    }
    if (!Copilot || !serverState.available || !serverState.client || !serverState.user) {
      copilotState.error = 'Local model mode requires an authenticated local server session.';
      renderCopilotPanel();
      return;
    }
    if (!copilotState.status || !copilotState.status.configured) {
      copilotState.error = 'Local model not connected. Evidence-only brief remains active.';
      renderCopilotPanel();
      return;
    }

    refreshCopilotBrief(copilotState.intent);
    const snap = copilotState.snapshot;
    const payload = copilotState.previewPayload;
    const intent = copilotState.intent;
    const reqEpoch = serverState.client.getIdentityEpoch();
    const reqUserId = serverState.user.id;
    const reqSeq = ++copilotState.reqSeq;
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    copilotState.abortController = ac;
    copilotState.loading = true;
    copilotState.error = '';
    renderCopilotPanel();

    try {
      const res = await serverState.client.requestCopilotAssist(
        {
          workspaceId: serverState.mode === 'server' && serverState.activeId ? serverState.activeId : undefined,
          intent,
          snapshotFingerprint: snap.fingerprint,
          payload,
        },
        ac ? { signal: ac.signal } : null
      );
      if (
        copilotState.reqSeq !== reqSeq ||
        serverState.client.getIdentityEpoch() !== reqEpoch ||
        serverState.user?.id !== reqUserId
      ) {
        return;
      }
      // Re-check semantic freshness before displaying model-assisted selection
      if (Copilot.computeCopilotFingerprint(buildCopilotContext()) !== snap.fingerprint) {
        copilotState.loading = false;
        copilotState.abortController = null;
        copilotState.brief = Copilot.buildDecisionBrief(snap, intent, {
          fallbackReason: 'STALE_SNAPSHOT_MISMATCH',
          fallbackMessage: 'Workspace changed while local model was running; discarded stale model reply.',
        });
        renderCopilotPanel();
        return;
      }
      copilotState.loading = false;
      copilotState.abortController = null;
      copilotState.brief = Copilot.buildDecisionBrief(snap, intent, {
        modelSelection: res && res.fallback === false ? res.selection : null,
        provider: res ? res.provider : null,
        fallbackReason: res && res.fallback ? (res.reason || 'MODEL_OUTPUT_REJECTED') : null,
        fallbackMessage: res && res.fallback ? res.message : null,
      });
      renderCopilotPanel();
    } catch (err) {
      if (
        copilotState.reqSeq !== reqSeq ||
        serverState.client.getIdentityEpoch() !== reqEpoch ||
        serverState.user?.id !== reqUserId
      ) {
        return;
      }
      copilotState.loading = false;
      copilotState.abortController = null;
      if (err && (err.isUnauthenticated || err.status === 401 || err.code === 'UNAUTHENTICATED')) {
        handleSessionExpired('Your session expired. Sign in again to continue.');
        return;
      }
      const isCancelled = err && err.code === 'REQUEST_ABORTED';
      copilotState.error = isCancelled
        ? 'Local model request cancelled. Showing deterministic evidence brief.'
        : (err && err.message ? err.message : 'Local model request failed. Showing deterministic evidence brief.');
      copilotState.brief = Copilot.buildDecisionBrief(snap, intent);
      renderCopilotPanel();
    }
  }

  function wireCopilotControls() {
    const openBtn = $('open-copilot');
    const closeBtn = $('close-copilot-dialog');
    const refreshBtn = $('copilot-refresh');
    const intentSel = $('copilot-intent');
    const body = $('copilot-body');

    const dlg = $('copilot-dialog');
    if (openBtn) openBtn.onclick = () => openCopilotDialog();
    if (closeBtn) closeBtn.onclick = () => closeCopilotDialog();
    if (dlg) {
      dlg.addEventListener?.('close', () => {
        if (copilotState.abortController) {
          try { copilotState.abortController.abort(); } catch { /* ignore */ }
          copilotState.abortController = null;
        }
        copilotState.loading = false;
        const opener = lastCopilotOpener;
        lastCopilotOpener = null;
        restoreFocusElement(opener);
      });
    }
    if (refreshBtn) refreshBtn.onclick = () => refreshCopilotBrief();
    if (intentSel) intentSel.onchange = () => refreshCopilotBrief(intentSel.value);

    if (body) {
      body.onclick = (ev) => {
        const target = ev.target && ev.target.closest ? ev.target.closest('button') : null;
        if (!target) return;
        if (target.id === 'copilot-export-md') {
          if (!copilotState.brief || !CopilotUI || typeof CopilotUI.renderDecisionBriefMarkdown !== 'function') return;
          const stale = Boolean(Copilot && Copilot.isBriefStale(copilotState.brief, buildCopilotContext()));
          const md = CopilotUI.renderDecisionBriefMarkdown(copilotState.brief, copilotState.snapshot, {
            workspaceTitle: model.meta?.title,
            isPracticeSandbox: practiceSandbox.active,
            stale,
          });
          const slug = slugifyFilename(model.meta?.title, 'counterfactual');
          downloadTextFile(md, slug + '-decision-brief.md', 'text/markdown;charset=utf-8');
          toast('Decision brief exported (.md)');
          return;
        }
        if (target.id === 'copilot-run-model') {
          void runLocalModelAssist();
          return;
        }
        if (target.id === 'copilot-cancel-model') {
          if (copilotState.abortController) {
            try { copilotState.abortController.abort(); } catch { /* ignore */ }
          }
          return;
        }
        const jumpView = target.getAttribute('data-copilot-jump-view');
        if (jumpView && ['canvas', 'scenario', 'evidence', 'experiments'].includes(jumpView)) {
          const jumpSection = target.getAttribute('data-copilot-jump-section');
          const jumpNode = target.getAttribute('data-copilot-jump-node');
          const jumpEdge = target.getAttribute('data-copilot-jump-edge');
          closeCopilotDialog({ skipRestoreFocus: true });
          switchView(jumpView);
          if (jumpNode && model.nodes.some(n => n.id === jumpNode)) {
            selectItem('node', jumpNode);
          } else if (jumpEdge && model.edges.some(e => e.id === jumpEdge)) {
            selectItem('edge', jumpEdge);
          }
          if (jumpSection) {
            focusSection(jumpSection);
          }
        }
      };
    }
  }

  // =========================================================================
  // Phase 7: Interactive Learning, Business Cases & Isolated Practice Sandbox
  // =========================================================================

  function buildLearningLiveContext() {
    const copCtx = buildCopilotContext();
    return Object.assign({}, copCtx, { view });
  }

  function renderOnboardingBanner() {
    const el = $('onboarding-banner');
    if (!el || !LearnUI || !LearnCases) return;
    if (practiceSandbox.active || practiceSandbox.onboardingDismissed) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    let hasSavedLocal = false;
    try {
      hasSavedLocal = Boolean(localStorage.getItem(MODEL_KEY));
    } catch {
      hasSavedLocal = false;
    }
    const isSavedServerWs = serverState.mode === 'server' && Boolean(serverState.activeId);
    if (hasSavedLocal || isSavedServerWs || serverState.mode === 'signed-out') {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.innerHTML = LearnUI.renderFirstRunIntro();
    el.classList.remove('hidden');
    if ($('onboarding-start-c1')) {
      $('onboarding-start-c1').onclick = () => enterPracticeCase('case_1_retail_foundations');
    }
    if ($('onboarding-browse')) {
      $('onboarding-browse').onclick = () => openLearnDialog();
    }
    if ($('onboarding-dismiss')) {
      $('onboarding-dismiss').onclick = () => {
        practiceSandbox.onboardingDismissed = true;
        renderOnboardingBanner();
        restoreFocusElement($('view-title'));
      };
    }
  }

  function captureLearnDockFocus(dock) {
    const ae = document.activeElement;
    if (!ae || !dock || !dock.contains(ae)) return null;
    if (ae.id) return { kind: 'id', value: ae.id };
    const gotoVal = ae.getAttribute?.('data-learn-goto');
    if (gotoVal !== null && gotoVal !== undefined) return { kind: 'goto', value: String(gotoVal) };
    if (String(ae.tagName || '').toUpperCase() === 'INPUT' && ae.getAttribute?.('name') === 'learn-choice') {
      return { kind: 'choice', value: String(ae.value || '') };
    }
    return { kind: 'fallback' };
  }

  function restoreLearnDockFocus(dock, token) {
    if (!token || !dock) return;
    let target = null;
    if (token.kind === 'id') {
      const candidate = $(token.value);
      if (candidate && dock.contains(candidate) && !candidate.disabled) {
        target = candidate;
      } else if (token.value === 'learn-prev' && $('learn-next') && !$('learn-next').disabled) {
        target = $('learn-next');
      } else if (token.value === 'learn-next' && $('learn-prev') && !$('learn-prev').disabled) {
        target = $('learn-prev');
      }
    } else if (token.kind === 'goto') {
      const candidate = dock.querySelector('button[data-learn-goto="' + token.value + '"]');
      if (candidate && !candidate.disabled) target = candidate;
    } else if (token.kind === 'choice') {
      const candidate = [...dock.querySelectorAll('input[name="learn-choice"]')].find(
        el => el.value === token.value && !el.disabled
      );
      if (candidate) target = candidate;
    }
    if (!target) {
      target = [...dock.querySelectorAll('button, input, select, textarea')].find(el => !el.disabled) || null;
    }
    restoreFocusElement(target);
  }

  function renderLearnDock() {
    const dock = $('learn-dock');
    if (!dock || !LearnUI || !LearnCases || !LearnEngine) return;
    const dockFocus = captureLearnDockFocus(dock);
    if (!practiceSandbox.active || !practiceSandbox.caseId || !practiceSandbox.session) {
      dock.innerHTML = '';
      dock.classList.add('hidden');
      dock.classList.remove('learn-dock-is-collapsed');
      return;
    }
    const caseDef = LearnCases.getCaseById(practiceSandbox.caseId);
    if (!caseDef) {
      dock.innerHTML = '';
      dock.classList.add('hidden');
      dock.classList.remove('learn-dock-is-collapsed');
      return;
    }
    const progress = LearnEngine.summarizeProgress(practiceSandbox.session, caseDef);
    const canSaveServerCopy = Boolean(serverState.available && serverState.client && serverState.user);
    dock.innerHTML = LearnUI.renderLessonDock(caseDef, practiceSandbox.session, progress, {
      canSaveServerCopy,
      collapsed: practiceSandbox.dockCollapsed,
    });
    dock.classList.remove('hidden');
    dock.classList.toggle('learn-dock-is-collapsed', Boolean(practiceSandbox.dockCollapsed));
    restoreLearnDockFocus(dock, dockFocus);
  }

  function syncLearningStaleState() {
    if (!practiceSandbox.active || !practiceSandbox.caseId || !practiceSandbox.session || !LearnCases || !LearnEngine) return;
    const caseDef = LearnCases.getCaseById(practiceSandbox.caseId);
    if (!caseDef) return;
    const updated = LearnEngine.syncStaleCheckpoints(practiceSandbox.session, caseDef, buildLearningLiveContext());
    if (updated !== practiceSandbox.session) {
      practiceSandbox.session = updated;
      renderLearnDock();
    }
  }

  function openLearnDialog(memoCaseId, openerOverride) {
    const dlg = $('learn-dialog');
    const body = $('learn-dialog-body');
    if (!dlg || !body || !LearnCases || !LearnUI) return;
    if (!dlg.open) {
      lastLearnOpener = openerOverride !== undefined ? openerOverride : document.activeElement;
    }
    if (memoCaseId) {
      const c = LearnCases.getCaseById(memoCaseId);
      if (c) {
        const prog = practiceSandbox.active && practiceSandbox.caseId === c.id && practiceSandbox.session && LearnEngine
          ? LearnEngine.summarizeProgress(practiceSandbox.session, c)
          : null;
        body.innerHTML = LearnUI.renderDecisionMemoView(c, prog);
      }
    } else {
      const dirtyWarn = !practiceSandbox.active && serverState.mode === 'server' && Boolean(serverState.queue?.isDirty());
      body.innerHTML = LearnUI.renderCaseLibrary(LearnCases.listCases(), {
        activeCaseId: practiceSandbox.active ? practiceSandbox.caseId : null,
        challengeMode: practiceSandbox.challengeMode,
        dirtyDraftWarning: dirtyWarn,
      });
    }
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute?.('open', '');
    }
    const firstBtn = body.querySelector('button, input') || $('close-learn-dialog');
    restoreFocusElement(firstBtn);
  }

  function closeLearnDialog(opts = {}) {
    const dlg = $('learn-dialog');
    const opener = lastLearnOpener;
    lastLearnOpener = null;
    if (dlg) {
      if (typeof dlg.close === 'function') {
        try { dlg.close(); } catch { /* ignore */ }
      }
      dlg.removeAttribute?.('open');
    }
    if (!opts.skipRestoreFocus) restoreFocusElement(opener);
  }

  function enterPracticeCase(caseId) {
    if (!LearnCases || !LearnEngine) return false;
    const caseDef = LearnCases.getCaseById(caseId);
    if (!caseDef) return false;

    if (!practiceSandbox.active) {
      const qState = serverState.mode === 'server' && serverState.queue ? serverState.queue.getState() : null;
      if (qState && qState.inFlight) {
        toast('Wait for the active save to finish before entering practice mode.');
        return false;
      }
      if (qState && qState.dirty) {
        if (!confirm('You have an unsaved server draft or sync conflict. Enter practice sandbox? Your draft stays preserved until you exit.')) {
          return false;
        }
      }
      practiceSandbox.savedOrigin = {
        modelJson: W.exportWorkspaceJson(model, getCurrentViewportSnapshot()),
        selection: selection ? { kind: selection.kind, id: selection.id } : null,
        activeScenarioId,
        recoveryState: recoveryState ? Object.assign({}, recoveryState) : null,
        serverMode: serverState.mode,
      };
    }

    cancelRipple();
    closeLearnDialog({ skipRestoreFocus: true });
    clearCopilotState({ closeDialog: true, clearStatus: false });
    resetSensitivityState();
    clearSessionWorkbenches();

    const seed = LearnCases.getCaseSeedModel(caseId);
    practiceSandbox.active = true;
    practiceSandbox.caseId = caseId;
    practiceSandbox.dockCollapsed = false;
    practiceSandbox.session = LearnEngine.createLessonSession(caseDef, {
      challengeMode: practiceSandbox.challengeMode,
    });

    model = seed;
    recoveryState = null;
    lastInspectorError = '';
    selection = { kind: 'node', id: model.nodes[0]?.id };
    activeScenarioId = model.scenarios.find(s => !isRefScenario(s))?.id ?? refScenario()?.id ?? 'reference';
    syncActiveScenario();
    history.reset(makeSnapshot(), 'Started practice: ' + caseDef.title);
    syncHistoryButtons();
    renderOnboardingBanner();
    renderSyncStatus(serverState.queue?.getState());
    renderLearnDock();
    renderAll();

    if (caseId === 'case_4_sahyadri_experiments') {
      seedCase4ExperimentDefaults(false);
    }

    const firstStep = LearnEngine.getCurrentStep(practiceSandbox.session, caseDef);
    if (firstStep && firstStep.targetView) {
      switchView(firstStep.targetView);
      if (firstStep.targetSectionId) focusSection(firstStep.targetSectionId);
    }
    fit({ immediate: true });
    toast('Entered practice sandbox: ' + caseDef.title);
    return true;
  }

  function resetActivePracticeCase() {
    if (!practiceSandbox.active || !practiceSandbox.caseId) return;
    const cid = practiceSandbox.caseId;
    const caseDef = LearnCases.getCaseById(cid);
    if (!caseDef) return;
    cancelRipple();
    clearCopilotState({ closeDialog: true, clearStatus: false });
    resetSensitivityState();
    clearSessionWorkbenches();
    model = LearnCases.getCaseSeedModel(cid);
    selection = { kind: 'node', id: model.nodes[0]?.id };
    activeScenarioId = model.scenarios.find(s => !isRefScenario(s))?.id ?? refScenario()?.id ?? 'reference';
    syncActiveScenario();
    practiceSandbox.session = LearnEngine.createLessonSession(caseDef, {
      challengeMode: practiceSandbox.challengeMode,
    });
    if (cid === 'case_4_sahyadri_experiments') {
      seedCase4ExperimentDefaults(false);
    }
    history.reset(makeSnapshot(), 'Reset practice case');
    syncHistoryButtons();
    renderLearnDock();
    renderAll();
    fit({ immediate: true });
    toast('Practice case reset to seed model');
  }

  function exitPracticeSandbox(opts = {}) {
    if (!practiceSandbox.active) return;
    const origin = practiceSandbox.savedOrigin;
    cancelRipple();
    practiceSandbox.active = false;
    practiceSandbox.caseId = null;
    practiceSandbox.session = null;
    practiceSandbox.savedOrigin = null;
    practiceSandbox.dockCollapsed = false;

    clearCopilotState({ closeDialog: true, clearStatus: false });
    resetSensitivityState();
    clearSessionWorkbenches();
    renderLearnDock();

    if (origin && origin.modelJson) {
      try {
        model = JSON.parse(origin.modelJson);
      } catch {
        model = W.createSeedModelV1();
      }
      recoveryState = origin.recoveryState;
      serverState.mode = origin.serverMode;
      selection = origin.selection || { kind: 'node', id: model.nodes[0]?.id };
      activeScenarioId = origin.activeScenarioId || (model.scenarios.find(s => !isRefScenario(s))?.id ?? 'reference');
      syncActiveScenario();
    }

    history.reset(makeSnapshot(), 'Returned to workspace');
    syncHistoryButtons();
    renderRecoveryBanner();
    renderSyncStatus(serverState.queue?.getState());
    renderWorkspaceControls();
    renderOnboardingBanner();
    renderAll();
    applyViewportFromModel(model);
    if (!opts.silent) {
      restoreFocusElement($('open-learn'));
      toast('Exited practice sandbox; original workspace restored');
    }
  }

  async function savePracticeCopyAsNewWorkspace() {
    if (!practiceSandbox.active || !serverState.available || !serverState.client || !serverState.user) return;
    const caseDef = LearnCases.getCaseById(practiceSandbox.caseId);
    const title = ((caseDef && caseDef.title) || 'Practice case') + ' (Practice copy)';
    const reqEpoch = serverState.client.getIdentityEpoch();
    const reqUserId = serverState.user.id;
    try {
      const snapshot = JSON.parse(W.exportWorkspaceJson(model, getCurrentViewportSnapshot()));
      const res = await serverState.client.createWorkspace({ title: title.slice(0, 160), model: snapshot });
      if (serverState.client.getIdentityEpoch() !== reqEpoch || serverState.user?.id !== reqUserId) return;
      if (res && res.workspace) {
        // Exit practice sandbox cleanly and activate the new workspace (prior workspace remains untouched on server)
        practiceSandbox.active = false;
        practiceSandbox.caseId = null;
        practiceSandbox.session = null;
        practiceSandbox.savedOrigin = null;
        renderLearnDock();
        serverState.workspaces = [
          {
            id: res.workspace.id,
            title: res.workspace.title,
            revision: res.workspace.revision,
            graphDigest: res.workspace.graphDigest,
            updatedAt: res.workspace.updatedAt,
          },
          ...serverState.workspaces.filter(w => w.id !== res.workspace.id),
        ];
        activateServerWorkspace(res.workspace);
        toast('Saved practice copy as "' + res.workspace.title + '"');
      }
    } catch (err) {
      if (serverState.client.getIdentityEpoch() !== reqEpoch || serverState.user?.id !== reqUserId) return;
      if (err && (err.isUnauthenticated || err.status === 401 || err.code === 'UNAUTHENTICATED')) {
        handleSessionExpired('Your session expired. Sign in again to save a copy.');
        return;
      }
      toast(err?.message || 'Could not save practice copy.');
    }
  }

  function seedCase4ExperimentDefaults(onlyIfBlank) {
    const defaults = {
      'exp-objective': 'Measure weekly revenue lift from guided onboarding checklist (synthetic Case 4)',
      'exp-estimand': 'ITT average treatment effect (Treatment vs Control)',
      'exp-unit': 'account',
      'exp-primary-outcome': 'Weekly account revenue',
      'exp-outcome-unit': 'USD',
      'exp-treatment-label': 'Guided onboarding',
      'exp-control-label': 'Standard onboarding',
    };
    for (const [id, val] of Object.entries(defaults)) {
      const el = $(id);
      if (el && (!onlyIfBlank || !String(el.value || '').trim())) {
        el.value = val;
      }
    }
    if (!onlyIfBlank) {
      if ($('exp-mde')) $('exp-mde').value = '2';
      if ($('exp-sd')) $('exp-sd').value = '10';
      if ($('exp-power')) $('exp-power').value = '0.8';
      if ($('exp-attrition')) $('exp-attrition').value = '0';
    }
  }

  function loadCase4SrmDatasetIntoExperiments() {
    if (!LearnCases) return;
    const ds = LearnCases.getCaseDatasets('case_4_sahyadri_experiments');
    if (!ds || !ds.srmBroken || !ds.srmBroken.dataset) return;
    seedCase4ExperimentDefaults(true);
    experimentSession.dataset = ds.srmBroken.dataset;
    experimentSession.profiles = D && typeof D.profileColumns === 'function' ? D.profileColumns(ds.srmBroken.dataset) : null;
    experimentSession.filename = ds.srmBroken.label;
    experimentSession.isSyntheticDemo = true;
    experimentSession.dataError = '';
    experimentSession.mapping = Object.assign({}, experimentSession.mapping, ds.srmBroken.mapping);
    experimentSession.analysisResult = null;
    switchView('experiments');
    renderExperiments();
    focusSection('exp-analysis-section');
    toast('Loaded Case 4 SRM-skewed dataset (300/200, synthetic) into session memory');
  }

  function wireLearningControls() {
    const openBtn = $('open-learn');
    const closeBtn = $('close-learn-dialog');
    const dlgBody = $('learn-dialog-body');
    const dock = $('learn-dock');

    if (openBtn) openBtn.onclick = () => openLearnDialog();
    if (closeBtn) closeBtn.onclick = () => closeLearnDialog();
    $('learn-dialog')?.addEventListener?.('close', () => {
      const opener = lastLearnOpener;
      lastLearnOpener = null;
      restoreFocusElement(opener);
    });

    if (dlgBody) {
      dlgBody.addEventListener('change', (ev) => {
        if (ev.target && ev.target.id === 'learn-challenge-mode') {
          practiceSandbox.challengeMode = Boolean(ev.target.checked);
        }
      });
      dlgBody.onclick = (ev) => {
        const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
        if (!btn) return;
        const startId = btn.getAttribute('data-learn-start');
        if (startId) {
          enterPracticeCase(startId);
          return;
        }
        const memoId = btn.getAttribute('data-learn-memo');
        if (memoId) {
          openLearnDialog(memoId);
          return;
        }
        if (btn.id === 'learn-back-to-library') {
          openLearnDialog();
        }
      };
    }

    if (dock) {
      dock.addEventListener('submit', (ev) => {
        if (ev.target && ev.target.id === 'learn-knowledge-form') {
          ev.preventDefault();
          if (!practiceSandbox.active || !LearnCases || !LearnEngine) return;
          const caseDef = LearnCases.getCaseById(practiceSandbox.caseId);
          const step = LearnEngine.getCurrentStep(practiceSandbox.session, caseDef);
          if (!step || step.kind !== 'knowledge') return;
          let answer = '';
          if (step.question.inputType === 'choice') {
            const checked = dock.querySelector('input[name="learn-choice"]:checked');
            answer = checked ? checked.value : '';
          } else {
            const numEl = $('learn-num-input');
            answer = numEl ? numEl.value : '';
          }
          const res = LearnEngine.submitKnowledgeStep(practiceSandbox.session, caseDef, answer);
          practiceSandbox.session = res.session;
          renderLearnDock();
        }
      });

      dock.onclick = (ev) => {
        const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
        if (!btn || !practiceSandbox.active || !LearnCases || !LearnEngine) return;
        const caseDef = LearnCases.getCaseById(practiceSandbox.caseId);
        if (!caseDef) return;

        const gotoIdx = btn.getAttribute('data-learn-goto');
        if (gotoIdx !== null) {
          practiceSandbox.session = LearnEngine.goToStep(practiceSandbox.session, caseDef, Number(gotoIdx));
          renderLearnDock();
          return;
        }
        if (btn.id === 'learn-check-action') {
          const res = LearnEngine.checkCurrentActionStep(practiceSandbox.session, caseDef, buildLearningLiveContext());
          practiceSandbox.session = res.session;
          renderLearnDock();
          return;
        }
        if (btn.id === 'learn-goto-target') {
          const step = LearnEngine.getCurrentStep(practiceSandbox.session, caseDef);
          if (step && step.targetView) {
            switchView(step.targetView);
            if (step.targetNodeId && model.nodes.some(n => n.id === step.targetNodeId)) {
              selectItem('node', step.targetNodeId);
            }
            if (step.targetSectionId) focusSection(step.targetSectionId);
          }
          return;
        }
        if (btn.id === 'learn-load-c4-srm') {
          loadCase4SrmDatasetIntoExperiments();
          return;
        }
        if (btn.id === 'learn-prev') {
          practiceSandbox.session = LearnEngine.goToStep(practiceSandbox.session, caseDef, practiceSandbox.session.currentIndex - 1);
          renderLearnDock();
          return;
        }
        if (btn.id === 'learn-next') {
          practiceSandbox.session = LearnEngine.goToStep(practiceSandbox.session, caseDef, practiceSandbox.session.currentIndex + 1);
          renderLearnDock();
          return;
        }
        if (btn.id === 'learn-skip') {
          practiceSandbox.session = LearnEngine.skipStep(practiceSandbox.session, caseDef);
          renderLearnDock();
          return;
        }
        if (btn.id === 'learn-hint') {
          practiceSandbox.session = LearnEngine.revealHint(practiceSandbox.session, caseDef);
          renderLearnDock();
          return;
        }
        if (btn.id === 'learn-reset-case') {
          if (confirm('Reset this practice case to its initial synthetic seed model?')) {
            resetActivePracticeCase();
          }
          return;
        }
        if (btn.id === 'learn-toggle-collapse') {
          practiceSandbox.dockCollapsed = !practiceSandbox.dockCollapsed;
          renderLearnDock();
          return;
        }
        if (btn.id === 'learn-open-memo') {
          openLearnDialog(caseDef.id);
          return;
        }
        if (btn.id === 'learn-export-practice') {
          const json = W.exportWorkspaceJson(model, getCurrentViewportSnapshot());
          downloadTextFile(json, caseDef.id + '-practice.json', 'application/json');
          toast('Practice model exported as JSON');
          return;
        }
        if (btn.id === 'learn-save-copy') {
          void savePracticeCopyAsNewWorkspace();
          return;
        }
        if (btn.id === 'learn-exit') {
          exitPracticeSandbox();
        }
      };
    }
  }

  wireLearningControls();
  wireCopilotControls();
  wireServerWorkspaceControls();
  renderWorkspaceControls();
  renderRecoveryBanner();
  renderOnboardingBanner();
  syncHistoryButtons();
  renderAll();
  fit({ immediate: true });
  if (recoveryState) toast('Stored model could not be loaded. Recovery mode active; backup preserved.');
  void initServerMode();
})();
