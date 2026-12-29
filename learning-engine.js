/* Counterfactual Phase 7: Declarative Interactive Learning & Checkpoint Engine.
 * Zero-dependency UMD module (browser global: CausalLearningEngine, Node: module.exports).
 *
 * Integrity invariants:
 *   - Pure deterministic state transitions; zero DOM, storage, or network side effects.
 *   - Every action checkpoint verifies actual authoritative engine/model/workbench state
 *     (never button clicks alone).
 *   - Skipped steps NEVER count as passed; no fabricated mastery scores or XP.
 *   - Passed action checkpoints revert honestly to "stale" if underlying state changes.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;

  function resolveDep(globalName, relPath) {
    if (root && root[globalName]) return root[globalName];
    if (isNode) {
      try {
        return require(relPath);
      } catch (_err) {
        return null;
      }
    }
    return null;
  }

  const ENGINE_VERSION = 1;

  const STEP_STATUS = Object.freeze({
    PENDING: 'pending',
    PASSED: 'passed',
    SKIPPED: 'skipped',
    STALE: 'stale'
  });

  const ALLOWED_CONDITION_TYPES = new Set([
    'view_and_scenario_delta',
    'explicit_do_override_check',
    'fresh_sensitivity_run',
    'empirical_blocked_naive',
    'empirical_identified_ate',
    'optimizer_feasible_weighted',
    'optimizer_scenario_created',
    'optimizer_infeasible',
    'experiment_plan_sized',
    'experiment_srm_blocked',
    'experiment_itt_outcome'
  ]);

  function cloneState(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function near(actual, expected, tol) {
    if (typeof actual !== 'number' || !Number.isFinite(actual)) return false;
    const t = typeof tol === 'number' && tol >= 0 ? tol : 1e-6;
    return Math.abs(actual - expected) <= t;
  }

  function getActiveScenario(model, activeScenarioId) {
    if (!model || !Array.isArray(model.scenarios)) return null;
    if (activeScenarioId) {
      const hit = model.scenarios.find(function (s) { return s.id === activeScenarioId; });
      if (hit) return hit;
    }
    return model.scenarios.find(function (s) { return s.isReference || s.id === 'reference'; }) || model.scenarios[0] || null;
  }

  function evaluateActionCondition(condition, liveCtx) {
    if (!condition || typeof condition !== 'object' || !ALLOWED_CONDITION_TYPES.has(condition.type)) {
      return { ok: false, feedback: 'Unsupported checkpoint condition.' };
    }
    const ctx = liveCtx && typeof liveCtx === 'object' ? liveCtx : {};
    const model = ctx.model;
    const Engine = resolveDep('CausalEngine', './engine.js');
    const CA = resolveDep('CausalAnalysis', './analysis.js');

    if (condition.type === 'view_and_scenario_delta') {
      if (condition.requiredView && ctx.view !== condition.requiredView) {
        return { ok: false, feedback: 'Switch to ' + condition.requiredView + ' view first to inspect the live result.' };
      }
      if (!model || !CA || typeof CA.evaluateDetailed !== 'function') {
        return { ok: false, feedback: 'Model evaluation is unavailable.' };
      }
      const scen = getActiveScenario(model, ctx.activeScenarioId);
      if (!scen || (condition.scenarioId && scen.id !== condition.scenarioId)) {
        return { ok: false, feedback: 'Select the "' + condition.scenarioId + '" scenario to inspect its delta against Reference.' };
      }
      let det;
      try {
        det = CA.evaluateDetailed(model, scen);
      } catch (_err) {
        return { ok: false, feedback: 'Active scenario could not be evaluated under current model equations.' };
      }
      const outVal = det.values[condition.outcomeNodeId];
      const objVal = det.values[condition.objectiveNodeId];
      const objDelta = det.deltas[condition.objectiveNodeId];
      const tol = condition.tolerance ?? 0.05;
      if (
        !near(outVal, condition.expectedOutcomeValue, tol) ||
        !near(objVal, condition.expectedObjectiveValue, tol) ||
        !near(objDelta, condition.expectedObjectiveDelta, tol)
      ) {
        return {
          ok: false,
          feedback: 'Current evaluated outputs do not match the expected Campaign attribution (check that Campaign has not been altered away from do(ads = 10)).'
        };
      }
      return {
        ok: true,
        fingerprint: 'scen:' + scen.id + ':' + Math.round(outVal * 100) + ':' + Math.round(objVal * 100),
        feedback: 'Verified live scenario evaluation: Revenue ' + Math.round(outVal * 100) / 100 + ' and Net contribution ' + Math.round(objVal * 100) / 100 + ' (delta ' + Math.round(objDelta * 100) / 100 + ').'
      };
    }

    if (condition.type === 'explicit_do_override_check') {
      const scen = getActiveScenario(model, ctx.activeScenarioId);
      if (!scen || scen.isReference) {
        return { ok: false, feedback: 'Select a non-reference scenario (such as Campaign) and set an explicit override.' };
      }
      const ov = scen.overrides && scen.overrides[condition.nodeId];
      if (!ov || ov.mode !== 'do' || !near(ov.value, condition.expectedValue, condition.tolerance ?? 1e-6)) {
        return {
          ok: false,
          feedback: 'Set an explicit do(' + condition.nodeId + ' = ' + condition.expectedValue + ') override (do not use Clear; Override active must remain shown).'
        };
      }
      return {
        ok: true,
        fingerprint: 'do:' + scen.id + ':' + condition.nodeId + ':' + ov.value,
        feedback: 'Verified explicit override do(' + condition.nodeId + ' = ' + ov.value + ') is active in ' + scen.name + '.'
      };
    }

    if (condition.type === 'fresh_sensitivity_run') {
      const sens = ctx.sensitivityState;
      if (!sens || !sens.result) {
        return { ok: false, feedback: 'Run a structural sensitivity sweep in Scenario lab first.' };
      }
      if (sens.stale) {
        return { ok: false, feedback: 'The sensitivity result is stale after recent edits. Re-run Structural sensitivity.' };
      }
      if (condition.targetNodeId && sens.result.targetId !== condition.targetNodeId) {
        return { ok: false, feedback: 'Set Sensitivity target to "' + condition.targetNodeId + '" and re-run.' };
      }
      const validEntry = Array.isArray(sens.result.entries) && sens.result.entries.find(function (e) { return e && e.valid !== false; });
      if (!validEntry) {
        return { ok: false, feedback: 'Sensitivity sweep had no valid parameter bounds. Use saved bounds or Exploratory ±25%.' };
      }
      return {
        ok: true,
        fingerprint: 'sens:' + sens.result.targetId + ':' + sens.result.entries.length + ':' + Math.round(sens.result.baselineOutput * 100),
        feedback: 'Verified fresh structural sensitivity sweep on ' + (sens.result.targetName || sens.result.targetId) + '.'
      };
    }

    if (condition.type === 'empirical_blocked_naive') {
      const emp = ctx.empiricalSession;
      if (!emp || !emp.result) {
        return { ok: false, feedback: 'Load the synthetic confounded dataset in Evidence review and run empirical estimation with no adjustment covariates.' };
      }
      if (ctx.empiricalStale) {
        return { ok: false, feedback: 'The empirical estimate is stale. Re-run empirical ATE estimation.' };
      }
      const r = emp.result;
      if (r.ok && r.causalEligible !== false) {
        return { ok: false, feedback: 'Current estimate is causally identified; for this step uncheck all adjustment covariates to observe why naive +7 is blocked.' };
      }
      const assoc = r.descriptiveAssociation;
      if (!assoc || !near(assoc.estimate, condition.expectedAssociation, condition.tolerance ?? 0.05)) {
        return { ok: false, feedback: 'Expected unadjusted descriptive association near +' + condition.expectedAssociation + ' on the confounded dataset.' };
      }
      return {
        ok: true,
        fingerprint: 'emp-blocked:' + (r.configFingerprint || '') + ':' + Math.round(assoc.estimate * 100),
        feedback: 'Verified causal labeling is blocked on unadjusted confounded data (descriptive association +' + Math.round(assoc.estimate * 100) / 100 + ' is non-causal).'
      };
    }

    if (condition.type === 'empirical_identified_ate') {
      const emp = ctx.empiricalSession;
      if (!emp || !emp.result) {
        return { ok: false, feedback: 'Run empirical ATE estimation in Evidence review first.' };
      }
      if (ctx.empiricalStale) {
        return { ok: false, feedback: 'Empirical receipt is stale. Re-run estimation to verify the current DAG and adjustment set.' };
      }
      const r = emp.result;
      if (!r.ok || r.causalEligible === false) {
        return { ok: false, feedback: 'Causal estimation is still blocked. Select the valid adjustment set and re-run.' };
      }
      if (condition.requiredStrategy && r.strategy !== condition.requiredStrategy) {
        return { ok: false, feedback: 'Use strategy "' + condition.requiredStrategy + '" for this checkpoint.' };
      }
      if (Array.isArray(condition.requiredAdjustment)) {
        const expectedSet = condition.requiredAdjustment.slice().sort().join(',');
        const actualSet = (Array.isArray(r.adjustmentSet) ? r.adjustmentSet : []).slice().sort().join(',');
        if (actualSet !== expectedSet) {
          return { ok: false, feedback: 'Select exact adjustment set {' + expectedSet + '} and re-run estimation.' };
        }
      }
      if (!near(r.estimate, condition.expectedAte, condition.tolerance ?? 0.05)) {
        return { ok: false, feedback: 'Estimated ATE (' + r.estimate + ') did not match expected +' + condition.expectedAte + '.' };
      }
      return {
        ok: true,
        fingerprint: 'emp-ok:' + (r.configFingerprint || '') + ':' + Math.round(r.estimate * 100),
        feedback: 'Verified identified conditional ATE of +' + Math.round(r.estimate * 100) / 100 + ' with valid adjustment.'
      };
    }

    if (condition.type === 'optimizer_feasible_weighted') {
      const opt = ctx.optimizerSession;
      if (!opt || !opt.result) {
        return { ok: false, feedback: 'Run Decision optimizer in Scenario lab first.' };
      }
      if (ctx.optimizerStale) {
        return { ok: false, feedback: 'Optimizer result is stale after recent edits. Re-run optimization.' };
      }
      const or = opt.result;
      if (!or.ok || or.status !== 'feasible' || !or.best || !(or.counts && or.counts.feasible >= 1)) {
        return { ok: false, feedback: 'Optimizer did not return a feasible recommendation. Check discrete values and constraints.' };
      }
      if (condition.objectiveNodeId && or.objectiveNodeId !== condition.objectiveNodeId) {
        return { ok: false, feedback: 'Set Optimizer objective to "' + condition.objectiveNodeId + '" and re-run.' };
      }
      const hasWeighted = Array.isArray(opt.constraints) && opt.constraints.some(function (c) {
        return c && c.type === 'budget_sum' && c.weights && Object.keys(c.weights).length > 0;
      });
      const hasWeightedInBest = Array.isArray(or.best.constraintResults) && or.best.constraintResults.some(function (cr) {
        return cr && cr.type === 'budget_sum';
      });
      if (!hasWeighted && !hasWeightedInBest) {
        return { ok: false, feedback: 'Add the weighted budget_sum constraint (1×promo_spend + 0.5×store_reach <= 44 ₹ Cr) and re-run.' };
      }
      if (!near(or.best.objectiveValue, condition.expectedObjectiveValue, condition.tolerance ?? 0.05)) {
        return {
          ok: false,
          feedback: 'Best feasible objective (' + or.best.objectiveValue + ') did not match expected ' + condition.expectedObjectiveValue + ' (check grid 0,4,8 / 60,70,80 and cap <= 44).'
        };
      }
      if (typeof condition.expectedTieCount === 'number' && or.tieCount !== condition.expectedTieCount) {
        return {
          ok: false,
          feedback: 'Expected ' + condition.expectedTieCount + ' tied optima on the 9-point grid (got ' + or.tieCount + '). Verify discrete values 0,4,8 and 60,70,80.'
        };
      }
      return {
        ok: true,
        fingerprint: 'opt-ok:' + (or.fingerprint || '') + ':' + Math.round(or.best.objectiveValue * 100),
        feedback: 'Verified fresh weighted-budget optimization: ₹' + Math.round(or.best.objectiveValue * 100) / 100 + ' Cr (' + or.tieCount + ' tied optima across ' + or.counts.feasible + '/' + or.counts.evaluated + ' feasible points).'
      };
    }

    if (condition.type === 'optimizer_scenario_created') {
      if (!model || !Array.isArray(model.scenarios) || !Engine) {
        return { ok: false, feedback: 'Practice model unavailable.' };
      }
      const created = model.scenarios.filter(function (s) {
        return s.id !== 'reference' && s.id !== 'aggressive_push' && !s.isReference;
      });
      if (created.length === 0) {
        return { ok: false, feedback: 'Click Create scenario from recommendation in Decision optimizer to add a new scenario explicitly.' };
      }
      const tol = condition.tolerance ?? 0.05;
      const matching = created.find(function (s) {
        try {
          const ev = Engine.evaluate(model, s.overrides || {});
          return near(ev[condition.objectiveNodeId], condition.expectedObjectiveValue, tol);
        } catch (_e) {
          return false;
        }
      });
      if (!matching) {
        return { ok: false, feedback: 'New scenario does not match the feasible ₹' + condition.expectedObjectiveValue + ' Cr recommendation.' };
      }
      return {
        ok: true,
        fingerprint: 'opt-scen:' + matching.id + ':' + condition.expectedObjectiveValue,
        feedback: 'Verified new scenario "' + matching.name + '" created explicitly in the practice workspace.'
      };
    }

    if (condition.type === 'optimizer_infeasible') {
      const opt = ctx.optimizerSession;
      if (!opt || !opt.result) {
        return { ok: false, feedback: 'Add the Units sold >= 150 constraint and run Decision optimizer.' };
      }
      if (ctx.optimizerStale) {
        return { ok: false, feedback: 'Optimizer result is stale. Re-run optimization with Units sold >= 150.' };
      }
      const or = opt.result;
      if (!or.ok || or.status !== 'infeasible' || !(or.counts && or.counts.feasible === 0) || or.best !== null) {
        return { ok: false, feedback: 'Optimizer still found feasible solutions. Add Units sold >= 150 and re-run to observe infeasibility.' };
      }
      return {
        ok: true,
        fingerprint: 'opt-infeas:' + (or.fingerprint || ''),
        feedback: 'Verified infeasible constraint detection: 0/' + or.counts.evaluated + ' grid points satisfy all constraints, and no recommendation is fabricated.'
      };
    }

    if (condition.type === 'experiment_plan_sized') {
      const exp = ctx.experimentSession;
      if (!exp || !exp.planResult || !exp.planResult.ok || !exp.planResult.sizing) {
        return { ok: false, feedback: 'Compute the fixed-horizon experiment plan in Experiments first.' };
      }
      if (ctx.experimentPlanStale) {
        return { ok: false, feedback: 'Plan inputs changed since sizing ran. Click Compute experiment plan to refresh.' };
      }
      const sz = exp.planResult.sizing;
      if (sz.nPerArm !== condition.expectedPerArm || sz.nTotal !== condition.expectedTotal) {
        return {
          ok: false,
          feedback: 'Current plan requires ' + sz.nPerArm + '/arm (' + sz.nTotal + ' total). Set Baseline SD = 10, MDE = 2, Power = 0.80, Attrition = 0 to match 393/arm (786 total).'
        };
      }
      return {
        ok: true,
        fingerprint: 'exp-plan:' + (exp.planResult.planFingerprint || '') + ':' + sz.nPerArm,
        feedback: 'Verified fixed-horizon plan sizing: ' + sz.nPerArm + ' analyzed units/arm (' + sz.nTotal + ' total).'
      };
    }

    if (condition.type === 'experiment_srm_blocked') {
      const exp = ctx.experimentSession;
      if (!exp || !exp.analysisResult) {
        return { ok: false, feedback: 'Load the Case 4 SRM-skewed dataset (300/200) and click Run ITT & SRM analysis.' };
      }
      if (ctx.experimentAnalysisStale) {
        return { ok: false, feedback: 'Experiment analysis is stale. Re-run ITT & SRM analysis.' };
      }
      const a = exp.analysisResult;
      if (!a.srm || a.srm.status !== 'serious_mismatch' || a.srm.srmFlagged !== true || a.recommendationBlocked !== true) {
        return { ok: false, feedback: 'Current dataset did not trigger an SRM serious_mismatch block. Load the 300/200 SRM-skewed dataset and re-run.' };
      }
      return {
        ok: true,
        fingerprint: 'exp-srm:' + (a.analysisFingerprint || '') + ':' + Math.round(a.srm.chiSquare * 10),
        feedback: 'Verified pre-exclusion SRM detection (χ² = ' + Math.round(a.srm.chiSquare * 100) / 100 + ', status serious_mismatch) blocking rollout recommendation.'
      };
    }

    if (condition.type === 'experiment_itt_outcome') {
      const exp = ctx.experimentSession;
      if (!exp || !exp.analysisResult) {
        return { ok: false, feedback: 'Run ITT & SRM analysis in Experiments first.' };
      }
      if (ctx.experimentAnalysisStale) {
        return { ok: false, feedback: 'Experiment analysis is stale. Re-run analysis.' };
      }
      const a = exp.analysisResult;
      if (condition.expectedDecisionStatus && a.decisionStatus !== condition.expectedDecisionStatus) {
        return { ok: false, feedback: 'Observed decision status "' + a.decisionStatus + '" did not match expected "' + condition.expectedDecisionStatus + '".' };
      }
      if (condition.requireCiExceedsMde && !(a.significance && a.significance.ciExceedsMde === true)) {
        return { ok: false, feedback: '95% CI does not exceed the practical MDE.' };
      }
      return {
        ok: true,
        fingerprint: 'exp-itt:' + (a.analysisFingerprint || '') + ':' + a.decisionStatus,
        feedback: 'Verified experiment ITT outcome: ' + a.decisionStatus + '.'
      };
    }

    return { ok: false, feedback: 'Unsupported checkpoint condition.' };
  }

  function gradeKnowledgeResponse(question, userInput) {
    if (!question || typeof question !== 'object') {
      return { ok: false, feedback: 'Invalid knowledge check configuration.' };
    }
    if (question.inputType === 'choice') {
      const chosen = String(userInput ?? '').trim();
      if (!chosen) {
        return { ok: false, feedback: 'Select an option before checking your answer.' };
      }
      const validOpt = Array.isArray(question.options) && question.options.find(function (o) { return o.id === chosen; });
      if (!validOpt) {
        return { ok: false, feedback: 'Selected option is not valid for this question.' };
      }
      if (chosen === question.correctOptionId) {
        return { ok: true, feedback: 'Correct.' };
      }
      return { ok: false, feedback: 'Not quite. Re-read the evidence classification and disclosure labels, then try again.' };
    }

    if (question.inputType === 'number') {
      const raw = String(userInput ?? '').trim().replace(/,/g, '');
      if (!raw || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw)) {
        return { ok: false, feedback: 'Enter a finite number' + (question.unit ? ' (' + question.unit + ')' : '') + '.' };
      }
      const num = Number(raw);
      if (!Number.isFinite(num)) {
        return { ok: false, feedback: 'Enter a valid finite number.' };
      }
      if (near(num, question.expectedValue, question.tolerance ?? 0)) {
        return { ok: true, feedback: 'Correct (' + num + (question.unit ? ' ' + question.unit : '') + ').' };
      }
      return {
        ok: false,
        feedback: 'Entered ' + num + (question.unit ? ' ' + question.unit : '') + ' does not match the verified engine result. Inspect the workbench output and retry.'
      };
    }

    return { ok: false, feedback: 'Unsupported question input type.' };
  }

  function createLessonSession(caseDef, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const stepStates = {};
    const steps = Array.isArray(caseDef && caseDef.steps) ? caseDef.steps : [];
    for (let i = 0; i < steps.length; i += 1) {
      stepStates[steps[i].id] = {
        status: STEP_STATUS.PENDING,
        attempts: 0,
        hintRevealed: false,
        lastFeedback: '',
        passedFingerprint: null,
        lastAnswer: ''
      };
    }
    return {
      engineVersion: ENGINE_VERSION,
      caseId: caseDef.id,
      caseVersion: caseDef.version || 1,
      challengeMode: Boolean(opts.challengeMode),
      currentIndex: 0,
      steps: stepStates
    };
  }

  function getCurrentStep(session, caseDef) {
    if (!session || !caseDef || !Array.isArray(caseDef.steps) || caseDef.steps.length === 0) return null;
    const idx = Math.max(0, Math.min(session.currentIndex, caseDef.steps.length - 1));
    return caseDef.steps[idx];
  }

  function checkCurrentActionStep(session, caseDef, liveCtx) {
    const next = cloneState(session);
    const step = getCurrentStep(next, caseDef);
    if (!step || step.kind !== 'action') {
      return { session: next, ok: false, feedback: 'Current step is not an action checkpoint.' };
    }
    const st = next.steps[step.id];
    st.attempts += 1;
    const res = evaluateActionCondition(step.condition, liveCtx);
    if (res.ok) {
      st.status = STEP_STATUS.PASSED;
      st.passedFingerprint = res.fingerprint || 'verified';
      st.lastFeedback = res.feedback;
      return { session: next, ok: true, feedback: res.feedback };
    }
    if (st.status === STEP_STATUS.PASSED) {
      st.status = STEP_STATUS.STALE;
    }
    st.lastFeedback = res.feedback;
    return { session: next, ok: false, feedback: res.feedback };
  }

  function submitKnowledgeStep(session, caseDef, userInput) {
    const next = cloneState(session);
    const step = getCurrentStep(next, caseDef);
    if (!step || step.kind !== 'knowledge') {
      return { session: next, ok: false, feedback: 'Current step is not a knowledge check.' };
    }
    const st = next.steps[step.id];
    st.attempts += 1;
    st.lastAnswer = String(userInput ?? '');
    const res = gradeKnowledgeResponse(step.question, userInput);
    if (res.ok) {
      st.status = STEP_STATUS.PASSED;
      st.passedFingerprint = 'knowledge-ok';
      st.lastFeedback = res.feedback;
      return { session: next, ok: true, feedback: res.feedback };
    }
    st.lastFeedback = res.feedback;
    return { session: next, ok: false, feedback: res.feedback };
  }

  function skipStep(session, caseDef) {
    const next = cloneState(session);
    const step = getCurrentStep(next, caseDef);
    if (!step) return next;
    const st = next.steps[step.id];
    if (st.status !== STEP_STATUS.PASSED) {
      st.status = STEP_STATUS.SKIPPED;
      st.lastFeedback = 'Skipped (not counted as passed). You can return and complete this step anytime.';
    }
    if (next.currentIndex < caseDef.steps.length - 1) {
      next.currentIndex += 1;
    }
    return next;
  }

  function revealHint(session, caseDef) {
    const next = cloneState(session);
    const step = getCurrentStep(next, caseDef);
    if (!step) return next;
    next.steps[step.id].hintRevealed = true;
    return next;
  }

  function goToStep(session, caseDef, index) {
    const next = cloneState(session);
    if (!caseDef || !Array.isArray(caseDef.steps) || caseDef.steps.length === 0) return next;
    const clamped = Math.max(0, Math.min(Number(index) || 0, caseDef.steps.length - 1));
    next.currentIndex = clamped;
    return next;
  }

  function conditionWorkbench(cType) {
    if (cType === 'fresh_sensitivity_run') return 'sensitivity';
    if (cType === 'empirical_blocked_naive' || cType === 'empirical_identified_ate') return 'empirical';
    if (cType === 'optimizer_feasible_weighted' || cType === 'optimizer_infeasible') return 'optimizer';
    if (cType === 'experiment_plan_sized') return 'experiment_plan';
    if (cType === 'experiment_srm_blocked' || cType === 'experiment_itt_outcome') return 'experiment_analysis';
    return null;
  }

  function isWorkbenchStale(wb, liveCtx) {
    const ctx = liveCtx && typeof liveCtx === 'object' ? liveCtx : {};
    if (wb === 'sensitivity') return Boolean(ctx.sensitivityState && ctx.sensitivityState.stale);
    if (wb === 'empirical') return Boolean(ctx.empiricalStale);
    if (wb === 'optimizer') return Boolean(ctx.optimizerStale);
    if (wb === 'experiment_plan') return Boolean(ctx.experimentPlanStale);
    if (wb === 'experiment_analysis') return Boolean(ctx.experimentAnalysisStale);
    return false;
  }

  function syncStaleCheckpoints(session, caseDef, liveCtx) {
    if (!session || !caseDef || !Array.isArray(caseDef.steps)) return session;
    let changed = false;
    const next = cloneState(session);
    for (let i = 0; i < caseDef.steps.length; i += 1) {
      const step = caseDef.steps[i];
      const st = next.steps[step.id];
      if (!st || step.kind !== 'action' || st.status !== STEP_STATUS.PASSED) continue;
      const cType = step.condition && step.condition.type;
      const wb = conditionWorkbench(cType);
      if (wb) {
        // Once the learner advances to (or past) a later step that intentionally reuses the same
        // workbench (e.g., Case 2 Step 3 adjusting confounder_z, Case 3 Step 4 adding infeasibility bound),
        // mid-edit or subsequent runs on that later step must not retroactively mark Step 1 stale.
        const laterSameWbIdx = caseDef.steps.findIndex(function (other, j) {
          return j > i && other.kind === 'action' && other.condition && conditionWorkbench(other.condition.type) === wb;
        });
        if (laterSameWbIdx !== -1 && next.currentIndex >= laterSameWbIdx) {
          continue;
        }
        if (isWorkbenchStale(wb, liveCtx)) {
          st.status = STEP_STATUS.STALE;
          st.lastFeedback = 'Underlying workbench inputs changed; re-run and re-verify if needed.';
          changed = true;
          continue;
        }
        const recheck = evaluateActionCondition(step.condition, liveCtx);
        if (!recheck.ok) {
          st.status = STEP_STATUS.STALE;
          st.lastFeedback = 'Underlying workbench result changed or became stale; re-verify if needed.';
          changed = true;
        }
        continue;
      }

      if (cType === 'explicit_do_override_check' || cType === 'optimizer_scenario_created') {
        const ctx = liveCtx && typeof liveCtx === 'object' ? liveCtx : {};
        if (!ctx.model) continue;
        let evalCtx = ctx;
        if (cType === 'explicit_do_override_check' && typeof st.passedFingerprint === 'string' && st.passedFingerprint.startsWith('do:')) {
          const parts = st.passedFingerprint.split(':');
          const passedScenId = parts.length >= 4 ? parts.slice(1, parts.length - 2).join(':') : '';
          if (passedScenId) {
            const exists = Array.isArray(ctx.model.scenarios) && ctx.model.scenarios.some(function (s) { return s.id === passedScenId; });
            if (!exists) {
              st.status = STEP_STATUS.STALE;
              st.lastFeedback = 'Explicit do() override scenario was removed; re-verify if needed.';
              changed = true;
              continue;
            }
            evalCtx = Object.assign({}, ctx, { activeScenarioId: passedScenId });
          }
        }
        const recheck = evaluateActionCondition(step.condition, evalCtx);
        if (!recheck.ok) {
          st.status = STEP_STATUS.STALE;
          st.lastFeedback = cType === 'explicit_do_override_check'
            ? 'Explicit do() override was cleared or changed; re-verify if needed.'
            : 'Created scenario was removed or no longer matches the verified recommendation; re-verify if needed.';
          changed = true;
        }
      }
    }
    return changed ? next : session;
  }

  function summarizeProgress(session, caseDef) {
    const steps = Array.isArray(caseDef && caseDef.steps) ? caseDef.steps : [];
    let passedCount = 0;
    let skippedCount = 0;
    let staleCount = 0;
    let pendingCount = 0;
    for (let i = 0; i < steps.length; i += 1) {
      const st = session && session.steps && session.steps[steps[i].id];
      const status = st ? st.status : STEP_STATUS.PENDING;
      if (status === STEP_STATUS.PASSED) passedCount += 1;
      else if (status === STEP_STATUS.SKIPPED) skippedCount += 1;
      else if (status === STEP_STATUS.STALE) staleCount += 1;
      else pendingCount += 1;
    }
    return {
      totalSteps: steps.length,
      passedCount,
      skippedCount,
      staleCount,
      pendingCount,
      allPassed: steps.length > 0 && passedCount === steps.length
    };
  }

  const api = Object.freeze({
    ENGINE_VERSION,
    STEP_STATUS,
    evaluateActionCondition,
    gradeKnowledgeResponse,
    createLessonSession,
    getCurrentStep,
    checkCurrentActionStep,
    submitKnowledgeStep,
    skipStep,
    revealHint,
    goToStep,
    syncStaleCheckpoints,
    summarizeProgress
  });

  if (isNode) {
    module.exports = api;
  } else {
    root.CausalLearningEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
