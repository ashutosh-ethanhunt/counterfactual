'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Engine = require('./engine.js');
const Motion = require('./motion.js');

function createFakeRaf() {
  let nextId = 1;
  let nowMs = 0;
  const queue = new Map();
  let cancelledCount = 0;
  let activePeak = 0;

  return {
    raf(cb) {
      const id = nextId++;
      queue.set(id, cb);
      if (queue.size > activePeak) activePeak = queue.size;
      return id;
    },
    cancelRaf(id) {
      if (queue.delete(id)) cancelledCount += 1;
    },
    now() {
      return nowMs;
    },
    step(dtMs) {
      nowMs += dtMs;
      const entries = [...queue.entries()];
      queue.clear();
      for (const [, cb] of entries) cb(nowMs);
    },
    flush(dtMs = 16.666, maxFrames = 300) {
      let frames = 0;
      while (queue.size > 0 && frames < maxFrames) {
        this.step(dtMs);
        frames += 1;
      }
      return frames;
    },
    get pendingCount() {
      return queue.size;
    },
    get activePeak() {
      return activePeak;
    },
    get cancelledCount() {
      return cancelledCount;
    }
  };
}

function createFakeTimers() {
  let nextId = 1;
  let nowMs = 0;
  const tasks = new Map();
  let clearedCount = 0;

  return {
    setTimeout(fn, delayMs) {
      const id = nextId++;
      tasks.set(id, { fn, at: nowMs + Math.max(0, delayMs), delayMs });
      return id;
    },
    clearTimeout(id) {
      if (tasks.delete(id)) clearedCount += 1;
    },
    advanceTo(targetMs) {
      while (true) {
        let earliestId = null;
        let earliestAt = Infinity;
        for (const [id, t] of tasks) {
          if (t.at <= targetMs && t.at < earliestAt) {
            earliestAt = t.at;
            earliestId = id;
          }
        }
        if (earliestId === null) break;
        const task = tasks.get(earliestId);
        tasks.delete(earliestId);
        nowMs = task.at;
        task.fn();
      }
      nowMs = targetMs;
    },
    get pendingCount() {
      return tasks.size;
    },
    get clearedCount() {
      return clearedCount;
    }
  };
}

test('SPRING_PRESETS are frozen and expose expected Apple physics defaults', () => {
  assert.equal(Object.isFrozen(Motion.SPRING_PRESETS), true);
  assert.equal(Object.isFrozen(Motion.SPRING_PRESETS.default), true);
  assert.equal(Object.isFrozen(Motion.SPRING_PRESETS.camera), true);
  assert.equal(Object.isFrozen(Motion.SPRING_PRESETS.momentum), true);
  assert.equal(Object.isFrozen(Motion.SPRING_PRESETS.snappy), true);

  assert.deepEqual(Motion.SPRING_PRESETS.default, {
    response: 0.34,
    dampingRatio: 1.0,
    restDelta: 0.001,
    restVelocity: 0.005
  });
  assert.deepEqual(Motion.SPRING_PRESETS.camera, {
    response: 0.32,
    dampingRatio: 1.0,
    restDelta: 0.0005,
    restVelocity: 0.002
  });
  assert.deepEqual(Motion.SPRING_PRESETS.momentum, {
    response: 0.36,
    dampingRatio: 0.82,
    restDelta: 0.5,
    restVelocity: 2.0
  });
  assert.deepEqual(Motion.SPRING_PRESETS.snappy, {
    response: 0.24,
    dampingRatio: 1.0,
    restDelta: 0.001,
    restVelocity: 0.005
  });
});

test('springConstants converts (response, dampingRatio) and validates inputs', () => {
  const { stiffness, damping } = Motion.springConstants(0.5, 1.0);
  const expectedOmega = 4 * Math.PI;
  assert.ok(Math.abs(stiffness - expectedOmega * expectedOmega) < 1e-9);
  assert.ok(Math.abs(damping - 2 * expectedOmega) < 1e-9);

  assert.throws(() => Motion.springConstants(0, 1));
  assert.throws(() => Motion.springConstants(-0.2, 1));
  assert.throws(() => Motion.springConstants(NaN, 1));
  assert.throws(() => Motion.springConstants(0.3, 0));
  assert.throws(() => Motion.springConstants(0.3, -0.5));
  assert.throws(() => Motion.springConstants(0.3, Infinity));
});

