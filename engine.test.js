'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { evaluate, order, seed } = require('./engine.js');

function assertClose(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `Expected ${actual} to be close to ${expected}`);
}

test('the reference scenario preserves all seeded baseline values', () => {
  const model = seed();
  const reference = model.scenarios.find(({ id }) => id === 'reference');

  assert.deepEqual(evaluate(model, reference.values), {
    season: 1,
    ads: 0,
    distribution: 65,
    awareness: 50,
    revenue: 97,
    profit: 38.8,
  });
});

test('the campaign lifts awareness and revenue while reducing net contribution', () => {
  const model = seed();
  const campaign = model.scenarios.find(({ id }) => id === 'campaign');

  assert.deepEqual(evaluate(model, campaign.values), {
    season: 1,
    ads: 10,
    distribution: 65,
    awareness: 60,
    revenue: 105,
    profit: 32,
  });
});

test('context, spend, and distribution changes propagate in graph order', () => {
  const model = seed();
  model.nodes.reverse();
  model.edges.reverse();
  const ordered = order(model);

  for (const { from, to } of model.edges) {
    assert.ok(ordered.indexOf(from) < ordered.indexOf(to), `${from} must precede ${to}`);
  }

  const { awareness, revenue, profit } = evaluate(model, { season: 2, ads: 10, distribution: 75 });
  assertClose(awareness, 60);
  assertClose(revenue, 111.5);
  assertClose(profit, 34.6);
});

test('setting an intervention directly cuts its incoming relationship and propagates to descendants', () => {
  const model = seed();
  model.edges.push({ id: 'season-ads', from: 'season', to: 'ads', coefficient: 3, transform: 'linear' });

  assert.equal(evaluate(model, { season: 2 }).ads, 3);

  const fixedSpend = evaluate(model, { season: 2, ads: 10 });
  assert.equal(fixedSpend.ads, 10);
  assertClose(fixedSpend.awareness, 60);
  assertClose(fixedSpend.revenue, 109);
  assertClose(fixedSpend.profit, 33.6);

  const zeroSpend = evaluate(model, { season: 2, ads: 0 });
  assert.equal(zeroSpend.ads, 0);
  assertClose(zeroSpend.awareness, 50);
  assertClose(zeroSpend.revenue, 101);
  assertClose(zeroSpend.profit, 40.4);
});

test('mediators, outcomes, and objectives cannot be set directly', () => {
  for (const id of ['awareness', 'revenue', 'profit']) {
    assert.throws(() => evaluate(seed(), { [id]: 100 }), /Only intervention and context variables/);
  }
});

test('graph validation rejects self-loops and indirect cycles', () => {
  const selfLoop = seed();
  selfLoop.edges.push({ from: 'ads', to: 'ads' });
  assert.throws(() => order(selfLoop), /cycle/);

  const indirectCycle = seed();
  indirectCycle.edges.push({ from: 'profit', to: 'ads' });
  assert.throws(() => evaluate(indirectCycle, { ads: 10 }), /cycle/);
});

test('graph validation rejects duplicate node IDs and missing relationship endpoints', () => {
  const duplicate = seed();
  duplicate.nodes.push({ ...duplicate.nodes[0] });
  assert.throws(() => order(duplicate), /Duplicate variable ID/);

  for (const endpoint of ['from', 'to']) {
    const model = seed();
    model.edges[0][endpoint] = 'missing';
    assert.throws(() => evaluate(model), /missing variable/);
  }
});

test('reference values, interventions, and coefficients must be finite numbers', () => {
  for (const invalid of [NaN, Infinity, -Infinity, '10']) {
    const invalidBase = seed();
    invalidBase.nodes.find(({ id }) => id === 'ads').base = invalid;
    assert.throws(() => evaluate(invalidBase, { ads: 10 }), /Invalid reference value/);

    assert.throws(() => evaluate(seed(), { ads: invalid }), /Invalid intervention value/);

    const invalidCoefficient = seed();
    invalidCoefficient.edges.find(({ id }) => id === 'e3').coefficient = invalid;
    assert.throws(() => evaluate(invalidCoefficient), /Invalid relationship coefficient/);
  }
});

test('finite inputs that overflow a modeled result are rejected', () => {
  const model = seed();
  model.edges.find(({ id }) => id === 'e1').coefficient = Number.MAX_VALUE;

  assert.throws(() => evaluate(model, { season: 3 }), /Non-finite model result/);
});

test('zero and negative edge coefficients affect the modeled outcome', () => {
  const model = seed();
  const awarenessToRevenue = model.edges.find(({ id }) => id === 'e3');

  awarenessToRevenue.coefficient = 0;
  const zeroEffect = evaluate(model, { ads: 10 });
  assertClose(zeroEffect.revenue, 97);
  assertClose(zeroEffect.profit, 28.8);

  awarenessToRevenue.coefficient = -0.5;
  const negativeEffect = evaluate(model, { ads: 10 });
  assertClose(negativeEffect.revenue, 92);
  assertClose(negativeEffect.profit, 26.8);
});

