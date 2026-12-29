'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('./engine.js');
const schema = require('./schema.js');

function close(actual, expected, eps = 1e-4) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `Expected ${actual} to be within ${eps} of ${expected}`
  );
}

function makeValidV1(opts) {
  const { model } = schema.migrateToV1(engine.seed(), opts);
  return model;
}

function hasErrorCode(result, code) {
  return result.errors.some((e) => e.code === code);
}

function hasWarningCode(result, code) {
  return result.warnings.some((w) => w.code === code);
}

test('constants match Phase 1 contract', () => {
  assert.equal(schema.SCHEMA_VERSION, 1);
  assert.deepEqual(schema.ROLES, ['context', 'intervention', 'mediator', 'outcome', 'objective']);
  assert.deepEqual(schema.OVERRIDABLE_ROLES, ['context', 'intervention']);
  assert.deepEqual(schema.TRANSFORMS, ['linear', 'log']);
  assert.deepEqual(schema.SOURCE_TYPES, ['assumption', 'literature', 'experiment', 'observational_estimate']);
  assert.deepEqual(schema.STRENGTHS, ['low', 'medium', 'high']);
  assert.equal(schema.DEFAULT_LOG_SCALE, 5);
});

test('normalizeNumber handles finite numbers and -0', () => {
  assert.equal(schema.normalizeNumber(0), 0);
  assert.equal(Object.is(schema.normalizeNumber(-0), 0), true);
  assert.equal(schema.normalizeNumber(38.8), 38.8);
  assert.equal(schema.normalizeNumber(-4.5), -4.5);
  assert.throws(() => schema.normalizeNumber(NaN));
  assert.throws(() => schema.normalizeNumber(Infinity));
  assert.throws(() => schema.normalizeNumber(-Infinity));
  assert.throws(() => schema.normalizeNumber('5'));
  assert.throws(() => schema.normalizeNumber(null));
});

test('isLegacyModel identifies v0 models accurately', () => {
  assert.equal(schema.isLegacyModel(engine.seed()), true);
  assert.equal(schema.isLegacyModel({ ...engine.seed(), schemaVersion: 0 }), true);
  assert.equal(schema.isLegacyModel({ ...engine.seed(), schemaVersion: null }), true);
  assert.equal(schema.isLegacyModel(makeValidV1()), false);
  assert.equal(schema.isLegacyModel({ schemaVersion: 2, nodes: [], edges: [] }), false);
  assert.equal(schema.isLegacyModel(null), false);
  assert.equal(schema.isLegacyModel([]), false);
  assert.equal(schema.isLegacyModel({ nodes: [] }), false);
});

test('round-trip engine.seed() preserves exact seeded outputs for reference, campaign, expansion', () => {
  const seed = engine.seed();
  const seedSnapshot = JSON.stringify(seed);

  const migrated = schema.migrateToV1(seed);
  assert.equal(migrated.migratedFrom, 0);
  assert.equal(migrated.model.schemaVersion, 1);
  assert.ok(hasWarningCode(migrated, 'DEFAULT_LOG_SCALE_APPLIED'));

  // Semantic nodes must NOT contain x/y coordinates; layout.positions holds them.
  for (const node of migrated.model.nodes) {
    assert.equal('x' in node, false);
    assert.equal('y' in node, false);
    assert.ok(migrated.model.layout.positions[node.id]);
  }

  // Linear edges omit scale; log edge e2 receives scale: 5.
  for (const edge of migrated.model.edges) {
    if (edge.transform === 'log') {
      assert.equal(edge.scale, 5);
    } else {
      assert.equal('scale' in edge, false);
    }
  }

  const checked = schema.validate(migrated.model);
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  assert.equal(checked.warnings.length, 0);

  const serialized = schema.serialize(migrated.model);
  const parsed = schema.parseAndValidate(serialized);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.migratedFrom, null);

  const legacy = schema.toLegacyV0(parsed.model);
  const byId = Object.fromEntries(legacy.scenarios.map((s) => [s.id, s]));

  const refOut = engine.evaluate(legacy, byId.reference.values);
  close(refOut.awareness, 50);
  close(refOut.revenue, 97);
  close(refOut.profit, 38.8);

  const campOut = engine.evaluate(legacy, byId.campaign.values);
  close(campOut.awareness, 60);
  close(campOut.revenue, 105);
  close(campOut.profit, 32);

  const expOut = engine.evaluate(legacy, byId.expansion.values);
  close(expOut.awareness, 56.3093);
  close(expOut.revenue, 104.5474);
  close(expOut.profit, 36.8190);

  // Original input was never mutated.
  assert.equal(JSON.stringify(seed), seedSnapshot);
});

