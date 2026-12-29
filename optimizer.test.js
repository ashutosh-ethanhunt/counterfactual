'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const Engine = require('./engine.js');
const Schema = require('./schema.js');
const Store = require('./workspace-store.js');
const Optimizer = require('./optimizer.js');

function assertClose(actual, expected, eps = 1e-9, msg) {
  assert.ok(
    typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual - expected) <= eps,
    (msg ? msg + ': ' : '') + `Expected ${actual} to be within ${eps} of ${expected}`
  );
}

test('exports required constants and FIPS 180-4 SHA-256 matches Node crypto', () => {
  assert.equal(Optimizer.DEFAULT_MAX_COMBINATIONS, 5000);
  assert.equal(Optimizer.DEFAULT_TOLERANCE, 1e-9);
  assert.equal(
    Optimizer.STRUCTURAL_CAVEAT,
    'Conditional structural recommendation over the tested discrete grid under assumed equations. Not an empirical optimal policy and not a global optimum outside the searched grid.'
  );

  const vectors = [
    '',
    'abc',
    'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
    '₹ Cr → % Δ αβγ — Counterfactual optimizer v1',
    'x'.repeat(200)
  ];
  for (const input of vectors) {
    const expected = crypto.createHash('sha256').update(input, 'utf8').digest('hex');
    assert.equal(Optimizer.sha256Hex(input), expected, `SHA-256 mismatch for input length ${input.length}`);
  }
});

test('Gate C oracle 1: seed model unconstrained maximize profit over 6 grid points', () => {
  const model = Store.createSeedModelV1();
  const snapshotBefore = JSON.stringify(model);

  const result = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [
      { nodeId: 'ads', values: [0, 5, 10] },
      { nodeId: 'distribution', values: [65, 75] }
    ]
  });

  assert.equal(result.ok, true);
  assert.equal(result.feasible, true);
  assert.equal(result.status, 'feasible');
  assert.deepEqual(result.counts, {
    total: 6,
    evaluated: 6,
    feasible: 6,
    constraintFailed: 0,
    domainInvalid: 0
  });

  assert.deepEqual(result.best.decisionValues, { ads: 0, distribution: 75 });
  assert.deepEqual(result.best.decisionOverrides, {
    ads: { mode: 'do', value: 0 },
    distribution: { mode: 'do', value: 75 }
  });
  assertClose(result.best.values.revenue, 99.5, 1e-12);
  assertClose(result.best.values.profit, 39.8, 1e-12);
  assertClose(result.best.objectiveValue, 39.8, 1e-12);
  assertClose(result.objectiveDeltaVsReference, 1.0, 1e-12);
  assertClose(result.referenceEvaluation.profit, 38.8, 1e-12);

  // Independently verify against Engine.evaluate
  const direct = Engine.evaluate(model, {
    ads: { mode: 'do', value: 0 },
    distribution: { mode: 'do', value: 75 }
  });
  assertClose(result.best.values.revenue, direct.revenue, 1e-12);
  assertClose(result.best.values.profit, direct.profit, 1e-12);

  assert.equal(result.ties.length, 1);
  assert.equal(result.topFeasible.length, 6);
  assert.equal(result.caveat, Optimizer.STRUCTURAL_CAVEAT);
  assert.match(result.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(model), snapshotBefore, 'Original model must not be mutated');
});

