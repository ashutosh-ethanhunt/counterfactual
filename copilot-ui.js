/* Pure XSS-safe HTML renderer for Counterfactual's Explainable Decision Brief (Phase 6).
 * Zero-dependency UMD module (browser global: CausalCopilotUI, Node: module.exports).
 *
 * Design & epistemic invariants (Impeccable Operate + Unslop):
 *   - Every string is HTML-escaped via esc() and stripped of em dashes via sanitizeProse().
 *   - Flat analytical surfaces using existing Oxford Mineral / Obsidian Aurora tokens.
 *   - Zero "AI-powered" labels, sparkles, glowing gradients, chat bubbles, avatars, or fake typing.
 *   - Authoritative canonical values, classifications, limitations, and jump actions are always
 *     rendered directly from the deterministic EvidenceSnapshot.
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

  function shortHash(hex) {
    if (typeof hex !== 'string' || !hex.trim()) return 'N/A';
    return hex.trim().slice(0, 12);
  }

  function mdInline(s) {
    return sanitizeProse(String(s ?? ''))
      .replace(/\r\n/g, '\n')
      .replace(/[\r\n]+/g, ' ')
      .trim();
  }

  function renderDecisionBriefMarkdown(brief, snapshot, options) {
    const opts = options && typeof options === 'object' ? options : {};
    if (!brief || typeof brief !== 'object') {
      return '# Counterfactual Decision Brief\n\nNo Decision Brief is currently available.\n';
    }
    const snap = snapshot && typeof snapshot === 'object' ? snapshot : null;
    const rawTitle = typeof opts.workspaceTitle === 'string' && opts.workspaceTitle.trim()
      ? mdInline(opts.workspaceTitle)
      : 'Untitled workspace';
    const isPractice = Boolean(opts.isPracticeSandbox);
    const workspaceLine = isPractice ? rawTitle + ' (Practice sandbox (Synthetic))' : rawTitle;
    const activeScen = snap && snap.activeScenarioName ? mdInline(snap.activeScenarioName) : 'Active scenario';
    const refScen = snap && snap.referenceScenarioName ? mdInline(snap.referenceScenarioName) : 'Reference';
    const intentLabel = mdInline(brief.intentLabel || brief.intent || 'Explain selection & scenario');
    const modeLabel = brief.mode === 'local_model_assisted'
      ? 'Local model assisted' + (brief.receipt && brief.receipt.provider && brief.receipt.provider.model
          ? ' (' + mdInline(brief.receipt.provider.model) + ', evidence rendered deterministically)'
          : ' (evidence rendered deterministically)')
      : mdInline(brief.modeLabel || 'Evidence-only · Deterministic');
    const snapshotFp = mdInline(brief.snapshotFingerprint || (snap && snap.fingerprint) || 'N/A');
    const graphDigest = mdInline(brief.graphDigest || (snap && snap.graphDigest) || 'N/A');
    const stale = Boolean(opts.stale || brief.stale);

    const lines = [
      '# Counterfactual Decision Brief',
      '',
      '- **Workspace:** ' + workspaceLine,
      '- **Scenario comparison:** ' + activeScen + ' vs ' + refScen,
      '- **Question mode:** ' + intentLabel,
      '- **Brief mode:** ' + modeLabel,
      '- **Snapshot fingerprint:** `' + snapshotFp + '`',
      '- **Graph digest:** `' + graphDigest + '`'
    ];
    if (stale) {
      lines.push('- **Freshness warning:** Workspace semantics or session results changed since this brief was generated. Refresh before relying on it.');
    }

    lines.push('', '## Headline', '', mdInline(brief.headline || 'Decision Brief'));
    lines.push('', '## Summary', '', mdInline(brief.summary || 'No verified evidence items are available for this selection.'));

    lines.push('', '## Evidence-Grounded Findings', '');
    const cited = Array.isArray(brief.citedEvidence) ? brief.citedEvidence : [];
    if (cited.length === 0) {
      lines.push('- No evidence items cited for this selection.');
    } else {
      for (let i = 0; i < cited.length; i += 1) {
        const item = cited[i];
        if (!item || typeof item !== 'object') continue;
        const classification = mdInline(item.classification || item.type || 'Unknown');
        const tags = [];
        if (item.synthetic) tags.push('[Synthetic]');
        if (item.freshness === 'stale') tags.push('[Stale]');
        else if (item.freshness === 'missing') tags.push('[Missing]');
        if (item.unverified) tags.push('[Unverified]');
        if (item.type === 'blocked_or_insufficient') tags.push('[Blocked]');
        if (item.type === 'descriptive_association_non_causal') tags.push('[Non-causal]');
        const tagPart = tags.length > 0 ? ' | Tags: ' + tags.join(' ') : '';
        lines.push(
          '- **[' + mdInline(item.ref || 'ev-00') + '] ' + mdInline(item.title || 'Evidence item') + '** | Classification: ' + classification + tagPart
        );
        lines.push('  ' + mdInline(item.detail || ''));
      }
    }

    const assumptions = Array.isArray(brief.assumptions) ? brief.assumptions : [];
    lines.push('', '## Assumptions', '');
    if (assumptions.length === 0) {
      lines.push('- None recorded for the cited evidence.');
    } else {
      for (let i = 0; i < assumptions.length; i += 1) {
        if (assumptions[i]) lines.push('- ' + mdInline(assumptions[i]));
      }
    }

    const qualifiers = Array.isArray(brief.qualifiers) ? brief.qualifiers : [];
    const limitations = Array.isArray(brief.limitations) ? brief.limitations : [];
    const combinedLimits = [];
    for (let i = 0; i < qualifiers.length; i += 1) {
      if (qualifiers[i] && qualifiers[i].text && combinedLimits.indexOf(qualifiers[i].text) === -1) {
        combinedLimits.push(qualifiers[i].text);
      }
    }
    for (let i = 0; i < limitations.length; i += 1) {
      if (limitations[i] && combinedLimits.indexOf(limitations[i]) === -1) {
        combinedLimits.push(limitations[i]);
      }
    }
    lines.push('', '## Limitations & Qualifiers', '');
    if (combinedLimits.length === 0) {
      lines.push('- None recorded for the cited evidence.');
    } else {
      for (let i = 0; i < combinedLimits.length; i += 1) {
        lines.push('- ' + mdInline(combinedLimits[i]));
      }
    }

    const actions = Array.isArray(brief.nextActions) ? brief.nextActions : [];
    lines.push('', '## Recommended Next Analysis Steps', '');
    if (actions.length === 0) {
      lines.push('- Inspect model assumptions and scenario sensitivities.');
    } else {
      for (let i = 0; i < actions.length; i += 1) {
        const act = actions[i];
        if (!act || typeof act !== 'object') continue;
        lines.push('- **' + mdInline(act.label || 'Next step') + '**' + (act.reason ? ': ' + mdInline(act.reason) : ''));
      }
    }

    lines.push(
      '',
      '## Privacy & Scope Disclaimer',
      '',
      'This decision brief was exported locally as plain-text Markdown with zero network calls. Values and classifications reflect the active structural model assumptions and in-memory workbench receipts only; they do not guarantee empirical validity. Raw dataset rows, unit IDs, filenames, account usernames, session tokens, and credentials are strictly excluded.',
      ''
    );

    return sanitizeProse(lines.join('\n'));
  }

  function badgeClassForType(type) {
    switch (type) {
      case 'structural_model_conditional':
        return 'dec-badge-structural';
      case 'descriptive_association_non_causal':
        return 'dec-badge-warn';
      case 'empirical_estimate_conditional':
      case 'randomized_experiment_itt':
        return 'dec-badge-ok';
      case 'blocked_or_insufficient':
      default:
        return 'dec-badge-error';
    }
  }

  function renderEvidenceItem(item) {
    if (!item || typeof item !== 'object') return '';
    const badges = [
      '<span class="dec-badge ' + badgeClassForType(item.type) + '">' + escProse(item.classification || item.type) + '</span>'
    ];
    if (item.freshness === 'stale') {
      badges.push('<span class="dec-badge dec-badge-warn">Stale</span>');
    } else if (item.freshness === 'missing') {
      badges.push('<span class="dec-badge dec-badge-neutral">Missing</span>');
    }
    if (item.unverified) {
      badges.push('<span class="dec-badge dec-badge-warn">Unverified import</span>');
    }
    if (item.synthetic) {
      badges.push('<span class="dec-badge dec-badge-warn">Synthetic demo</span>');
    }

    const t = item.target || { view: 'canvas', sectionId: null };
    const jumpAttrs =
      ' data-copilot-jump-view="' + esc(t.view || 'canvas') + '"' +
      (t.sectionId ? ' data-copilot-jump-section="' + esc(t.sectionId) + '"' : '') +
      (t.selectNodeId ? ' data-copilot-jump-node="' + esc(t.selectNodeId) + '"' : '') +
      (t.selectEdgeId ? ' data-copilot-jump-edge="' + esc(t.selectEdgeId) + '"' : '');

    return (
      '<li class="copilot-ev-item">' +
        '<div class="copilot-ev-head">' +
          '<div class="copilot-ev-title-row">' +
            '<span class="copilot-ref mono">[' + esc(item.ref) + ']</span>' +
            '<strong class="copilot-ev-title">' + escProse(item.title) + '</strong>' +
          '</div>' +
          '<button type="button" class="ghost-button compact-button copilot-jump-btn"' + jumpAttrs + '>Inspect</button>' +
        '</div>' +
        '<div class="copilot-ev-badges">' + badges.join('') + '</div>' +
        '<p class="copilot-ev-detail">' + escProse(item.detail) + '</p>' +
      '</li>'
    );
  }

  function renderNextActionButton(action) {
    if (!action || typeof action !== 'object') return '';
    const t = action.target || { view: 'canvas', sectionId: null };
    const attrs =
      ' data-copilot-jump-view="' + esc(t.view || 'canvas') + '"' +
      (t.sectionId ? ' data-copilot-jump-section="' + esc(t.sectionId) + '"' : '') +
      (t.selectNodeId ? ' data-copilot-jump-node="' + esc(t.selectNodeId) + '"' : '') +
      (t.selectEdgeId ? ' data-copilot-jump-edge="' + esc(t.selectEdgeId) + '"' : '');
    return (
      '<li class="copilot-action-item">' +
        '<button type="button" class="soft-button compact-button copilot-action-btn"' + attrs + '>' +
          escProse(action.label) +
        '</button>' +
        (action.reason ? '<span class="copilot-action-reason">' + escProse(action.reason) + '</span>' : '') +
      '</li>'
    );
  }

  function renderDecisionBrief(brief, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const stale = Boolean(opts.stale || (brief && brief.stale));
    const loading = Boolean(opts.loading);
    const errorMsg = opts.error ? String(opts.error) : '';
    const modelStatus = opts.modelStatus && typeof opts.modelStatus === 'object' ? opts.modelStatus : null;
    const previewPayload = opts.previewPayload && typeof opts.previewPayload === 'object' ? opts.previewPayload : null;
    const canUseModel = Boolean(opts.serverAuthenticated && modelStatus && modelStatus.configured);

    if (!brief || typeof brief !== 'object') {
      return '<p class="dec-empty">Select a question mode to generate a grounded Decision Brief from current workspace evidence.</p>';
    }

    const staleBanner = stale
      ? '<div id="copilot-stale-banner" class="dec-stale-banner" role="alert">' +
          'Workspace semantics or session results changed since this brief was generated. Refresh to recompute.' +
        '</div>'
      : '';

    const fallbackBanner = brief.fallback && brief.fallbackMessage
      ? '<div class="dec-notice dec-notice-warn" role="status">' + escProse(brief.fallbackMessage) + '</div>'
      : '';

    const errorBanner = errorMsg
      ? '<div id="copilot-error" class="dec-notice dec-notice-error" role="alert">' + escProse(errorMsg) + '</div>'
      : '';

    const loadingRow = loading
      ? '<div class="copilot-loading-bar" role="status" aria-live="polite">' +
          '<span>Requesting constrained local model ranking...</span>' +
          '<button type="button" id="copilot-cancel-model" class="ghost-button compact-button">Cancel</button>' +
        '</div>'
      : '';

    const modelStatusLabel = !opts.serverAuthenticated
      ? 'Local model requires authenticated local server'
      : (modelStatus && modelStatus.label ? modelStatus.label : 'Local model not connected');

    const modelStatusNote = !opts.serverAuthenticated
      ? 'Evidence-only mode runs offline and locally without an account or network request.'
      : (modelStatus && modelStatus.note ? modelStatus.note : 'Set COUNTERFACTUAL_LOCAL_MODEL_URL and COUNTERFACTUAL_LOCAL_MODEL_NAME to opt into a local Ollama model.');

    const modelControlHtml = canUseModel
      ? '<div class="copilot-model-bar">' +
          '<div class="copilot-model-meta">' +
            '<span class="dec-badge dec-badge-neutral">' + escProse(modelStatusLabel) + '</span>' +
            '<span class="copilot-model-note">' + escProse(modelStatusNote) + '</span>' +
          '</div>' +
          '<button type="button" id="copilot-run-model" class="soft-button compact-button"' + (loading ? ' disabled' : '') + '>' +
            'Run local model ranking' +
          '</button>' +
        '</div>'
      : '<div class="copilot-model-bar copilot-model-unavailable">' +
          '<div class="copilot-model-meta">' +
            '<span class="dec-badge dec-badge-neutral">' + escProse(modelStatusLabel) + '</span>' +
            '<span class="copilot-model-note">' + escProse(modelStatusNote) + '</span>' +
          '</div>' +
        '</div>';

    const citedList = Array.isArray(brief.citedEvidence) && brief.citedEvidence.length > 0
      ? '<ul class="copilot-ev-list">' + brief.citedEvidence.map(renderEvidenceItem).join('') + '</ul>'
      : '<p class="dec-empty">No evidence items cited for this selection.</p>';

    const qualifiers = Array.isArray(brief.qualifiers) ? brief.qualifiers : [];
    const assumptions = Array.isArray(brief.assumptions) ? brief.assumptions : [];
    const limitations = Array.isArray(brief.limitations) ? brief.limitations : [];
    const combinedLimits = [];
    for (let i = 0; i < qualifiers.length; i += 1) {
      if (qualifiers[i] && qualifiers[i].text && combinedLimits.indexOf(qualifiers[i].text) === -1) {
        combinedLimits.push(qualifiers[i].text);
      }
    }
    for (let i = 0; i < limitations.length; i += 1) {
      if (limitations[i] && combinedLimits.indexOf(limitations[i]) === -1) {
        combinedLimits.push(limitations[i]);
      }
    }

    const assumptionsHtml = assumptions.length > 0
      ? '<div class="copilot-subblock">' +
          '<h4>Active assumptions</h4>' +
          '<ul class="dec-list">' + assumptions.map(function (a) { return '<li>' + escProse(a) + '</li>'; }).join('') + '</ul>' +
        '</div>'
      : '';

    const limitsHtml = combinedLimits.length > 0
      ? '<div class="copilot-subblock">' +
          '<h4>Qualifiers &amp; limitations</h4>' +
          '<ul class="dec-list">' + combinedLimits.map(function (l) { return '<li>' + escProse(l) + '</li>'; }).join('') + '</ul>' +
        '</div>'
      : '';

    const actionsHtml = Array.isArray(brief.nextActions) && brief.nextActions.length > 0
      ? '<div class="copilot-subblock">' +
          '<h4>Suggested next steps (read-only navigation)</h4>' +
          '<ul class="copilot-action-list">' + brief.nextActions.map(renderNextActionButton).join('') + '</ul>' +
        '</div>'
      : '';

    const previewJson = previewPayload ? JSON.stringify(previewPayload, null, 2) : '';
    const previewHtml = previewPayload
      ? '<details id="copilot-preview-details" class="inspector-details copilot-details">' +
          '<summary>Exact bounded context preview (opaque IDs only)</summary>' +
          '<p class="dec-note">Only opaque refs, fixed enums, and aggregate metrics are permitted if local model mode is invoked. Variable names, user notes, filenames, raw dataset rows, and account info are excluded.</p>' +
          '<pre id="copilot-preview-json" class="copilot-pre mono">' + esc(previewJson) + '</pre>' +
        '</details>'
      : '';

    const receipt = brief.receipt || {};
    const receiptHtml =
      '<details class="inspector-details copilot-details">' +
        '<summary>In-memory explanation receipt</summary>' +
        '<dl class="dec-kv-list">' +
          '<div><dt>Brief ID</dt><dd class="mono">' + esc(receipt.briefId || brief.briefId || 'N/A') + '</dd></div>' +
          '<div><dt>Mode</dt><dd class="mono">' + esc(receipt.mode || brief.mode) + '</dd></div>' +
          '<div><dt>Template</dt><dd class="mono">' + esc(receipt.templateId || brief.templateId) + '</dd></div>' +
          '<div><dt>Snapshot</dt><dd class="mono">' + esc(shortHash(receipt.snapshotFingerprint || brief.snapshotFingerprint)) + '</dd></div>' +
          '<div><dt>Cited refs</dt><dd class="mono">' + esc((receipt.citedRefs || []).join(', ') || 'None') + '</dd></div>' +
        '</dl>' +
        '<p class="dec-note">' + escProse(receipt.privacyNote || 'In-memory only; never persisted.') + '</p>' +
      '</details>';

    return (
      '<div class="copilot-brief' + (stale ? ' copilot-brief-stale' : '') + '">' +
        '<div class="copilot-mode-strip">' +
          '<span class="dec-badge ' + (brief.mode === 'local_model_assisted' ? 'dec-badge-ok' : 'dec-badge-structural') + '">' +
            escProse(brief.modeLabel || 'Evidence-only · Deterministic') +
          '</span>' +
          '<div class="copilot-mode-actions">' +
            '<span class="copilot-fp mono">Snapshot ' + esc(shortHash(brief.snapshotFingerprint)) + '</span>' +
            '<button type="button" id="copilot-export-md" class="soft-button compact-button">Export brief (.md)</button>' +
          '</div>' +
        '</div>' +
        staleBanner +
        fallbackBanner +
        errorBanner +
        loadingRow +
        '<section class="copilot-summary-block" aria-label="Grounded brief summary">' +
          '<h3 class="copilot-headline">' + escProse(brief.headline) + '</h3>' +
          '<p class="copilot-summary">' + escProse(brief.summary) + '</p>' +
        '</section>' +
        '<section class="copilot-subblock" aria-label="Cited evidence references">' +
          '<h4>Evidence references</h4>' +
          citedList +
        '</section>' +
        assumptionsHtml +
        limitsHtml +
        actionsHtml +
        modelControlHtml +
        previewHtml +
        receiptHtml +
      '</div>'
    );
  }

  const api = Object.freeze({
    esc,
    sanitizeProse,
    renderDecisionBrief,
    renderDecisionBriefMarkdown
  });

  if (isNode) {
    module.exports = api;
  } else {
    root.CausalCopilotUI = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
