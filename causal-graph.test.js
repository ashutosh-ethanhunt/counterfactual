'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const CausalEngine = require('./engine.js');
const CausalGraph = require('./causal-graph.js');

function model(nodes, edges) {
  return {
    nodes: nodes.map((n) => (typeof n === 'string' ? { id: n, role: 'mediator', observed: true } : n)),
    edges: edges.map(([from, to, extra], i) => Object.assign({ id: 'e' + (i + 1), from, to, transform: 'linear' }, extra))
  };
}

test('buildGraph validates uniqueness, endpoints, self-loops, and cycles', () => {
  assert.throws(() => CausalGraph.buildGraph(model(['a', 'a'], [])), /Duplicate node ID/);
  assert.throws(() => CausalGraph.buildGraph(model(['a'], [['a', 'missing']])), /missing target node/);
  assert.throws(() => CausalGraph.buildGraph(model(['a'], [['missing', 'a']])), /missing source node/);
  assert.throws(() => CausalGraph.buildGraph(model(['a'], [['a', 'a']])), /Self-loop/);

  const cyclic = model(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['c', 'a'], ['c', 'd']]);
  assert.throws(
    () => CausalGraph.topologicalSort(cyclic),
    (err) => /cycle involving: a, b, c$/.test(err.message)
  );
});

test('parents, children, ancestors, descendants, and topologicalSort are deterministic', () => {
  const m = model(['c', 'a', 'b', 'd'], [['c', 'd'], ['a', 'd'], ['b', 'd']]);
  const g = CausalGraph.buildGraph(m);

  assert.deepEqual(g.nodeIds, ['a', 'b', 'c', 'd']);
  assert.deepEqual(CausalGraph.parents(g, 'd'), ['a', 'b', 'c']);
  assert.deepEqual(CausalGraph.children(g, 'a'), ['d']);
  assert.deepEqual(CausalGraph.ancestors(g, 'd'), ['a', 'b', 'c']);
  assert.deepEqual(CausalGraph.descendants(g, ['a', 'b']), ['d']);
  assert.deepEqual(CausalGraph.topologicalSort(g), ['a', 'b', 'c', 'd']);

  // Returned arrays are defensive copies.
  const p = CausalGraph.parents(g, 'd');
  p.push('mutated');
  assert.deepEqual(CausalGraph.parents(g, 'd'), ['a', 'b', 'c']);
});

test('prototype-key node IDs (__proto__, constructor, toString) are handled safely', () => {
  const m = model(
    ['__proto__', 'constructor', 'toString'],
    [['__proto__', 'constructor'], ['constructor', 'toString']]
  );
  const g = CausalGraph.buildGraph(m);
  assert.deepEqual(CausalGraph.topologicalSort(g), ['__proto__', 'constructor', 'toString']);
  assert.equal(CausalGraph.isDSeparated(g, '__proto__', 'toString', ['constructor']), true);
  assert.equal(CausalGraph.isDSeparated(g, '__proto__', 'toString', []), false);
  const digest = CausalGraph.graphDigest(g);
  assert.match(digest, /^[0-9a-f]{64}$/);
});

test('d-separation: chain (A -> B -> C)', () => {
  const g = CausalGraph.buildGraph(model(['A', 'B', 'C'], [['A', 'B'], ['B', 'C']]));
  assert.equal(CausalGraph.isDSeparated(g, 'A', 'C', ['B']), true);
  assert.equal(CausalGraph.isDSeparated(g, 'A', 'C', []), false);
});

test('d-separation: fork (A <- B -> C)', () => {
  const g = CausalGraph.buildGraph(model(['A', 'B', 'C'], [['B', 'A'], ['B', 'C']]));
  assert.equal(CausalGraph.isDSeparated(g, 'A', 'C', ['B']), true);
  assert.equal(CausalGraph.isDSeparated(g, 'A', 'C', []), false);
});

test('d-separation: collider (A -> B <- C) and descendant (B -> D)', () => {
  const g = CausalGraph.buildGraph(model(['A', 'B', 'C', 'D'], [['A', 'B'], ['C', 'B'], ['B', 'D']]));
  assert.equal(CausalGraph.isDSeparated(g, 'A', 'C', []), true);
  assert.equal(CausalGraph.isDSeparated(g, 'A', 'C', ['B']), false);
  assert.equal(CausalGraph.isDSeparated(g, 'A', 'C', ['D']), false);

  const undir = CausalGraph.undirectedPaths(g, 'A', 'C');
  assert.equal(undir.truncated, false);
  assert.deepEqual(undir.paths, [
    {
      nodes: ['A', 'B', 'C'],
      directions: ['forward', 'backward'],
      nodeKinds: ['endpoint', 'collider', 'endpoint']
    }
  ]);
});

