'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const CausalDataset = require('./dataset.js');
const CausalGraph = require('./causal-graph.js');
const CausalEstimator = require('./estimator.js');

function assertNear(actual, expected, tol, label) {
  assert.equal(typeof actual, 'number', (label || 'value') + ' must be a number');
  assert.ok(Number.isFinite(actual), (label || 'value') + ' must be finite, got ' + actual);
  const diff = Math.abs(actual - expected);
  assert.ok(
    diff <= tol,
    (label || 'value') + ': expected ' + expected + ' ± ' + tol + ', got ' + actual + ' (diff=' + diff + ')'
  );
}

function makeSimpleModel(nodes, edges) {
  return {
    schemaVersion: 1,
    meta: { id: 'test-model', title: 'Test DAG' },
    nodes: nodes.map(function (n) {
      return Object.assign(
        {
          name: n.id,
          role: 'context',
          unit: 'units',
          base: 0,
          observed: true
        },
        n
      );
    }),
    edges: edges.map(function (e, idx) {
      return {
        id: 'e_' + idx,
        from: e[0],
        to: e[1],
        transform: 'linear',
        coefficient: 0
      };
    }),
    layout: {
      positions: {
        T: { x: 100, y: 100 },
        Y: { x: 400, y: 100 }
      },
      viewport: { zoom: 1, panX: 0, panY: 0 }
    }
  };
}

/* =========================================================================
 * 1. Module Contract & Constants
 * ========================================================================= */

test('CausalEstimator exposes required frozen constants and zero ATE-to-edge promotion APIs', () => {
  assert.equal(CausalEstimator.ESTIMATOR_VERSION, '1.0.0');
  assert.equal(CausalEstimator.RECEIPT_VERSION, 1);
  assert.equal(
    CausalEstimator.PRIVACY_NOTE,
    'Summary receipt only. Raw dataset rows and unit identifiers remain strictly in session memory and are excluded from this receipt.'
  );
  assert.equal(
    CausalEstimator.UNVERIFIED_IMPORT_NOTE,
    'Imported empirical receipts are unverified metadata only and do not authenticate empirical evidence.'
  );
  assert.deepEqual(CausalEstimator.OVERLAP_THRESHOLDS, {
    MIN_ARM_N: 2,
    TINY_SAMPLE_N_PER_ARM: 15,
    MIN_CELL_COUNT: 5,
    SMD_WARNING: 0.1,
    SMD_SEVERE: 0.25,
    LEVERAGE_CAP: 0.999999
  });
  assert.ok(Object.isFrozen(CausalEstimator.OVERLAP_THRESHOLDS));

  // No edge-promotion function may exist in Phase 2A.
  const keys = Object.keys(CausalEstimator);
  for (const k of keys) {
    assert.ok(!/promote/i.test(k), 'Unexpected promotion method exported: ' + k);
  }
});

/* =========================================================================
 * 2. Pure-JS Student-t Distribution Functions (SciPy 1.13.1 Oracles)
 * ========================================================================= */

test('tPValueTwoSided matches SciPy 2 * t.sf(|t|, df) to < 1e-8 across df = 1..10000', () => {
  // Exact values computed via scipy.stats.t.sf (SciPy 1.13.1)
  const oracles = [
    { df: 1, p15: 3.743340836220e-1, p30: 2.048327646991e-1 },
    { df: 2, p15: 2.723931248910e-1, p30: 9.546596626671e-2 },
    { df: 3, p15: 2.305838652448e-1, p30: 5.766888562244e-2 },
    { df: 5, p15: 1.939036802425e-1, p30: 3.009924789746e-2 },
    { df: 8, p15: 1.720032919519e-1, p30: 1.707168123378e-2 },
    { df: 10, p15: 1.645073264454e-1, p30: 1.334365502257e-2 },
    { df: 30, p15: 1.440659291286e-1, p30: 5.389964065652e-3 },
    { df: 78, p15: 1.376513880666e-1, p30: 3.623204420652e-3 },
    { df: 157, p15: 1.356226628357e-1, p30: 3.140837028549e-3 },
    { df: 500, p15: 1.342455491701e-1, p30: 2.834491812851e-3 },
    { df: 10000, p15: 1.336459718236e-1, p30: 2.706448189998e-3 }
  ];

  for (const row of oracles) {
    assertNear(CausalEstimator.tPValueTwoSided(1.5, row.df), row.p15, 1e-8, 'p(1.5, df=' + row.df + ')');
    assertNear(CausalEstimator.tPValueTwoSided(-1.5, row.df), row.p15, 1e-8, 'p(-1.5, df=' + row.df + ')');
    assertNear(CausalEstimator.tPValueTwoSided(3.0, row.df), row.p30, 1e-8, 'p(3.0, df=' + row.df + ')');
    assert.equal(CausalEstimator.tPValueTwoSided(0, row.df), 1);
  }

  // Deep tail check (RCT_40 tStat = 13.247641299492, df = 78)
  const pTail = CausalEstimator.tPValueTwoSided(13.247641299492, 78);
  assert.ok(Math.abs(pTail - 1.170898203023e-21) / 1.170898203023e-21 < 1e-6);

  // Invalid inputs
  assert.throws(() => CausalEstimator.tPValueTwoSided(1.5, 0), RangeError);
  assert.throws(() => CausalEstimator.tPValueTwoSided(1.5, -5), RangeError);
  assert.throws(() => CausalEstimator.tPValueTwoSided(NaN, 10), RangeError);
});

