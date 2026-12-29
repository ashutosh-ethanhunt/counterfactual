#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildStaticOffline, verifyStaticArtifact } from './build-static-offline.mjs';
import { findChromeExecutable, launchChrome, openTab } from './e2e-browser.mjs';

const require = createRequire(import.meta.url);
const CausalGraph = require('../causal-graph.js');
const CausalAnalysis = require('../analysis.js');
const CausalDataset = require('../dataset.js');
const CausalEstimator = require('../estimator.js');
const CausalOptimizer = require('../optimizer.js');
const CausalExperiment = require('../experiment.js');
const WorkspaceStore = require('../workspace-store.js');
const { STATIC_ALLOWLIST } = require('../server/http.js');

const __filename = fileURLToPath(import.meta.url);

function round(n, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function measureSync(fn) {
  const memBefore = process.memoryUsage();
  const t0 = performance.now();
  const result = fn();
  const elapsedMs = performance.now() - t0;
  const memAfter = process.memoryUsage();
  return {
    result,
    elapsedMs: round(elapsedMs, 2),
    heapUsedDeltaMB: round((memAfter.heapUsed - memBefore.heapUsed) / (1024 * 1024), 3),
    rssDeltaMB: round((memAfter.rss - memBefore.rss) / (1024 * 1024), 3)
  };
}

function buildLayeredDagModel(nodeCount) {
  // Construct a deterministic layered acyclic DAG with context confounders,
  // interventions, chained mediators, outcome, and objective.
  const nodes = [];
  const edges = [];
  const positions = {};

  const confCount = 3;
  const intervCount = 2;
  const outcomeIdx = nodeCount - 2;
  const objectiveIdx = nodeCount - 1;

  for (let i = 0; i < nodeCount; i += 1) {
    let id;
    let role;
    if (i < confCount) {
      id = `conf_${i}`;
      role = 'context';
    } else if (i < confCount + intervCount) {
      id = `int_${i - confCount}`;
      role = 'intervention';
    } else if (i === outcomeIdx) {
      id = 'outcome';
      role = 'outcome';
    } else if (i === objectiveIdx) {
      id = 'objective';
      role = 'objective';
    } else {
      id = `med_${i - confCount - intervCount}`;
      role = 'mediator';
    }
    nodes.push({
      id,
      name: id,
      role,
      unit: 'units',
      base: 10 + (i % 5),
      observed: true,
      note: 'Synthetic benchmark node',
      provenance: { sourceType: 'assumption', citation: '', strength: 'low', rationale: 'Benchmark', updatedAt: null }
    });
    positions[id] = { x: 80 + (i % 6) * 160, y: 80 + Math.floor(i / 6) * 110 };
  }

  let edgeSeq = 1;
  const addEdge = (from, to, coef) => {
    edges.push({
      id: `be_${edgeSeq++}`,
      from,
      to,
      coefficient: coef,
      transform: 'linear',
      note: 'Benchmark edge',
      provenance: { sourceType: 'assumption', citation: '', strength: 'low', rationale: 'Benchmark', updatedAt: null }
    });
  };

  // Confounders -> primary intervention int_0 and outcome
  for (let c = 0; c < confCount; c += 1) {
    addEdge(`conf_${c}`, 'int_0', 0.4 + c * 0.1);
    addEdge(`conf_${c}`, 'outcome', 0.6 + c * 0.15);
  }
  // Interventions -> first mediators -> layered chain -> outcome -> objective
  const firstMed = confCount + intervCount;
  const lastMed = outcomeIdx - 1;
  for (let k = 0; k < intervCount; k += 1) {
    addEdge(`int_${k}`, nodes[firstMed].id, 1.2 - k * 0.3);
    if (firstMed + 1 <= lastMed) {
      addEdge(`int_${k}`, nodes[firstMed + 1].id, 0.5);
    }
  }
  for (let m = firstMed; m < lastMed; m += 1) {
    addEdge(nodes[m].id, nodes[m + 1].id, 0.55);
    if (m + 2 <= lastMed && m % 3 === 0) {
      addEdge(nodes[m].id, nodes[m + 2].id, 0.2);
    }
  }
  addEdge(nodes[lastMed].id, 'outcome', 0.85);
  addEdge('outcome', 'objective', 0.65);
  addEdge('int_0', 'objective', -0.9); // direct cost for opposite-sign attribution

  return {
    schemaVersion: 1,
    meta: { id: `bench-dag-${nodeCount}`, title: `Benchmark DAG (${nodeCount} nodes)`, description: '', createdAt: null, updatedAt: null },
    provenance: { sourceType: 'assumption', citation: '', strength: 'low', rationale: 'Benchmark', updatedAt: null },
    nodes,
    edges,
    scenarios: [
      { id: 'reference', name: 'Reference', isReference: true, overrides: {} },
      { id: 'do_int0', name: 'Intervention', isReference: false, overrides: { int_0: { mode: 'do', value: 20 } } }
    ],
    layout: { positions, viewport: { zoom: 1, panX: 0, panY: 0 } }
  };
}

function buildEmpiricalBenchmarkDataset(rowCount) {
  const lines = ['unit_id,z1,z2,treatment,outcome'];
  // 4 binary strata (z1, z2) with strong overlap (30%-70% treated in every stratum)
  for (let i = 0; i < rowCount; i += 1) {
    const stratum = i % 4;
    const z1 = stratum & 1;
    const z2 = (stratum >> 1) & 1;
    const rankInStratum = Math.floor(i / 4) % 10;
    const treatedCutoff = z1 === 1 ? (z2 === 1 ? 7 : 6) : (z2 === 1 ? 4 : 3);
    const treated = rankInStratum < treatedCutoff ? 1 : 0;
    const noise = (((i * 13) % 11) - 5) * 0.2;
    const outcome = round(20 + 3.0 * treated + 2.5 * z1 - 1.2 * z2 + noise, 4);
    lines.push(`u_${i + 1},${z1},${z2},${treated},${outcome}`);
  }
  const dataset = CausalDataset.parseCSV(lines.join('\n'));
  const model = {
    schemaVersion: 1,
    meta: { id: 'bench-emp', title: 'Empirical Bench' },
    nodes: [
      { id: 'z1', name: 'Z1', role: 'context', unit: 'u', base: 0, observed: true },
      { id: 'z2', name: 'Z2', role: 'context', unit: 'u', base: 0, observed: true },
      { id: 'treatment', name: 'Treatment', role: 'intervention', unit: 'binary', base: 0, observed: true },
      { id: 'outcome', name: 'Outcome', role: 'outcome', unit: 'u', base: 0, observed: true }
    ],
    edges: [
      { id: 'e1', from: 'z1', to: 'treatment', coefficient: 1, transform: 'linear' },
      { id: 'e2', from: 'z1', to: 'outcome', coefficient: 2.5, transform: 'linear' },
      { id: 'e3', from: 'z2', to: 'treatment', coefficient: 1, transform: 'linear' },
      { id: 'e4', from: 'z2', to: 'outcome', coefficient: -1.2, transform: 'linear' },
      { id: 'e5', from: 'treatment', to: 'outcome', coefficient: 3, transform: 'linear' }
    ],
    scenarios: [{ id: 'reference', name: 'Reference', isReference: true, overrides: {} }],
    layout: { positions: {}, viewport: { zoom: 1, panX: 0, panY: 0 } }
  };
  return { dataset, model };
}

function buildExperimentBenchmarkDataset(rowCount) {
  const lines = ['unit_id,arm,outcome'];
  const half = Math.floor(rowCount / 2);
  const offsets = [-6, -3, 0, 3, 6];
  for (let i = 0; i < half; i += 1) {
    lines.push(`t_${i + 1},1,${53 + offsets[i % 5]}`);
    lines.push(`c_${i + 1},0,${50 + offsets[i % 5]}`);
  }
  return CausalDataset.parseCSV(lines.join('\n'));
}

async function runChromeBenchmark(staticDir) {
  const chromePath = findChromeExecutable();
  if (!chromePath) {
    return { skipped: true, reason: 'Chrome not found' };
  }

  const mimeByFile = new Map(Object.values(STATIC_ALLOWLIST).map((e) => [e.file, e.mime]));
  const manifest = JSON.parse(fs.readFileSync(path.join(staticDir, 'release-manifest.json'), 'utf8'));
  const server = http.createServer((req, res) => {
    const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
    let rel = urlPath.replace(/^\/+/, '');
    if (!rel) rel = 'index.html';
    const full = path.join(staticDir, rel);
    if (!full.startsWith(staticDir + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const contentType = mimeByFile.get(rel) || 'application/json; charset=utf-8';
    const cspHeader = contentType === 'image/svg+xml'
      ? manifest.securityHeaders.svgContentSecurityPolicy
      : manifest.securityHeaders.contentSecurityPolicy;
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Security-Policy': cspHeader,
      'X-Content-Type-Options': manifest.securityHeaders.xContentTypeOptions,
      'X-Frame-Options': manifest.securityHeaders.xFrameOptions,
      'Referrer-Policy': manifest.securityHeaders.referrerPolicy,
      'Cross-Origin-Resource-Policy': manifest.securityHeaders.crossOriginResourcePolicy,
      'Permissions-Policy': manifest.securityHeaders.permissionsPolicy
    });
    res.end(fs.readFileSync(full));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-bench-chrome-'));
  let chrome = null;
  try {
    const tLaunch = performance.now();
    chrome = await launchChrome(chromePath, profileDir);
    const chromeLaunchMs = round(performance.now() - tLaunch, 2);

    const tab = await openTab(chrome.port);
    try {
      await tab.cdp.send('Performance.enable');
      const tLoad = performance.now();
      await tab.navigate(`${origin}/`);
      await tab.cdp.waitFor('document.querySelectorAll("#nodes .node").length >= 4', 10000, 'initial load');
      const initialLoadMs = round(performance.now() - tLoad, 2);

      // View switch timings
      const views = ['scenario', 'evidence', 'experiments', 'canvas'];
      const viewSwitchMs = {};
      for (const v of views) {
        const tv = performance.now();
        await tab.cdp.eval(`(() => {
          document.querySelector('.nav[data-view="${v}"]').click();
          return new Promise((r) => requestAnimationFrame(() => r(true)));
        })()`);
        viewSwitchMs[v] = round(performance.now() - tv, 2);
      }

      await tab.cdp.send('HeapProfiler.enable');
      async function sampleMetrics() {
        await tab.cdp.send('HeapProfiler.collectGarbage');
        const mRes = await tab.cdp.send('Performance.getMetrics');
        const map = Object.fromEntries((mRes.metrics || []).map((m) => [m.name, m.value]));
        const liveDomNodes = await tab.cdp.eval('document.querySelectorAll("*").length');
        return {
          jsHeapUsedMB: round((map.JSHeapUsedSize || 0) / (1024 * 1024), 3),
          retainedDomNodes: map.Nodes || 0,
          liveDomNodes,
          jsEventListeners: map.JSEventListeners || 0
        };
      }

      // 6-cycle practice sandbox enter -> verify step -> exit growth check
      const cycles = [];
      for (let i = 1; i <= 6; i += 1) {
        const tc = performance.now();
        await tab.cdp.eval(`(() => {
          document.getElementById('open-learn').click();
          document.querySelector('[data-learn-start="case_1_retail_foundations"]').click();
          document.getElementById('learn-goto-target').click();
          document.getElementById('learn-check-action').click();
          document.getElementById('learn-exit').click();
          return new Promise((r) => requestAnimationFrame(() => r(true)));
        })()`);
        const cycleMs = round(performance.now() - tc, 2);
        const snap = await sampleMetrics();
        cycles.push({ cycle: i, elapsedMs: cycleMs, ...snap });
      }

      const first = cycles[0];
      const last = cycles[cycles.length - 1];
      const growthCycle1To6 = {
        jsHeapUsedDeltaMB: round(last.jsHeapUsedMB - first.jsHeapUsedMB, 3),
        retainedDomNodesDelta: last.retainedDomNodes - first.retainedDomNodes,
        liveDomNodesDelta: last.liveDomNodes - first.liveDomNodes,
        jsEventListenersDelta: last.jsEventListeners - first.jsEventListeners
      };

      // Realistic leak/explosion guardrails (post-GC, Cycle 1 warm-up -> Cycle 6)
      assert.ok(growthCycle1To6.jsHeapUsedDeltaMB < 20, `Unexpected JS heap growth: ${growthCycle1To6.jsHeapUsedDeltaMB} MB`);
      assert.ok(growthCycle1To6.liveDomNodesDelta <= 50, `Unexpected live DOM node growth: ${growthCycle1To6.liveDomNodesDelta}`);
      assert.ok(growthCycle1To6.retainedDomNodesDelta <= 500, `Unexpected retained DOM node growth: ${growthCycle1To6.retainedDomNodesDelta}`);
      assert.ok(growthCycle1To6.jsEventListenersDelta <= 50, `Listener explosion detected: +${growthCycle1To6.jsEventListenersDelta}`);
      assert.equal(tab.state.exceptions.length, 0, `Browser benchmark recorded exceptions: ${JSON.stringify(tab.state.exceptions)}`);

      return {
        skipped: false,
        chromeVersion: chrome.chromeVersion,
        chromeLaunchMs,
        initialLoadMs,
        viewSwitchMs,
        practice6CycleGrowth: {
          cycle1: first,
          cycle6: last,
          growthCycle1To6
        }
      };
    } finally {
      await tab.closeTab();
    }
  } finally {
    if (chrome) await chrome.close();
    if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function main() {
  const cpus = os.cpus() || [];
  const environment = {
    timestampUtc: new Date().toISOString(),
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    cpuModel: cpus[0] ? cpus[0].model : 'unknown',
    cpuCores: cpus.length,
    totalMemoryGB: round(os.totalmem() / (1024 ** 3), 2),
    nodeVersion: process.versions.node
  };

  // 1. 20-node and 30-node DAG backdoor + attribution
  const dagBench = {};
  for (const n of [20, 30]) {
    const model = buildLayeredDagModel(n);
    const m = measureSync(() => {
      const bd = CausalGraph.analyzeBackdoor(model, 'int_0', 'outcome');
      const det = CausalAnalysis.evaluateDetailed(model, { int_0: { mode: 'do', value: 20 } });
      const conflict = CausalAnalysis.explainSignConflict(det, null, 'outcome', 'objective');
      assert.equal(bd.identifiable, true);
      assert.ok(Number.isFinite(det.values.objective));
      return { validSetCount: bd.minimalAdjustmentSets.length, objective: round(det.values.objective, 4), oppositeSigns: Boolean(conflict && conflict.oppositeSigns) };
    });
    assert.ok(m.elapsedMs < 5000, `${n}-node DAG exceeded budget (${m.elapsedMs}ms)`);
    dagBench[`nodes_${n}`] = {
      elapsedMs: m.elapsedMs,
      heapUsedDeltaMB: m.heapUsedDeltaMB,
      rssDeltaMB: m.rssDeltaMB,
      ...m.result
    };
  }

  // 2. 500-row and 1,500-row empirical OLS HC3 ATE
  const empiricalBench = {};
  for (const rows of [500, 1500]) {
    const { dataset, model } = buildEmpiricalBenchmarkDataset(rows);
    const m = measureSync(() => {
      const res = CausalEstimator.estimateATE(dataset, model, {
        strategy: 'backdoor',
        mapping: {
          treatment: {
            nodeId: 'treatment',
            column: 'treatment',
            treatedValue: '1',
            controlValue: '0',
            unit: 'binary (0/1)'
          },
          outcome: {
            nodeId: 'outcome',
            column: 'outcome',
            unit: 'units'
          },
          covariates: [
            { nodeId: 'z1', column: 'z1', unit: 'units' },
            { nodeId: 'z2', column: 'z2', unit: 'units' }
          ],
          unitIdColumn: 'unit_id',
          designStructure: 'independent_units',
          population: `Synthetic benchmark population (n=${rows})`,
          period: 'Benchmark run'
        },
        adjustmentSet: ['z1', 'z2'],
        seType: 'HC3'
      });
      assert.equal(res.ok, true, `estimateATE failed: ${JSON.stringify(res.errors)}`);
      assert.equal(res.causalEligible, true, 'estimateATE must be causalEligible under valid backdoor adjustment');
      assert.ok(Math.abs(res.estimate - 3.0) < 0.2);
      return { rows, estimate: round(res.estimate, 4), se: round(res.se, 4) };
    });
    assert.ok(m.elapsedMs < 5000, `${rows}-row OLS HC3 exceeded budget (${m.elapsedMs}ms)`);
    empiricalBench[`rows_${rows}`] = {
      elapsedMs: m.elapsedMs,
      heapUsedDeltaMB: m.heapUsedDeltaMB,
      rssDeltaMB: m.rssDeltaMB,
      ...m.result
    };
  }

  // 3. 100-point and 400-point optimizer grid
  const optimizerBench = {};
  const seedModel = WorkspaceStore.createSeedModelV1();
  for (const gridSpec of [
    { key: 'points_100', adsSteps: 10, distSteps: 10, expected: 100 },
    { key: 'points_400', adsSteps: 20, distSteps: 20, expected: 400 }
  ]) {
    const adsVals = Array.from({ length: gridSpec.adsSteps }, (_, i) => round((10 * i) / (gridSpec.adsSteps - 1), 4));
    const distVals = Array.from({ length: gridSpec.distSteps }, (_, i) => round(60 + (20 * i) / (gridSpec.distSteps - 1), 4));
    const m = measureSync(() => {
      const res = CausalOptimizer.optimizeInterventions(seedModel, {
        objectiveNodeId: 'profit',
        direction: 'maximize',
        decisionVariables: [
          { nodeId: 'ads', values: adsVals },
          { nodeId: 'distribution', values: distVals }
        ]
      });
      assert.equal(res.ok, true);
      assert.equal(res.counts.evaluated, gridSpec.expected);
      return { evaluated: res.counts.evaluated, bestProfit: round(res.best.objectiveValue, 4) };
    });
    assert.ok(m.elapsedMs < 5000, `${gridSpec.key} optimizer exceeded budget (${m.elapsedMs}ms)`);
    optimizerBench[gridSpec.key] = {
      elapsedMs: m.elapsedMs,
      heapUsedDeltaMB: m.heapUsedDeltaMB,
      rssDeltaMB: m.rssDeltaMB,
      ...m.result
    };
  }

  // 4. 1,000-row experiment ITT + SRM
  const expDataset = buildExperimentBenchmarkDataset(1000);
  const expPlan = CausalExperiment.planExperiment({
    designType: 'two_arm_fixed_horizon',
    objective: 'Benchmark fixed-horizon experiment',
    estimand: 'ITT ATE',
    randomizationUnit: 'account',
    primaryOutcome: 'outcome',
    outcomeUnit: 'USD',
    treatmentLabel: 'Treatment',
    controlLabel: 'Control',
    alpha: 0.05,
    power: 0.8,
    allocation: 0.5,
    baselineSd: 10,
    mde: 2,
    attritionRate: 0
  });
  const experimentBench = measureSync(() => {
    const res = CausalExperiment.analyzeExperiment(expDataset, expPlan, {
      unitIdColumn: 'unit_id',
      assignmentColumn: 'arm',
      treatedValue: '1',
      controlValue: '0',
      outcomeColumn: 'outcome'
    });
    assert.equal(res.ok, true);
    assert.equal(res.srm.status, 'pass');
    return { rows: 1000, srmStatus: res.srm.status, estimate: round(res.primary.estimate, 4) };
  });
  assert.ok(experimentBench.elapsedMs < 5000, `1000-row experiment exceeded budget (${experimentBench.elapsedMs}ms)`);

  // 5. Static 26+1 build + verify + 6. Optional Chrome browser benchmark
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-bench-static-'));
  const staticDir = path.join(tmpRoot, 'dist-static');
  let staticBuildVerifyBench;
  let browserBench;
  try {
    const buildM = measureSync(() => buildStaticOffline(staticDir));
    const verifyM = measureSync(() => verifyStaticArtifact(staticDir));
    assert.equal(buildM.result.totalArtifactFiles, 27);
    assert.equal(verifyM.result.ok, true);
    staticBuildVerifyBench = {
      buildMs: buildM.elapsedMs,
      verifyMs: verifyM.elapsedMs,
      totalMs: round(buildM.elapsedMs + verifyM.elapsedMs, 2),
      totalArtifactFiles: buildM.result.totalArtifactFiles
    };

    browserBench = await runChromeBenchmark(staticDir);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  const report = {
    ok: true,
    environment,
    disclaimer: 'Observed timings and memory deltas reflect this specific workstation and Node/Chrome build only; they are not universal cross-machine guarantees.',
    benchmarks: {
      dagBackdoorAndAttribution: dagBench,
      empiricalOlsHc3Ate: empiricalBench,
      optimizerGrid: optimizerBench,
      experimentIttSrm1000Rows: {
        elapsedMs: experimentBench.elapsedMs,
        heapUsedDeltaMB: experimentBench.heapUsedDeltaMB,
        rssDeltaMB: experimentBench.rssDeltaMB,
        ...experimentBench.result
      },
      staticArtifact26Plus1: staticBuildVerifyBench,
      browserChromeCdp: browserBench
    }
  };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

main().catch((err) => {
  process.stderr.write((err && err.stack ? err.stack : String(err)) + '\n');
  process.exit(1);
});
