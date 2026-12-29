'use strict';

/* Independent Numerical & Schema Oracle Verification Suite for Phase 7 Synthetic Business Cases.
 * Verifies every case seed model, direct algebraic enumeration, independent statistical oracle,
 * canonical engine execution, and privacy/anti-slop fixture constraints without mirroring implementation. */

const test = require('node:test');
const assert = require('node:assert/strict');

const Schema = require('./schema.js');
const WS = require('./workspace-store.js');
const Engine = require('./engine.js');
const CG = require('./causal-graph.js');
const CA = require('./analysis.js');
const EST = require('./estimator.js');
const OPT = require('./optimizer.js');
const EXP = require('./experiment.js');
const Copilot = require('./copilot-evidence.js');
const Cases = require('./learning-cases.js');

function assertNear(actual, expected, tol, label) {
  assert.equal(typeof actual, 'number', (label || 'value') + ' must be finite number');
  assert.ok(
    Math.abs(actual - expected) <= tol,
    (label || 'value') + ': expected ' + expected + ' ± ' + tol + ', got ' + actual
  );
}

test('All 4 synthetic cases pass schema v1, all-scenario validation, immutability, anti-HTML and anti-em-dash guards', () => {
  const catalog = Cases.listCases();
  assert.equal(catalog.length, 4);
  assert.ok(Object.isFrozen(catalog));

  const seenIds = new Set();
  for (const c of catalog) {
    assert.equal(c.caseSchemaVersion, 1);
    assert.ok(!seenIds.has(c.id), 'Duplicate case ID: ' + c.id);
    seenIds.add(c.id);
    assert.match(c.syntheticDisclosure, /synthetic/i);
    assert.ok(Array.isArray(c.steps) && c.steps.length === 4);
    assert.ok(c.decisionMemo && c.decisionMemo.headline && c.decisionMemo.nextStep);

    // Zero HTML tags, zero em dashes, zero executable strings in declarative fixture
    const serialized = JSON.stringify(c);
    assert.equal(serialized.includes('\u2014'), false, c.id + ' must not contain em dashes');
    assert.equal(/<script|<img|javascript:/i.test(serialized), false, c.id + ' must not contain HTML/JS');

    // Canonical schema v1 + all-scenario evaluation
    const seed = Cases.getCaseSeedModel(c.id);
    assert.ok(seed, 'Seed model required for ' + c.id);
    const val = Schema.validate(seed);
    assert.equal(val.ok, true, c.id + ' schema validation failed: ' + JSON.stringify(val.errors));
    const allScen = WS.validateAllScenarios(seed);
    assert.equal(allScen.ok, true, c.id + ' all-scenario validation failed: ' + JSON.stringify(allScen.errors));

    // Evidence-only Copilot runs cleanly on every case seed
    const brief = Copilot.buildDecisionBrief({ model: seed, activeScenarioId: 'reference' }, 'explain_selection');
    assert.equal(brief.mode, 'evidence_only');
    assert.ok(brief.citedEvidence.length >= 1);
  }
});

test('Case 1 Oracle (Kaveri Home Retail): Reference 97/38.8, Campaign 105/32, attribution -6.8 = +3.2 - 10, explicit do(0)', () => {
  const seed = Cases.getCaseSeedModel('case_1_retail_foundations');
  const ref = Engine.evaluate(seed, {});
  assertNear(ref.awareness, 50, 1e-6);
  assertNear(ref.revenue, 97, 1e-6);
  assertNear(ref.profit, 38.8, 1e-6);

  const camp = seed.scenarios.find((s) => s.id === 'campaign');
  const campEval = CA.evaluateDetailed(seed, camp);
  assertNear(campEval.values.awareness, 60, 1e-6);
  assertNear(campEval.values.revenue, 105, 1e-6);
  assertNear(campEval.values.profit, 32, 1e-6);

  const conflict = CA.explainSignConflict(seed, camp, 'revenue', 'profit');
  assert.equal(conflict.oppositeSigns, true);
  assertNear(conflict.outcomeDelta, 8, 1e-6);
  assertNear(conflict.objectiveDelta, -6.8, 1e-6);
  assertNear(conflict.positiveSum, 3.2, 1e-6);
  assertNear(conflict.negativeSum, -10, 1e-6);

  // Explicit do(ads=0) returns profit to 38.8
  const doZero = Engine.evaluate(seed, { ads: { mode: 'do', value: 0 } });
  assertNear(doZero.profit, 38.8, 1e-6);
});