test('tCriticalTwoSided matches SciPy t.ppf(1 - alpha/2, df) to < 1e-8 across df = 1..10000', () => {
  const oracles = [
    { df: 1, t95: 12.706204736432 },
    { df: 2, t95: 4.302652729696 },
    { df: 3, t95: 3.182446305284 },
    { df: 5, t95: 2.570581835636 },
    { df: 8, t95: 2.306004135204 },
    { df: 10, t95: 2.228138851965 },
    { df: 30, t95: 2.042272456301 },
    { df: 78, t95: 1.990847068812 },
    { df: 157, t95: 1.975189163069 },
    { df: 500, t95: 1.964719837467 },
    { df: 10000, t95: 1.960201239891 }
  ];

  for (const row of oracles) {
    const tc = CausalEstimator.tCriticalTwoSided(row.df, 0.05);
    assertNear(tc, row.t95, 1e-8, 'tCrit95(df=' + row.df + ')');
    // Round-trip consistency across multiple alpha levels
    for (const alpha of [0.1, 0.05, 0.01, 0.001]) {
      const crit = CausalEstimator.tCriticalTwoSided(row.df, alpha);
      assertNear(CausalEstimator.tPValueTwoSided(crit, row.df), alpha, 1e-9, 'roundtrip df=' + row.df + ' a=' + alpha);
    }
  }

  assert.throws(() => CausalEstimator.tCriticalTwoSided(0, 0.05), RangeError);
  assert.throws(() => CausalEstimator.tCriticalTwoSided(10, 0), RangeError);
  assert.throws(() => CausalEstimator.tCriticalTwoSided(10, 1), RangeError);
});

/* =========================================================================
 * 3. Two-Arm Welch Kernel (Gate A & Gate D Oracles)
 * ========================================================================= */

test('welchTwoSample matches Gate A RCT_40 oracle exactly', () => {
  const treated = [];
  const control = [];
  for (let i = 0; i < 40; i += 1) {
    const eps = i % 2 === 0 ? -1 : 1;
    control.push(10 + eps);
    treated.push(13 + eps);
  }

  const res = CausalEstimator.welchTwoSample(treated, control);
  assert.equal(res.ok, true);
  assert.equal(res.nTreated, 40);
  assert.equal(res.nControl, 40);
  assertNear(res.estimate, 3.0, 1e-12, 'estimate');
  assertNear(res.se, Math.sqrt(2 / 39), 1e-12, 'se');
  assertNear(res.df, 78.0, 1e-10, 'df');
  assertNear(res.ci95[0], 2.549161917098, 1e-7, 'ci95[0]');
  assertNear(res.ci95[1], 3.450838082902, 1e-7, 'ci95[1]');
  assert.ok(res.pValue < 1e-20 && res.pValue > 0);
  assert.equal(res.tinySampleWarning, false);
});

test('welchTwoSample matches Gate D tiny5 oracle and flags tiny sample warning', () => {
  const res = CausalEstimator.welchTwoSample([3, 4, 5, 6, 7], [1, 2, 3, 4, 5]);
  assert.equal(res.ok, true);
  assert.equal(res.nTreated, 5);
  assert.equal(res.nControl, 5);
  assertNear(res.estimate, 2.0, 1e-12, 'estimate');
  assertNear(res.se, 1.0, 1e-12, 'se');
  assertNear(res.df, 8.0, 1e-12, 'df');
  assertNear(res.ci95[0], -0.306004135204, 1e-7, 'ci95[0]');
  assertNear(res.ci95[1], 4.306004135204, 1e-7, 'ci95[1]');
  assertNear(res.pValue, 0.080516237957, 1e-8, 'pValue');
  assert.equal(res.tinySampleWarning, true);
  assert.ok(res.warnings.some((w) => /small sample|tiny/i.test(w)));
});

test('welchTwoSample handles unequal variances/sizes, null effect, zero variance, and bad inputs', () => {
  // Unequal variance oracle
  const uneq = CausalEstimator.welchTwoSample([10, 14, 18, 22, 26, 30], [5, 6, 5, 6, 5, 6, 5, 6, 5, 6]);
  assert.equal(uneq.ok, true);
  assertNear(uneq.estimate, 14.5, 1e-12, 'uneq estimate');
  assertNear(uneq.se, 3.059593291781, 1e-9, 'uneq se');
  assertNear(uneq.df, 5.029781442008, 1e-8, 'uneq df');
  assertNear(uneq.ci95[0], 6.649051170537, 1e-7, 'uneq ci95[0]');
  assertNear(uneq.ci95[1], 22.350948829463, 1e-7, 'uneq ci95[1]');
  assertNear(uneq.pValue, 0.005075337856, 1e-8, 'uneq pValue');

  // Null effect
  const nul = CausalEstimator.welchTwoSample([1, 2, 3, 4, 5], [1, 2, 3, 4, 5]);
  assert.equal(nul.ok, true);
  assert.equal(nul.estimate, 0);
  assert.equal(nul.pValue, 1);
  assertNear(nul.ci95[0], -nul.ci95[1], 1e-12, 'symmetric CI around 0');

  // Zero combined variance => clean rejection (never NaN/Infinity)
  const zeroVar = CausalEstimator.welchTwoSample([5, 5, 5, 5], [2, 2, 2, 2]);
  assert.equal(zeroVar.ok, false);
  assert.equal(zeroVar.errorCode, 'ZERO_VARIANCE');
  assert.equal(zeroVar.se, null);
  assert.equal(zeroVar.ci95, null);
  assert.equal(zeroVar.pValue, null);

  // One arm zero variance, other positive => valid Welch
  const oneZero = CausalEstimator.welchTwoSample([5, 5, 5, 5], [1, 2, 3, 4]);
  assert.equal(oneZero.ok, true);
  assert.ok(Number.isFinite(oneZero.se) && oneZero.se > 0);
  assertNear(oneZero.df, 3.0, 1e-12, 'df equals nonzero arm n - 1');

  // Arm too small (< 2)
  const tinyArm = CausalEstimator.welchTwoSample([5], [1, 2, 3]);
  assert.equal(tinyArm.ok, false);
  assert.equal(tinyArm.errorCode, 'INSUFFICIENT_ARM_SIZE');

  // Non-finite values rejected
  const badNum = CausalEstimator.welchTwoSample([1, NaN, 3], [1, 2, 3]);
  assert.equal(badNum.ok, false);
  assert.equal(badNum.errorCode, 'INVALID_INPUT');
});

/* =========================================================================
 * 4. Rank-Aware Householder QR OLS + HC2/HC3 Robust SE
 * ========================================================================= */

