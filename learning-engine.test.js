'use strict';

/* Unit & Real-Engine Checkpoint Evaluation Tests for learning-engine.js.
 * Covers all 4 cases end-to-end through authoritative kernels, wrong attempts,
 * skip semantics (skipped != passed), challenge mode hints, stale invalidation,
 * and unsupported condition rejection. */

const test = require('node:test');
const assert = require('node:assert/strict');

const CA = require('./analysis.js');
const EST = require('./estimator.js');
const OPT = require('./optimizer.js');
const EXP = require('./experiment.js');
const Cases = require('./learning-cases.js');
const LEng = require('./learning-engine.js');

test('Skip semantics, wrong attempts, retry, challenge mode hints, and unknown condition rejection', () => {
  const c1 = Cases.getCaseById('case_1_retail_foundations');
  let sess = LEng.createLessonSession(c1, { challengeMode: true });
  assert.equal(sess.challengeMode, true);
  assert.equal(LEng.summarizeProgress(sess, c1).passedCount, 0);

  // Wrong view fails action checkpoint (never grants button-click credit)
  const bad1 = LEng.checkCurrentActionStep(sess, c1, {
    view: 'canvas',
    model: Cases.getCaseSeedModel(c1.id),
    activeScenarioId: 'campaign'
  });
  assert.equal(bad1.ok, false);
  assert.equal(bad1.session.steps[c1.steps[0].id].status, LEng.STEP_STATUS.PENDING);
  assert.equal(bad1.session.steps[c1.steps[0].id].attempts, 1);

  // Skip marks step skipped (NOT passed) and advances index
  sess = LEng.skipStep(bad1.session, c1);
  assert.equal(sess.steps[c1.steps[0].id].status, LEng.STEP_STATUS.SKIPPED);
  assert.equal(sess.currentIndex, 1);
  const sum = LEng.summarizeProgress(sess, c1);
  assert.equal(sum.skippedCount, 1);
  assert.equal(sum.passedCount, 0);
  assert.equal(sum.allPassed, false);

  // Reveal hint does not auto-pass
  sess = LEng.revealHint(sess, c1);
  assert.equal(sess.steps[c1.steps[1].id].hintRevealed, true);
  assert.equal(sess.steps[c1.steps[1].id].status, LEng.STEP_STATUS.PENDING);

  // Unknown declarative condition is rejected safely
  const unknown = LEng.evaluateActionCondition({ type: 'eval_arbitrary_js' }, {});
  assert.equal(unknown.ok, false);
});

test('Case 1 & Case 2 full end-to-end real-engine walkthrough + stale checkpoint invalidation', () => {
  // --- Case 1 ---
  const c1 = Cases.getCaseById('case_1_retail_foundations');
  const m1 = Cases.getCaseSeedModel(c1.id);
  let s1 = LEng.createLessonSession(c1);

  // Step 1: Campaign attribution on scenario view
  let r = LEng.checkCurrentActionStep(s1, c1, { view: 'scenario', model: m1, activeScenarioId: 'campaign' });
  assert.equal(r.ok, true);
  s1 = LEng.goToStep(r.session, c1, 1);

  // Step 2: Explicit do(ads=0) fails when ads=10, passes when do(ads=0)
  r = LEng.checkCurrentActionStep(s1, c1, { view: 'canvas', model: m1, activeScenarioId: 'campaign' });
  assert.equal(r.ok, false);
  const m1Do0 = JSON.parse(JSON.stringify(m1));
  m1Do0.scenarios.find((s) => s.id === 'campaign').overrides.ads = { mode: 'do', value: 0 };
  r = LEng.checkCurrentActionStep(r.session, c1, { view: 'canvas', model: m1Do0, activeScenarioId: 'campaign' });
  assert.equal(r.ok, true);
  s1 = LEng.goToStep(r.session, c1, 2);

  // Step 3: Sensitivity sweep passes when fresh, reverts to STALE when sensitivityState.stale = true
  const sensRes = CA.sensitivityAnalysis(m1, m1.scenarios.find((s) => s.id === 'campaign'), 'profit', {
    targets: [{ kind: 'edge_coefficient', id: 'e2', range: { min: 5, max: 12 } }],
    steps: 3
  });
  r = LEng.checkCurrentActionStep(s1, c1, {
    view: 'scenario',
    model: m1,
    activeScenarioId: 'campaign',
    sensitivityState: { result: sensRes, stale: false }
  });
  assert.equal(r.ok, true);
  s1 = r.session;
  const staleSynced = LEng.syncStaleCheckpoints(s1, c1, {
    view: 'scenario',
    model: m1,
    activeScenarioId: 'campaign',
    sensitivityState: { result: sensRes, stale: true }
  });
  assert.equal(staleSynced.steps.c1_s3_sensitivity.status, LEng.STEP_STATUS.STALE);

  // Step 4: Knowledge check wrong -> retry right
  s1 = LEng.goToStep(s1, c1, 3);
  assert.equal(LEng.submitKnowledgeStep(s1, c1, 'b').ok, false);
  const okK = LEng.submitKnowledgeStep(s1, c1, 'a');
  assert.equal(okK.ok, true);
  assert.equal(LEng.summarizeProgress(okK.session, c1).allPassed, true);

  // --- Case 2 ---
  const c2 = Cases.getCaseById('case_2_loyalty_inference');
  const m2 = Cases.getCaseSeedModel(c2.id);
  const ds2 = Cases.getCaseDatasets(c2.id);
  let s2 = LEng.createLessonSession(c2);

  const naiveRes = EST.estimateATE(ds2.confounded.dataset, m2, {
    strategy: 'backdoor',
    mapping: ds2.confounded.mapping,
    adjustmentSet: []
  });
  r = LEng.checkCurrentActionStep(s2, c2, { model: m2, empiricalSession: { result: naiveRes }, empiricalStale: false });
  assert.equal(r.ok, true);
  s2 = LEng.goToStep(r.session, c2, 1);
  s2 = LEng.submitKnowledgeStep(s2, c2, 'a').session;
  s2 = LEng.goToStep(s2, c2, 2);

  const adjRes = EST.estimateATE(ds2.confounded.dataset, m2, {
    strategy: 'backdoor',
    mapping: ds2.confounded.mapping,
    adjustmentSet: ['confounder_z']
  });
  r = LEng.checkCurrentActionStep(s2, c2, { model: m2, empiricalSession: { result: adjRes }, empiricalStale: false });
  assert.equal(r.ok, true);
  s2 = LEng.goToStep(r.session, c2, 3);
  s2 = LEng.submitKnowledgeStep(s2, c2, 'a').session;
  assert.equal(LEng.summarizeProgress(s2, c2).allPassed, true);
});