test('explicit base-valued override do(ads = 0) survives full pipeline and cuts incoming edge season -> ads', () => {
  const seed = engine.seed();
  seed.edges.push({
    id: 'e7',
    from: 'season',
    to: 'ads',
    coefficient: 2,
    transform: 'linear',
    note: 'Contextual spending rule.'
  });
  seed.scenarios.push({
    id: 'frozen_ads',
    name: 'Frozen ads at base',
    values: { season: 2, ads: 0 }
  });
  seed.scenarios.push({
    id: 'free_ads',
    name: 'Free ads',
    values: { season: 2 }
  });

  const migrated = schema.migrateToV1(seed);
  const frozenScenario = migrated.model.scenarios.find((s) => s.id === 'frozen_ads');
  assert.deepEqual(frozenScenario.overrides.ads, { mode: 'do', value: 0 });
  assert.deepEqual(frozenScenario.overrides.season, { mode: 'do', value: 2 });

  const json = schema.serialize(migrated.model);
  const parsed = schema.parseAndValidate(json);
  assert.equal(parsed.ok, true);

  const parsedFrozen = parsed.model.scenarios.find((s) => s.id === 'frozen_ads');
  assert.deepEqual(parsedFrozen.overrides.ads, { mode: 'do', value: 0 });

  const interventions = schema.toEngineInterventions(parsedFrozen);
  assert.equal(Object.prototype.hasOwnProperty.call(interventions, 'ads'), true);
  assert.equal(interventions.ads, 0);
  assert.equal(interventions.season, 2);

  const legacy = schema.toLegacyV0(parsed.model);
  const legacyFrozen = legacy.scenarios.find((s) => s.id === 'frozen_ads');
  const legacyFree = legacy.scenarios.find((s) => s.id === 'free_ads');

  assert.equal(Object.prototype.hasOwnProperty.call(legacyFrozen.values, 'ads'), true);
  assert.equal(legacyFrozen.values.ads, 0);
  assert.equal(Object.prototype.hasOwnProperty.call(legacyFree.values, 'ads'), false);

  const frozenEval = engine.evaluate(legacy, legacyFrozen.values);
  assert.equal(frozenEval.ads, 0); // incoming edge season -> ads is cut by do(ads = 0)
  close(frozenEval.awareness, 50);

  const freeEval = engine.evaluate(legacy, legacyFree.values);
  assert.equal(freeEval.ads, 2); // incoming edge season -> ads flows when ads is not overridden
  assert.ok(freeEval.awareness > 50);
});

test('log edges require positive finite scale in v1; linear edges without scale accepted', () => {
  const invalidScales = [undefined, null, 0, -5, NaN, Infinity, -Infinity, '5'];
  for (const badScale of invalidScales) {
    const model = makeValidV1();
    const logEdge = model.edges.find((e) => e.transform === 'log');
    if (badScale === undefined) {
      delete logEdge.scale;
    } else {
      logEdge.scale = badScale;
    }
    const res = schema.validate(model);
    assert.equal(res.ok, false, `Expected scale=${String(badScale)} to be rejected`);
    assert.equal(hasErrorCode(res, 'INVALID_LOG_SCALE'), true, `Missing INVALID_LOG_SCALE for ${String(badScale)}`);
  }

  // Linear edge without scale is valid and warning-free.
  const linearOk = makeValidV1();
  assert.equal(schema.validate(linearOk).ok, true);

  // Positive custom scale is accepted.
  const customScale = makeValidV1();
  customScale.edges.find((e) => e.transform === 'log').scale = 12.5;
  assert.equal(schema.validate(customScale).ok, true);
});

test('parseAndValidate auto-migrates legacy v0 JSON and supplies scale 5 for log edges', () => {
  const rawJson = JSON.stringify(engine.seed());
  const res = schema.parseAndValidate(rawJson);
  assert.equal(res.ok, true);
  assert.equal(res.migratedFrom, 0);
  assert.equal(res.model.schemaVersion, 1);
  assert.equal(res.model.edges.find((e) => e.id === 'e2').scale, 5);
  assert.ok(hasWarningCode(res, 'DEFAULT_LOG_SCALE_APPLIED'));
});