test('olsBackdoorHC matches Gate A CONFOUNDED oracle for both HC3 and HC2', () => {
  const Y = [];
  const T = [];
  const XCovs = [];
  const cells = [
    { z: 0, t: 0, count: 60 },
    { z: 0, t: 1, count: 20 },
    { z: 1, t: 0, count: 20 },
    { z: 1, t: 1, count: 60 }
  ];
  for (const c of cells) {
    for (let i = 0; i < c.count; i += 1) {
      const eps = i % 2 === 0 ? -1 : 1;
      Y.push(10 + 3 * c.t + 8 * c.z + eps);
      T.push(c.t);
      XCovs.push([c.z]);
    }
  }

  const hc3 = CausalEstimator.olsBackdoorHC(Y, T, XCovs);
  assert.equal(hc3.ok, true);
  assert.equal(hc3.seType, 'HC3');
  assert.equal(hc3.rank, 3);
  assert.equal(hc3.expectedRank, 3);
  assert.equal(hc3.df, 157);
  assertNear(hc3.estimate, 3.0, 1e-12, 'estimate');
  assertNear(hc3.seHC2, 0.185102974672, 1e-9, 'seHC2');
  assertNear(hc3.seHC3, 0.187671864765, 1e-9, 'seHC3');
  assertNear(hc3.se, hc3.seHC3, 1e-15, 'default se is HC3');
  assertNear(hc3.ci95[0], 2.629312566504, 1e-7, 'hc3 ci95[0]');
  assertNear(hc3.ci95[1], 3.370687433496, 1e-7, 'hc3 ci95[1]');
  assert.ok(hc3.pValue < 1e-30 && hc3.pValue > 0);

  const hc2 = CausalEstimator.olsBackdoorHC(Y, T, XCovs, { seType: 'HC2' });
  assert.equal(hc2.ok, true);
  assert.equal(hc2.seType, 'HC2');
  assertNear(hc2.se, 0.185102974672, 1e-9, 'se=seHC2');
  assertNear(hc2.ci95[0], 2.634386610376, 1e-7, 'hc2 ci95[0]');
  assertNear(hc2.ci95[1], 3.365613389624, 1e-7, 'hc2 ci95[1]');
});

test('olsBackdoorHC rejects collinear/constant covariates (RANK_DEFICIENT), extreme leverage, and low df', () => {
  // Exact collinear covariates: X2 = 2 * X1
  const Y = [];
  const T = [];
  const XCollinear = [];
  for (let i = 0; i < 40; i += 1) {
    const t = i % 2;
    const x1 = (i % 5) - 2;
    T.push(t);
    XCollinear.push([x1, 2 * x1]);
    Y.push(5 + 2 * t + 3 * x1 + (i % 2 === 0 ? -1 : 1));
  }
  const colRes = CausalEstimator.olsBackdoorHC(Y, T, XCollinear);
  assert.equal(colRes.ok, false);
  assert.equal(colRes.errorCode, 'RANK_DEFICIENT');
  assert.equal(colRes.rank, 3);
  assert.equal(colRes.expectedRank, 4);

  // Constant covariate column
  const XConst = XCollinear.map((row) => [row[0], 7]);
  const constRes = CausalEstimator.olsBackdoorHC(Y, T, XConst);
  assert.equal(constRes.ok, false);
  assert.equal(constRes.errorCode, 'RANK_DEFICIENT');

  // Extreme leverage (singleton indicator column => h_0 = 1.0 => 1 - h_0 = 0)
  const XLev = [];
  for (let i = 0; i < 30; i += 1) {
    XLev.push([i === 0 ? 1 : 0]);
  }
  const levRes = CausalEstimator.olsBackdoorHC(Y.slice(0, 30), T.slice(0, 30), XLev);
  assert.equal(levRes.ok, false);
  assert.equal(levRes.errorCode, 'EXTREME_LEVERAGE');

  // Insufficient sample size (n <= p + 1: p = 3, n = 4 => fails n > p + 1)
  const lowDf = CausalEstimator.olsBackdoorHC([1, 2, 3, 4], [0, 1, 0, 1], [[0], [0], [1], [1]]);
  assert.equal(lowDf.ok, false);
  assert.equal(lowDf.errorCode, 'INSUFFICIENT_SAMPLE_SIZE');

  // Constant treatment
  const constT = CausalEstimator.olsBackdoorHC([1, 2, 3, 4, 5, 6], [1, 1, 1, 1, 1, 1], [[0], [1], [0], [1], [0], [1]]);
  assert.equal(constT.ok, false);
  assert.equal(constT.errorCode, 'CONSTANT_TREATMENT');
});

/* =========================================================================
 * 5. Overlap & Covariate Balance Diagnostics
 * ========================================================================= */

test('computeOverlapAndBalance measures SMD, sparse strata, empty strata, and disjoint ranges', () => {
  // 1. Confounded synthetic fixture (nonzero support in all 4 cells, severe SMD)
  const T = [];
  const X = [];
  for (const [z, t, n] of [[0, 0, 60], [0, 1, 20], [1, 0, 20], [1, 1, 60]]) {
    for (let i = 0; i < n; i += 1) {
      T.push(t);
      X.push([z]);
    }
  }
  const bal = CausalEstimator.computeOverlapAndBalance(T, X, ['confounder_z']);
  assert.equal(bal.positivityViolated, false);
  assert.equal(bal.emptyStrataCount, 0);
  assert.equal(bal.sparseStrataCount, 0);
  assert.equal(bal.severeImbalance, true);
  assert.ok(bal.maxAbsSmd > 1.0);

  // 2. Zero overlap in discrete stratum (Z=0 has 0 treated units)
  const Tno = [];
  const Xno = [];
  for (const [z, t, n] of [[0, 0, 40], [1, 0, 20], [1, 1, 40]]) {
    for (let i = 0; i < n; i += 1) {
      Tno.push(t);
      Xno.push([z]);
    }
  }
  const noOv = CausalEstimator.computeOverlapAndBalance(Tno, Xno, ['confounder_z']);
  assert.equal(noOv.positivityViolated, true);
  assert.equal(noOv.emptyStrataCount, 1);

  // 3. Sparse stratum (< 5 in one cell)
  const Tsp = [];
  const Xsp = [];
  for (const [z, t, n] of [[0, 0, 30], [0, 1, 3], [1, 0, 20], [1, 1, 30]]) {
    for (let i = 0; i < n; i += 1) {
      Tsp.push(t);
      Xsp.push([z]);
    }
  }
  const spOv = CausalEstimator.computeOverlapAndBalance(Tsp, Xsp, ['confounder_z']);
  assert.equal(spOv.positivityViolated, false);
  assert.equal(spOv.emptyStrataCount, 0);
  assert.equal(spOv.sparseStrataCount, 1);
  assert.equal(spOv.sparseCellCount, 1);

  // 4. Disjoint continuous covariate ranges
  const Tdis = [];
  const Xdis = [];
  for (let i = 0; i < 20; i += 1) {
    Tdis.push(0);
    Xdis.push([i * 0.2]); // [0, 3.8]
    Tdis.push(1);
    Xdis.push([10 + i * 0.2]); // [10, 13.8]
  }
  const disOv = CausalEstimator.computeOverlapAndBalance(Tdis, Xdis, ['age']);
  assert.equal(disOv.positivityViolated, true);
  assert.equal(disOv.extrapolationRisk, true);
});