test('Case 3 & Case 4 full end-to-end real-engine walkthrough (weighted tie, scenario creation, infeasibility, 393/arm, SRM block)', () => {
  // --- Case 3 ---
  const c3 = Cases.getCaseById('case_3_deccan_optimization');
  const m3 = Cases.getCaseSeedModel(c3.id);
  let s3 = LEng.createLessonSession(c3);

  const decisionVariables = [
    { nodeId: 'promo_spend', values: [0, 4, 8] },
    { nodeId: 'store_reach', values: [60, 70, 80] }
  ];
  const wConstraint = {
    type: 'budget_sum',
    nodeIds: ['promo_spend', 'store_reach'],
    weights: { promo_spend: 1, store_reach: 0.5 },
    unit: '₹ Cr',
    max: 44
  };
  const optTie = OPT.optimizeInterventions(m3, {
    objectiveNodeId: 'gross_margin',
    direction: 'maximize',
    referenceScenarioId: 'reference',
    decisionVariables,
    constraints: [wConstraint]
  });
  let r = LEng.checkCurrentActionStep(s3, c3, {
    model: m3,
    optimizerSession: { result: optTie, constraints: [wConstraint] },
    optimizerStale: false
  });
  assert.equal(r.ok, true);
  s3 = LEng.goToStep(r.session, c3, 1);

  // Step 2: Numeric knowledge check rejects wrong/non-numeric, accepts 46
  assert.equal(LEng.submitKnowledgeStep(s3, c3, 'abc').ok, false);
  assert.equal(LEng.submitKnowledgeStep(s3, c3, '48').ok, false);
  r = LEng.submitKnowledgeStep(s3, c3, '46');
  assert.equal(r.ok, true);
  s3 = LEng.goToStep(r.session, c3, 2);

  // Step 3: Explicit user scenario creation
  assert.equal(LEng.checkCurrentActionStep(s3, c3, { model: m3 }).ok, false);
  const m3WithScen = JSON.parse(JSON.stringify(m3));
  m3WithScen.scenarios.push({
    id: 'opt_created_1',
    name: 'Optimal budget plan',
    isReference: false,
    overrides: { promo_spend: { mode: 'do', value: 8 }, store_reach: { mode: 'do', value: 70 } }
  });
  r = LEng.checkCurrentActionStep(s3, c3, { model: m3WithScen });
  assert.equal(r.ok, true);
  s3 = LEng.goToStep(r.session, c3, 3);

  // Step 4: Infeasible floor units_sold >= 150
  const optInfeas = OPT.optimizeInterventions(m3WithScen, {
    objectiveNodeId: 'gross_margin',
    direction: 'maximize',
    referenceScenarioId: 'reference',
    decisionVariables,
    constraints: [{ type: 'variable_bound', nodeId: 'units_sold', op: '>=', value: 150 }]
  });
  r = LEng.checkCurrentActionStep(s3, c3, {
    model: m3WithScen,
    optimizerSession: { result: optInfeas, constraints: [] },
    optimizerStale: false
  });
  assert.equal(r.ok, true);
  assert.equal(LEng.summarizeProgress(r.session, c3).allPassed, true);

  // --- Case 4 ---
  const c4 = Cases.getCaseById('case_4_sahyadri_experiments');
  const m4 = Cases.getCaseSeedModel(c4.id);
  const ds4 = Cases.getCaseDatasets(c4.id);
  let s4 = LEng.createLessonSession(c4);

  const plan = EXP.planExperiment({
    designType: 'two_arm_fixed_horizon',
    objective: 'Test guided checklist',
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
    baselineSd: 10,
    mde: 2,
    attritionRate: 0
  });
  r = LEng.checkCurrentActionStep(s4, c4, { model: m4, experimentSession: { planResult: plan }, experimentPlanStale: false });
  assert.equal(r.ok, true);
  s4 = LEng.goToStep(r.session, c4, 1);

  assert.equal(LEng.submitKnowledgeStep(s4, c4, '400').ok, false);
  r = LEng.submitKnowledgeStep(s4, c4, '393');
  assert.equal(r.ok, true);
  s4 = LEng.goToStep(r.session, c4, 2);

  const srmRes = EXP.analyzeExperiment(ds4.srmBroken.dataset, plan, ds4.srmBroken.mapping);
  r = LEng.checkCurrentActionStep(s4, c4, {
    model: m4,
    experimentSession: { planResult: plan, analysisResult: srmRes },
    experimentAnalysisStale: false
  });
  assert.equal(r.ok, true);
  s4 = LEng.goToStep(r.session, c4, 3);
  r = LEng.submitKnowledgeStep(s4, c4, 'a');
  assert.equal(r.ok, true);
  assert.equal(LEng.summarizeProgress(r.session, c4).allPassed, true);
});

