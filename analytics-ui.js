/* Pure HTML/data rendering helpers for Phase 3B analytical views in Counterfactual.
 * Zero external dependencies. All user, model, and diagnostic strings are HTML-escaped.
 * Flat semantic markup: no gradients, no drop shadows, no thick side borders.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const Graph = isNode ? require('./causal-graph.js') : (root.CausalGraph || null);
  const Analysis = isNode ? require('./analysis.js') : (root.CausalAnalysis || null);

  const SENSITIVITY_LABEL =
    (Analysis && Analysis.SENSITIVITY_LABEL) ||
    'Sensitivity bounds under the structural model (not probabilistic confidence intervals)';

  const IDENTIFICATION_DISCLAIMER =
    'Structural graph identification assumes the specified DAG is accurate and omits no unmodeled confounders. ' +
    'It is a logical property of the graph, not empirical proof. ' +
    'Valid graphical adjustment does not guarantee data availability, positivity, or empirical identification.';

  const ILLUSTRATIVE_DISCLOSURE =
    'Illustrative \u00B125% exploratory ranges chosen on demand; these are not evidence-backed bounds.';

  const DEFAULT_LEGACY_LOG_SCALE = 5;

  const SEVERITY_ORDER = {
    error: 0,
    warning: 1,
    info: 2,
  };

  const SEVERITY_LABELS = {
    error: 'Error',
    warning: 'Warning',
    info: 'Note',
  };

  const CATEGORY_LABELS = {
    graph_validity: 'Graph validity',
    confounding: 'Confounding',
    unobserved_confounding: 'Unobserved confounding',
    unobserved_ancestor: 'Unobserved ancestor',
    open_backdoor: 'Open backdoor path',
    m_bias: 'M-bias / collider',
    stale_receipt: 'Stale receipt',
    log_domain: 'Log domain',
    provenance_citation: 'Missing citation',
    provenance: 'Provenance',
    context_vs_intervention: 'Context vs intervention',
    endogenous_intervention: 'Endogenous intervention',
    role_anomaly: 'Role anomaly',
    unobserved_node: 'Unobserved variable',
  };

  const MODE_LABELS = {
    exact: 'Exact directed paths',
    direct_intervention: 'Direct intervention',
    shapley: 'Exact Shapley root attribution',
    sequential: 'Order-dependent sequential attribution',
  };

  const REASON_LABELS = {
    no_open_backdoor_paths: 'No open backdoor paths under the current DAG.',
    backdoor_satisfied: 'Backdoor criterion satisfied by an observed adjustment set.',
    unobserved_confounding: 'Open backdoor path involves an unobserved confounder or blocker.',
    search_truncated: 'Adjustment-set search stopped at the configured complexity limit before finding a valid set.',
    no_valid_backdoor_set: 'No valid observed adjustment set blocks all backdoor paths without conditioning on descendants of treatment.',
  };

  /* -------------------------------------------------------------------------
   * 1. Escaping & Shared Formatters
   * ------------------------------------------------------------------------- */

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, function (c) {
      return {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      }[c];
    });
  }

  function sanitizeProse(s) {
    return String(s ?? '')
      .replace(/ \u2014 /g, ' -- ')
      .replace(/\u2014/g, ', ');
  }

  function formatPlainNumber(x) {
    if (x === null || x === undefined || (typeof x === 'string' && x.trim() === '')) {
      return 'N/A';
    }
    const n = Number(x);
    if (!Number.isFinite(n)) return 'N/A';
    const clean = Math.abs(n) < 0.005 ? 0 : n;
    return clean.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }

  function formatPreciseNumber(x) {
    if (x === null || x === undefined || (typeof x === 'string' && x.trim() === '')) {
      return 'N/A';
    }
    const n = Number(x);
    if (!Number.isFinite(n)) return 'N/A';
    if (n === 0) return '0';
    const abs = Math.abs(n);
    if (abs < 1e-4) {
      return n.toExponential(2);
    }
    return n.toLocaleString('en-IN', { maximumFractionDigits: 4 });
  }

  function formatAbsValue(absVal, unit) {
    const u = String(unit ?? '').trim();
    if (u.startsWith('\u20B9')) {
      const rest = u.slice(1).trim();
      return '\u20B9' + formatPlainNumber(absVal) + (rest ? ' ' + rest : '');
    }
    if (u === '%') {
      return formatPlainNumber(absVal) + '%';
    }
    if (!u || u.toLowerCase() === 'index') {
      const clean = Math.abs(absVal) < 0.005 ? 0 : absVal;
      if (Number.isInteger(clean) && Math.abs(clean) > 0 && Math.abs(clean) < 10) {
        return clean.toFixed(1);
      }
      return formatPlainNumber(clean);
    }
    return formatPlainNumber(absVal) + ' ' + u;
  }

  function formatValue(val, unit) {
    if (val === null || val === undefined || (typeof val === 'string' && val.trim() === '')) {
      return 'N/A';
    }
    const n = Number(val);
    if (!Number.isFinite(n)) return 'N/A';
    const clean = Math.abs(n) < 0.005 ? 0 : n;
    const sign = clean < 0 ? '\u2212' : '';
    return sign + formatAbsValue(Math.abs(clean), unit);
  }

  function formatDelta(delta, unit, spaced) {
    if (delta === null || delta === undefined || (typeof delta === 'string' && delta.trim() === '')) {
      return 'N/A';
    }
    const n = Number(delta);
    if (!Number.isFinite(n)) return 'N/A';
    const clean = Math.abs(n) < 0.005 ? 0 : n;
    const absStr = formatAbsValue(Math.abs(clean), unit);
    if (clean === 0) return absStr;
    const sign = clean > 0 ? '+' : '\u2212';
    return spaced ? sign + ' ' + absStr : sign + absStr;
  }

  function formatCategoryLabel(category) {
    const key = String(category ?? '').trim();
    if (Object.prototype.hasOwnProperty.call(CATEGORY_LABELS, key)) {
      return CATEGORY_LABELS[key];
    }
    if (!key) return 'Check';
    const spaced = key.replace(/[_-]+/g, ' ');
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
  }

  function buildNodeMap(model) {
    const map = new Map();
    if (model && Array.isArray(model.nodes)) {
      for (const n of model.nodes) {
        if (n && typeof n.id === 'string') map.set(n.id, n);
      }
    }
    return map;
  }

  function buildEdgeMap(model) {
    const map = new Map();
    if (model && Array.isArray(model.edges)) {
      for (const e of model.edges) {
        if (!e || typeof e !== 'object') continue;
        const id = typeof e.id === 'string' && e.id.length > 0
          ? e.id
          : (e.from && e.to ? e.from + '->' + e.to : '');
        if (id) map.set(id, e);
      }
    }
    return map;
  }

  function nodeName(nodeMap, id) {
    const n = nodeMap.get(id);
    return n && typeof n.name === 'string' && n.name.length > 0 ? n.name : String(id ?? '');
  }

  function edgeLabel(edgeMap, nodeMap, id) {
    const e = edgeMap.get(id);
    if (!e) return String(id ?? '');
    return nodeName(nodeMap, e.from) + ' \u2192 ' + nodeName(nodeMap, e.to);
  }

  function formatPathNames(ids, nodeMap, separator) {
    return (Array.isArray(ids) ? ids : [])
      .map(function (id) { return nodeName(nodeMap, id); })
      .join(separator);
  }

  function formatAdjustmentSet(ids, nodeMap) {
    if (!Array.isArray(ids) || ids.length === 0) {
      return 'Empty set (no adjustment needed)';
    }
    return '{' + ids.map(function (id) { return nodeName(nodeMap, id); }).join(', ') + '}';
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
        return [min === 0 ? 0 : min, max === 0 ? 0 : max];
      }
      return null;
    }
    if (bounds && typeof bounds === 'object' && !Array.isArray(bounds)) {
      const min = bounds.min;
      const max = bounds.max;
      if (
        typeof min === 'number' &&
        typeof max === 'number' &&
        Number.isFinite(min) &&
        Number.isFinite(max) &&
        min <= max
      ) {
        return [min === 0 ? 0 : min, max === 0 ? 0 : max];
      }
      return null;
    }
    return null;
  }

  function roundClean(x, digits) {
    const factor = Math.pow(10, digits || 6);
    const val = Math.round(x * factor) / factor;
    return val === 0 ? 0 : val;
  }

  function formatRangeText(range) {
    if (Array.isArray(range) && range.length === 2) {
      return '[' + formatPreciseNumber(range[0]) + ', ' + formatPreciseNumber(range[1]) + ']';
    }
    if (range && typeof range === 'object') {
      return '[' + formatPreciseNumber(range.min) + ', ' + formatPreciseNumber(range.max) + ']';
    }
    return 'Invalid / missing';
  }

  function summarizeSeverityCounts(diagnostics, providedSummary) {
    if (
      providedSummary &&
      Number.isFinite(providedSummary.errors) &&
      Number.isFinite(providedSummary.warnings) &&
      Number.isFinite(providedSummary.info)
    ) {
      return {
        errors: providedSummary.errors,
        warnings: providedSummary.warnings,
        info: providedSummary.info,
      };
    }
    let errors = 0;
    let warnings = 0;
    let info = 0;
    for (const d of diagnostics) {
      if (d && d.severity === 'error') errors += 1;
      else if (d && d.severity === 'warning') warnings += 1;
      else info += 1;
    }
    return { errors, warnings, info };
  }

  /* -------------------------------------------------------------------------
   * 2. Model Diagnostics Renderer
   * ------------------------------------------------------------------------- */

  function renderDiagnosticsPanel(reviewResult, model, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const compact = Boolean(opts.compact);
    const filterSeverity = opts.filterSeverity || 'all';
    const maxItems =
      Number.isInteger(opts.maxItems) && opts.maxItems > 0
        ? opts.maxItems
        : null;

    if (!reviewResult || !Array.isArray(reviewResult.diagnostics)) {
      return (
        '<section class="diag-panel' + (compact ? ' diag-compact' : '') + '" aria-label="Model diagnostics">' +
          '<header class="diag-header">' +
            '<span class="diag-source-badge">Rules-based structural review</span>' +
          '</header>' +
          '<p class="diag-empty">No diagnostic report available.</p>' +
        '</section>'
      );
    }

    const nMap = buildNodeMap(model);
    const eMap = buildEdgeMap(model);
    const allDiagnostics = reviewResult.diagnostics.slice();
    const counts = summarizeSeverityCounts(allDiagnostics, reviewResult.summary);

    const sorted = allDiagnostics.sort(function (a, b) {
      const sa = Object.prototype.hasOwnProperty.call(SEVERITY_ORDER, a.severity) ? SEVERITY_ORDER[a.severity] : 3;
      const sb = Object.prototype.hasOwnProperty.call(SEVERITY_ORDER, b.severity) ? SEVERITY_ORDER[b.severity] : 3;
      if (sa !== sb) return sa - sb;
      const ca = String(a.category || '');
      const cb = String(b.category || '');
      if (ca !== cb) return ca < cb ? -1 : 1;
      const ta = String(a.title || '');
      const tb = String(b.title || '');
      return ta < tb ? -1 : (ta > tb ? 1 : 0);
    });

    const filtered = sorted.filter(function (d) {
      if (filterSeverity === 'issues') {
        return d.severity === 'error' || d.severity === 'warning';
      }
      if (filterSeverity === 'info') {
        return d.severity !== 'error' && d.severity !== 'warning';
      }
      return true;
    });

    const shown = maxItems !== null ? filtered.slice(0, maxItems) : filtered;
    const truncatedCount = filtered.length - shown.length;

    const disclaimer = reviewResult.disclaimer
      ? sanitizeProse(reviewResult.disclaimer)
      : 'Rules-based graph checks inspect DAG structure and metadata only. They do not prove empirical causal identification.';

    let rowsHtml = '';
    if (shown.length === 0) {
      const emptyMsg =
        filterSeverity === 'issues'
          ? 'No errors or warnings matched the active filter.'
          : filterSeverity === 'info'
            ? 'No informational notes matched the active filter.'
            : 'No diagnostics reported for this scope.';
      rowsHtml = '<p class="diag-empty">' + esc(emptyMsg) + '</p>';
    } else {
      rowsHtml = '<ul class="diag-list">' + shown.map(function (d) {
        const sev = d.severity === 'error' || d.severity === 'warning' ? d.severity : 'info';
        const sevLabel = SEVERITY_LABELS[sev];
        const catLabel = formatCategoryLabel(d.category);
        const title = sanitizeProse(d.title || '');
        const detail = sanitizeProse(d.detail || '');

        let actionHtml = '';
        if (d.subject && (d.subject.type === 'node' || d.subject.type === 'edge') && d.subject.id) {
          const subjectLabel = d.subject.type === 'node'
            ? nodeName(nMap, d.subject.id)
            : edgeLabel(eMap, nMap, d.subject.id);
          actionHtml =
            '<div class="diag-row-actions">' +
              '<button type="button" class="ghost-button compact-button" ' +
                'data-diag-kind="' + esc(d.subject.type) + '" ' +
                'data-diag-id="' + esc(d.subject.id) + '">' +
                'Inspect ' + esc(subjectLabel) +
              '</button>' +
            '</div>';
        }

        return (
          '<li class="diag-row diag-sev-' + esc(sev) + '">' +
            '<div class="diag-row-head">' +
              '<div class="diag-row-meta">' +
                '<span class="diag-badge diag-badge-' + esc(sev) + '">' + esc(sevLabel) + '</span>' +
                '<span class="diag-category">' + esc(catLabel) + '</span>' +
              '</div>' +
              actionHtml +
            '</div>' +
            '<div class="diag-row-title">' + esc(title) + '</div>' +
            '<p class="diag-row-detail">' + esc(detail) + '</p>' +
          '</li>'
        );
      }).join('') + '</ul>';
    }

    const truncationHtml = truncatedCount > 0
      ? '<p class="diag-truncated mono">Showing ' + shown.length + ' of ' + filtered.length + ' diagnostics.</p>'
      : '';

    return (
      '<section class="diag-panel' + (compact ? ' diag-compact' : '') + '" aria-label="Model diagnostics">' +
        '<header class="diag-header">' +
          '<span class="diag-source-badge">Rules-based structural review</span>' +
          '<div class="diag-summary" aria-label="Diagnostic summary">' +
            '<span class="diag-count diag-count-error"><span class="mono">' + counts.errors + '</span> Errors</span>' +
            '<span class="diag-count diag-count-warning"><span class="mono">' + counts.warnings + '</span> Warnings</span>' +
            '<span class="diag-count diag-count-info"><span class="mono">' + counts.info + '</span> Notes</span>' +
          '</div>' +
        '</header>' +
        rowsHtml +
        truncationHtml +
        '<p class="diag-disclaimer">' + esc(disclaimer) + '</p>' +
      '</section>'
    );
  }

  /* -------------------------------------------------------------------------
   * 3. Backdoor & Adjustment-Set Analysis
   * ------------------------------------------------------------------------- */

  function analyzeBackdoorView(model, treatmentId, outcomeId, customAdjustmentIds) {
    if (!Graph) {
      return {
        ok: false,
        errorCode: 'missing_module',
        message: 'CausalGraph module is not available.',
        treatmentId: treatmentId || '',
        outcomeId: outcomeId || '',
        disclaimer: IDENTIFICATION_DISCLAIMER,
      };
    }

    const nMap = buildNodeMap(model);
    if (!model || !Array.isArray(model.nodes) || !Array.isArray(model.edges)) {
      return {
        ok: false,
        errorCode: 'invalid_model',
        message: 'Model data is missing or invalid.',
        treatmentId: treatmentId || '',
        outcomeId: outcomeId || '',
        disclaimer: IDENTIFICATION_DISCLAIMER,
      };
    }

    if (!treatmentId || !outcomeId || !nMap.has(treatmentId) || !nMap.has(outcomeId)) {
      return {
        ok: false,
        errorCode: 'missing_nodes',
        message: 'Select both a valid treatment variable and a valid outcome variable to run backdoor analysis.',
        treatmentId: treatmentId || '',
        outcomeId: outcomeId || '',
        disclaimer: IDENTIFICATION_DISCLAIMER,
      };
    }

    if (treatmentId === outcomeId) {
      const sameName = nodeName(nMap, treatmentId);
      return {
        ok: false,
        errorCode: 'same_node',
        message: 'Treatment and outcome must be distinct variables (both are set to "' + sameName + '").',
        treatmentId,
        outcomeId,
        treatmentName: sameName,
        outcomeName: sameName,
        disclaimer: IDENTIFICATION_DISCLAIMER,
      };
    }

    let analysis;
    let dirRes;
    try {
      analysis = Graph.analyzeBackdoor(model, treatmentId, outcomeId);
      dirRes = Graph.directedPaths(model, treatmentId, outcomeId);
    } catch (err) {
      return {
        ok: false,
        errorCode: 'invalid_graph',
        message: sanitizeProse(err && err.message ? err.message : String(err)),
        treatmentId,
        outcomeId,
        treatmentName: nodeName(nMap, treatmentId),
        outcomeName: nodeName(nMap, outcomeId),
        disclaimer: IDENTIFICATION_DISCLAIMER,
      };
    }

    let customIds = null;
    let customResult = null;
    let customDSeparated = null;
    const customUnknownIds = [];

    if (Array.isArray(customAdjustmentIds)) {
      const seen = new Set();
      customIds = [];
      for (const rawId of customAdjustmentIds) {
        if (typeof rawId !== 'string' || rawId.length === 0) continue;
        if (seen.has(rawId)) continue;
        seen.add(rawId);
        if (!nMap.has(rawId)) {
          customUnknownIds.push(rawId);
        } else {
          customIds.push(rawId);
        }
      }
      try {
        customResult = Graph.isValidAdjustmentSet(model, treatmentId, outcomeId, customIds);
        customDSeparated = Graph.isDSeparated(model, treatmentId, outcomeId, customIds);
        if (customUnknownIds.length > 0) {
          customResult = Object.assign({}, customResult, {
            valid: false,
            reasons: customResult.reasons.concat([{
              code: 'unknown_nodes',
              message: 'Adjustment set contains unknown variable(s): ' + customUnknownIds.join(', '),
              nodes: customUnknownIds,
            }]),
          });
        }
      } catch (err) {
        customResult = {
          valid: false,
          reasons: [{
            code: 'evaluation_error',
            message: sanitizeProse(err && err.message ? err.message : String(err)),
          }],
          includesTreatmentOrOutcome: false,
          includesDescendantOfTreatment: false,
          mediatorBiasNodes: [],
          usesUnobserved: [],
          openedColliderPaths: [],
          unblockedBackdoorPaths: [],
        };
      }
    }

    const baseDisclaimer = analysis.disclaimer ? sanitizeProse(analysis.disclaimer) : '';
    const disclaimer = baseDisclaimer
      ? baseDisclaimer + ' Valid graphical adjustment does not guarantee data availability, positivity, or empirical identification.'
      : IDENTIFICATION_DISCLAIMER;

    return {
      ok: true,
      treatmentId,
      outcomeId,
      treatmentName: nodeName(nMap, treatmentId),
      outcomeName: nodeName(nMap, outcomeId),
      hasDirectedPath: dirRes.paths.length > 0,
      directedPathsCount: dirRes.paths.length,
      directedPathsTruncated: Boolean(dirRes.truncated),
      analysis,
      customAdjustmentIds: customIds,
      customResult,
      customDSeparated,
      customUnknownIds,
      disclaimer,
    };
  }

  function renderNodeTagList(ids, nMap, cls) {
    if (!Array.isArray(ids) || ids.length === 0) {
      return '<span class="bd-none">None</span>';
    }
    return '<ul class="bd-tags">' + ids.map(function (id) {
      return '<li class="bd-tag' + (cls ? ' ' + cls : '') + '">' + esc(nodeName(nMap, id)) + '</li>';
    }).join('') + '</ul>';
  }

  function renderBackdoorPanel(model, treatmentId, outcomeId, customAdjustmentIds) {
    const view = analyzeBackdoorView(model, treatmentId, outcomeId, customAdjustmentIds);
    const nMap = buildNodeMap(model);

    if (!view.ok) {
      return (
        '<section class="bd-panel" aria-label="Backdoor adjustment analysis">' +
          '<header class="bd-header">' +
            '<span class="bd-badge bd-badge-neutral">Structural DAG check</span>' +
          '</header>' +
          '<p class="bd-empty">' + esc(sanitizeProse(view.message)) + '</p>' +
          '<p class="bd-disclaimer">' + esc(view.disclaimer) + '</p>' +
        '</section>'
      );
    }

    const a = view.analysis;
    const statusCls = a.identifiable ? 'bd-badge-ok' : 'bd-badge-warn';
    const statusLabel = a.identifiable ? 'Identifiable (structural)' : 'Not backdoor-identifiable';
    const reasonText = REASON_LABELS[a.reason] || String(a.reason || '');

    const notices = [];
    if (!view.hasDirectedPath) {
      notices.push(
        '<div class="bd-notice bd-notice-info" role="note">' +
          'No directed causal path exists from <strong>' + esc(view.treatmentName) + '</strong> to <strong>' + esc(view.outcomeName) + '</strong> in the current DAG.' +
        '</div>'
      );
    }
    if (a.searchTruncated) {
      notices.push(
        '<div class="bd-notice bd-notice-warn" role="note">' +
          'Adjustment-set search hit the complexity limit and used a bounded heuristic; additional minimal sets may exist.' +
        '</div>'
      );
    }
    if (a.pathsTruncated || view.directedPathsTruncated) {
      notices.push(
        '<div class="bd-notice bd-notice-warn" role="note">' +
          'Path enumeration reached the configured path limit; not all paths are listed below.' +
        '</div>'
      );
    }

    let setsHtml = '';
    if (Array.isArray(a.minimalAdjustmentSets) && a.minimalAdjustmentSets.length > 0) {
      setsHtml = '<ul class="bd-set-list">' + a.minimalAdjustmentSets.map(function (setIds) {
        return '<li class="bd-set-item mono">' + esc(formatAdjustmentSet(setIds, nMap)) + '</li>';
      }).join('') + '</ul>';
    } else {
      setsHtml = '<p class="bd-empty">' + esc(reasonText || 'No valid observed adjustment set found.') + '</p>';
    }

    const pathsToRender = a.identifiable ? a.openBackdoorPaths : a.unblockedBackdoorPaths;
    const pathsHeading = a.identifiable ? 'Open backdoor paths (unadjusted)' : 'Unblocked backdoor paths';
    let pathsHtml = '<span class="bd-none">None</span>';
    if (Array.isArray(pathsToRender) && pathsToRender.length > 0) {
      pathsHtml = '<ul class="bd-path-list">' + pathsToRender.map(function (pathIds) {
        return '<li class="bd-path-item mono">' + esc(formatPathNames(pathIds, nMap, ' -- ')) + '</li>';
      }).join('') + '</ul>';
    }

    let mBiasHtml = '';
    if (Array.isArray(a.mBiasWarnings) && a.mBiasWarnings.length > 0) {
      mBiasHtml =
        '<div class="bd-group bd-group-mbias">' +
          '<h3>M-bias / collider warnings</h3>' +
          '<ul class="bd-warning-list">' + a.mBiasWarnings.map(function (w) {
            const colName = nodeName(nMap, w.collider);
            const pathLabel = formatPathNames(w.path, nMap, ' -- ');
            return (
              '<li class="bd-warning-item">' +
                '<strong>Do not adjust for ' + esc(colName) + '</strong>' +
                (w.observed === false ? ' (unobserved)' : '') +
                '<div class="bd-path-item mono">' + esc(pathLabel) + '</div>' +
                '<p>' + esc(sanitizeProse(w.message)) + '</p>' +
              '</li>'
            );
          }).join('') + '</ul>' +
        '</div>';
    }

    const mediatorNote = Array.isArray(a.mediators) && a.mediators.length > 0
      ? '<p class="bd-note-warn">Do not adjust for mediators when estimating the total effect of ' + esc(view.treatmentName) + ' on ' + esc(view.outcomeName) + '.</p>'
      : '';

    let unobservedSection = '';
    if (Array.isArray(a.unobservedNodes) && a.unobservedNodes.length > 0) {
      unobservedSection =
        '<div class="bd-group">' +
          '<h3>Unobserved variables in graph</h3>' +
          renderNodeTagList(a.unobservedNodes, nMap, 'bd-tag-unobserved') +
        '</div>';
    }

    let customHtml = '';
    if (view.customResult !== null) {
      const cr = view.customResult;
      const customLabel = formatAdjustmentSet(view.customAdjustmentIds, nMap);
      const customBadgeCls = cr.valid ? 'bd-badge-ok' : 'bd-badge-error';
      const customBadgeText = cr.valid ? 'Valid adjustment set' : 'Invalid adjustment set';

      let reasonsHtml = '';
      if (Array.isArray(cr.reasons) && cr.reasons.length > 0) {
        reasonsHtml = '<ul class="bd-reason-list">' + cr.reasons.map(function (r) {
          const affected = Array.isArray(r.nodes) && r.nodes.length > 0
            ? ' (' + r.nodes.map(function (id) { return nodeName(nMap, id); }).join(', ') + ')'
            : '';
          return '<li class="bd-reason-item">' + esc(sanitizeProse(r.message)) + esc(affected) + '</li>';
        }).join('') + '</ul>';
      } else if (cr.valid) {
        reasonsHtml = '<p class="bd-note-ok">Blocks all backdoor paths without conditioning on treatment descendants or unobserved variables.</p>';
      }

      let dsepHtml = '';
      if (typeof view.customDSeparated === 'boolean') {
        const dsepNote = view.customDSeparated
          ? 'd-separated in the full DAG.'
          : 'Not d-separated in the full DAG' + (view.hasDirectedPath ? ' (expected when an unblocked directed causal path exists).' : '.');
        dsepHtml =
          '<p class="bd-dsep"><strong>Full-DAG d-separation:</strong> ' + esc(dsepNote) + '</p>';
      }

      customHtml =
        '<div class="bd-custom" aria-label="Custom adjustment set check">' +
          '<div class="bd-custom-header">' +
            '<h3>Custom adjustment set: <span class="mono">' + esc(customLabel) + '</span></h3>' +
            '<span class="bd-badge ' + customBadgeCls + '">' + esc(customBadgeText) + '</span>' +
          '</div>' +
          reasonsHtml +
          dsepHtml +
        '</div>';
    }

    return (
      '<section class="bd-panel" aria-label="Backdoor adjustment analysis">' +
        '<header class="bd-header">' +
          '<div class="bd-pair">' +
            '<strong>' + esc(view.treatmentName) + '</strong> \u2192 <strong>' + esc(view.outcomeName) + '</strong>' +
          '</div>' +
          '<span class="bd-badge ' + statusCls + '">' + esc(statusLabel) + '</span>' +
        '</header>' +
        '<p class="bd-reason">' + esc(reasonText) + '</p>' +
        notices.join('') +
        '<div class="bd-group">' +
          '<h3>Minimal adjustment sets</h3>' +
          setsHtml +
        '</div>' +
        '<div class="bd-grid">' +
          '<div class="bd-group">' +
            '<h3>Confounders</h3>' +
            renderNodeTagList(a.confounders, nMap, '') +
          '</div>' +
          '<div class="bd-group">' +
            '<h3>Unobserved confounders</h3>' +
            renderNodeTagList(a.unobservedConfounders, nMap, 'bd-tag-warn') +
          '</div>' +
          '<div class="bd-group">' +
            '<h3>Mediators</h3>' +
            renderNodeTagList(a.mediators, nMap, '') +
            mediatorNote +
          '</div>' +
          '<div class="bd-group">' +
            '<h3>Colliders</h3>' +
            renderNodeTagList(a.colliders, nMap, '') +
          '</div>' +
        '</div>' +
        unobservedSection +
        '<div class="bd-group">' +
          '<h3>' + esc(pathsHeading) + '</h3>' +
          pathsHtml +
        '</div>' +
        mBiasHtml +
        customHtml +
        '<p class="bd-disclaimer">' + esc(view.disclaimer) + '</p>' +
      '</section>'
    );
  }

  /* -------------------------------------------------------------------------
   * 4. Attribution Waterfall Renderer
   * ------------------------------------------------------------------------- */

  function renderAttributionWaterfall(detail, conflict, model, targetId, scenarioName) {
    if (!detail || !detail.pathsByTarget || !Object.prototype.hasOwnProperty.call(detail.pathsByTarget, targetId)) {
      return (
        '<section class="wf-panel" aria-label="Contribution breakdown">' +
          '<p class="wf-empty">No attribution breakdown available for the selected target variable.</p>' +
        '</section>'
      );
    }

    const nMap = buildNodeMap(model);
    const info = detail.pathsByTarget[targetId];
    const metaNode = detail.meta && detail.meta.nodes && detail.meta.nodes[targetId]
      ? detail.meta.nodes[targetId]
      : null;
    const targetName = (metaNode && metaNode.name) || nodeName(nMap, targetId);
    const unit = (metaNode && metaNode.unit) || (nMap.get(targetId) && nMap.get(targetId).unit) || '';
    const baseVal = detail.baseValues ? detail.baseValues[targetId] : null;
    const scenVal = detail.values ? detail.values[targetId] : null;
    const totalDelta = Number.isFinite(info.totalDelta) ? info.totalDelta : 0;
    const modeLabel = MODE_LABELS[info.decompositionMode] || String(info.decompositionMode || 'Attribution');
    const scenarioLabel = scenarioName ? String(scenarioName) : 'Selected scenario';

    const rows = [];
    const usePaths = Array.isArray(info.paths) && info.paths.length > 0;
    if (usePaths) {
      for (const p of info.paths) {
        const readablePath = formatPathNames(p.nodeIds, nMap, ' \u2192 ');
        const tag = p.isMergedLogBundle
          ? 'Merged nonlinear bundle'
          : (p.isDirectIntervention
            ? (p.overrideKind === 'context_condition' ? 'Context condition' : 'Direct intervention')
            : '');
        rows.push({
          label: readablePath || String(p.pathId || ''),
          tag,
          value: Number.isFinite(p.contribution) ? p.contribution : 0,
          formula: sanitizeProse(p.formula || ''),
        });
      }
    } else if (info.rootContributions && typeof info.rootContributions === 'object') {
      const rootEntries = Object.entries(info.rootContributions)
        .filter(function (entry) { return Number.isFinite(entry[1]); })
        .sort(function (a, b) {
          const diff = Math.abs(b[1]) - Math.abs(a[1]);
          if (diff !== 0) return diff;
          return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0);
        });

      const hasNonZeroRoot = rootEntries.some(function (entry) { return Math.abs(entry[1]) > 0; });
      if (hasNonZeroRoot || Math.abs(totalDelta) > 0) {
        for (const entry of rootEntries) {
          const rId = entry[0];
          const rVal = entry[1];
          const rName = nodeName(nMap, rId);
          const tag = info.decompositionMode === 'shapley'
            ? 'Shapley root'
            : (info.decompositionMode === 'sequential' ? 'Sequential root' : 'Root');
          rows.push({
            label: rName + ' \u2192 ' + targetName,
            tag,
            value: rVal,
            formula: info.decompositionMode + ' attribution of ' + rId + ' = ' +
              (rVal > 0 ? '+' : (rVal < 0 ? '\u2212' : '')) + formatPreciseNumber(Math.abs(rVal)),
          });
        }
      }
    }

    const reconHtml = info.exactSum
      ? '<span class="wf-recon wf-recon-ok">Exact sum verified</span>'
      : '<span class="wf-recon wf-recon-warn">Residual: <span class="mono">' + esc(formatPreciseNumber(info.residual)) + '</span></span>';

    let bodyHtml = '';
    if (rows.length === 0 && Math.abs(totalDelta) < 1e-10) {
      bodyHtml =
        '<p class="wf-empty">' +
          'Reference baseline has no active overrides; select a comparison scenario or adjust an intervention to inspect path contributions.' +
        '</p>';
    } else if (rows.length === 0) {
      bodyHtml =
        '<p class="wf-empty">' +
          esc(sanitizeProse(info.disclosure || 'No decomposable contributions are available for this variable.')) +
        '</p>';
    } else {
      const maxAbs = Math.max(
        rows.reduce(function (m, r) { return Math.max(m, Math.abs(r.value)); }, 0),
        Math.abs(totalDelta),
        1e-12
      );

      bodyHtml =
        '<ul class="wf-rows">' + rows.map(function (r) {
          const pct = Math.max(0, Math.min(100, (Math.abs(r.value) / maxAbs) * 100));
          const barCls = r.value > 0 ? 'wf-bar-pos' : (r.value < 0 ? 'wf-bar-neg' : 'wf-bar-zero');
          const valCls = r.value > 0 ? 'wf-val-pos' : (r.value < 0 ? 'wf-val-neg' : 'wf-val-zero');
          return (
            '<li class="wf-row">' +
              '<div class="wf-row-top">' +
                '<div class="wf-row-label">' +
                  esc(r.label) +
                  (r.tag ? ' <span class="wf-tag">' + esc(r.tag) + '</span>' : '') +
                '</div>' +
                '<div class="wf-row-value mono ' + valCls + '">' + esc(formatDelta(r.value, unit)) + '</div>' +
              '</div>' +
              '<div class="wf-bar-track" aria-hidden="true">' +
                '<div class="wf-bar ' + barCls + '" style="width:' + pct.toFixed(2) + '%;"></div>' +
              '</div>' +
              (r.formula ? '<div class="wf-row-formula mono">' + esc(r.formula) + '</div>' : '') +
            '</li>'
          );
        }).join('') + '</ul>' +
        '<div class="wf-total">' +
          '<span class="wf-total-label">Total change</span>' +
          '<span class="wf-total-value mono ' + (totalDelta > 0 ? 'wf-val-pos' : (totalDelta < 0 ? 'wf-val-neg' : '')) + '">' +
            esc(formatDelta(totalDelta, unit)) +
          '</span>' +
        '</div>';
    }

    let conflictHtml = '';
    if (conflict && conflict.oppositeSigns) {
      conflictHtml =
        '<div class="wf-conflict" role="note">' +
          '<div class="wf-conflict-title">Opposite-sign effect detected</div>' +
          '<p class="wf-conflict-summary">' + esc(sanitizeProse(conflict.summary || '')) + '</p>' +
          (conflict.qualification
            ? '<p class="wf-conflict-qual">' + esc(sanitizeProse(conflict.qualification)) + '</p>'
            : '') +
        '</div>';
    }

    return (
      '<section class="wf-panel" aria-label="Contribution waterfall">' +
        '<header class="wf-header">' +
          '<div class="wf-heading">' +
            '<h3>' + esc(targetName) + '</h3>' +
            '<span class="wf-scenario">' + esc(scenarioLabel) + '</span>' +
          '</div>' +
          '<div class="wf-totals-summary">' +
            '<span class="wf-baseline mono">' + esc(formatValue(baseVal, unit)) + ' \u2192 ' + esc(formatValue(scenVal, unit)) + '</span>' +
            '<span class="wf-delta mono ' + (totalDelta > 0 ? 'wf-val-pos' : (totalDelta < 0 ? 'wf-val-neg' : '')) + '">' +
              esc(formatDelta(totalDelta, unit)) +
            '</span>' +
          '</div>' +
        '</header>' +
        '<div class="wf-meta">' +
          '<span class="wf-mode-badge">' + esc(modeLabel) + '</span>' +
          reconHtml +
        '</div>' +
        (info.disclosure
          ? '<p class="wf-disclosure">' + esc(sanitizeProse(info.disclosure)) + '</p>'
          : '') +
        bodyHtml +
        conflictHtml +
      '</section>'
    );
  }

  /* -------------------------------------------------------------------------
   * 5. Sensitivity Target Builders & Tornado Panel Renderer
   * ------------------------------------------------------------------------- */

  function buildDefaultSensitivityTargets(model) {
    const targets = [];
    if (!model || typeof model !== 'object') return targets;

    if (Array.isArray(model.edges)) {
      for (const e of model.edges) {
        if (!e || typeof e.id !== 'string' || !e.id) continue;
        const coefRange = normalizeBounds(e.bounds);
        if (coefRange) {
          targets.push({ kind: 'edge_coefficient', id: e.id, range: coefRange });
        }
        if (e.transform === 'log') {
          const scaleRange = normalizeBounds(e.scaleBounds);
          if (scaleRange) {
            targets.push({ kind: 'edge_scale', id: e.id, range: scaleRange });
          }
        }
      }
    }

    if (Array.isArray(model.nodes)) {
      for (const n of model.nodes) {
        if (!n || typeof n.id !== 'string' || !n.id) continue;
        const nodeRange = normalizeBounds(n.bounds);
        if (nodeRange) {
          targets.push({ kind: 'node_base', id: n.id, range: nodeRange });
        }
      }
    }

    return targets;
  }

  function buildIllustrativeSensitivityTargets(model) {
    const targets = [];
    if (model && Array.isArray(model.edges)) {
      for (const e of model.edges) {
        if (!e || typeof e.id !== 'string' || !e.id) continue;
        if (typeof e.coefficient === 'number' && Number.isFinite(e.coefficient) && e.coefficient !== 0) {
          const a = e.coefficient * 0.75;
          const b = e.coefficient * 1.25;
          const min = roundClean(Math.min(a, b), 6);
          const max = roundClean(Math.max(a, b), 6);
          targets.push({ kind: 'edge_coefficient', id: e.id, range: [min, max] });
        }
        if (e.transform === 'log') {
          const rawScale = e.scale === undefined || e.scale === null ? DEFAULT_LEGACY_LOG_SCALE : e.scale;
          if (typeof rawScale === 'number' && Number.isFinite(rawScale) && rawScale > 0) {
            const minScale = roundClean(rawScale * 0.75, 6);
            const maxScale = roundClean(rawScale * 1.25, 6);
            if (minScale > 0 && minScale <= maxScale) {
              targets.push({ kind: 'edge_scale', id: e.id, range: [minScale, maxScale] });
            }
          }
        }
      }
    }

    return {
      targets,
      isIllustrative: true,
      disclosure: ILLUSTRATIVE_DISCLOSURE,
    };
  }

  function renderSensitivityPanel(sensResult, model, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const stale = Boolean(opts.stale);
    const sourceLabel = opts.sourceLabel ? String(opts.sourceLabel) : '';
    const scenarioName = opts.scenarioName ? String(opts.scenarioName) : '';
    const hasModelBounds = Boolean(opts.hasModelBounds);
    const labelText = (sensResult && sensResult.label)
      ? sanitizeProse(sensResult.label)
      : SENSITIVITY_LABEL;

    if (!sensResult) {
      const boundsHint = hasModelBounds
        ? 'Run sensitivity analysis on demand using your saved model bounds.'
        : 'No finite parameter bounds are saved on this model. Define bounds in the Inspector or explicitly choose illustrative \u00B125% ranges to run an exploratory sweep.';
      return (
        '<section class="sens-panel" aria-label="Sensitivity analysis">' +
          '<header class="sens-header">' +
            '<p class="sens-label">' + esc(labelText) + '</p>' +
          '</header>' +
          '<p class="sens-empty">' + esc(boundsHint) + '</p>' +
        '</section>'
      );
    }

    const nMap = buildNodeMap(model);
    const unit = sensResult.targetUnit || (nMap.get(sensResult.targetId) && nMap.get(sensResult.targetId).unit) || '';
    const targetName = sensResult.targetName || nodeName(nMap, sensResult.targetId);
    const isDeltaMode = sensResult.mode === 'delta_from_reference';
    const formatOut = function (v) {
      return isDeltaMode ? formatDelta(v, unit) : formatValue(v, unit);
    };
    const baseline = Number.isFinite(sensResult.baselineOutput) ? sensResult.baselineOutput : 0;
    const modeText = isDeltaMode ? 'Delta from reference' : 'Absolute value';

    const entries = Array.isArray(sensResult.entries) ? sensResult.entries : [];
    const validEntries = entries.filter(function (e) { return e && e.valid === true; });
    const invalidEntries = entries.filter(function (e) { return e && e.valid === false; });

    const staleBanner = stale
      ? '<div class="sens-stale-banner" role="alert">Inputs changed since this sensitivity sweep ran. Re-run to update.</div>'
      : '';

    const paramsItems = [
      '<span>Target: <strong>' + esc(targetName) + '</strong></span>',
    ];
    if (scenarioName) {
      paramsItems.push('<span>Scenario: <strong>' + esc(scenarioName) + '</strong></span>');
    }
    paramsItems.push('<span>Mode: <strong>' + esc(modeText) + '</strong></span>');
    paramsItems.push('<span>Steps: <strong class="mono">' + esc(sensResult.steps) + '</strong></span>');
    paramsItems.push('<span>Baseline: <strong class="mono">' + esc(formatOut(baseline)) + '</strong></span>');
    if (sourceLabel) {
      paramsItems.push('<span>Source: <strong>' + esc(sourceLabel) + '</strong></span>');
    }

    let validHtml = '';
    if (validEntries.length === 0) {
      validHtml = '<p class="sens-empty">No valid parameter sweeps produced output.</p>';
    } else {
      let domainMin = baseline;
      let domainMax = baseline;
      for (const e of validEntries) {
        if (Number.isFinite(e.low)) domainMin = Math.min(domainMin, e.low);
        if (Number.isFinite(e.high)) domainMax = Math.max(domainMax, e.high);
      }
      const span = domainMax - domainMin;
      const toPct = function (val) {
        if (span <= 0) return 50;
        return Math.max(0, Math.min(100, ((val - domainMin) / span) * 100));
      };
      const basePct = toPct(baseline);

      validHtml =
        '<div class="sens-table-wrap' + (stale ? ' sens-stale' : '') + '">' +
          '<div class="sens-rows" role="list" aria-label="Ranked parameter sensitivity">' +
            validEntries.map(function (e) {
              const leftPct = toPct(e.low);
              const rightPct = toPct(e.high);
              const widthPct = Math.max(0, rightPct - leftPct);
              const flipBadge = e.crossesZero
                ? ' <span class="sens-badge-flip">Sign flip</span>'
                : '';
              const rangeStr = formatRangeText(e.range);
              return (
                '<div class="sens-row" role="listitem">' +
                  '<div class="sens-row-head">' +
                    '<div class="sens-param">' +
                      '<span class="sens-param-name">' + esc(sanitizeProse(e.name)) + '</span>' +
                      flipBadge +
                      '<span class="sens-param-range mono">' + esc(rangeStr) + '</span>' +
                    '</div>' +
                    '<div class="sens-metrics mono">' +
                      '<span>Low ' + esc(formatOut(e.low)) + '</span>' +
                      '<span>High ' + esc(formatOut(e.high)) + '</span>' +
                      '<span>Swing ' + esc(formatValue(e.swing, unit)) + '</span>' +
                    '</div>' +
                  '</div>' +
                  '<div class="sens-track" aria-hidden="true">' +
                    '<div class="sens-bar' + (e.crossesZero ? ' sens-bar-flip' : '') + '" style="left:' + leftPct.toFixed(2) + '%;width:' + widthPct.toFixed(2) + '%;"></div>' +
                    '<div class="sens-baseline-mark" style="left:' + basePct.toFixed(2) + '%;"></div>' +
                  '</div>' +
                '</div>'
              );
            }).join('') +
          '</div>' +
        '</div>';
    }

    let invalidHtml = '';
    if (invalidEntries.length > 0) {
      invalidHtml =
        '<section class="sens-invalid-section" aria-label="Invalid sensitivity entries">' +
          '<h3>Invalid parameter ranges (' + invalidEntries.length + ')</h3>' +
          '<ul class="sens-invalid-list">' +
            invalidEntries.map(function (e) {
              return (
                '<li class="sens-invalid-row">' +
                  '<div class="sens-invalid-head">' +
                    '<strong>' + esc(sanitizeProse(e.name || e.id)) + '</strong> ' +
                    '<span class="sens-param-range mono">Range ' + esc(formatRangeText(e.range)) + '</span>' +
                  '</div>' +
                  '<p class="sens-invalid-error">' + esc(sanitizeProse(e.error || 'Evaluation failed for this range.')) + '</p>' +
                '</li>'
              );
            }).join('') +
          '</ul>' +
        '</section>';
    }

    return (
      '<section class="sens-panel" aria-label="Sensitivity analysis">' +
        '<header class="sens-header">' +
          '<p class="sens-label">' + esc(labelText) + '</p>' +
          '<div class="sens-params">' + paramsItems.join('') + '</div>' +
        '</header>' +
        staleBanner +
        validHtml +
        invalidHtml +
      '</section>'
    );
  }

  const api = {
    SENSITIVITY_LABEL,
    ILLUSTRATIVE_DISCLOSURE,
    esc,
    formatValue,
    formatDelta,
    renderDiagnosticsPanel,
    analyzeBackdoorView,
    renderBackdoorPanel,
    renderAttributionWaterfall,
    buildDefaultSensitivityTargets,
    buildIllustrativeSensitivityTargets,
    renderSensitivityPanel,
  };

  if (isNode) module.exports = api;
  else root.CausalAnalyticsUI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
