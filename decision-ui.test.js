'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const Store = require('./workspace-store.js');
const Dataset = require('./dataset.js');
const Estimator = require('./estimator.js');
const Optimizer = require('./optimizer.js');
const Experiment = require('./experiment.js');
const UI = require('./decision-ui.js');

const HOSTILE = '<img src=x onerror=alert(1)><script>alert("xss")</script>';
const SENTINEL_UID = 'SENTINEL_SECRET_UNIT_ID_88421';
const SENTINEL_CELL = 'SENTINEL_RAW_CELL_VALUE_99173';

function assertSafeMarkup(html, label) {
  assert.equal(typeof html, 'string', `${label}: renderer must return a string`);
  assert.equal(/<script\b/i.test(html), false, `${label}: raw <script tag found`);
  assert.equal(/<img\b/i.test(html), false, `${label}: raw <img tag found`);
  assert.equal(/<[^>]+\bonerror\s*=/i.test(html), false, `${label}: raw onerror attribute found`);
  assert.equal(html.includes('\u2014'), false, `${label}: em dash (\u2014) found in rendered markup`);
  assert.equal(/box-shadow/i.test(html), false, `${label}: inline box-shadow found`);
  assert.equal(/gradient\(/i.test(html), false, `${label}: inline gradient found`);
  assert.equal(
    /border-(?:left|right|top|bottom)?-?width:\s*[2-9]/i.test(html),
    false,
    `${label}: thick border (> 1px) found`
  );
}

function makeValidPlanSpec(overrides) {
  return Object.assign(
    {
      designType: 'two_arm_fixed_horizon',
      title: 'Onboarding Checklist Experiment',
      objective: 'Evaluate whether guided onboarding increases weekly revenue.',
      estimand: 'ATE (ITT difference in mean weekly revenue between treatment and control)',
      randomizationUnit: 'account',
      primaryOutcome: 'weekly_revenue',
      outcomeUnit: 'USD',
      treatmentLabel: 'Guided Checklist',
      controlLabel: 'Standard Onboarding',
      alpha: 0.05,
      power: 0.8,
      allocation: 0.5,
      baselineSd: 10,
      mde: 2,
      attritionRate: 0,
      eligibleUnitsPerDay: 100,
      guardrails: ['error_rate', 'refund_rate'],
      stoppingPolicy: 'Fixed horizon: analyze once at planned sample size; no interim peeking.',
      missingnessPolicy: 'Strict ITT denominator with arm-level missingness and differential attrition checks.'
    },
    overrides || {}
  );
}

function makeCsvDataset(headers, rowArrays) {
  const lines = [headers.join(',')];
  for (let i = 0; i < rowArrays.length; i += 1) {
    lines.push(rowArrays[i].join(','));
  }
  return Dataset.parseCSV(lines.join('\n'));
}

/* =========================================================================
 * 1. API Contract & Shared Formatters
 * ========================================================================= */

test('UMD exports complete CausalDecisionUI API and formatters match Counterfactual conventions', () => {
  const expectedExports = [
    'EVIDENCE_BADGES',
    'STRUCTURAL_CAVEAT',
    'SYNTHETIC_PREVIEW_NOTE',
    'esc',
    'sanitizeProse',
    'formatNum',
    'formatPValue',
    'formatValue',
    'formatDelta',
    'renderDatasetProfile',
    'renderEmpiricalResult',
    'renderOptimizerResult',
    'renderExperimentPlan',
    'renderSyntheticAssignmentPreview',
    'renderExperimentAnalysis'
  ];
  for (const key of expectedExports) {
    assert.ok(key in UI, `Missing export: ${key}`);
  }
  assert.ok(Object.isFrozen(UI));

  // esc
  assert.equal(
    UI.esc(HOSTILE),
    '&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'
  );
  assert.equal(UI.esc("a'b&c"), 'a&#39;b&amp;c');

  // sanitizeProse removes all em dashes
  assert.equal(UI.sanitizeProse('First \u2014 second\u2014third'), 'First -- second, third');
  assert.equal(UI.sanitizeProse('No em dash').includes('\u2014'), false);

  // formatNum uses Unicode minus and avoids -0.00
  assert.equal(UI.formatNum(-3.14159, 2), '\u22123.14');
  assert.equal(UI.formatNum(-0.0001, 2), '0.00');
  assert.equal(UI.formatNum(42, 0), '42');
  assert.equal(UI.formatNum(null), 'N/A');
  assert.equal(UI.formatNum(NaN, 2), 'N/A');

  // formatPValue
  assert.equal(UI.formatPValue(2.54e-10), '< 0.0001');
  assert.equal(UI.formatPValue(0), '< 0.0001');
  assert.equal(UI.formatPValue(0.0455), '0.0455');
  assert.equal(UI.formatPValue(0.5), '0.5000');
  assert.equal(UI.formatPValue(NaN), 'N/A');
  assert.equal(UI.formatPValue(-0.1), 'N/A');

  // formatValue & formatDelta match analytics-ui.js
  assert.equal(UI.formatValue(97, '\u20B9 Cr'), '\u20B997 Cr');
  assert.equal(UI.formatValue(-6.8, '\u20B9 Cr'), '\u2212\u20B96.8 Cr');
  assert.equal(UI.formatValue(75, '%'), '75%');
  assert.equal(UI.formatValue(1, 'index'), '1.0');
  assert.equal(UI.formatDelta(8, '\u20B9 Cr'), '+\u20B98 Cr');
  assert.equal(UI.formatDelta(-10, '\u20B9 Cr'), '\u2212\u20B910 Cr');
  assert.equal(UI.formatDelta(-6.8, '\u20B9 Cr', true), '\u2212 \u20B96.8 Cr');
  assert.equal(UI.formatDelta(0, '\u20B9 Cr'), '\u20B90 Cr');
});

/* =========================================================================
 * 2. Phase 2B — Empirical Inference Renderers
 * ========================================================================= */

test('renderDatasetProfile renders synthetic demo metadata, column summaries, parse warnings, and hides raw rows/unit IDs', () => {
  const rct = Dataset.createSyntheticRandomizedDataset();
  const profiles = Dataset.profileColumns(rct.dataset);
  const html = UI.renderDatasetProfile(rct.dataset, profiles, {
    filename: rct.label,
    isSyntheticDemo: true
  });

  assert.match(html, /Synthetic demo dataset/);
  assert.match(html, /In-memory only \(not persisted\)/);
  assert.match(html, /CSV/);
  assert.match(html, /80/);
  assert.match(html, new RegExp(rct.dataset.rawSha256.slice(0, 12)));
  assert.match(html, /unit_id/);
  assert.match(html, /treatment/);
  assert.match(html, /outcome/);
  assert.match(html, /mean 11\.50/);
  assert.doesNotMatch(html, /U001/, 'Must never render raw unit IDs into profile table');
  assertSafeMarkup(html, 'RCT dataset profile');

  // Null dataset degrades cleanly
  const idleHtml = UI.renderDatasetProfile(null, null);
  assert.match(idleHtml, /No local dataset loaded/);
  assert.match(idleHtml, /In-memory only \(not persisted\)/);
  assertSafeMarkup(idleHtml, 'idle dataset profile');
});

test('renderEmpiricalResult renders RCT_40 Welch ATE, CONFOUNDED valid Z-adjusted (+3 vs naive +7), blocked empty set, and stale state', () => {
  // 1) RCT_40 valid randomized experiment ATE
  const rct = Dataset.createSyntheticRandomizedDataset();
  const rctRes = Estimator.estimateATE(rct.dataset, rct.model, {
    strategy: 'randomized_experiment',
    mapping: rct.mapping,
    designEvidence: {
      explicitAssignmentConfirmed: true,
      randomizationProtocol: 'Simple 1:1 random assignment across 80 independent demo units'
    }
  });
  assert.equal(rctRes.ok, true);

  const rctHtml = UI.renderEmpiricalResult(rctRes, { model: rct.model });
  assert.match(rctHtml, /Empirical causal estimate \(conditional\)/);
  assert.match(rctHtml, /Welch two-sample t/);
  assert.match(rctHtml, /\+3\.000 outcome units/);
  assert.match(rctHtml, /95% CI \(statistical confidence interval\)/);
  assert.match(rctHtml, /distinct from structural sensitivity bounds/i);
  assert.match(rctHtml, /78\.00/);
  assert.match(rctHtml, /&lt; 0\.0001/);
  assert.match(rctHtml, /id="emp-export-receipt"/);
  assert.match(rctHtml, /Export sanitized receipt JSON/);
  assert.match(rctHtml, /No automatic ATE-to-edge promotion/);
  assert.doesNotMatch(rctHtml, /U001/, 'Must not leak unit IDs into empirical receipt');
  assertSafeMarkup(rctHtml, 'RCT_40 empirical result');

  // 2) CONFOUNDED valid Z-adjusted (+3 vs naive +7)
  const conf = Dataset.createSyntheticConfoundedDataset();
  const confValidRes = Estimator.estimateATE(conf.dataset, conf.model, {
    strategy: 'backdoor',
    seType: 'HC3',
    adjustmentSet: ['confounder_z'],
    mapping: conf.mapping
  });
  assert.equal(confValidRes.ok, true);

  const confValidHtml = UI.renderEmpiricalResult(confValidRes, { model: conf.model });
  assert.match(confValidHtml, /Empirical causal estimate \(conditional\)/);
  assert.match(confValidHtml, /QR OLS Backdoor \(HC3 \/ HC2\)/);
  assert.match(confValidHtml, /Unadjusted association \(non-causal\)/);
  assert.match(confValidHtml, /\+7\.000 outcome units/);
  assert.match(confValidHtml, /Adjusted conditional ATE/);
  assert.match(confValidHtml, /\+3\.000 outcome units/);
  assert.match(confValidHtml, /Balance &amp; overlap diagnostics/);
  assert.match(confValidHtml, /Baseline Confounder Z/);
  assert.match(confValidHtml, /Severe/);
  assert.match(confValidHtml, /Sample &amp; exclusions/);
  assert.match(confValidHtml, /Missing or invalid outcome/);
  assert.match(confValidHtml, /id="emp-export-receipt"/);
  assert.doesNotMatch(confValidHtml, /C001/, 'Must not leak unit IDs into confounded receipt');
  assertSafeMarkup(confValidHtml, 'CONFOUNDED valid Z-adjusted result');

  // 3) CONFOUNDED blocked empty adjustment set -> Causal label blocked + separate Unidentified association (+7)
  const confBlockedRes = Estimator.estimateATE(conf.dataset, conf.model, {
    strategy: 'backdoor',
    seType: 'HC3',
    adjustmentSet: [],
    mapping: conf.mapping
  });
  assert.equal(confBlockedRes.ok, false);

  const confBlockedHtml = UI.renderEmpiricalResult(confBlockedRes, { model: conf.model });
  assert.match(confBlockedHtml, /Causal label blocked/);
  assert.match(confBlockedHtml, /Unidentified association \(non-causal\)/);
  assert.match(confBlockedHtml, /\+7\.000 outcome units/);
  assert.match(confBlockedHtml, /Unblocked backdoor path\(s\)/);
  assert.match(confBlockedHtml, /Treatment -- Baseline Confounder Z -- Outcome/);
  assert.doesNotMatch(confBlockedHtml, /Empirical causal estimate \(conditional\)/);
  assertSafeMarkup(confBlockedHtml, 'CONFOUNDED blocked empty set');

  // 4) Stale state with staleReasons
  const staleHtml = UI.renderEmpiricalResult(confValidRes, {
    model: conf.model,
    stale: true,
    staleReasons: ['graph_structure_changed', 'adjustment_set_changed']
  });
  assert.match(staleHtml, /class="[^"]*\bemp-stale\b/);
  assert.match(staleHtml, /causal graph structure changed/);
  assert.match(staleHtml, /adjustment set changed/);
  assertSafeMarkup(staleHtml, 'stale empirical result');

  // 5) Idle null state
  const idleHtml = UI.renderEmpiricalResult(null);
  assert.match(idleHtml, /Empirical inference/);
  assertSafeMarkup(idleHtml, 'idle empirical result');
});

