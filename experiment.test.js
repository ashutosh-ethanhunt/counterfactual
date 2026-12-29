'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const CausalDataset = require('./dataset.js');
const CausalEstimator = require('./estimator.js');
const CausalExperiment = require('./experiment.js');

function assertNear(actual, expected, tol, label) {
  assert.equal(typeof actual, 'number', (label || 'value') + ' must be a number');
  assert.ok(Number.isFinite(actual), (label || 'value') + ' must be finite, got ' + actual);
  const diff = Math.abs(actual - expected);
  assert.ok(
    diff <= tol,
    (label || 'value') + ': expected ' + expected + ' ± ' + tol + ', got ' + actual + ' (diff=' + diff + ')'
  );
}

function makeValidPlanSpec(overrides) {
  return Object.assign(
    {
      designType: 'two_arm_fixed_horizon',
      objective: 'Evaluate whether onboarding checklist increases weekly active revenue.',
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
  return CausalDataset.parseCSV(lines.join('\n'));
}

/* =========================================================================
 * 1. Module Contract & Constants
 * ========================================================================= */

test('CausalExperiment exposes required constants and frozen public API', () => {
  assert.equal(CausalExperiment.EXPERIMENT_VERSION, '1.0.0');
  assert.equal(CausalExperiment.PLAN_VERSION, 1);
  assert.equal(CausalExperiment.LOCKED_ALPHA, 0.05);
  assert.equal(CausalExperiment.SRM_ALERT_THRESHOLD, 0.01);
  assert.equal(
    CausalExperiment.PRIVACY_NOTE,
    'Plan and summary receipt only. Raw unit rows and identifiers remain strictly in session memory and are excluded from exports.'
  );
  assert.equal(
    CausalExperiment.SYNTHETIC_PREVIEW_NOTE,
    'Local deterministic synthetic assignment preview for planning only. Never assigns live users or rerandomizes uploaded observations.'
  );
  assert.ok(Object.isFrozen(CausalExperiment));
  assert.equal(typeof CausalExperiment.normalQuantile, 'function');
  assert.equal(typeof CausalExperiment.erfc, 'function');
  assert.equal(typeof CausalExperiment.chiSquare1PValue, 'function');
  assert.equal(typeof CausalExperiment.planExperiment, 'function');
  assert.equal(typeof CausalExperiment.previewSyntheticAssignment, 'function');
  assert.equal(typeof CausalExperiment.checkSRM, 'function');
  assert.equal(typeof CausalExperiment.analyzeExperiment, 'function');
  assert.equal(typeof CausalExperiment.exportPlanSummary, 'function');
  assert.equal(typeof CausalExperiment.exportAnalysisReceipt, 'function');
});

/* =========================================================================
 * 2. High-Precision Normal Quantile, erfc, and Chi-Squared (df = 1)
 * ========================================================================= */

test('normalQuantile matches reference standard normal quantiles to < 1e-9', () => {
  assertNear(CausalExperiment.normalQuantile(0.5), 0, 1e-12, 'z(0.5)');
  assertNear(CausalExperiment.normalQuantile(0.8), 0.8416212335729143, 1e-10, 'z(0.8)');
  assertNear(CausalExperiment.normalQuantile(0.9), 1.2815515655446004, 1e-10, 'z(0.9)');
  assertNear(CausalExperiment.normalQuantile(0.95), 1.6448536269514722, 1e-10, 'z(0.95)');
  assertNear(CausalExperiment.normalQuantile(0.975), 1.959963984540054, 1e-10, 'z(0.975)');
  assertNear(CausalExperiment.normalQuantile(0.995), 2.5758293035489004, 1e-10, 'z(0.995)');
  assertNear(CausalExperiment.normalQuantile(0.025), -1.959963984540054, 1e-10, 'z(0.025)');
  assertNear(CausalExperiment.normalQuantile(1e-6), -4.753424308822899, 1e-9, 'z(1e-6)');
  assertNear(CausalExperiment.normalQuantile(1 - 1e-6), 4.753424308822899, 1e-9, 'z(1-1e-6)');

  assert.throws(() => CausalExperiment.normalQuantile(0), RangeError);
  assert.throws(() => CausalExperiment.normalQuantile(1), RangeError);
  assert.throws(() => CausalExperiment.normalQuantile(-0.1), RangeError);
  assert.throws(() => CausalExperiment.normalQuantile(NaN), RangeError);
});

test('erfc matches high-precision values across small, medium, and extreme arguments', () => {
  assert.equal(CausalExperiment.erfc(0), 1);
  assertNear(CausalExperiment.erfc(0.5), 0.4795001221869535, 1e-13, 'erfc(0.5)');
  assertNear(CausalExperiment.erfc(1.0), 0.15729920705028513, 1e-13, 'erfc(1.0)');
  assertNear(CausalExperiment.erfc(Math.SQRT2), 0.04550026389635841, 1e-13, 'erfc(sqrt(2))');
  assertNear(CausalExperiment.erfc(2.0), 0.004677734981047266, 1e-13, 'erfc(2.0)');
  assertNear(CausalExperiment.erfc(Math.sqrt(20)), 2.539628589470863e-10, 1e-22, 'erfc(sqrt(20))');
  assertNear(CausalExperiment.erfc(5.0), 1.537459794428035e-12, 1e-24, 'erfc(5.0)');
  assertNear(CausalExperiment.erfc(-1.0), 2 - 0.15729920705028513, 1e-13, 'erfc(-1.0)');
  assert.equal(CausalExperiment.erfc(Infinity), 0);
  assert.equal(CausalExperiment.erfc(-Infinity), 2);
  assert.throws(() => CausalExperiment.erfc(NaN), RangeError);
});

test('chiSquare1PValue matches SciPy chi2.sf(x, df=1) to < 1e-10', () => {
  assert.equal(CausalExperiment.chiSquare1PValue(0), 1);
  assertNear(CausalExperiment.chiSquare1PValue(1), 0.31731050786291415, 1e-12, 'chi2(1)');
  assertNear(CausalExperiment.chiSquare1PValue(3.841458820694124), 0.05, 1e-12, 'chi2(3.8415)');
  assertNear(CausalExperiment.chiSquare1PValue(4), 0.04550026389635841, 1e-12, 'chi2(4)');
  assertNear(CausalExperiment.chiSquare1PValue(40), 2.539628589470863e-10, 1e-18, 'chi2(40)');
  assert.equal(CausalExperiment.chiSquare1PValue(Infinity), 0);
  assert.throws(() => CausalExperiment.chiSquare1PValue(-1), RangeError);
  assert.throws(() => CausalExperiment.chiSquare1PValue(NaN), RangeError);
});

/* =========================================================================
 * 3. Experiment Planning & Normal-Approximation Sizing (Gate D Oracle)
 * ========================================================================= */

test('planExperiment matches exact Gate D normal-approximation oracle (alpha=0.05, power=0.8, SD=10, MDE=2 -> 393/arm, 786 total)', () => {
  const res = CausalExperiment.planExperiment(makeValidPlanSpec());
  assert.equal(res.ok, true);
  assert.equal(res.planVersion, 1);
  assert.equal(res.sizing.nPerArm, 393);
  assert.equal(res.sizing.nTotal, 786);
  assert.equal(res.sizing.nPerArmWithAttrition, 393);
  assert.equal(res.sizing.nTotalWithAttrition, 786);
  assert.equal(res.sizing.estimatedDays, 8);
  assertNear(res.sizing.zAlpha, 1.959963984540054, 1e-10, 'zAlpha');
  assertNear(res.sizing.zPower, 0.8416212335729143, 1e-10, 'zPower');
  assert.equal(res.privacyNote, CausalExperiment.PRIVACY_NOTE);
  assert.match(res.planFingerprint, /^[0-9a-f]{64}$/);
  assert.ok(Object.isFrozen(res));

  // Explicit disclosures: normal approximation vs exact t, and fixed-horizon no-peeking
  const assumptionsText = res.assumptions.join(' ');
  assert.match(assumptionsText, /normal approximation/i);
  assert.match(assumptionsText, /exact.*t/i);
  assert.match(assumptionsText, /no[- ]peeking|interim|optional stopping/i);
});

test('planExperiment reports attrition adjustment separately and computes duration', () => {
  const res = CausalExperiment.planExperiment(
    makeValidPlanSpec({
      attritionRate: 0.1,
      eligibleUnitsPerDay: 100
    })
  );
  assert.equal(res.ok, true);
  // Base unadjusted stays 393 / 786
  assert.equal(res.sizing.nPerArm, 393);
  assert.equal(res.sizing.nTotal, 786);
  // Adjusted = ceil(393 / 0.9) = ceil(436.666...) = 437 -> 874 total
  assert.equal(res.sizing.nPerArmWithAttrition, 437);
  assert.equal(res.sizing.nTotalWithAttrition, 874);
  assert.equal(res.sizing.attritionBufferPerArm, 44);
  assert.equal(res.sizing.attritionBufferTotal, 88);
  assert.equal(res.sizing.estimatedDays, 9);
  assert.equal(res.sizing.estimatedDaysWithoutAttrition, 8);
});

test('planExperiment labels secondary outcomes exploratory with multiplicity disclosure', () => {
  const res = CausalExperiment.planExperiment(
    makeValidPlanSpec({
      secondaryOutcomes: ['retention_7d', 'support_tickets']
    })
  );
  assert.equal(res.ok, true);
  assert.equal(res.plan.secondaryOutcomes.length, 2);
  assert.equal(res.plan.secondaryOutcomes[0].exploratory, true);
  assert.match(res.plan.secondaryOutcomes[0].multiplicityDisclosure, /exploratory/i);
  assert.match(res.plan.secondaryOutcomes[0].multiplicityDisclosure, /multipl/i);
});

test('planExperiment rejects unsupported designs, alpha != 0.05, unequal allocation, and invalid inputs', () => {
  const unsupportedDesigns = ['clustered', 'repeated', 'longitudinal', 'sequential', 'adaptive', 'multi_arm'];
  for (const dt of unsupportedDesigns) {
    const r = CausalExperiment.planExperiment(makeValidPlanSpec({ designType: dt }));
    assert.equal(r.ok, false, 'designType ' + dt + ' must be rejected');
    assert.equal(r.errorCode, 'UNSUPPORTED_DESIGN_TYPE');
  }

  for (const badAlpha of [0.01, 0.1, 0.049, 0, 1, NaN]) {
    const r = CausalExperiment.planExperiment(makeValidPlanSpec({ alpha: badAlpha }));
    assert.equal(r.ok, false, 'alpha=' + badAlpha + ' must be rejected');
    assert.equal(r.errorCode, 'UNSUPPORTED_ALPHA');
  }

  for (const badAlloc of [0.3, 0.7, 0.49, 0, 1]) {
    const r = CausalExperiment.planExperiment(makeValidPlanSpec({ allocation: badAlloc }));
    assert.equal(r.ok, false, 'allocation=' + badAlloc + ' must be rejected');
    assert.equal(r.errorCode, 'UNSUPPORTED_ALLOCATION');
  }

  assert.equal(CausalExperiment.planExperiment(makeValidPlanSpec({ baselineSd: 0 })).ok, false);
  assert.equal(CausalExperiment.planExperiment(makeValidPlanSpec({ baselineSd: -5 })).ok, false);
  assert.equal(CausalExperiment.planExperiment(makeValidPlanSpec({ baselineSd: Infinity })).ok, false);
  assert.equal(CausalExperiment.planExperiment(makeValidPlanSpec({ mde: 0 })).ok, false);
  assert.equal(CausalExperiment.planExperiment(makeValidPlanSpec({ mde: -2 })).ok, false);
  assert.equal(CausalExperiment.planExperiment(makeValidPlanSpec({ power: 0.05 })).ok, false);
  assert.equal(CausalExperiment.planExperiment(makeValidPlanSpec({ power: 1 })).ok, false);
  assert.equal(CausalExperiment.planExperiment(makeValidPlanSpec({ attritionRate: -0.01 })).ok, false);
  assert.equal(CausalExperiment.planExperiment(makeValidPlanSpec({ attritionRate: 0.9 })).ok, false);
  assert.equal(CausalExperiment.planExperiment(makeValidPlanSpec({ eligibleUnitsPerDay: 0 })).ok, false);
  assert.equal(CausalExperiment.planExperiment(makeValidPlanSpec({ objective: '   ' })).ok, false);
  assert.equal(CausalExperiment.planExperiment(makeValidPlanSpec({ primaryOutcome: '' })).ok, false);
  assert.equal(CausalExperiment.planExperiment(makeValidPlanSpec({ treatmentLabel: null })).ok, false);
});

test('planExperiment fingerprint is deterministic, excludes timestamps, and detects parameter changes', () => {
  const r1 = CausalExperiment.planExperiment(makeValidPlanSpec());
  const r2 = CausalExperiment.planExperiment(makeValidPlanSpec());
  assert.equal(r1.planFingerprint, r2.planFingerprint);

  const r3 = CausalExperiment.planExperiment(makeValidPlanSpec({ mde: 2.5 }));
  assert.notEqual(r1.planFingerprint, r3.planFingerprint);

  const exported = CausalExperiment.exportPlanSummary(r1);
  assert.equal(exported.planFingerprint, r1.planFingerprint);
  assert.equal(exported.privacyNote, CausalExperiment.PRIVACY_NOTE);
  assert.ok(Object.isFrozen(exported));
});

/* =========================================================================
 * 4. Deterministic Seeded Synthetic Assignment Preview
 * ========================================================================= */

test('previewSyntheticAssignment is deterministic and strictly invariant to input row order', () => {
  const units = [];
  for (let i = 1; i <= 100; i += 1) {
    units.push('acct_' + String(i).padStart(4, '0'));
  }

  const p1 = CausalExperiment.previewSyntheticAssignment(units, 'exp-seed-2026', 0.5);
  assert.equal(p1.ok, true);
  assert.equal(p1.total, 100);
  assert.equal(p1.treatedCount + p1.controlCount, 100);
  assert.equal(p1.note, CausalExperiment.SYNTHETIC_PREVIEW_NOTE);
  assert.equal(p1.isSyntheticPreview, true);

  // Reversed order
  const reversed = units.slice().reverse();
  const pRev = CausalExperiment.previewSyntheticAssignment(reversed, 'exp-seed-2026', 0.5);
  assert.equal(pRev.ok, true);
  assert.equal(pRev.treatedCount, p1.treatedCount);
  assert.equal(pRev.controlCount, p1.controlCount);

  // Deterministic permutation (stride shuffle)
  const shuffled = units.slice().sort((a, b) => {
    const ha = CausalDataset.sha256Hex('perm:' + a);
    const hb = CausalDataset.sha256Hex('perm:' + b);
    return ha < hb ? -1 : ha > hb ? 1 : 0;
  });
  const pShuf = CausalExperiment.previewSyntheticAssignment(shuffled, 'exp-seed-2026', 0.5);

  const map1 = new Map(p1.assignments.map((a) => [a.unitId, a.arm]));
  for (const a of pRev.assignments) {
    assert.equal(a.arm, map1.get(a.unitId), 'reversed assignment mismatch for ' + a.unitId);
  }
  for (const a of pShuf.assignments) {
    assert.equal(a.arm, map1.get(a.unitId), 'shuffled assignment mismatch for ' + a.unitId);
  }

  // Different seed produces different assignment vector
  const pOther = CausalExperiment.previewSyntheticAssignment(units, 'different-seed', 0.5);
  const diffCount = pOther.assignments.filter((a) => a.arm !== map1.get(a.unitId)).length;
  assert.ok(diffCount > 10, 'different seed should change assignments');
});

test('previewSyntheticAssignment rejects duplicate IDs, empty lists, and invalid inputs without leaking IDs', () => {
  const secretId = 'SENTINEL_SECRET_UNIT_999';
  const dup = CausalExperiment.previewSyntheticAssignment([secretId, 'u2', secretId], 'seed-1', 0.5);
  assert.equal(dup.ok, false);
  assert.equal(dup.errorCode, 'DUPLICATE_UNIT_ID');
  assert.equal(dup.message.includes(secretId), false, 'error message must not echo raw unit ID');

  assert.equal(CausalExperiment.previewSyntheticAssignment([], 'seed-1', 0.5).ok, false);
  assert.equal(CausalExperiment.previewSyntheticAssignment(['u1', ''], 'seed-1', 0.5).ok, false);
  assert.equal(CausalExperiment.previewSyntheticAssignment(['u1'], '', 0.5).ok, false);
  assert.equal(CausalExperiment.previewSyntheticAssignment(['u1'], 'seed-1', 0).ok, false);
  assert.equal(CausalExperiment.previewSyntheticAssignment(['u1'], 'seed-1', 1).ok, false);
});

/* =========================================================================
 * 5. Sample Ratio Mismatch (Gate D Oracles)
 * ========================================================================= */

test('checkSRM matches exact Gate D oracles (60/40 and 600/400 vs 50/50)', () => {
  const srmCaution = CausalExperiment.checkSRM(60, 40, 0.5);
  assert.equal(srmCaution.ok, true);
  assert.equal(srmCaution.df, 1);
  assertNear(srmCaution.chiSquare, 4, 1e-12, '60/40 chiSquare');
  assertNear(srmCaution.pValue, 0.04550026389635841, 1e-10, '60/40 pValue');
  assert.equal(srmCaution.status, 'caution');
  assert.equal(srmCaution.srmFlagged, false);
  assert.equal(srmCaution.adequateExpectedCounts, true);

  const srmSerious = CausalExperiment.checkSRM(600, 400, 0.5);
  assert.equal(srmSerious.ok, true);
  assert.equal(srmSerious.df, 1);
  assertNear(srmSerious.chiSquare, 40, 1e-12, '600/400 chiSquare');
  assertNear(srmSerious.pValue, 2.539628589470863e-10, 1e-18, '600/400 pValue');
  assert.equal(srmSerious.status, 'serious_mismatch');
  assert.equal(srmSerious.srmFlagged, true);
  assert.equal(srmSerious.adequateExpectedCounts, true);

  const srmPass = CausalExperiment.checkSRM(500, 500, 0.5);
  assert.equal(srmPass.ok, true);
  assert.equal(srmPass.chiSquare, 0);
  assert.equal(srmPass.pValue, 1);
  assert.equal(srmPass.status, 'pass');
  assert.equal(srmPass.srmFlagged, false);
});

test('checkSRM flags inadequate expected counts (< 5) and rejects invalid counts', () => {
  const tiny = CausalExperiment.checkSRM(6, 2, 0.5);
  assert.equal(tiny.ok, true);
  assert.equal(tiny.adequateExpectedCounts, false);
  assert.ok(tiny.warnings.length > 0);

  assert.equal(CausalExperiment.checkSRM(0, 0, 0.5).ok, false);
  assert.equal(CausalExperiment.checkSRM(-1, 10, 0.5).ok, false);
  assert.equal(CausalExperiment.checkSRM(10.5, 10, 0.5).ok, false);
  assert.equal(CausalExperiment.checkSRM(10, 10, 0).ok, false);
  assert.equal(CausalExperiment.checkSRM(10, 10, 1).ok, false);
});

/* =========================================================================
 * 6. Fixed-Horizon ITT Analysis (Gate D Tiny Kernel & Full Guards)
 * ========================================================================= */

test('analyzeExperiment matches exact Gate D tiny kernel oracle T=[3,4,5,6,7], C=[1,2,3,4,5] and blocks recommendation on tiny sample', () => {
  const rows = [
    ['u1', '1', '3'],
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
  const dataset = makeCsvDataset(['unit_id', 'arm', 'outcome'], rows);
  const planRes = CausalExperiment.planExperiment(
    makeValidPlanSpec({ baselineSd: 1.58113883, mde: 2, power: 0.8 })
  );
  const res = CausalExperiment.analyzeExperiment(dataset, planRes, {
    unitIdColumn: 'unit_id',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'outcome'
  });

  assert.equal(res.ok, true);
  assert.equal(res.analysisMode, 'ITT');
  assertNear(res.primary.estimate, 2, 1e-12, 'tiny estimate');
  assertNear(res.primary.se, 1, 1e-12, 'tiny se');
  assertNear(res.primary.df, 8, 1e-12, 'tiny df');
  assertNear(res.primary.ci95[0], -0.3060041352333821, 1e-6, 'tiny ci95 low');
  assertNear(res.primary.ci95[1], 4.306004135233382, 1e-6, 'tiny ci95 high');
  assertNear(res.primary.pValue, 0.08051623795726257, 1e-7, 'tiny pValue');
  assert.equal(res.primary.tinySampleWarning, true);
  assert.equal(res.recommendationBlocked, true);
  assert.equal(res.recommendationAllowed, false);
  assert.equal(res.decisionStatus, 'underpowered_or_tiny');
  assert.equal(res.srm.status, 'pass');
  assert.equal(res.srm.observedTreated, 5);
  assert.equal(res.srm.observedControl, 5);
  assert.match(res.planFingerprint, /^[0-9a-f]{64}$/);
  assert.equal(res.datasetSha256, dataset.rawSha256);
  assert.match(res.analysisFingerprint, /^[0-9a-f]{64}$/);
});

test('analyzeExperiment handles null effect honestly without claiming proof of zero effect', () => {
  // 400 per arm, alternating -10, +10 around mean 50 in both arms (true diff = 0, sd ≈ 10)
  const rows = [];
  for (let i = 0; i < 400; i += 1) {
    const eps = i % 2 === 0 ? 10 : -10;
    rows.push(['t_' + i, 'T', String(50 + eps)]);
    rows.push(['c_' + i, 'C', String(50 + eps)]);
  }
  const dataset = makeCsvDataset(['id', 'arm', 'y'], rows);
  const planRes = CausalExperiment.planExperiment(makeValidPlanSpec({ baselineSd: 10, mde: 2, power: 0.8 }));
  const res = CausalExperiment.analyzeExperiment(dataset, planRes, {
    unitIdColumn: 'id',
    assignmentColumn: 'arm',
    treatedValue: 'T',
    controlValue: 'C',
    outcomeColumn: 'y'
  });

  assert.equal(res.ok, true);
  assertNear(res.primary.estimate, 0, 1e-12, 'null estimate');
  assert.equal(res.significance.statisticallySignificant, false);
  assert.equal(res.decisionStatus, 'inconclusive');
  assert.equal(res.recommendationAllowed, false);
  assert.match(res.interpretation, /Inconclusive: 95% CI includes 0/i);
  assert.match(res.interpretation, /do not interpret as proof of no effect/i);
});

test('analyzeExperiment distinguishes statistical vs practical significance', () => {
  // Well-powered (400/arm) small effect +1.0 when MDE = 2.0 (sd ≈ 1 -> SE ≈ 0.07, p << 0.001)
  const rowsSmall = [];
  const rowsLarge = [];
  for (let i = 0; i < 400; i += 1) {
    const eps = i % 2 === 0 ? 1 : -1;
    rowsSmall.push(['t_' + i, '1', String(11 + eps)]);
    rowsSmall.push(['c_' + i, '0', String(10 + eps)]);
    rowsLarge.push(['t_' + i, '1', String(13 + eps)]);
    rowsLarge.push(['c_' + i, '0', String(10 + eps)]);
  }
  const planRes = CausalExperiment.planExperiment(makeValidPlanSpec({ baselineSd: 10, mde: 2, power: 0.8 }));

  const resSmall = CausalExperiment.analyzeExperiment(
    makeCsvDataset(['uid', 'arm', 'y'], rowsSmall),
    planRes,
    { unitIdColumn: 'uid', assignmentColumn: 'arm', treatedValue: '1', controlValue: '0', outcomeColumn: 'y' }
  );
  assert.equal(resSmall.ok, true);
  assert.equal(resSmall.significance.statisticallySignificant, true);
  assert.equal(resSmall.significance.practicallyMeaningfulPoint, false);
  assert.equal(resSmall.decisionStatus, 'statistically_significant_not_practical');
  assert.equal(resSmall.recommendationAllowed, false);

  const resLarge = CausalExperiment.analyzeExperiment(
    makeCsvDataset(['uid', 'arm', 'y'], rowsLarge),
    planRes,
    { unitIdColumn: 'uid', assignmentColumn: 'arm', treatedValue: '1', controlValue: '0', outcomeColumn: 'y' }
  );
  assert.equal(resLarge.ok, true);
  assert.equal(resLarge.significance.statisticallySignificant, true);
  assert.equal(resLarge.significance.practicallyMeaningfulPoint, true);
  assert.equal(resLarge.decisionStatus, 'supported_positive');
  assert.equal(resLarge.recommendationBlocked, false);
  assert.equal(resLarge.recommendationAllowed, true);
});

test('analyzeExperiment enforces ITT under noncompliance and hard-blocks per-protocol substitution', () => {
  // 40 treated (10 noncompliers with outcome 10±1, 30 compliers with outcome 14±1) -> ITT treated mean = 13
  // 40 control (all complied with control, outcome 10±1) -> control mean = 10 -> ITT = +3 (NOT per-protocol +4!)
  const rows = [];
  for (let i = 0; i < 40; i += 1) {
    const eps = i % 2 === 0 ? 1 : -1;
    const complied = i < 30 ? '1' : '0';
    const yT = i < 30 ? 14 + eps : 10 + eps;
    rows.push(['t_' + i, '1', String(yT), complied]);
    rows.push(['c_' + i, '0', String(10 + eps), '1']);
  }
  const dataset = makeCsvDataset(['unit_id', 'arm', 'y', 'complied'], rows);
  const planRes = CausalExperiment.planExperiment(makeValidPlanSpec({ baselineSd: 2, mde: 1, power: 0.8 }));

  const resItt = CausalExperiment.analyzeExperiment(dataset, planRes, {
    unitIdColumn: 'unit_id',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'y',
    complianceColumn: 'complied'
  });
  assert.equal(resItt.ok, true);
  assert.equal(resItt.analysisMode, 'ITT');
  assertNear(resItt.primary.estimate, 3, 1e-12, 'ITT estimate');
  assert.ok(resItt.compliance);
  assertNear(resItt.compliance.treatedComplianceRate, 0.75, 1e-12, 'treated compliance');
  assertNear(resItt.compliance.controlComplianceRate, 1.0, 1e-12, 'control compliance');

  // Verify exact match to CausalEstimator.welchTwoSample on original assignment
  const directT = rows.filter((r) => r[1] === '1').map((r) => Number(r[2]));
  const directC = rows.filter((r) => r[1] === '0').map((r) => Number(r[2]));
  const directWelch = CausalEstimator.welchTwoSample(directT, directC, { alpha: 0.05 });
  assertNear(resItt.primary.estimate, directWelch.estimate, 1e-12, 'matches welch estimate');
  assertNear(resItt.primary.se, directWelch.se, 1e-12, 'matches welch se');
  assertNear(resItt.primary.df, directWelch.df, 1e-12, 'matches welch df');

  // Per-protocol substitution MUST be hard-blocked
  const resPP = CausalExperiment.analyzeExperiment(dataset, planRes, {
    unitIdColumn: 'unit_id',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'y',
    complianceColumn: 'complied',
    usePerProtocol: true
  });
  assert.equal(resPP.ok, false);
  assert.equal(resPP.recommendationBlocked, true);
  assert.ok(resPP.errors.some((e) => e.code === 'PER_PROTOCOL_FORBIDDEN'));
});

test('analyzeExperiment runs SRM BEFORE outcome exclusions and flags differential attrition', () => {
  // 500 assigned treated, 500 assigned control (perfect 50/50 SRM!).
  // 100 treated outcomes are missing (20% attrition), 0 control missing (0% attrition) -> diff = 0.20 >= 0.10 (severe!)
  const rows = [];
  for (let i = 0; i < 500; i += 1) {
    const eps = i % 2 === 0 ? 1 : -1;
    const yT = i < 100 ? '' : String(14 + eps);
    rows.push(['t_' + i, '1', yT]);
    rows.push(['c_' + i, '0', String(10 + eps)]);
  }
  const dataset = makeCsvDataset(['uid', 'arm', 'y'], rows);
  const planRes = CausalExperiment.planExperiment(makeValidPlanSpec({ baselineSd: 10, mde: 2, power: 0.8 }));

  const res = CausalExperiment.analyzeExperiment(dataset, planRes, {
    unitIdColumn: 'uid',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'y'
  });

  assert.equal(res.ok, true);
  // SRM ran on FULL randomized denominator (500 vs 500), NOT analyzed (400 vs 500)!
  assert.equal(res.srm.observedTreated, 500);
  assert.equal(res.srm.observedControl, 500);
  assert.equal(res.srm.chiSquare, 0);
  assert.equal(res.srm.status, 'pass');

  // Attrition tracked accurately and blocks causal recommendation
  assert.equal(res.sampleSummary.assignedTreated, 500);
  assert.equal(res.sampleSummary.assignedControl, 500);
  assert.equal(res.sampleSummary.analyzedTreated, 400);
  assert.equal(res.sampleSummary.analyzedControl, 500);
  assert.equal(res.attrition.missingTreated, 100);
  assert.equal(res.attrition.missingControl, 0);
  assertNear(res.attrition.attritionRateTreated, 0.2, 1e-12, 'attritionRateTreated');
  assertNear(res.attrition.attritionRateControl, 0, 1e-12, 'attritionRateControl');
  assertNear(res.attrition.attritionDiff, 0.2, 1e-12, 'attritionDiff');
  assert.equal(res.attrition.differentialAttritionWarning, true);
  assert.equal(res.attrition.severeAttritionFlag, true);
  assert.equal(res.recommendationBlocked, true);
  assert.equal(res.decisionStatus, 'blocked_validity');
});

test('analyzeExperiment blocks causal recommendation when SRM is serious (600 vs 400)', () => {
  const rows = [];
  for (let i = 0; i < 600; i += 1) {
    rows.push(['t_' + i, '1', String(15 + (i % 2 === 0 ? 1 : -1))]);
  }
  for (let i = 0; i < 400; i += 1) {
    rows.push(['c_' + i, '0', String(10 + (i % 2 === 0 ? 1 : -1))]);
  }
  const dataset = makeCsvDataset(['uid', 'arm', 'y'], rows);
  const planRes = CausalExperiment.planExperiment(makeValidPlanSpec({ baselineSd: 10, mde: 2, power: 0.8 }));

  const res = CausalExperiment.analyzeExperiment(dataset, planRes, {
    unitIdColumn: 'uid',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'y'
  });

  assert.equal(res.ok, true);
  assert.equal(res.srm.status, 'serious_mismatch');
  assert.equal(res.srm.srmFlagged, true);
  assertNear(res.srm.chiSquare, 40, 1e-12, 'serious SRM chi2');
  assert.equal(res.recommendationBlocked, true);
  assert.equal(res.recommendationAllowed, false);
  assert.equal(res.decisionStatus, 'blocked_validity');
});

test('analyzeExperiment blocks duplicate IDs, conflicting IDs, invalid assignments, zero variance, and unsupported designs', () => {
  const planRes = CausalExperiment.planExperiment(makeValidPlanSpec({ baselineSd: 2, mde: 1, power: 0.8 }));

  // 1. Duplicate & conflicting unit IDs
  const dupRows = [];
  for (let i = 0; i < 20; i += 1) {
    dupRows.push(['t_' + i, '1', String(12 + (i % 2))]);
    dupRows.push(['c_' + i, '0', String(10 + (i % 2))]);
  }
  dupRows.push(['SENTINEL_DUP_ID_777', '1', '12']);
  dupRows.push(['SENTINEL_DUP_ID_777', '0', '10']);
  const dupRes = CausalExperiment.analyzeExperiment(
    makeCsvDataset(['uid', 'arm', 'y'], dupRows),
    planRes,
    { unitIdColumn: 'uid', assignmentColumn: 'arm', treatedValue: '1', controlValue: '0', outcomeColumn: 'y' }
  );
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.recommendationBlocked, true);
  assert.ok(dupRes.errors.some((e) => e.code === 'DUPLICATE_UNIT_ID'));
  assert.equal(JSON.stringify(dupRes).includes('SENTINEL_DUP_ID_777'), false, 'must not leak raw unit ID');

  // 2. Invalid/unrecognized assignment value
  const badArmRows = [
    ['u1', '1', '10'],
    ['u2', '1', '12'],
    ['u3', '0', '8'],
    ['u4', '0', '9'],
    ['u5', 'UNKNOWN_ARM', '11']
  ];
  const badArmRes = CausalExperiment.analyzeExperiment(
    makeCsvDataset(['uid', 'arm', 'y'], badArmRows),
    planRes,
    { unitIdColumn: 'uid', assignmentColumn: 'arm', treatedValue: '1', controlValue: '0', outcomeColumn: 'y' }
  );
  assert.equal(badArmRes.ok, false);
  assert.ok(badArmRes.errors.some((e) => e.code === 'INVALID_ASSIGNMENT_VALUE'));

  // 3. Zero variance across both arms
  const zeroVarRows = [];
  for (let i = 0; i < 20; i += 1) {
    zeroVarRows.push(['t_' + i, '1', '15']);
    zeroVarRows.push(['c_' + i, '0', '10']);
  }
  const zeroVarRes = CausalExperiment.analyzeExperiment(
    makeCsvDataset(['uid', 'arm', 'y'], zeroVarRows),
    planRes,
    { unitIdColumn: 'uid', assignmentColumn: 'arm', treatedValue: '1', controlValue: '0', outcomeColumn: 'y' }
  );
  assert.equal(zeroVarRes.ok, false);
  assert.equal(zeroVarRes.recommendationBlocked, true);
  assert.ok(zeroVarRes.errors.some((e) => e.code === 'ZERO_VARIANCE'));

  // 4. Unsupported design structures & peeking
  const okRows = [];
  for (let i = 0; i < 20; i += 1) {
    okRows.push(['t_' + i, '1', String(12 + (i % 2))]);
    okRows.push(['c_' + i, '0', String(10 + (i % 2))]);
  }
  const okDataset = makeCsvDataset(['uid', 'arm', 'y'], okRows);
  for (const ds of ['clustered', 'repeated', 'sequential', 'adaptive']) {
    const r = CausalExperiment.analyzeExperiment(okDataset, planRes, {
      unitIdColumn: 'uid',
      assignmentColumn: 'arm',
      treatedValue: '1',
      controlValue: '0',
      outcomeColumn: 'y',
      designStructure: ds
    });
    assert.equal(r.ok, false, 'designStructure ' + ds + ' must be blocked');
    assert.ok(r.errors.some((e) => e.code === 'UNSUPPORTED_DESIGN_STRUCTURE'));
  }

  const peekRes = CausalExperiment.analyzeExperiment(okDataset, planRes, {
    unitIdColumn: 'uid',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'y',
    interimLook: true
  });
  assert.equal(peekRes.ok, false);
  assert.ok(peekRes.errors.some((e) => e.code === 'PEEKING_FORBIDDEN'));
});

test('analyzeExperiment labels secondary outcomes exploratory with multiplicity disclosure and preserves privacy sentinel', () => {
  const sentinelId = 'PRIVACY_SENTINEL_USER_XYZ987';
  const sentinelNote = 'PRIVACY_SENTINEL_CELL_ABC123';
  const rows = [];
  for (let i = 0; i < 40; i += 1) {
    const eps = i % 2 === 0 ? 1 : -1;
    const idT = i === 0 ? sentinelId : 't_' + i;
    rows.push([idT, '1', String(13 + eps), String(5 + eps), sentinelNote]);
    rows.push(['c_' + i, '0', String(10 + eps), String(4 + eps), 'normal']);
  }
  const dataset = makeCsvDataset(['uid', 'arm', 'primary_y', 'sec_y', 'notes'], rows);
  const planRes = CausalExperiment.planExperiment(
    makeValidPlanSpec({ baselineSd: 2, mde: 1, power: 0.8, secondaryOutcomes: ['sec_y'] })
  );

  const res = CausalExperiment.analyzeExperiment(dataset, planRes, {
    unitIdColumn: 'uid',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'primary_y',
    secondaryOutcomeColumns: ['sec_y']
  });

  assert.equal(res.ok, true);
  assert.equal(res.secondaryOutcomes.length, 1);
  assert.equal(res.secondaryOutcomes[0].column, 'sec_y');
  assert.equal(res.secondaryOutcomes[0].exploratory, true);
  assert.equal(res.secondaryOutcomes[0].multiplicityAdjusted, false);
  assert.match(res.secondaryOutcomes[0].multiplicityDisclosure, /exploratory/i);
  assert.match(res.secondaryOutcomes[0].multiplicityDisclosure, /multiple-testing/i);
  assertNear(res.secondaryOutcomes[0].estimate, 1, 1e-12, 'secondary estimate');

  // Privacy sentinel check on both full result and exported receipt
  const receipt = CausalExperiment.exportAnalysisReceipt(res);
  const serializedRes = JSON.stringify(res);
  const serializedReceipt = JSON.stringify(receipt);
  assert.equal(serializedRes.includes(sentinelId), false);
  assert.equal(serializedRes.includes(sentinelNote), false);
  assert.equal(serializedReceipt.includes(sentinelId), false);
  assert.equal(serializedReceipt.includes(sentinelNote), false);
  assert.equal(receipt.privacyNote, CausalExperiment.PRIVACY_NOTE);
  assert.equal(receipt.analysisFingerprint, res.analysisFingerprint);
  assert.ok(Object.isFrozen(receipt));

  // Staleness check
  assert.equal(
    CausalExperiment.isAnalysisStale(res, {
      dataset,
      planResult: planRes,
      mapping: {
        unitIdColumn: 'uid',
        assignmentColumn: 'arm',
        treatedValue: '1',
        controlValue: '0',
        outcomeColumn: 'primary_y',
        secondaryOutcomeColumns: ['sec_y']
      }
    }),
    false
  );
  const alteredPlan = CausalExperiment.planExperiment(makeValidPlanSpec({ baselineSd: 2, mde: 1.5, power: 0.8 }));
  assert.equal(
    CausalExperiment.isAnalysisStale(res, {
      dataset,
      planResult: alteredPlan,
      mapping: {
        unitIdColumn: 'uid',
        assignmentColumn: 'arm',
        treatedValue: '1',
        controlValue: '0',
        outcomeColumn: 'primary_y',
        secondaryOutcomeColumns: ['sec_y']
      }
    }),
    true
  );
});

/* =========================================================================
 * 7. Additional Edge Cases: Underpowered, Negative Effect, Non-Numeric
 *    Outcomes, Missing Unit IDs, Prototype Safety, & Browser UMD Load
 * ========================================================================= */

test('analyzeExperiment blocks substantially underpowered experiments (< 50% of planned nPerArm)', () => {
  // Plan requires 393/arm; supply only 50/arm (12.7% of planned, though >= 15/arm)
  const rows = [];
  for (let i = 0; i < 50; i += 1) {
    const eps = i % 2 === 0 ? 1 : -1;
    rows.push(['t_' + i, '1', String(14 + eps)]);
    rows.push(['c_' + i, '0', String(10 + eps)]);
  }
  const dataset = makeCsvDataset(['uid', 'arm', 'y'], rows);
  const planRes = CausalExperiment.planExperiment(makeValidPlanSpec({ baselineSd: 10, mde: 2, power: 0.8 }));

  const res = CausalExperiment.analyzeExperiment(dataset, planRes, {
    unitIdColumn: 'uid',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'y'
  });

  assert.equal(res.ok, true);
  assert.equal(res.significance.tinySampleWarning, false);
  assert.equal(res.significance.farBelowPlanned, true);
  assert.equal(res.recommendationBlocked, true);
  assert.equal(res.recommendationAllowed, false);
  assert.equal(res.decisionStatus, 'underpowered_or_tiny');
});

test('analyzeExperiment supports raw plan spec, negative supported effects, and non-numeric outcome exclusion without zero coercion', () => {
  const rows = [];
  for (let i = 0; i < 40; i += 1) {
    const eps = i % 2 === 0 ? 1 : -1;
    rows.push(['t_' + i, '1', String(7 + eps)]);
    rows.push(['c_' + i, '0', String(10 + eps)]);
  }
  // Add 1 non-numeric outcome in each arm (2.4% attrition — well below warning threshold)
  rows.push(['t_bad', '1', 'not_a_number']);
  rows.push(['c_bad', '0', 'oops']);

  const dataset = makeCsvDataset(['uid', 'arm', 'y'], rows);
  const rawSpec = makeValidPlanSpec({ baselineSd: 2, mde: 1, power: 0.8 });

  const res = CausalExperiment.analyzeExperiment(dataset, rawSpec, {
    unitIdColumn: 'uid',
    assignmentColumn: 'arm',
    treatedValue: '1',
    controlValue: '0',
    outcomeColumn: 'y'
  });

  assert.equal(res.ok, true);
  assert.equal(res.srm.observedTreated, 41);
  assert.equal(res.srm.observedControl, 41);
  assert.equal(res.sampleSummary.analyzedTreated, 40);
  assert.equal(res.sampleSummary.analyzedControl, 40);
  assert.equal(res.sampleSummary.nonNumericOutcomeTreated, 1);
  assert.equal(res.sampleSummary.nonNumericOutcomeControl, 1);
  assertNear(res.primary.estimate, -3, 1e-12, 'negative ITT estimate without zero coercion');
  assert.equal(res.decisionStatus, 'supported_negative');
  assert.equal(res.recommendationBlocked, false);
  assert.equal(res.recommendationAllowed, true);
  assert.ok(res.warnings.some((w) => /non-numeric/i.test(w)));
});

test('analyzeExperiment blocks missing unit IDs and rejects prototype pollution payloads', () => {
  const planRes = CausalExperiment.planExperiment(makeValidPlanSpec({ baselineSd: 2, mde: 1, power: 0.8 }));
  const rows = [
    ['u1', '1', '10'],
    ['', '1', '12'],
    ['u3', '0', '8'],
    ['u4', '0', '9']
  ];
  const res = CausalExperiment.analyzeExperiment(
    makeCsvDataset(['uid', 'arm', 'y'], rows),
    planRes,
    { unitIdColumn: 'uid', assignmentColumn: 'arm', treatedValue: '1', controlValue: '0', outcomeColumn: 'y' }
  );
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.code === 'MISSING_UNIT_ID'));

  const hostileSpec = JSON.parse('{"__proto__":{"polluted":true},"baselineSd":10,"mde":2,"power":0.8}');
  const hostilePlan = CausalExperiment.planExperiment(hostileSpec);
  assert.equal(hostilePlan.ok, false);
  assert.equal(hostilePlan.errorCode, 'UNSAFE_INPUT');
  assert.equal(({}).polluted, undefined);
});

test('experiment.js loads cleanly as a browser UMD global without module.exports', () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const path = require('node:path');

  const sandbox = { console, TextEncoder };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  for (const file of ['dataset.js', 'causal-graph.js', 'estimator.js', 'experiment.js']) {
    const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
    vm.runInContext(src, ctx, { filename: file });
  }

  assert.ok(sandbox.CausalExperiment);
  assert.equal(sandbox.CausalExperiment.EXPERIMENT_VERSION, '1.0.0');
  const specJson = JSON.stringify(makeValidPlanSpec());
  const plan = vm.runInContext('CausalExperiment.planExperiment(' + specJson + ')', ctx);
  assert.equal(plan.ok, true);
  assert.equal(plan.sizing.nPerArm, 393);
  assert.equal(plan.sizing.nTotal, 786);
});