test('stepSpring critically damped settles cleanly with zero overshoot', () => {
  let state = { value: 0, velocity: 0 };
  let maxVal = -Infinity;
  let settled = false;

  for (let i = 0; i < 200; i++) {
    const next = Motion.stepSpring(state, 100, 1 / 60, Motion.SPRING_PRESETS.default);
    if (next.value > maxVal) maxVal = next.value;
    state = { value: next.value, velocity: next.velocity };
    if (next.settled) {
      settled = true;
      break;
    }
  }

  assert.equal(settled, true);
  assert.equal(state.value, 100);
  assert.equal(state.velocity, 0);
  assert.ok(maxVal <= 100 + 1e-9, `Expected zero overshoot, got max=${maxVal}`);
});

test('stepSpring under-damped momentum preset exhibits modest bounded overshoot', () => {
  let state = { value: 0, velocity: 0 };
  let maxVal = -Infinity;
  let settled = false;

  for (let i = 0; i < 200; i++) {
    const next = Motion.stepSpring(state, 100, 1 / 60, Motion.SPRING_PRESETS.momentum);
    if (next.value > maxVal) maxVal = next.value;
    state = { value: next.value, velocity: next.velocity };
    if (next.settled) {
      settled = true;
      break;
    }
  }

  assert.equal(settled, true);
  assert.equal(state.value, 100);
  assert.equal(state.velocity, 0);
  // Theoretical peak overshoot for zeta=0.82 is ~1.11% (~101.11)
  assert.ok(maxVal > 100.5 && maxVal < 103, `Expected modest overshoot (~101.1), got ${maxVal}`);
});

test('stepSpring clamps huge background-tab dt and remains stable', () => {
  const next = Motion.stepSpring({ value: 0, velocity: 0 }, 100, 10, Motion.SPRING_PRESETS.default);
  assert.ok(Number.isFinite(next.value));
  assert.ok(Number.isFinite(next.velocity));
  assert.ok(next.value >= 0 && next.value <= 100 + 1e-6);
  // With dt clamped to 0.05s, spring advances smoothly instead of teleporting or exploding
  assert.ok(next.value < 50, `Expected bounded progress over clamped 50ms, got ${next.value}`);
});

test('createSpringController retargets mid-flight preserving position and velocity without duplicate rAF loops', () => {
  const clock = createFakeRaf();
  const updates = [];
  let completions = 0;

  const ctrl = Motion.createSpringController(0, {
    raf: clock.raf,
    cancelRaf: clock.cancelRaf,
    now: clock.now,
    onUpdate(v, vel) { updates.push({ v, vel }); },
    onComplete() { completions += 1; }
  });

  ctrl.setTarget(100);
  assert.equal(clock.pendingCount, 1);

  clock.step(16);
  clock.step(16);
  const midFlight = ctrl.getState();
  assert.ok(midFlight.value > 0 && midFlight.value < 100);
  assert.ok(midFlight.velocity > 0);
  assert.equal(midFlight.running, true);

  // Rapid retargets mid-flight must keep exact live value & velocity and at most 1 active rAF handle
  ctrl.setTarget(180);
  const afterRetarget = ctrl.getState();
  assert.equal(afterRetarget.value, midFlight.value);
  assert.equal(afterRetarget.velocity, midFlight.velocity);
  assert.equal(afterRetarget.target, 180);
  assert.equal(clock.pendingCount, 1);

  ctrl.setTarget(50);
  ctrl.setTarget(200);
  assert.equal(clock.activePeak, 1, 'Never spawn duplicate rAF loops');
  assert.equal(clock.pendingCount, 1);

  clock.flush(16);
  assert.equal(ctrl.getState().value, 200);
  assert.equal(ctrl.getState().velocity, 0);
  assert.equal(ctrl.getState().running, false);
  assert.equal(completions, 1);
  assert.ok(updates.length > 5);
});

test('createSpringController stop freezes at live position and jump/destroy clean up', () => {
  const clock = createFakeRaf();
  const ctrl = Motion.createSpringController(10, {
    raf: clock.raf,
    cancelRaf: clock.cancelRaf,
    now: clock.now
  });

  ctrl.setTarget(100);
  clock.step(16);
  clock.step(16);
  const frozenAt = ctrl.getState().value;
  assert.ok(frozenAt > 10 && frozenAt < 100);

  ctrl.stop();
  assert.equal(clock.pendingCount, 0);
  assert.equal(ctrl.getState().value, frozenAt);
  assert.equal(ctrl.getState().velocity, 0);
  assert.equal(ctrl.getState().running, false);

  ctrl.jump(42);
  assert.equal(ctrl.getState().value, 42);
  assert.equal(ctrl.getState().target, 42);
  assert.equal(ctrl.getState().velocity, 0);

  ctrl.setTarget(200);
  assert.equal(clock.pendingCount, 1);
  ctrl.destroy();
  assert.equal(clock.pendingCount, 0);
});