test('Gate C oracle 2: seed model maximize profit with revenue >= 104', () => {
  const model = Store.createSeedModelV1();
  const result = Optimizer.optimizeInterventions(model, {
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

  assert.equal(result.ok, true);
  assert.equal(result.feasible, true);
  assert.deepEqual(result.counts, {
    total: 6,
    evaluated: 6,
    feasible: 3,
    constraintFailed: 3,
    domainInvalid: 0
  });

  assert.deepEqual(result.best.decisionValues, { ads: 5, distribution: 75 });
  assertClose(result.best.values.revenue, 104.54743802857, 1e-9);
  assertClose(result.best.values.profit, 36.81897521143, 1e-9);
  assertClose(result.objectiveDeltaVsReference, 36.81897521143 - 38.8, 1e-9);

  const direct = Engine.evaluate(model, {
    ads: { mode: 'do', value: 5 },
    distribution: { mode: 'do', value: 75 }
  });
  assertClose(result.best.values.revenue, direct.revenue, 1e-12);
  assertClose(result.best.values.profit, direct.profit, 1e-12);
  assert.equal(result.topFeasible.length, 3);
});

test('Gate C oracle 3: seed model maximize profit with revenue >= 108 is infeasible', () => {
  const model = Store.createSeedModelV1();
  const result = Optimizer.optimizeInterventions(model, {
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

  assert.equal(result.ok, true);
  assert.equal(result.feasible, false);
  assert.equal(result.status, 'infeasible');
  assert.equal(result.best, null);
  assert.deepEqual(result.ties, []);
  assert.deepEqual(result.topFeasible, []);
  assert.equal(result.objectiveDeltaVsReference, null);
  assert.deepEqual(result.counts, {
    total: 6,
    evaluated: 6,
    feasible: 0,
    constraintFailed: 6,
    domainInvalid: 0
  });
  assert.ok(typeof result.reason === 'string' && result.reason.length > 0);
  assert.equal(result.caveat, Optimizer.STRUCTURAL_CAVEAT);

  assert.throws(
    () => Optimizer.buildScenarioFromRecommendation(model, result, 'Should Fail'),
    /feasible/i
  );
});

test('expandCandidateGrid avoids floating-point drift and validates inputs strictly', () => {
  const model = Store.createSeedModelV1();

  // Classic binary floating-point drift check: 0, 0.1, 0.2, 0.3
  const drifted = Optimizer.expandCandidateGrid(model, [
    { nodeId: 'ads', min: 0, max: 0.3, step: 0.1 }
  ]);
  assert.equal(drifted.ok, true);
  assert.deepEqual(drifted.variables[0].values, [0, 0.1, 0.2, 0.3]);

  // Single point min === max
  const single = Optimizer.expandCandidateGrid(model, [
    { nodeId: 'ads', min: 5, max: 5 }
  ]);
  assert.equal(single.ok, true);
  assert.deepEqual(single.variables[0].values, [5]);
  assert.equal(single.totalCombinations, 1);

  // Unsorted & duplicate discrete values become sorted & deduplicated
  const unsorted = Optimizer.expandCandidateGrid(model, [
    { nodeId: 'ads', values: [10, 0, 5, 5, -0] }
  ]);
  assert.equal(unsorted.ok, true);
  assert.deepEqual(unsorted.variables[0].values, [0, 5, 10]);
  assert.equal(Object.is(unsorted.variables[0].values[0], 0), true);

  // Invalid specs rejected
  assert.equal(Optimizer.expandCandidateGrid(model, []).ok, false);
  assert.equal(Optimizer.expandCandidateGrid(model, [{ nodeId: 'ads', values: [] }]).ok, false);
  assert.equal(Optimizer.expandCandidateGrid(model, [{ nodeId: 'ads', values: [1, NaN] }]).ok, false);
  assert.equal(Optimizer.expandCandidateGrid(model, [{ nodeId: 'ads', values: [Infinity] }]).ok, false);
  assert.equal(Optimizer.expandCandidateGrid(model, [{ nodeId: 'ads', min: 10, max: 5, step: 1 }]).ok, false);
  assert.equal(Optimizer.expandCandidateGrid(model, [{ nodeId: 'ads', min: 0, max: 10, step: 0 }]).ok, false);
  assert.equal(Optimizer.expandCandidateGrid(model, [{ nodeId: 'ads', min: 0, max: 10, step: -2 }]).ok, false);
  assert.equal(Optimizer.expandCandidateGrid(model, [{ nodeId: 'missing', values: [1] }]).ok, false);
  assert.equal(
    Optimizer.expandCandidateGrid(model, [
      { nodeId: 'ads', values: [0, 5] },
      { nodeId: 'ads', values: [5, 10] }
    ]).ok,
    false
  );
});

test('strict role gate blocks context, mediator, outcome, and objective nodes from optimization', () => {
  const model = Store.createSeedModelV1();

  const ctxRes = Optimizer.expandCandidateGrid(model, [{ nodeId: 'season', values: [1, 2] }]);
  assert.equal(ctxRes.ok, false);
  assert.equal(ctxRes.code, 'INVALID_DECISION_ROLE');
  assert.match(ctxRes.error, /intervention/i);
  assert.match(ctxRes.error, /Seasonality/);

  for (const badId of ['awareness', 'revenue', 'profit']) {
    const res = Optimizer.optimizeInterventions(model, {
      objectiveNodeId: 'profit',
      direction: 'maximize',
      decisionVariables: [{ nodeId: badId, values: [1, 2] }]
    });
    assert.equal(res.ok, false, `Expected ${badId} to be rejected`);
    assert.equal(res.code, 'INVALID_DECISION_ROLE');
  }
});

test('pre-enumeration combination cap rejects before enumerating even on massive ranges', () => {
  const model = Store.createSeedModelV1();

  // Exceeds custom cap
  const capped = Optimizer.expandCandidateGrid(
    model,
    [
      { nodeId: 'ads', min: 0, max: 10, step: 1 }, // 11
      { nodeId: 'distribution', min: 60, max: 70, step: 1 } // 11 -> 121
    ],
    100
  );
  assert.equal(capped.ok, false);
  assert.equal(capped.code, 'COMBINATION_CAP_EXCEEDED');
  assert.equal(capped.totalCombinations, 121);
  assert.equal(capped.maxCombinations, 100);
  assert.match(capped.error, /121/);
  assert.match(capped.error, /100/);

  // Huge range (1e9 points) rejected instantaneously without allocating 1e9 elements
  const huge = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', min: 0, max: 1e9, step: 1 }]
  });
  assert.equal(huge.ok, false);
  assert.equal(huge.code, 'COMBINATION_CAP_EXCEEDED');
  assert.equal(huge.maxCombinations, Optimizer.DEFAULT_MAX_COMBINATIONS);
  assert.ok(huge.totalCombinations > Optimizer.DEFAULT_MAX_COMBINATIONS);
});

test('minimize direction and deterministic tie handling', () => {
  const model = Store.createSeedModelV1();

  // Minimize profit on seed model -> (ads: 10, distribution: 65) gives profit = 32
  const minRes = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'minimize',
    decisionVariables: [
      { nodeId: 'ads', values: [0, 5, 10] },
      { nodeId: 'distribution', values: [65, 75] }
    ]
  });
  assert.equal(minRes.ok, true);
  assert.equal(minRes.feasible, true);
  assert.deepEqual(minRes.best.decisionValues, { ads: 10, distribution: 65 });
  assertClose(minRes.best.objectiveValue, 32, 1e-12);

  // Construct exact tie model: y = a + b, maximize y over a=[0,1,2], b=[0,1,2] with a + b <= 2
  // Ties at y = 2: (0,2), (1,1), (2,0) in canonical order
  const tieModel = Schema.migrateToV1({
    nodes: [
      { id: 'a', name: 'Lever A', role: 'intervention', unit: '₹ Cr', base: 0, x: 50, y: 50 },
      { id: 'b', name: 'Lever B', role: 'intervention', unit: '₹ Cr', base: 0, x: 50, y: 150 },
      { id: 'y', name: 'Outcome Y', role: 'objective', unit: '₹ Cr', base: 10, x: 250, y: 100 }
    ],
    edges: [
      { id: 'ea', from: 'a', to: 'y', transform: 'linear', coefficient: 1 },
      { id: 'eb', from: 'b', to: 'y', transform: 'linear', coefficient: 1 }
    ],
    scenarios: [{ id: 'reference', name: 'Reference', values: {} }]
  }).model;

  const tieRes = Optimizer.optimizeInterventions(tieModel, {
    objectiveNodeId: 'y',
    direction: 'maximize',
    decisionVariables: [
      { nodeId: 'a', values: [2, 0, 1] },
      { nodeId: 'b', values: [2, 1, 0] }
    ],
    constraints: [
      { type: 'budget_sum', nodeIds: ['a', 'b'], max: 2, label: 'Total budget' }
    ]
  });

  assert.equal(tieRes.ok, true);
  assert.equal(tieRes.feasible, true);
  assertClose(tieRes.best.objectiveValue, 12, 1e-12);
  assert.equal(tieRes.tieCount, 3);
  assert.equal(tieRes.ties.length, 3);
  assert.deepEqual(
    tieRes.ties.map(t => t.decisionValues),
    [
      { a: 0, b: 2 },
      { a: 1, b: 1 },
      { a: 2, b: 0 }
    ]
  );
  assert.deepEqual(tieRes.best.decisionValues, { a: 0, b: 2 });
});

