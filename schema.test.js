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