test('Phase 7 Gate C regression: syncStaleCheckpoints does not mutually invalidate sequential Case 2/3 steps, but flags genuine workbench staleness', () => {
  // Case 2: Step 1 (naive blocked) + Step 3 (backdoor adjusted) share empiricalSession.result
  const c2 = Cases.getCaseById('case_2_loyalty_inference');
  const m2 = Cases.getCaseSeedModel(c2.id);
  const ds2 = Cases.getCaseDatasets(c2.id).confounded;
  let s2 = LEng.createLessonSession(c2);
  const naive = EST.estimateATE(ds2.dataset, m2, {
    strategy: 'backdoor',
    mapping: ds2.mapping,
    adjustmentSet: []
  });
  s2 = LEng.checkCurrentActionStep(s2, c2, { model: m2, empiricalSession: { result: naive }, empiricalStale: false }).session;
  s2 = LEng.goToStep(s2, c2, 1);
  s2 = LEng.submitKnowledgeStep(s2, c2, 'a').session;
  s2 = LEng.goToStep(s2, c2, 2);
  // Mid-edit staleness while preparing Step 3 (checking confounder_z before clicking Estimate ATE) must NOT mark Step 1 stale
  s2 = LEng.syncStaleCheckpoints(s2, c2, { model: m2, empiricalSession: { result: naive }, empiricalStale: true });
  assert.equal(s2.steps.c2_s1_naive_blocked.status, 'passed');
  const adj = EST.estimateATE(ds2.dataset, m2, {
    strategy: 'backdoor',
    mapping: ds2.mapping,
    adjustmentSet: ['confounder_z']
  });
  s2 = LEng.checkCurrentActionStep(s2, c2, { model: m2, empiricalSession: { result: adj }, empiricalStale: false }).session;
  s2 = LEng.goToStep(s2, c2, 3);
  s2 = LEng.submitKnowledgeStep(s2, c2, 'a').session;

  // Running syncStaleCheckpoints on clean adjusted state must preserve 4/4 verified (NOT mark Step 1 stale!)
  const s2Synced = LEng.syncStaleCheckpoints(s2, c2, { model: m2, empiricalSession: { result: adj }, empiricalStale: false });
  assert.equal(LEng.summarizeProgress(s2Synced, c2).allPassed, true);
  assert.equal(LEng.summarizeProgress(s2Synced, c2).staleCount, 0);

  // Genuine empiricalStale: true MUST flip empirical steps to stale
  const s2Stale = LEng.syncStaleCheckpoints(s2Synced, c2, { model: m2, empiricalSession: { result: adj }, empiricalStale: true });
  assert.ok(LEng.summarizeProgress(s2Stale, c2).staleCount >= 1);
  assert.equal(s2Stale.steps.c2_s3_backdoor_adjusted.status, 'stale');

  // Case 3: Step 1 (weighted feasible) + Step 4 (infeasible) share optimizerSession.result
  const c3 = Cases.getCaseById('case_3_deccan_optimization');
  const m3 = Cases.getCaseSeedModel(c3.id);
  let s3 = LEng.createLessonSession(c3);
  const decisionVariables = [
    { nodeId: 'promo_spend', mode: 'discrete', values: [0, 4, 8] },
    { nodeId: 'store_reach', mode: 'discrete', values: [60, 70, 80] }
  ];
  const optFeas = OPT.optimizeInterventions(m3, {
    objectiveNodeId: 'gross_margin',
    direction: 'maximize',
    referenceScenarioId: 'reference',
    decisionVariables,
    constraints: [{ type: 'budget_sum', nodeIds: ['promo_spend', 'store_reach'], weights: { promo_spend: 1, store_reach: 0.5 }, unit: '₹ Cr', max: 44 }]
  });
  s3 = LEng.checkCurrentActionStep(s3, c3, { model: m3, optimizerSession: { result: optFeas }, optimizerStale: false }).session;
  s3 = LEng.goToStep(s3, c3, 1);
  s3 = LEng.submitKnowledgeStep(s3, c3, '46').session;
  s3 = LEng.goToStep(s3, c3, 2);
  const m3Scen = JSON.parse(JSON.stringify(m3));
  m3Scen.scenarios.push({ id: 'opt_copy', name: 'Optimized Gross margin', isReference: false, overrides: { promo_spend: { mode: 'do', value: 8 }, store_reach: { mode: 'do', value: 70 } } });
  s3 = LEng.checkCurrentActionStep(s3, c3, { model: m3Scen }).session;
  s3 = LEng.goToStep(s3, c3, 3);
  // Mid-edit staleness while adding Units sold >= 150 bound on Step 4 (before clicking Run optimization) must NOT mark Step 1 stale
  s3 = LEng.syncStaleCheckpoints(s3, c3, { model: m3Scen, optimizerSession: { result: optFeas }, optimizerStale: true });
  assert.equal(s3.steps.c3_s1_weighted_opt.status, 'passed');
  const optInf = OPT.optimizeInterventions(m3Scen, {
    objectiveNodeId: 'gross_margin',
    direction: 'maximize',
    referenceScenarioId: 'reference',
    decisionVariables,
    constraints: [{ type: 'variable_bound', nodeId: 'units_sold', op: '>=', value: 150 }]
  });
  s3 = LEng.checkCurrentActionStep(s3, c3, { model: m3Scen, optimizerSession: { result: optInf }, optimizerStale: false }).session;

  // Running syncStaleCheckpoints with optInf active must keep Step 1 AND Step 4 passed (4/4 verified)
  const s3Synced = LEng.syncStaleCheckpoints(s3, c3, { model: m3Scen, optimizerSession: { result: optInf }, optimizerStale: false });
  assert.equal(LEng.summarizeProgress(s3Synced, c3).allPassed, true);
  assert.equal(LEng.summarizeProgress(s3Synced, c3).staleCount, 0);

  // Genuine optimizerStale: true MUST flip optimizer steps to stale
  const s3Stale = LEng.syncStaleCheckpoints(s3Synced, c3, { model: m3Scen, optimizerSession: { result: optInf }, optimizerStale: true });
  assert.equal(s3Stale.steps.c3_s4_infeasible_and_limit.status, 'stale');
});