test('Case 2 Oracle (Narmada Mart): Naive +7 blocked non-causal, backdoor {confounder_z} recovers +3, RCT +3', () => {
  const seed = Cases.getCaseSeedModel('case_2_loyalty_inference');
  const ds = Cases.getCaseDatasets('case_2_loyalty_inference');
  assert.ok(ds.confounded && ds.randomized);

  // Backdoor analysis confirms minimal adjustment set {confounder_z}
  const bd = CG.analyzeBackdoor(seed, 'treatment', 'outcome');
  assert.equal(bd.identifiable, true);
  assert.deepEqual(bd.minimalAdjustmentSets, [['confounder_z']]);

  // Empty adjustment -> blocked, descriptive association +7.0
  const naive = EST.estimateATE(ds.confounded.dataset, seed, {
    strategy: 'backdoor',
    mapping: ds.confounded.mapping,
    adjustmentSet: []
  });
  assert.equal(naive.ok, false);
  assert.equal(naive.causalEligible, false);
  assertNear(naive.descriptiveAssociation.estimate, 7.0, 1e-6, 'Confounded naive association');

  // Valid backdoor adjustment {confounder_z} -> +3.0
  const adj = EST.estimateATE(ds.confounded.dataset, seed, {
    strategy: 'backdoor',
    mapping: ds.confounded.mapping,
    adjustmentSet: ['confounder_z']
  });
  assert.equal(adj.ok, true);
  assert.equal(adj.causalEligible, true);
  assertNear(adj.estimate, 3.0, 1e-6, 'Backdoor-adjusted ATE');

  // Separate randomized benchmark -> +3.0
  const rct = EST.estimateATE(ds.randomized.dataset, ds.randomized.model, {
    strategy: 'randomized_experiment',
    mapping: ds.randomized.mapping,
    designEvidence: { explicitAssignmentConfirmed: true, randomizationProtocol: '50/50 complete randomization' }
  });
  assert.equal(rct.ok, true);
  assertNear(rct.estimate, 3.0, 1e-6, 'Randomized ATE');
});

test('Case 3 Oracle (Deccan Fresh): Independent 9-point algebraic enumeration matches unconstrained 48, 2-way tie 46, tie-breaker (8,70), and infeasible 150', () => {
  const seed = Cases.getCaseSeedModel('case_3_deccan_optimization');

  // Independent closed-form algebraic enumeration (does NOT call optimizer)
  const expectedGrid = [];
  for (const promo of [0, 4, 8]) {
    for (const reach of [60, 70, 80]) {
      const units = 100 + 3 * promo + 0.8 * (reach - 60);
      const margin = 40 + 0.5 * promo + 0.2 * (reach - 60);
      const budget = 1 * promo + 0.5 * reach;
      expectedGrid.push({ promo, reach, units, margin, budget });
      const ev = Engine.evaluate(seed, {
        promo_spend: { mode: 'do', value: promo },
        store_reach: { mode: 'do', value: reach }
      });
      assertNear(ev.units_sold, units, 1e-9, `units(${promo},${reach})`);
      assertNear(ev.gross_margin, margin, 1e-9, `margin(${promo},${reach})`);
    }
  }
  assert.equal(expectedGrid.length, 9);

  const decisionVariables = [
    { nodeId: 'promo_spend', values: [0, 4, 8] },
    { nodeId: 'store_reach', values: [60, 70, 80] }
  ];

  // 1. Unconstrained optimum: (8, 80) -> margin 48, units 140
  const unconst = OPT.optimizeInterventions(seed, {
    objectiveNodeId: 'gross_margin',
    direction: 'maximize',
    referenceScenarioId: 'reference',
    decisionVariables,
    constraints: []
  });
  assert.equal(unconst.ok, true);
  assert.equal(unconst.counts.feasible, 9);
  assert.equal(unconst.tieCount, 1);
  assertNear(unconst.best.objectiveValue, 48, 1e-9);
  assert.deepEqual(unconst.best.decisionValues, { promo_spend: 8, store_reach: 80 });

  // 2. Weighted budget <= 44 -> 8/9 feasible, exact 2-way tie at 46: (4,80) and (8,70)
  const weightedConstraint = {
    type: 'budget_sum',
    nodeIds: ['promo_spend', 'store_reach'],
    weights: { promo_spend: 1, store_reach: 0.5 },
    unit: '₹ Cr',
    max: 44,
    label: '1×Trade promo spend + 0.5×Store reach <= 44 ₹ Cr'
  };
  const tied = OPT.optimizeInterventions(seed, {
    objectiveNodeId: 'gross_margin',
    direction: 'maximize',
    referenceScenarioId: 'reference',
    decisionVariables,
    constraints: [weightedConstraint]
  });
  assert.equal(tied.ok, true);
  assert.equal(tied.counts.feasible, 8);
  assert.equal(tied.tieCount, 2);
  assertNear(tied.best.objectiveValue, 46, 1e-9);

  // 3. Tie-breaker (weighted budget <= 44 AND units_sold >= 130) -> unique (8, 70) at margin 46, units 132
  const unique = OPT.optimizeInterventions(seed, {
    objectiveNodeId: 'gross_margin',
    direction: 'maximize',
    referenceScenarioId: 'reference',
    decisionVariables,
    constraints: [weightedConstraint, { type: 'variable_bound', nodeId: 'units_sold', op: '>=', value: 130 }]
  });
  assert.equal(unique.ok, true);
  assert.equal(unique.tieCount, 1);
  assertNear(unique.best.objectiveValue, 46, 1e-9);
  assert.deepEqual(unique.best.decisionValues, { promo_spend: 8, store_reach: 70 });

  // 4. Infeasible floor (units_sold >= 150) -> 0/9 feasible, tieCount 0, best null
  const infeas = OPT.optimizeInterventions(seed, {
    objectiveNodeId: 'gross_margin',
    direction: 'maximize',
    referenceScenarioId: 'reference',
    decisionVariables,
    constraints: [{ type: 'variable_bound', nodeId: 'units_sold', op: '>=', value: 150 }]
  });
  assert.equal(infeas.ok, true);
  assert.equal(infeas.status, 'infeasible');
  assert.equal(infeas.counts.feasible, 0);
  assert.equal(infeas.tieCount, 0);
  assert.equal(infeas.best, null);
});