test('Empirical renderers enforce XSS escaping and sentinel privacy invariant', () => {
  const rows = [];
  for (let i = 0; i < 20; i += 1) {
    const uid = i === 0 ? SENTINEL_UID : 'U' + i;
    const note = i === 0 ? SENTINEL_CELL : 'ok';
    const t = i < 10 ? 0 : 1;
    const y = 10 + 3 * t + (i % 2 === 0 ? -1 : 1);
    rows.push([uid, note, String(t), String(y)]);
  }
  const ds = makeCsvDataset(['unit_id', 'secret_col', 'treatment', 'outcome'], rows);
  const profiles = Dataset.profileColumns(ds);

  const profileHtml = UI.renderDatasetProfile(ds, profiles, {
    filename: 'upload ' + HOSTILE + ' \u2014 draft'
  });
  assertSafeMarkup(profileHtml, 'XSS dataset profile');
  assert.match(profileHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.equal(profileHtml.includes(SENTINEL_UID), false, 'Sentinel unit ID leaked into dataset profile');
  assert.equal(profileHtml.includes(SENTINEL_CELL), false, 'Sentinel raw cell leaked into dataset profile');

  const rct = Dataset.createSyntheticRandomizedDataset();
  const hostileModel = JSON.parse(JSON.stringify(rct.model));
  hostileModel.nodes[0].name = 'Treatment ' + HOSTILE + ' \u2014 A';
  hostileModel.nodes[1].name = 'Outcome ' + HOSTILE;
  const mapping = Object.assign({}, rct.mapping, {
    population: 'Pop ' + HOSTILE + ' \u2014 all',
    period: 'Q1 ' + HOSTILE
  });

  const res = Estimator.estimateATE(ds, hostileModel, {
    strategy: 'randomized_experiment',
    mapping,
    designEvidence: {
      explicitAssignmentConfirmed: true,
      randomizationProtocol: 'Protocol ' + HOSTILE + ' \u2014 blind'
    }
  });
  assert.equal(res.ok, true);

  const empHtml = UI.renderEmpiricalResult(res, { model: hostileModel });
  assertSafeMarkup(empHtml, 'XSS empirical result');
  assert.match(empHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.equal(empHtml.includes(SENTINEL_UID), false, 'Sentinel unit ID leaked into empirical receipt');
  assert.equal(empHtml.includes(SENTINEL_CELL), false, 'Sentinel raw cell leaked into empirical receipt');
});

/* =========================================================================
 * 3. Phase 4A — Decision Optimizer Renderer
 * ========================================================================= */

test('renderOptimizerResult renders Gate C feasible (0,75), constrained (5,75), infeasible (>=108), stale, cancelled, and validation errors', () => {
  const model = Store.createSeedModelV1();

  // Idle state
  const idleHtml = UI.renderOptimizerResult(null, model);
  assert.match(idleHtml, /Structural model \(conditional\)/);
  assert.match(idleHtml, /manipulable intervention/i);
  assert.doesNotMatch(idleHtml, /opt-create-scenario/);
  assertSafeMarkup(idleHtml, 'optimizer idle');

  // Gate C oracle 1: unconstrained feasible best = (0, 75), profit = 39.8 (+1.0 vs ref 38.8)
  const opt1 = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [
      { nodeId: 'ads', values: [0, 5, 10] },
      { nodeId: 'distribution', values: [65, 75] }
    ]
  });
  assert.equal(opt1.ok, true);
  assert.equal(opt1.feasible, true);

  const html1 = UI.renderOptimizerResult(opt1, model);
  assert.match(html1, /Structural model \(conditional\)/);
  assert.match(html1, /Not an empirical optimal policy and not a global optimum outside the searched grid/);
  assert.match(html1, /Best feasible tested point/);
  assert.match(html1, /\u20B939\.8 Cr/);
  assert.match(html1, /\+\u20B91 Cr/);
  assert.match(html1, /75%/);
  assert.match(html1, /id="opt-create-scenario"/);
  assert.match(html1, /Create scenario from recommendation/);
  assert.match(html1, /Top feasible alternatives/);
  assert.match(html1, new RegExp(opt1.fingerprint.slice(0, 12)));
  assertSafeMarkup(html1, 'optimizer Gate C (0,75)');

  // Gate C oracle 2: constrained revenue >= 104 -> best = (5, 75)
  const opt2 = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [
      { nodeId: 'ads', min: 0, max: 10, step: 5 },
      { nodeId: 'distribution', min: 65, max: 75, step: 10 }
    ],
    constraints: [
      { type: 'variable_bound', nodeId: 'revenue', op: '>=', value: 104, label: 'Revenue floor' }
    ]
  });
  assert.equal(opt2.ok, true);
  assert.equal(opt2.feasible, true);

  const html2 = UI.renderOptimizerResult(opt2, model);
  assert.match(html2, /\u20B95 Cr/);
  assert.match(html2, /75%/);
  assert.match(html2, /\u20B936\.82 Cr/);
  assert.match(html2, /Revenue floor/);
  assert.match(html2, /Constraint failed: <strong class="mono">3<\/strong>/);
  assert.match(html2, /id="opt-create-scenario"/);
  assertSafeMarkup(html2, 'optimizer Gate C (5,75)');

  // Gate C oracle 3: infeasible revenue >= 108 -> honest infeasible panel, NO CTA button
  const opt3 = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [
      { nodeId: 'ads', values: [0, 5, 10] },
      { nodeId: 'distribution', values: [65, 75] }
    ],
    constraints: [
      { type: 'variable_bound', nodeId: 'revenue', op: '>=', value: 108 }
    ]
  });
  assert.equal(opt3.ok, true);
  assert.equal(opt3.feasible, false);

  const html3 = UI.renderOptimizerResult(opt3, model);
  assert.match(html3, /Structural model \(conditional\)/);
  assert.match(html3, /No feasible solution on tested grid/);
  assert.match(html3, /Failed constraints: <strong class="mono">6<\/strong>/);
  assert.doesNotMatch(html3, /opt-create-scenario/, 'Infeasible result must never render scenario CTA');
  assertSafeMarkup(html3, 'optimizer Gate C infeasible');

  // Stale state
  const staleHtml = UI.renderOptimizerResult(opt1, model, { stale: true });
  assert.match(staleHtml, /class="[^"]*\bopt-stale\b/);
  assert.match(staleHtml, /Model parameters, fixed overrides, or constraints changed since this run\. Re-run optimization to update\./);
  assertSafeMarkup(staleHtml, 'optimizer stale');

  // Validation error (non-intervention context role blocked)
  const roleErr = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'season', values: [1, 2] }]
  });
  assert.equal(roleErr.ok, false);
  const roleErrHtml = UI.renderOptimizerResult(roleErr, model);
  assert.match(roleErrHtml, /Validation error/);
  assert.match(roleErrHtml, /INVALID_DECISION_ROLE/);
  assert.match(roleErrHtml, /Only manipulable intervention variables can be optimized/);
  assertSafeMarkup(roleErrHtml, 'optimizer validation error');

  // Cancelled state
  let stepCount = 0;
  const cancelledRes = Optimizer.optimizeInterventions(
    model,
    {
      objectiveNodeId: 'profit',
      direction: 'maximize',
      decisionVariables: [
        { nodeId: 'ads', values: [0, 5, 10] },
        { nodeId: 'distribution', values: [65, 75] }
      ]
    },
    {
      shouldCancel: () => {
        stepCount += 1;
        return stepCount > 2;
      }
    }
  );
  assert.equal(cancelledRes.cancelled, true);
  const cancelHtml = UI.renderOptimizerResult(cancelledRes, model);
  assert.match(cancelHtml, /Cancelled/);
  assert.match(cancelHtml, /Optimization cancelled after <span class="mono">2<\/span> of <span class="mono">6<\/span> combinations\./);
  assertSafeMarkup(cancelHtml, 'optimizer cancelled');

  // XSS in model node name & constraint label
  const hostileModel = JSON.parse(JSON.stringify(model));
  hostileModel.nodes.find((n) => n.id === 'profit').name = 'Profit ' + HOSTILE + ' \u2014 Net';
  const hostileOpt = Optimizer.optimizeInterventions(hostileModel, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }],
    constraints: [{ type: 'variable_bound', nodeId: 'revenue', op: '>=', value: 90, label: 'Floor ' + HOSTILE }]
  });
  const hostileHtml = UI.renderOptimizerResult(hostileOpt, hostileModel);
  assertSafeMarkup(hostileHtml, 'optimizer XSS');
  assert.match(hostileHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

/* =========================================================================
 * 4. Phase 4B — Experiment Design & Analysis Renderers
 * ========================================================================= */

test('renderExperimentPlan renders Gate D sizing (393/786), attrition inflation, duration, and validation errors', () => {
  // Idle
  const idleHtml = UI.renderExperimentPlan(null);
  assert.match(idleHtml, /Fixed-horizon experiment plan \(normal approx\)/);
  assertSafeMarkup(idleHtml, 'experiment plan idle');

  // Gate D exact sizing (393/arm, 786 total) with attrition & secondary outcomes
  const plan = Experiment.planExperiment(
    makeValidPlanSpec({
      attritionRate: 0.1,
      eligibleUnitsPerDay: 100,
      secondaryOutcomes: ['retention_7d']
    })
  );
  assert.equal(plan.ok, true);
  assert.equal(plan.sizing.nPerArm, 393);
  assert.equal(plan.sizing.nTotal, 786);
  assert.equal(plan.sizing.nPerArmWithAttrition, 437);
  assert.equal(plan.sizing.nTotalWithAttrition, 874);

  const planHtml = UI.renderExperimentPlan(plan);
  assert.match(planHtml, /Fixed-horizon experiment plan \(normal approx\)/);
  assert.match(planHtml, /393 \/ 786/);
  assert.match(planHtml, /437 \/ 874/);
  assert.match(planHtml, /9 days/);
  assert.match(planHtml, /0\.05 \(95% CI, locked\)/);
  assert.match(planHtml, /80\.0%/);
  assert.match(planHtml, /2\.000 USD/);
  assert.match(planHtml, /10\.000 USD/);
  assert.match(planHtml, /Exploratory \(unadjusted for multiplicity\)/);
  assert.match(planHtml, /retention_7d/);
  assert.match(planHtml, /id="exp-export-plan"/);
  assert.match(planHtml, /Export plan summary JSON/);
  assert.match(planHtml, new RegExp(plan.planFingerprint.slice(0, 12)));
  assertSafeMarkup(planHtml, 'experiment plan Gate D');

  // Validation error (alpha != 0.05 and sequential design)
  const badPlan = Experiment.planExperiment(
    makeValidPlanSpec({ alpha: 0.01, designType: 'sequential', allocation: 0.7 })
  );
  assert.equal(badPlan.ok, false);
  const badPlanHtml = UI.renderExperimentPlan(badPlan);
  assert.match(badPlanHtml, /Plan validation failed/);
  assert.match(badPlanHtml, /locked at 0\.05/);
  assert.match(badPlanHtml, /50\/50/);
  assert.match(badPlanHtml, /two_arm_fixed_horizon/);
  assertSafeMarkup(badPlanHtml, 'experiment plan validation error');
});

test('renderSyntheticAssignmentPreview displays SYNTHETIC_PREVIEW_NOTE and caps table to first 12 units', () => {
  const unitIds = [];
  for (let i = 1; i <= 30; i += 1) {
    unitIds.push('sim_' + String(i).padStart(3, '0'));
  }
  const preview = Experiment.previewSyntheticAssignment(unitIds, 'seed-2026', 0.5);
  assert.equal(preview.ok, true);

  const html = UI.renderSyntheticAssignmentPreview(preview);
  assert.match(html, new RegExp(Experiment.SYNTHETIC_PREVIEW_NOTE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(html, /seed-2026/);
  assert.match(html, /Showing first 12 of 30 synthetic units/);
  assert.match(html, /sim_001/);
  assert.match(html, /sim_012/);
  assert.doesNotMatch(html, /sim_013/, 'Preview table must be bounded to first 12 units');
  assertSafeMarkup(html, 'synthetic assignment preview');
});

test('renderExperimentAnalysis renders SRM 600/400 blocked, tiny kernel oracle (+2, CI [-0.31, 4.31]), hard-blocks, stale, XSS & sentinel privacy', () => {
  const plan = Experiment.planExperiment(makeValidPlanSpec());

  // 1) SRM 600/400 blocked
  const srmRows = [];
  for (let i = 0; i < 600; i += 1) {
    srmRows.push(['T_' + i, '1', String(15 + (i % 2 === 0 ? -1 : 1)), '1', String(5 + (i % 3))]);
  }
  for (let i = 0; i < 400; i += 1) {
    srmRows.push(['C_' + i, '0', String(10 + (i % 2 === 0 ? -1 : 1)), '1', String(4 + (i % 3))]);
  }
  const srmDs = makeCsvDataset(['unit_id', 'arm', 'weekly_revenue', 'complied', 'retention_7d'], srmRows);
  const srmRes = Experiment.analyzeExperiment(srmDs, plan, {
    unitIdColumn: 'unit_id',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'weekly_revenue',
    complianceColumn: 'complied',
    secondaryOutcomeColumns: ['retention_7d']
  });
  assert.equal(srmRes.ok, true);
  assert.equal(srmRes.srm.status, 'serious_mismatch');
  assert.equal(srmRes.recommendationBlocked, true);

  const srmHtml = UI.renderExperimentAnalysis(srmRes);
  assert.match(srmHtml, /Randomized experiment \(ITT\)/);
  assert.match(srmHtml, /Blocked: validity concern/);
  assert.match(srmHtml, /Causal label blocked/);
  assert.match(srmHtml, /Serious mismatch \(recommendation blocked\)/);
  assert.match(srmHtml, /40\.0000/);
  assert.match(srmHtml, /&lt; 0\.0001/);
  assert.match(srmHtml, /Descriptive compliance/);
  assert.match(srmHtml, /never per-protocol|per-protocol substitution is prohibited/i);
  assert.match(srmHtml, /Exploratory \(unadjusted for multiplicity\)/);
  assert.match(srmHtml, /id="exp-export-receipt"/);
  assert.match(srmHtml, /Export sanitized analysis receipt/);
  assert.doesNotMatch(srmHtml, /T_0\b/, 'Must never leak unit IDs into analysis receipt');
  assertSafeMarkup(srmHtml, 'SRM 600/400 experiment analysis');

  // 2) Exact Gate D tiny kernel oracle: T=[3,4,5,6,7], C=[1,2,3,4,5] -> +2, SE=1, df=8, CI [-0.31, 4.31], blocked/inconclusive, never claims "no effect"
  const tinyRows = [
    [SENTINEL_UID, '1', '3'],
    ['u2', '1', '4'],
    ['u3', '1', '5'],
    ['u4', '1', '6'],
    ['u5', '1', '7'],
    ['u6', '0', '1'],
    ['u7', '0', '2'],
    ['u8', '0', '3'],
    ['u9', '0', '4'],
    ['u10', '0', '5']
  ];
  const tinyDs = makeCsvDataset(['unit_id', 'arm', 'weekly_revenue'], tinyRows);
  const tinyPlan = Experiment.planExperiment(
    makeValidPlanSpec({ baselineSd: 1.58113883, mde: 2, power: 0.8 })
  );
  const tinyRes = Experiment.analyzeExperiment(tinyDs, tinyPlan, {
    unitIdColumn: 'unit_id',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'weekly_revenue'
  });
  assert.equal(tinyRes.ok, true);
  assert.equal(tinyRes.decisionStatus, 'underpowered_or_tiny');
  assert.equal(tinyRes.recommendationBlocked, true);

  const tinyHtml = UI.renderExperimentAnalysis(tinyRes);
  assert.match(tinyHtml, /Randomized experiment \(ITT\)/);
  assert.match(tinyHtml, /Underpowered \/ tiny sample/);
  assert.match(tinyHtml, /Causal label blocked/);
  assert.match(tinyHtml, /\+2\.000 USD/);
  assert.match(tinyHtml, /\[\u22120\.31, 4\.31\]/);
  assert.match(tinyHtml, /1\.0000/);
  assert.match(tinyHtml, /8\.00/);
  assert.match(tinyHtml, /0\.0805/);
  assert.match(tinyHtml, /do not interpret.*proof of (?:no|zero) effect/i);
  assert.equal(tinyHtml.includes(SENTINEL_UID), false, 'Sentinel unit ID leaked into tiny experiment analysis');
  assertSafeMarkup(tinyHtml, 'tiny kernel oracle experiment analysis');

  // 2b) Decision qualification badges: Statistically & practically significant, below MDE, and inconclusive null
  const rowsSigPract = [];
  const rowsSigSmall = [];
  const rowsNull = [];
  for (let i = 0; i < 400; i += 1) {
    const eps = i % 2 === 0 ? 1 : -1;
    rowsSigPract.push(['tp_' + i, '1', String(13 + eps)], ['cp_' + i, '0', String(10 + eps)]);
    rowsSigSmall.push(['ts_' + i, '1', String(11 + eps)], ['cs_' + i, '0', String(10 + eps)]);
    rowsNull.push(['tn_' + i, '1', String(50 + 10 * eps)], ['cn_' + i, '0', String(50 + 10 * eps)]);
  }
  const mapBasic = {
    unitIdColumn: 'uid',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'y'
  };
  const htmlSigPract = UI.renderExperimentAnalysis(
    Experiment.analyzeExperiment(makeCsvDataset(['uid', 'arm', 'y'], rowsSigPract), plan, mapBasic)
  );
  assert.match(htmlSigPract, /Statistically &amp; practically significant/);
  assert.doesNotMatch(htmlSigPract, /Causal label blocked/);
  assertSafeMarkup(htmlSigPract, 'supported positive experiment analysis');

  const htmlSigSmall = UI.renderExperimentAnalysis(
    Experiment.analyzeExperiment(makeCsvDataset(['uid', 'arm', 'y'], rowsSigSmall), plan, mapBasic)
  );
  assert.match(htmlSigSmall, /Statistically significant \(below MDE\)/);
  assertSafeMarkup(htmlSigSmall, 'statistically significant below MDE');

  const htmlNull = UI.renderExperimentAnalysis(
    Experiment.analyzeExperiment(makeCsvDataset(['uid', 'arm', 'y'], rowsNull), plan, mapBasic)
  );
  assert.match(htmlNull, /Inconclusive \(CI includes 0\)/);
  assert.match(htmlNull, /do not interpret.*proof of (?:no|zero) effect/i);
  assertSafeMarkup(htmlNull, 'inconclusive null experiment analysis');

  // 3) Hard-block error (per-protocol forbidden + peeking forbidden)
  const hardBlock = Experiment.analyzeExperiment(tinyDs, plan, {
    unitIdColumn: 'unit_id',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'weekly_revenue',
    usePerProtocol: true,
    interimLook: true
  });
  assert.equal(hardBlock.ok, false);
  const hardBlockHtml = UI.renderExperimentAnalysis(hardBlock);
  assert.match(hardBlockHtml, /Causal label blocked/);
  assert.match(hardBlockHtml, /Per-protocol causal substitution breaks randomization/);
  assert.match(hardBlockHtml, /Interim peeking and early stopping are unsupported/);
  assert.equal(hardBlockHtml.includes(SENTINEL_UID), false, 'Sentinel unit ID leaked into hard-blocked analysis');
  assertSafeMarkup(hardBlockHtml, 'hard-blocked experiment analysis');

  // 4) Stale state + XSS in plan metadata
  const hostilePlan = Experiment.planExperiment(
    makeValidPlanSpec({
      title: 'Exp ' + HOSTILE + ' \u2014 Q2',
      primaryOutcome: 'rev_' + HOSTILE,
      treatmentLabel: 'Treat ' + HOSTILE,
      controlLabel: 'Ctrl ' + HOSTILE
    })
  );
  const hostileRes = Experiment.analyzeExperiment(tinyDs, hostilePlan, {
    unitIdColumn: 'unit_id',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'weekly_revenue'
  });
  const hostileHtml = UI.renderExperimentAnalysis(hostileRes, { stale: true });
  assert.match(hostileHtml, /class="[^"]*\bexp-stale\b/);
  assert.match(hostileHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.equal(hostileHtml.includes(SENTINEL_UID), false, 'Sentinel unit ID leaked into hostile experiment analysis');
  assertSafeMarkup(hostileHtml, 'stale + XSS experiment analysis');
});

test('Additional edge cases: optimizer ties, missing randomization evidence, and positivity violation', () => {
  // Optimizer ties (coefficient = 0 -> all values tie at same objective)
  const tieModel = {
    schemaVersion: 1,
    nodes: [
      { id: 'x', name: 'Lever X', role: 'intervention', unit: 'units', base: 0 },
      { id: 'y', name: 'Output Y', role: 'objective', unit: 'USD', base: 50 }
    ],
    edges: [{ id: 'e1', from: 'x', to: 'y', transform: 'linear', coefficient: 0 }],
    scenarios: [{ id: 'reference', name: 'Reference', isReference: true, overrides: {} }]
  };
  const tieOpt = Optimizer.optimizeInterventions(tieModel, {
    objectiveNodeId: 'y',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'x', values: [1, 2, 3] }]
  });
  assert.equal(tieOpt.ok, true);
  assert.equal(tieOpt.tieCount, 3);
  const tieHtml = UI.renderOptimizerResult(tieOpt, tieModel);
  assert.match(tieHtml, /Tie notice:/);
  assert.match(tieHtml, /3<\/strong> feasible grid points tied/);
  assertSafeMarkup(tieHtml, 'optimizer tie notice');

  // Missing randomization evidence blocked
  const rct = Dataset.createSyntheticRandomizedDataset();
  const unconfirmedRct = Estimator.estimateATE(rct.dataset, rct.model, {
    strategy: 'randomized_experiment',
    mapping: rct.mapping,
    designEvidence: { explicitAssignmentConfirmed: false, randomizationProtocol: '' },
    computeDescriptiveContrast: true
  });
  assert.equal(unconfirmedRct.ok, false);
  const unconfirmedHtml = UI.renderEmpiricalResult(unconfirmedRct, { model: rct.model });
  assert.match(unconfirmedHtml, /Causal label blocked/);
  assert.match(unconfirmedHtml, /Randomization design evidence is incomplete/);
  assert.match(unconfirmedHtml, /Unidentified association \(non-causal\)/);
  assertSafeMarkup(unconfirmedHtml, 'missing randomization evidence');

  // Positivity violation blocked (Z=0 only in control, Z=1 only in treated)
  const conf = Dataset.createSyntheticConfoundedDataset();
  const sepRows = [];
  for (let i = 0; i < 20; i += 1) {
    sepRows.push(['S' + i, '0', '0', String(10 + (i % 2))]);
    sepRows.push(['S' + (i + 20), '1', '1', String(20 + (i % 2))]);
  }
  const sepDs = makeCsvDataset(['unit_id', 'confounder_z', 'treatment', 'outcome'], sepRows);
  const sepRes = Estimator.estimateATE(sepDs, conf.model, {
    strategy: 'backdoor',
    seType: 'HC3',
    adjustmentSet: ['confounder_z'],
    mapping: conf.mapping
  });
  assert.equal(sepRes.ok, false);
  const sepHtml = UI.renderEmpiricalResult(sepRes, { model: conf.model });
  assert.match(sepHtml, /Causal label blocked/);
  assert.match(sepHtml, /Positivity \/ overlap gate failed/);
  assert.match(sepHtml, /Severe \(no overlap\)/);
  assertSafeMarkup(sepHtml, 'positivity violation blocked');
});

test('renderExperimentPlan and renderExperimentAnalysis display eligibility and window distinctly, escape XSS, and omit em dashes', () => {
  const eligText = 'Active accounts ' + HOSTILE + ' \u2014 90+ days';
  const winText = '14 days post-assignment ' + HOSTILE + ' \u2014 UTC';
  const plan = Experiment.planExperiment(
    makeValidPlanSpec({
      attritionRate: 0.1,
      eligibleUnitsPerDay: 100,
      eligibility: eligText,
      window: winText,
      secondaryOutcomes: ['retention_7d']
    })
  );
  assert.equal(plan.ok, true);

  const planHtml = UI.renderExperimentPlan(plan);
  assert.match(planHtml, /<dl class="dec-brief-list">/);
  assert.match(planHtml, /<dt>Objective<\/dt>/);
  assert.match(planHtml, /<dt>Estimand<\/dt>/);
  assert.doesNotMatch(planHtml, /\| <strong>Estimand:<\/strong>/);
  assert.match(planHtml, /Estimated recruitment/);
  assert.match(planHtml, /9 days/);
  assert.match(planHtml, /Eligibility criteria: <strong>Active accounts &lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(planHtml, /Observation window: <strong>14 days post-assignment &lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(planHtml, /<ul class="dec-inline-list">/);
  assert.match(planHtml, /retention_7d/);
  assert.doesNotMatch(planHtml, /class="dec-tag-list"/);
  assertSafeMarkup(planHtml, 'experiment plan eligibility and window');

  const rows = [];
  for (let i = 0; i < 40; i += 1) {
    rows.push(['u_' + i, i < 20 ? '1' : '0', String(10 + (i < 20 ? 3 : 0) + (i % 2))]);
  }
  const ds = makeCsvDataset(['unit_id', 'arm', 'weekly_revenue'], rows);
  const analysisRes = Experiment.analyzeExperiment(ds, plan, {
    unitIdColumn: 'unit_id',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'weekly_revenue'
  });
  assert.equal(analysisRes.ok, true);

  // Populate planSummary.eligibility/window explicitly (matching sanitized receipt shape)
  // because experiment.js analyzeExperiment() omits them from its inline planSummary object.
  const analysisWithPlanMeta = Object.assign({}, analysisRes, {
    planSummary: Object.assign({}, analysisRes.planSummary, {
      eligibility: eligText,
      window: winText
    })
  });
  const analysisHtml = UI.renderExperimentAnalysis(analysisWithPlanMeta);
  assert.match(analysisHtml, /Eligibility criteria: <strong>Active accounts &lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(analysisHtml, /Observation window: <strong>14 days post-assignment &lt;img src=x onerror=alert\(1\)&gt;/);
  assertSafeMarkup(analysisHtml, 'experiment analysis eligibility and window');
});