test('createSpringController snaps immediately when isReducedMotion() is true without rAF', () => {
  const clock = createFakeRaf();
  let reduced = true;
  const updates = [];
  const completes = [];

  const ctrl = Motion.createSpringController(0, {
    raf: clock.raf,
    cancelRaf: clock.cancelRaf,
    now: clock.now,
    isReducedMotion: () => reduced,
    onUpdate(v, vel) { updates.push({ v, vel }); },
    onComplete(v) { completes.push(v); }
  });

  ctrl.setTarget(150);
  assert.equal(clock.pendingCount, 0);
  assert.deepEqual(ctrl.getState(), { value: 150, velocity: 0, target: 150, running: false });
  assert.deepEqual(updates, [{ v: 150, vel: 0 }]);
  assert.deepEqual(completes, [150]);

  // Immediate option also snaps without rAF even when reduced motion is false
  reduced = false;
  ctrl.setTarget(300, { immediate: true });
  assert.equal(clock.pendingCount, 0);
  assert.equal(ctrl.getState().value, 300);
});

test('projectMomentum matches WWDC 2018 formula and handles invalid input', () => {
  const proj = Motion.projectMomentum(1000, 0.998);
  assert.ok(Math.abs(proj - 499) < 1e-6);
  assert.equal(Motion.projectMomentum(-1000, 0.998), -proj);
  assert.equal(Motion.projectMomentum(NaN, 0.998), 0);
  assert.equal(Motion.projectMomentum(Infinity, 0.998), 0);
  assert.equal(Motion.projectMomentum(500, 1), 0);
});

test('rubberband applies progressive resistance and handles dimension <= 0', () => {
  const rSmall = Motion.rubberband(50, 500);
  const rLarge = Motion.rubberband(500, 500);
  const rHuge = Motion.rubberband(50000, 500);

  assert.ok(rSmall > 0 && rSmall < 50);
  assert.ok(rLarge > rSmall && rLarge < 500);
  assert.ok(rHuge > rLarge && rHuge < 500);
  assert.equal(Motion.rubberband(-50, 500), -rSmall);
  assert.equal(Motion.rubberband(100, 0), 0);
  assert.equal(Motion.rubberband(100, -100), 0);
});

test('createVelocityTracker computes windowed velocity and decays stale samples', () => {
  const tracker = Motion.createVelocityTracker(100);
  assert.deepEqual(tracker.getVelocity(100), { vx: 0, vy: 0 });

  tracker.add(0, 0, 0);
  tracker.add(50, 20, 50);
  tracker.add(100, 40, 100);

  const vel = tracker.getVelocity(100);
  assert.ok(Math.abs(vel.vx - 1000) < 1e-6);
  assert.ok(Math.abs(vel.vy - 400) < 1e-6);

  // Stale query beyond windowMs returns zero
  assert.deepEqual(tracker.getVelocity(250), { vx: 0, vy: 0 });

  // Reset clears buffer
  tracker.reset();
  assert.deepEqual(tracker.getVelocity(100), { vx: 0, vy: 0 });
});

test('createMotionPreference responds to live change events and syncs rootEl.dataset.motion', () => {
  let listener = null;
  let removed = false;
  const rootEl = { dataset: {} };
  const fakeMql = {
    matches: false,
    addEventListener(type, fn) {
      if (type === 'change') listener = fn;
    },
    removeEventListener(type, fn) {
      if (type === 'change' && listener === fn) {
        listener = null;
        removed = true;
      }
    }
  };

  const pref = Motion.createMotionPreference(() => fakeMql, rootEl);
  assert.equal(pref.isReduced(), false);
  assert.equal(rootEl.dataset.motion, 'full');

  const seen = [];
  const unsub = pref.subscribe(val => seen.push(val));

  fakeMql.matches = true;
  listener({ matches: true });
  assert.equal(pref.isReduced(), true);
  assert.equal(rootEl.dataset.motion, 'reduced');
  assert.deepEqual(seen, [true]);

  unsub();
  listener({ matches: false });
  assert.equal(pref.isReduced(), false);
  assert.equal(rootEl.dataset.motion, 'full');
  assert.deepEqual(seen, [true]);

  pref.destroy();
  assert.equal(removed, true);

  // Works in Node with no matchMedia
  const fallbackPref = Motion.createMotionPreference(null, null);
  assert.equal(fallbackPref.isReduced(), false);
  fallbackPref.destroy();
});

