'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Engine = require('./engine.js');
const Schema = require('./schema.js');
const Graph = require('./causal-graph.js');
const Analysis = require('./analysis.js');
const Motion = require('./motion.js');
const Store = require('./workspace-store.js');

function assertClose(actual, expected, eps = 1e-9) {
  assert.ok(Math.abs(actual - expected) < eps, `Expected ${actual} to be close to ${expected}`);
}

test('createSeedModelV1 builds a clean valid v1 model with zero warnings and exact seed layout', () => {
  const model = Store.createSeedModelV1();
  const checked = Schema.validate(model);
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.errors, []);
  assert.deepEqual(checked.warnings, []);

  assert.equal(model.schemaVersion, 1);
  assert.equal(model.provenance.sourceType, 'assumption');
  assert.equal(model.provenance.strength, 'low');

  for (const n of model.nodes) {
    assert.equal(n.observed, true);
    assert.equal(Object.hasOwn(n, 'x'), false);
    assert.equal(Object.hasOwn(n, 'y'), false);
    assert.equal(n.provenance.sourceType, 'assumption');
    assert.equal(n.provenance.strength, 'low');
  }

  const e2 = model.edges.find(e => e.id === 'e2');
  assert.equal(e2.scale, 5);
  assert.deepEqual(model.layout.positions, {
    season: { x: 60, y: 75 },
    ads: { x: 60, y: 235 },
    distribution: { x: 60, y: 395 },
    awareness: { x: 360, y: 150 },
    revenue: { x: 655, y: 220 },
    profit: { x: 950, y: 300 }
  });
});

test('getScenarioInterventions extracts flat maps from both v1 overrides and legacy values', () => {
  assert.deepEqual(
    Store.getScenarioInterventions({
      id: 's1',
      overrides: { ads: { mode: 'do', value: 0 }, distribution: { mode: 'do', value: 75 } }
    }),
    { ads: 0, distribution: 75 }
  );
  assert.deepEqual(
    Store.getScenarioInterventions({ id: 'legacy', values: { ads: 5 } }),
    { ads: 5 }
  );
});

test('computeEdgeContribution matches engine, analysis, and motion across linear and log scales', () => {
  const linear = { transform: 'linear', coefficient: 0.8 };
  assertClose(Store.computeEdgeContribution(linear, 60, 50), 8);
  assert.equal(Store.computeEdgeContribution(linear, 50, 50), 0);

  const logScale10 = { id: 'e2', from: 'ads', to: 'awareness', transform: 'log', coefficient: 10 / Math.log(3), scale: 10 };
  const model = Store.createSeedModelV1();
  model.nodes.find(n => n.id === 'ads').base = 10;
  model.edges.find(e => e.id === 'e2').scale = 10;

  const evalEngine = Engine.evaluate(model, { ads: 4 });
  const evalAnalysis = Analysis.evaluateDetailed(model, { ads: 4 });
  const contrib = Store.computeEdgeContribution(logScale10, 4, 10);
  const ripple = Motion.computeCausalRipple(model, Engine.evaluate(model, {}), evalEngine, {}, { ads: 4 });
  const rippleE2 = ripple.affectedEdges.find(e => e.id === 'e2');

  assertClose(contrib, evalEngine.awareness - 50);
  assertClose(contrib, evalAnalysis.edgeContributions.e2.contribution);
  assertClose(contrib, rippleE2.deltaContribution);

  // Out-of-domain and invalid inputs return null
  assert.equal(Store.computeEdgeContribution(logScale10, 0, 10), null);
  assert.equal(Store.computeEdgeContribution(logScale10, -5, 10), null);
  assert.equal(Store.computeEdgeContribution({ ...logScale10, scale: 0 }, 12, 10), null);
  assert.equal(Store.computeEdgeContribution({ ...logScale10, scale: -2 }, 12, 10), null);
  assert.equal(Store.computeEdgeContribution({ transform: 'unknown', coefficient: 1 }, 5, 0), null);
  assert.equal(Store.computeEdgeContribution(linear, NaN, 0), null);
});

test('validateAllScenarios catches Codex defect when seed ads.base changes from 0 to 15', () => {
  const model = Store.createSeedModelV1();
  const okResult = Store.validateAllScenarios(model);
  assert.equal(okResult.ok, true);
  assertClose(okResult.evaluationsByScenarioId.reference.profit, 38.8);
  assertClose(okResult.evaluationsByScenarioId.campaign.profit, 32);
  assertClose(okResult.evaluationsByScenarioId.expansion.awareness, 56.3093, 1e-4);

  model.nodes.find(n => n.id === 'ads').base = 15;
  const badResult = Store.validateAllScenarios(model);
  assert.equal(badResult.ok, false);

  const failedNames = badResult.failures.map(f => f.scenarioName);
  assert.ok(failedNames.includes('Campaign'), `Expected Campaign in failures: ${failedNames}`);
  assert.ok(failedNames.includes('Distribution push'), `Expected Distribution push in failures: ${failedNames}`);

  for (const f of badResult.failures) {
    assert.equal(f.code, 'LOG_DOMAIN_VIOLATION');
    assert.ok(f.edgeLabel.includes('Advertising → Brand awareness (scale 5)'), f.edgeLabel);
    assert.ok(f.suggestion.length > 0);
  }

  assert.ok(badResult.summaryMessage.includes('Campaign'));
  assert.ok(badResult.summaryMessage.includes('Distribution push'));
  assert.ok(badResult.summaryMessage.includes('Advertising → Brand awareness (scale 5)'));
  assert.ok(badResult.summaryMessage.includes('Adjust the log scale'));
});