test('rejects cycles, self-loops, duplicate parallel edges, and duplicate IDs', () => {
  // Cycle: profit -> ads
  const cyclic = makeValidV1();
  cyclic.edges.push({
    id: 'e_cycle',
    from: 'profit',
    to: 'ads',
    transform: 'linear',
    coefficient: 0.1,
    bounds: null,
    note: 'Cycle',
    provenance: cyclic.provenance,
    empiricalReceipt: null,
    assumptionSnapshot: null
  });
  const cyclicRes = schema.validate(cyclic);
  assert.equal(cyclicRes.ok, false);
  assert.equal(hasErrorCode(cyclicRes, 'GRAPH_CYCLE'), true);

  // Self-loop: ads -> ads
  const selfLoop = makeValidV1();
  selfLoop.edges.push({
    id: 'e_self',
    from: 'ads',
    to: 'ads',
    transform: 'linear',
    coefficient: 1,
    bounds: null,
    note: 'Self',
    provenance: selfLoop.provenance,
    empiricalReceipt: null,
    assumptionSnapshot: null
  });
  const selfRes = schema.validate(selfLoop);
  assert.equal(selfRes.ok, false);
  assert.equal(hasErrorCode(selfRes, 'SELF_LOOP'), true);

  // Duplicate (from, to) parallel edge
  const parallel = makeValidV1();
  parallel.edges.push({
    id: 'e_dup_pair',
    from: 'season',
    to: 'revenue',
    transform: 'linear',
    coefficient: 1,
    bounds: null,
    note: 'Duplicate pair',
    provenance: parallel.provenance,
    empiricalReceipt: null,
    assumptionSnapshot: null
  });
  const parallelRes = schema.validate(parallel);
  assert.equal(parallelRes.ok, false);
  assert.equal(hasErrorCode(parallelRes, 'DUPLICATE_EDGE_PAIR'), true);

  // Duplicate node ID
  const dupNode = makeValidV1();
  dupNode.nodes.push({ ...dupNode.nodes[0] });
  assert.equal(hasErrorCode(schema.validate(dupNode), 'DUPLICATE_NODE_ID'), true);

  // Duplicate edge ID
  const dupEdge = makeValidV1();
  dupEdge.edges.push({ ...dupEdge.edges[0], from: 'season', to: 'awareness' });
  assert.equal(hasErrorCode(schema.validate(dupEdge), 'DUPLICATE_EDGE_ID'), true);

  // Duplicate scenario ID
  const dupScenario = makeValidV1();
  dupScenario.scenarios.push({ ...dupScenario.scenarios[1], isReference: false });
  assert.equal(hasErrorCode(schema.validate(dupScenario), 'DUPLICATE_SCENARIO_ID'), true);
});

test('rejects invalid roles, transforms, sourceType, strength, and overrides on non-overridable roles', () => {
  const badRole = makeValidV1();
  badRole.nodes[0].role = 'confounder';
  assert.equal(hasErrorCode(schema.validate(badRole), 'INVALID_ROLE'), true);

  const badTransform = makeValidV1();
  badTransform.edges[0].transform = 'sigmoid';
  assert.equal(hasErrorCode(schema.validate(badTransform), 'INVALID_TRANSFORM'), true);

  const badSource = makeValidV1();
  badSource.provenance.sourceType = 'guess';
  assert.equal(hasErrorCode(schema.validate(badSource), 'INVALID_SOURCE_TYPE'), true);

  const badStrength = makeValidV1();
  badStrength.provenance.strength = 'certain';
  assert.equal(hasErrorCode(schema.validate(badStrength), 'INVALID_STRENGTH'), true);

  for (const nonOverridable of ['awareness', 'revenue', 'profit']) {
    const badOverride = makeValidV1();
    badOverride.scenarios[1].overrides[nonOverridable] = { mode: 'do', value: 10 };
    const res = schema.validate(badOverride);
    assert.equal(res.ok, false);
    assert.equal(hasErrorCode(res, 'INVALID_OVERRIDE_ROLE'), true);
  }

  // Unknown override node
  const unknownOverride = makeValidV1();
  unknownOverride.scenarios[1].overrides.missing = { mode: 'do', value: 1 };
  assert.equal(hasErrorCode(schema.validate(unknownOverride), 'UNKNOWN_OVERRIDE_NODE'), true);

  // Missing mode: 'do' and non-finite value
  const badMode = makeValidV1();
  badMode.scenarios[1].overrides.ads = { mode: 'set', value: 10 };
  assert.equal(hasErrorCode(schema.validate(badMode), 'INVALID_OVERRIDE_VALUE'), true);

  const badVal = makeValidV1();
  badVal.scenarios[1].overrides.ads = { mode: 'do', value: NaN };
  assert.equal(hasErrorCode(schema.validate(badVal), 'INVALID_OVERRIDE_VALUE'), true);
});