test('computeCausalRipple propagates Reference -> Campaign truthfully along DAG', () => {
  const model = Engine.seed();
  const prevOv = {};
  const nextOv = { ads: 10 };
  const prevEval = Engine.evaluate(model, prevOv);
  const nextEval = Engine.evaluate(model, nextOv);

  const ripple = Motion.computeCausalRipple(model, prevEval, nextEval, prevOv, nextOv);
  assert.equal(ripple.active, true);
  assert.equal(ripple.isNoOp, false);

  assert.equal(ripple.nodeWaves.ads, 0);
  assert.equal(ripple.nodeWaves.awareness, 1);
  assert.equal(ripple.nodeWaves.revenue, 2);
  assert.ok(ripple.nodeWaves.profit >= 1, 'profit must be downstream of ads');
  assert.equal(ripple.nodeWaves.season, undefined);
  assert.equal(ripple.nodeWaves.distribution, undefined);

  const edgeIds = new Set(ripple.affectedEdges.map(e => e.id));
  assert.ok(edgeIds.has('e2'), 'ads -> awareness');
  assert.ok(edgeIds.has('e3'), 'awareness -> revenue');
  assert.ok(edgeIds.has('e5'), 'revenue -> profit');
  assert.ok(edgeIds.has('e6'), 'ads -> profit');
  assert.equal(edgeIds.has('e1'), false, 'season -> revenue unaffected');
  assert.equal(edgeIds.has('e4'), false, 'distribution -> revenue unaffected');

  const e6 = ripple.affectedEdges.find(e => e.id === 'e6');
  assert.equal(e6.direction, 'negative');
  assert.ok(Math.abs(e6.deltaContribution - (-10)) < 1e-6);

  const e2 = ripple.affectedEdges.find(e => e.id === 'e2');
  assert.equal(e2.direction, 'positive');
  assert.ok(Math.abs(e2.deltaContribution - 10) < 1e-6);
});

test('computeCausalRipple returns inactive no-op for identical Campaign -> Campaign', () => {
  const model = Engine.seed();
  const ov = { ads: 10 };
  const ev = Engine.evaluate(model, ov);

  const ripple = Motion.computeCausalRipple(model, ev, ev, ov, ov);
  assert.equal(ripple.active, false);
  assert.equal(ripple.isNoOp, true);
  assert.deepEqual(ripple.waves, []);
  assert.deepEqual(ripple.affectedNodes, []);
  assert.deepEqual(ripple.affectedEdges, []);
  assert.deepEqual(ripple.nodeWaves, {});
  assert.deepEqual(ripple.edgeWaves, {});
  assert.equal(ripple.maxDepth, 0);
});

test('computeCausalRipple respects cut incoming edge under explicit do(ads = 0)', () => {
  const model = Engine.seed();
  model.edges.push({ id: 'e_season_ads', from: 'season', to: 'ads', coefficient: 1, transform: 'linear', note: 'test parent' });

  const prevOv = { season: 1, ads: 0 };
  const nextOv = { season: 2, ads: 0 };
  const prevEval = Engine.evaluate(model, prevOv);
  const nextEval = Engine.evaluate(model, nextOv);

  assert.equal(prevEval.ads, 0);
  assert.equal(nextEval.ads, 0);

  const ripple = Motion.computeCausalRipple(model, prevEval, nextEval, prevOv, nextOv);
  assert.equal(ripple.active, true);

  const edgeIds = new Set(ripple.affectedEdges.map(e => e.id));
  assert.equal(edgeIds.has('e_season_ads'), false, 'cut incoming edge season -> ads must NEVER ripple');
  assert.equal(edgeIds.has('e2'), false, 'ads -> awareness must not ripple');
  assert.equal(edgeIds.has('e6'), false, 'ads -> profit must not ripple');
  assert.equal(edgeIds.has('e1'), true, 'season -> revenue must ripple');
  assert.equal(edgeIds.has('e5'), true, 'revenue -> profit must ripple');

  assert.equal(ripple.nodeWaves.ads, undefined);
  assert.equal(ripple.nodeWaves.awareness, undefined);
  assert.equal(ripple.nodeWaves.season, 0);
  assert.equal(ripple.nodeWaves.revenue, 1);
  assert.equal(ripple.nodeWaves.profit, 2);
});