test('Phase 8B C6 regression: syncStaleCheckpoints re-evaluates explicit_do_override_check and optimizer_scenario_created', () => {
  // 1. Case 1 Step 2 (explicit_do_override_check): deleting do(ads=0) reverts passed step to stale
  const c1 = Cases.getCaseById('case_1_retail_foundations');
  const m1 = Cases.getCaseSeedModel(c1.id);
  let s1 = LEng.createLessonSession(c1);
  s1 = LEng.checkCurrentActionStep(s1, c1, { view: 'scenario', model: m1, activeScenarioId: 'campaign' }).session;
  s1 = LEng.goToStep(s1, c1, 1);

  const m1Do0 = JSON.parse(JSON.stringify(m1));
  m1Do0.scenarios.find((s) => s.id === 'campaign').overrides.ads = { mode: 'do', value: 0 };
  const pass2 = LEng.checkCurrentActionStep(s1, c1, { view: 'canvas', model: m1Do0, activeScenarioId: 'campaign' });
  assert.equal(pass2.ok, true);
  s1 = pass2.session;

  // Switching active view/scenario while Campaign still holds do(ads=0) keeps Step 1 and Step 2 passed
  const keepSynced = LEng.syncStaleCheckpoints(s1, c1, { view: 'scenario', model: m1Do0, activeScenarioId: 'reference' });
  assert.equal(keepSynced.steps.c1_s1_attribution.status, LEng.STEP_STATUS.PASSED);
  assert.equal(keepSynced.steps.c1_s2_do_zero.status, LEng.STEP_STATUS.PASSED);

  // Clearing explicit do(ads=0) override MUST revert c1_s2_do_zero to stale
  const m1Cleared = JSON.parse(JSON.stringify(m1Do0));
  delete m1Cleared.scenarios.find((s) => s.id === 'campaign').overrides.ads;
  const clearedSynced = LEng.syncStaleCheckpoints(keepSynced, c1, { view: 'canvas', model: m1Cleared, activeScenarioId: 'campaign' });
  assert.equal(clearedSynced.steps.c1_s2_do_zero.status, LEng.STEP_STATUS.STALE);

  // 2. Case 3 Step 3 (optimizer_scenario_created): removing created scenario reverts passed step to stale
  const c3 = Cases.getCaseById('case_3_deccan_optimization');
  const m3 = Cases.getCaseSeedModel(c3.id);
  let s3 = LEng.createLessonSession(c3);
  s3 = LEng.goToStep(s3, c3, 2);

  const m3WithScen = JSON.parse(JSON.stringify(m3));
  m3WithScen.scenarios.push({
    id: 'opt_created_c6',
    name: 'Optimal budget plan',
    isReference: false,
    overrides: { promo_spend: { mode: 'do', value: 8 }, store_reach: { mode: 'do', value: 70 } }
  });
  const pass3 = LEng.checkCurrentActionStep(s3, c3, { model: m3WithScen });
  assert.equal(pass3.ok, true);
  s3 = LEng.goToStep(pass3.session, c3, 3);

  // With scenario still present, syncStaleCheckpoints keeps c3_s3_create_scenario passed
  const intactSynced = LEng.syncStaleCheckpoints(s3, c3, { model: m3WithScen });
  assert.equal(intactSynced.steps.c3_s3_create_scenario.status, LEng.STEP_STATUS.PASSED);

  // Removing the optimizer-created scenario MUST revert c3_s3_create_scenario to stale
  const removedSynced = LEng.syncStaleCheckpoints(intactSynced, c3, { model: m3 });
  assert.equal(removedSynced.steps.c3_s3_create_scenario.status, LEng.STEP_STATUS.STALE);
});