test('fixed context/intervention overrides and named reference scenario work accurately', () => {
  const model = Store.createSeedModelV1();

  // season = 2 adds +4 revenue and +1.6 profit everywhere
  const res = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    fixedOverrides: { season: 2 },
    decisionVariables: [
      { nodeId: 'ads', values: [0, 5, 10] },
      { nodeId: 'distribution', values: [65, 75] }
    ],
    constraints: [
      { type: 'variable_bound', nodeId: 'revenue', op: '>=', value: 108 }
    ]
  });

  assert.equal(res.ok, true);
  assert.equal(res.feasible, true);
  assert.deepEqual(res.best.decisionValues, { ads: 5, distribution: 75 });
  assertClose(res.best.values.revenue, 108.54743802857, 1e-9);
  assertClose(res.best.values.profit, 38.41897521143, 1e-9);
  assert.deepEqual(res.fixedOverrides, { season: { mode: 'do', value: 2 } });

  // Named referenceScenarioId ('campaign' has profit = 32)
  const vsCampaign = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    referenceScenarioId: 'campaign',
    decisionVariables: [
      { nodeId: 'ads', values: [0, 5, 10] },
      { nodeId: 'distribution', values: [65, 75] }
    ]
  });
  assert.equal(vsCampaign.ok, true);
  assertClose(vsCampaign.referenceEvaluation.profit, 32, 1e-12);
  assertClose(vsCampaign.objectiveDeltaVsReference, 7.8, 1e-12);

  // Rejects non-overridable role in fixedOverrides and overlap with decisionVariables
  const badFixedRole = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    fixedOverrides: { revenue: 100 },
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }]
  });
  assert.equal(badFixedRole.ok, false);
  assert.equal(badFixedRole.code, 'INVALID_FIXED_OVERRIDE_ROLE');

  const overlap = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    fixedOverrides: { ads: 5 },
    decisionVariables: [{ nodeId: 'ads', values: [0, 5, 10] }]
  });
  assert.equal(overlap.ok, false);
  assert.equal(overlap.code, 'FIXED_DECISION_OVERLAP');
});

test('explicit do(ads = 0) cuts incoming season -> ads edge and preserves 0 in scenario builder', () => {
  const model = Store.createSeedModelV1();
  // Add edge season -> ads (coef 5): without explicit do(ads = 0), season = 2 would set ads = 5
  model.edges.push({
    id: 'e_season_ads',
    from: 'season',
    to: 'ads',
    transform: 'linear',
    coefficient: 5,
    bounds: null,
    note: 'Seasonal budget drift.',
    provenance: Store.normalizeProvenance(),
    empiricalReceipt: null,
    assumptionSnapshot: null
  });

  // Verify natural drift when ads is NOT intervened
  const natural = Engine.evaluate(model, { season: { mode: 'do', value: 2 } });
  assertClose(natural.ads, 5, 1e-12);

  const res = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    fixedOverrides: { season: { mode: 'do', value: 2 } },
    decisionVariables: [{ nodeId: 'ads', values: [0] }]
  });

  assert.equal(res.ok, true);
  assert.equal(res.feasible, true);
  // Explicit do(ads = 0) must cut season -> ads!
  assertClose(res.best.values.ads, 0, 1e-12);
  assertClose(res.best.values.awareness, 50, 1e-12);
  assertClose(res.best.values.revenue, 101, 1e-12);
  assertClose(res.best.values.profit, 40.4, 1e-12);

  const scenario = Optimizer.buildScenarioFromRecommendation(model, res, 'Zero Ads Hold');
  assert.deepEqual(scenario.overrides, {
    season: { mode: 'do', value: 2 },
    ads: { mode: 'do', value: 0 }
  });
});

test('log-domain failures are classified as domainInvalid separately from constraintFailed without crashing', () => {
  const model = Store.createSeedModelV1();
  // e2 is log with scale = 5 and ads.base = 0, so ads <= -5 violates log domain (diff <= -5)
  const res = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [
      { nodeId: 'ads', values: [-10, -5, -4, 0, 5] }
    ],
    constraints: [
      { type: 'variable_bound', nodeId: 'revenue', op: '>=', value: 97 }
    ]
  });

  assert.equal(res.ok, true);
  assert.equal(res.feasible, true);
  assert.deepEqual(res.counts, {
    total: 5,
    evaluated: 5,
    feasible: 2, // ads = 0 (rev 97), ads = 5 (rev ~102.047)
    constraintFailed: 1, // ads = -4 (rev < 97)
    domainInvalid: 2 // ads = -10, -5
  });
  assert.deepEqual(res.best.decisionValues, { ads: 0 });
  assert.equal(res.domainInvalidSamples.length, 2);
  assert.match(res.domainInvalidSamples[0].reason, /Log response/i);
});