test('M-bias: empty set is valid; conditioning on collider M opens bias path', () => {
  const m = model(
    [
      { id: 'U1', role: 'context', observed: false },
      { id: 'U2', role: 'context', observed: false },
      { id: 'M', role: 'context', observed: true },
      { id: 'T', role: 'intervention', observed: true },
      { id: 'Y', role: 'outcome', observed: true }
    ],
    [['U1', 'T'], ['U1', 'M'], ['U2', 'M'], ['U2', 'Y'], ['T', 'Y']]
  );
  const analysis = CausalGraph.analyzeBackdoor(m, 'T', 'Y');
  assert.equal(analysis.identifiable, true);
  assert.equal(analysis.blockedByDefault, true);
  assert.deepEqual(analysis.minimalAdjustmentSets, [[]]);
  assert.ok(analysis.colliders.includes('M'));
  assert.ok(analysis.mBiasWarnings.some((w) => w.collider === 'M'));

  const validEmpty = CausalGraph.isValidAdjustmentSet(m, 'T', 'Y', []);
  assert.equal(validEmpty.valid, true);
  assert.deepEqual(validEmpty.openedColliderPaths, []);

  const invalidM = CausalGraph.isValidAdjustmentSet(m, 'T', 'Y', ['M']);
  assert.equal(invalidM.valid, false);
  assert.ok(invalidM.openedColliderPaths.length > 0);
  assert.ok(invalidM.reasons.some((r) => r.code === 'opens_collider_path'));
});

test('classic backdoor confounding: observed vs unobserved confounder Z', () => {
  const obsModel = model(
    [
      { id: 'Z', role: 'context', observed: true },
      { id: 'T', role: 'intervention', observed: true },
      { id: 'Y', role: 'outcome', observed: true }
    ],
    [['Z', 'T'], ['Z', 'Y'], ['T', 'Y']]
  );
  const obsAnalysis = CausalGraph.analyzeBackdoor(obsModel, 'T', 'Y');
  assert.equal(obsAnalysis.identifiable, true);
  assert.equal(obsAnalysis.blockedByDefault, false);
  assert.deepEqual(obsAnalysis.confounders, ['Z']);
  assert.deepEqual(obsAnalysis.minimalAdjustmentSets, [['Z']]);
  assert.deepEqual(obsAnalysis.openBackdoorPaths, [['T', 'Z', 'Y']]);
  assert.equal(CausalGraph.isValidAdjustmentSet(obsModel, 'T', 'Y', ['Z']).valid, true);
  assert.equal(CausalGraph.isValidAdjustmentSet(obsModel, 'T', 'Y', []).valid, false);

  const unobsModel = model(
    [
      { id: 'Z', role: 'context', observed: false },
      { id: 'T', role: 'intervention', observed: true },
      { id: 'Y', role: 'outcome', observed: true }
    ],
    [['Z', 'T'], ['Z', 'Y'], ['T', 'Y']]
  );
  const unobsAnalysis = CausalGraph.analyzeBackdoor(unobsModel, 'T', 'Y');
  assert.equal(unobsAnalysis.identifiable, false);
  assert.equal(unobsAnalysis.reason, 'unobserved_confounding');
  assert.deepEqual(unobsAnalysis.unobservedConfounders, ['Z']);
  assert.deepEqual(unobsAnalysis.unblockedBackdoorPaths, [['T', 'Z', 'Y']]);

  const useUnobs = CausalGraph.isValidAdjustmentSet(unobsModel, 'T', 'Y', ['Z']);
  assert.equal(useUnobs.valid, false);
  assert.deepEqual(useUnobs.usesUnobserved, ['Z']);
});