/* =========================================================================
 * 6. Main Identification-Gated Entry Point (estimateATE) — Randomized
 * ========================================================================= */

test('estimateATE randomized_experiment matches Gate A RCT_40 oracle and produces frozen summary receipt', () => {
  const fixture = CausalDataset.createSyntheticRandomizedDataset();
  const modelSnapshot = JSON.stringify(fixture.model);
  const receipt = CausalEstimator.estimateATE(fixture.dataset, fixture.model, {
    estimand: 'ATE_BINARY_1_VS_0',
    strategy: 'randomized_experiment',
    mapping: fixture.mapping,
    designEvidence: {
      explicitAssignmentConfirmed: true,
      randomizationProtocol: 'Simple 1:1 independent unit randomization (synthetic demo).'
    }
  });

  assert.equal(receipt.ok, true);
  assert.equal(receipt.classification, 'conditional_causal_estimate');
  assert.equal(receipt.causalEligible, true);
  assert.equal(receipt.receiptVersion, 1);
  assert.equal(receipt.estimatorVersion, '1.0.0');
  assert.equal(receipt.estimand, 'ATE_BINARY_1_VS_0');
  assert.equal(receipt.strategy, 'randomized_experiment');
  assert.equal(receipt.seType, 'welch');
  assertNear(receipt.estimate, 3.0, 1e-12, 'RCT estimate');
  assertNear(receipt.se, Math.sqrt(2 / 39), 1e-12, 'RCT se');
  assertNear(receipt.df, 78, 1e-10, 'RCT df');
  assertNear(receipt.ci95[0], 2.549161917098, 1e-7, 'RCT ci95[0]');
  assertNear(receipt.ci95[1], 3.450838082902, 1e-7, 'RCT ci95[1]');
  assert.equal(receipt.datasetSha256, fixture.dataset.rawSha256);
  assert.equal(receipt.graphDigest, CausalGraph.graphDigest(fixture.model));
  assert.equal(receipt.sampleSummary.nTotal, 80);
  assert.equal(receipt.sampleSummary.nUsed, 80);
  assert.equal(receipt.sampleSummary.nTreated, 40);
  assert.equal(receipt.sampleSummary.nControl, 40);
  assert.equal(receipt.privacyNote, CausalEstimator.PRIVACY_NOTE);
  assert.equal(receipt.unverifiedImportNote, CausalEstimator.UNVERIFIED_IMPORT_NOTE);
  assert.ok(Object.isFrozen(receipt));
  assert.ok(Object.isFrozen(receipt.ci95));
  assert.equal(JSON.stringify(fixture.model), modelSnapshot, 'Model must not be mutated');
});

test('estimateATE randomized_experiment refuses observational data without explicit design evidence', () => {
  const fixture = CausalDataset.createSyntheticRandomizedDataset();

  // Missing designEvidence entirely
  const missingEv = CausalEstimator.estimateATE(fixture.dataset, fixture.model, {
    strategy: 'randomized_experiment',
    mapping: fixture.mapping
  });
  assert.equal(missingEv.ok, false);
  assert.equal(missingEv.classification, 'blocked');
  assert.equal(missingEv.causalEligible, false);
  assert.equal(missingEv.estimate, null);

  // Confirmed flag true, but blank protocol
  const blankProto = CausalEstimator.estimateATE(fixture.dataset, fixture.model, {
    strategy: 'randomized_experiment',
    mapping: fixture.mapping,
    designEvidence: { explicitAssignmentConfirmed: true, randomizationProtocol: '   ' },
    computeDescriptiveContrast: true
  });
  assert.equal(blankProto.ok, false);
  assert.equal(blankProto.classification, 'blocked');
  assert.equal(blankProto.causalEligible, false);
  assert.equal(blankProto.estimate, null);
  assert.ok(blankProto.descriptiveAssociation !== null);
  assert.equal(blankProto.descriptiveAssociation.classification, 'unidentified_association');
  assert.equal(blankProto.descriptiveAssociation.causalEligible, false);
  assertNear(blankProto.descriptiveAssociation.estimate, 3.0, 1e-12, 'descriptive contrast');
});

test('estimateATE rejects unsupported estimands and invalid mappings cleanly', () => {
  const fixture = CausalDataset.createSyntheticRandomizedDataset();

  const badEst = CausalEstimator.estimateATE(fixture.dataset, fixture.model, {
    estimand: 'CONTINUOUS_DOSE_RESPONSE',
    strategy: 'randomized_experiment',
    mapping: fixture.mapping,
    designEvidence: { explicitAssignmentConfirmed: true, randomizationProtocol: '1:1' }
  });
  assert.equal(badEst.ok, false);
  assert.equal(badEst.classification, 'blocked');
  assert.equal(badEst.causalEligible, false);
  assert.ok(badEst.errors.some((e) => e.code === 'UNSUPPORTED_ESTIMAND'));

  const badMapping = Object.assign({}, fixture.mapping, { designStructure: 'clustered' });
  const badMapRes = CausalEstimator.estimateATE(fixture.dataset, fixture.model, {
    strategy: 'randomized_experiment',
    mapping: badMapping,
    designEvidence: { explicitAssignmentConfirmed: true, randomizationProtocol: '1:1' }
  });
  assert.equal(badMapRes.ok, false);
  assert.equal(badMapRes.classification, 'blocked');
  assert.equal(badMapRes.causalEligible, false);
  assert.ok(badMapRes.errors.some((e) => e.code === 'UNSUPPORTED_DESIGN_STRUCTURE'));
});

