/* Pure-function causal path decomposition, sign-conflict explanation, and structural sensitivity analysis.
 * Zero dependencies. No empirical estimation. Structural assumptions are kept explicit. */
(function (root) {
  'use strict';

  const DEFAULT_LEGACY_LOG_SCALE = 5;
  const EXACT_RESIDUAL_TOLERANCE = 1e-10;
  const DEFAULT_SHAPLEY_MAX_ROOTS = 8;
  const ALLOWED_TRANSFORMS = new Set(['linear', 'log']);
  const OVERRIDABLE_ROLES = new Set(['context', 'intervention']);
  const CONFLICT_QUALIFICATION =
    'Conditional on assumed structural equations and inputs; costs or effects outside this graph are excluded.';
  const SENSITIVITY_LABEL =
    'Sensitivity bounds under the structural model (not probabilistic confidence intervals)';

  function normalizeZero(x) {
    return x === 0 ? 0 : x;
  }

  function cmpId(a, b) {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  }

  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function isDoSpec(value) {
    return (
      isPlainObject(value) &&
      Object.hasOwn(value, 'mode') &&
      value.mode === 'do' &&
      Object.hasOwn(value, 'value')
    );
  }

  function formatNum(value) {
    if (!Number.isFinite(value)) return String(value);
    const rounded = Math.round(value * 10000) / 10000;
    return String(normalizeZero(rounded));
  }

  function formatSigned(value) {
    const num = normalizeZero(value);
    return (num > 0 ? '+' : '') + formatNum(num);
  }

  function nodeLabel(node) {
    return node && node.name ? node.name : node.id;
  }

  function unitSuffix(node) {
    return node && node.unit ? ' ' + node.unit : '';
  }

  function factorial(n) {
    const out = [1];
    for (let i = 1; i <= n; i++) out.push(out[i - 1] * i);
    return out;
  }

  function popcount(mask) {
    let count = 0;
    let x = mask;
    while (x !== 0) {
      count += x & 1;
      x >>>= 1;
    }
    return count;
  }

  function normalizeBounds(bounds) {
    if (Array.isArray(bounds) && bounds.length === 2) {
      const min = bounds[0];
      const max = bounds[1];
      if (
        typeof min === 'number' &&
        typeof max === 'number' &&
        Number.isFinite(min) &&
        Number.isFinite(max) &&
        min <= max
      ) {
        return [normalizeZero(min), normalizeZero(max)];
      }
      return null;
    }
    if (isPlainObject(bounds)) {
      const min = bounds.min;
      const max = bounds.max;
      if (
        typeof min === 'number' &&
        typeof max === 'number' &&
        Number.isFinite(min) &&
        Number.isFinite(max) &&
        min <= max
      ) {
        return [normalizeZero(min), normalizeZero(max)];
      }
      return null;
    }
    return null;
  }

  function formatOverrideFormula(id, info) {
    const op = info.overrideKind === 'context_condition' ? 'context' : 'do';
    return op + '(' + id + ' = ' + formatNum(info.value) + ') − ' + formatNum(info.base);
  }

  function normalizeInterventions(input) {
    if (input === undefined || input === null) return Object.create(null);
    if (!isPlainObject(input)) {
      throw new Error('Interventions must be an object or scenario.');
    }

    let source = input;
    if (
      Object.hasOwn(input, 'overrides') &&
      isPlainObject(input.overrides) &&
      !isDoSpec(input.overrides)
    ) {
      source = input.overrides;
    } else if (
      Object.hasOwn(input, 'values') &&
      isPlainObject(input.values) &&
      !isDoSpec(input.values)
    ) {
      source = input.values;
    }

    const keys = Object.keys(source).sort(cmpId);
    const normalized = Object.create(null);
    for (const id of keys) {
      const spec = source[id];
      if (typeof spec === 'number') {
        if (!Number.isFinite(spec)) {
          throw new Error('Invalid intervention value for "' + id + '".');
        }
        normalized[id] = { mode: 'do', value: normalizeZero(spec) };
      } else if (isPlainObject(spec)) {
        if (spec.mode !== 'do') {
          throw new Error(
            'Unsupported override mode "' + String(spec.mode) + '" for "' + id + '". Expected "do".'
          );
        }
        if (typeof spec.value !== 'number' || !Number.isFinite(spec.value)) {
          throw new Error('Invalid override value for "' + id + '".');
        }
        normalized[id] = { mode: 'do', value: normalizeZero(spec.value) };
      } else {
        throw new Error('Invalid intervention specification for "' + id + '".');
      }
    }
    return Object.fromEntries(Object.entries(normalized));
  }

  function order(model) {
    if (!isPlainObject(model) || !Array.isArray(model.nodes) || !Array.isArray(model.edges)) {
      throw new Error('Model must be an object with nodes and edges arrays.');
    }
    const nodes = new Map();
    for (const n of model.nodes) {
      if (!isPlainObject(n) || typeof n.id !== 'string' || n.id.length === 0) {
        throw new Error('Each variable must have a non-empty string ID.');
      }
      if (nodes.has(n.id)) throw new Error('Duplicate variable ID: ' + n.id);
      nodes.set(n.id, n);
    }

    const indegree = new Map();
    const outgoing = new Map();
    for (const id of nodes.keys()) {
      indegree.set(id, 0);
      outgoing.set(id, []);
    }

    const seenEdges = new Set();
    for (const e of model.edges) {
      if (!isPlainObject(e) || typeof e.id !== 'string' || e.id.length === 0) {
        throw new Error('Each relationship must have a non-empty string ID.');
      }
      if (seenEdges.has(e.id)) throw new Error('Duplicate relationship ID: ' + e.id);
      seenEdges.add(e.id);
      if (!nodes.has(e.from) || !nodes.has(e.to)) {
        throw new Error('Relationship "' + e.id + '" refers to a missing variable.');
      }
      indegree.set(e.to, indegree.get(e.to) + 1);
      outgoing.get(e.from).push(e.to);
    }

    const queue = [...indegree.entries()]
      .filter(([, d]) => d === 0)
      .map(([id]) => id)
      .sort(cmpId);
    const result = [];
    while (queue.length > 0) {
      const id = queue.shift();
      result.push(id);
      for (const nextId of outgoing.get(id)) {
        const nextDeg = indegree.get(nextId) - 1;
        indegree.set(nextId, nextDeg);
        if (nextDeg === 0) {
          queue.push(nextId);
          queue.sort(cmpId);
        }
      }
    }

    if (result.length !== nodes.size) {
      throw new Error(
        'This relationship creates a cycle. The current engine requires an acyclic graph.'
      );
    }
    return result;
  }

  function resolveEdgeScale(edge, nodesById, isV1) {
    if (edge.transform !== 'log') return null;
    const fromNode = nodesById[edge.from];
    const toNode = nodesById[edge.to];
    if (edge.scale === undefined || edge.scale === null) {
      if (isV1) {
        throw new Error(
          'Schema v1 log relationship "' +
            edge.id +
            '" (' +
            nodeLabel(fromNode) +
            ' -> ' +
            nodeLabel(toNode) +
            ') requires a positive finite scale in ' +
            (fromNode.unit || 'source') +
            ' units.'
        );
      }
      return DEFAULT_LEGACY_LOG_SCALE;
    }
    if (typeof edge.scale !== 'number' || !Number.isFinite(edge.scale) || edge.scale <= 0) {
      throw new Error(
        'Invalid scale for log relationship "' +
          edge.id +
          '" (' +
          nodeLabel(fromNode) +
          ' -> ' +
          nodeLabel(toNode) +
          '): scale must be a positive finite number.'
      );
    }
    return edge.scale;
  }

  function validateModel(model) {
    const sorted = order(model);
    const isV1 = model.schemaVersion === 1;
    const nodesById = Object.create(null);
    for (const n of model.nodes) {
      if (typeof n.base !== 'number' || !Number.isFinite(n.base)) {
        throw new Error('Invalid reference value for variable "' + nodeLabel(n) + '".');
      }
      nodesById[n.id] = n;
    }

    const incomingByNode = Object.create(null);
    const outgoingByNode = Object.create(null);
    for (const id of sorted) {
      incomingByNode[id] = [];
      outgoingByNode[id] = [];
    }

    const edgeScales = Object.create(null);
    for (const e of model.edges) {
      if (typeof e.coefficient !== 'number' || !Number.isFinite(e.coefficient)) {
        throw new Error('Invalid relationship coefficient on "' + e.id + '".');
      }
      if (!ALLOWED_TRANSFORMS.has(e.transform)) {
        throw new Error('Unknown response function "' + String(e.transform) + '" on "' + e.id + '".');
      }
      edgeScales[e.id] = resolveEdgeScale(e, nodesById, isV1);
      incomingByNode[e.to].push(e);
      outgoingByNode[e.from].push(e);
    }

    return { sorted, isV1, nodesById, incomingByNode, outgoingByNode, edgeScales };
  }

  function evaluateEdgeContribution(edge, diff, scale, nodesById) {
    if (edge.transform === 'log') {
      const fromNode = nodesById[edge.from];
      const toNode = nodesById[edge.to];
      if (diff <= -scale) {
        const suffix = unitSuffix(fromNode);
        throw new Error(
          'Log response on "' +
            nodeLabel(fromNode) +
            ' -> ' +
            nodeLabel(toNode) +
            '" (edge ' +
            edge.id +
            ') requires a change greater than -' +
            formatNum(scale) +
            suffix +
            ' (got ' +
            formatNum(diff) +
            suffix +
            ').'
        );
      }
      return normalizeZero(edge.coefficient * Math.log1p(diff / scale));
    }
    return normalizeZero(edge.coefficient * diff);
  }

  function formatPathFormula(edge, prevContrib, nextContrib, scale) {
    if (edge.transform === 'log') {
      return (
        formatNum(edge.coefficient) +
        ' × ln(1 + ' +
        formatNum(prevContrib) +
        '/' +
        formatNum(scale) +
        ') = ' +
        formatSigned(nextContrib)
      );
    }
    return (
      formatNum(edge.coefficient) +
      ' × ' +
      formatNum(prevContrib) +
      ' = ' +
      formatSigned(nextContrib)
    );
  }

  function computeReachingActiveRoots(sorted, intervened, incomingByNode) {
    const reaching = Object.create(null);
    for (const id of sorted) {
      if (Object.hasOwn(intervened, id)) {
        reaching[id] = new Set(intervened[id].rootDelta !== 0 ? [id] : []);
        continue;
      }
      const set = new Set();
      for (const e of incomingByNode[id]) {
        for (const r of reaching[e.from]) set.add(r);
      }
      reaching[id] = set;
    }
    return reaching;
  }

  function computeUpstreamAncestors(targetId, incomingByNode, intervened) {
    const ancestors = new Set([targetId]);
    const stack = [targetId];
    while (stack.length > 0) {
      const id = stack.pop();
      if (Object.hasOwn(intervened, id)) continue;
      for (const e of incomingByNode[id]) {
        if (!ancestors.has(e.from)) {
          ancestors.add(e.from);
          stack.push(e.from);
        }
      }
    }
    return ancestors;
  }

  function createSubsetEvaluator(
    sorted,
    nodesById,
    baseValues,
    incomingByNode,
    edgeScales,
    intervened,
    targetId
  ) {
    const ancestors = computeUpstreamAncestors(targetId, incomingByNode, intervened);
    const evalOrder = sorted.filter((id) => ancestors.has(id));

    return function evaluateSubset(activeSet) {
      const vals = Object.create(null);
      for (const id of evalOrder) {
        if (Object.hasOwn(intervened, id)) {
          vals[id] = activeSet.has(id) ? intervened[id].value : intervened[id].base;
          continue;
        }
        let v = baseValues[id];
        for (const e of incomingByNode[id]) {
          const diff = vals[e.from] - baseValues[e.from];
          v += evaluateEdgeContribution(e, diff, edgeScales[e.id], nodesById);
        }
        if (!Number.isFinite(v)) {
          throw new Error('Non-finite model result for "' + nodeLabel(nodesById[id]) + '".');
        }
        vals[id] = v;
      }
      return normalizeZero(vals[targetId] - baseValues[targetId]);
    };
  }

  function runSequentialAttribution(roots, evaluateSubset, rootOrderOption, shapleySkippedReason) {
    const orderedRoots = [];
    const rootSet = new Set(roots);
    if (Array.isArray(rootOrderOption)) {
      for (const candidate of rootOrderOption) {
        if (rootSet.has(candidate) && !orderedRoots.includes(candidate)) {
          orderedRoots.push(candidate);
        }
      }
    }
    for (const r of roots) {
      if (!orderedRoots.includes(r)) orderedRoots.push(r);
    }

    const activeSet = new Set();
    const rootContributions = {};
    let prevDelta = 0;
    for (const r of orderedRoots) {
      activeSet.add(r);
      const nextDelta = evaluateSubset(activeSet);
      rootContributions[r] = normalizeZero(nextDelta - prevDelta);
      prevDelta = nextDelta;
    }

    return {
      decompositionMode: 'sequential',
      rootContributions,
      paths: [],
      disclosure: shapleySkippedReason,
    };
  }

  function buildExactPathsForTarget(
    targetId,
    sorted,
    nodesById,
    incomingByNode,
    edgeScales,
    intervened,
    edgeContributions,
    reaching
  ) {
    const ancestors = computeUpstreamAncestors(targetId, incomingByNode, intervened);
    const evalOrder = sorted.filter((id) => ancestors.has(id));
    const pathsTo = Object.create(null);
    let mergedSameRootLog = false;

    for (const id of evalOrder) {
      if (Object.hasOwn(intervened, id)) {
        const info = intervened[id];
        pathsTo[id] =
          info.rootDelta !== 0
            ? [
                {
                  rootId: id,
                  nodeIds: [id],
                  edgeIds: [],
                  contribution: info.rootDelta,
                  formulaSteps: [formatOverrideFormula(id, info)],
                  hasLogEdge: false,
                  overrideKind: info.overrideKind,
                },
              ]
            : [];
        continue;
      }

      const collected = [];
      for (const e of incomingByNode[id]) {
        const incomingPaths = pathsTo[e.from];
        if (!incomingPaths || incomingPaths.length === 0) continue;
        const scale = edgeScales[e.id];
        const ec = edgeContributions[e.id];

        if (e.transform === 'log' && incomingPaths.length > 1) {
          // Single active root merging across multiple paths before a nonlinear log edge.
          mergedSameRootLog = true;
          const rootId = incomingPaths[0].rootId;
          const mergedNodes = [...new Set(incomingPaths.flatMap((p) => p.nodeIds)), id];
          const mergedEdges = [...new Set(incomingPaths.flatMap((p) => p.edgeIds)), e.id];
          const step = formatPathFormula(e, ec.parentDelta, ec.contribution, scale);
          collected.push({
            rootId,
            nodeIds: mergedNodes,
            edgeIds: mergedEdges,
            contribution: ec.contribution,
            formulaSteps: ['[merged ' + rootId + ' -> ' + e.from + ']', step],
            hasLogEdge: true,
            isMergedLogBundle: true,
            overrideKind: intervened[rootId].overrideKind,
          });
          continue;
        }

        for (const p of incomingPaths) {
          const nextContrib = evaluateEdgeContribution(e, p.contribution, scale, nodesById);
          const step = formatPathFormula(e, p.contribution, nextContrib, scale);
          collected.push({
            rootId: p.rootId,
            nodeIds: p.nodeIds.concat(id),
            edgeIds: p.edgeIds.concat(e.id),
            contribution: nextContrib,
            formulaSteps: p.formulaSteps.concat(step),
            hasLogEdge: p.hasLogEdge || e.transform === 'log',
            isMergedLogBundle: Boolean(p.isMergedLogBundle),
            overrideKind: p.overrideKind,
          });
        }
      }
      pathsTo[id] = collected;
    }

    const paths = (pathsTo[targetId] || []).map((p) => {
      const pathId = p.isMergedLogBundle
        ? p.rootId + ' => ' + p.edgeIds.join(' > ') + ' -> ' + targetId
        : p.nodeIds.join(' -> ');
      const formula = p.formulaSteps.join('; ');
      return {
        pathId,
        rootId: p.rootId,
        nodeIds: p.nodeIds,
        edgeIds: p.edgeIds,
        contribution: normalizeZero(p.contribution),
        formula,
        hasLogEdge: p.hasLogEdge,
        overrideKind: p.overrideKind,
        ...(p.isMergedLogBundle ? { isMergedLogBundle: true } : {}),
      };
    });

    paths.sort((a, b) => {
      const diff = Math.abs(b.contribution) - Math.abs(a.contribution);
      if (diff !== 0) return diff;
      return cmpId(a.pathId, b.pathId);
    });

    const rootContributions = {};
    for (const r of [...reaching[targetId]].sort(cmpId)) {
      rootContributions[r] = 0;
    }
    for (const p of paths) {
      rootContributions[p.rootId] = normalizeZero(
        (rootContributions[p.rootId] || 0) + p.contribution
      );
    }

    return { paths, rootContributions, mergedSameRootLog };
  }

  function evaluateDetailed(model, interventionsOrScenario, options) {
    const opts = isPlainObject(options) ? options : {};
    const shapleyMaxRoots =
      Number.isInteger(opts.shapleyMaxRoots) && opts.shapleyMaxRoots >= 0
        ? opts.shapleyMaxRoots
        : DEFAULT_SHAPLEY_MAX_ROOTS;

    const { sorted, isV1, nodesById, incomingByNode, edgeScales } = validateModel(model);
    const normalized = normalizeInterventions(interventionsOrScenario);

    for (const id of Object.keys(normalized)) {
      if (!Object.hasOwn(nodesById, id)) {
        throw new Error('Unknown intervention variable: ' + id);
      }
      const node = nodesById[id];
      if (!OVERRIDABLE_ROLES.has(node.role)) {
        throw new Error('Only intervention and context variables can be set: ' + id);
      }
    }

    const baseValues = Object.create(null);
    const values = Object.create(null);
    const deltas = Object.create(null);
    const intervened = Object.create(null);
    const edgeContributions = Object.create(null);

    for (const id of sorted) {
      const node = nodesById[id];
      baseValues[id] = normalizeZero(node.base);

      if (Object.hasOwn(normalized, id)) {
        const val = normalized[id].value;
        const rootDelta = normalizeZero(val - baseValues[id]);
        const overrideKind =
          node.role === 'context' ? 'context_condition' : 'causal_intervention';
        values[id] = val;
        deltas[id] = rootDelta;
        intervened[id] = {
          value: val,
          base: baseValues[id],
          rootDelta,
          overrideKind,
        };
        for (const e of incomingByNode[id]) {
          edgeContributions[e.id] = {
            edgeId: e.id,
            from: e.from,
            to: e.to,
            transform: e.transform,
            coefficient: e.coefficient,
            scale: edgeScales[e.id],
            parentDelta: normalizeZero(deltas[e.from]),
            contribution: 0,
            blockedByIntervention: true,
          };
        }
        continue;
      }

      let v = baseValues[id];
      for (const e of incomingByNode[id]) {
        const parentDelta = normalizeZero(values[e.from] - baseValues[e.from]);
        const contrib = evaluateEdgeContribution(e, parentDelta, edgeScales[e.id], nodesById);
        edgeContributions[e.id] = {
          edgeId: e.id,
          from: e.from,
          to: e.to,
          transform: e.transform,
          coefficient: e.coefficient,
          scale: edgeScales[e.id],
          parentDelta,
          contribution: contrib,
          blockedByIntervention: false,
        };
        v += contrib;
      }
      if (!Number.isFinite(v)) {
        throw new Error('Non-finite model result for "' + nodeLabel(node) + '".');
      }
      values[id] = normalizeZero(v);
      deltas[id] = normalizeZero(values[id] - baseValues[id]);
    }

    const reaching = computeReachingActiveRoots(sorted, intervened, incomingByNode);
    const pathsByTarget = Object.create(null);

    for (const targetId of sorted) {
      const totalDelta = deltas[targetId];

      if (Object.hasOwn(intervened, targetId)) {
        const info = intervened[targetId];
        const paths =
          info.rootDelta !== 0
            ? [
                {
                  pathId: targetId,
                  rootId: targetId,
                  nodeIds: [targetId],
                  edgeIds: [],
                  contribution: info.rootDelta,
                  formula: formatOverrideFormula(targetId, info),
                  hasLogEdge: false,
                  overrideKind: info.overrideKind,
                  isDirectIntervention: true,
                },
              ]
            : [];
        pathsByTarget[targetId] = {
          targetId,
          totalDelta,
          decompositionMode: 'direct_intervention',
          exactSum: true,
          residual: 0,
          disclosure:
            info.overrideKind === 'context_condition'
              ? 'Directly conditioned context variable; incoming structural edges are cut.'
              : 'Directly intervened variable (do-operator); incoming structural edges are cut.',
          paths,
          rootContributions: { [targetId]: info.rootDelta },
        };
        continue;
      }

      const activeUpstreamRoots = sorted.filter((id) => reaching[targetId].has(id));
      if (activeUpstreamRoots.length === 0) {
        pathsByTarget[targetId] = {
          targetId,
          totalDelta,
          decompositionMode: 'exact',
          exactSum: Math.abs(totalDelta) < EXACT_RESIDUAL_TOLERANCE,
          residual: normalizeZero(Math.abs(totalDelta)),
          disclosure: 'No active upstream interventions affect this variable.',
          paths: [],
          rootContributions: {},
        };
        continue;
      }

      const ancestors = computeUpstreamAncestors(targetId, incomingByNode, intervened);
      let hasMultiRootLogInteraction = false;
      for (const nodeId of ancestors) {
        if (Object.hasOwn(intervened, nodeId)) continue;
        for (const e of incomingByNode[nodeId]) {
          if (e.transform === 'log' && reaching[e.from].size >= 2) {
            hasMultiRootLogInteraction = true;
            break;
          }
        }
        if (hasMultiRootLogInteraction) break;
      }

      if (!hasMultiRootLogInteraction) {
        const { paths, rootContributions, mergedSameRootLog } = buildExactPathsForTarget(
          targetId,
          sorted,
          nodesById,
          incomingByNode,
          edgeScales,
          intervened,
          edgeContributions,
          reaching
        );
        const sumPaths = paths.reduce((acc, p) => acc + p.contribution, 0);
        const residual = normalizeZero(Math.abs(sumPaths - totalDelta));
        pathsByTarget[targetId] = {
          targetId,
          totalDelta,
          decompositionMode: 'exact',
          exactSum: residual < EXACT_RESIDUAL_TOLERANCE,
          residual,
          disclosure: mergedSameRootLog
            ? 'Single active root merges through multiple paths before a logarithmic relationship; merged nonlinear bundle preserves exact total.'
            : 'Exact directed-path decomposition under the assumed structural equations.',
          paths,
          rootContributions,
        };
        continue;
      }

      const evaluateSubset = createSubsetEvaluator(
        sorted,
        nodesById,
        baseValues,
        incomingByNode,
        edgeScales,
        intervened,
        targetId
      );

      let result;
      if (activeUpstreamRoots.length <= shapleyMaxRoots) {
        const k = activeUpstreamRoots.length;
        const maskCount = 1 << k;
        const coalitionValues = new Float64Array(maskCount);
        let shapleyFailedError = null;

        try {
          for (let mask = 1; mask < maskCount; mask++) {
            const activeSet = new Set();
            for (let bit = 0; bit < k; bit++) {
              if ((mask & (1 << bit)) !== 0) activeSet.add(activeUpstreamRoots[bit]);
            }
            coalitionValues[mask] = evaluateSubset(activeSet);
          }
        } catch (err) {
          shapleyFailedError = err;
        }

        if (!shapleyFailedError) {
          const fact = factorial(k);
          const rootContributions = {};
          for (let i = 0; i < k; i++) {
            let phi = 0;
            const bitMask = 1 << i;
            for (let mask = 0; mask < maskCount; mask++) {
              if ((mask & bitMask) !== 0) continue;
              const s = popcount(mask);
              const weight = (fact[s] * fact[k - s - 1]) / fact[k];
              phi += weight * (coalitionValues[mask | bitMask] - coalitionValues[mask]);
            }
            rootContributions[activeUpstreamRoots[i]] = normalizeZero(phi);
          }
          result = {
            decompositionMode: 'shapley',
            rootContributions,
            paths: [],
            disclosure:
              'Nonlinear interaction: multiple active roots enter a shared logarithmic relationship upstream of this variable. Exact Shapley root attribution across all 2^' +
              k +
              ' coalitions is reported instead of additive path splitting so attributions remain order-independent and sum to the total change.',
          };
        } else {
          try {
            result = runSequentialAttribution(
              activeUpstreamRoots,
              evaluateSubset,
              opts.rootOrder,
              'Order-dependent sequential attribution: Shapley coalition evaluation hit a log-domain restriction (' +
                shapleyFailedError.message +
                '). Changing rootOrder may alter individual attributions.'
            );
          } catch (seqErr) {
            result = {
              decompositionMode: 'sequential',
              rootContributions: {},
              paths: [],
              disclosure:
                'Sequential attribution unavailable due to log-domain restriction on intermediate root subsets: ' +
                seqErr.message,
              unavailable: true,
            };
          }
        }
      } else {
        try {
          result = runSequentialAttribution(
            activeUpstreamRoots,
            evaluateSubset,
            opts.rootOrder,
            'Order-dependent sequential attribution: ' +
              activeUpstreamRoots.length +
              ' active roots interact through a shared logarithmic relationship (exceeds shapleyMaxRoots=' +
              shapleyMaxRoots +
              '). Changing rootOrder alters individual attributions while their sum matches the total change.'
          );
        } catch (seqErr) {
          result = {
            decompositionMode: 'sequential',
            rootContributions: {},
            paths: [],
            disclosure:
              'Sequential attribution unavailable due to log-domain restriction on intermediate root subsets: ' +
              seqErr.message,
            unavailable: true,
          };
        }
      }

      const sumRoots = Object.values(result.rootContributions).reduce((acc, val) => acc + val, 0);
      const residual = normalizeZero(Math.abs(sumRoots - totalDelta));
      pathsByTarget[targetId] = {
        targetId,
        totalDelta,
        decompositionMode: result.decompositionMode,
        exactSum: !result.unavailable && residual < EXACT_RESIDUAL_TOLERANCE,
        residual,
        disclosure: result.disclosure,
        paths: result.paths,
        rootContributions: result.rootContributions,
      };
    }

    return {
      schemaVersion: isV1 ? 1 : 0,
      order: sorted,
      baseValues: Object.fromEntries(Object.entries(baseValues)),
      values: Object.fromEntries(Object.entries(values)),
      deltas: Object.fromEntries(Object.entries(deltas)),
      intervened: Object.fromEntries(Object.entries(intervened)),
      edgeContributions: Object.fromEntries(Object.entries(edgeContributions)),
      pathsByTarget: Object.fromEntries(Object.entries(pathsByTarget)),
      meta: {
        nodes: Object.fromEntries(
          sorted.map((id) => [
            id,
            {
              id,
              name: nodeLabel(nodesById[id]),
              unit: nodesById[id].unit || '',
              role: nodesById[id].role || '',
            },
          ])
        ),
      },
    };
  }

  function summarizeTargetForConflict(detail, targetId) {
    const info = detail.pathsByTarget[targetId];
    const nodeMeta =
      detail.meta && detail.meta.nodes && detail.meta.nodes[targetId]
        ? detail.meta.nodes[targetId]
        : { id: targetId, name: targetId, unit: '' };

    const usePaths = info.paths.length > 0;
    const rawTerms = usePaths
      ? info.paths.map((p) => ({
          targetId,
          targetName: nodeMeta.name,
          kind: 'path',
          pathId: p.pathId,
          rootId: p.rootId,
          nodeIds: p.nodeIds,
          edgeIds: p.edgeIds,
          label: p.pathId,
          formula: p.formula,
          value: normalizeZero(p.contribution),
          sign: p.contribution > 0 ? '+' : p.contribution < 0 ? '-' : '0',
        }))
      : Object.keys(info.rootContributions)
          .sort(cmpId)
          .map((rootId) => {
            const val = normalizeZero(info.rootContributions[rootId]);
            return {
              targetId,
              targetName: nodeMeta.name,
              kind: 'root_attribution',
              pathId: null,
              rootId,
              nodeIds: [rootId, targetId],
              edgeIds: [],
              label: rootId + ' -> ' + targetId + ' (' + info.decompositionMode + ')',
              formula: info.decompositionMode + ' attribution of ' + rootId + ' = ' + formatSigned(val),
              value: val,
              sign: val > 0 ? '+' : val < 0 ? '-' : '0',
            };
          });

    const positivePaths = info.paths.filter((p) => p.contribution > 0);
    const negativePaths = info.paths.filter((p) => p.contribution < 0);
    const positiveSum = normalizeZero(
      rawTerms.filter((t) => t.value > 0).reduce((acc, t) => acc + t.value, 0)
    );
    const negativeSum = normalizeZero(
      rawTerms.filter((t) => t.value < 0).reduce((acc, t) => acc + t.value, 0)
    );

    return {
      id: targetId,
      name: nodeMeta.name,
      unit: nodeMeta.unit,
      delta: normalizeZero(detail.deltas[targetId]),
      decompositionMode: info.decompositionMode,
      exactSum: info.exactSum,
      disclosure: info.disclosure,
      positivePaths,
      negativePaths,
      positiveSum,
      negativeSum,
      equationTerms: rawTerms,
    };
  }

  function explainSignConflict(modelOrDetail, interventionsOrNull, outcomeId, objectiveId) {
    const isPrecomputed =
      isPlainObject(modelOrDetail) &&
      isPlainObject(modelOrDetail.pathsByTarget) &&
      isPlainObject(modelOrDetail.deltas) &&
      !Array.isArray(modelOrDetail.edges);

    const detail = isPrecomputed
      ? modelOrDetail
      : evaluateDetailed(modelOrDetail, interventionsOrNull || {});

    if (!Object.hasOwn(detail.pathsByTarget, outcomeId)) {
      throw new Error('Unknown outcome variable: ' + outcomeId);
    }
    if (!Object.hasOwn(detail.pathsByTarget, objectiveId)) {
      throw new Error('Unknown objective variable: ' + objectiveId);
    }

    const outcome = summarizeTargetForConflict(detail, outcomeId);
    const objective = summarizeTargetForConflict(detail, objectiveId);
    const outcomeDelta = outcome.delta;
    const objectiveDelta = objective.delta;
    const oppositeSigns =
      (outcomeDelta > 0 && objectiveDelta < 0) || (outcomeDelta < 0 && objectiveDelta > 0);

    const posLabels = objective.equationTerms
      .filter((t) => t.value > 0)
      .map((t) => t.label)
      .join(', ');
    const negLabels = objective.equationTerms
      .filter((t) => t.value < 0)
      .map((t) => t.label)
      .join(', ');

    const outcomeUnit = outcome.unit ? ' ' + outcome.unit : '';
    const objectiveUnit = objective.unit ? ' ' + objective.unit : '';

    let summary;
    if (oppositeSigns) {
      summary =
        outcome.name +
        ' changes by ' +
        formatSigned(outcomeDelta) +
        outcomeUnit +
        ' while ' +
        objective.name +
        ' changes by ' +
        formatSigned(objectiveDelta) +
        objectiveUnit +
        ' (opposite signs). ' +
        objective.name +
        ' combines ' +
        formatSigned(objective.positiveSum) +
        objectiveUnit +
        ' from positive term(s)' +
        (posLabels ? ' (' + posLabels + ')' : '') +
        ' and ' +
        formatSigned(objective.negativeSum) +
        objectiveUnit +
        ' from negative term(s)' +
        (negLabels ? ' (' + negLabels + ')' : '') +
        '.';
    } else if (outcomeDelta === 0 && objectiveDelta === 0) {
      summary =
        'Neither ' + outcome.name + ' nor ' + objective.name + ' changes under this scenario.';
    } else {
      summary =
        outcome.name +
        ' changes by ' +
        formatSigned(outcomeDelta) +
        outcomeUnit +
        ' and ' +
        objective.name +
        ' changes by ' +
        formatSigned(objectiveDelta) +
        objectiveUnit +
        ' (no sign reversal).';
    }

    return {
      outcomeId,
      objectiveId,
      outcomeDelta,
      objectiveDelta,
      oppositeSigns,
      positiveSum: objective.positiveSum,
      negativeSum: objective.negativeSum,
      outcome,
      objective,
      equationTerms: outcome.equationTerms.concat(objective.equationTerms),
      summary,
      qualification: CONFLICT_QUALIFICATION,
    };
  }

  function cloneWithParameter(model, spec, paramValue) {
    if (spec.kind === 'edge_coefficient') {
      return {
        ...model,
        edges: model.edges.map((e) =>
          e.id === spec.id ? { ...e, coefficient: paramValue } : e
        ),
      };
    }
    if (spec.kind === 'edge_scale') {
      return {
        ...model,
        edges: model.edges.map((e) => (e.id === spec.id ? { ...e, scale: paramValue } : e)),
      };
    }
    if (spec.kind === 'node_base') {
      return {
        ...model,
        nodes: model.nodes.map((n) => (n.id === spec.id ? { ...n, base: paramValue } : n)),
      };
    }
    throw new Error('Unknown sensitivity target kind: ' + String(spec.kind));
  }

  function discoverSensitivityTargets(model) {
    const targets = [];
    for (const e of model.edges) {
      const edgeRange = normalizeBounds(e.bounds);
      if (edgeRange) {
        targets.push({ kind: 'edge_coefficient', id: e.id, range: edgeRange });
      }
      if (e.transform === 'log') {
        const scaleRange = normalizeBounds(e.scaleBounds);
        if (scaleRange) {
          targets.push({ kind: 'edge_scale', id: e.id, range: scaleRange });
        }
      }
    }
    for (const n of model.nodes) {
      const nodeRange = normalizeBounds(n.bounds);
      if (nodeRange) {
        targets.push({ kind: 'node_base', id: n.id, range: nodeRange });
      }
    }
    return targets;
  }

  function sensitivityAnalysis(model, interventionsOrScenario, targetId, options) {
    const opts = isPlainObject(options) ? options : {};
    const mode = opts.mode === undefined ? 'absolute' : opts.mode;
    if (mode !== 'absolute' && mode !== 'delta_from_reference') {
      throw new Error(
        'Invalid sensitivity mode "' +
          String(mode) +
          '". Expected "absolute" or "delta_from_reference".'
      );
    }

    const steps = opts.steps === undefined ? 2 : opts.steps;
    if (!Number.isInteger(steps) || steps < 2) {
      throw new Error('Sensitivity analysis steps must be an integer >= 2.');
    }

    const baselineDetail = evaluateDetailed(model, interventionsOrScenario);
    if (!Object.hasOwn(baselineDetail.values, targetId)) {
      throw new Error('Unknown target variable: ' + targetId);
    }

    const refInterventions = opts.referenceInterventions || {};
    const evalOutput = (candidateModel) => {
      const targetDetail = evaluateDetailed(candidateModel, interventionsOrScenario);
      if (mode === 'delta_from_reference') {
        const refDetail = evaluateDetailed(candidateModel, refInterventions);
        return normalizeZero(targetDetail.values[targetId] - refDetail.values[targetId]);
      }
      return normalizeZero(targetDetail.values[targetId]);
    };

    const baselineOutput = evalOutput(model);
    const nodesById = Object.create(null);
    for (const n of model.nodes) nodesById[n.id] = n;
    const edgesById = Object.create(null);
    for (const e of model.edges) edgesById[e.id] = e;
    const targetSpecs = Array.isArray(opts.targets)
      ? opts.targets
      : discoverSensitivityTargets(model);

    const entries = [];
    for (const spec of targetSpecs) {
      const kind = spec && spec.kind;
      const id = spec && spec.id;
      const range = spec && spec.range;
      let displayName = String(id);
      let baseValue = null;

      try {
        if (!['edge_coefficient', 'edge_scale', 'node_base'].includes(kind)) {
          throw new Error('Unsupported sensitivity parameter kind: ' + String(kind));
        }
        const normalizedRange = normalizeBounds(range);
        if (!normalizedRange) {
          throw new Error(
            'Invalid sensitivity range for "' +
              id +
              '": expected { min, max } or [min, max] with finite min <= max.'
          );
        }

        if (kind === 'node_base') {
          if (!Object.hasOwn(nodesById, id)) throw new Error('Unknown variable ID: ' + id);
          displayName = nodeLabel(nodesById[id]) + ' (base)';
          baseValue = nodesById[id].base;
        } else {
          if (!Object.hasOwn(edgesById, id)) throw new Error('Unknown relationship ID: ' + id);
          const edge = edgesById[id];
          const edgeName = nodeLabel(nodesById[edge.from]) + ' -> ' + nodeLabel(nodesById[edge.to]);
          if (kind === 'edge_coefficient') {
            displayName = edgeName + ' (coefficient)';
            baseValue = edge.coefficient;
          } else {
            if (edge.transform !== 'log') {
              throw new Error('Relationship "' + id + '" is linear and has no log scale parameter.');
            }
            displayName = edgeName + ' (scale)';
            baseValue =
              edge.scale === undefined || edge.scale === null
                ? DEFAULT_LEGACY_LOG_SCALE
                : edge.scale;
          }
        }

        const [min, max] = normalizedRange;
        const samples = [];
        for (let i = 0; i < steps; i++) {
          const paramValue =
            steps === 2
              ? i === 0
                ? min
                : max
              : min + ((max - min) * i) / (steps - 1);
          const perturbed = cloneWithParameter(model, spec, paramValue);
          const output = evalOutput(perturbed);
          samples.push({ paramValue: normalizeZero(paramValue), output });
        }

        const outputs = samples.map((s) => s.output);
        const low = normalizeZero(Math.min(...outputs));
        const high = normalizeZero(Math.max(...outputs));
        const swing = normalizeZero(high - low);

        entries.push({
          kind,
          id,
          name: displayName,
          range: [min, max],
          baseValue,
          valid: true,
          error: null,
          baselineOutput,
          atMin: samples[0].output,
          atMax: samples[samples.length - 1].output,
          low,
          high,
          swing,
          crossesZero: low < 0 && high > 0,
          samples,
        });
      } catch (err) {
        entries.push({
          kind,
          id,
          name: displayName,
          range: Array.isArray(range)
            ? range.slice()
            : isPlainObject(range)
              ? { ...range }
              : null,
          baseValue,
          valid: false,
          error: err.message,
          baselineOutput,
          atMin: null,
          atMax: null,
          low: null,
          high: null,
          swing: null,
          crossesZero: false,
          samples: [],
        });
      }
    }

    entries.sort((a, b) => {
      if (a.valid !== b.valid) return a.valid ? -1 : 1;
      if (a.valid && b.valid) {
        if (b.swing !== a.swing) return b.swing - a.swing;
      }
      const idCmp = cmpId(String(a.id), String(b.id));
      if (idCmp !== 0) return idCmp;
      return cmpId(String(a.kind), String(b.kind));
    });

    const targetMeta = baselineDetail.meta.nodes[targetId];
    return {
      targetId,
      targetName: targetMeta.name,
      targetUnit: targetMeta.unit,
      mode,
      steps,
      baselineOutput,
      label: SENSITIVITY_LABEL,
      entries,
      invalidCount: entries.filter((e) => !e.valid).length,
    };
  }

  const api = {
    CONFLICT_QUALIFICATION,
    SENSITIVITY_LABEL,
    normalizeInterventions,
    order,
    evaluateDetailed,
    explainSignConflict,
    sensitivityAnalysis,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CausalAnalysis = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