test('post-treatment / mediator conditioning is rejected', () => {
  const m = model(
    [
      { id: 'T', role: 'intervention', observed: true },
      { id: 'M', role: 'mediator', observed: true },
      { id: 'Y', role: 'outcome', observed: true }
    ],
    [['T', 'M'], ['M', 'Y']]
  );
  const check = CausalGraph.isValidAdjustmentSet(m, 'T', 'Y', ['M']);
  assert.equal(check.valid, false);
  assert.equal(check.includesDescendantOfTreatment, true);
  assert.deepEqual(check.mediatorBiasNodes, ['M']);

  const checkT = CausalGraph.isValidAdjustmentSet(m, 'T', 'Y', ['T']);
  assert.equal(checkT.valid, false);
  assert.equal(checkT.includesTreatmentOrOutcome, true);

  const checkY = CausalGraph.isValidAdjustmentSet(m, 'T', 'Y', ['Y']);
  assert.equal(checkY.valid, false);
  assert.equal(checkY.includesTreatmentOrOutcome, true);
});

test('analyzeBackdoor greedy fallback handles > maxCandidates cleanly', () => {
  const nodes = [
    { id: 'T', role: 'intervention', observed: true },
    { id: 'Y', role: 'outcome', observed: true }
  ];
  const edges = [['T', 'Y']];
  for (let i = 0; i < 16; i += 1) {
    const cid = 'C' + String(i).padStart(2, '0');
    nodes.push({ id: cid, role: 'context', observed: true });
    edges.push([cid, 'T']);
    edges.push([cid, 'Y']);
  }
  const m = model(nodes, edges);
  const analysis = CausalGraph.analyzeBackdoor(m, 'T', 'Y');
  assert.equal(analysis.searchTruncated, true);
  assert.equal(analysis.identifiable, true);
  assert.equal(analysis.minimalAdjustmentSets.length, 1);
  assert.equal(analysis.minimalAdjustmentSets[0].length, 16);
});

test('greedy fallback returns strictly minimal sets on M-bias > 14 candidates', () => {
  const nodes = [
    { id: 'T', role: 'intervention', observed: true },
    { id: 'Y', role: 'outcome', observed: true },
    { id: 'C', role: 'context', observed: true },
    { id: 'U1', role: 'context', observed: false },
    { id: 'U2', role: 'context', observed: false },
    { id: 'A_col', role: 'context', observed: true },
    { id: 'Z_blk', role: 'context', observed: true }
  ];
  const edges = [
    ['T', 'Y'],
    ['C', 'T'],
    ['C', 'Y'],
    ['U1', 'T'],
    ['U1', 'A_col'],
    ['U2', 'A_col'],
    ['U2', 'Z_blk'],
    ['Z_blk', 'Y']
  ];
  for (let i = 0; i < 12; i += 1) {
    nodes.push({ id: 'X' + String(i).padStart(2, '0'), role: 'context', observed: true });
  }
  const m = model(nodes, edges);
  const analysis = CausalGraph.analyzeBackdoor(m, 'T', 'Y');
  assert.equal(analysis.searchTruncated, true);
  assert.equal(analysis.identifiable, true);
  assert.deepEqual(analysis.minimalAdjustmentSets, [['C']]);

  // Verify antichain property: no returned set is a strict superset of another.
  for (let i = 0; i < analysis.minimalAdjustmentSets.length; i += 1) {
    for (let j = 0; j < analysis.minimalAdjustmentSets.length; j += 1) {
      if (i === j) continue;
      const a = analysis.minimalAdjustmentSets[i];
      const bSet = new Set(analysis.minimalAdjustmentSets[j]);
      assert.equal(
        a.length <= bSet.size && a.every((id) => bSet.has(id)),
        false,
        `Found non-minimal superset: ${JSON.stringify(analysis.minimalAdjustmentSets[j])} contains ${JSON.stringify(a)}`
      );
    }
  }
});

test('confounder classification excludes ancestors of T reaching Y only through T', () => {
  const m = model(
    [
      { id: 'U', role: 'context', observed: true },
      { id: 'W', role: 'context', observed: true },
      { id: 'T', role: 'intervention', observed: true },
      { id: 'Y', role: 'outcome', observed: true }
    ],
    [['U', 'W'], ['W', 'T'], ['T', 'Y'], ['U', 'Y']]
  );
  const analysis = CausalGraph.analyzeBackdoor(m, 'T', 'Y');
  assert.equal(analysis.identifiable, true);
  assert.deepEqual(analysis.confounders, ['U']);
});