/* =========================================================================
 * 7. Main Identification-Gated Entry Point (estimateATE) — Backdoor
 * ========================================================================= */

test('estimateATE backdoor on CONFOUNDED fixture recovers +3.0 (vs naive +7.0) and rejects empty set', () => {
  const fixture = CausalDataset.createSyntheticConfoundedDataset();

  // Valid adjustment set ['confounder_z']
  const validRes = CausalEstimator.estimateATE(fixture.dataset, fixture.model, {
    strategy: 'backdoor',
    mapping: fixture.mapping,
    adjustmentSet: ['confounder_z']
  });

  assert.equal(validRes.ok, true);
  assert.equal(validRes.classification, 'conditional_causal_estimate');
  assert.equal(validRes.causalEligible, true);
  assert.deepEqual(validRes.adjustmentSet, ['confounder_z']);
  assertNear(validRes.estimate, 3.0, 1e-12, 'adjusted ATE');
  assertNear(validRes.seHC2, 0.185102974672, 1e-9, 'seHC2');
  assertNear(validRes.seHC3, 0.187671864765, 1e-9, 'seHC3');
  assertNear(validRes.se, validRes.seHC3, 1e-15, 'default HC3');
  assert.equal(validRes.df, 157);
  assertNear(validRes.ci95[0], 2.629312566504, 1e-7, 'ci95[0]');
  assertNear(validRes.ci95[1], 3.370687433496, 1e-7, 'ci95[1]');
  assert.ok(validRes.descriptiveAssociation !== null);
  assert.equal(validRes.descriptiveAssociation.classification, 'unidentified_association');
  assert.equal(validRes.descriptiveAssociation.causalEligible, false);
  assertNear(validRes.descriptiveAssociation.estimate, 7.0, 1e-12, 'naive contrast +7');
  assert.ok(
    validRes.assumptions.some((a) => /linear|additive|constant/i.test(a)),
    'Must disclose OLS linear additive / constant-effect functional-form restriction'
  );

  // Invalid empty adjustment set on confounded DAG -> BLOCKED from causal label!
  const emptyRes = CausalEstimator.estimateATE(fixture.dataset, fixture.model, {
    strategy: 'backdoor',
    mapping: fixture.mapping,
    adjustmentSet: []
  });

  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.causalEligible, false);
  assert.equal(emptyRes.classification, 'unidentified_association');
  assert.equal(emptyRes.estimate, null);
  assert.equal(emptyRes.se, null);
  assert.equal(emptyRes.ci95, null);
  assert.equal(emptyRes.diagnostics.identification.selectedSetValid, false);
  assert.ok(emptyRes.diagnostics.identification.unblockedBackdoorPaths.length > 0);
  assertNear(emptyRes.descriptiveAssociation.estimate, 7.0, 1e-12, 'naive contrast still reported as unidentified_association');
});