test('validateAllScenarios returns schema errors cleanly for invalid models', () => {
  const bad = Store.createSeedModelV1();
  bad.edges.push({
    id: 'cycle',
    from: 'profit',
    to: 'ads',
    transform: 'linear',
    coefficient: 1,
    bounds: null,
    note: '',
    provenance: Store.normalizeProvenance(),
    empiricalReceipt: null,
    assumptionSnapshot: null
  });
  const res = Store.validateAllScenarios(bad);
  assert.equal(res.ok, false);
  assert.ok(res.schemaErrors.some(e => e.code === 'GRAPH_CYCLE'));
  assert.ok(res.failures.length > 0);
  assert.ok(res.summaryMessage.length > 0);
});

test('loadWorkspaceModel handles empty, valid v1, legacy v0 migration, and non-destructive recovery', () => {
  const seeded = Store.loadWorkspaceModel(null);
  assert.equal(seeded.status, 'seeded');
  assert.equal(seeded.recovery, null);
  assert.equal(seeded.model.schemaVersion, 1);

  const empty = Store.loadWorkspaceModel('   ');
  assert.equal(empty.status, 'seeded');

  const v1Json = Store.exportWorkspaceJson(Store.createSeedModelV1());
  const loaded = Store.loadWorkspaceModel(v1Json);
  assert.equal(loaded.status, 'loaded');
  assert.equal(loaded.migratedFrom, null);
  assert.equal(loaded.recovery, null);

  const legacyJson = JSON.stringify(Engine.seed());
  const migrated = Store.loadWorkspaceModel(legacyJson);
  assert.equal(migrated.status, 'migrated');
  assert.equal(migrated.migratedFrom, 0);
  assert.equal(migrated.recovery, null);
  assert.equal(migrated.model.schemaVersion, 1);

  // Corrupt JSON recovers safely without losing rawText
  const corruptRaw = '{not valid json';
  const recoveredCorrupt = Store.loadWorkspaceModel(corruptRaw);
  assert.equal(recoveredCorrupt.status, 'recovered');
  assert.equal(recoveredCorrupt.recovery.rawText, corruptRaw);
  assert.equal(recoveredCorrupt.recovery.canExportRaw, true);
  assert.equal(recoveredCorrupt.recovery.code, 'INVALID_JSON');

  // Future schemaVersion recovers safely
  const futureRaw = JSON.stringify({ ...Store.createSeedModelV1(), schemaVersion: 99 });
  const recoveredFuture = Store.loadWorkspaceModel(futureRaw);
  assert.equal(recoveredFuture.status, 'recovered');
  assert.equal(recoveredFuture.recovery.code, 'UNSUPPORTED_SCHEMA_VERSION');
  assert.equal(recoveredFuture.recovery.rawText, futureRaw);

  // Prototype pollution recovers safely
  const protoRaw = '{"__proto__":{"polluted":true},"schemaVersion":1}';
  const recoveredProto = Store.loadWorkspaceModel(protoRaw);
  assert.equal(recoveredProto.status, 'recovered');
  assert.equal(recoveredProto.recovery.code, 'PROTOTYPE_POLLUTION');

  // Broken saved scenarios recover safely
  const brokenModel = Store.createSeedModelV1();
  brokenModel.nodes.find(n => n.id === 'ads').base = 15;
  const brokenRaw = Schema.serialize(brokenModel);
  const recoveredBroken = Store.loadWorkspaceModel(brokenRaw);
  assert.equal(recoveredBroken.status, 'recovered');
  assert.equal(recoveredBroken.recovery.code, 'LOG_DOMAIN_VIOLATION');
  assert.equal(recoveredBroken.recovery.rawText, brokenRaw);
});