test('unit safety rejects silently summing unlike units and supports explicit unit-converting weights', () => {
  const model = Store.createSeedModelV1();

  // ads (₹ Cr) + distribution (%) without weights -> UNLIKE_UNITS_CONSTRAINT
  const unlikeNoWeights = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [
      { nodeId: 'ads', values: [0, 5] },
      { nodeId: 'distribution', values: [65, 75] }
    ],
    constraints: [
      { type: 'budget_sum', nodeIds: ['ads', 'distribution'], max: 80 }
    ]
  });
  assert.equal(unlikeNoWeights.ok, false);
  assert.equal(unlikeNoWeights.code, 'UNLIKE_UNITS_CONSTRAINT');
  assert.match(unlikeNoWeights.error, /₹ Cr/);
  assert.match(unlikeNoWeights.error, /%/);

  // Unlike units WITH weights but missing explicit target unit -> still rejected
  const unlikeNoUnit = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [
      { nodeId: 'ads', values: [0, 5] },
      { nodeId: 'distribution', values: [65, 75] }
    ],
    constraints: [
      { type: 'budget_sum', nodeIds: ['ads', 'distribution'], weights: { ads: 1, distribution: 0.5 }, max: 40 }
    ]
  });
  assert.equal(unlikeNoUnit.ok, false);
  assert.equal(unlikeNoUnit.code, 'UNLIKE_UNITS_CONSTRAINT');

  // Unlike units WITH explicit weights AND explicit unit ('₹ Cr') -> allowed
  const unlikeConverted = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [
      { nodeId: 'ads', values: [0, 5] },
      { nodeId: 'distribution', values: [65, 75] }
    ],
    constraints: [
      {
        type: 'budget_sum',
        nodeIds: ['ads', 'distribution'],
        weights: { ads: 1, distribution: 0.5 },
        unit: '₹ Cr',
        max: 37.5,
        label: 'Combined ₹ Cr cost cap'
      }
    ]
  });
  assert.equal(unlikeConverted.ok, true);
  assert.equal(unlikeConverted.feasible, true);
  // (0, 65)=32.5 ok, (0, 75)=37.5 ok, (5, 65)=37.5 ok, (5, 75)=42.5 fail
  assert.equal(unlikeConverted.counts.feasible, 3);
  assert.equal(unlikeConverted.counts.constraintFailed, 1);
  assert.deepEqual(unlikeConverted.best.decisionValues, { ads: 0, distribution: 75 });

  // Equality and <= variable bounds with tolerance
  const eqRes = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [
      { nodeId: 'ads', values: [0, 5, 10] },
      { nodeId: 'distribution', values: [65, 75] }
    ],
    constraints: [
      { type: 'variable_bound', nodeId: 'revenue', op: '==', value: 99.5 + 5e-10 }
    ]
  });
  assert.equal(eqRes.ok, true);
  assert.equal(eqRes.counts.feasible, 1);
  assert.deepEqual(eqRes.best.decisionValues, { ads: 0, distribution: 75 });
});

test('cancellation mid-sweep returns cleanly without throwing and reports progress', () => {
  const model = Store.createSeedModelV1();
  const progressEvents = [];

  const cancelled = Optimizer.optimizeInterventions(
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
      shouldCancel: () => progressEvents.length >= 2,
      onProgress: (info) => progressEvents.push(info)
    }
  );

  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.evaluatedCount, 2);
  assert.equal(cancelled.totalCombinations, 6);
  assert.equal(progressEvents.length, 2);
  assert.equal(progressEvents[0].evaluated, 1);
  assert.equal(progressEvents[1].evaluated, 2);
});

test('versioned non-layout fingerprint invalidates on numerical/config changes and stays invariant on layout/timestamp/receipt edits', () => {
  const model = Store.createSeedModelV1();
  const config = {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    fixedOverrides: { season: 1 },
    decisionVariables: [
      { nodeId: 'ads', values: [0, 5, 10] },
      { nodeId: 'distribution', values: [65, 75] }
    ],
    constraints: [{ type: 'variable_bound', nodeId: 'revenue', op: '>=', value: 104 }]
  };

  const result = Optimizer.optimizeInterventions(model, config);
  const fp0 = result.fingerprint;
  assert.equal(fp0, Optimizer.computeOptimizerFingerprint(model, config));
  assert.equal(Optimizer.isResultStale(model, config, result), false);

  // Non-semantic mutations MUST NOT change fingerprint
  const moved = Engine.clone(model);
  Store.setNodePosition(moved, 'ads', 333, 444);
  moved.layout.viewport = { zoom: 1.4, panX: 120, panY: -80 };
  moved.meta.updatedAt = '2026-12-27T04:00:00Z';
  moved.provenance.updatedAt = '2026-12-27T04:00:00Z';
  moved.edges.find(e => e.id === 'e3').empiricalReceipt = { method: 'ols', estimate: 0.8 };
  assert.equal(Optimizer.computeOptimizerFingerprint(moved, config), fp0);
  assert.equal(Optimizer.isResultStale(moved, config, result), false);

  // Coefficient change MUST invalidate
  const coefChanged = Engine.clone(model);
  coefChanged.edges.find(e => e.id === 'e3').coefficient = 0.9;
  assert.notEqual(Optimizer.computeOptimizerFingerprint(coefChanged, config), fp0);
  assert.equal(Optimizer.isResultStale(coefChanged, config, result), true);

  // Log scale change MUST invalidate
  const scaleChanged = Engine.clone(model);
  scaleChanged.edges.find(e => e.id === 'e2').scale = 10;
  assert.notEqual(Optimizer.computeOptimizerFingerprint(scaleChanged, config), fp0);

  // Node base change MUST invalidate
  const baseChanged = Engine.clone(model);
  baseChanged.nodes.find(n => n.id === 'revenue').base = 98;
  assert.notEqual(Optimizer.computeOptimizerFingerprint(baseChanged, config), fp0);

  // Fixed override change MUST invalidate
  const overrideChanged = { ...config, fixedOverrides: { season: 2 } };
  assert.notEqual(Optimizer.computeOptimizerFingerprint(model, overrideChanged), fp0);

  // Constraint change MUST invalidate
  const constraintChanged = {
    ...config,
    constraints: [{ type: 'variable_bound', nodeId: 'revenue', op: '>=', value: 105 }]
  };
  assert.notEqual(Optimizer.computeOptimizerFingerprint(model, constraintChanged), fp0);
});

