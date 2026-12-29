/* Pure, deterministic DAG analysis, d-separation, backdoor identification,
 * layout-invariant SHA-256 semantic digesting, and rules-based model review.
 * Zero dependencies; compatible with both legacy v0 and schemaVersion 1 models.
 */
(function (root) {
  'use strict';

  const DEFAULT_MAX_PATHS = 200;
  const DEFAULT_MAX_CANDIDATES = 14;
  const MAX_BITMASK_CANDIDATES = 30;
  const DEFAULT_MAX_MINIMAL_SETS = 128;
  const DEFAULT_LOG_SCALE = 5;
  const GRAPH_BRAND = Symbol('CausalGraph.built');

  const REVIEW_DISCLAIMER =
    'Rules-based graph checks inspect DAG structure and metadata only. ' +
    'They do not prove empirical causal identification, functional-form correctness, ' +
    'or the absence of unobserved confounding.';

  const IDENTIFICATION_DISCLAIMER =
    'Structural graph identification assumes the specified DAG is accurate and omits no unmodeled confounders. ' +
    'It is a logical property of the graph, not empirical proof.';

  function cmpStr(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function assertNodeId(value, label) {
    if (typeof value !== 'string' || value.length === 0) {
      throw new Error((label || 'Node ID') + ' must be a non-empty string');
    }
    return value;
  }

  function normalizeIdList(input, graph, label) {
    const out = [];
    const seen = new Set();
    const items =
      input === undefined || input === null
        ? []
        : typeof input === 'string'
          ? [input]
          : Array.isArray(input) || input instanceof Set
            ? Array.from(input)
            : null;
    if (items === null) {
      throw new Error((label || 'Node ID list') + ' must be a string, array, or Set');
    }
    for (const id of items) {
      assertNodeId(id, label);
      if (!graph.nodeById.has(id)) {
        throw new Error('Unknown node ID: ' + id);
      }
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    out.sort(cmpStr);
    return out;
  }

  function isBuiltGraph(value) {
    return Boolean(value && typeof value === 'object' && value[GRAPH_BRAND] === true);
  }

  function isObserved(node) {
    return node.observed !== false;
  }

  function createGraphContainer(nodeById, parentsMap, childrenMap, edges, nodeIds) {
    const graph = {
      nodeById,
      parents: parentsMap,
      children: childrenMap,
      edges,
      nodeIds
    };
    Object.defineProperty(graph, GRAPH_BRAND, {
      value: true,
      enumerable: false,
      writable: false,
      configurable: false
    });
    return graph;
  }

  function runKahnSort(nodeIds, parentsMap, childrenMap) {
    const indegree = new Map();
    const ready = [];
    for (const id of nodeIds) {
      const deg = parentsMap.get(id).length;
      indegree.set(id, deg);
      if (deg === 0) {
        ready.push(id);
      }
    }
    // ready starts sorted because nodeIds is sorted.
    const sorted = [];
    while (ready.length > 0) {
      const id = ready.shift();
      sorted.push(id);
      const kids = childrenMap.get(id);
      for (const childId of kids) {
        const nextDeg = indegree.get(childId) - 1;
        indegree.set(childId, nextDeg);
        if (nextDeg === 0) {
          insertSorted(ready, childId);
        }
      }
    }
    if (sorted.length !== nodeIds.length) {
      const participants = findCycleParticipants(nodeIds, childrenMap, indegree);
      throw new Error(
        'Graph contains a cycle involving: ' + participants.join(', ')
      );
    }
    return sorted;
  }

  function insertSorted(arr, value) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cmpStr(arr[mid], value) < 0) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    arr.splice(lo, 0, value);
  }

  /* Tarjan SCC over remaining (indegree > 0) nodes to name exact cycle participants. */
  function findCycleParticipants(nodeIds, childrenMap, indegree) {
    const remaining = new Set();
    for (const id of nodeIds) {
      if (indegree.get(id) > 0) {
        remaining.add(id);
      }
    }
    let index = 0;
    const indices = new Map();
    const lowlink = new Map();
    const onStack = new Set();
    const stack = [];
    const participants = new Set();

    function strongConnect(v) {
      indices.set(v, index);
      lowlink.set(v, index);
      index += 1;
      stack.push(v);
      onStack.add(v);

      for (const w of childrenMap.get(v)) {
        if (!remaining.has(w)) continue;
        if (!indices.has(w)) {
          strongConnect(w);
          const nextLow = Math.min(lowlink.get(v), lowlink.get(w));
          lowlink.set(v, nextLow);
        } else if (onStack.has(w)) {
          const nextLow = Math.min(lowlink.get(v), indices.get(w));
          lowlink.set(v, nextLow);
        }
      }

      if (lowlink.get(v) === indices.get(v)) {
        const component = [];
        while (true) {
          const w = stack.pop();
          onStack.delete(w);
          component.push(w);
          if (w === v) break;
        }
        if (component.length > 1) {
          for (const member of component) participants.add(member);
        } else {
          const only = component[0];
          if (childrenMap.get(only).includes(only)) {
            participants.add(only);
          }
        }
      }
    }

    const sortedRemaining = Array.from(remaining).sort(cmpStr);
    for (const id of sortedRemaining) {
      if (!indices.has(id)) {
        strongConnect(id);
      }
    }

    if (participants.size === 0) {
      return sortedRemaining;
    }
    return Array.from(participants).sort(cmpStr);
  }

  /* =========================================================================
   * 1. Pure DAG Utilities
   * ========================================================================= */

  function buildGraph(model) {
    if (!isPlainObject(model) || !Array.isArray(model.nodes) || !Array.isArray(model.edges)) {
      throw new Error('Model must be an object with nodes and edges arrays');
    }

    const nodeById = new Map();
    for (const node of model.nodes) {
      if (!isPlainObject(node)) {
        throw new Error('Each node must be a plain object');
      }
      assertNodeId(node.id, 'Node ID');
      if (nodeById.has(node.id)) {
        throw new Error('Duplicate node ID: ' + node.id);
      }
      nodeById.set(node.id, node);
    }

    const nodeIds = Array.from(nodeById.keys()).sort(cmpStr);
    const parentSets = new Map();
    const childSets = new Map();
    for (const id of nodeIds) {
      parentSets.set(id, new Set());
      childSets.set(id, new Set());
    }

    const edges = [];
    for (const edge of model.edges) {
      if (!isPlainObject(edge)) {
        throw new Error('Each edge must be a plain object');
      }
      assertNodeId(edge.from, 'Edge source');
      assertNodeId(edge.to, 'Edge target');
      if (!nodeById.has(edge.from)) {
        throw new Error('Edge refers to missing source node: ' + edge.from);
      }
      if (!nodeById.has(edge.to)) {
        throw new Error('Edge refers to missing target node: ' + edge.to);
      }
      if (edge.from === edge.to) {
        throw new Error('Self-loop detected on node: ' + edge.from);
      }
      parentSets.get(edge.to).add(edge.from);
      childSets.get(edge.from).add(edge.to);
      edges.push(edge);
    }

    edges.sort(function (a, b) {
      const cFrom = cmpStr(a.from, b.from);
      if (cFrom !== 0) return cFrom;
      const cTo = cmpStr(a.to, b.to);
      if (cTo !== 0) return cTo;
      return cmpStr(String(a.id || ''), String(b.id || ''));
    });

    const parentsMap = new Map();
    const childrenMap = new Map();
    for (const id of nodeIds) {
      parentsMap.set(id, Array.from(parentSets.get(id)).sort(cmpStr));
      childrenMap.set(id, Array.from(childSets.get(id)).sort(cmpStr));
    }

    // Validate acyclicity immediately via deterministic Kahn's sort.
    runKahnSort(nodeIds, parentsMap, childrenMap);

    return createGraphContainer(nodeById, parentsMap, childrenMap, edges, nodeIds);
  }

  function toGraph(modelOrGraph) {
    return isBuiltGraph(modelOrGraph) ? modelOrGraph : buildGraph(modelOrGraph);
  }

  function buildManipulatedGraph(graph, treatmentId) {
    const parentSets = new Map();
    const childSets = new Map();
    for (const id of graph.nodeIds) {
      parentSets.set(id, new Set());
      childSets.set(id, new Set());
    }
    const keptEdges = [];
    for (const edge of graph.edges) {
      if (edge.from === treatmentId) continue;
      parentSets.get(edge.to).add(edge.from);
      childSets.get(edge.from).add(edge.to);
      keptEdges.push(edge);
    }
    const parentsMap = new Map();
    const childrenMap = new Map();
    for (const id of graph.nodeIds) {
      parentsMap.set(id, Array.from(parentSets.get(id)).sort(cmpStr));
      childrenMap.set(id, Array.from(childSets.get(id)).sort(cmpStr));
    }
    return createGraphContainer(graph.nodeById, parentsMap, childrenMap, keptEdges, graph.nodeIds.slice());
  }

  function parents(modelOrGraph, id) {
    const graph = toGraph(modelOrGraph);
    assertNodeId(id, 'Node ID');
    if (!graph.nodeById.has(id)) {
      throw new Error('Unknown node ID: ' + id);
    }
    return graph.parents.get(id).slice();
  }

  function children(modelOrGraph, id) {
    const graph = toGraph(modelOrGraph);
    assertNodeId(id, 'Node ID');
    if (!graph.nodeById.has(id)) {
      throw new Error('Unknown node ID: ' + id);
    }
    return graph.children.get(id).slice();
  }

  function ancestorsSet(graph, seedIds, includeSelf) {
    const visited = new Set(seedIds);
    const queue = seedIds.slice();
    const result = new Set(includeSelf ? seedIds : []);
    while (queue.length > 0) {
      const curr = queue.shift();
      for (const p of graph.parents.get(curr)) {
        if (!visited.has(p)) {
          visited.add(p);
          result.add(p);
          queue.push(p);
        }
      }
    }
    return result;
  }

  function descendantsSet(graph, seedIds, includeSelf) {
    const visited = new Set(seedIds);
    const queue = seedIds.slice();
    const result = new Set(includeSelf ? seedIds : []);
    while (queue.length > 0) {
      const curr = queue.shift();
      for (const c of graph.children.get(curr)) {
        if (!visited.has(c)) {
          visited.add(c);
          result.add(c);
          queue.push(c);
        }
      }
    }
    return result;
  }

  function ancestors(modelOrGraph, ids) {
    const graph = toGraph(modelOrGraph);
    const seedIds = normalizeIdList(ids, graph, 'ancestors ids');
    return Array.from(ancestorsSet(graph, seedIds, false)).sort(cmpStr);
  }

  function descendants(modelOrGraph, ids) {
    const graph = toGraph(modelOrGraph);
    const seedIds = normalizeIdList(ids, graph, 'descendants ids');
    return Array.from(descendantsSet(graph, seedIds, false)).sort(cmpStr);
  }

  function topologicalSort(modelOrGraph) {
    const graph = toGraph(modelOrGraph);
    return runKahnSort(graph.nodeIds, graph.parents, graph.children);
  }

  function directedPaths(modelOrGraph, fromId, toId, opts) {
    const graph = toGraph(modelOrGraph);
    assertNodeId(fromId, 'fromId');
    assertNodeId(toId, 'toId');
    if (!graph.nodeById.has(fromId)) throw new Error('Unknown node ID: ' + fromId);
    if (!graph.nodeById.has(toId)) throw new Error('Unknown node ID: ' + toId);

    const maxPaths =
      opts && Number.isInteger(opts.maxPaths) && opts.maxPaths >= 0
        ? opts.maxPaths
        : DEFAULT_MAX_PATHS;

    const paths = [];
    let truncated = false;
    const onPath = new Set([fromId]);
    const current = [fromId];

    function dfs(u) {
      if (truncated) return;
      if (u === toId) {
        if (paths.length >= maxPaths) {
          truncated = true;
          return;
        }
        paths.push(current.slice());
        return;
      }
      const kids = graph.children.get(u);
      for (let i = 0; i < kids.length; i += 1) {
        const next = kids[i];
        if (onPath.has(next)) continue;
        onPath.add(next);
        current.push(next);
        dfs(next);
        current.pop();
        onPath.delete(next);
        if (truncated) return;
      }
    }

    dfs(fromId);
    return { paths, truncated };
  }

  function classifyNodeKinds(directions) {
    const len = directions.length + 1;
    const kinds = new Array(len);
    for (let i = 0; i < len; i += 1) {
      if (i === 0 || i === len - 1) {
        kinds[i] = 'endpoint';
      } else {
        const prev = directions[i - 1];
        const next = directions[i];
        if (prev === 'forward' && next === 'backward') {
          kinds[i] = 'collider';
        } else if (prev === 'backward' && next === 'forward') {
          kinds[i] = 'fork';
        } else {
          kinds[i] = 'chain';
        }
      }
    }
    return kinds;
  }

  function undirectedPaths(modelOrGraph, fromId, toId, opts) {
    const graph = toGraph(modelOrGraph);
    assertNodeId(fromId, 'fromId');
    assertNodeId(toId, 'toId');
    if (!graph.nodeById.has(fromId)) throw new Error('Unknown node ID: ' + fromId);
    if (!graph.nodeById.has(toId)) throw new Error('Unknown node ID: ' + toId);

    const maxPaths =
      opts && Number.isInteger(opts.maxPaths) && opts.maxPaths >= 0
        ? opts.maxPaths
        : DEFAULT_MAX_PATHS;

    // Precompute deterministic sorted undirected neighbors per node.
    const neighbors = new Map();
    for (const id of graph.nodeIds) {
      const list = [];
      for (const c of graph.children.get(id)) {
        list.push({ id: c, direction: 'forward' });
      }
      for (const p of graph.parents.get(id)) {
        list.push({ id: p, direction: 'backward' });
      }
      list.sort(function (a, b) {
        const c = cmpStr(a.id, b.id);
        return c !== 0 ? c : cmpStr(a.direction, b.direction);
      });
      neighbors.set(id, list);
    }

    const paths = [];
    let truncated = false;
    const onPath = new Set([fromId]);
    const nodes = [fromId];
    const directions = [];

    function dfs(u) {
      if (truncated) return;
      if (u === toId) {
        if (paths.length >= maxPaths) {
          truncated = true;
          return;
        }
        paths.push({
          nodes: nodes.slice(),
          directions: directions.slice(),
          nodeKinds: classifyNodeKinds(directions)
        });
        return;
      }
      const adj = neighbors.get(u);
      for (let i = 0; i < adj.length; i += 1) {
        const step = adj[i];
        if (onPath.has(step.id)) continue;
        onPath.add(step.id);
        nodes.push(step.id);
        directions.push(step.direction);
        dfs(step.id);
        directions.pop();
        nodes.pop();
        onPath.delete(step.id);
        if (truncated) return;
      }
    }

    dfs(fromId);
    return { paths, truncated };
  }

  /* =========================================================================
   * 2. Exact d-separation (Bayes-Ball) & Backdoor Criterion
   * ========================================================================= */

  function isDSeparatedInternal(graph, xArr, yArr, zSet, ancOfZ) {
    const ySet = new Set(yArr);
    const visitedUp = new Set();
    const visitedDown = new Set();
    const queue = [];

    for (const x of xArr) {
      if (zSet.has(x)) continue;
      if (ySet.has(x)) return false;
      visitedUp.add(x);
      queue.push({ id: x, dir: 'up' });
    }

    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      const v = curr.id;
      if (ySet.has(v) && !zSet.has(v)) {
        return false;
      }

      if (curr.dir === 'up') {
        if (!zSet.has(v)) {
          for (const p of graph.parents.get(v)) {
            if (!visitedUp.has(p)) {
              visitedUp.add(p);
              queue.push({ id: p, dir: 'up' });
            }
          }
          for (const c of graph.children.get(v)) {
            if (!visitedDown.has(c)) {
              visitedDown.add(c);
              queue.push({ id: c, dir: 'down' });
            }
          }
        }
      } else {
        // Arrived from a parent (dir === 'down').
        if (!zSet.has(v)) {
          for (const c of graph.children.get(v)) {
            if (!visitedDown.has(c)) {
              visitedDown.add(c);
              queue.push({ id: c, dir: 'down' });
            }
          }
        }
        if (ancOfZ.has(v)) {
          for (const p of graph.parents.get(v)) {
            if (!visitedUp.has(p)) {
              visitedUp.add(p);
              queue.push({ id: p, dir: 'up' });
            }
          }
        }
      }
    }
    return true;
  }

  function isDSeparated(modelOrGraph, xIds, yIds, zIds) {
    const graph = toGraph(modelOrGraph);
    const xArr = normalizeIdList(xIds, graph, 'xIds');
    const yArr = normalizeIdList(yIds, graph, 'yIds');
    const zArr = normalizeIdList(zIds, graph, 'zIds');
    const zSet = new Set(zArr);
    const ancOfZ = ancestorsSet(graph, zArr, true);
    return isDSeparatedInternal(graph, xArr, yArr, zSet, ancOfZ);
  }

  function isPathActive(pathInfo, zSet, ancOfZ) {
    const nodes = pathInfo.nodes;
    const kinds = pathInfo.nodeKinds;
    if (nodes.length === 1) {
      return !zSet.has(nodes[0]);
    }
    if (zSet.has(nodes[0]) || zSet.has(nodes[nodes.length - 1])) {
      return false;
    }
    for (let i = 1; i < nodes.length - 1; i += 1) {
      const nodeId = nodes[i];
      const kind = kinds[i];
      if (kind === 'collider') {
        if (!ancOfZ.has(nodeId)) return false;
      } else {
        if (zSet.has(nodeId)) return false;
      }
    }
    return true;
  }

  function maskToIds(mask, candidates) {
    const out = [];
    for (let i = 0; i < candidates.length; i += 1) {
      if ((mask & (1 << i)) !== 0) out.push(candidates[i]);
    }
    return out;
  }

  function findMinimalSetsBFS(gUnder, treatmentId, outcomeId, candidates, maxSets) {
    const n = candidates.length;
    const foundMasks = [];
    const minimalSets = [];
    let truncated = false;

    for (let k = 1; k <= n; k += 1) {
      let stopped = false;

      function combine(start, remaining, mask) {
        if (stopped) return;
        if (remaining === 0) {
          for (let i = 0; i < foundMasks.length; i += 1) {
            if ((mask & foundMasks[i]) === foundMasks[i]) {
              return;
            }
          }
          const zArr = maskToIds(mask, candidates);
          const zSet = new Set(zArr);
          const ancOfZ = ancestorsSet(gUnder, zArr, true);
          if (isDSeparatedInternal(gUnder, [treatmentId], [outcomeId], zSet, ancOfZ)) {
            if (minimalSets.length >= maxSets) {
              truncated = true;
              stopped = true;
              return;
            }
            foundMasks.push(mask);
            minimalSets.push(zArr);
          }
          return;
        }
        for (let i = start; i <= n - remaining; i += 1) {
          const nextMask = mask | (1 << i);
          let dominated = false;
          for (let j = 0; j < foundMasks.length; j += 1) {
            if ((nextMask & foundMasks[j]) === foundMasks[j]) {
              dominated = true;
              break;
            }
          }
          if (dominated) continue;
          combine(i + 1, remaining - 1, nextMask);
          if (stopped) return;
        }
      }

      combine(0, k, 0);
      if (stopped) break;
    }

    minimalSets.sort(function (a, b) {
      if (a.length !== b.length) return a.length - b.length;
      for (let i = 0; i < a.length; i += 1) {
        const c = cmpStr(a[i], b[i]);
        if (c !== 0) return c;
      }
      return 0;
    });

    return { minimalSets, truncated };
  }

  function backwardPrune(gUnder, treatmentId, outcomeId, initialIds) {
    const current = initialIds.slice().sort(cmpStr);
    const zCheck = new Set(current);
    if (!isDSeparatedInternal(gUnder, [treatmentId], [outcomeId], zCheck, ancestorsSet(gUnder, current, true))) {
      return null;
    }
    let removed = true;
    while (removed) {
      removed = false;
      for (let i = current.length - 1; i >= 0; i -= 1) {
        const candidate = current[i];
        const trial = current.filter(function (id) { return id !== candidate; });
        const trialSet = new Set(trial);
        if (isDSeparatedInternal(gUnder, [treatmentId], [outcomeId], trialSet, ancestorsSet(gUnder, trial, true))) {
          current.splice(i, 1);
          removed = true;
        }
      }
    }
    return current;
  }

  function isSubset(sub, supSet) {
    for (let i = 0; i < sub.length; i += 1) {
      if (!supSet.has(sub[i])) return false;
    }
    return true;
  }

  function findMinimalSetsGreedy(gUnder, treatmentId, outcomeId, candidates, ancOfT, ancOfYUnder, colliderSet) {
    const results = [];
    const seenKeys = new Set();

    function trySeed(seed) {
      const pruned = backwardPrune(gUnder, treatmentId, outcomeId, seed);
      if (!pruned) return;
      const key = JSON.stringify(pruned);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        results.push(pruned);
      }
    }

    const colliderAndDesc = colliderSet.size > 0
      ? descendantsSet(gUnder, Array.from(colliderSet), true)
      : new Set();

    trySeed(candidates);
    trySeed(candidates.filter(function (id) { return !colliderAndDesc.has(id); }));
    trySeed(candidates.filter(function (id) { return ancOfT.has(id) && ancOfYUnder.has(id); }));
    trySeed(candidates.filter(function (id) { return ancOfT.has(id) && !colliderAndDesc.has(id); }));
    trySeed(candidates.filter(function (id) { return ancOfYUnder.has(id) && !colliderAndDesc.has(id); }));

    results.sort(function (a, b) {
      if (a.length !== b.length) return a.length - b.length;
      for (let i = 0; i < a.length; i += 1) {
        const c = cmpStr(a[i], b[i]);
        if (c !== 0) return c;
      }
      return 0;
    });

    // Enforce strict minimality across all discovered sets (drop strict supersets).
    const minimal = [];
    for (let i = 0; i < results.length; i += 1) {
      const candidate = results[i];
      const candSet = new Set(candidate);
      let dominated = false;
      for (let j = 0; j < minimal.length; j += 1) {
        if (isSubset(minimal[j], candSet)) {
          dominated = true;
          break;
        }
      }
      if (!dominated) {
        minimal.push(candidate);
      }
    }
    return minimal;
  }

  function analyzeBackdoor(modelOrGraph, treatmentId, outcomeId, opts) {
    const graph = toGraph(modelOrGraph);
    assertNodeId(treatmentId, 'treatmentId');
    assertNodeId(outcomeId, 'outcomeId');
    if (!graph.nodeById.has(treatmentId)) throw new Error('Unknown treatment node ID: ' + treatmentId);
    if (!graph.nodeById.has(outcomeId)) throw new Error('Unknown outcome node ID: ' + outcomeId);
    if (treatmentId === outcomeId) {
      throw new Error('Treatment and outcome must be distinct nodes: ' + treatmentId);
    }

    const maxPaths =
      opts && Number.isInteger(opts.maxPaths) && opts.maxPaths >= 0
        ? opts.maxPaths
        : DEFAULT_MAX_PATHS;
    const maxCandidates =
      opts && Number.isInteger(opts.maxCandidates) && opts.maxCandidates >= 0
        ? Math.min(opts.maxCandidates, MAX_BITMASK_CANDIDATES)
        : DEFAULT_MAX_CANDIDATES;
    const maxMinimalSets =
      opts && Number.isInteger(opts.maxMinimalSets) && opts.maxMinimalSets >= 1
        ? opts.maxMinimalSets
        : DEFAULT_MAX_MINIMAL_SETS;

    const gUnder = buildManipulatedGraph(graph, treatmentId);
    const descOfT = descendantsSet(graph, [treatmentId], false);
    const ancOfT = ancestorsSet(graph, [treatmentId], false);
    const ancOfYUnder = ancestorsSet(gUnder, [outcomeId], false);

    const unobservedSet = new Set();
    for (const id of graph.nodeIds) {
      if (!isObserved(graph.nodeById.get(id))) {
        unobservedSet.add(id);
      }
    }
    const unobservedNodes = Array.from(unobservedSet).sort(cmpStr);

    const dirRes = directedPaths(graph, treatmentId, outcomeId, { maxPaths });
    const mediatorSet = new Set();
    for (const path of dirRes.paths) {
      for (let i = 1; i < path.length - 1; i += 1) {
        mediatorSet.add(path[i]);
      }
    }
    const mediators = Array.from(mediatorSet).sort(cmpStr);

    const allUndirRes = undirectedPaths(graph, treatmentId, outcomeId, { maxPaths });
    const colliderSet = new Set();
    for (const p of allUndirRes.paths) {
      for (let i = 1; i < p.nodes.length - 1; i += 1) {
        if (p.nodeKinds[i] === 'collider') {
          colliderSet.add(p.nodes[i]);
        }
      }
    }
    const colliders = Array.from(colliderSet).sort(cmpStr);

    const backdoorRes = undirectedPaths(gUnder, treatmentId, outcomeId, { maxPaths });
    const backdoorPaths = backdoorRes.paths.filter(function (p) {
      return p.directions.length > 0 && p.directions[0] === 'backward';
    });

    const emptySet = new Set();
    const openBackdoorPaths = [];
    const confounderSet = new Set();
    const mBiasWarnings = [];
    const seenMBias = new Set();

    for (const p of backdoorPaths) {
      if (isPathActive(p, emptySet, emptySet)) {
        openBackdoorPaths.push(p.nodes.slice());
        for (let i = 1; i < p.nodes.length - 1; i += 1) {
          const nid = p.nodes[i];
          if (ancOfT.has(nid) && ancOfYUnder.has(nid)) {
            confounderSet.add(nid);
          }
        }
      } else {
        // Blocked under empty conditioning set => contains at least one collider.
        for (let i = 1; i < p.nodes.length - 1; i += 1) {
          if (p.nodeKinds[i] !== 'collider') continue;
          const colId = p.nodes[i];
          const key = colId + '|' + p.nodes.join('->');
          if (seenMBias.has(key)) continue;
          seenMBias.add(key);

          const condSet = new Set([colId]);
          const ancOfCond = ancestorsSet(gUnder, [colId], true);
          const opensPath = isPathActive(p, condSet, ancOfCond);
          if (opensPath) {
            mBiasWarnings.push({
              collider: colId,
              path: p.nodes.slice(),
              observed: !unobservedSet.has(colId),
              message:
                'Conditioning on collider "' + colId + '" (or its descendants) opens backdoor path: ' +
                p.nodes.join(' — ')
            });
          }
        }
      }
    }

    const confounders = Array.from(confounderSet).sort(cmpStr);
    const unobservedConfounders = confounders.filter(function (id) {
      return unobservedSet.has(id);
    });

    const blockedByDefault = isDSeparatedInternal(
      gUnder,
      [treatmentId],
      [outcomeId],
      emptySet,
      emptySet
    );

    const eligibleCandidates = graph.nodeIds.filter(function (id) {
      return (
        id !== treatmentId &&
        id !== outcomeId &&
        !descOfT.has(id) &&
        !unobservedSet.has(id)
      );
    });

    let minimalAdjustmentSets = [];
    let searchTruncated = false;

    if (blockedByDefault) {
      minimalAdjustmentSets = [[]];
    } else if (eligibleCandidates.length <= maxCandidates) {
      const bfsRes = findMinimalSetsBFS(
        gUnder,
        treatmentId,
        outcomeId,
        eligibleCandidates,
        maxMinimalSets
      );
      minimalAdjustmentSets = bfsRes.minimalSets;
      searchTruncated = bfsRes.truncated;
    } else {
      searchTruncated = true;
      minimalAdjustmentSets = findMinimalSetsGreedy(
        gUnder,
        treatmentId,
        outcomeId,
        eligibleCandidates,
        ancOfT,
        ancOfYUnder,
        colliderSet
      );
    }

    let identifiable = false;
    let reason = 'no_valid_backdoor_set';
    if (blockedByDefault) {
      identifiable = true;
      reason = 'no_open_backdoor_paths';
    } else if (minimalAdjustmentSets.length > 0) {
      identifiable = true;
      reason = 'backdoor_satisfied';
    } else {
      const hasUnobservedBlockerIssue = openBackdoorPaths.some(function (path) {
        return path.slice(1, -1).some(function (id) {
          return unobservedSet.has(id);
        });
      });
      if (unobservedConfounders.length > 0 || hasUnobservedBlockerIssue) {
        reason = 'unobserved_confounding';
      } else if (searchTruncated) {
        reason = 'search_truncated';
      } else {
        reason = 'no_valid_backdoor_set';
      }
    }

    const unblockedBackdoorPaths = identifiable ? [] : openBackdoorPaths.slice();

    return {
      treatment: treatmentId,
      outcome: outcomeId,
      identifiable,
      reason,
      structuralOnly: true,
      disclaimer: IDENTIFICATION_DISCLAIMER,
      blockedByDefault,
      openBackdoorPaths,
      unblockedBackdoorPaths,
      minimalAdjustmentSets,
      searchTruncated,
      pathsTruncated: dirRes.truncated || allUndirRes.truncated || backdoorRes.truncated,
      confounders,
      unobservedConfounders,
      mediators,
      colliders,
      descendantsOfTreatment: Array.from(descOfT).sort(cmpStr),
      unobservedNodes,
      mBiasWarnings
    };
  }

  function isValidAdjustmentSet(modelOrGraph, treatmentId, outcomeId, zIds) {
    const graph = toGraph(modelOrGraph);
    assertNodeId(treatmentId, 'treatmentId');
    assertNodeId(outcomeId, 'outcomeId');
    if (!graph.nodeById.has(treatmentId)) throw new Error('Unknown treatment node ID: ' + treatmentId);
    if (!graph.nodeById.has(outcomeId)) throw new Error('Unknown outcome node ID: ' + outcomeId);
    if (treatmentId === outcomeId) {
      throw new Error('Treatment and outcome must be distinct nodes: ' + treatmentId);
    }

    const zArr = normalizeIdList(zIds, graph, 'adjustment set');
    const zSet = new Set(zArr);
    const gUnder = buildManipulatedGraph(graph, treatmentId);
    const reasons = [];

    const badEndpoints = zArr.filter(function (id) {
      return id === treatmentId || id === outcomeId;
    });
    const includesTreatmentOrOutcome = badEndpoints.length > 0;
    if (includesTreatmentOrOutcome) {
      reasons.push({
        code: 'includes_treatment_or_outcome',
        message: 'Adjustment set cannot include the treatment or outcome variable: ' + badEndpoints.join(', '),
        nodes: badEndpoints
      });
    }

    const descOfT = descendantsSet(graph, [treatmentId], false);
    const descIncluded = zArr.filter(function (id) {
      return descOfT.has(id);
    });
    const includesDescendantOfTreatment = descIncluded.length > 0;
    if (includesDescendantOfTreatment) {
      reasons.push({
        code: 'includes_descendant_of_treatment',
        message:
          'Adjustment set includes descendant(s) of treatment (risk of post-treatment / mediator or collider bias): ' +
          descIncluded.join(', '),
        nodes: descIncluded
      });
    }

    const dirRes = directedPaths(graph, treatmentId, outcomeId, { maxPaths: DEFAULT_MAX_PATHS });
    const mediatorSet = new Set();
    for (const path of dirRes.paths) {
      for (let i = 1; i < path.length - 1; i += 1) {
        mediatorSet.add(path[i]);
      }
    }
    const mediatorBiasNodes = zArr.filter(function (id) {
      return mediatorSet.has(id);
    });
    if (mediatorBiasNodes.length > 0) {
      reasons.push({
        code: 'mediator_conditioning',
        message:
          'Conditioning on mediator(s) blocks part of the causal effect of treatment on outcome: ' +
          mediatorBiasNodes.join(', '),
        nodes: mediatorBiasNodes
      });
    }

    const usesUnobserved = zArr.filter(function (id) {
      return !isObserved(graph.nodeById.get(id));
    });
    if (usesUnobserved.length > 0) {
      reasons.push({
        code: 'uses_unobserved',
        message: 'Adjustment set includes unobserved variable(s): ' + usesUnobserved.join(', '),
        nodes: usesUnobserved
      });
    }

    const evalArr = zArr.filter(function (id) {
      return id !== treatmentId && id !== outcomeId;
    });
    const evalSet = new Set(evalArr);
    const ancOfEval = ancestorsSet(gUnder, evalArr, true);
    const dSeparated = isDSeparatedInternal(gUnder, [treatmentId], [outcomeId], evalSet, ancOfEval);

    const backdoorRes = undirectedPaths(gUnder, treatmentId, outcomeId, { maxPaths: DEFAULT_MAX_PATHS });
    const emptySet = new Set();
    const openedColliderPaths = [];
    const unblockedBackdoorPaths = [];

    for (const p of backdoorRes.paths) {
      if (isPathActive(p, evalSet, ancOfEval)) {
        unblockedBackdoorPaths.push(p.nodes.slice());
        if (!isPathActive(p, emptySet, emptySet)) {
          openedColliderPaths.push(p.nodes.slice());
        }
      }
    }

    if (openedColliderPaths.length > 0) {
      reasons.push({
        code: 'opens_collider_path',
        message:
          'Conditioning opens ' +
          openedColliderPaths.length +
          ' previously blocked collider path(s) (M-bias / collider bias): ' +
          openedColliderPaths.map(function (p) { return p.join(' — '); }).join('; ')
      });
    }

    if (!dSeparated) {
      reasons.push({
        code: 'unblocked_backdoor_path',
        message:
          unblockedBackdoorPaths.length > 0
            ? 'Backdoor path(s) remain open: ' +
              unblockedBackdoorPaths.map(function (p) { return p.join(' — '); }).join('; ')
            : 'Treatment and outcome are not d-separated in the backdoor-manipulated graph.'
      });
    }

    const valid =
      !includesTreatmentOrOutcome &&
      !includesDescendantOfTreatment &&
      usesUnobserved.length === 0 &&
      dSeparated;

    return {
      valid,
      reasons,
      includesTreatmentOrOutcome,
      includesDescendantOfTreatment,
      mediatorBiasNodes,
      usesUnobserved,
      openedColliderPaths,
      unblockedBackdoorPaths
    };
  }

  /* =========================================================================
   * 3. Layout-Invariant Semantic Digest (Pure-JS FIPS 180-4 SHA-256)
   * ========================================================================= */

  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function utf8Bytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i += 1) {
      let code = str.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
          i += 1;
        }
      }
      if (code < 0x80) {
        out.push(code);
      } else if (code < 0x800) {
        out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else if (code < 0x10000) {
        out.push(
          0xe0 | (code >> 12),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        );
      } else {
        out.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        );
      }
    }
    return out;
  }

  function rotr(x, n) {
    return (x >>> n) | (x << (32 - n));
  }

  function sha256Hex(input) {
    const bytes = utf8Bytes(String(input));
    const bitLenHi = Math.floor((bytes.length * 8) / 0x100000000);
    const bitLenLo = (bytes.length * 8) >>> 0;

    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) {
      bytes.push(0);
    }
    bytes.push(
      (bitLenHi >>> 24) & 0xff, (bitLenHi >>> 16) & 0xff, (bitLenHi >>> 8) & 0xff, bitLenHi & 0xff,
      (bitLenLo >>> 24) & 0xff, (bitLenLo >>> 16) & 0xff, (bitLenLo >>> 8) & 0xff, bitLenLo & 0xff
    );

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;

    const w = new Uint32Array(64);
    for (let offset = 0; offset < bytes.length; offset += 64) {
      for (let i = 0; i < 16; i += 1) {
        const j = offset + i * 4;
        w[i] =
          ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i += 1) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }

      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;
      let f = h5;
      let g = h6;
      let h = h7;

      for (let i = 0; i < 64; i += 1) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;

        h = g;
        g = f;
        f = e;
        e = (d + temp1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) >>> 0;
      }

      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + h) >>> 0;
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7]
      .map(function (word) { return word.toString(16).padStart(8, '0'); })
      .join('');
  }

  function canonicalGraphPayload(modelOrGraph) {
    let rawNodes;
    let rawEdges;
    if (isBuiltGraph(modelOrGraph)) {
      rawNodes = modelOrGraph.nodeIds.map(function (id) { return modelOrGraph.nodeById.get(id); });
      rawEdges = modelOrGraph.edges;
    } else if (isPlainObject(modelOrGraph) && Array.isArray(modelOrGraph.nodes) && Array.isArray(modelOrGraph.edges)) {
      rawNodes = modelOrGraph.nodes;
      rawEdges = modelOrGraph.edges;
    } else {
      throw new Error('Model must be an object with nodes and edges arrays');
    }

    const nodes = rawNodes
      .map(function (n) {
        return {
          id: n.id,
          role: n.role !== undefined ? n.role : null,
          observed: isObserved(n)
        };
      })
      .sort(function (a, b) {
        return cmpStr(String(a.id), String(b.id));
      });

    const edges = rawEdges
      .map(function (e) {
        return {
          from: e.from,
          to: e.to,
          transform: e.transform !== undefined ? e.transform : 'linear'
        };
      })
      .sort(function (a, b) {
        const cFrom = cmpStr(String(a.from), String(b.from));
        if (cFrom !== 0) return cFrom;
        const cTo = cmpStr(String(a.to), String(b.to));
        if (cTo !== 0) return cTo;
        return cmpStr(String(a.transform), String(b.transform));
      });

    return { nodes, edges };
  }

  function graphDigest(modelOrGraph) {
    return sha256Hex(JSON.stringify(canonicalGraphPayload(modelOrGraph)));
  }

  /* =========================================================================
   * 4. Graph-aware Rules-Based Model Reviewer
   * ========================================================================= */

  function summarizeDiagnostics(diagnostics) {
    let errors = 0;
    let warnings = 0;
    let info = 0;
    for (const d of diagnostics) {
      if (d.severity === 'error') errors += 1;
      else if (d.severity === 'warning') warnings += 1;
      else info += 1;
    }
    return { errors, warnings, info };
  }

  function reviewResult(diagnostics) {
    return {
      diagnostics,
      summary: summarizeDiagnostics(diagnostics),
      source: 'rules',
      disclaimer: REVIEW_DISCLAIMER
    };
  }

  function checkProvenance(item, subjectType, itemId, label, pushDiag) {
    const prov = item.provenance;
    if (!isPlainObject(prov)) {
      pushDiag({
        id: 'prov-missing:' + subjectType + ':' + itemId,
        severity: 'info',
        category: 'provenance',
        subject: { type: subjectType, id: itemId },
        title: 'No provenance metadata on ' + label,
        detail:
          'This ' + subjectType + ' has no provenance record (typical of legacy v0 models). ' +
          'Treat its specification as an unverified assumption until documented.',
        basis: 'provenance'
      });
      return;
    }

    const sourceType = typeof prov.sourceType === 'string' ? prov.sourceType : 'assumption';
    const strength = typeof prov.strength === 'string' ? prov.strength : 'low';
    const citation = typeof prov.citation === 'string' ? prov.citation.trim() : '';

    if (sourceType !== 'assumption' && citation.length === 0) {
      pushDiag({
        id: 'prov-citation:' + subjectType + ':' + itemId,
        severity: 'warning',
        category: 'provenance_citation',
        subject: { type: subjectType, id: itemId },
        title: 'Missing citation for non-assumption provenance on ' + label,
        detail:
          'Provenance sourceType is "' + sourceType + '" without a citation. ' +
          'Add a source reference or reclassify as an assumption.',
        basis: 'provenance'
      });
    } else if (sourceType === 'assumption') {
      pushDiag({
        id: 'prov-assumption:' + subjectType + ':' + itemId,
        severity: 'info',
        category: 'provenance',
        subject: { type: subjectType, id: itemId },
        title: 'Assumption-based specification on ' + label,
        detail:
          'Provenance is marked sourceType="assumption", strength="' + strength + '". ' +
          'Do not interpret model outputs as empirically validated estimates.',
        basis: 'provenance'
      });
    } else if (strength === 'low') {
      pushDiag({
        id: 'prov-weak:' + subjectType + ':' + itemId,
        severity: 'warning',
        category: 'provenance',
        subject: { type: subjectType, id: itemId },
        title: 'Weak evidence strength on ' + label,
        detail:
          'Provenance sourceType="' + sourceType + '" is marked strength="low". ' +
          'Treat this specification cautiously and consider sensitivity analysis.',
        basis: 'provenance'
      });
    }
  }

  function reviewModel(model, opts) {
    const diagnostics = [];
    const pushDiag = function (d) { diagnostics.push(d); };

    let graph;
    try {
      graph = toGraph(model);
    } catch (err) {
      pushDiag({
        id: 'graph-invalid',
        severity: 'error',
        category: 'graph_validity',
        subject: { type: 'model', id: 'model' },
        title: 'Invalid DAG structure',
        detail: err && err.message ? err.message : String(err),
        basis: 'graph'
      });
      return reviewResult(diagnostics);
    }

    const digest = graphDigest(graph);

    const interventions = [];
    const outcomes = [];
    const contextNodes = [];

    for (const id of graph.nodeIds) {
      const node = graph.nodeById.get(id);
      const label = node.name ? '"' + node.name + '" (' + id + ')' : '"' + id + '"';
      const pList = graph.parents.get(id);
      const cList = graph.children.get(id);

      if (node.role === 'intervention') interventions.push(id);
      if (node.role === 'outcome' || node.role === 'objective') outcomes.push(id);
      if (node.role === 'context') contextNodes.push(id);

      if (node.role === 'intervention' && pList.length > 0) {
        pushDiag({
          id: 'endogenous-intervention:' + id,
          severity: 'info',
          category: 'endogenous_intervention',
          subject: { type: 'node', id },
          title: 'Endogenous intervention ' + label,
          detail:
            'Intervention "' + id + '" has incoming edge(s) from ' + pList.join(', ') + '. ' +
            'Distinguish observational values (driven by parents) from do(' + id + ') interventions, which cut incoming edges.',
          basis: 'graph'
        });
      }

      if (node.role === 'mediator' && (pList.length === 0 || cList.length === 0)) {
        const missing =
          pList.length === 0 && cList.length === 0
            ? 'both incoming and outgoing edges'
            : pList.length === 0
              ? 'an incoming edge'
              : 'an outgoing edge';
        pushDiag({
          id: 'role-mediator:' + id,
          severity: 'warning',
          category: 'role_anomaly',
          subject: { type: 'node', id },
          title: 'Mediator ' + label + ' is missing ' + missing,
          detail:
            'A mediator should lie on a directed path with at least one parent and one child. ' +
            'Verify its role or add the missing structural relationship(s).',
          basis: 'graph'
        });
      }

      if (node.role === 'objective' && cList.length > 0) {
        pushDiag({
          id: 'role-objective-outgoing:' + id,
          severity: 'warning',
          category: 'role_anomaly',
          subject: { type: 'node', id },
          title: 'Objective ' + label + ' has outgoing edge(s)',
          detail:
            'Objective "' + id + '" feeds into ' + cList.join(', ') + '. ' +
            'Objectives are typically terminal targets unless downstream feedback is intended.',
          basis: 'graph'
        });
      }

      if (!isObserved(node)) {
        pushDiag({
          id: 'unobserved-node:' + id,
          severity: 'info',
          category: 'unobserved_node',
          subject: { type: 'node', id },
          title: 'Unobserved variable ' + label,
          detail:
            'Variable "' + id + '" is marked observed=false and cannot be included in empirical backdoor adjustment sets.',
          basis: 'metadata'
        });
      }

      checkProvenance(node, 'node', id, label, pushDiag);
    }

    if (contextNodes.length > 0) {
      pushDiag({
        id: 'context-vs-intervention',
        severity: 'info',
        category: 'context_vs_intervention',
        subject: { type: 'model', id: 'model' },
        title: 'Context variables differ from manipulable interventions',
        detail:
          'Model includes context node(s): ' + contextNodes.join(', ') + '. ' +
          'Setting context values represents background conditions rather than actionable policy interventions, even if evaluated through overrides.',
        basis: 'graph'
      });
    }

    for (const t of interventions) {
      for (const y of outcomes) {
        if (t === y) continue;
        const analysis = analyzeBackdoor(graph, t, y, opts);
        const pairId = t + '->' + y;

        if (!analysis.identifiable) {
          pushDiag({
            id: 'backdoor-unidentified:' + pairId,
            severity: 'warning',
            category: 'unobserved_confounding',
            subject: { type: 'pair', id: pairId },
            title: 'Effect of ' + t + ' on ' + y + ' is not backdoor-identifiable',
            detail:
              'Reason: ' + analysis.reason + '. ' +
              (analysis.unobservedConfounders.length > 0
                ? 'Unobserved confounder(s): ' + analysis.unobservedConfounders.join(', ') + '. '
                : '') +
              (analysis.unblockedBackdoorPaths.length > 0
                ? 'Unblocked backdoor path(s): ' +
                  analysis.unblockedBackdoorPaths.map(function (p) { return p.join(' — '); }).join('; ') + '.'
                : 'No valid observed adjustment set was found.'),
            basis: 'graph'
          });
        } else if (!analysis.blockedByDefault) {
          const minSetsText = analysis.minimalAdjustmentSets
            .map(function (s) { return '{' + s.join(', ') + '}'; })
            .join(', ');
          pushDiag({
            id: 'backdoor-open:' + pairId,
            severity: 'warning',
            category: 'open_backdoor',
            subject: { type: 'pair', id: pairId },
            title: 'Open backdoor path(s) between ' + t + ' and ' + y,
            detail:
              'Confounder(s): ' + (analysis.confounders.join(', ') || 'none listed') + '. ' +
              'Open path(s): ' + analysis.openBackdoorPaths.map(function (p) { return p.join(' — '); }).join('; ') + '. ' +
              'Minimal observed adjustment set(s): ' + minSetsText + '. ' +
              'Structural DAG result only; assumes no omitted confounders.',
            basis: 'graph'
          });
        }

        for (const w of analysis.mBiasWarnings) {
          pushDiag({
            id: 'm-bias:' + pairId + ':' + w.collider + ':' + w.path.join('->'),
            severity: 'info',
            category: 'm_bias',
            subject: { type: 'pair', id: pairId },
            title: 'Avoid conditioning on collider "' + w.collider + '" for ' + t + ' → ' + y,
            detail: w.message,
            basis: 'graph'
          });
        }
      }
    }

    for (const edge of graph.edges) {
      const edgeId = typeof edge.id === 'string' && edge.id.length > 0
        ? edge.id
        : edge.from + '->' + edge.to;
      const label = edge.id
        ? '"' + edge.id + '" (' + edge.from + ' → ' + edge.to + ')'
        : '(' + edge.from + ' → ' + edge.to + ')';

      if (edge.transform === 'log') {
        const hasExplicitScale = Number.isFinite(edge.scale) && edge.scale > 0;
        const scale = hasExplicitScale ? edge.scale : DEFAULT_LOG_SCALE;
        pushDiag({
          id: 'log-domain:' + edgeId,
          severity: 'info',
          category: 'log_domain',
          subject: { type: 'edge', id: edgeId },
          title: 'Logarithmic domain constraint on edge ' + label,
          detail:
            'Edge uses transform="log" with scale=' + scale +
            (hasExplicitScale ? '' : ' (legacy default; schema v1 requires explicit positive finite edge.scale)') +
            '. Changes in "' + edge.from + '" from its base value must satisfy diff > -' + scale + '.',
          basis: 'domain'
        });
      }

      if (isPlainObject(edge.empiricalReceipt)) {
        const receiptDigest = edge.empiricalReceipt.graphDigest;
        if (typeof receiptDigest !== 'string' || receiptDigest !== digest) {
          pushDiag({
            id: 'stale-receipt:' + edgeId,
            severity: 'warning',
            category: 'stale_receipt',
            subject: { type: 'edge', id: edgeId },
            title: 'Stale empirical receipt on edge ' + label,
            detail:
              'Stored receipt graphDigest (' +
              (typeof receiptDigest === 'string' ? receiptDigest.slice(0, 12) : 'missing') +
              ') does not match current graphDigest (' + digest.slice(0, 12) + '). ' +
              'Re-estimate after graph structure changes.',
            basis: 'provenance'
          });
        }
      }

      checkProvenance(edge, 'edge', edgeId, label, pushDiag);
    }

    return reviewResult(diagnostics);
  }

  function reviewNode(model, nodeId, opts) {
    assertNodeId(nodeId, 'nodeId');
    const full = reviewModel(model, opts);
    if (full.summary.errors > 0 && full.diagnostics.some(function (d) { return d.category === 'graph_validity'; })) {
      return full;
    }
    const graph = toGraph(model);
    if (!graph.nodeById.has(nodeId)) {
      return reviewResult([
        {
          id: 'unknown-node:' + nodeId,
          severity: 'error',
          category: 'graph_validity',
          subject: { type: 'node', id: nodeId },
          title: 'Unknown node ID',
          detail: 'Node "' + nodeId + '" does not exist in the model.',
          basis: 'graph'
        }
      ]);
    }
    const filtered = full.diagnostics.filter(function (d) {
      if (d.subject.type === 'node' && d.subject.id === nodeId) return true;
      if (d.subject.type === 'pair') {
        const parts = d.subject.id.split('->');
        return parts[0] === nodeId || parts[1] === nodeId;
      }
      return false;
    });
    return reviewResult(filtered);
  }

  function reviewEdge(model, edgeId, opts) {
    assertNodeId(edgeId, 'edgeId');
    const full = reviewModel(model, opts);
    if (full.summary.errors > 0 && full.diagnostics.some(function (d) { return d.category === 'graph_validity'; })) {
      return full;
    }
    const graph = toGraph(model);
    const exists = graph.edges.some(function (e) {
      const id = typeof e.id === 'string' && e.id.length > 0 ? e.id : e.from + '->' + e.to;
      return id === edgeId;
    });
    if (!exists) {
      return reviewResult([
        {
          id: 'unknown-edge:' + edgeId,
          severity: 'error',
          category: 'graph_validity',
          subject: { type: 'edge', id: edgeId },
          title: 'Unknown edge ID',
          detail: 'Edge "' + edgeId + '" does not exist in the model.',
          basis: 'graph'
        }
      ]);
    }
    const filtered = full.diagnostics.filter(function (d) {
      return d.subject.type === 'edge' && d.subject.id === edgeId;
    });
    return reviewResult(filtered);
  }

  const api = {
    buildGraph,
    parents,
    children,
    ancestors,
    descendants,
    topologicalSort,
    directedPaths,
    undirectedPaths,
    isDSeparated,
    analyzeBackdoor,
    isValidAdjustmentSet,
    graphDigest,
    reviewModel,
    reviewNode,
    reviewEdge
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CausalGraph = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