test('prepareImport validates transactionally, computes digest, and warns on unverified receipts', () => {
  const model = Store.createSeedModelV1();
  const e3 = model.edges.find(e => e.id === 'e3');
  e3.empiricalReceipt = { method: 'iv', estimate: 0.78, graphDigest: 'abc123' };

  const previewRes = Store.prepareImport(Schema.serialize(model));
  assert.equal(previewRes.ok, true);
  assert.equal(previewRes.preview.title, model.meta.title);
  assert.equal(previewRes.preview.nodeCount, 6);
  assert.equal(previewRes.preview.edgeCount, 6);
  assert.equal(previewRes.preview.scenarioCount, 3);
  assert.equal(previewRes.preview.migratedFrom, null);
  assert.equal(previewRes.preview.receiptCount, 1);
  assert.equal(previewRes.preview.digest, Graph.graphDigest(model));
  assert.equal(
    previewRes.preview.unverifiedReceiptWarning,
    'Imported empirical receipts are preserved as unverified metadata; importing JSON does not verify empirical evidence.'
  );
  assert.ok(previewRes.preview.warnings.some(w => w.code === 'UNVERIFIED_EMPIRICAL_RECEIPT'));

  // Rejects broken scenario
  const broken = Store.createSeedModelV1();
  broken.nodes.find(n => n.id === 'ads').base = 15;
  const brokenRes = Store.prepareImport(Schema.serialize(broken));
  assert.equal(brokenRes.ok, false);
  assert.ok(brokenRes.error.includes('Campaign'));
  assert.ok(brokenRes.error.includes('Distribution push'));

  // Rejects invalid scale, future version, prototype pollution, malformed JSON
  const badScale = Store.createSeedModelV1();
  badScale.edges.find(e => e.id === 'e2').scale = -5;
  assert.equal(Store.prepareImport(JSON.stringify(badScale)).ok, false);
  assert.equal(Store.prepareImport(JSON.stringify({ ...Store.createSeedModelV1(), schemaVersion: 2 })).ok, false);
  assert.equal(Store.prepareImport('{"__proto__":{"x":1}}').ok, false);
  assert.equal(Store.prepareImport('not json').ok, false);
});

test('exportWorkspaceJson clones, applies viewport, and produces valid v1 JSON', () => {
  const model = Store.createSeedModelV1();
  const exported = Store.exportWorkspaceJson(model, { zoom: 1.25, panX: 40, panY: -20 });

  // Original model untouched
  assert.deepEqual(model.layout.viewport, { zoom: 1, panX: 0, panY: 0 });

  const reparsed = Schema.parseAndValidate(exported);
  assert.equal(reparsed.ok, true);
  assert.deepEqual(reparsed.model.layout.viewport, { zoom: 1.25, panX: 40, panY: -20 });
  assert.throws(() => Store.exportWorkspaceJson(model, { zoom: 5 }));
});

test('layout position helpers keep graphDigest strictly invariant and never write inline x/y', () => {
  const model = Store.createSeedModelV1();
  const digestBefore = Graph.graphDigest(model);

  assert.deepEqual(Store.getNodePosition(model, 'ads'), { x: 60, y: 235 });
  Store.setNodePosition(model, 'ads', 420, 510);
  assert.deepEqual(Store.getNodePosition(model, 'ads'), { x: 420, y: 510 });

  const adsNode = model.nodes.find(n => n.id === 'ads');
  assert.equal(Object.hasOwn(adsNode, 'x'), false);
  assert.equal(Object.hasOwn(adsNode, 'y'), false);
  assert.equal(Graph.graphDigest(model), digestBefore);

  // Clamping and validation
  assert.deepEqual(Store.setNodePosition(model, 'ads', -10, 20000), { x: 0, y: 10000 });
  assert.throws(() => Store.setNodePosition(model, 'ads', NaN, 100));
  assert.throws(() => Store.setNodePosition(model, '__proto__', 10, 10));
  assert.equal(Store.getNodePosition(model, 'missing'), null);
});

test('normalizeProvenance and normalizeBoundsInput validate inputs strictly', () => {
  assert.deepEqual(Store.normalizeProvenance(), {
    sourceType: 'assumption',
    citation: '',
    strength: 'low',
    rationale: '',
    updatedAt: null
  });
  assert.deepEqual(
    Store.normalizeProvenance({
      sourceType: 'experiment',
      citation: '  RCT 2025  ',
      strength: 'high',
      rationale: '  Holdout lift  ',
      updatedAt: '2026-01-01T00:00:00Z'
    }),
    {
      sourceType: 'experiment',
      citation: 'RCT 2025',
      strength: 'high',
      rationale: 'Holdout lift',
      updatedAt: '2026-01-01T00:00:00Z'
    }
  );
  assert.throws(() => Store.normalizeProvenance({ sourceType: 'rumor' }), /Invalid sourceType/);
  assert.throws(() => Store.normalizeProvenance({ strength: 'extreme' }), /Invalid strength/);

  assert.equal(Store.normalizeBoundsInput('', ''), null);
  assert.equal(Store.normalizeBoundsInput(null, undefined), null);
  assert.deepEqual(Store.normalizeBoundsInput('0', '10.5'), { min: 0, max: 10.5 });
  assert.deepEqual(Store.normalizeBoundsInput(-5, 5), { min: -5, max: 5 });
  assert.throws(() => Store.normalizeBoundsInput('1', ''), /Both lower and upper bounds/);
  assert.throws(() => Store.normalizeBoundsInput('', '10'), /Both lower and upper bounds/);
  assert.throws(() => Store.normalizeBoundsInput('10', '5'), /less than or equal/);
  assert.throws(() => Store.normalizeBoundsInput('abc', '5'), /finite number/);
  assert.throws(() => Store.normalizeBoundsInput(NaN, 5), /finite number/);
});