test('rejects prototype pollution, invalid JSON, future schemaVersion, bad bounds, and non-finite layout', () => {
  // Prototype pollution in JSON string
  const protoJson = JSON.stringify({
    schemaVersion: 1,
    __proto__: { polluted: true }
  });
  const protoText = '{"schemaVersion":1,"__proto__":{"polluted":true}}';
  assert.equal(hasErrorCode(schema.parseAndValidate(protoText), 'PROTOTYPE_POLLUTION'), true);
  assert.equal(protoJson.includes('schemaVersion'), true);

  // Prototype pollution in object graph
  const protoObj = makeValidV1();
  Object.defineProperty(protoObj, 'constructor', { value: {}, enumerable: true });
  assert.equal(hasErrorCode(schema.validate(protoObj), 'PROTOTYPE_POLLUTION'), true);

  // Invalid JSON
  assert.equal(hasErrorCode(schema.parseAndValidate('{bad json'), 'INVALID_JSON'), true);

  // Payload size guard
  assert.equal(
    hasErrorCode(schema.parseAndValidate(schema.serialize(makeValidV1()), { maxBytes: 10 }), 'PAYLOAD_TOO_LARGE'),
    true
  );

  // Future schemaVersion
  const futureJson = JSON.stringify({ ...makeValidV1(), schemaVersion: 2 });
  assert.equal(hasErrorCode(schema.parseAndValidate(futureJson), 'UNSUPPORTED_SCHEMA_VERSION'), true);
  assert.equal(hasErrorCode(schema.validate({ ...makeValidV1(), schemaVersion: 2 }), 'UNSUPPORTED_SCHEMA_VERSION'), true);

  // Bad bounds
  const badBounds = makeValidV1();
  badBounds.nodes[0].bounds = { min: 10, max: 2 };
  assert.equal(hasErrorCode(schema.validate(badBounds), 'INVALID_BOUNDS'), true);

  const nanBounds = makeValidV1();
  nanBounds.edges[0].bounds = { min: NaN, max: 5 };
  assert.equal(hasErrorCode(schema.validate(nanBounds), 'INVALID_BOUNDS'), true);

  // Non-finite layout positions and out-of-range viewport
  const badPos = makeValidV1();
  badPos.layout.positions.ads = { x: NaN, y: 100 };
  assert.equal(hasErrorCode(schema.validate(badPos), 'INVALID_LAYOUT_POSITION'), true);

  const outOfRangePos = makeValidV1();
  outOfRangePos.layout.positions.ads = { x: -1, y: 100 };
  assert.equal(hasErrorCode(schema.validate(outOfRangePos), 'INVALID_LAYOUT_POSITION'), true);

  const badZoom = makeValidV1();
  badZoom.layout.viewport.zoom = 2.5;
  assert.equal(hasErrorCode(schema.validate(badZoom), 'INVALID_VIEWPORT_ZOOM'), true);

  const badPan = makeValidV1();
  badPan.layout.viewport.panX = Infinity;
  assert.equal(hasErrorCode(schema.validate(badPan), 'INVALID_VIEWPORT_PAN'), true);

  // Missing and multiple reference scenarios
  const noRef = makeValidV1();
  noRef.scenarios.forEach((s) => { s.isReference = false; });
  assert.equal(hasErrorCode(schema.validate(noRef), 'MISSING_REFERENCE_SCENARIO'), true);

  const twoRefs = makeValidV1();
  twoRefs.scenarios[1].isReference = true;
  assert.equal(hasErrorCode(schema.validate(twoRefs), 'MULTIPLE_REFERENCE_SCENARIOS'), true);
});

test('emits non-fatal warnings for missing citations on non-assumption provenance and inline legacy x/y', () => {
  const model = makeValidV1();
  model.edges[0].provenance = {
    sourceType: 'literature',
    citation: '',
    strength: 'medium',
    rationale: 'From prior paper.',
    updatedAt: null
  };
  model.nodes[0].x = 123;
  model.nodes[0].y = 456;

  const res = schema.validate(model);
  assert.equal(res.ok, true);
  assert.equal(hasWarningCode(res, 'MISSING_CITATION'), true);
  assert.equal(hasWarningCode(res, 'LEGACY_INLINE_POSITION'), true);
});

