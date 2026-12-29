/* Counterfactual motion & interaction primitives. Zero dependencies, pure UMD. */
(function (root) {
  'use strict';

  const MAX_DT_SEC = 0.05;
  const MAX_SUBSTEP_SEC = 0.004;
  const MAX_TRACKED_VELOCITY = 10000;

  const SPRING_PRESETS = Object.freeze({
    default: Object.freeze({ response: 0.34, dampingRatio: 1.0, restDelta: 0.001, restVelocity: 0.005 }),
    camera: Object.freeze({ response: 0.32, dampingRatio: 1.0, restDelta: 0.0005, restVelocity: 0.002 }),
    momentum: Object.freeze({ response: 0.36, dampingRatio: 0.82, restDelta: 0.5, restVelocity: 2.0 }),
    snappy: Object.freeze({ response: 0.24, dampingRatio: 1.0, restDelta: 0.001, restVelocity: 0.005 })
  });

  function resolveSpringConfig(config) {
    const base = SPRING_PRESETS.default;
    const response = config && config.response !== undefined ? config.response : base.response;
    const dampingRatio = config && config.dampingRatio !== undefined ? config.dampingRatio : base.dampingRatio;
    const restDelta = config && config.restDelta !== undefined ? config.restDelta : base.restDelta;
    const restVelocity = config && config.restVelocity !== undefined ? config.restVelocity : base.restVelocity;
    const { stiffness, damping } = springConstants(response, dampingRatio);
    return { response, dampingRatio, restDelta, restVelocity, stiffness, damping };
  }

  function springConstants(response, dampingRatio) {
    if (typeof response !== 'number' || !Number.isFinite(response) || response <= 0) {
      throw new Error('Spring response must be a positive finite number');
    }
    if (typeof dampingRatio !== 'number' || !Number.isFinite(dampingRatio) || dampingRatio <= 0) {
      throw new Error('Spring dampingRatio must be a positive finite number');
    }
    const omega = (2 * Math.PI) / response;
    return {
      stiffness: omega * omega,
      damping: 2 * dampingRatio * omega
    };
  }

  function stepSpring(state, target, dtSec, config) {
    const cfg = resolveSpringConfig(config);
    let value = state && Number.isFinite(state.value) ? state.value : 0;
    let velocity = state && Number.isFinite(state.velocity) ? state.velocity : 0;
    const goal = Number.isFinite(target) ? target : value;

    const dt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, MAX_DT_SEC) : 0;
    if (dt > 0) {
      const steps = Math.max(1, Math.ceil(dt / MAX_SUBSTEP_SEC));
      const h = dt / steps;
      const k = cfg.stiffness;
      const c = cfg.damping;

      for (let i = 0; i < steps; i++) {
        // RK4 integration for rock-solid critically damped precision across refresh rates
        const k1x = velocity;
        const k1v = -k * (value - goal) - c * velocity;

        const x2 = value + 0.5 * h * k1x;
        const v2 = velocity + 0.5 * h * k1v;
        const k2x = v2;
        const k2v = -k * (x2 - goal) - c * v2;

        const x3 = value + 0.5 * h * k2x;
        const v3 = velocity + 0.5 * h * k2v;
        const k3x = v3;
        const k3v = -k * (x3 - goal) - c * v3;

        const x4 = value + h * k3x;
        const v4 = velocity + h * k3v;
        const k4x = v4;
        const k4v = -k * (x4 - goal) - c * v4;

        value += (h / 6) * (k1x + 2 * k2x + 2 * k3x + k4x);
        velocity += (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
      }
    }

    if (Math.abs(goal - value) <= cfg.restDelta && Math.abs(velocity) <= cfg.restVelocity) {
      return { value: goal, velocity: 0, settled: true };
    }
    return { value, velocity, settled: false };
  }

  function createSpringController(initialValue, options) {
    const opts = options || {};
    const cfg = resolveSpringConfig(opts);
    const raf = typeof opts.raf === 'function'
      ? opts.raf
      : (typeof globalThis.requestAnimationFrame === 'function'
        ? cb => globalThis.requestAnimationFrame(cb)
        : null);
    const cancelRaf = typeof opts.cancelRaf === 'function'
      ? opts.cancelRaf
      : (typeof globalThis.cancelAnimationFrame === 'function'
        ? id => globalThis.cancelAnimationFrame(id)
        : null);
    const now = typeof opts.now === 'function'
      ? opts.now
      : () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
    const isReducedMotion = typeof opts.isReducedMotion === 'function'
      ? opts.isReducedMotion
      : () => false;

    let onUpdate = typeof opts.onUpdate === 'function' ? opts.onUpdate : null;
    let onComplete = typeof opts.onComplete === 'function' ? opts.onComplete : null;

    let value = Number.isFinite(initialValue) ? initialValue : 0;
    let velocity = 0;
    let target = value;
    let running = false;
    let frameId = null;
    let frameGen = 0;
    let lastTimeMs = null;
    let destroyed = false;

    function cancelPending() {
      frameGen += 1;
      if (frameId !== null) {
        const id = frameId;
        frameId = null;
        if (cancelRaf) cancelRaf(id);
      }
      running = false;
      lastTimeMs = null;
    }

    function snapToTarget() {
      cancelPending();
      value = target;
      velocity = 0;
      if (onUpdate) onUpdate(value, 0);
      if (onComplete) onComplete(value);
    }

    function scheduleFrame() {
      if (destroyed || !running || frameId !== null) return;
      if (!raf) {
        snapToTarget();
        return;
      }
      const myGen = ++frameGen;
      const id = raf(ts => {
        if (myGen !== frameGen) return;
        tick(ts);
      });
      if (myGen === frameGen && running) {
        frameId = id;
      }
    }

    function tick(timestampMs) {
      frameId = null;
      if (destroyed || !running) return;

      if (isReducedMotion()) {
        snapToTarget();
        return;
      }

      const currentMs = Number.isFinite(timestampMs) ? timestampMs : now();
      const dtSec = lastTimeMs === null ? 1 / 60 : Math.max(0, (currentMs - lastTimeMs) / 1000);
      lastTimeMs = currentMs;

      const next = stepSpring({ value, velocity }, target, dtSec, cfg);
      value = next.value;
      velocity = next.velocity;

      if (next.settled) {
        running = false;
        frameId = null;
        lastTimeMs = null;
        if (onUpdate) onUpdate(value, velocity);
        if (onComplete) onComplete(value);
        return;
      }

      if (onUpdate) onUpdate(value, velocity);
      if (running && !destroyed && frameId === null) {
        scheduleFrame();
      }
    }

    function setTarget(nextTarget, setOpts) {
      if (destroyed) return;
      if (typeof nextTarget !== 'number' || !Number.isFinite(nextTarget)) {
        throw new Error('Spring target must be a finite number');
      }
      if (setOpts && typeof setOpts.velocity === 'number' && Number.isFinite(setOpts.velocity)) {
        velocity = setOpts.velocity;
      }
      target = nextTarget;

      if (isReducedMotion() || (setOpts && setOpts.immediate === true)) {
        snapToTarget();
        return;
      }

      if (Math.abs(target - value) <= cfg.restDelta && Math.abs(velocity) <= cfg.restVelocity) {
        snapToTarget();
        return;
      }

      if (!running) {
        running = true;
        lastTimeMs = now();
        scheduleFrame();
      } else if (frameId === null) {
        scheduleFrame();
      }
    }

    function jump(val) {
      if (destroyed) return;
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new Error('Spring jump value must be a finite number');
      }
      cancelPending();
      value = val;
      target = val;
      velocity = 0;
      if (onUpdate) onUpdate(value, 0);
    }

    function stop() {
      if (destroyed) return;
      cancelPending();
      velocity = 0;
      target = value;
    }

    function destroy() {
      cancelPending();
      destroyed = true;
      onUpdate = null;
      onComplete = null;
    }

    function getState() {
      return { value, velocity, target, running };
    }

    return { getState, setTarget, jump, stop, destroy };
  }

  function projectMomentum(velocityPxPerSec, decelerationRate = 0.998) {
    if (
      typeof velocityPxPerSec !== 'number' || !Number.isFinite(velocityPxPerSec) ||
      typeof decelerationRate !== 'number' || !Number.isFinite(decelerationRate) ||
      decelerationRate <= 0 || decelerationRate >= 1
    ) {
      return 0;
    }
    return ((velocityPxPerSec / 1000) * decelerationRate) / (1 - decelerationRate);
  }

  function rubberband(overshoot, dimension, constant = 0.55) {
    if (
      typeof overshoot !== 'number' || !Number.isFinite(overshoot) ||
      typeof dimension !== 'number' || !Number.isFinite(dimension) || dimension <= 0 ||
      typeof constant !== 'number' || !Number.isFinite(constant) || constant <= 0
    ) {
      return 0;
    }
    return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
  }

  function createVelocityTracker(windowMs = 100) {
    const maxSamples = 12;
    const win = typeof windowMs === 'number' && Number.isFinite(windowMs) && windowMs > 0 ? windowMs : 100;
    let samples = [];

    function clampVelocity(v) {
      if (!Number.isFinite(v)) return 0;
      return Math.max(-MAX_TRACKED_VELOCITY, Math.min(MAX_TRACKED_VELOCITY, v));
    }

    function add(x, y, tMs) {
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(tMs)) return;
      if (samples.length > 0 && tMs < samples[samples.length - 1].t) {
        samples = [];
      }
      samples.push({ x, y, t: tMs });
      const cutoff = tMs - win;
      samples = samples.filter(s => s.t >= cutoff);
      if (samples.length > maxSamples) {
        samples = samples.slice(samples.length - maxSamples);
      }
    }

    function getVelocity(nowMs) {
      if (samples.length < 2) return { vx: 0, vy: 0 };
      const newest = samples[samples.length - 1];
      const refTime = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : newest.t;
      if (refTime - newest.t > win) return { vx: 0, vy: 0 };
      const cutoff = refTime - win;
      const active = samples.filter(s => s.t >= cutoff);
      if (active.length < 2) return { vx: 0, vy: 0 };
      const oldest = active[0];
      const latest = active[active.length - 1];
      const dtMs = latest.t - oldest.t;
      if (dtMs <= 0) return { vx: 0, vy: 0 };
      return {
        vx: clampVelocity(((latest.x - oldest.x) / dtMs) * 1000),
        vy: clampVelocity(((latest.y - oldest.y) / dtMs) * 1000)
      };
    }

    function reset() {
      samples = [];
    }

    return { add, getVelocity, reset };
  }

  function createMotionPreference(matchMediaFn, rootEl) {
    const mm = typeof matchMediaFn === 'function'
      ? matchMediaFn
      : (typeof globalThis.matchMedia === 'function' ? q => globalThis.matchMedia(q) : null);
    const mql = mm ? mm('(prefers-reduced-motion: reduce)') : null;
    let reduced = Boolean(mql && mql.matches);
    const listeners = new Set();

    function syncRoot() {
      if (rootEl && rootEl.dataset) {
        rootEl.dataset.motion = reduced ? 'reduced' : 'full';
      }
    }

    function handleChange(event) {
      const next = event && typeof event.matches === 'boolean' ? event.matches : Boolean(mql && mql.matches);
      if (next === reduced) return;
      reduced = next;
      syncRoot();
      for (const fn of [...listeners]) {
        fn(reduced);
      }
    }

    syncRoot();
    if (mql) {
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', handleChange);
      } else if (typeof mql.addListener === 'function') {
        mql.addListener(handleChange);
      }
    }

    return {
      isReduced() {
        return reduced;
      },
      subscribe(fn) {
        if (typeof fn !== 'function') return () => {};
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
      destroy() {
        if (mql) {
          if (typeof mql.removeEventListener === 'function') {
            mql.removeEventListener('change', handleChange);
          } else if (typeof mql.removeListener === 'function') {
            mql.removeListener(handleChange);
          }
        }
        listeners.clear();
      }
    };
  }

  function edgeContribution(edge, evalValues, nodeMap) {
    if (!edge || !evalValues) return null;
    const fromNode = nodeMap.get(edge.from);
    if (!fromNode || !Object.hasOwn(evalValues, edge.from)) return null;
    const fromVal = evalValues[edge.from];
    if (!Number.isFinite(fromVal) || !Number.isFinite(fromNode.base) || !Number.isFinite(edge.coefficient)) {
      return null;
    }
    const diff = fromVal - fromNode.base;
    if (edge.transform === 'log') {
      const scale = (edge.scale === undefined || edge.scale === null) ? 5 : edge.scale;
      if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0 || diff <= -scale) {
        return null;
      }
      return edge.coefficient * Math.log1p(diff / scale);
    }
    return edge.coefficient * diff;
  }

  function emptyRipple() {
    return {
      active: false,
      isNoOp: true,
      waves: [],
      affectedNodes: [],
      affectedEdges: [],
      nodeWaves: {},
      edgeWaves: {},
      maxDepth: 0
    };
  }

  function computeCausalRipple(model, prevEval, nextEval, prevOverrides, nextOverrides, options) {
    if (!model || !Array.isArray(model.nodes) || !Array.isArray(model.edges)) {
      return emptyRipple();
    }

    const opts = options || {};
    const epsilon = typeof opts.epsilon === 'number' && Number.isFinite(opts.epsilon) ? opts.epsilon : 1e-6;
    const hopDelayMs = typeof opts.hopDelayMs === 'number' && Number.isFinite(opts.hopDelayMs) ? opts.hopDelayMs : 65;
    const maxTotalDelayMs = typeof opts.maxTotalDelayMs === 'number' && Number.isFinite(opts.maxTotalDelayMs) ? opts.maxTotalDelayMs : 260;
    const settleMs = typeof opts.settleMs === 'number' && Number.isFinite(opts.settleMs) ? opts.settleMs : 560;

    const prevEv = prevEval || {};
    const nextEv = nextEval || {};
    const prevOv = prevOverrides || {};
    const nextOv = nextOverrides || {};

    const nodeMap = new Map();
    const nodeIndex = new Map();
    const incoming = new Map();
    const outgoing = new Map();

    model.nodes.forEach((n, idx) => {
      nodeMap.set(n.id, n);
      nodeIndex.set(n.id, idx);
      incoming.set(n.id, []);
      outgoing.set(n.id, []);
    });

    const edgeIndex = new Map();
    model.edges.forEach((e, idx) => {
      edgeIndex.set(e.id, idx);
      if (incoming.has(e.to)) incoming.get(e.to).push(e);
      if (outgoing.has(e.from)) outgoing.get(e.from).push(e);
    });

    const changedNodes = new Map();
    const rootSet = new Set();

    for (const n of model.nodes) {
      const id = n.id;
      const prevHad = Object.hasOwn(prevOv, id);
      const nextHad = Object.hasOwn(nextOv, id);
      const overridePresenceChanged = prevHad !== nextHad;
      const overrideValueChanged = prevHad && nextHad && Math.abs(nextOv[id] - prevOv[id]) >= epsilon;
      const overrideChanged = overridePresenceChanged || overrideValueChanged;

      const hasPrev = Object.hasOwn(prevEv, id) && Number.isFinite(prevEv[id]);
      const hasNext = Object.hasOwn(nextEv, id) && Number.isFinite(nextEv[id]);
      const delta = hasPrev && hasNext ? nextEv[id] - prevEv[id] : (hasNext ? nextEv[id] : 0);
      const valueChanged = (hasPrev !== hasNext) || (hasPrev && hasNext && Math.abs(delta) >= epsilon);

      if (valueChanged || overrideChanged) {
        changedNodes.set(id, { id, delta, valueChanged, overrideChanged });
      }

      if (
        overridePresenceChanged ||
        overrideValueChanged ||
        (incoming.get(id).length === 0 && valueChanged)
      ) {
        rootSet.add(id);
      }
    }

    if (changedNodes.size === 0) {
      return emptyRipple();
    }

    const nodeDepth = new Map();
    const affectedEdgeMap = new Map();

    function propagateFrom(seeds) {
      const queue = [];
      for (const id of seeds) {
        if (!nodeDepth.has(id)) {
          nodeDepth.set(id, 0);
          queue.push(id);
        }
      }
      while (queue.length > 0) {
        const u = queue.shift();
        const uDepth = nodeDepth.get(u);
        const outEdges = outgoing.get(u) || [];
        for (const e of outEdges) {
          const v = e.to;
          // Incoming edge is CUT when target has an explicit do(v) override
          if (Object.hasOwn(nextOv, v)) continue;

          const prevC = edgeContribution(e, prevEv, nodeMap);
          const nextC = edgeContribution(e, nextEv, nodeMap);
          if (prevC === null || nextC === null) continue;

          const deltaContribution = nextC - prevC;
          if (Math.abs(deltaContribution) < epsilon) continue;

          const eDepth = uDepth + 1;
          if (!affectedEdgeMap.has(e.id)) {
            affectedEdgeMap.set(e.id, {
              id: e.id,
              from: e.from,
              to: e.to,
              depth: eDepth,
              deltaContribution,
              direction: deltaContribution > 0 ? 'positive' : 'negative'
            });
          }

          if (changedNodes.has(v) && !nodeDepth.has(v)) {
            nodeDepth.set(v, eDepth);
            queue.push(v);
          }
        }
      }
    }

    propagateFrom(rootSet);

    // Fallback for direct model edits (e.g. node base or edge coefficient edited directly)
    if (nodeDepth.size < changedNodes.size) {
      const indegree = new Map();
      for (const n of model.nodes) indegree.set(n.id, 0);
      for (const e of model.edges) {
        if (indegree.has(e.to)) indegree.set(e.to, indegree.get(e.to) + 1);
      }
      const topoQueue = [];
      for (const [id, d] of indegree) {
        if (d === 0) topoQueue.push(id);
      }
      const topoOrder = [];
      while (topoQueue.length > 0) {
        const id = topoQueue.shift();
        topoOrder.push(id);
        for (const e of outgoing.get(id) || []) {
          if (indegree.has(e.to)) {
            indegree.set(e.to, indegree.get(e.to) - 1);
            if (indegree.get(e.to) === 0) topoQueue.push(e.to);
          }
        }
      }
      const orderedIds = topoOrder.length === model.nodes.length
        ? topoOrder
        : model.nodes.map(n => n.id);

      for (const id of orderedIds) {
        if (changedNodes.has(id) && !nodeDepth.has(id)) {
          propagateFrom([id]);
        }
      }
    }

    const affectedNodes = [];
    const nodeWaves = {};
    let maxDepth = 0;

    for (const [id, depth] of nodeDepth) {
      const info = changedNodes.get(id);
      if (depth > maxDepth) maxDepth = depth;
      nodeWaves[id] = depth;
      affectedNodes.push({
        id,
        depth,
        delta: info.delta,
        direction: Math.abs(info.delta) < epsilon ? 'structural' : (info.delta > 0 ? 'positive' : 'negative'),
        overrideChanged: info.overrideChanged
      });
    }

    affectedNodes.sort((a, b) => a.depth - b.depth || nodeIndex.get(a.id) - nodeIndex.get(b.id));

    const affectedEdges = [...affectedEdgeMap.values()];
    const edgeWaves = {};
    for (const e of affectedEdges) {
      if (e.depth > maxDepth) maxDepth = e.depth;
      edgeWaves[e.id] = e.depth;
    }
    affectedEdges.sort((a, b) => a.depth - b.depth || edgeIndex.get(a.id) - edgeIndex.get(b.id));

    const waves = [];
    for (let d = 0; d <= maxDepth; d++) {
      const waveNodes = affectedNodes.filter(n => n.depth === d).map(n => n.id);
      const waveEdges = affectedEdges.filter(e => e.depth === d).map(e => e.id);
      if (waveNodes.length === 0 && waveEdges.length === 0) continue;
      const delayMs = maxDepth === 0
        ? 0
        : (maxDepth * hopDelayMs <= maxTotalDelayMs
          ? Math.round(d * hopDelayMs)
          : Math.round((d / maxDepth) * maxTotalDelayMs));
      waves.push({ depth: d, delayMs, nodes: waveNodes, edges: waveEdges });
    }

    return {
      active: true,
      isNoOp: false,
      affectedNodes,
      affectedEdges,
      nodeWaves,
      edgeWaves,
      maxDepth,
      waves,
      schedule: { hopDelayMs, maxTotalDelayMs, settleMs }
    };
  }

  function createRippleScheduler(options) {
    const opts = options || {};
    const setTimeoutFn = typeof opts.setTimeout === 'function'
      ? opts.setTimeout
      : (typeof globalThis.setTimeout === 'function' ? (fn, ms) => globalThis.setTimeout(fn, ms) : null);
    const clearTimeoutFn = typeof opts.clearTimeout === 'function'
      ? opts.clearTimeout
      : (typeof globalThis.clearTimeout === 'function' ? id => globalThis.clearTimeout(id) : null);

    let timers = [];
    let active = false;
    let generation = 0;

    function cancel() {
      generation += 1;
      for (const id of timers) {
        if (clearTimeoutFn) clearTimeoutFn(id);
      }
      timers = [];
      active = false;
    }

    function run(ripple, runOpts) {
      cancel();
      if (!ripple || !ripple.active) return false;
      if (!setTimeoutFn) return false;

      const cfg = runOpts || {};
      const reducedMotion = Boolean(cfg.reducedMotion);
      const onWave = typeof cfg.onWave === 'function' ? cfg.onWave : null;
      const onSettle = typeof cfg.onSettle === 'function' ? cfg.onSettle : null;

      const myGen = generation;
      active = true;

      function scheduleTimer(fn, delayMs) {
        const id = setTimeoutFn(() => {
          if (myGen !== generation) return;
          fn();
        }, Math.max(0, delayMs));
        timers.push(id);
      }

      if (reducedMotion) {
        const allNodes = ripple.affectedNodes.map(n => n.id);
        const allEdges = ripple.affectedEdges.map(e => e.id);
        scheduleTimer(() => {
          if (onWave) {
            onWave({ depth: 0, delayMs: 0, nodes: allNodes, edges: allEdges, staticOnly: true });
          }
        }, 0);
        scheduleTimer(() => {
          timers = [];
          active = false;
          if (onSettle) onSettle({ staticOnly: true, settleMs: 320 });
        }, 320);
        return true;
      }

      const waves = Array.isArray(ripple.waves) ? ripple.waves : [];
      for (const wave of waves) {
        scheduleTimer(() => {
          if (onWave) onWave({ ...wave, staticOnly: false });
        }, wave.delayMs);
      }

      const settleMs = ripple.schedule && Number.isFinite(ripple.schedule.settleMs)
        ? ripple.schedule.settleMs
        : 560;
      const lastWaveDelay = waves.length > 0 ? waves[waves.length - 1].delayMs : 0;
      const totalSettleMs = Math.max(settleMs, lastWaveDelay);

      scheduleTimer(() => {
        timers = [];
        active = false;
        if (onSettle) onSettle({ staticOnly: false, settleMs: totalSettleMs });
      }, totalSettleMs);

      return true;
    }

    return {
      run,
      cancel,
      isActive() {
        return active;
      }
    };
  }

  function createHistory(initialSnapshot, maxDepth = 40) {
    const limit = Number.isInteger(maxDepth) && maxDepth >= 1 ? maxDepth : 40;

    function serialize(x) {
      return x === undefined ? '__undefined__' : JSON.stringify(x);
    }

    function clone(x) {
      return x === undefined ? undefined : JSON.parse(JSON.stringify(x));
    }

    let entries = [{ snapshot: clone(initialSnapshot), serialized: serialize(initialSnapshot), label: 'Initial' }];
    let cursor = 0;

    function push(snapshot, label = '') {
      const ser = serialize(snapshot);
      if (ser === entries[cursor].serialized) {
        return false;
      }
      if (cursor < entries.length - 1) {
        entries = entries.slice(0, cursor + 1);
      }
      entries.push({ snapshot: clone(snapshot), serialized: ser, label });
      if (entries.length > limit) {
        entries.splice(0, entries.length - limit);
      }
      cursor = entries.length - 1;
      return true;
    }

    function undo() {
      if (cursor <= 0) return null;
      cursor -= 1;
      return { snapshot: clone(entries[cursor].snapshot), label: entries[cursor].label };
    }

    function redo() {
      if (cursor >= entries.length - 1) return null;
      cursor += 1;
      return { snapshot: clone(entries[cursor].snapshot), label: entries[cursor].label };
    }

    function current() {
      return { snapshot: clone(entries[cursor].snapshot), label: entries[cursor].label };
    }

    function reset(snapshot, label = 'Initial') {
      entries = [{ snapshot: clone(snapshot), serialized: serialize(snapshot), label }];
      cursor = 0;
    }

    return {
      push,
      undo,
      redo,
      canUndo() { return cursor > 0; },
      canRedo() { return cursor < entries.length - 1; },
      size() { return entries.length; },
      current,
      reset
    };
  }

  const api = {
    SPRING_PRESETS,
    springConstants,
    stepSpring,
    createSpringController,
    projectMomentum,
    rubberband,
    createVelocityTracker,
    createMotionPreference,
    computeCausalRipple,
    createRippleScheduler,
    createHistory
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CausalMotion = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
