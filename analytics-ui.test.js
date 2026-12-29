'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const Engine = require('./engine.js');
const Graph = require('./causal-graph.js');
const Analysis = require('./analysis.js');
const Store = require('./workspace-store.js');
const UI = require('./analytics-ui.js');

const HOSTILE = '<img src=x onerror=alert(1)><script>alert("xss")</script>';

function assertSafeMarkup(html, label) {
  assert.equal(/<script\b/i.test(html), false, `${label}: raw <script tag found`);
  assert.equal(/<img\b/i.test(html), false, `${label}: raw <img tag found`);
  assert.equal(/<[^>]+\bonerror\s*=/i.test(html), false, `${label}: raw onerror attribute found`);
  assert.equal(html.includes('\u2014'), false, `${label}: em dash found in rendered markup`);
  assert.equal(/box-shadow/i.test(html), false, `${label}: inline box-shadow found`);
  assert.equal(/gradient\(/i.test(html), false, `${label}: inline gradient found`);
  assert.equal(/border-(?:left|right|top|bottom)?-?width:\s*[2-9]/i.test(html), false, `${label}: thick border found`);
}

function makeSeedV1() {
  return Store.createSeedModelV1();
}

/* -------------------------------------------------------------------------
 * 1. Formatters & Escaping
 * ------------------------------------------------------------------------- */

test('UMD exports complete CausalAnalyticsUI API', () => {
  const expected = [
    'SENSITIVITY_LABEL',
    'ILLUSTRATIVE_DISCLOSURE',
    'esc',
    'formatValue',
    'formatDelta',
    'renderDiagnosticsPanel',
    'analyzeBackdoorView',
    'renderBackdoorPanel',
    'renderAttributionWaterfall',
    'buildDefaultSensitivityTargets',
    'buildIllustrativeSensitivityTargets',
    'renderSensitivityPanel',
  ];
  for (const key of expected) {
    assert.ok(key in UI, `Missing export: ${key}`);
  }
  assert.equal(UI.SENSITIVITY_LABEL, Analysis.SENSITIVITY_LABEL);
});

test('esc, formatValue, and formatDelta match Counterfactual conventions', () => {
  assert.equal(
    UI.esc(HOSTILE),
    '&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'
  );
  assert.equal(UI.esc("a'b&c"), 'a&#39;b&amp;c');

  assert.equal(UI.formatValue(97, '₹ Cr'), '₹97 Cr');
  assert.equal(UI.formatValue(38.8, '₹ Cr'), '₹38.8 Cr');
  assert.equal(UI.formatValue(104.5474, '₹ Cr'), '₹104.55 Cr');
  assert.equal(UI.formatValue(-6.8, '₹ Cr'), '−₹6.8 Cr');
  assert.equal(UI.formatValue(75, '%'), '75%');
  assert.equal(UI.formatValue(1, 'index'), '1.0');
  assert.equal(UI.formatValue(56.3093, 'index'), '56.31');
  assert.equal(UI.formatValue(NaN, '₹ Cr'), 'N/A');
  assert.equal(UI.formatValue(null, '₹ Cr'), 'N/A');
  assert.equal(UI.formatValue(undefined, '%'), 'N/A');

  assert.equal(UI.formatDelta(8, '₹ Cr'), '+₹8 Cr');
  assert.equal(UI.formatDelta(3.2, '₹ Cr'), '+₹3.2 Cr');
  assert.equal(UI.formatDelta(-10, '₹ Cr'), '−₹10 Cr');
  assert.equal(UI.formatDelta(-6.8, '₹ Cr', true), '− ₹6.8 Cr');
  assert.equal(UI.formatDelta(0.001, '₹ Cr'), '₹0 Cr');
  assert.equal(UI.formatDelta(0, '₹ Cr'), '₹0 Cr');
  assert.equal(UI.formatDelta(NaN, '₹ Cr'), 'N/A');
});

/* -------------------------------------------------------------------------
 * 2. Diagnostics Panel
 * ------------------------------------------------------------------------- */

test('renderDiagnosticsPanel renders seeded model review with rules badge and navigation buttons', () => {
  const model = makeSeedV1();
  const review = Graph.reviewModel(model);
  const html = UI.renderDiagnosticsPanel(review, model);

  assert.match(html, /Rules-based structural review/);
  assert.doesNotMatch(html, /\bAI reviewer\b|\bAI-powered\b/i);
  assert.match(html, /Errors/);
  assert.match(html, /Warnings/);
  assert.match(html, /Notes/);
  assert.match(html, /Rules-based graph checks inspect DAG structure and metadata only/);
  assert.match(html, /data-diag-kind="node"/);
  assert.match(html, /data-diag-kind="edge"/);
  assert.match(html, /Inspect Brand awareness/);
  assert.match(html, /<div class="diag-row-head"><div class="diag-row-meta">[\s\S]*?<div class="diag-row-actions">[\s\S]*?<\/div><\/div><div class="diag-row-title">/);
  assertSafeMarkup(html, 'seeded diagnostics');

  // Compact mode truncates to maxItems and displays truncation notice
  const compactHtml = UI.renderDiagnosticsPanel(review, model, { compact: true, maxItems: 5 });
  assert.match(compactHtml, /diag-compact/);
  const rowMatches = compactHtml.match(/class="diag-row /g) || [];
  assert.equal(rowMatches.length, 5);
  assert.match(compactHtml, /Showing 5 of \d+ diagnostics\./);
  assertSafeMarkup(compactHtml, 'compact diagnostics');

  // filterSeverity: 'issues' excludes pure info rows
  const issuesHtml = UI.renderDiagnosticsPanel(review, model, { filterSeverity: 'issues' });
  assert.doesNotMatch(issuesHtml, /diag-sev-info/);
  assert.match(issuesHtml, /No errors or warnings matched the active filter\./);
  assertSafeMarkup(issuesHtml, 'issues filter diagnostics');
});

test('renderDiagnosticsPanel handles unobserved confounder, M-bias, stale receipt, sorting, and XSS', () => {
  // Unobserved confounder model
  const confModel = {
    nodes: [
      { id: 'u', name: 'Demand shock', role: 'context', observed: false, base: 0 },
      { id: 't', name: 'Price', role: 'intervention', base: 10 },
      { id: 'y', name: 'Sales', role: 'outcome', base: 100 },
    ],
    edges: [
      { id: 'e_ut', from: 'u', to: 't', coefficient: 1, transform: 'linear' },
      { id: 'e_uy', from: 'u', to: 'y', coefficient: 2, transform: 'linear' },
      { id: 'e_ty', from: 't', to: 'y', coefficient: -1, transform: 'linear' },
    ],
  };
  const confReview = Graph.reviewModel(confModel);
  const confHtml = UI.renderDiagnosticsPanel(confReview, confModel);
  assert.match(confHtml, /Unobserved confounding/);
  assert.match(confHtml, /not backdoor-identifiable/);
  assert.match(confHtml, /diag-sev-warning/);
  assertSafeMarkup(confHtml, 'unobserved confounder diagnostics');

  // M-bias collider model
  const mBiasModel = {
    nodes: [
      { id: 'u1', name: 'Latent A', role: 'context', observed: false, base: 0 },
      { id: 'u2', name: 'Latent B', role: 'context', observed: false, base: 0 },
      { id: 'm', name: 'Collider M', role: 'context', observed: true, base: 0 },
      { id: 't', name: 'Treatment', role: 'intervention', base: 0 },
      { id: 'y', name: 'Outcome', role: 'outcome', base: 0 },
    ],
    edges: [
      { id: 'e1', from: 'u1', to: 't', coefficient: 1, transform: 'linear' },
      { id: 'e2', from: 'u1', to: 'm', coefficient: 1, transform: 'linear' },
      { id: 'e3', from: 'u2', to: 'm', coefficient: 1, transform: 'linear' },
      { id: 'e4', from: 'u2', to: 'y', coefficient: 1, transform: 'linear' },
      { id: 'e5', from: 't', to: 'y', coefficient: 1, transform: 'linear' },
    ],
  };
  const mBiasReview = Graph.reviewModel(mBiasModel);
  const mBiasHtml = UI.renderDiagnosticsPanel(mBiasReview, mBiasModel);
  assert.match(mBiasHtml, /M-bias \/ collider/);
  assert.match(mBiasHtml, /Avoid conditioning on collider/);
  assertSafeMarkup(mBiasHtml, 'M-bias diagnostics');

  // Stale empiricalReceipt + hostile names
  const staleModel = {
    nodes: [
      { id: 't', name: HOSTILE, role: 'intervention', base: 0 },
      { id: 'y', name: 'Outcome <b>Y</b>', role: 'outcome', base: 0 },
    ],
    edges: [
      {
        id: 'e_ty',
        from: 't',
        to: 'y',
        coefficient: 1,
        transform: 'linear',
        empiricalReceipt: { graphDigest: 'deadbeef00001111' },
      },
    ],
  };
  const staleReview = Graph.reviewModel(staleModel);
  // Inject a synthetic error item to verify sorting (error before warning before info)
  const mixedReview = {
    ...staleReview,
    diagnostics: staleReview.diagnostics.concat([
      {
        id: 'synthetic-err',
        severity: 'error',
        category: 'graph_validity',
        subject: { type: 'node', id: 't' },
        title: 'Synthetic error ' + HOSTILE,
        detail: 'Verify error sorts first.',
      },
    ]),
  };
  const staleHtml = UI.renderDiagnosticsPanel(mixedReview, staleModel);
  assert.match(staleHtml, /Stale receipt/);
  assert.match(staleHtml, /deadbeef0000/);
  const errIdx = staleHtml.indexOf('diag-sev-error');
  const warnIdx = staleHtml.indexOf('diag-sev-warning');
  const infoIdx = staleHtml.indexOf('diag-sev-info');
  assert.ok(errIdx > 0 && warnIdx > errIdx && infoIdx > warnIdx, 'Expected error -> warning -> info ordering');
  assertSafeMarkup(staleHtml, 'stale receipt + XSS diagnostics');
  assert.match(staleHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);

  // Null reviewResult degrades cleanly
  const emptyHtml = UI.renderDiagnosticsPanel(null, staleModel);
  assert.match(emptyHtml, /No diagnostic report available/);
  assertSafeMarkup(emptyHtml, 'null diagnostics');
});

/* -------------------------------------------------------------------------
 * 3. Backdoor & Adjustment-Set Panel
 * ------------------------------------------------------------------------- */

test('renderBackdoorPanel handles seeded model, confounder, unobserved confounder, M-bias, and mediator', () => {
  const seed = makeSeedV1();
  const seedView = UI.analyzeBackdoorView(seed, 'ads', 'profit');
  assert.equal(seedView.ok, true);
  assert.equal(seedView.hasDirectedPath, true);
  assert.equal(seedView.analysis.identifiable, true);
  const seedHtml = UI.renderBackdoorPanel(seed, 'ads', 'profit');
  assert.match(seedHtml, /Identifiable \(structural\)/);
  assert.match(seedHtml, /Empty set \(no adjustment needed\)/);
  assert.match(seedHtml, /Do not adjust for mediators/);
  assert.match(seedHtml, /data availability/);
  assert.match(seedHtml, /empirical identification/);
  assertSafeMarkup(seedHtml, 'seeded backdoor');

  // Custom adjustment on mediator (awareness) is rejected
  const medHtml = UI.renderBackdoorPanel(seed, 'ads', 'profit', ['awareness']);
  assert.match(medHtml, /Invalid adjustment set/);
  assert.match(medHtml, /mediator/i);
  assert.match(medHtml, /Full-DAG d-separation:/);
  assertSafeMarkup(medHtml, 'mediator adjustment');

  // Classic observed confounder Z -> T, Z -> Y
  const obsConf = {
    nodes: [
      { id: 'z', name: 'Seasonality Z', role: 'context', observed: true, base: 0 },
      { id: 't', name: 'Discount', role: 'intervention', base: 0 },
      { id: 'y', name: 'Margin', role: 'outcome', base: 0 },
    ],
    edges: [
      { id: 'e1', from: 'z', to: 't', coefficient: 1, transform: 'linear' },
      { id: 'e2', from: 'z', to: 'y', coefficient: 2, transform: 'linear' },
      { id: 'e3', from: 't', to: 'y', coefficient: -1, transform: 'linear' },
    ],
  };
  const obsHtml = UI.renderBackdoorPanel(obsConf, 't', 'y', ['z']);
  assert.match(obsHtml, /Identifiable \(structural\)/);
  assert.match(obsHtml, /\{Seasonality Z\}/);
  assert.match(obsHtml, /Valid adjustment set/);
  assertSafeMarkup(obsHtml, 'observed confounder');

  // Unobserved confounder U -> T, U -> Y
  const latConf = {
    nodes: [
      { id: 'u', name: 'Unobserved U', role: 'context', observed: false, base: 0 },
      { id: 't', name: 'Treatment', role: 'intervention', base: 0 },
      { id: 'y', name: 'Outcome', role: 'outcome', base: 0 },
    ],
    edges: [
      { id: 'e1', from: 'u', to: 't', coefficient: 1, transform: 'linear' },
      { id: 'e2', from: 'u', to: 'y', coefficient: 1, transform: 'linear' },
      { id: 'e3', from: 't', to: 'y', coefficient: 1, transform: 'linear' },
    ],
  };
  const latHtml = UI.renderBackdoorPanel(latConf, 't', 'y');
  assert.match(latHtml, /Not backdoor-identifiable/);
  assert.match(latHtml, /Unobserved U/);
  assert.match(latHtml, /Unblocked backdoor paths/);
  assertSafeMarkup(latHtml, 'unobserved confounder backdoor');

  // M-bias collider: empty set valid; conditioning on collider M rejected
  const mBias = {
    nodes: [
      { id: 'u1', name: 'U1', role: 'context', observed: false, base: 0 },
      { id: 'u2', name: 'U2', role: 'context', observed: false, base: 0 },
      { id: 'm', name: 'Collider M', role: 'context', observed: true, base: 0 },
      { id: 't', name: 'Treatment', role: 'intervention', base: 0 },
      { id: 'y', name: 'Outcome', role: 'outcome', base: 0 },
    ],
    edges: [
      { id: 'e1', from: 'u1', to: 't', coefficient: 1, transform: 'linear' },
      { id: 'e2', from: 'u1', to: 'm', coefficient: 1, transform: 'linear' },
      { id: 'e3', from: 'u2', to: 'm', coefficient: 1, transform: 'linear' },
      { id: 'e4', from: 'u2', to: 'y', coefficient: 1, transform: 'linear' },
      { id: 'e5', from: 't', to: 'y', coefficient: 1, transform: 'linear' },
    ],
  };
  const mHtml = UI.renderBackdoorPanel(mBias, 't', 'y', ['m']);
  assert.match(mHtml, /Empty set \(no adjustment needed\)/);
  assert.match(mHtml, /M-bias \/ collider warnings/);
  assert.match(mHtml, /Invalid adjustment set/);
  assert.match(mHtml, /collider/i);
  assertSafeMarkup(mHtml, 'M-bias backdoor');
});

test('renderBackdoorPanel handles disconnected, same-node, missing-node, unknown custom ID, and XSS', () => {
  const disconnected = {
    nodes: [
      { id: 'a', name: HOSTILE, role: 'intervention', base: 0 },
      { id: 'b', name: 'Isolated B', role: 'outcome', base: 0 },
    ],
    edges: [],
  };
  const discView = UI.analyzeBackdoorView(disconnected, 'a', 'b');
  assert.equal(discView.ok, true);
  assert.equal(discView.hasDirectedPath, false);
  const discHtml = UI.renderBackdoorPanel(disconnected, 'a', 'b', ['nonexistent']);
  assert.match(discHtml, /No directed causal path exists/);
  assert.match(discHtml, /Invalid adjustment set/);
  assert.match(discHtml, /nonexistent/);
  assertSafeMarkup(discHtml, 'disconnected + XSS backdoor');

  const sameView = UI.analyzeBackdoorView(disconnected, 'a', 'a');
  assert.equal(sameView.ok, false);
  assert.equal(sameView.errorCode, 'same_node');
  const sameHtml = UI.renderBackdoorPanel(disconnected, 'a', 'a');
  assert.match(sameHtml, /must be distinct variables/);
  assertSafeMarkup(sameHtml, 'same-node backdoor');

  const missHtml = UI.renderBackdoorPanel(disconnected, 'missing', 'b');
  assert.match(missHtml, /Select both a valid treatment variable/);
  assertSafeMarkup(missHtml, 'missing-node backdoor');
});

/* -------------------------------------------------------------------------
 * 4. Attribution Waterfall
 * ------------------------------------------------------------------------- */

test('renderAttributionWaterfall renders Campaign sign conflict, Distribution push, and Reference empty state', () => {
  const seed = Engine.seed();

  // Campaign: Revenue +8, Net contribution +3.2 and -10 => -6.8
  const campDetail = Analysis.evaluateDetailed(seed, { ads: 10 });
  const campConflict = Analysis.explainSignConflict(campDetail, null, 'revenue', 'profit');

  const revHtml = UI.renderAttributionWaterfall(campDetail, campConflict, seed, 'revenue', 'Campaign');
  assert.match(revHtml, /\+₹8 Cr/);
  assert.match(revHtml, /₹97 Cr → ₹105 Cr/);
  assert.match(revHtml, /Exact directed paths/);
  assert.match(revHtml, /Exact sum verified/);
  assertSafeMarkup(revHtml, 'campaign revenue waterfall');

  const profHtml = UI.renderAttributionWaterfall(campDetail, campConflict, seed, 'profit', 'Campaign');
  assert.match(profHtml, /\+₹3\.2 Cr/);
  assert.match(profHtml, /−₹10 Cr/);
  assert.match(profHtml, /−₹6\.8 Cr/);
  assert.match(profHtml, /Advertising → Brand awareness → Revenue → Net contribution/);
  assert.match(profHtml, /Advertising → Net contribution/);
  assert.match(profHtml, /wf-bar-pos/);
  assert.match(profHtml, /wf-bar-neg/);
  assert.match(profHtml, /Opposite-sign effect detected/);
  assert.match(profHtml, /Conditional on assumed structural equations/);
  assert.match(profHtml, /Exact sum verified/);
  assert.match(profHtml, /do\(ads = 10\)/);
  assertSafeMarkup(profHtml, 'campaign profit waterfall');

  // Distribution push: 56.31 / 104.55 / 36.82
  const distDetail = Analysis.evaluateDetailed(seed, { ads: 5, distribution: 75 });
  const awHtml = UI.renderAttributionWaterfall(distDetail, null, seed, 'awareness', 'Distribution push');
  const dRevHtml = UI.renderAttributionWaterfall(distDetail, null, seed, 'revenue', 'Distribution push');
  const dProfHtml = UI.renderAttributionWaterfall(distDetail, null, seed, 'profit', 'Distribution push');
  assert.match(awHtml, /56\.31/);
  assert.match(dRevHtml, /₹104\.55 Cr/);
  assert.match(dProfHtml, /₹36\.82 Cr/);
  assertSafeMarkup(dProfHtml, 'distribution push waterfall');

  // Reference empty state
  const refDetail = Analysis.evaluateDetailed(seed, {});
  const refHtml = UI.renderAttributionWaterfall(refDetail, null, seed, 'profit', 'Reference');
  assert.match(refHtml, /Reference baseline has no active overrides/);
  assertSafeMarkup(refHtml, 'reference empty waterfall');
});

test('renderAttributionWaterfall discloses Shapley attribution on shared nonlinear log edge and escapes XSS', () => {
  const nlModel = {
    nodes: [
      { id: 'x1', name: HOSTILE, role: 'intervention', unit: 'units', base: 0 },
      { id: 'x2', name: 'Channel B', role: 'intervention', unit: 'units', base: 0 },
      { id: 'mix', name: 'Combined reach', role: 'mediator', unit: 'index', base: 0 },
      { id: 'y', name: 'Outcome Y', role: 'outcome', unit: '₹ Cr', base: 10 },
    ],
    edges: [
      { id: 'e1', from: 'x1', to: 'mix', coefficient: 1, transform: 'linear' },
      { id: 'e2', from: 'x2', to: 'mix', coefficient: 1, transform: 'linear' },
      { id: 'e3', from: 'mix', to: 'y', coefficient: 10, transform: 'log', scale: 5 },
    ],
  };

  const detail = Analysis.evaluateDetailed(nlModel, { x1: 5, x2: 5 });
  assert.equal(detail.pathsByTarget.y.decompositionMode, 'shapley');
  assert.equal(detail.pathsByTarget.y.paths.length, 0);

  const html = UI.renderAttributionWaterfall(detail, null, nlModel, 'y', HOSTILE);
  assert.match(html, /Exact Shapley root attribution/);
  assert.match(html, /Nonlinear interaction/);
  assert.match(html, /Shapley root/);
  assert.match(html, /Channel B → Outcome Y/);
  assert.match(html, /Exact sum verified/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assertSafeMarkup(html, 'shapley nonlinear + XSS waterfall');
});

/* -------------------------------------------------------------------------
 * 5. Sensitivity Target Builders & Tornado Panel
 * ------------------------------------------------------------------------- */

test('buildDefaultSensitivityTargets extracts only user-defined bounds and never invents ranges', () => {
  const seed = makeSeedV1();
  assert.deepEqual(UI.buildDefaultSensitivityTargets(seed), []);

  const bounded = Engine.clone(seed);
  bounded.edges.find((e) => e.id === 'e5').bounds = [0.25, 0.55];
  bounded.edges.find((e) => e.id === 'e2').scaleBounds = { min: 3, max: 8 };
  bounded.nodes.find((n) => n.id === 'revenue').bounds = [90, 105];

  const targets = UI.buildDefaultSensitivityTargets(bounded);
  assert.deepEqual(targets, [
    { kind: 'edge_scale', id: 'e2', range: [3, 8] },
    { kind: 'edge_coefficient', id: 'e5', range: [0.25, 0.55] },
    { kind: 'node_base', id: 'revenue', range: [90, 105] },
  ]);
});

test('buildIllustrativeSensitivityTargets creates disclosed ±25% ranges respecting signs and log scales', () => {
  const seed = makeSeedV1();
  const ill = UI.buildIllustrativeSensitivityTargets(seed);
  assert.equal(ill.isIllustrative, true);
  assert.equal(
    ill.disclosure,
    'Illustrative ±25% exploratory ranges chosen on demand; these are not evidence-backed bounds.'
  );
  const e6 = ill.targets.find((t) => t.kind === 'edge_coefficient' && t.id === 'e6');
  assert.deepEqual(e6.range, [-1.25, -0.75]);
  const e2Scale = ill.targets.find((t) => t.kind === 'edge_scale' && t.id === 'e2');
  assert.ok(e2Scale && e2Scale.range[0] > 0 && e2Scale.range[1] > e2Scale.range[0]);
});

test('renderSensitivityPanel renders empty state, sign flip, invalid log-domain rows, stale state, and required label', () => {
  const seed = makeSeedV1();

  // Empty state
  const emptyHtml = UI.renderSensitivityPanel(null, seed, { hasModelBounds: false });
  assert.match(emptyHtml, /Sensitivity bounds under the structural model \(not probabilistic confidence intervals\)/);
  assert.match(emptyHtml, /No finite parameter bounds are saved on this model/);
  assertSafeMarkup(emptyHtml, 'empty sensitivity');

  // Sign-flip + invalid log-domain entry preserved visibly
  const targets = [
    { kind: 'edge_coefficient', id: 'e5', range: [0.2, 2.0] }, // flips Campaign profit delta across 0
    { kind: 'node_base', id: 'ads', range: [12, 18] }, // breaks log domain on ads=10 (diff <= -5)
  ];
  const sens = Analysis.sensitivityAnalysis(seed, { ads: 10 }, 'profit', {
    mode: 'delta_from_reference',
    steps: 3,
    targets,
  });
  assert.equal(sens.invalidCount, 1);
  assert.equal(sens.entries.some((e) => e.valid && e.crossesZero), true);

  const html = UI.renderSensitivityPanel(sens, seed, {
    stale: true,
    sourceLabel: 'User-defined model bounds',
    scenarioName: 'Campaign',
    hasModelBounds: true,
  });

  assert.match(html, /Sensitivity bounds under the structural model \(not probabilistic confidence intervals\)/);
  assert.match(html, /Inputs changed since this sensitivity sweep ran\. Re-run to update\./);
  assert.match(html, /sens-stale/);
  assert.match(html, /Sign flip/);
  assert.match(html, /sens-invalid-row/);
  assert.match(html, /Invalid parameter ranges \(1\)/);
  assert.match(html, /\[12, 18\]/);
  assert.match(html, /requires a change greater than/i);
  assert.match(html, /Delta from reference/);
  assert.match(html, /Campaign/);
  assert.match(html, /User-defined model bounds/);
  assertSafeMarkup(html, 'sensitivity panel with sign flip, invalid row, and stale banner');
});