test('the log response domain is determined by the change from the source baseline', () => {
  const model = seed();
  model.nodes.find(({ id }) => id === 'ads').base = 10;

  for (const spend of [4, 5]) {
    assert.throws(() => evaluate(model, { ads: spend }), /Log response requires a change greater than/);
  }

  const { awareness } = evaluate(model, { ads: 7.5 });
  assertClose(awareness, 50 + 10 * Math.log(0.5) / Math.log(3));
});

test('unknown override IDs and response functions are rejected', () => {
  const model = seed();
  assert.throws(() => evaluate(model, { absent: 10 }), /Unknown intervention/);
  model.edges[1].transform = 'unknown';
  assert.throws(() => evaluate(model, {}), /Unknown response/);
});
test('invalid coefficients are rejected even for directly intervened targets', () => {
  const model = seed();
  model.edges.push({ id:'bad', from:'season', to:'ads', coefficient:NaN, transform:'linear' });
  assert.throws(() => evaluate(model,{ads: 10}), /Invalid relationship coefficient/);
});

test('non-default log scale matches formula and CausalAnalysis.evaluateDetailed', () => {
  const Analysis = require('./analysis.js');
  for (const scale of [10, 2]) {
    const model = seed();
    const e2 = model.edges.find(({ id }) => id === 'e2');
    e2.scale = scale;
    const interventions = { ads: scale === 10 ? 7 : 3, distribution: 70 };
    const engineResult = evaluate(model, interventions);
    const analysisResult = Analysis.evaluateDetailed(model, interventions);
    const expectedAwareness = 50 + e2.coefficient * Math.log1p((interventions.ads - 0) / scale);
    assertClose(engineResult.awareness, expectedAwareness);
    assertClose(engineResult.awareness, analysisResult.values.awareness);
    assertClose(engineResult.revenue, analysisResult.values.revenue);
    assertClose(engineResult.profit, analysisResult.values.profit);
  }
});

test('log domain violations report the configured scale using Unicode minus', () => {
  for (const scale of [10, 2]) {
    const model = seed();
    model.nodes.find(({ id }) => id === 'ads').base = 20;
    model.edges.find(({ id }) => id === 'e2').scale = scale;
    const expectedMsg = new RegExp(`Log response requires a change greater than −${scale}$`);
    assert.throws(() => evaluate(model, { ads: 20 - scale }), expectedMsg);
    assert.throws(() => evaluate(model, { ads: 20 - scale - 1 }), expectedMsg);
  }
  const defaultModel = seed();
  defaultModel.nodes.find(({ id }) => id === 'ads').base = 10;
  assert.throws(() => evaluate(defaultModel, { ads: 5 }), /^Error: Log response requires a change greater than −5$/);
});

test('invalid log scale is rejected even on directly intervened targets', () => {
  for (const badScale of [0, -3, NaN, Infinity, -Infinity, '5']) {
    const model = seed();
    model.edges.push({ id: 'bad-log', from: 'season', to: 'ads', coefficient: 1, transform: 'log', scale: badScale });
    assert.throws(() => evaluate(model, { ads: 10 }), /Log response requires a positive finite scale/);
  }
});

test('seeded scenario outputs remain unchanged', () => {
  const model = seed();
  const ref = evaluate(model, model.scenarios.find(s => s.id === 'reference').values);
  assertClose(ref.revenue, 97);
  assertClose(ref.profit, 38.8);

  const camp = evaluate(model, model.scenarios.find(s => s.id === 'campaign').values);
  assertClose(camp.revenue, 105);
  assertClose(camp.profit, 32);

  const exp = evaluate(model, model.scenarios.find(s => s.id === 'expansion').values);
  assert.ok(Math.abs(exp.awareness - 56.3093) < 1e-4, `awareness=${exp.awareness}`);
  assert.ok(Math.abs(exp.revenue - 104.5474) < 1e-4, `revenue=${exp.revenue}`);
  assert.ok(Math.abs(exp.profit - 36.8190) < 1e-4, `profit=${exp.profit}`);
});

test('evaluate accepts v1 { mode: "do", value } overrides and rejects invalid override forms', () => {
  const model = seed();
  const v1Res = evaluate(model, { ads: { mode: 'do', value: 10 }, distribution: { mode: 'do', value: 75 } });
  const flatRes = evaluate(model, { ads: 10, distribution: 75 });
  assert.deepEqual(v1Res, flatRes);

  assert.throws(() => evaluate(model, { ads: { mode: 'observe', value: 10 } }), /Invalid intervention value/);
  assert.throws(() => evaluate(model, { ads: { mode: 'do', value: NaN } }), /Invalid intervention value/);
  assert.throws(() => evaluate(model, { ads: { mode: 'do', value: '10' } }), /Invalid intervention value/);
  assert.throws(() => evaluate(model, { awareness: { mode: 'do', value: 60 } }), /Only intervention and context variables/);
});