test('computeCausalRipple emits structural highlight for do(ads = 0) vs Clear at equal value', () => {
  const model = Engine.seed();
  model.edges.push({ id: 'e_season_ads', from: 'season', to: 'ads', coefficient: 1, transform: 'linear', note: 'test parent' });

  const prevOv = { season: 1, ads: 0 };
  const nextOv = { season: 1 };
  const prevEval = Engine.evaluate(model, prevOv);
  const nextEval = Engine.evaluate(model, nextOv);

  // Under season = 1 (base 1), ads evaluates to 0 both overridden and cleared
  assert.equal(prevEval.ads, 0);
  assert.equal(nextEval.ads, 0);

  const ripple = Motion.computeCausalRipple(model, prevEval, nextEval, prevOv, nextOv);
  assert.equal(ripple.active, true);
  assert.equal(ripple.isNoOp, false);
  assert.equal(ripple.affectedNodes.length, 1);
  assert.deepEqual(ripple.affectedNodes[0], {
    id: 'ads',
    depth: 0,
    delta: 0,
    direction: 'structural',
    overrideChanged: true
  });
  assert.deepEqual(ripple.affectedEdges, []);
});

test('createRippleScheduler cancels prior ripple timers on rapid retargeting with zero leaked callbacks', () => {
  const timers = createFakeTimers();
  const scheduler = Motion.createRippleScheduler({
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout
  });

  const model = Engine.seed();
  const baseEv = Engine.evaluate(model, {});
  const campEv = Engine.evaluate(model, { ads: 10 });
  const expEv = Engine.evaluate(model, { ads: 5, distribution: 75 });

  const r1 = Motion.computeCausalRipple(model, baseEv, campEv, {}, { ads: 10 });
  const r2 = Motion.computeCausalRipple(model, campEv, expEv, { ads: 10 }, { ads: 5, distribution: 75 });

  const r1Events = [];
  const r2Events = [];

  scheduler.run(r1, {
    onWave: w => r1Events.push(`wave:${w.depth}`),
    onSettle: () => r1Events.push('settle')
  });
  assert.equal(scheduler.isActive(), true);

  timers.advanceTo(30);
  // Launch ripple #2 before ripple #1 finishes waves/settle
  scheduler.run(r2, {
    onWave: w => r2Events.push(`wave:${w.depth}`),
    onSettle: () => r2Events.push('settle')
  });
  assert.ok(timers.clearedCount > 0, 'Previous ripple timers must be cleared');

  timers.advanceTo(1000);
  assert.equal(r1Events.includes('settle'), false, 'Ripple #1 must never settle');
  assert.equal(r1Events.length, 1, 'Only wave 0 from ripple #1 ran before cancellation');
  assert.equal(r2Events[r2Events.length - 1], 'settle');
  assert.equal(scheduler.isActive(), false);
  assert.equal(timers.pendingCount, 0);

  // Reduced motion emits a single static wave at 0ms and settles at 320ms
  const rmEvents = [];
  scheduler.run(r2, {
    reducedMotion: true,
    onWave: w => rmEvents.push(w),
    onSettle: s => rmEvents.push(s)
  });
  timers.advanceTo(1500);
  assert.equal(rmEvents.length, 2);
  assert.equal(rmEvents[0].staticOnly, true);
  assert.equal(rmEvents[0].delayMs, 0);
  assert.equal(rmEvents[1].staticOnly, true);
  assert.equal(rmEvents[1].settleMs, 320);
});