test('canonicalCausalPayload ignores layout and volatile timestamps; operations are deterministic and non-mutating', () => {
  const m1 = makeValidV1({ now: '2026-01-01T00:00:00Z' });
  const m2 = makeValidV1({ now: '2026-12-26T12:00:00Z' });

  const m1Snapshot = JSON.stringify(m1);

  m2.layout.positions.ads = { x: 420, y: 777 };
  m2.layout.viewport = { zoom: 0.75, panX: 120, panY: -45 };
  m2.nodes.reverse();
  m2.edges.reverse();
  m2.scenarios.reverse();

  const p1 = schema.canonicalCausalPayload(m1);
  const p2 = schema.canonicalCausalPayload(m2);
  assert.equal(JSON.stringify(p1), JSON.stringify(p2));

  // migrateToV1 deterministic default (now: null)
  const a = schema.migrateToV1(engine.seed());
  const b = schema.migrateToV1(engine.seed());
  assert.equal(JSON.stringify(a), JSON.stringify(b));

  // No mutation on canonicalCausalPayload or toLegacyV0
  const beforeLegacy = JSON.stringify(m1);
  schema.toLegacyV0(m1);
  assert.equal(JSON.stringify(m1), beforeLegacy);
  assert.equal(JSON.stringify(m1), m1Snapshot);

  // serialize throws on invalid model unless skipValidation is true
  const invalid = makeValidV1();
  delete invalid.edges.find((e) => e.transform === 'log').scale;
  assert.throws(() => schema.serialize(invalid));

  // serialize honors { pretty: false } for compact single-line JSON and defaults to 2-space pretty JSON
  const prettyOut = schema.serialize(m1);
  const prettyExplicitOut = schema.serialize(m1, { pretty: true });
  const compactOut = schema.serialize(m1, { pretty: false });
  assert.equal(prettyOut, prettyExplicitOut);
  assert.equal(prettyOut.includes('\n'), true);
  assert.equal(compactOut.includes('\n'), false);
  assert.deepEqual(JSON.parse(compactOut), JSON.parse(prettyOut));
});

test('node.observed is strictly boolean (true observed, false latent/unobserved)', () => {
  // migrateToV1 defaults omitted observed to true and preserves explicit false
  const seed = engine.seed();
  seed.nodes.push({
    id: 'latent_u',
    name: 'Unobserved demand shock',
    role: 'context',
    unit: 'index',
    base: 0,
    x: 120,
    y: 40,
    note: 'Latent confounder.',
    observed: false
  });
  const migrated = schema.migrateToV1(seed);
  const season = migrated.model.nodes.find((n) => n.id === 'season');
  const latent = migrated.model.nodes.find((n) => n.id === 'latent_u');
  assert.strictEqual(season.observed, true);
  assert.strictEqual(latent.observed, false);
  assert.equal(schema.validate(migrated.model).ok, true);

  // canonicalCausalPayload preserves boolean observed values
  const payload = schema.canonicalCausalPayload(migrated.model);
  assert.strictEqual(payload.nodes.find((n) => n.id === 'season').observed, true);
  assert.strictEqual(payload.nodes.find((n) => n.id === 'latent_u').observed, false);

  // toLegacyV0 preserves boolean observed values
  const legacy = schema.toLegacyV0(migrated.model);
  assert.strictEqual(legacy.nodes.find((n) => n.id === 'season').observed, true);
  assert.strictEqual(legacy.nodes.find((n) => n.id === 'latent_u').observed, false);

  // Non-boolean observed values fail validate() with INVALID_OBSERVED
  for (const badObserved of [42, 'yes', null, undefined, 0, 1]) {
    const bad = makeValidV1();
    if (badObserved === undefined) {
      delete bad.nodes[0].observed;
    } else {
      bad.nodes[0].observed = badObserved;
    }
    const res = schema.validate(bad);
    assert.equal(res.ok, false, `Expected observed=${String(badObserved)} to be rejected`);
    assert.equal(hasErrorCode(res, 'INVALID_OBSERVED'), true, `Missing INVALID_OBSERVED for ${String(badObserved)}`);
  }
});