test('buildScenarioFromRecommendation creates valid canonical v1 scenario without mutating model', () => {
  const model = Store.createSeedModelV1();
  const before = JSON.stringify(model);

  const res = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    fixedOverrides: { season: 2 },
    decisionVariables: [
      { nodeId: 'ads', values: [0, 5, 10] },
      { nodeId: 'distribution', values: [65, 75] }
    ],
    constraints: [{ type: 'variable_bound', nodeId: 'revenue', op: '>=', value: 108 }]
  });

  const scenario = Optimizer.buildScenarioFromRecommendation(model, res, 'Optimal Plan');
  assert.equal(JSON.stringify(model), before, 'Original model must remain untouched');

  assert.equal(scenario.name, 'Optimal Plan');
  assert.equal(scenario.isReference, false);
  assert.ok(typeof scenario.id === 'string' && scenario.id.length > 0);
  assert.deepEqual(scenario.overrides, {
    season: { mode: 'do', value: 2 },
    ads: { mode: 'do', value: 5 },
    distribution: { mode: 'do', value: 75 }
  });

  // Appending to a cloned model passes full canonical Schema & WorkspaceStore validation
  const cloned = Engine.clone(model);
  cloned.scenarios.push(scenario);
  const schemaRes = Schema.validate(cloned);
  assert.equal(schemaRes.ok, true, JSON.stringify(schemaRes.errors));
  const storeRes = Store.validateAllScenarios(cloned);
  assert.equal(storeRes.ok, true, storeRes.summaryMessage);
  assertClose(storeRes.evaluationsByScenarioId[scenario.id].profit, res.best.objectiveValue, 1e-12);
  assertClose(storeRes.evaluationsByScenarioId[scenario.id].revenue, res.best.values.revenue, 1e-12);

  // Collision avoidance when building another scenario with same name
  const scenario2 = Optimizer.buildScenarioFromRecommendation(cloned, res, 'Optimal Plan');
  assert.notEqual(scenario2.id, scenario.id);
});

test('handles cyclic models, prototype pollution keys, all-domain-invalid infeasible sweeps, and near-ties within tolerance', () => {
  const cyclic = Store.createSeedModelV1();
  cyclic.edges.push({
    id: 'e_cycle',
    from: 'profit',
    to: 'ads',
    transform: 'linear',
    coefficient: 0.1,
    bounds: null,
    note: '',
    provenance: Store.normalizeProvenance(),
    empiricalReceipt: null,
    assumptionSnapshot: null
  });
  const cycRes = Optimizer.optimizeInterventions(cyclic, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }]
  });
  assert.equal(cycRes.ok, false);
  assert.equal(cycRes.code, 'INVALID_MODEL');
  assert.match(cycRes.error, /cycle/i);

  const model = Store.createSeedModelV1();

  // Prototype pollution key in fixedOverrides rejected
  const pollutedFixed = JSON.parse('{"__proto__":{"polluted":true},"season":2}');
  const protoRes = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    fixedOverrides: pollutedFixed,
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }]
  });
  assert.equal(protoRes.ok, false);
  assert.equal(protoRes.code, 'INVALID_FIXED_OVERRIDE_KEY');

  // All grid points fail log domain -> infeasible with domainInvalid === total
  const allDomainInvalid = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [-10, -5] }]
  });
  assert.equal(allDomainInvalid.ok, true);
  assert.equal(allDomainInvalid.feasible, false);
  assert.equal(allDomainInvalid.status, 'infeasible');
  assert.equal(allDomainInvalid.best, null);
  assert.deepEqual(allDomainInvalid.counts, {
    total: 2,
    evaluated: 2,
    feasible: 0,
    constraintFailed: 0,
    domainInvalid: 2
  });
  assert.match(allDomainInvalid.reason, /domain/i);

  // Near-ties within tolerance are grouped together in canonical order; values outside tolerance are excluded
  const nearTieModel = Schema.migrateToV1({
    nodes: [
      { id: 'x', name: 'Lever X', role: 'intervention', unit: 'units', base: 0, x: 50, y: 50 },
      { id: 'y', name: 'Target Y', role: 'objective', unit: 'units', base: 10, x: 250, y: 50 }
    ],
    edges: [
      { id: 'ex', from: 'x', to: 'y', transform: 'linear', coefficient: 1 }
    ],
    scenarios: [{ id: 'reference', name: 'Reference', values: {} }]
  }).model;

  const nearTieRes = Optimizer.optimizeInterventions(nearTieModel, {
    objectiveNodeId: 'y',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'x', values: [0, 1, 1 + 5e-10] }],
    tolerance: 1e-9
  });
  assert.equal(nearTieRes.ok, true);
  assert.equal(nearTieRes.tieCount, 2);
  assert.deepEqual(
    nearTieRes.ties.map(t => t.decisionValues.x),
    [1, 1 + 5e-10]
  );
  assert.equal(nearTieRes.best.decisionValues.x, 1);

  // budget_sum with both min and max bounds and variable_bound with <=
  const boundedRes = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [
      { nodeId: 'ads', values: [0, 5, 10] },
      { nodeId: 'distribution', values: [65, 75] }
    ],
    constraints: [
      { type: 'budget_sum', nodeIds: ['ads'], min: 5, max: 5 },
      { type: 'variable_bound', nodeId: 'revenue', op: '<=', value: 103 }
    ]
  });
  assert.equal(boundedRes.ok, true);
  assert.equal(boundedRes.counts.feasible, 1);
  assert.deepEqual(boundedRes.best.decisionValues, { ads: 5, distribution: 65 });
});