test('Phase 8E learning-engine defensive guards: missing inputs, wrong step kinds, stale reversion, and grading edge cases', () => {
  const c1 = Cases.getCaseById('case_1_retail_foundations');
  const m1 = Cases.getCaseSeedModel(c1.id);
  const c2 = Cases.getCaseById('case_2_loyalty_inference');
  const m2 = Cases.getCaseSeedModel(c2.id);
  const ds2 = Cases.getCaseDatasets(c2.id).confounded;
  const c3 = Cases.getCaseById('case_3_deccan_optimization');
  const m3 = Cases.getCaseSeedModel(c3.id);
  const c4 = Cases.getCaseById('case_4_sahyadri_experiments');
  const ds4 = Cases.getCaseDatasets(c4.id);

  // Calling checkCurrentActionStep on knowledge step & submitKnowledgeStep on action step
  let s1 = LEng.createLessonSession(c1);
  assert.equal(LEng.submitKnowledgeStep(s1, c1, 'a').ok, false);
  s1 = LEng.goToStep(s1, c1, 3);
  assert.equal(LEng.checkCurrentActionStep(s1, c1, { model: m1 }).ok, false);

  // Passing action step then re-checking with invalid context reverts PASSED -> STALE
  s1 = LEng.goToStep(s1, c1, 0);
  const pass1 = LEng.checkCurrentActionStep(s1, c1, { view: 'scenario', model: m1, activeScenarioId: 'campaign' });
  assert.equal(pass1.ok, true);
  const failRecheck = LEng.checkCurrentActionStep(pass1.session, c1, { view: 'canvas', model: m1, activeScenarioId: 'campaign' });
  assert.equal(failRecheck.ok, false);
  assert.equal(failRecheck.session.steps[c1.steps[0].id].status, LEng.STEP_STATUS.STALE);

  // Case 1 Step 2 syncStaleCheckpoints when the scenario containing do(ads=0) is removed
  let s1Do = LEng.goToStep(LEng.createLessonSession(c1), c1, 1);
  const m1Do = JSON.parse(JSON.stringify(m1));
  m1Do.scenarios.find((s) => s.id === 'campaign').overrides.ads = { mode: 'do', value: 0 };
  s1Do = LEng.checkCurrentActionStep(s1Do, c1, { view: 'canvas', model: m1Do, activeScenarioId: 'campaign' }).session;
  const m1NoCampaign = JSON.parse(JSON.stringify(m1Do));
  m1NoCampaign.scenarios = m1NoCampaign.scenarios.filter((s) => s.id !== 'campaign');
  assert.equal(LEng.syncStaleCheckpoints(s1Do, c1, { model: m1NoCampaign }).steps.c1_s2_do_zero.status, LEng.STEP_STATUS.STALE);

  // Missing scenario / missing workbench / stale workbench / invalid condition branches
  assert.equal(LEng.evaluateActionCondition(null, {}).ok, false);
  assert.equal(LEng.evaluateActionCondition(c1.steps[0].condition, { view: 'scenario', model: m1, activeScenarioId: 'reference' }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c1.steps[1].condition, { model: m1, activeScenarioId: 'reference' }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c1.steps[2].condition, { model: m1 }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c1.steps[2].condition, { model: m1, sensitivityState: { result: { targetId: 'profit', entries: [{ valid: false }] }, stale: false } }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c1.steps[2].condition, { model: m1, sensitivityState: { result: { targetId: 'revenue', entries: [{ valid: true }] }, stale: false } }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c1.steps[2].condition, { model: m1, sensitivityState: { result: { targetId: 'profit', entries: [{ valid: true }] }, stale: true } }).ok, false);

  // Empirical blocked & identified edge cases
  const naive = EST.estimateATE(ds2.dataset, m2, { strategy: 'backdoor', mapping: ds2.mapping, adjustmentSet: [] });
  const adj = EST.estimateATE(ds2.dataset, m2, { strategy: 'backdoor', mapping: ds2.mapping, adjustmentSet: ['confounder_z'] });
  assert.equal(LEng.evaluateActionCondition(c2.steps[0].condition, { model: m2 }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c2.steps[0].condition, { model: m2, empiricalSession: { result: naive }, empiricalStale: true }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c2.steps[0].condition, { model: m2, empiricalSession: { result: adj }, empiricalStale: false }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c2.steps[2].condition, { model: m2 }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c2.steps[2].condition, { model: m2, empiricalSession: { result: adj }, empiricalStale: true }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c2.steps[2].condition, { model: m2, empiricalSession: { result: naive }, empiricalStale: false }).ok, false);

  // Optimizer feasible & infeasible edge cases
  const optOk = OPT.optimizeInterventions(m3, {
    objectiveNodeId: 'gross_margin',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'promo_spend', values: [0, 4, 8] }, { nodeId: 'store_reach', values: [60, 70, 80] }]
  });
  assert.equal(LEng.evaluateActionCondition(c3.steps[0].condition, { model: m3 }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c3.steps[0].condition, { model: m3, optimizerSession: { result: optOk }, optimizerStale: true }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c3.steps[0].condition, { model: m3, optimizerSession: { result: optOk, constraints: [] }, optimizerStale: false }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c3.steps[3].condition, { model: m3 }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c3.steps[3].condition, { model: m3, optimizerSession: { result: optOk }, optimizerStale: true }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c3.steps[3].condition, { model: m3, optimizerSession: { result: optOk }, optimizerStale: false }).ok, false);

  // Experiment plan & SRM edge cases + experiment_itt_outcome condition
  assert.equal(LEng.evaluateActionCondition(c4.steps[0].condition, {}).ok, false);
  assert.equal(LEng.evaluateActionCondition(c4.steps[0].condition, { experimentSession: { planResult: { ok: true, sizing: { nPerArm: 100, nTotal: 200 } } }, experimentPlanStale: true }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c4.steps[0].condition, { experimentSession: { planResult: { ok: true, sizing: { nPerArm: 100, nTotal: 200 } } }, experimentPlanStale: false }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c4.steps[2].condition, {}).ok, false);
  assert.equal(LEng.evaluateActionCondition(c4.steps[2].condition, { experimentSession: { analysisResult: { srm: { status: 'ok' } } }, experimentAnalysisStale: true }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c4.steps[2].condition, { experimentSession: { analysisResult: { srm: { status: 'ok', srmFlagged: false }, recommendationBlocked: false } }, experimentAnalysisStale: false }).ok, false);
  assert.equal(LEng.evaluateActionCondition({ type: 'experiment_itt_outcome', expectedDecisionStatus: 'statistically_and_practically_significant', requireCiExceedsMde: true }, {}).ok, false);
  assert.equal(LEng.evaluateActionCondition({ type: 'experiment_itt_outcome', expectedDecisionStatus: 'statistically_and_practically_significant', requireCiExceedsMde: true }, {
    experimentSession: { analysisResult: { decisionStatus: 'statistically_and_practically_significant', significance: { ciExceedsMde: false }, analysisFingerprint: 'fp' } },
    experimentAnalysisStale: false
  }).ok, false);
  assert.equal(LEng.evaluateActionCondition({ type: 'experiment_itt_outcome', expectedDecisionStatus: 'statistically_and_practically_significant', requireCiExceedsMde: true }, {
    experimentSession: { analysisResult: { decisionStatus: 'statistically_and_practically_significant', significance: { ciExceedsMde: true }, analysisFingerprint: 'fp' } },
    experimentAnalysisStale: false
  }).ok, true);

  // Knowledge response grading edge cases
  assert.equal(LEng.gradeKnowledgeResponse(null, 'a').ok, false);
  assert.equal(LEng.gradeKnowledgeResponse({ inputType: 'choice', options: [{ id: 'a' }], correctOptionId: 'a' }, '').ok, false);
  assert.equal(LEng.gradeKnowledgeResponse({ inputType: 'choice', options: [{ id: 'a' }], correctOptionId: 'a' }, 'z').ok, false);
  assert.equal(LEng.gradeKnowledgeResponse({ inputType: 'number', expectedValue: 10, unit: 'USD' }, '').ok, false);
  assert.equal(LEng.gradeKnowledgeResponse({ inputType: 'essay' }, 'text').ok, false);

  // Utility guards: null caseDef, summarizeProgress on empty, skipStep on already-passed step does not overwrite
  assert.equal(LEng.getCurrentStep(null, c1), null);
  assert.equal(LEng.summarizeProgress({}, { steps: [] }).allPassed, false);
  const keepPassed = LEng.skipStep(pass1.session, c1);
  assert.equal(keepPassed.steps[c1.steps[0].id].status, LEng.STEP_STATUS.PASSED);
  assert.equal(LEng.syncStaleCheckpoints(null, c1, {}), null);
  assert.ok(ds4.srmBroken.dataset);

  // Additional edge cases: experiment_plan_sized missing/stale, srm non-blocking, empirical wrong strategy/adj/ATE, optimizer wrong obj/tie/value
  const badPlanRes = LEng.evaluateActionCondition(c4.steps[0].condition, {
    experimentSession: { planResult: { ok: false, sizing: null } },
    experimentPlanStale: false
  });
  assert.equal(badPlanRes.ok, false);
  assert.equal(LEng.evaluateActionCondition(c4.steps[2].condition, {
    experimentSession: { analysisResult: { srm: { status: 'serious_mismatch', srmFlagged: true }, recommendationBlocked: false } },
    experimentAnalysisStale: false
  }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c4.steps[2].condition, {
    experimentSession: { analysisResult: { srm: { status: 'caution', srmFlagged: false }, recommendationBlocked: true } },
    experimentAnalysisStale: false
  }).ok, false);
  assert.equal(LEng.evaluateActionCondition({ type: 'experiment_itt_outcome', expectedDecisionStatus: 'inconclusive' }, {
    experimentSession: { analysisResult: { decisionStatus: 'blocked_validity', analysisFingerprint: 'x' } },
    experimentAnalysisStale: true
  }).ok, false);
  assert.equal(LEng.evaluateActionCondition({ type: 'experiment_itt_outcome', expectedDecisionStatus: 'inconclusive' }, {
    experimentSession: { analysisResult: { decisionStatus: 'blocked_validity', analysisFingerprint: 'x' } },
    experimentAnalysisStale: false
  }).ok, false);

  // Empirical blocked wrong association & empirical identified wrong strategy / adjustment / ATE
  assert.equal(LEng.evaluateActionCondition(c2.steps[0].condition, {
    model: m2,
    empiricalSession: { result: { ok: true, causalEligible: false, descriptiveAssociation: { estimate: 99 } } },
    empiricalStale: false
  }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c2.steps[2].condition, {
    model: m2,
    empiricalSession: { result: { ok: true, causalEligible: true, strategy: 'randomized_experiment', adjustmentSet: ['confounder_z'], estimate: 3 } },
    empiricalStale: false
  }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c2.steps[2].condition, {
    model: m2,
    empiricalSession: { result: { ok: true, causalEligible: true, strategy: 'backdoor', adjustmentSet: [], estimate: 3 } },
    empiricalStale: false
  }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c2.steps[2].condition, {
    model: m2,
    empiricalSession: { result: { ok: true, causalEligible: true, strategy: 'backdoor', adjustmentSet: ['confounder_z'], estimate: 9 } },
    empiricalStale: false
  }).ok, false);

  // Optimizer feasible wrong objective, wrong objectiveValue, wrong tieCount, and optimizer_scenario_created with non-matching scenario
  const fakeWeighted = {
    ok: true,
    status: 'feasible',
    objectiveNodeId: 'gross_margin',
    counts: { feasible: 2, evaluated: 9 },
    tieCount: 1,
    best: { objectiveValue: 99, constraintResults: [{ type: 'budget_sum' }] }
  };
  assert.equal(LEng.evaluateActionCondition(c3.steps[0].condition, { model: m3, optimizerSession: { result: { ...fakeWeighted, objectiveNodeId: 'units_sold' } }, optimizerStale: false }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c3.steps[0].condition, { model: m3, optimizerSession: { result: fakeWeighted }, optimizerStale: false }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c3.steps[0].condition, { model: m3, optimizerSession: { result: { ...fakeWeighted, best: { objectiveValue: c3.steps[0].condition.expectedObjectiveValue, constraintResults: [{ type: 'budget_sum' }] } } }, optimizerStale: false }).ok, false);

  const m3BadScen = JSON.parse(JSON.stringify(m3));
  m3BadScen.scenarios.push({ id: 'bad_opt', name: 'Wrong plan', isReference: false, overrides: { promo_spend: { mode: 'do', value: 0 }, store_reach: { mode: 'do', value: 60 } } });
  assert.equal(LEng.evaluateActionCondition(c3.steps[2].condition, { model: m3BadScen }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c3.steps[2].condition, { model: null }).ok, false);

  // revealHint, goToStep clamp, gradeKnowledgeResponse numeric non-finite & mismatch, scenario_eval missing model
  assert.equal(LEng.evaluateActionCondition(c1.steps[0].condition, { view: 'scenario', model: null }).ok, false);
  assert.equal(LEng.evaluateActionCondition(c1.steps[0].condition, { view: 'scenario', model: m1, activeScenarioId: 'campaign', tolerance: 0.01 }).ok, true);
  assert.equal(LEng.goToStep(s1, { steps: [] }, 5).currentIndex, 0);
  assert.equal(LEng.skipStep(LEng.createLessonSession({ id: 'empty', steps: [] }), { steps: [] }).currentIndex, 0);
  assert.equal(LEng.revealHint(LEng.createLessonSession({ id: 'empty', steps: [] }), { steps: [] }).currentIndex, 0);
  assert.equal(LEng.gradeKnowledgeResponse({ inputType: 'number', expectedValue: 5, tolerance: 0, unit: 'u' }, '1e999').ok, false);
  assert.equal(LEng.gradeKnowledgeResponse({ inputType: 'number', expectedValue: 5, tolerance: 0, unit: 'u' }, '5').ok, true);

  // syncStaleCheckpoints reverts Case 1 sensitivity & Case 4 plan when recheck fails even without stale flag
  let s1Sens = LEng.goToStep(LEng.createLessonSession(c1), c1, 2);
  const goodSens = CA.sensitivityAnalysis(m1, m1.scenarios.find((s) => s.id === 'campaign'), 'profit', {
    targets: [{ kind: 'edge_coefficient', id: 'e2', range: { min: 5, max: 12 } }],
    steps: 3
  });
  s1Sens = LEng.checkCurrentActionStep(s1Sens, c1, { view: 'scenario', model: m1, activeScenarioId: 'campaign', sensitivityState: { result: goodSens, stale: false } }).session;
  assert.equal(LEng.syncStaleCheckpoints(s1Sens, c1, { model: m1, sensitivityState: null }).steps.c1_s3_sensitivity.status, LEng.STEP_STATUS.STALE);

  let s4Plan = LEng.createLessonSession(c4);
  const plan4 = EXP.planExperiment({ designType: 'two_arm_fixed_horizon', objective: 'O', estimand: 'E', randomizationUnit: 'u', primaryOutcome: 'y', outcomeUnit: 'USD', treatmentLabel: 'T', controlLabel: 'C', alpha: 0.05, power: 0.8, allocationRatio: 0.5, baselineMean: 50, baselineSd: 10, mde: 2, attritionRate: 0 });
  s4Plan = LEng.checkCurrentActionStep(s4Plan, c4, { model: Cases.getCaseSeedModel(c4.id), experimentSession: { planResult: plan4 }, experimentPlanStale: false }).session;
  assert.equal(LEng.syncStaleCheckpoints(s4Plan, c4, { model: Cases.getCaseSeedModel(c4.id), experimentSession: { planResult: plan4 }, experimentPlanStale: true }).steps[c4.steps[0].id].status, LEng.STEP_STATUS.STALE);

  // Altered Campaign output (do(ads=20)) & un-evaluable model (do(ads=-10) log domain) fail scenario_eval cleanly
  const m1Altered = JSON.parse(JSON.stringify(m1));
  m1Altered.scenarios.find((s) => s.id === 'campaign').overrides.ads = { mode: 'do', value: 20 };
  assert.equal(LEng.evaluateActionCondition(c1.steps[0].condition, { view: 'scenario', model: m1Altered, activeScenarioId: 'campaign' }).ok, false);
  const m1LogErr = JSON.parse(JSON.stringify(m1));
  m1LogErr.scenarios.find((s) => s.id === 'campaign').overrides.ads = { mode: 'do', value: -10 };
  assert.equal(LEng.evaluateActionCondition(c1.steps[0].condition, { view: 'scenario', model: m1LogErr, activeScenarioId: 'campaign' }).ok, false);

  // Optimizer infeasible / missing counts & optimizer_scenario_created with log-domain invalid scenario
  assert.equal(LEng.evaluateActionCondition(c3.steps[0].condition, { model: m3, optimizerSession: { result: { ok: false, status: 'infeasible', best: null } }, optimizerStale: false }).ok, false);
  const m3BadDomain = JSON.parse(JSON.stringify(m3));
  m3BadDomain.scenarios.push({ id: 'bad_log', name: 'Bad Log', isReference: false, overrides: { promo_spend: { mode: 'do', value: -999 } } });
  assert.equal(LEng.evaluateActionCondition(c3.steps[2].condition, { model: m3BadDomain }).ok, false);

  // Case 4 Step 3 (SRM) missing srm object & syncStaleCheckpoints with null model on do() step
  assert.equal(LEng.evaluateActionCondition(c4.steps[2].condition, { experimentSession: { analysisResult: { srm: null } }, experimentAnalysisStale: false }).ok, false);
  assert.equal(LEng.syncStaleCheckpoints(s1Do, c1, { model: null }).steps.c1_s2_do_zero.status, LEng.STEP_STATUS.PASSED);
  assert.equal(LEng.summarizeProgress(null, null).totalSteps, 0);
  assert.equal(LEng.summarizeProgress({ steps: {} }, c1).pendingCount, c1.steps.length);
  assert.equal(LEng.getCurrentStep({ currentIndex: 99 }, c1).id, c1.steps[c1.steps.length - 1].id);
});