test('bitmask overflow guard clamps maxCandidates <= 30', () => {
  const nodes = [
    { id: 'T', role: 'intervention', observed: true },
    { id: 'Y', role: 'outcome', observed: true },
    { id: 'C', role: 'context', observed: true }
  ];
  const edges = [['T', 'Y'], ['C', 'T'], ['C', 'Y']];
  for (let i = 0; i < 31; i += 1) {
    nodes.push({ id: 'X' + String(i).padStart(2, '0'), role: 'context', observed: true });
  }
  const m = model(nodes, edges);
  const analysis = CausalGraph.analyzeBackdoor(m, 'T', 'Y', { maxCandidates: 35 });
  assert.equal(analysis.searchTruncated, true);
  assert.equal(analysis.identifiable, true);
  assert.deepEqual(analysis.minimalAdjustmentSets, [['C']]);
});

test('reviewModel produces unique diagnostic IDs for distinct M-bias paths sharing a collider', () => {
  const m = model(
    [
      { id: 'T', role: 'intervention', observed: true },
      { id: 'Y', role: 'outcome', observed: true },
      { id: 'U1', role: 'context', observed: false },
      { id: 'U2', role: 'context', observed: false },
      { id: 'U3', role: 'context', observed: false },
      { id: 'M', role: 'context', observed: true }
    ],
    [['T', 'Y'], ['U1', 'T'], ['U1', 'M'], ['U2', 'M'], ['U2', 'Y'], ['U3', 'M'], ['U3', 'Y']]
  );
  const review = CausalGraph.reviewModel(m);
  const mBias = review.diagnostics.filter((d) => d.category === 'm_bias');
  assert.equal(mBias.length, 2);
  const ids = new Set(mBias.map((d) => d.id));
  assert.equal(ids.size, 2);
});

test('directedPaths and undirectedPaths respect maxPaths truncation accurately', () => {
  const g = CausalGraph.buildGraph(
    model(['S', 'A', 'B', 'T'], [['S', 'A'], ['A', 'T'], ['S', 'B'], ['B', 'T']])
  );
  const exact = CausalGraph.directedPaths(g, 'S', 'T', { maxPaths: 2 });
  assert.equal(exact.paths.length, 2);
  assert.equal(exact.truncated, false);

  const cut = CausalGraph.directedPaths(g, 'S', 'T', { maxPaths: 1 });
  assert.equal(cut.paths.length, 1);
  assert.equal(cut.truncated, true);
});

test('seeded engine.seed() graph: topologicalSort, directedPaths, backdoor, reviewModel', () => {
  const seed = CausalEngine.seed();
  const order = CausalGraph.topologicalSort(seed);
  assert.equal(order.length, 6);
  assert.ok(order.indexOf('ads') < order.indexOf('awareness'));
  assert.ok(order.indexOf('awareness') < order.indexOf('revenue'));
  assert.ok(order.indexOf('revenue') < order.indexOf('profit'));

  const dp = CausalGraph.directedPaths(seed, 'ads', 'profit');
  assert.equal(dp.truncated, false);
  assert.deepEqual(dp.paths, [
    ['ads', 'awareness', 'revenue', 'profit'],
    ['ads', 'profit']
  ]);

  const bd = CausalGraph.analyzeBackdoor(seed, 'ads', 'profit');
  assert.equal(bd.identifiable, true);
  assert.equal(bd.blockedByDefault, true);
  assert.deepEqual(bd.minimalAdjustmentSets, [[]]);
  assert.deepEqual(bd.mediators, ['awareness', 'revenue']);

  const review = CausalGraph.reviewModel(seed);
  assert.equal(review.source, 'rules');
  assert.equal(review.summary.errors, 0);
  assert.match(review.disclaimer, /does not prove|do not prove/i);
  assert.ok(review.diagnostics.some((d) => d.category === 'context_vs_intervention'));
  assert.ok(review.diagnostics.some((d) => d.category === 'log_domain'));
  assert.ok(review.diagnostics.some((d) => d.category === 'provenance'));

  const edgeReview = CausalGraph.reviewEdge(seed, 'e2');
  assert.equal(edgeReview.source, 'rules');
  assert.ok(edgeReview.diagnostics.some((d) => d.category === 'log_domain'));

  const nodeReview = CausalGraph.reviewNode(seed, 'awareness');
  assert.equal(nodeReview.source, 'rules');
  assert.ok(nodeReview.diagnostics.every((d) => d.subject.id === 'awareness' || d.subject.id.includes('awareness')));
});