test('estimateATE backdoor blocks latent confounder, M-bias collider, mediator, unmapped covariate, no-overlap, and rank deficiency', () => {
  // A. Latent / unobserved confounder U -> T, U -> Y, T -> Y
  const latentModel = makeSimpleModel(
    [
      { id: 'U', role: 'context', observed: false },
      { id: 'T', role: 'intervention', observed: true },
      { id: 'Y', role: 'outcome', observed: true }
    ],
    [['U', 'T'], ['U', 'Y'], ['T', 'Y']]
  );
  const rowsBasic = [];
  for (let i = 0; i < 40; i += 1) {
    const t = i % 2;
    rowsBasic.push({ id: 'R' + i, t, y: 10 + 3 * t + (i % 4 < 2 ? -1 : 1), m: t + (i % 3) });
  }
  const dsBasic = CausalDataset.parseJSON(JSON.stringify(rowsBasic));
  const latentRes = CausalEstimator.estimateATE(dsBasic, latentModel, {
    strategy: 'backdoor',
    mapping: {
      treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: '0', unit: 'bin' },
      outcome: { nodeId: 'Y', column: 'y', unit: 'pts' },
      covariates: [],
      unitIdColumn: 'id'
    },
    adjustmentSet: []
  });
  assert.equal(latentRes.ok, false);
  assert.equal(latentRes.causalEligible, false);
  assert.equal(latentRes.estimate, null);
  assert.equal(latentRes.diagnostics.identification.identifiable, false);

  // B. M-bias collider: empty set VALID, conditioning on collider M BLOCKED
  const mBiasModel = makeSimpleModel(
    [
      { id: 'U1', role: 'context', observed: false },
      { id: 'U2', role: 'context', observed: false },
      { id: 'M', role: 'context', observed: true },
      { id: 'T', role: 'intervention', observed: true },
      { id: 'Y', role: 'outcome', observed: true }
    ],
    [['U1', 'T'], ['U1', 'M'], ['U2', 'M'], ['U2', 'Y'], ['T', 'Y']]
  );
  const mBiasMapping = {
    treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: '0', unit: 'bin' },
    outcome: { nodeId: 'Y', column: 'y', unit: 'pts' },
    covariates: [{ nodeId: 'M', column: 'm', unit: 'u' }],
    unitIdColumn: 'id'
  };
  const mBiasEmpty = CausalEstimator.estimateATE(dsBasic, mBiasModel, {
    strategy: 'backdoor',
    mapping: mBiasMapping,
    adjustmentSet: []
  });
  assert.equal(mBiasEmpty.ok, true);
  assert.equal(mBiasEmpty.classification, 'conditional_causal_estimate');
  assert.equal(mBiasEmpty.causalEligible, true);

  const mBiasBlocked = CausalEstimator.estimateATE(dsBasic, mBiasModel, {
    strategy: 'backdoor',
    mapping: mBiasMapping,
    adjustmentSet: ['M']
  });
  assert.equal(mBiasBlocked.ok, false);
  assert.equal(mBiasBlocked.causalEligible, false);
  assert.equal(mBiasBlocked.estimate, null);
  assert.ok(mBiasBlocked.diagnostics.identification.openedColliderPaths.length > 0);

  // C. Mediator conditioning blocked (T -> M -> Y)
  const medModel = makeSimpleModel(
    [
      { id: 'T', role: 'intervention', observed: true },
      { id: 'M', role: 'mediator', observed: true },
      { id: 'Y', role: 'outcome', observed: true }
    ],
    [['T', 'M'], ['M', 'Y']]
  );
  const medBlocked = CausalEstimator.estimateATE(dsBasic, medModel, {
    strategy: 'backdoor',
    mapping: mBiasMapping,
    adjustmentSet: ['M']
  });
  assert.equal(medBlocked.ok, false);
  assert.equal(medBlocked.causalEligible, false);
  assert.equal(medBlocked.estimate, null);
  assert.equal(medBlocked.diagnostics.identification.includesDescendantOfTreatment, true);

  // D. Unmapped required adjustment covariate blocked
  const confFix = CausalDataset.createSyntheticConfoundedDataset();
  const unmappedCov = CausalEstimator.estimateATE(confFix.dataset, confFix.model, {
    strategy: 'backdoor',
    mapping: Object.assign({}, confFix.mapping, { covariates: [] }),
    adjustmentSet: ['confounder_z']
  });
  assert.equal(unmappedCov.ok, false);
  assert.equal(unmappedCov.causalEligible, false);
  assert.equal(unmappedCov.estimate, null);
  assert.ok(unmappedCov.errors.some((e) => e.code === 'UNMAPPED_ADJUSTMENT_COVARIATE'));

  // E. Positivity / no-overlap violation blocked (no treated rows in Z=0)
  const noOvRows = [];
  let idx = 1;
  for (const [z, t, count] of [[0, 0, 30], [1, 0, 20], [1, 1, 30]]) {
    for (let i = 0; i < count; i += 1) {
      noOvRows.push({
        unit_id: 'NO' + idx++,
        confounder_z: z,
        treatment: t,
        outcome: 10 + 3 * t + 8 * z + (i % 2 === 0 ? -1 : 1)
      });
    }
  }
  const dsNoOv = CausalDataset.parseJSON(JSON.stringify(noOvRows));
  const noOvRes = CausalEstimator.estimateATE(dsNoOv, confFix.model, {
    strategy: 'backdoor',
    mapping: confFix.mapping,
    adjustmentSet: ['confounder_z']
  });
  assert.equal(noOvRes.ok, false);
  assert.equal(noOvRes.causalEligible, false);
  assert.equal(noOvRes.estimate, null);
  assert.equal(noOvRes.diagnostics.overlap.positivityViolated, true);
  assert.ok(noOvRes.errors.some((e) => e.code === 'POSITIVITY_VIOLATION'));

  // F. Rank-deficient collinear covariates blocked
  const colModel = makeSimpleModel(
    [
      { id: 'Z1', role: 'context', observed: true },
      { id: 'Z2', role: 'context', observed: true },
      { id: 'T', role: 'intervention', observed: true },
      { id: 'Y', role: 'outcome', observed: true }
    ],
    [['Z1', 'T'], ['Z1', 'Y'], ['Z2', 'T'], ['Z2', 'Y'], ['T', 'Y']]
  );
  const colRows = [];
  let cIdx = 1;
  for (const [z, t, count] of [[0, 0, 30], [0, 1, 10], [1, 0, 10], [1, 1, 30]]) {
    for (let i = 0; i < count; i += 1) {
      colRows.push({
        id: 'C' + cIdx++,
        z1: z,
        z2: 2 * z,
        t,
        y: 10 + 3 * t + 8 * z + (i % 2 === 0 ? -1 : 1)
      });
    }
  }
  const dsCol = CausalDataset.parseJSON(JSON.stringify(colRows));
  const colRes = CausalEstimator.estimateATE(dsCol, colModel, {
    strategy: 'backdoor',
    mapping: {
      treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: '0', unit: 'bin' },
      outcome: { nodeId: 'Y', column: 'y', unit: 'pts' },
      covariates: [
        { nodeId: 'Z1', column: 'z1', unit: 'u' },
        { nodeId: 'Z2', column: 'z2', unit: 'u' }
      ],
      unitIdColumn: 'id'
    },
    adjustmentSet: ['Z1', 'Z2']
  });
  assert.equal(colRes.ok, false);
  assert.equal(colRes.causalEligible, false);
  assert.equal(colRes.estimate, null);
  assert.ok(colRes.errors.some((e) => e.code === 'RANK_DEFICIENT'));
});

test('estimateATE backdoor recovers null ATE = 0 under confounding', () => {
  const confFix = CausalDataset.createSyntheticConfoundedDataset();
  const rows = [];
  let idx = 1;
  for (const [z, t, count] of [[0, 0, 60], [0, 1, 20], [1, 0, 20], [1, 1, 60]]) {
    for (let i = 0; i < count; i += 1) {
      rows.push({
        unit_id: 'N' + idx++,
        confounder_z: z,
        treatment: t,
        outcome: 10 + 0 * t + 8 * z + (i % 2 === 0 ? -1 : 1)
      });
    }
  }
  const dsNull = CausalDataset.parseJSON(JSON.stringify(rows));
  const res = CausalEstimator.estimateATE(dsNull, confFix.model, {
    strategy: 'backdoor',
    mapping: confFix.mapping,
    adjustmentSet: ['confounder_z']
  });
  assert.equal(res.ok, true);
  assertNear(res.estimate, 0.0, 1e-12, 'null ATE');
  assert.ok(res.ci95[0] < 0 && res.ci95[1] > 0);
  assertNear(res.pValue, 1.0, 1e-12, 'null p-value');
  assertNear(res.descriptiveAssociation.estimate, 4.0, 1e-12, 'confounded naive contrast = +4');
});

/* =========================================================================
 * 8. Privacy Sentinel, Staleness Detection & Sanitized Export
 * ========================================================================= */