test('Case 4 Oracle (Sahyadri Cloud): Exact 393/arm default, 437 enrolled attrition variant, SRM chi2=20 block, underpowered block, and balanced 400/400 supported', () => {
  // Independent normal-approx oracle: ceil(2 * 10^2 * (1.9599639845 + 0.8416212336)^2 / 2^2) = ceil(392.44398) = 393
  const expectedPerArm = Math.ceil((2 * 10 * 10 * Math.pow(1.959963984540054 + 0.8416212335729143, 2)) / (2 * 2));
  assert.equal(expectedPerArm, 393);

  const defaultPlan = EXP.planExperiment({
    designType: 'two_arm_fixed_horizon',
    objective: 'Evaluate whether guided checklist increases weekly account revenue.',
    estimand: 'ATE (ITT difference in weekly_revenue between guided and standard onboarding)',
    randomizationUnit: 'account',
    primaryOutcome: 'weekly_revenue',
    outcomeUnit: 'USD',
    treatmentLabel: 'Guided checklist',
    controlLabel: 'Standard onboarding',
    alpha: 0.05,
    power: 0.8,
    allocationRatio: 0.5,
    baselineMean: 50,
    baselineSd: 10,
    mde: 2,
    attritionRate: 0
  });
  assert.equal(defaultPlan.ok, true);
  assert.equal(defaultPlan.sizing.nPerArm, 393);
  assert.equal(defaultPlan.sizing.nTotal, 786);

  // Variant with SD=15, MDE=3, 10% attrition, 100/day -> 393 analyzed/arm, 437 enrolled/arm (874 total), 9 days
  const variantPlan = EXP.planExperiment({
    designType: 'two_arm_fixed_horizon',
    objective: 'Evaluate onboarding lift under 10% attrition.',
    estimand: 'ITT ATE on weekly_revenue',
    randomizationUnit: 'account',
    primaryOutcome: 'weekly_revenue',
    outcomeUnit: 'USD',
    treatmentLabel: 'Guided checklist',
    controlLabel: 'Standard onboarding',
    alpha: 0.05,
    power: 0.8,
    allocationRatio: 0.5,
    baselineMean: 50,
    baselineSd: 15,
    mde: 3,
    attritionRate: 0.1,
    eligibleUnitsPerDay: 100
  });
  assert.equal(variantPlan.ok, true);
  assert.equal(variantPlan.sizing.nPerArm, 393);
  assert.equal(variantPlan.sizing.nPerArmWithAttrition, 437);
  assert.equal(variantPlan.sizing.nTotalWithAttrition, 874);
  assert.equal(variantPlan.sizing.estimatedDays, 9);

  const ds = Cases.getCaseDatasets('case_4_sahyadri_experiments');

  // 1. SRM-broken (300/200) -> chi2 = 20.0, serious_mismatch, recommendationBlocked: true
  const srmRes = EXP.analyzeExperiment(ds.srmBroken.dataset, defaultPlan, ds.srmBroken.mapping);
  assertNear(srmRes.srm.chiSquare, 20.0, 1e-9);
  assert.equal(srmRes.srm.status, 'serious_mismatch');
  assert.equal(srmRes.srm.srmFlagged, true);
  assert.equal(srmRes.recommendationBlocked, true);

  // 2. Underpowered (40/40 vs 786 planned) -> underpowered_or_tiny, recommendationBlocked: true
  const underRes = EXP.analyzeExperiment(ds.underpowered.dataset, defaultPlan, ds.underpowered.mapping);
  assert.equal(underRes.decisionStatus, 'underpowered_or_tiny');
  assert.equal(underRes.recommendationBlocked, true);

  // 3. Balanced 400/400 (+3.0 USD lift vs MDE 2.0) -> SRM pass, ciExceedsMde: true, supported_positive
  const balRes = EXP.analyzeExperiment(ds.balancedSupported.dataset, defaultPlan, ds.balancedSupported.mapping);
  assert.equal(balRes.ok, true);
  assert.equal(balRes.srm.srmFlagged, false);
  assertNear(balRes.primary.estimate, 3.0, 1e-6);
  assert.equal(balRes.significance.ciExceedsMde, true);
  assert.equal(balRes.decisionStatus, 'supported_positive');
  assert.equal(balRes.recommendationBlocked, false);
});