test('reviewModel detects endogenous interventions, role anomalies, provenance gaps, and stale receipts', () => {
  const m = {
    schemaVersion: 1,
    nodes: [
      { id: 'season', name: 'Season', role: 'context', observed: true, provenance: { sourceType: 'assumption', citation: '', strength: 'low' } },
      { id: 'ads', name: 'Ads', role: 'intervention', observed: true, provenance: { sourceType: 'literature', citation: '', strength: 'medium' } },
      { id: 'lone_med', name: 'Lone mediator', role: 'mediator', observed: true, provenance: { sourceType: 'literature', citation: 'Smith 2024', strength: 'high' } },
      { id: 'obj', name: 'Obj', role: 'objective', observed: true, provenance: { sourceType: 'experiment', citation: 'Exp 2025-A', strength: 'low' } },
      { id: 'after', name: 'After', role: 'outcome', observed: true, provenance: { sourceType: 'assumption', citation: '', strength: 'low' } }
    ],
    edges: [
      {
        id: 'e1',
        from: 'season',
        to: 'ads',
        transform: 'linear',
        provenance: { sourceType: 'observational_estimate', citation: 'Internal Q3', strength: 'high' },
        empiricalReceipt: { graphDigest: '0'.repeat(64) }
      },
      { id: 'e2', from: 'ads', to: 'obj', transform: 'log', scale: 10 },
      { id: 'e3', from: 'obj', to: 'after', transform: 'linear' }
    ]
  };
  const review = CausalGraph.reviewModel(m);
  const cats = new Set(review.diagnostics.map((d) => d.category));
  assert.ok(cats.has('endogenous_intervention'));
  assert.ok(cats.has('role_anomaly'));
  assert.ok(cats.has('provenance_citation'));
  assert.ok(cats.has('stale_receipt'));
  assert.ok(cats.has('log_domain'));
  assert.ok(review.diagnostics.some((d) => d.id === 'prov-weak:node:obj' && d.severity === 'warning'));
  assert.ok(review.diagnostics.some((d) => d.id === 'prov-assumption:node:season' && d.severity === 'info'));
  assert.equal(review.diagnostics.some((d) => d.subject.id === 'lone_med' && d.category.startsWith('provenance')), false);
  assert.equal(review.diagnostics.some((d) => d.subject.id === 'e1' && d.category.startsWith('provenance')), false);
  assert.ok(review.diagnostics.some((d) => d.id === 'log-domain:e2' && d.detail.includes('scale=10')));
});

test('graphDigest matches node:crypto SHA-256, is layout-invariant, and tracks semantic edits', () => {
  const seed = CausalEngine.seed();
  const expectedPayload = {
    nodes: seed.nodes
      .map((n) => ({ id: n.id, role: n.role, observed: n.observed !== false }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    edges: seed.edges
      .map((e) => ({ from: e.from, to: e.to, transform: e.transform }))
      .sort((a, b) =>
        a.from !== b.from ? (a.from < b.from ? -1 : 1) : a.to !== b.to ? (a.to < b.to ? -1 : 1) : 0
      )
  };
  const expectedHex = crypto.createHash('sha256').update(JSON.stringify(expectedPayload), 'utf8').digest('hex');
  const d1 = CausalGraph.graphDigest(seed);
  assert.equal(d1, expectedHex);

  // Move coordinates, reorder arrays, add v1 layout/zoom/notes => identical digest.
  const moved = CausalEngine.clone(seed);
  moved.nodes.reverse();
  moved.edges.reverse();
  for (const n of moved.nodes) {
    n.x += 500;
    n.y -= 200;
    n.note = 'Changed note ₹';
  }
  moved.layout = { positions: { ads: { x: 999, y: 888 } }, viewport: { zoom: 2.5 } };
  assert.equal(CausalGraph.graphDigest(moved), d1);

  // Changing observed flag alters digest.
  const obsChanged = CausalEngine.clone(seed);
  obsChanged.nodes.find((n) => n.id === 'season').observed = false;
  assert.notEqual(CausalGraph.graphDigest(obsChanged), d1);

  // Changing edge transform alters digest.
  const edgeChanged = CausalEngine.clone(seed);
  edgeChanged.edges.find((e) => e.id === 'e1').transform = 'log';
  assert.notEqual(CausalGraph.graphDigest(edgeChanged), d1);

  // Multi-byte Unicode SHA-256 sanity via node ID.
  const uni = model([{ id: '₹_rev', role: 'outcome', observed: true }], []);
  const uniExpected = crypto
    .createHash('sha256')
    .update(JSON.stringify({ nodes: [{ id: '₹_rev', role: 'outcome', observed: true }], edges: [] }), 'utf8')
    .digest('hex');
  assert.equal(CausalGraph.graphDigest(uni), uniExpected);
});