test('privacy sentinel never leaks into receipt or sanitized export; sanitizeReceiptForExport strips injected raw fields', () => {
  const sentinelId = 'SENTINEL_UNIT_SECRET_88421';
  const sentinelNote = 'SENTINEL_CELL_PII_99104';
  const rows = [];
  for (let i = 0; i < 40; i += 1) {
    rows.push({
      unit_id: i === 0 ? sentinelId : 'U_' + i,
      treatment: i < 20 ? 0 : 1,
      outcome: (i < 20 ? 10 : 13) + (i % 2 === 0 ? -1 : 1),
      secret_col: i === 0 ? sentinelNote : 'ok'
    });
  }
  const ds = CausalDataset.parseJSON(JSON.stringify(rows));
  const fixture = CausalDataset.createSyntheticRandomizedDataset();
  const receipt = CausalEstimator.estimateATE(ds, fixture.model, {
    strategy: 'randomized_experiment',
    mapping: fixture.mapping,
    designEvidence: { explicitAssignmentConfirmed: true, randomizationProtocol: '1:1' }
  });

  const receiptJson = JSON.stringify(receipt);
  assert.equal(receiptJson.includes(sentinelId), false, 'unit_id sentinel must never appear in receipt');
  assert.equal(receiptJson.includes(sentinelNote), false, 'raw cell sentinel must never appear in receipt');

  // Inject raw fields into a copy and verify sanitizeReceiptForExport strips them
  const tainted = Object.assign({}, JSON.parse(receiptJson), {
    rows: ds.rows,
    unitIds: [sentinelId],
    rawRows: [{ secret: sentinelNote }],
    fitted: [1, 2, 3]
  });
  const sanitized = CausalEstimator.sanitizeReceiptForExport(tainted);
  const sanitizedJson = JSON.stringify(sanitized);
  assert.equal(sanitizedJson.includes(sentinelId), false);
  assert.equal(sanitizedJson.includes(sentinelNote), false);
  assert.equal('rows' in sanitized, false);
  assert.equal('unitIds' in sanitized, false);
  assert.equal('rawRows' in sanitized, false);
  assert.equal('fitted' in sanitized, false);
  assert.equal(sanitized.privacyNote, CausalEstimator.PRIVACY_NOTE);
  assert.equal(sanitized.unverifiedImportNote, CausalEstimator.UNVERIFIED_IMPORT_NOTE);
  assert.ok(Object.isFrozen(sanitized));
});

test('computeConfigFingerprint and isReceiptStale ignore layout/timestamps and flag real input changes', () => {
  const fixture = CausalDataset.createSyntheticConfoundedDataset();
  const spec = {
    strategy: 'backdoor',
    mapping: fixture.mapping,
    adjustmentSet: ['confounder_z'],
    seType: 'HC3',
    computedAt: '2026-01-01T00:00:00.000Z'
  };

  const receipt = CausalEstimator.estimateATE(fixture.dataset, fixture.model, spec);
  assert.equal(receipt.ok, true);

  // Unchanged => not stale
  assert.deepEqual(CausalEstimator.isReceiptStale(receipt, fixture.dataset, fixture.model, spec), {
    stale: false,
    reasons: []
  });

  // Layout-only drag + different computedAt => NOT stale!
  const draggedModel = JSON.parse(JSON.stringify(fixture.model));
  draggedModel.layout.positions.treatment.x += 250;
  draggedModel.layout.viewport.zoom = 1.75;
  const specLater = Object.assign({}, spec, { computedAt: '2026-12-31T23:59:59.000Z' });
  assert.deepEqual(CausalEstimator.isReceiptStale(receipt, fixture.dataset, draggedModel, specLater), {
    stale: false,
    reasons: []
  });
  assert.equal(
    CausalEstimator.computeConfigFingerprint(fixture.dataset, draggedModel, specLater),
    receipt.configFingerprint
  );

  // Dataset change => stale
  const modifiedCsv = fixture.csv.replace('C001,0,0,9', 'C001,0,0,10');
  const dsChanged = CausalDataset.parseCSV(modifiedCsv);
  const staleDs = CausalEstimator.isReceiptStale(receipt, dsChanged, fixture.model, spec);
  assert.equal(staleDs.stale, true);
  assert.ok(staleDs.reasons.includes('dataset_changed'));

  // Structural DAG change => stale
  const graphChanged = JSON.parse(JSON.stringify(fixture.model));
  graphChanged.edges = graphChanged.edges.filter((e) => e.id !== 'e_z_treatment');
  const staleGraph = CausalEstimator.isReceiptStale(receipt, fixture.dataset, graphChanged, spec);
  assert.equal(staleGraph.stale, true);
  assert.ok(staleGraph.reasons.includes('graph_structure_changed'));

  // Mapping unit change => stale
  const unitChangedSpec = Object.assign({}, spec, {
    mapping: Object.assign({}, fixture.mapping, {
      outcome: Object.assign({}, fixture.mapping.outcome, { unit: 'USD' })
    })
  });
  const staleUnit = CausalEstimator.isReceiptStale(receipt, fixture.dataset, fixture.model, unitChangedSpec);
  assert.equal(staleUnit.stale, true);
  assert.ok(staleUnit.reasons.includes('units_changed'));

  // Model node unit change => stale
  const modelUnitChanged = JSON.parse(JSON.stringify(fixture.model));
  modelUnitChanged.nodes.find((n) => n.id === 'outcome').unit = 'EUR';
  const staleModelUnit = CausalEstimator.isReceiptStale(receipt, fixture.dataset, modelUnitChanged, spec);
  assert.equal(staleModelUnit.stale, true);
  assert.ok(staleModelUnit.reasons.includes('units_changed'));

  // Strategy change => stale
  const stratSpec = Object.assign({}, spec, { strategy: 'randomized_experiment' });
  const staleStrat = CausalEstimator.isReceiptStale(receipt, fixture.dataset, fixture.model, stratSpec);
  assert.equal(staleStrat.stale, true);
  assert.ok(staleStrat.reasons.includes('strategy_changed'));

  // Adjustment set change => stale
  const adjSpec = Object.assign({}, spec, { adjustmentSet: [] });
  const staleAdj = CausalEstimator.isReceiptStale(receipt, fixture.dataset, fixture.model, adjSpec);
  assert.equal(staleAdj.stale, true);
  assert.ok(staleAdj.reasons.includes('adjustment_set_changed'));

  // Population / period change => stale
  const popSpec = Object.assign({}, spec, {
    mapping: Object.assign({}, fixture.mapping, { population: 'Different target cohort' })
  });
  const stalePop = CausalEstimator.isReceiptStale(receipt, fixture.dataset, fixture.model, popSpec);
  assert.equal(stalePop.stale, true);
  assert.ok(stalePop.reasons.includes('mapping_or_config_changed'));

  // Sanitized exported receipt still works with isReceiptStale
  const exported = CausalEstimator.sanitizeReceiptForExport(receipt);
  assert.deepEqual(CausalEstimator.isReceiptStale(exported, fixture.dataset, fixture.model, spec), {
    stale: false,
    reasons: []
  });
});

