/* Pure XSS-safe HTML renderers for Counterfactual Phase 7 Interactive Learning & Business Cases.
 * Zero-dependency UMD module (browser global: CausalLearningUI, Node: module.exports).
 *
 * Design & pedagogical invariants (Impeccable Operate + Unslop):
 *   - Every string is HTML-escaped via esc() and stripped of em dashes via sanitizeProse().
 *   - Flat analytical surfaces using existing Oxford Mineral / Obsidian Aurora tokens.
 *   - Zero gamification, XP, mastery percentages, invented durations, sparkles, gradients, or AI slop.
 *   - Skipped steps are visibly distinguished from verified passed steps.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, function (c) {
      return {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      }[c];
    });
  }

  function sanitizeProse(s) {
    return String(s ?? '')
      .replace(/ \u2014 /g, ' -- ')
      .replace(/\u2014/g, ', ');
  }

  function escProse(s) {
    return esc(sanitizeProse(s));
  }

  function statusBadge(status) {
    if (status === 'passed') return '<span class="dec-badge dec-badge-ok">Verified</span>';
    if (status === 'skipped') return '<span class="dec-badge dec-badge-neutral">Skipped</span>';
    if (status === 'stale') return '<span class="dec-badge dec-badge-warn">Stale (re-check)</span>';
    return '<span class="dec-badge dec-badge-neutral">Pending</span>';
  }

  function renderFirstRunIntro() {
    return (
      '<div class="onboarding-copy">' +
        '<strong>New to Counterfactual?</strong> ' +
        '<span>Start with four synthetic business cases executed on the live causal engines in an isolated practice sandbox.</span>' +
      '</div>' +
      '<div class="onboarding-actions">' +
        '<button type="button" id="onboarding-start-c1" class="primary compact-button">Start Case 1</button>' +
        '<button type="button" id="onboarding-browse" class="ghost-button compact-button">Browse cases</button>' +
        '<button type="button" id="onboarding-dismiss" class="ghost-button compact-button" aria-label="Dismiss onboarding">Dismiss</button>' +
      '</div>'
    );
  }

  function renderCaseLibrary(cases, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const list = Array.isArray(cases) ? cases : [];
    const activeCaseId = opts.activeCaseId || null;
    const challengeMode = Boolean(opts.challengeMode);
    const dirtyWarning = opts.dirtyDraftWarning
      ? '<div class="dec-notice dec-notice-warn" role="alert">' +
          '<strong>Unsaved server draft detected.</strong> Your current workspace draft will remain preserved while you practice, and server autosave will pause until you exit practice mode.' +
        '</div>'
      : '';

    const rows = list.map(function (c) {
      const isCurrent = c.id === activeCaseId;
      const skills = Array.isArray(c.skillsPracticed) ? c.skillsPracticed.join(' · ') : '';
      return (
        '<article class="learn-case-row' + (isCurrent ? ' learn-case-active' : '') + '">' +
          '<div class="learn-case-head">' +
            '<div class="learn-case-title-group">' +
              '<span class="learn-case-num mono">Case ' + esc(String(c.order)) + '</span>' +
              '<h3>' + escProse(c.title) + '</h3>' +
            '</div>' +
            '<span class="dec-badge dec-badge-structural">' + escProse(c.difficulty) + '</span>' +
          '</div>' +
          '<p class="learn-case-obj">' + escProse(c.decisionObjective) + '</p>' +
          '<dl class="learn-case-meta">' +
            '<div><dt>Skills</dt><dd>' + escProse(skills) + '</dd></div>' +
            '<div><dt>Outcome</dt><dd>' + escProse(c.expectedOutcome) + '</dd></div>' +
          '</dl>' +
          '<p class="learn-case-disclosure">' + escProse(c.syntheticDisclosure) + '</p>' +
          '<div class="learn-case-actions">' +
            '<button type="button" class="' + (isCurrent ? 'soft-button' : 'primary') + ' compact-button" data-learn-start="' + esc(c.id) + '">' +
              (isCurrent ? 'Resume case' : 'Start practice case') +
            '</button>' +
            '<button type="button" class="ghost-button compact-button" data-learn-memo="' + esc(c.id) + '">Read decision memo</button>' +
          '</div>' +
        '</article>'
      );
    }).join('');

    return (
      '<div class="learn-library">' +
        '<p class="dialog-lead">All four cases run in an isolated in-memory practice sandbox. Your active workspace, local storage, and server revisions are never overwritten.</p>' +
        dirtyWarning +
        '<label class="checkbox-field learn-challenge-toggle">' +
          '<input type="checkbox" id="learn-challenge-mode"' + (challengeMode ? ' checked' : '') + '>' +
          '<span>Challenge mode (withhold hints until explicitly requested)</span>' +
        '</label>' +
        '<div class="learn-case-list">' + rows + '</div>' +
      '</div>'
    );
  }

  function renderDecisionMemoView(caseDef, progress) {
    if (!caseDef || !caseDef.decisionMemo) return '';
    const memo = caseDef.decisionMemo;
    const progText = progress
      ? ('Progress in this session: ' + progress.passedCount + ' of ' + progress.totalSteps + ' steps verified' +
          (progress.skippedCount > 0 ? ', ' + progress.skippedCount + ' skipped (not counted as passed)' : '') +
          (progress.staleCount > 0 ? ', ' + progress.staleCount + ' stale' : '') + '.')
      : '';
    return (
      '<div class="learn-memo">' +
        '<div class="learn-memo-head">' +
          '<span class="dec-badge dec-badge-structural">Synthetic case · Decision memo</span>' +
          '<button type="button" class="ghost-button compact-button" id="learn-back-to-library">Back to cases</button>' +
        '</div>' +
        '<h3>' + escProse(caseDef.title) + '</h3>' +
        (progText ? '<p class="dec-note">' + escProse(progText) + '</p>' : '') +
        '<div class="learn-memo-block">' +
          '<h4>Recommendation</h4>' +
          '<p><strong>' + escProse(memo.headline) + '</strong></p>' +
          '<p>' + escProse(memo.summary) + '</p>' +
        '</div>' +
        '<div class="learn-memo-block">' +
          '<h4>Explicit assumptions</h4>' +
          '<ul class="dec-list">' +
            (memo.assumptions || []).map(function (a) { return '<li>' + escProse(a) + '</li>'; }).join('') +
          '</ul>' +
        '</div>' +
        '<div class="learn-memo-block">' +
          '<h4>Evidence still required</h4>' +
          '<p>' + escProse(memo.neededEvidence) + '</p>' +
        '</div>' +
        '<div class="learn-memo-block">' +
          '<h4>Next step</h4>' +
          '<p>' + escProse(memo.nextStep) + '</p>' +
        '</div>' +
      '</div>'
    );
  }

  function renderLessonDock(caseDef, session, progress, options) {
    if (!caseDef || !session) return '';
    const opts = options && typeof options === 'object' ? options : {};
    const steps = Array.isArray(caseDef.steps) ? caseDef.steps : [];
    const idx = Math.max(0, Math.min(session.currentIndex || 0, steps.length - 1));
    const step = steps[idx];
    if (!step) return '';
    const st = (session.steps && session.steps[step.id]) || { status: 'pending', attempts: 0, hintRevealed: false, lastFeedback: '', lastAnswer: '' };
    const prog = progress || { totalSteps: steps.length, passedCount: 0, skippedCount: 0, staleCount: 0, allPassed: false };
    const canSaveServerCopy = Boolean(opts.canSaveServerCopy);
    const collapsed = Boolean(opts.collapsed);

    const stepPills = steps.map(function (s, i) {
      const sObj = (session.steps && session.steps[s.id]) || { status: 'pending' };
      const activeCls = i === idx ? ' learn-pill-active' : '';
      const stateCls = sObj.status === 'passed' ? ' learn-pill-passed'
        : (sObj.status === 'stale' ? ' learn-pill-stale'
          : (sObj.status === 'skipped' ? ' learn-pill-skipped' : ''));
      return (
        '<button type="button" class="learn-step-pill' + activeCls + stateCls + '" data-learn-goto="' + i + '" aria-current="' + (i === idx ? 'step' : 'false') + '">' +
          (i + 1) +
        '</button>'
      );
    }).join('');

    let interactionHtml = '';
    if (step.kind === 'action') {
      const case4DatasetBtn = caseDef.id === 'case_4_sahyadri_experiments' && step.id === 'c4_s3_srm_diagnosis'
        ? '<button type="button" id="learn-load-c4-srm" class="soft-button compact-button">Load SRM-skewed dataset (300/200)</button>'
        : '';
      const navBtn = '<button type="button" id="learn-goto-target" class="ghost-button compact-button">Open target section</button>';
      interactionHtml =
        '<div class="learn-step-controls">' +
          '<button type="button" id="learn-check-action" class="primary compact-button">Check step</button>' +
          navBtn +
          case4DatasetBtn +
        '</div>';
    } else if (step.kind === 'knowledge' && step.question) {
      if (step.question.inputType === 'choice') {
        const choices = (step.question.options || []).map(function (opt) {
          const checked = st.lastAnswer === opt.id ? ' checked' : '';
          return (
            '<label class="learn-choice-item">' +
              '<input type="radio" name="learn-choice" value="' + esc(opt.id) + '"' + checked + '>' +
              '<span>' + escProse(opt.label) + '</span>' +
            '</label>'
          );
        }).join('');
        interactionHtml =
          '<form id="learn-knowledge-form" class="learn-knowledge-form">' +
            '<fieldset class="learn-choice-list"><legend class="sr-only">Select answer</legend>' + choices + '</fieldset>' +
            '<div class="learn-step-controls">' +
              '<button type="submit" id="learn-submit-knowledge" class="primary compact-button">Check answer</button>' +
            '</div>' +
          '</form>';
      } else if (step.question.inputType === 'number') {
        interactionHtml =
          '<form id="learn-knowledge-form" class="learn-knowledge-form learn-num-form">' +
            '<label class="field learn-num-field">Your answer' + (step.question.unit ? ' (' + escProse(step.question.unit) + ')' : '') +
              '<input id="learn-num-input" type="text" inputmode="decimal" autocomplete="off" value="' + esc(st.lastAnswer || '') + '" placeholder="Enter number">' +
            '</label>' +
            '<button type="submit" id="learn-submit-knowledge" class="primary compact-button">Check answer</button>' +
          '</form>';
      }
    }

    const showHint = st.hintRevealed || (!session.challengeMode && st.attempts > 0 && st.status !== 'passed');
    const hintHtml = showHint && step.hint
      ? '<div class="learn-hint" role="note"><strong>Hint:</strong> ' + escProse(step.hint) + '</div>'
      : '';

    let feedbackHtml = '';
    if (st.lastFeedback) {
      const fbCls = st.status === 'passed' ? 'learn-fb-ok'
        : (st.status === 'stale' ? 'learn-fb-warn'
          : (st.status === 'skipped' ? 'learn-fb-neutral' : 'learn-fb-error'));
      feedbackHtml =
        '<div id="learn-feedback" class="learn-feedback ' + fbCls + '" role="status" aria-live="polite">' +
          '<p>' + escProse(st.lastFeedback) + '</p>' +
          (st.status === 'passed' && step.explanation ? '<p class="learn-fb-explain">' + escProse(step.explanation) + '</p>' : '') +
          (st.status === 'passed' && step.limitation ? '<p class="dec-note">Limit: ' + escProse(step.limitation) + '</p>' : '') +
        '</div>';
    }

    const summaryStrip =
      '<span class="learn-progress-text mono">' +
        esc(String(prog.passedCount)) + '/' + esc(String(prog.totalSteps)) + ' verified' +
        (prog.skippedCount > 0 ? ' · ' + prog.skippedCount + ' skipped' : '') +
        (prog.staleCount > 0 ? ' · ' + prog.staleCount + ' stale' : '') +
      '</span>';

    return (
      '<div class="learn-dock-inner' + (collapsed ? ' learn-dock-collapsed' : '') + '">' +
        '<div class="learn-dock-top">' +
          '<div class="learn-dock-meta">' +
            '<span class="dec-badge dec-badge-warn">Practice sandbox · Synthetic</span>' +
            '<strong class="learn-dock-case">' + escProse(caseDef.title) + '</strong>' +
            (session.challengeMode ? '<span class="dec-badge dec-badge-neutral">Challenge mode</span>' : '') +
            (collapsed ? '<span class="learn-step-index mono">Step ' + (idx + 1) + '/' + steps.length + '</span>' : '') +
            summaryStrip +
          '</div>' +
          '<div class="learn-dock-utility">' +
            '<button type="button" id="learn-toggle-collapse" class="ghost-button compact-button" aria-expanded="' + (collapsed ? 'false' : 'true') + '">' +
              (collapsed ? 'Expand guide' : 'Collapse guide') +
            '</button>' +
            '<button type="button" id="learn-open-memo" class="ghost-button compact-button">Memo</button>' +
            '<button type="button" id="learn-export-practice" class="ghost-button compact-button">Export JSON</button>' +
            (canSaveServerCopy ? '<button type="button" id="learn-save-copy" class="soft-button compact-button">Save as new workspace</button>' : '') +
            '<button type="button" id="learn-exit" class="ghost-button compact-button">Exit practice</button>' +
          '</div>' +
        '</div>' +
        (collapsed ? '' : (
        '<div class="learn-dock-step">' +
          '<div class="learn-step-head">' +
            '<div class="learn-step-title-wrap">' +
              '<span class="learn-step-index mono">Step ' + (idx + 1) + ' of ' + steps.length + '</span>' +
              '<h2 class="learn-step-title">' + escProse(step.title) + '</h2>' +
              statusBadge(st.status) +
            '</div>' +
            '<div class="learn-step-pills" role="navigation" aria-label="Lesson steps">' + stepPills + '</div>' +
          '</div>' +
          '<p class="learn-step-prompt">' + escProse(step.prompt) + '</p>' +
          interactionHtml +
          hintHtml +
          feedbackHtml +
          '<div class="learn-step-footer">' +
            '<div class="learn-step-nav">' +
              '<button type="button" id="learn-prev" class="ghost-button compact-button"' + (idx === 0 ? ' disabled' : '') + '>Back</button>' +
              '<button type="button" id="learn-next" class="ghost-button compact-button"' + (idx >= steps.length - 1 ? ' disabled' : '') + '>Next</button>' +
              '<button type="button" id="learn-skip" class="ghost-button compact-button">Skip step</button>' +
              '<button type="button" id="learn-hint" class="ghost-button compact-button">' + (showHint ? 'Hint shown' : 'Show hint') + '</button>' +
              '<button type="button" id="learn-reset-case" class="ghost-button compact-button">Reset case</button>' +
            '</div>' +
            '<span class="learn-sandbox-note">Changes stay in practice memory; original workspace is preserved.</span>' +
          '</div>' +
        '</div>'
        )) +
      '</div>'
    );
  }

  const api = Object.freeze({
    esc,
    sanitizeProse,
    renderFirstRunIntro,
    renderCaseLibrary,
    renderDecisionMemoView,
    renderLessonDock
  });

  if (isNode) {
    module.exports = api;
  } else {
    root.CausalLearningUI = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