test('browser UMD bundle exports CausalOptimizer and delegates to CausalDataset.sha256Hex when present', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');

  const context = vm.createContext({ hostSha256: Optimizer.sha256Hex });
  vm.runInContext('this.globalThis = this;', context);

  for (const file of ['engine.js', 'schema.js', 'workspace-store.js', 'optimizer.js']) {
    const code = fs.readFileSync(path.join(__dirname, file), 'utf8');
    vm.runInContext(code, context, { filename: file });
  }

  const out = vm.runInContext(`
    const seed = CausalWorkspaceStore.createSeedModelV1();
    const res = CausalOptimizer.optimizeInterventions(seed, {
      objectiveNodeId: 'profit',
      direction: 'maximize',
      decisionVariables: [
        { nodeId: 'ads', values: [0, 5, 10] },
        { nodeId: 'distribution', values: [65, 75] }
      ]
    });
    const fpBefore = CausalOptimizer.computeOptimizerFingerprint(seed, {
      objectiveNodeId: 'profit',
      direction: 'maximize',
      decisionVariables: [{ nodeId: 'ads', values: [0, 5, 10] }]
    });
    let delegated = false;
    globalThis.CausalDataset = {
      sha256Hex(str) {
        delegated = true;
        return hostSha256(str);
      }
    };
    const fpAfter = CausalOptimizer.computeOptimizerFingerprint(seed, {
      objectiveNodeId: 'profit',
      direction: 'maximize',
      decisionVariables: [{ nodeId: 'ads', values: [0, 5, 10] }]
    });
    ({ ok: res.ok, profit: res.best.objectiveValue, revenue: res.best.values.revenue, delegated, fpBefore, fpAfter });
  `, context);

  assert.equal(out.ok, true);
  assertClose(out.profit, 39.8, 1e-12);
  assertClose(out.revenue, 99.5, 1e-12);
  assert.equal(out.delegated, true);
  assert.match(out.fpAfter, /^[0-9a-f]{64}$/);
  assert.equal(out.fpBefore, out.fpAfter);
});

