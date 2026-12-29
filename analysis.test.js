'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('./engine.js');
const analysis = require('./analysis.js');

const APPROX_TOL = 1e-12;

function approx(actual, expected, tol = APPROX_TOL, message) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${message ? message + ': ' : ''}expected ${expected}, got ${actual} (diff=${Math.abs(actual - expected)})`
  );
}

test('UMD API exports expected functions and scientific labels', () => {
  assert.equal(typeof analysis.normalizeInterventions, 'function');
  assert.equal(typeof analysis.order, 'function');
  assert.equal(typeof analysis.evaluateDetailed, 'function');
  assert.equal(typeof analysis.explainSignConflict, 'function');
  assert.equal(typeof analysis.sensitivityAnalysis, 'function');
  assert.equal(
    analysis.SENSITIVITY_LABEL,
    'Sensitivity bounds under the structural model (not probabilistic confidence intervals)'
  );
  assert.equal(
    analysis.CONFLICT_QUALIFICATION,
    'Conditional on assumed structural equations and inputs; costs or effects outside this graph are excluded.'
  );
});

test('evaluateDetailed matches engine.evaluate exactly on all 3 seeded scenarios', () => {
  const model = engine.seed();

  for (const scenario of model.scenarios) {
    const engineValues = engine.evaluate(model, scenario.values);
    const detailFromMap = analysis.evaluateDetailed(model, scenario.values);
    const detailFromScenario = analysis.evaluateDetailed(model, scenario);

    assert.deepEqual(detailFromMap.values, engineValues, `Mismatch on ${scenario.id}`);
    assert.deepEqual(detailFromScenario.values, engineValues, `Scenario object mismatch on ${scenario.id}`);
    assert.equal(detailFromMap.schemaVersion, 0);

    // Non-intervened node incoming edge contribution sum equals delta within 1e-12.
    for (const id of detailFromMap.order) {
      if (Object.hasOwn(detailFromMap.intervened, id)) continue;
      const incomingSum = Object.values(detailFromMap.edgeContributions)
        .filter((ec) => ec.to === id)
        .reduce((acc, ec) => acc + ec.contribution, 0);
      approx(
        incomingSum,
        detailFromMap.deltas[id],
        APPROX_TOL,
        `Incoming edge sum mismatch for ${id} in ${scenario.id}`
      );
    }

    // No -0 anywhere in deltas.
    for (const [id, d] of Object.entries(detailFromMap.deltas)) {
      assert.equal(Object.is(d, -0), false, `Found -0 in deltas.${id}`);
    }
  }

  // Spot-check expansion expected values from project baseline.
  const expansion = analysis.evaluateDetailed(model, { ads: 5, distribution: 75 });
  approx(expansion.values.awareness, 56.3093, 1e-4);
  approx(expansion.values.revenue, 104.5474, 1e-4);
  approx(expansion.values.profit, 36.8190, 1e-4);
});

test('order uses deterministic lexicographic tie-breaking', () => {
  const model = {
    nodes: [
      { id: 'c', name: 'C', role: 'context', base: 0 },
      { id: 'a', name: 'A', role: 'intervention', base: 0 },
      { id: 'b', name: 'B', role: 'intervention', base: 0 },
      { id: 'z', name: 'Z', role: 'outcome', base: 0 },
    ],
    edges: [
      { id: 'e1', from: 'c', to: 'z', coefficient: 1, transform: 'linear' },
      { id: 'e2', from: 'a', to: 'z', coefficient: 1, transform: 'linear' },
      { id: 'e3', from: 'b', to: 'z', coefficient: 1, transform: 'linear' },
    ],
  };

  assert.deepEqual(analysis.order(model), ['a', 'b', 'c', 'z']);
});

test('evaluateDetailed exact edge contributions and path decomposition on Campaign', () => {
  const model = engine.seed();
  const detail = analysis.evaluateDetailed(model, { ads: 10 });

  approx(detail.deltas.awareness, 10);
  approx(detail.deltas.revenue, 8);
  approx(detail.deltas.profit, -6.8);

  const revenuePaths = detail.pathsByTarget.revenue;
  assert.equal(revenuePaths.decompositionMode, 'exact');
  assert.equal(revenuePaths.exactSum, true);
  assert.ok(revenuePaths.residual < APPROX_TOL);
  assert.equal(revenuePaths.paths.length, 1);
  assert.equal(revenuePaths.paths[0].pathId, 'ads -> awareness -> revenue');
  approx(revenuePaths.paths[0].contribution, 8);

  const profitPaths = detail.pathsByTarget.profit;
  assert.equal(profitPaths.decompositionMode, 'exact');
  assert.equal(profitPaths.exactSum, true);
  assert.ok(profitPaths.residual < APPROX_TOL);
  assert.equal(profitPaths.paths.length, 2);

  const byId = Object.fromEntries(profitPaths.paths.map((p) => [p.pathId, p]));
  approx(byId['ads -> awareness -> revenue -> profit'].contribution, 3.2);
  approx(byId['ads -> profit'].contribution, -10.0);
  approx(byId['ads -> awareness -> revenue -> profit'].contribution + byId['ads -> profit'].contribution, -6.8);
  approx(profitPaths.rootContributions.ads, -6.8);

  // Direct intervention node mode
  const adsPaths = detail.pathsByTarget.ads;
  assert.equal(adsPaths.decompositionMode, 'direct_intervention');
  assert.equal(adsPaths.exactSum, true);
  approx(adsPaths.rootContributions.ads, 10);
});

test('explainSignConflict proves opposite signs on Campaign from model or precomputed detail', () => {
  const model = engine.seed();
  const fromModel = analysis.explainSignConflict(model, { ads: 10 }, 'revenue', 'profit');
  const detail = analysis.evaluateDetailed(model, { ads: 10 });
  const fromDetail = analysis.explainSignConflict(detail, null, 'revenue', 'profit');

  assert.deepEqual(fromModel, fromDetail);
  assert.equal(fromModel.oppositeSigns, true);
  approx(fromModel.outcomeDelta, 8);
  approx(fromModel.objectiveDelta, -6.8);
  approx(fromModel.positiveSum, 3.2);
  approx(fromModel.negativeSum, -10.0);
  assert.equal(fromModel.objective.positivePaths.length, 1);
  assert.equal(fromModel.objective.negativePaths.length, 1);
  assert.ok(fromModel.equationTerms.length >= 3);
  assert.match(fromModel.summary, /opposite signs/i);
  assert.equal(
    fromModel.qualification,
    'Conditional on assumed structural equations and inputs; costs or effects outside this graph are excluded.'
  );

  // No sign conflict on Distribution push? Actually ads:5, distribution:75 -> revenue +7.5474, profit -1.9810 (still opposite)
  // Test a non-conflict scenario: distribution: 75 only -> revenue +2.5, profit +1.0
  const noConflict = analysis.explainSignConflict(model, { distribution: 75 }, 'revenue', 'profit');
  assert.equal(noConflict.oppositeSigns, false);
  approx(noConflict.outcomeDelta, 2.5);
  approx(noConflict.objectiveDelta, 1.0);
});

test('explicit do(ads = 0) cuts incoming edge and distinguishes context_condition vs causal_intervention', () => {
  const model = engine.seed();
  model.edges.push({
    id: 'e_season_ads',
    from: 'season',
    to: 'ads',
    coefficient: 1,
    transform: 'linear',
  });

  // Without do(ads = 0), season = 2 pushes ads from 0 to 1.
  const withoutOverride = analysis.evaluateDetailed(model, { season: 2 });
  approx(withoutOverride.values.ads, 1);
  assert.equal(withoutOverride.edgeContributions.e_season_ads.blockedByIntervention, false);
  approx(withoutOverride.edgeContributions.e_season_ads.contribution, 1);

  // With explicit do(ads = 0), base-valued override cuts season -> ads.
  const scenario = {
    id: 'blocked',
    name: 'Blocked ads',
    overrides: {
      season: { mode: 'do', value: 2 },
      ads: { mode: 'do', value: 0 },
    },
  };
  const withOverride = analysis.evaluateDetailed(model, scenario);
  approx(withOverride.values.ads, 0);
  approx(withOverride.deltas.ads, 0);
  assert.equal(withOverride.edgeContributions.e_season_ads.blockedByIntervention, true);
  assert.equal(withOverride.edgeContributions.e_season_ads.contribution, 0);
  assert.equal(withOverride.intervened.season.overrideKind, 'context_condition');
  assert.equal(withOverride.intervened.ads.overrideKind, 'causal_intervention');
  assert.equal(withOverride.intervened.ads.rootDelta, 0);
  assert.equal(withOverride.pathsByTarget.ads.decompositionMode, 'direct_intervention');

  // Revenue only receives season -> revenue (+4), not season -> ads -> ...
  approx(withOverride.deltas.revenue, 4);
  assert.equal(withOverride.pathsByTarget.revenue.paths.length, 1);
  assert.equal(withOverride.pathsByTarget.revenue.paths[0].pathId, 'season -> revenue');
  assert.equal(withOverride.pathsByTarget.revenue.paths[0].overrideKind, 'context_condition');
  // Context condition uses context(...) prefix; causal intervention keeps do(...).
  assert.match(withOverride.pathsByTarget.season.paths[0].formula, /^context\(season = 2\) − 1$/);
  assert.match(withOverride.pathsByTarget.revenue.paths[0].formula, /^context\(season = 2\) − 1;/);
  const campaignDetail = analysis.evaluateDetailed(model, { ads: 10 });
  assert.match(campaignDetail.pathsByTarget.ads.paths[0].formula, /^do\(ads = 10\) − 0$/);
  assert.match(campaignDetail.pathsByTarget.revenue.paths[0].formula, /^do\(ads = 10\) − 0;/);
});

test('nonlinear shared log interaction uses exact Shapley attribution with symmetry and efficiency', () => {
  const model = {
    schemaVersion: 1,
    nodes: [
      { id: 'x1', name: 'Input 1', role: 'intervention', unit: 'units', base: 0 },
      { id: 'x2', name: 'Input 2', role: 'intervention', unit: 'units', base: 0 },
      { id: 'pool', name: 'Combined Pool', role: 'mediator', unit: 'units', base: 0 },
      { id: 'out', name: 'Output', role: 'outcome', unit: 'score', base: 10 },
    ],
    edges: [
      { id: 'e1', from: 'x1', to: 'pool', coefficient: 1, transform: 'linear' },
      { id: 'e2', from: 'x2', to: 'pool', coefficient: 1, transform: 'linear' },
      { id: 'e3', from: 'pool', to: 'out', coefficient: 10, transform: 'log', scale: 5 },
    ],
  };

  const detail = analysis.evaluateDetailed(model, {
    x1: { mode: 'do', value: 5 },
    x2: { mode: 'do', value: 5 },
  });

  const outInfo = detail.pathsByTarget.out;
  const expectedTotal = 10 * Math.log1p(10 / 5);
  assert.equal(outInfo.decompositionMode, 'shapley');
  assert.equal(outInfo.exactSum, true);
  assert.ok(outInfo.residual < APPROX_TOL);
  approx(outInfo.totalDelta, expectedTotal);
  assert.equal(outInfo.paths.length, 0);
  assert.match(outInfo.disclosure, /Shapley/i);

  // Symmetry: equal inputs and coefficients yield identical Shapley attributions.
  approx(outInfo.rootContributions.x1, expectedTotal / 2);
  approx(outInfo.rootContributions.x2, expectedTotal / 2);
  approx(outInfo.rootContributions.x1, outInfo.rootContributions.x2);

  // Efficiency: sum equals total delta.
  approx(outInfo.rootContributions.x1 + outInfo.rootContributions.x2, outInfo.totalDelta);
});

test('sequential fallback engages when interacting roots exceed shapleyMaxRoots', () => {
  const model = {
    schemaVersion: 1,
    nodes: [
      { id: 'x1', name: 'Input 1', role: 'intervention', unit: 'units', base: 0 },
      { id: 'x2', name: 'Input 2', role: 'intervention', unit: 'units', base: 0 },
      { id: 'pool', name: 'Combined Pool', role: 'mediator', unit: 'units', base: 0 },
      { id: 'out', name: 'Output', role: 'outcome', unit: 'score', base: 0 },
    ],
    edges: [
      { id: 'e1', from: 'x1', to: 'pool', coefficient: 1, transform: 'linear' },
      { id: 'e2', from: 'x2', to: 'pool', coefficient: 1, transform: 'linear' },
      { id: 'e3', from: 'pool', to: 'out', coefficient: 10, transform: 'log', scale: 5 },
    ],
  };

  const forward = analysis.evaluateDetailed(
    model,
    { x1: 5, x2: 5 },
    { shapleyMaxRoots: 1, rootOrder: ['x1', 'x2'] }
  );
  const reverse = analysis.evaluateDetailed(
    model,
    { x1: 5, x2: 5 },
    { shapleyMaxRoots: 1, rootOrder: ['x2', 'x1'] }
  );

  const infoF = forward.pathsByTarget.out;
  const infoR = reverse.pathsByTarget.out;
  assert.equal(infoF.decompositionMode, 'sequential');
  assert.equal(infoF.exactSum, true);
  assert.match(infoF.disclosure, /order-dependent/i);

  // First root gets the larger concave increment ln(2); second gets ln(3) - ln(2).
  approx(infoF.rootContributions.x1, 10 * Math.log(2));
  approx(infoF.rootContributions.x2, 10 * (Math.log(3) - Math.log(2)));
  approx(infoR.rootContributions.x2, 10 * Math.log(2));
  approx(infoR.rootContributions.x1, 10 * (Math.log(3) - Math.log(2)));
});

test('single active root merging through multiple paths before a log edge preserves exact total', () => {
  const model = {
    schemaVersion: 1,
    nodes: [
      { id: 'r', name: 'Root', role: 'intervention', unit: 'u', base: 0 },
      { id: 'a', name: 'Branch A', role: 'mediator', unit: 'u', base: 0 },
      { id: 'b', name: 'Branch B', role: 'mediator', unit: 'u', base: 0 },
      { id: 'm', name: 'Merge', role: 'mediator', unit: 'u', base: 0 },
      { id: 'out', name: 'Out', role: 'outcome', unit: 'u', base: 0 },
    ],
    edges: [
      { id: 'e1', from: 'r', to: 'a', coefficient: 2, transform: 'linear' },
      { id: 'e2', from: 'r', to: 'b', coefficient: 3, transform: 'linear' },
      { id: 'e3', from: 'a', to: 'm', coefficient: 1, transform: 'linear' },
      { id: 'e4', from: 'b', to: 'm', coefficient: 1, transform: 'linear' },
      { id: 'e5', from: 'm', to: 'out', coefficient: 4, transform: 'log', scale: 5 },
    ],
  };

  const detail = analysis.evaluateDetailed(model, { r: 1 });
  const info = detail.pathsByTarget.out;
  const expected = 4 * Math.log1p(5 / 5);
  assert.equal(info.decompositionMode, 'exact');
  assert.equal(info.exactSum, true);
  approx(info.totalDelta, expected);
  approx(info.rootContributions.r, expected);
  assert.match(info.disclosure, /merged/i);
});

test('schemaVersion 1 strictly requires positive finite scale on log edges and validates domain', () => {
  const missingScale = {
    schemaVersion: 1,
    nodes: [
      { id: 'ads', name: 'Advertising', role: 'intervention', unit: '₹ Cr', base: 0 },
      { id: 'aw', name: 'Awareness', role: 'outcome', unit: 'index', base: 50 },
    ],
    edges: [{ id: 'e1', from: 'ads', to: 'aw', coefficient: 10, transform: 'log' }],
  };
  assert.throws(() => analysis.evaluateDetailed(missingScale, { ads: 5 }), /requires a positive finite scale/i);

  const zeroScale = {
    ...missingScale,
    edges: [{ id: 'e1', from: 'ads', to: 'aw', coefficient: 10, transform: 'log', scale: 0 }],
  };
  assert.throws(() => analysis.evaluateDetailed(zeroScale, { ads: 5 }), /positive finite/i);

  const negScale = {
    ...missingScale,
    edges: [{ id: 'e1', from: 'ads', to: 'aw', coefficient: 10, transform: 'log', scale: -3 }],
  };
  assert.throws(() => analysis.evaluateDetailed(negScale, { ads: 5 }), /positive finite/i);

  // Valid custom scale: 10
  const customScale = {
    ...missingScale,
    edges: [{ id: 'e1', from: 'ads', to: 'aw', coefficient: 10, transform: 'log', scale: 10 }],
  };
  const ok = analysis.evaluateDetailed(customScale, { ads: 10 });
  approx(ok.values.aw, 50 + 10 * Math.log1p(10 / 10));

  // Domain error names source, target, and unit
  assert.throws(
    () => analysis.evaluateDetailed(customScale, { ads: -10 }),
    /Advertising -> Awareness.*₹ Cr/
  );
  assert.throws(
    () => analysis.evaluateDetailed(customScale, { ads: -12 }),
    /Advertising -> Awareness.*₹ Cr/
  );
});

test('validation rejects cycles, duplicate IDs, unknown nodes, non-overridable roles, and bad specs', () => {
  const cycleModel = {
    nodes: [
      { id: 'a', name: 'A', role: 'intervention', base: 0 },
      { id: 'b', name: 'B', role: 'mediator', base: 0 },
    ],
    edges: [
      { id: 'e1', from: 'a', to: 'b', coefficient: 1, transform: 'linear' },
      { id: 'e2', from: 'b', to: 'a', coefficient: 1, transform: 'linear' },
    ],
  };
  assert.throws(() => analysis.evaluateDetailed(cycleModel, {}), /cycle/i);

  const dupNodeModel = {
    nodes: [
      { id: 'a', name: 'A', role: 'intervention', base: 0 },
      { id: 'a', name: 'A2', role: 'outcome', base: 0 },
    ],
    edges: [],
  };
  assert.throws(() => analysis.evaluateDetailed(dupNodeModel, {}), /Duplicate variable ID/i);

  const seed = engine.seed();
  assert.throws(() => analysis.evaluateDetailed(seed, { unknown: 1 }), /Unknown intervention/i);
  assert.throws(() => analysis.evaluateDetailed(seed, { revenue: 100 }), /intervention and context/i);
  assert.throws(() => analysis.evaluateDetailed(seed, { ads: { mode: 'set', value: 5 } }), /Unsupported override mode/i);
  assert.throws(() => analysis.evaluateDetailed(seed, { ads: NaN }), /Invalid intervention value/i);
});

test('sensitivityAnalysis sorts tornado by swing, flags crossesZero, handles delta mode and domain errors', () => {
  const model = engine.seed();
  const originalSnapshot = JSON.stringify(model);

  const result = analysis.sensitivityAnalysis(model, { ads: 10 }, 'profit', {
    mode: 'delta_from_reference',
    referenceInterventions: {},
    steps: 5,
    targets: [
      { kind: 'edge_coefficient', id: 'e5', range: [0.2, 1.8] }, // revenue delta is +8 -> profit swings from -8.4 to +4.4 (crossesZero!)
      { kind: 'edge_coefficient', id: 'e6', range: [-1.2, -0.8] }, // ads delta is +10 -> profit swings from -8.8 to -4.8 (swing 4)
      { kind: 'edge_scale', id: 'e2', range: [-2, 10] }, // invalid at -2 -> contained without crashing
      { kind: 'edge_scale', id: 'e3', range: [1, 5] }, // linear edge -> invalid without crashing
      { kind: 'node_base', id: 'ads', range: [0, 20] }, // delta from ref shifts diff from 10 to -10 (invalid diff <= -5 on e2)
    ],
  });

  // Model must remain unmutated.
  assert.equal(JSON.stringify(model), originalSnapshot);

  assert.equal(
    result.label,
    'Sensitivity bounds under the structural model (not probabilistic confidence intervals)'
  );
  assert.equal(result.mode, 'delta_from_reference');
  assert.equal(result.steps, 5);
  approx(result.baselineOutput, -6.8);
  assert.equal(result.invalidCount, 3);

  // Valid entries come first, sorted descending by swing.
  assert.equal(result.entries[0].valid, true);
  assert.equal(result.entries[0].id, 'e5');
  approx(result.entries[0].low, -8.4);
  approx(result.entries[0].high, 4.4);
  approx(result.entries[0].swing, 12.8);
  assert.equal(result.entries[0].crossesZero, true);
  assert.equal(result.entries[0].samples.length, 5);

  assert.equal(result.entries[1].valid, true);
  assert.equal(result.entries[1].id, 'e6');
  approx(result.entries[1].low, -8.8);
  approx(result.entries[1].high, -4.8);
  approx(result.entries[1].swing, 4.0);
  assert.equal(result.entries[1].crossesZero, false);

  // Invalid entries are reported cleanly after valid entries.
  const invalidEntries = result.entries.filter((e) => !e.valid);
  assert.equal(invalidEntries.length, 3);
  for (const inv of invalidEntries) {
    assert.ok(typeof inv.error === 'string' && inv.error.length > 0);
  }
});

test('sensitivityAnalysis auto-discovers bounds on edges and nodes when options.targets is omitted', () => {
  const model = engine.seed();
  model.edges.find((e) => e.id === 'e5').bounds = [0.3, 0.5];
  model.edges.find((e) => e.id === 'e6').bounds = [-1.5, -0.5];
  model.nodes.find((n) => n.id === 'revenue').bounds = [90, 110];

  const absRes = analysis.sensitivityAnalysis(model, { ads: 10 }, 'profit');
  assert.equal(absRes.mode, 'absolute');
  assert.equal(absRes.steps, 2);
  assert.equal(absRes.entries.length, 3);
  assert.equal(absRes.invalidCount, 0);
  // e6: ads delta is +10, range [-1.5, -0.5] -> profit swings by 10.0.
  assert.equal(absRes.entries[0].id, 'e6');
  approx(absRes.entries[0].swing, 10.0);
  // e5: revenue delta is +8, range [0.3, 0.5] -> profit swings by 1.6.
  assert.equal(absRes.entries[1].id, 'e5');
  approx(absRes.entries[1].swing, 1.6);
  // revenue.base shifts revenue and its own base together -> revenue delta stays +8 -> profit swing is 0.
  assert.equal(absRes.entries[2].id, 'revenue');
  approx(absRes.entries[2].swing, 0);
  assert.equal(
    absRes.label,
    'Sensitivity bounds under the structural model (not probabilistic confidence intervals)'
  );
});

test('sensitivityAnalysis accepts canonical { min, max } bounds objects and rejects partial null bounds', () => {
  const model = engine.seed();
  model.edges.find((e) => e.id === 'e5').bounds = { min: 0.3, max: 0.5 };
  model.edges.find((e) => e.id === 'e6').bounds = { min: null, max: -0.5 }; // incomplete -> ignored by auto-discovery
  model.nodes.find((n) => n.id === 'revenue').bounds = { min: 90, max: 110 };

  const autoRes = analysis.sensitivityAnalysis(model, { ads: 10 }, 'profit');
  assert.equal(autoRes.entries.length, 2);
  assert.equal(autoRes.invalidCount, 0);
  assert.equal(autoRes.entries[0].id, 'e5');
  assert.deepEqual(autoRes.entries[0].range, [0.3, 0.5]);
  approx(autoRes.entries[0].swing, 1.6);
  assert.equal(autoRes.entries[1].id, 'revenue');
  assert.deepEqual(autoRes.entries[1].range, [90, 110]);

  const explicitRes = analysis.sensitivityAnalysis(model, { ads: 10 }, 'profit', {
    targets: [
      { kind: 'edge_coefficient', id: 'e6', range: { min: -1.5, max: -0.5 } },
      { kind: 'edge_coefficient', id: 'e5', range: { min: 0.3, max: null } },
      { kind: 'edge_coefficient', id: 'e3', range: { min: 1.0, max: 0.2 } },
    ],
  });
  assert.equal(explicitRes.entries[0].valid, true);
  assert.equal(explicitRes.entries[0].id, 'e6');
  approx(explicitRes.entries[0].swing, 10.0);
  assert.equal(explicitRes.invalidCount, 2);
  assert.equal(explicitRes.entries[1].valid, false);
  assert.equal(explicitRes.entries[2].valid, false);
});

test('cross-module smoke test: schema.js + causal-graph.js + analysis.js on canonical v1 model', () => {
  const CausalSchema = require('./schema.js');
  const CausalGraph = require('./causal-graph.js');

  const migrated = CausalSchema.migrateToV1(engine.seed(), { now: '2026-12-26T00:00:00Z' });
  const m = migrated.model;

  // Add an unobserved confounder (observed: false) influencing both ads and revenue.
  m.nodes.push({
    id: 'demand_shock',
    name: 'Unobserved demand shock',
    role: 'context',
    unit: 'index',
    base: 0,
    observed: false,
    bounds: null,
    note: 'Latent market factor omitted from measurement.',
    provenance: {
      sourceType: 'assumption',
      citation: '',
      strength: 'low',
      rationale: 'Represented explicitly to flag unobserved confounding.',
      updatedAt: '2026-12-26T00:00:00Z',
    },
  });
  m.layout.positions.demand_shock = { x: 360, y: 40 };

  const provLit = {
    sourceType: 'literature',
    citation: 'Internal benchmark memo 2026',
    strength: 'medium',
    rationale: 'Illustrative provenance entry for cross-module check.',
    updatedAt: '2026-12-26T00:00:00Z',
  };
  m.edges.push(
    {
      id: 'e_conf_ads',
      from: 'demand_shock',
      to: 'ads',
      transform: 'linear',
      coefficient: 1,
      bounds: null,
      note: 'Latent shock to spend.',
      provenance: provLit,
      empiricalReceipt: null,
      assumptionSnapshot: null,
    },
    {
      id: 'e_conf_rev',
      from: 'demand_shock',
      to: 'revenue',
      transform: 'linear',
      coefficient: 2,
      bounds: null,
      note: 'Latent shock to demand.',
      provenance: provLit,
      empiricalReceipt: null,
      assumptionSnapshot: null,
    }
  );

  // Set canonical { min, max } bounds on an edge and a node.
  m.edges.find((e) => e.id === 'e5').bounds = { min: 0.3, max: 0.5 };
  m.nodes.find((n) => n.id === 'revenue').bounds = { min: 90, max: 110 };

  const validation = CausalSchema.validate(m);
  assert.equal(validation.ok, true, JSON.stringify(validation.errors));

  const backdoor = CausalGraph.analyzeBackdoor(m, 'ads', 'revenue');
  assert.equal(backdoor.identifiable, false);

  const review = CausalGraph.reviewModel(m);
  assert.ok(review && review.summary && Array.isArray(review.diagnostics));

  const campaignScenario = m.scenarios.find((s) => s.id === 'campaign');
  const detail = analysis.evaluateDetailed(m, campaignScenario);
  assert.equal(detail.schemaVersion, 1);
  assert.equal(detail.edgeContributions.e_conf_ads.blockedByIntervention, true);
  approx(detail.values.awareness, 60);
  approx(detail.values.revenue, 105);
  approx(detail.values.profit, 32);

  // Auto-discovers canonical { min, max } bounds on e5 and revenue.
  const sens = analysis.sensitivityAnalysis(m, campaignScenario, 'profit');
  assert.equal(sens.entries.length, 2);
  assert.equal(sens.invalidCount, 0);
  assert.equal(sens.entries[0].id, 'e5');
  assert.deepEqual(sens.entries[0].range, [0.3, 0.5]);
  approx(sens.entries[0].swing, 1.6);
  assert.equal(sens.entries[1].id, 'revenue');
  assert.deepEqual(sens.entries[1].range, [90, 110]);
  assert.equal(sens.label, analysis.SENSITIVITY_LABEL);
});