/* =========================================================================
 * 9. Numerical Conditioning, Scale Invariance & Browser UMD Global Loading
 * ========================================================================= */

test('olsBackdoorHC column equilibration preserves exact precision on huge-scale covariates (1e11) and detects zero columns', () => {
  // Scale covariate Z by 1e11 so naive unscaled QR would wrongly flag T as rank-deficient!
  const Y = [];
  const T = [];
  const XHuge = [];
  const XZero = [];
  const cells = [
    { z: 0, t: 0, count: 60 },
    { z: 0, t: 1, count: 20 },
    { z: 1, t: 0, count: 20 },
    { z: 1, t: 1, count: 60 }
  ];
  for (const c of cells) {
    for (let i = 0; i < c.count; i += 1) {
      const eps = i % 2 === 0 ? -1 : 1;
      Y.push(10 + 3 * c.t + 8 * c.z + eps);
      T.push(c.t);
      XHuge.push([c.z * 1e11]);
      XZero.push([0]);
    }
  }

  const res = CausalEstimator.olsBackdoorHC(Y, T, XHuge);
  assert.equal(res.ok, true);
  assert.equal(res.rank, 3);
  assertNear(res.estimate, 3.0, 1e-10, 'estimate invariant to 1e11 covariate scaling');
  assertNear(res.seHC2, 0.185102974672, 1e-9, 'seHC2 invariant to 1e11 scaling');
  assertNear(res.seHC3, 0.187671864765, 1e-9, 'seHC3 invariant to 1e11 scaling');

  const zeroCol = CausalEstimator.olsBackdoorHC(Y, T, XZero);
  assert.equal(zeroCol.ok, false);
  assert.equal(zeroCol.errorCode, 'RANK_DEFICIENT');
});

test('estimateATE flags tiny randomized sample in receipt diagnostics and rejects invalid non-string adjustmentSet entries', () => {
  const rows = [
    { id: '1', t: 1, y: 3 }, { id: '2', t: 1, y: 4 }, { id: '3', t: 1, y: 5 }, { id: '4', t: 1, y: 6 }, { id: '5', t: 1, y: 7 },
    { id: '6', t: 0, y: 1 }, { id: '7', t: 0, y: 2 }, { id: '8', t: 0, y: 3 }, { id: '9', t: 0, y: 4 }, { id: '10', t: 0, y: 5 }
  ];
  const ds = CausalDataset.parseJSON(JSON.stringify(rows));
  const m = makeSimpleModel(
    [{ id: 'T', role: 'intervention', observed: true }, { id: 'Y', role: 'outcome', observed: true }],
    [['T', 'Y']]
  );
  const res = CausalEstimator.estimateATE(ds, m, {
    strategy: 'randomized_experiment',
    mapping: {
      treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: '0', unit: 'bin' },
      outcome: { nodeId: 'Y', column: 'y', unit: 'score' },
      covariates: [],
      unitIdColumn: 'id'
    },
    designEvidence: { explicitAssignmentConfirmed: true, randomizationProtocol: 'Coin flip' }
  });
  assert.equal(res.ok, true);
  assert.equal(res.diagnostics.tinySample.flagged, true);
  assertNear(res.estimate, 2.0, 1e-12, 'tiny5 estimate');
  assertNear(res.se, 1.0, 1e-12, 'tiny5 se');
  assertNear(res.df, 8.0, 1e-12, 'tiny5 df');
  assertNear(res.pValue, 0.080516237957, 1e-8, 'tiny5 pValue');

  const confFix = CausalDataset.createSyntheticConfoundedDataset();
  const badAdj = CausalEstimator.estimateATE(confFix.dataset, confFix.model, {
    strategy: 'backdoor',
    mapping: confFix.mapping,
    adjustmentSet: [123]
  });
  assert.equal(badAdj.ok, false);
  assert.equal(badAdj.causalEligible, false);
  assert.ok(badAdj.errors.some((e) => e.code === 'INVALID_ADJUSTMENT_SET'));
});

test('browser UMD bundle exports globalThis.CausalEstimator cleanly without module.exports', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');

  const dir = __dirname;
  const sandbox = {};
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);

  vm.runInContext(fs.readFileSync(path.join(dir, 'dataset.js'), 'utf8'), sandbox, { filename: 'dataset.js' });
  vm.runInContext(fs.readFileSync(path.join(dir, 'causal-graph.js'), 'utf8'), sandbox, { filename: 'causal-graph.js' });
  vm.runInContext(fs.readFileSync(path.join(dir, 'estimator.js'), 'utf8'), sandbox, { filename: 'estimator.js' });

  const res = vm.runInContext(
    `(function () {
      const fixture = CausalDataset.createSyntheticConfoundedDataset();
      return CausalEstimator.estimateATE(fixture.dataset, fixture.model, {
        strategy: 'backdoor',
        mapping: fixture.mapping,
        adjustmentSet: ['confounder_z']
      });
    })()`,
    sandbox
  );

  assert.ok(sandbox.CausalEstimator, 'globalThis.CausalEstimator must be defined');
  assert.equal(sandbox.CausalEstimator.ESTIMATOR_VERSION, '1.0.0');
  assert.equal(res.ok, true);
  assertNear(res.estimate, 3.0, 1e-12, 'browser UMD backdoor estimate');
  assertNear(res.seHC3, 0.187671864765, 1e-9, 'browser UMD backdoor seHC3');
});