test('createHistory supports push/undo/redo, deduplication, redo truncation, maxDepth cap, and deep-clone isolation', () => {
  const hist = Motion.createHistory({ count: 0, nested: { a: [1] } }, 3);
  assert.equal(hist.canUndo(), false);
  assert.equal(hist.canRedo(), false);
  assert.equal(hist.size(), 1);

  // Duplicate snapshot is skipped
  assert.equal(hist.push({ count: 0, nested: { a: [1] } }, 'noop'), false);
  assert.equal(hist.size(), 1);

  // Deep-clone isolation on input mutation
  const snap1 = { count: 1, nested: { a: [1, 2] } };
  assert.equal(hist.push(snap1, 'one'), true);
  snap1.nested.a.push(999);
  assert.deepEqual(hist.current().snapshot.nested.a, [1, 2]);

  hist.push({ count: 2, nested: { a: [2] } }, 'two');
  assert.equal(hist.size(), 3);
  assert.equal(hist.canUndo(), true);

  // maxDepth cap (3) drops oldest entry
  hist.push({ count: 3, nested: { a: [3] } }, 'three');
  assert.equal(hist.size(), 3);
  assert.equal(hist.current().snapshot.count, 3);

  const u1 = hist.undo();
  assert.equal(u1.snapshot.count, 2);
  assert.equal(u1.label, 'two');
  assert.equal(hist.canRedo(), true);

  // Mutating returned snapshot must not corrupt history
  u1.snapshot.nested.a.push(777);
  assert.deepEqual(hist.current().snapshot.nested.a, [2]);

  // Pushing after undo truncates redo branch
  hist.push({ count: 20, nested: { a: [20] } }, 'twenty');
  assert.equal(hist.canRedo(), false);
  assert.equal(hist.redo(), null);
  assert.equal(hist.current().snapshot.count, 20);

  assert.equal(hist.undo().snapshot.count, 2);
  assert.equal(hist.undo().snapshot.count, 1);
  assert.equal(hist.undo(), null);
  assert.equal(hist.redo().snapshot.count, 2);
  assert.equal(hist.redo().snapshot.count, 20);

  hist.reset({ count: 99 });
  assert.equal(hist.size(), 1);
  assert.equal(hist.canUndo(), false);
  assert.equal(hist.canRedo(), false);
  assert.equal(hist.current().snapshot.count, 99);
});

test('computeCausalRipple agrees with engine and analysis for non-default log scale', () => {
  const Analysis = require('./analysis.js');
  const model = Engine.seed();
  const adsNode = model.nodes.find(n => n.id === 'ads');
  adsNode.base = 10;
  const e2 = model.edges.find(e => e.id === 'e2');
  e2.scale = 10;

  // diff = -6 is valid for scale: 10 even though it would be out of domain for default scale: 5
  const prevOv = {};
  const nextOv = { ads: 4 };
  const prevEval = Engine.evaluate(model, prevOv);
  const nextEval = Engine.evaluate(model, nextOv);
  const analysisNext = Analysis.evaluateDetailed(model, nextOv);

  const ripple = Motion.computeCausalRipple(model, prevEval, nextEval, prevOv, nextOv);
  assert.equal(ripple.active, true);
  const e2Ripple = ripple.affectedEdges.find(e => e.id === 'e2');
  assert.ok(e2Ripple, 'e2 must ripple for diff=-6 under scale=10');
  const expectedContrib = e2.coefficient * Math.log1p(-6 / 10);
  assert.ok(Math.abs(e2Ripple.deltaContribution - expectedContrib) < 1e-9);
  assert.ok(Math.abs(e2Ripple.deltaContribution - analysisNext.edgeContributions.e2.contribution) < 1e-9);
  assert.equal(e2Ripple.direction, 'negative');

  // Verify cut incoming edge respected under do(awareness = 50)
  const cutNextOv = { ads: 4, awareness: 50 };
  const cutModel = Engine.clone(model);
  cutModel.nodes.find(n => n.id === 'awareness').role = 'intervention';
  const cutPrevEval = Engine.evaluate(cutModel, {});
  const cutNextEval = Engine.evaluate(cutModel, cutNextOv);
  const cutRipple = Motion.computeCausalRipple(cutModel, cutPrevEval, cutNextEval, {}, cutNextOv);
  const cutEdgeIds = new Set(cutRipple.affectedEdges.map(e => e.id));
  assert.equal(cutEdgeIds.has('e2'), false, 'cut incoming log edge must not ripple under do(awareness)');
});

test('computeCausalRipple safely skips invalid or out-of-domain log edge scales', () => {
  const model = Engine.seed();
  const e2 = model.edges.find(e => e.id === 'e2');
  e2.scale = 5;
  const prevEval = { season: 1, ads: 10, distribution: 65, awareness: 50, revenue: 97, profit: 38.8 };
  const nextEval = { season: 1, ads: 5, distribution: 65, awareness: 40, revenue: 89, profit: 35.6 };
  // diff = 5 - 10 = -5 (at domain boundary for scale=5, base=10)
  model.nodes.find(n => n.id === 'ads').base = 10;
  const ripple = Motion.computeCausalRipple(model, prevEval, nextEval, {}, { ads: 5 });
  assert.equal(ripple.affectedEdges.some(e => e.id === 'e2'), false);
});