test('Phase 8E schema.js edge cases: circular refs, legacy synthesis/clamping, scale/receipt/layout validation, and invalid meta/scenarios', () => {
  // Circular reference rejected cleanly by scanSecurity / migrateToV1
  const circular = makeValidV1();
  circular.self = circular;
  assert.equal(hasErrorCode(schema.validate(circular), 'CIRCULAR_REFERENCE'), true);
  assert.throws(() => schema.migrateToV1(circular));

  // Non-object model rejected
  assert.equal(hasErrorCode(schema.validate(null), 'INVALID_MODEL'), true);
  assert.throws(() => schema.migrateToV1('not-an-object'));
  assert.throws(() => schema.migrateToV1({ schemaVersion: 99, nodes: [], edges: [] }));

  // migrateToV1 on already-v1 returns clone with empty warnings
  const v1 = makeValidV1();
  const already = schema.migrateToV1(v1);
  assert.equal(already.migratedFrom, 1);
  assert.equal(already.warnings.length, 0);
  assert.notEqual(already.model, v1);

  // migrateToV1 clamps out-of-range coordinates, synthesizes missing coordinates & reference scenario
  const legacyEdge = {
    nodes: [
      { id: 'n1', name: 'N1', role: 'intervention', unit: 'u', base: 0, x: -500, y: 999999 },
      { id: 'n2', name: 'N2', role: 'outcome', unit: 'u', base: 1 }
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', transform: 'linear', coefficient: 1 }]
  };
  const migEdge = schema.migrateToV1(legacyEdge);
  assert.equal(migEdge.warnings.some((w) => w.code === 'CLAMPED_LAYOUT_POSITION'), true);
  assert.equal(migEdge.warnings.some((w) => w.code === 'SYNTHESIZED_LAYOUT_POSITION'), true);
  assert.equal(migEdge.warnings.some((w) => w.code === 'SYNTHESIZED_REFERENCE_SCENARIO'), true);
  assert.equal(schema.validate(migEdge.model).ok, true);

  // Invalid provenance fields
  const badProv = makeValidV1();
  badProv.provenance = { sourceType: 'assumption', citation: 123, strength: 'low', rationale: 456, updatedAt: 789 };
  const badProvRes = schema.validate(badProv);
  assert.equal(hasErrorCode(badProvRes, 'INVALID_CITATION'), true);
  assert.equal(hasErrorCode(badProvRes, 'INVALID_RATIONALE'), true);
  assert.equal(hasErrorCode(badProvRes, 'INVALID_TIMESTAMP'), true);

  // Non-object provenance and non-object bounds
  const nullProv = makeValidV1();
  nullProv.provenance = null;
  nullProv.nodes[0].bounds = 'bad';
  const nullProvRes = schema.validate(nullProv);
  assert.equal(hasErrorCode(nullProvRes, 'INVALID_PROVENANCE'), true);
  assert.equal(hasErrorCode(nullProvRes, 'INVALID_BOUNDS'), true);

  // Invalid meta fields + invalid schemaVersion types
  const badMeta = makeValidV1();
  badMeta.schemaVersion = '1';
  badMeta.meta = { id: ' bad ', title: 123, description: 456, createdAt: 789, updatedAt: 999 };
  const badMetaRes = schema.validate(badMeta);
  assert.equal(hasErrorCode(badMetaRes, 'INVALID_SCHEMA_VERSION'), true);
  assert.equal(hasErrorCode(badMetaRes, 'INVALID_META_ID'), true);
  assert.equal(hasErrorCode(badMetaRes, 'INVALID_META_TITLE'), true);
  assert.equal(hasErrorCode(badMetaRes, 'INVALID_META_DESCRIPTION'), true);
  assert.equal(hasErrorCode(badMetaRes, 'INVALID_TIMESTAMP'), true);

  // Linear edge with unused null/positive scale emits warning; negative scale errors
  const scaleNull = makeValidV1();
  scaleNull.edges[0].scale = null;
  assert.equal(hasWarningCode(schema.validate(scaleNull), 'UNUSED_EDGE_SCALE'), true);
  const scalePos = makeValidV1();
  scalePos.edges[0].scale = 5;
  assert.equal(hasWarningCode(schema.validate(scalePos), 'UNUSED_EDGE_SCALE'), true);
  const scaleNeg = makeValidV1();
  scaleNeg.edges[0].scale = -2;
  assert.equal(hasErrorCode(schema.validate(scaleNeg), 'INVALID_EDGE_SCALE'), true);

  // Invalid empiricalReceipt / assumptionSnapshot types
  const badReceipt = makeValidV1();
  badReceipt.edges[0].empiricalReceipt = 'not-an-object';
  badReceipt.edges[0].assumptionSnapshot = 42;
  const badReceiptRes = schema.validate(badReceipt);
  assert.equal(hasErrorCode(badReceiptRes, 'INVALID_EMPIRICAL_RECEIPT'), true);
  assert.equal(hasErrorCode(badReceiptRes, 'INVALID_ASSUMPTION_SNAPSHOT'), true);

  // Orphan layout position warns; missing scenarios/layout errors
  const orphanPos = makeValidV1();
  orphanPos.layout.positions.ghost_node = { x: 100, y: 100 };
  assert.equal(hasWarningCode(schema.validate(orphanPos), 'ORPHAN_LAYOUT_POSITION'), true);

  const emptyScen = makeValidV1();
  emptyScen.scenarios = [];
  emptyScen.layout = null;
  const emptyScenRes = schema.validate(emptyScen);
  assert.equal(hasErrorCode(emptyScenRes, 'MISSING_SCENARIOS'), true);
  assert.equal(hasErrorCode(emptyScenRes, 'INVALID_LAYOUT'), true);

  // Non-object layout.positions / layout.viewport / scenario entries
  const badLayout = makeValidV1();
  badLayout.layout = { positions: 'bad', viewport: 'bad' };
  badLayout.scenarios = [null, { id: ' bad ', name: '', isReference: 'yes', overrides: 'bad' }];
  const badLayoutRes = schema.validate(badLayout);
  assert.equal(hasErrorCode(badLayoutRes, 'INVALID_LAYOUT_POSITIONS'), true);
  assert.equal(hasErrorCode(badLayoutRes, 'INVALID_LAYOUT_VIEWPORT'), true);
  assert.equal(hasErrorCode(badLayoutRes, 'INVALID_SCENARIO'), true);
  assert.equal(hasErrorCode(badLayoutRes, 'INVALID_SCENARIO_ID'), true);
  assert.equal(hasErrorCode(badLayoutRes, 'INVALID_SCENARIO_NAME'), true);
  assert.equal(hasErrorCode(badLayoutRes, 'INVALID_IS_REFERENCE'), true);
  assert.equal(hasErrorCode(badLayoutRes, 'INVALID_OVERRIDES'), true);

  // Invalid node & edge fields
  const badNodeEdge = makeValidV1();
  badNodeEdge.nodes = [null, { id: ' bad ', name: '', role: 'intervention', unit: 123, base: NaN, observed: true, bounds: { min: 'a', max: 'b' }, note: 99, provenance: badNodeEdge.provenance }];
  badNodeEdge.edges = [null, { id: ' bad ', from: 'missing_a', to: 'missing_b', transform: 'linear', coefficient: NaN, bounds: null, note: 123, provenance: badNodeEdge.provenance, empiricalReceipt: null, assumptionSnapshot: null }];
  const badNERes = schema.validate(badNodeEdge);
  assert.equal(hasErrorCode(badNERes, 'INVALID_NODE'), true);
  assert.equal(hasErrorCode(badNERes, 'INVALID_NODE_ID'), true);
  assert.equal(hasErrorCode(badNERes, 'INVALID_NODE_NAME'), true);
  assert.equal(hasErrorCode(badNERes, 'INVALID_UNIT'), true);
  assert.equal(hasErrorCode(badNERes, 'INVALID_BASE'), true);
  assert.equal(hasErrorCode(badNERes, 'INVALID_NOTE'), true);
  assert.equal(hasErrorCode(badNERes, 'INVALID_EDGE'), true);
  assert.equal(hasErrorCode(badNERes, 'INVALID_EDGE_ID'), true);
  assert.equal(hasErrorCode(badNERes, 'MISSING_NODE_REF'), true);
  assert.equal(hasErrorCode(badNERes, 'INVALID_COEFFICIENT'), true);

  // Non-array nodes/edges/scenarios and non-object layout.positions entry
  const nonArrays = makeValidV1();
  nonArrays.nodes = 'bad';
  nonArrays.edges = 'bad';
  nonArrays.scenarios = 'bad';
  nonArrays.layout.positions.ads = 'bad';
  const nonArrRes = schema.validate(nonArrays);
  assert.equal(hasErrorCode(nonArrRes, 'INVALID_NODES'), true);
  assert.equal(hasErrorCode(nonArrRes, 'INVALID_EDGES'), true);
  assert.equal(hasErrorCode(nonArrRes, 'INVALID_SCENARIOS'), true);
  assert.equal(hasErrorCode(nonArrRes, 'INVALID_LAYOUT_POSITION'), true);

  // parseAndValidate edge cases: non-string, non-object JSON, valid legacy migration, invalid legacy migration
  assert.equal(hasErrorCode(schema.parseAndValidate(12345), 'INVALID_INPUT'), true);
  assert.equal(hasErrorCode(schema.parseAndValidate('[]'), 'INVALID_MODEL'), true);
  const validLegacyStr = JSON.stringify(engine.seed());
  const parsedLegacy = schema.parseAndValidate(validLegacyStr);
  assert.equal(parsedLegacy.ok, true);
  assert.equal(parsedLegacy.migratedFrom, 0);
  const badLegacy = schema.parseAndValidate(JSON.stringify({ nodes: [{ id: 'a' }], edges: [] }));
  assert.equal(badLegacy.ok, false);

  // serialize with skipValidation still enforces security checks; toEngineInterventions & toLegacyV0 guards
  assert.throws(() => schema.serialize({ self: null, constructor: {} }, { skipValidation: true }));
  assert.throws(() => schema.toEngineInterventions(null));
  assert.throws(() => schema.toEngineInterventions({ overrides: { ads: { mode: 'set', value: 1 } } }));
  assert.deepEqual(schema.toEngineInterventions({ values: { ads: 5 } }), { ads: 5 });
  assert.deepEqual(schema.toEngineInterventions({}), {});
  assert.throws(() => schema.toLegacyV0(null));
  assert.throws(() => schema.toLegacyV0({ schemaVersion: 1 }));

  // migrateToV1 applies default log scale, omits unused linear scale, preserves existing v1-style overrides, and promotes first scenario to reference
  const legacyWithDetails = {
    nodes: [
      { id: 'x', name: 'X', role: 'intervention', unit: 'u', base: 0, x: 10, y: 20 },
      { id: 'y', name: 'Y', role: 'outcome', unit: 'u', base: 5, x: 200, y: 20 }
    ],
    edges: [
      { id: 'e_log', from: 'x', to: 'y', transform: 'log', coefficient: 2 },
      { id: 'e_lin', from: 'x', to: 'y', transform: 'linear', coefficient: 1, scale: 5 }
    ],
    scenarios: [
      { id: 'custom_base', name: 'Custom Base', overrides: { x: { mode: 'do', value: 1 } } }
    ]
  };
  const migDetails = schema.migrateToV1(legacyWithDetails);
  assert.equal(migDetails.warnings.some((w) => w.code === 'DEFAULT_LOG_SCALE_APPLIED'), true);
  assert.equal(migDetails.warnings.some((w) => w.code === 'UNUSED_EDGE_SCALE_OMITTED'), true);
  assert.equal(migDetails.model.scenarios[0].isReference, true);
  assert.deepEqual(migDetails.model.scenarios[0].overrides.x, { mode: 'do', value: 1 });
  assert.equal(typeof migDetails.model.edges[0].scale, 'number');
  assert.equal('scale' in migDetails.model.edges[1], false);

  // parseAndValidate with legacy model failing validation & migrateToV1 non-object entries + prototype pollution guards
  const badRefLegacy = JSON.stringify({
    nodes: [{ id: 'x', name: 'X', role: 'invalid_role', unit: 'u', base: 0 }],
    edges: []
  });
  assert.equal(schema.parseAndValidate(badRefLegacy).ok, false);
  const protoScenario = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.throws(() => schema.toEngineInterventions(protoScenario));
  assert.throws(() => schema.toLegacyV0(JSON.parse('{"__proto__":{"polluted":true},"nodes":[],"edges":[],"scenarios":[]}')));
  const migNonObj = schema.migrateToV1({ nodes: [null], edges: [null], scenarios: [null] });
  assert.equal(migNonObj.model.nodes[0], null);
  assert.equal(migNonObj.model.edges[0], null);
  assert.equal(migNonObj.model.scenarios[0], null);
  assert.equal(schema.validate({ schemaVersion: 1, meta: null, provenance: null, nodes: [], edges: [], scenarios: [], layout: { positions: {}, viewport: null } }).ok, false);
});