test('Phase 8E optimizer.js validation guards: range/step, duplicate/unknown vars, budget_sum weights/bounds, and invalid model/config', () => {
  const model = Store.createSeedModelV1();

  // Invalid models & unknown reference scenario
  assert.equal(Optimizer.optimizeInterventions(null, {}).ok, false);
  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    referenceScenarioId: 'missing_ref',
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }]
  }).code, 'UNKNOWN_REFERENCE_SCENARIO');

  // Grid spec validation errors: ambiguous, missing, empty, non-finite, invalid range/step, duplicate, unknown, role, cap
  const badGrids = [
    { spec: { nodeId: 'ads', values: [0, 1], min: 0, max: 1, step: 1 }, code: 'AMBIGUOUS_GRID_SPEC' },
    { spec: { nodeId: 'ads' }, code: 'INVALID_GRID_SPEC' },
    { spec: { nodeId: 'ads', values: [] }, code: 'EMPTY_CANDIDATE_VALUES' },
    { spec: { nodeId: 'ads', values: [0, NaN] }, code: 'INVALID_CANDIDATE_VALUE' },
    { spec: { nodeId: 'ads', min: 10, max: 2, step: 1 }, code: 'INVALID_RANGE' },
    { spec: { nodeId: 'ads', min: NaN, max: 2, step: 1 }, code: 'INVALID_RANGE' },
    { spec: { nodeId: 'ads', min: 0, max: 5, step: 0 }, code: 'INVALID_STEP' },
    { spec: { nodeId: 'ads', min: 5, max: 5, step: -1 }, code: 'INVALID_STEP' },
    { spec: { nodeId: 'missing_var', values: [0, 1] }, code: 'UNKNOWN_NODE' },
    { spec: { nodeId: 'season', values: [0, 1] }, code: 'INVALID_DECISION_ROLE' },
    { spec: { nodeId: 'revenue', values: [0, 1] }, code: 'INVALID_DECISION_ROLE' }
  ];
  for (const tc of badGrids) {
    const res = Optimizer.optimizeInterventions(model, {
      objectiveNodeId: 'profit',
      direction: 'maximize',
      decisionVariables: [tc.spec]
    });
    assert.equal(res.ok, false, `Expected ${tc.code} for ${JSON.stringify(tc.spec)}`);
    assert.equal(res.code, tc.code);
  }

  // Degenerate single-point range (min === max) and maxCombinations cap
  const singlePt = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', min: 5, max: 5 }]
  });
  assert.equal(singlePt.ok, true);
  assert.equal(singlePt.counts.total, 1);

  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    maxCombinations: 0,
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }]
  }).code, 'INVALID_MAX_COMBINATIONS');

  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }, { nodeId: 'ads', values: [1, 2] }]
  }).code, 'DUPLICATE_DECISION_VARIABLE');

  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: []
  }).code, 'EMPTY_DECISION_VARIABLES');

  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    maxCombinations: 2,
    decisionVariables: [{ nodeId: 'ads', values: [0, 5, 10] }]
  }).code, 'COMBINATION_CAP_EXCEEDED');

  // Constraint validation errors: variable_bound & budget_sum
  const badConstraints = [
    { c: 'not-an-object', code: 'INVALID_CONSTRAINT' },
    { c: { type: 'variable_bound', nodeId: 'nope', op: '>=', value: 0 }, code: 'UNKNOWN_CONSTRAINT_NODE' },
    { c: { type: 'variable_bound', nodeId: 'revenue', op: '!=', value: 0 }, code: 'INVALID_CONSTRAINT_OP' },
    { c: { type: 'variable_bound', nodeId: 'revenue', op: '>=', value: NaN }, code: 'INVALID_CONSTRAINT_VALUE' },
    { c: { type: 'budget_sum', nodeIds: [], max: 10 }, code: 'INVALID_BUDGET_CONSTRAINT' },
    { c: { type: 'budget_sum', nodeIds: ['nope'], max: 10 }, code: 'UNKNOWN_CONSTRAINT_NODE' },
    { c: { type: 'budget_sum', nodeIds: ['ads', 'ads'], max: 10 }, code: 'DUPLICATE_CONSTRAINT_NODE' },
    { c: { type: 'budget_sum', nodeIds: ['ads'] }, code: 'INVALID_BUDGET_CONSTRAINT' },
    { c: { type: 'budget_sum', nodeIds: ['ads'], min: NaN }, code: 'INVALID_CONSTRAINT_VALUE' },
    { c: { type: 'budget_sum', nodeIds: ['ads'], max: Infinity }, code: 'INVALID_CONSTRAINT_VALUE' },
    { c: { type: 'budget_sum', nodeIds: ['ads'], min: 10, max: 5 }, code: 'INVALID_BUDGET_CONSTRAINT' },
    { c: { type: 'budget_sum', nodeIds: ['ads'], unit: '%', max: 10 }, code: 'UNLIKE_UNITS_CONSTRAINT' },
    { c: { type: 'budget_sum', nodeIds: ['ads'], weights: 'bad', max: 10 }, code: 'INVALID_CONSTRAINT_WEIGHTS' },
    { c: { type: 'budget_sum', nodeIds: ['ads'], weights: { ads: 1, extra: 2 }, max: 10 }, code: 'INVALID_CONSTRAINT_WEIGHTS' },
    { c: { type: 'budget_sum', nodeIds: ['ads'], weights: { ads: NaN }, max: 10 }, code: 'INVALID_CONSTRAINT_WEIGHTS' }
  ];
  for (const tc of badConstraints) {
    const res = Optimizer.optimizeInterventions(model, {
      objectiveNodeId: 'profit',
      direction: 'maximize',
      decisionVariables: [{ nodeId: 'ads', values: [0, 5] }],
      constraints: [tc.c]
    });
    assert.equal(res.ok, false, `Expected ${tc.code} for constraint ${JSON.stringify(tc.c)}`);
    assert.equal(res.code, tc.code);
  }
  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }],
    constraints: 'not-an-array'
  }).code, 'INVALID_CONSTRAINTS');

  // Range grid with floating step rounding + computeOptimizerFingerprint error guard
  const floatRange = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'minimize',
    decisionVariables: [{ nodeId: 'ads', min: 0.1, max: 0.3, step: 0.1 }]
  });
  assert.equal(floatRange.ok, true);
  assert.equal(floatRange.counts.total, 3);
  assert.throws(() => Optimizer.computeOptimizerFingerprint(null, {}));

  // Invalid config, objective, direction, tolerance, topK, fixedOverrides, unknown constraint type
  assert.equal(Optimizer.optimizeInterventions(model, null).code, 'INVALID_CONFIG');
  assert.equal(Optimizer.optimizeInterventions(model, { objectiveNodeId: 'nope', direction: 'maximize' }).code, 'INVALID_OBJECTIVE');
  assert.equal(Optimizer.optimizeInterventions(model, { objectiveNodeId: 'profit', direction: 'sideways' }).code, 'INVALID_DIRECTION');
  assert.equal(Optimizer.optimizeInterventions(model, { objectiveNodeId: 'profit', direction: 'maximize', tolerance: -1 }).code, 'INVALID_TOLERANCE');
  assert.equal(Optimizer.optimizeInterventions(model, { objectiveNodeId: 'profit', direction: 'maximize', topK: 0 }).code, 'INVALID_TOP_K');
  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }],
    fixedOverrides: 'bad'
  }).code, 'INVALID_FIXED_OVERRIDES');
  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }],
    fixedOverrides: { nope: 1 }
  }).code, 'UNKNOWN_FIXED_OVERRIDE_NODE');
  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }],
    fixedOverrides: { revenue: 100 }
  }).code, 'INVALID_FIXED_OVERRIDE_ROLE');
  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }],
    fixedOverrides: { ads: 5 }
  }).code, 'FIXED_DECISION_OVERLAP');
  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }],
    fixedOverrides: { season: 'bad' }
  }).code, 'INVALID_FIXED_OVERRIDE_VALUE');
  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }],
    constraints: [{ type: 'magic_constraint' }]
  }).code, 'UNKNOWN_CONSTRAINT_TYPE');

  // Mixed infeasible sweep (some domain-invalid, some constraint-failed)
  const mixedInfeas = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [-5, 0] }],
    constraints: [{ type: 'variable_bound', nodeId: 'revenue', op: '>=', value: 9999 }]
  });
  assert.equal(mixedInfeas.ok, true);
  assert.equal(mixedInfeas.feasible, false);
  assert.equal(mixedInfeas.counts.domainInvalid, 1);
  assert.equal(mixedInfeas.counts.constraintFailed, 1);
  assert.match(mixedInfeas.reason, /failed constraints.*invalid domain/);

  // Reference evaluation failure when reference scenario violates log domain
  const badRefModel = Engine.clone(model);
  badRefModel.scenarios[0].overrides.ads = { mode: 'do', value: -10 };
  assert.equal(Optimizer.optimizeInterventions(badRefModel, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }]
  }).code, 'REFERENCE_EVALUATION_FAILED');

  // buildScenarioFromRecommendation & isResultStale guards
  assert.throws(() => Optimizer.buildScenarioFromRecommendation(null, mixedInfeas, 'X'));
  assert.throws(() => Optimizer.buildScenarioFromRecommendation(model, mixedInfeas, 'X'));
  assert.equal(Optimizer.isResultStale(model, {}, null), true);
  assert.equal(Optimizer.isResultStale(model, {}, { fingerprint: 123 }), true);

  // Pure-JS internal SHA-256 fallback (no CausalDataset, Unicode/₹/emoji input) matches node:crypto exactly
  const crypto = require('node:crypto');
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const optSrc = fs.readFileSync(path.join(__dirname, 'optimizer.js'), 'utf8');
  const engSrc = fs.readFileSync(path.join(__dirname, 'engine.js'), 'utf8');
  const ctxNoDs = vm.createContext({});
  vm.runInContext('this.globalThis = this;', ctxNoDs);
  vm.runInContext(engSrc, ctxNoDs, { filename: 'engine.js' });
  vm.runInContext(optSrc, ctxNoDs, { filename: 'optimizer.js' });
  const sampleUnicode = '₹ Cr café 🚀 counterfactual-digest';
  const pureHex = vm.runInContext(`CausalOptimizer.sha256Hex(${JSON.stringify(sampleUnicode)})`, ctxNoDs);
  const nodeHex = crypto.createHash('sha256').update(sampleUnicode, 'utf8').digest('hex');
  assert.equal(pureHex, nodeHex);

  // Scientific-notation step rounding & legacy scenario.values reference fallback
  const sciRange = Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', min: 1e-5, max: 3e-5, step: 1e-5 }]
  });
  assert.equal(sciRange.ok, true);
  assert.equal(sciRange.counts.total, 3);

  const legacyRefModel = {
    nodes: [
      { id: 'x', name: 'X', role: 'intervention', unit: 'u', base: 0 },
      { id: 'y', name: 'Y', role: 'objective', unit: 'u', base: 10 }
    ],
    edges: [{ id: 'e1', from: 'x', to: 'y', transform: 'linear', coefficient: 2 }],
    scenarios: [{ id: 'base', name: 'Base', values: { x: 3 } }]
  };
  const legacyRes = Optimizer.optimizeInterventions(legacyRefModel, {
    objectiveNodeId: 'y',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'x', values: [0, 5] }]
  });
  assert.equal(legacyRes.ok, true);
  assertClose(legacyRes.referenceObjectiveValue, 10, 1e-12);

  // Additional utility guards: duplicate node ID in model, non-object node, invalid fixed override inside buildScenarioFromRecommendation, and fallback reference when scenarios omitted
  assert.equal(Optimizer.optimizeInterventions({ nodes: [null], edges: [] }, { objectiveNodeId: 'x', direction: 'maximize', decisionVariables: [] }).code, 'INVALID_MODEL');
  assert.equal(Optimizer.optimizeInterventions({
    nodes: [{ id: 'x', name: 'X', role: 'intervention', unit: 'u', base: 0 }, { id: 'x', name: 'X2', role: 'outcome', unit: 'u', base: 0 }],
    edges: []
  }, { objectiveNodeId: 'x', direction: 'maximize', decisionVariables: [] }).code, 'INVALID_MODEL');

  const noScenModel = {
    nodes: [
      { id: 'x', name: 'X', role: 'intervention', unit: 'u', base: 0 },
      { id: 'y', name: 'Y', role: 'objective', unit: 'u', base: 5 }
    ],
    edges: [{ id: 'e1', from: 'x', to: 'y', transform: 'linear', coefficient: 1 }]
  };
  const noScenRes = Optimizer.optimizeInterventions(noScenModel, {
    objectiveNodeId: 'y',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'x', values: [0, 2] }]
  });
  assert.equal(noScenRes.ok, true);
  assert.equal(noScenRes.referenceScenario.id, 'reference');
  assert.equal(Optimizer.buildScenarioFromRecommendation(noScenModel, noScenRes, 'Plan').isReference, false);
  assert.throws(() => Optimizer.buildScenarioFromRecommendation(noScenModel, { ...noScenRes, fixedOverrides: { x: 'bad' } }, 'Bad'));
  assert.throws(() => Optimizer.buildScenarioFromRecommendation(noScenModel, { ...noScenRes, best: { decisionOverrides: { x: 'bad' } } }, 'Bad'));

  // Reference scenario with prototype key rejected cleanly; huge step span triggers pre-materialization cap; non-finite tolerance rejected
  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    referenceScenarioId: '__proto__',
    decisionVariables: [{ nodeId: 'ads', values: [0, 5] }]
  }).code, 'UNKNOWN_REFERENCE_SCENARIO');
  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', min: 0, max: 1e308, step: 1e-300 }]
  }).code, 'COMBINATION_CAP_EXCEEDED');
  assert.equal(Optimizer.optimizeInterventions(model, {
    objectiveNodeId: 'profit',
    direction: 'maximize',
    decisionVariables: [{ nodeId: 'ads', values: [0, 1] }],
    constraints: [{ type: 'budget_sum', nodeIds: ['ads'], weights: JSON.parse('{"__proto__":{"a":1},"ads":1}'), max: 5 }]
  }).code, 'INVALID_CONSTRAINT_WEIGHTS');
});

