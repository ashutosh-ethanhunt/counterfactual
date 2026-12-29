/* Pure XSS-safe HTML rendering helpers for Phases 2B (Empirical Inference),
 * 4A (Decision Optimizer), and 4B (Experiment Design & Analysis) in Counterfactual.
 * Zero-dependency UMD module (browser global: CausalDecisionUI, Node: module.exports).
 *
 * Design & privacy invariants:
 *   - Every user, dataset, model, and diagnostic string is HTML-escaped via esc().
 *   - Zero em dashes (\u2014) in rendered prose; sanitizeProse() normalizes incoming text.
 *   - Flat semantic markup: zero inline gradients, zero inline box-shadow, zero thick
 *     side borders, zero animated counters.
 *   - Raw dataset rows and raw unit identifiers are NEVER rendered into profile,
 *     empirical receipt, or experiment analysis views (only aggregated counts/summaries;
 *     bounded 12-row preview is used strictly in renderSyntheticAssignmentPreview).
 *   - Explicit textual evidence-type badges remain legible without color alone.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;

  const STRUCTURAL_CAVEAT =
    'Conditional structural recommendation over the tested discrete grid under assumed equations. ' +
    'Not an empirical optimal policy and not a global optimum outside the searched grid.';

  const SYNTHETIC_PREVIEW_NOTE =
    'Local deterministic synthetic assignment preview for planning only. ' +
    'Never assigns live users or rerandomizes uploaded observations.';

  const SECONDARY_OUTCOME_DISCLOSURE =
    'Exploratory secondary outcome without multiple-testing adjustment; do not use for confirmatory decisions.';

  const PRIVACY_BADGE_TEXT = 'In-memory only (not persisted)';

  const EVIDENCE_BADGES = Object.freeze({
    STRUCTURAL: 'Structural model (conditional)',
    UNIDENTIFIED: 'Unidentified association (non-causal)',
    EMPIRICAL: 'Empirical causal estimate (conditional)',
    EXPERIMENT_ITT: 'Randomized experiment (ITT)',
    BLOCKED: 'Causal label blocked',
    SYNTHETIC_DEMO: 'Synthetic demo dataset',
    EXPERIMENT_PLAN: 'Fixed-horizon experiment plan (normal approx)'
  });

  const STALE_REASON_LABELS = Object.freeze({
    missing_or_invalid_receipt: 'receipt missing or invalid',
    dataset_changed: 'dataset changed',
    graph_structure_changed: 'causal graph structure changed',
    version_changed: 'estimator version changed',
    estimand_changed: 'estimand changed',
    strategy_changed: 'identification strategy changed',
    se_type_changed: 'standard error estimator changed',
    adjustment_set_changed: 'adjustment set changed',
    design_evidence_changed: 'randomization design evidence changed',
    units_changed: 'variable units changed',
    mapping_or_config_changed: 'column mapping or configuration changed',
    config_fingerprint_changed: 'estimation configuration changed'
  });

  const EXCLUSION_REASON_LABELS = Object.freeze({
    missing_unit_id: 'Missing unit ID',
    missing_treatment: 'Missing treatment',
    unmapped_treatment_value: 'Unmapped treatment value',
    missing_or_invalid_outcome: 'Missing or invalid outcome',
    missing_or_invalid_covariate: 'Missing or invalid covariate'
  });

  const DECISION_STATUS_META = Object.freeze({
    supported_positive: {
      label: 'Statistically & practically significant',
      cls: 'dec-badge-ok'
    },
    supported_negative: {
      label: 'Statistically & practically significant',
      cls: 'dec-badge-ok'
    },
    statistically_significant_not_practical: {
      label: 'Statistically significant (below MDE)',
      cls: 'dec-badge-warn'
    },
    inconclusive: {
      label: 'Inconclusive (CI includes 0)',
      cls: 'dec-badge-neutral'
    },
    blocked_validity: {
      label: 'Blocked: validity concern',
      cls: 'dec-badge-error'
    },
    underpowered_or_tiny: {
      label: 'Underpowered / tiny sample',
      cls: 'dec-badge-error'
    }
  });

  const MAX_SYNTHETIC_PREVIEW_ROWS = 12;
  const MAX_OPTIMIZER_ALTERNATIVES = 10;

  /* =========================================================================
   * 1. Escaping & Shared Formatters
   * ========================================================================= */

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
    if (typeof hex !== 'string' || hex.trim() === '') return 'N/A';
    return hex.trim().slice(0, 12);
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

  function formatNum(x, digits) {
    if (x === null || x === undefined || (typeof x === 'string' && x.trim() === '')) {
      return 'N/A';
    }
    const n = Number(x);
    if (!Number.isFinite(n)) return 'N/A';

    if (typeof digits === 'number' && Number.isInteger(digits) && digits >= 0) {
      const absFixed = Math.abs(n).toFixed(digits);
      const roundedAbs = Number(absFixed);
      const sign = n < 0 && roundedAbs > 0 ? '\u2212' : '';
      return sign + absFixed;
    }

    const clean = Math.abs(n) < 1e-12 ? 0 : n;
    if (clean === 0) return '0';
    const abs = Math.abs(clean);
    const sign = clean < 0 ? '\u2212' : '';
    if (abs < 1e-4) {
      return sign + abs.toExponential(2);
    }
    return sign + abs.toLocaleString('en-IN', { maximumFractionDigits: 3 });
  }

  function formatSignedNum(x, digits) {
    if (x === null || x === undefined || (typeof x === 'string' && x.trim() === '')) {
      return 'N/A';
    }
    const n = Number(x);
    if (!Number.isFinite(n)) return 'N/A';
    const formatted = formatNum(n, digits);
    if (formatted === 'N/A') return 'N/A';
    if (n > 0 && !formatted.startsWith('\u2212') && Number(formatted.replace(/,/g, '')) > 0) {
      return '+' + formatted;
    }
    return formatted;
  }

  function formatPValue(p) {
    if (p === null || p === undefined || (typeof p === 'string' && p.trim() === '')) {
      return 'N/A';
    }
    const n = Number(p);
    if (!Number.isFinite(n) || n < 0 || n > 1) return 'N/A';
    if (n < 0.0001) return '< 0.0001';
    return n.toFixed(4);
  }

  function formatPercent(rate, digits) {
    if (rate === null || rate === undefined || !Number.isFinite(Number(rate))) {
      return 'N/A';
    }
    const d = typeof digits === 'number' && Number.isInteger(digits) && digits >= 0 ? digits : 1;
    return formatNum(Number(rate) * 100, d) + '%';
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

  function formatDelta(val, unit, spaced) {
    if (val === null || val === undefined || (typeof val === 'string' && val.trim() === '')) {
      return 'N/A';
    }
    const n = Number(val);
    if (!Number.isFinite(n)) return 'N/A';
    const clean = Math.abs(n) < 0.005 ? 0 : n;
    const absStr = formatAbsValue(Math.abs(clean), unit);
    if (clean === 0) return absStr;
    const sign = clean > 0 ? '+' : '\u2212';
    return spaced ? sign + ' ' + absStr : sign + absStr;
  }

  function formatStatWithUnit(val, unit, digits, signed) {
    const numStr = signed ? formatSignedNum(val, digits) : formatNum(val, digits);
    if (numStr === 'N/A') return 'N/A';
    const u = String(unit ?? '').trim();
    if (!u) return numStr;
    if (u === '%') return numStr + '%';
    if (u.startsWith('\u20B9')) {
      const rest = u.slice(1).trim();
      const lead = numStr.startsWith('+') || numStr.startsWith('\u2212') ? numStr.slice(0, 1) : '';
      const body = lead ? numStr.slice(1) : numStr;
      return lead + '\u20B9' + body + (rest ? ' ' + rest : '');
    }
    return numStr + ' ' + u;
  }

  function formatCiInterval(ci95, digits) {
    if (!Array.isArray(ci95) || ci95.length !== 2) return 'N/A';
    const d = typeof digits === 'number' ? digits : 3;
    return '[' + formatNum(ci95[0], d) + ', ' + formatNum(ci95[1], d) + ']';
  }

  function buildNodeMap(model) {
    const map = new Map();
    if (model && Array.isArray(model.nodes)) {
      for (let i = 0; i < model.nodes.length; i += 1) {
        const n = model.nodes[i];
        if (n && typeof n.id === 'string' && n.id.length > 0) {
          map.set(n.id, n);
        }
      }
    }
    return map;
  }

  function nodeName(nodeMap, id) {
    const n = nodeMap.get(id);
    return n && typeof n.name === 'string' && n.name.length > 0 ? n.name : String(id ?? '');
  }

  function nodeUnit(nodeMap, id) {
    const n = nodeMap.get(id);
    return n && typeof n.unit === 'string' ? n.unit.trim() : '';
  }

  function formatPath(pathIds, nodeMap) {
    if (!Array.isArray(pathIds) || pathIds.length === 0) return '';
    return pathIds.map(function (id) { return nodeName(nodeMap, id); }).join(' -- ');
  }

  function formatStaleReason(code) {
    const key = String(code ?? '').trim();
    if (Object.prototype.hasOwnProperty.call(STALE_REASON_LABELS, key)) {
      return STALE_REASON_LABELS[key];
    }
    return sanitizeProse(key.replace(/[_-]+/g, ' '));
  }

  function collectUniqueMessages(items) {
    const seen = new Set();
    const out = [];
    if (!Array.isArray(items)) return out;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const msg =
        typeof item === 'string'
          ? item.trim()
          : item && typeof item.message === 'string'
            ? item.message.trim()
            : item && typeof item.error === 'string'
              ? item.error.trim()
              : '';
      if (msg && !seen.has(msg)) {
        seen.add(msg);
        out.push(msg);
      }
    }
    return out;
  }

  /* =========================================================================
   * 2. Phase 2B: Empirical Inference Renderers
   * ========================================================================= */

  function renderProfileSummaryCell(profile) {
    if (!profile || typeof profile !== 'object') return '<span class="dec-muted">N/A</span>';
    if (profile.inferredType === 'empty' || profile.nonMissingCount === 0) {
      return '<span class="dec-muted">All values missing</span>';
    }
    if (profile.numericSummary) {
      const ns = profile.numericSummary;
      const sdStr = ns.sd === null || ns.sd === undefined ? 'N/A' : formatNum(ns.sd, 2);
      const text =
        'mean ' + formatNum(ns.mean, 2) +
        ', median ' + formatNum(ns.median, 2) +
        ', SD ' + sdStr +
        ', ' + formatNum(ns.min, 2) + '\u2013' + formatNum(ns.max, 2);
      return '<span class="mono">' + esc(text) + '</span>';
    }
    // Privacy invariant: never echo raw non-numeric tokens or unit IDs.
    const nonMissing = Number.isFinite(profile.nonMissingCount) ? profile.nonMissingCount : 0;
    const uniqueCount = Number.isFinite(profile.uniqueCount) ? profile.uniqueCount : 0;
    const label = profile.isBinary
      ? 'Binary non-numeric (' + nonMissing + ' non-missing, 2 levels)'
      : 'Non-numeric (' + nonMissing + ' non-missing, ' + uniqueCount + ' unique)';
    return '<span class="dec-muted">' + esc(label) + '</span>';
  }

  function renderDatasetProfile(dataset, profiles, options) {
    const opts = options && typeof options === 'object' ? options : {};
    if (!dataset || typeof dataset !== 'object') {
      return (
        '<section class="emp-profile-panel dec-panel" aria-label="Dataset profile">' +
          '<header class="dec-header">' +
            '<h3>Dataset profile</h3>' +
            '<span class="dec-badge dec-badge-neutral">' + esc(PRIVACY_BADGE_TEXT) + '</span>' +
          '</header>' +
          '<p class="dec-empty">No local dataset loaded. Upload a CSV or JSON file, or load a synthetic demo dataset. Rows stay in session memory.</p>' +
        '</section>'
      );
    }

    const label = String(opts.filename || opts.label || 'Uploaded dataset').trim() || 'Uploaded dataset';
    const isSyntheticDemo = Boolean(opts.isSyntheticDemo);
    const fmt = String(dataset.format || 'unknown').toUpperCase();
    const rowCount = Number.isFinite(dataset.rowCount)
      ? dataset.rowCount
      : Array.isArray(dataset.rows)
        ? dataset.rows.length
        : 0;
    const colCount = Array.isArray(dataset.columns) ? dataset.columns.length : 0;
    const digestShort = shortHash(dataset.rawSha256);

    const badges = [];
    if (isSyntheticDemo) {
      badges.push('<span class="dec-badge dec-badge-warn">' + esc(EVIDENCE_BADGES.SYNTHETIC_DEMO) + '</span>');
    }
    badges.push('<span class="dec-badge dec-badge-neutral">' + esc(PRIVACY_BADGE_TEXT) + '</span>');

    let warningsHtml = '';
    const parseWarnings = collectUniqueMessages(dataset.parseWarnings);
    if (parseWarnings.length > 0) {
      warningsHtml =
        '<div class="dec-notice dec-notice-warn" role="note">' +
          '<div class="dec-notice-title">Parse warnings</div>' +
          '<ul class="dec-list">' +
            parseWarnings.map(function (w) {
              return '<li>' + escProse(w) + '</li>';
            }).join('') +
          '</ul>' +
        '</div>';
    }

    const profileRows = Array.isArray(profiles) ? profiles : [];
    let tableHtml = '';
    if (profileRows.length === 0) {
      tableHtml = '<p class="dec-empty">No column profiles available for this dataset.</p>';
    } else {
      tableHtml =
        '<div class="dec-table-wrap">' +
          '<table class="dec-table">' +
            '<thead>' +
              '<tr>' +
                '<th scope="col">Column</th>' +
                '<th scope="col">Type</th>' +
                '<th scope="col">Missing</th>' +
                '<th scope="col">Unique</th>' +
                '<th scope="col">Summary</th>' +
              '</tr>' +
            '</thead>' +
            '<tbody>' +
              profileRows.map(function (p) {
                const missCount = Number.isFinite(p.missingCount) ? p.missingCount : 0;
                const missPct = Number.isFinite(p.missingRate) ? formatPercent(p.missingRate, 1) : '0.0%';
                const uniq = Number.isFinite(p.uniqueCount) ? String(p.uniqueCount) : 'N/A';
                const colType = p && p.inferredType ? String(p.inferredType) : 'unknown';
                return (
                  '<tr>' +
                    '<td class="dec-col-name">' + esc(p.name) + '</td>' +
                    '<td><span class="dec-cell-type mono">' + esc(colType) + '</span></td>' +
                    '<td class="mono">' + esc(String(missCount)) + ' (' + esc(missPct) + ')</td>' +
                    '<td class="mono">' + esc(uniq) + '</td>' +
                    '<td>' + renderProfileSummaryCell(p) + '</td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>';
    }

    return (
      '<section class="emp-profile-panel dec-panel" aria-label="Dataset profile">' +
        '<header class="dec-header">' +
          '<div class="dec-title-group">' +
            '<h3>' + escProse(label) + '</h3>' +
            '<div class="dec-badges">' + badges.join('') + '</div>' +
          '</div>' +
        '</header>' +
        '<div class="dec-meta-strip">' +
          '<span>Format: <strong class="mono">' + esc(fmt) + '</strong></span>' +
          '<span>Rows: <strong class="mono">' + esc(String(rowCount)) + '</strong></span>' +
          '<span>Columns: <strong class="mono">' + esc(String(colCount)) + '</strong></span>' +
          '<span>SHA-256: <strong class="mono">' + esc(digestShort) + '</strong></span>' +
        '</div>' +
        warningsHtml +
        tableHtml +
      '</section>'
    );
  }

  function renderEmpiricalExclusions(sampleSummary) {
    if (!sampleSummary || typeof sampleSummary !== 'object') return '';
    const nTotal = Number.isFinite(sampleSummary.nTotal) ? sampleSummary.nTotal : 0;
    const nUsed = Number.isFinite(sampleSummary.nUsed) ? sampleSummary.nUsed : 0;
    const nTreated = Number.isFinite(sampleSummary.nTreated) ? sampleSummary.nTreated : 0;
    const nControl = Number.isFinite(sampleSummary.nControl) ? sampleSummary.nControl : 0;
    const excl = sampleSummary.exclusions && typeof sampleSummary.exclusions === 'object'
      ? sampleSummary.exclusions
      : null;
    const dropped = excl && Number.isFinite(excl.totalDropped)
      ? excl.totalDropped
      : Math.max(0, nTotal - nUsed);

    let breakdownHtml = '';
    if (excl && excl.byReason && typeof excl.byReason === 'object') {
      const byReason = excl.byReason;
      const byArm = excl.byArm && typeof excl.byArm === 'object' ? excl.byArm : {};
      const tArm = byArm.treated || {};
      const cArm = byArm.control || {};
      const uArm = byArm.unknown || {};

      const reasonKeys = Object.keys(EXCLUSION_REASON_LABELS);
      const rows = reasonKeys.map(function (key) {
        const total = Number.isFinite(byReason[key]) ? byReason[key] : 0;
        const tVal = Number.isFinite(tArm[key]) ? tArm[key] : 0;
        const cVal = Number.isFinite(cArm[key]) ? cArm[key] : 0;
        const uVal = Number.isFinite(uArm[key]) ? uArm[key] : 0;
        return (
          '<tr>' +
            '<td>' + esc(EXCLUSION_REASON_LABELS[key]) + '</td>' +
            '<td class="mono">' + esc(String(tVal)) + '</td>' +
            '<td class="mono">' + esc(String(cVal)) + '</td>' +
            '<td class="mono">' + esc(String(uVal)) + '</td>' +
            '<td class="mono">' + esc(String(total)) + '</td>' +
          '</tr>'
        );
      });

      breakdownHtml =
        '<div class="dec-table-wrap">' +
          '<table class="dec-table">' +
            '<thead>' +
              '<tr>' +
                '<th scope="col">Exclusion reason</th>' +
                '<th scope="col">Treated</th>' +
                '<th scope="col">Control</th>' +
                '<th scope="col">Unknown arm</th>' +
                '<th scope="col">Total</th>' +
              '</tr>' +
            '</thead>' +
            '<tbody>' + rows.join('') + '</tbody>' +
          '</table>' +
        '</div>';
    }

    return (
      '<div class="dec-section" aria-label="Sample and exclusions">' +
        '<h4>Sample &amp; exclusions</h4>' +
        '<div class="dec-stat-grid">' +
          '<div class="dec-stat"><span class="dec-stat-label">Total rows</span><strong class="dec-stat-val mono">' + esc(String(nTotal)) + '</strong></div>' +
          '<div class="dec-stat"><span class="dec-stat-label">Used</span><strong class="dec-stat-val mono">' + esc(String(nUsed)) + '</strong></div>' +
          '<div class="dec-stat"><span class="dec-stat-label">Treated</span><strong class="dec-stat-val mono">' + esc(String(nTreated)) + '</strong></div>' +
          '<div class="dec-stat"><span class="dec-stat-label">Control</span><strong class="dec-stat-val mono">' + esc(String(nControl)) + '</strong></div>' +
          '<div class="dec-stat"><span class="dec-stat-label">Dropped</span><strong class="dec-stat-val mono">' + esc(String(dropped)) + '</strong></div>' +
        '</div>' +
        breakdownHtml +
      '</div>'
    );
  }

  function renderEmpiricalBalanceAndOverlap(diagnostics, nodeMap) {
    if (!diagnostics || typeof diagnostics !== 'object') return '';
    const overlap = diagnostics.overlap && typeof diagnostics.overlap === 'object' ? diagnostics.overlap : null;
    const tiny = diagnostics.tinySample && typeof diagnostics.tinySample === 'object' ? diagnostics.tinySample : null;

    let tinyHtml = '';
    if (tiny && tiny.flagged) {
      const tinyMsg = tiny.message ||
        ('Small sample size (treated=' + tiny.nTreated + ', control=' + tiny.nControl + '; threshold=' + tiny.threshold + '/arm): avoid claiming sign certainty or extrapolating from tiny arms.');
      tinyHtml =
        '<div class="dec-notice dec-notice-warn" role="note">' +
          '<strong>Tiny-sample warning:</strong> ' + escProse(tinyMsg) +
        '</div>';
    }

    if (!overlap) {
      return tinyHtml;
    }

    const overlapStatusLabel = overlap.positivityViolated
      ? 'Positivity violation (blocked)'
      : overlap.extrapolationRisk
        ? 'Caution: imbalance / extrapolation risk'
        : 'Overlap adequate';
    const overlapBadgeCls = overlap.positivityViolated
      ? 'dec-badge-error'
      : overlap.extrapolationRisk
        ? 'dec-badge-warn'
        : 'dec-badge-ok';

    const covs = Array.isArray(overlap.covariates) ? overlap.covariates : [];
    let covTableHtml = '';
    if (covs.length > 0) {
      covTableHtml =
        '<div class="dec-table-wrap">' +
          '<table class="dec-table">' +
            '<thead>' +
              '<tr>' +
                '<th scope="col">Covariate</th>' +
                '<th scope="col">Treated mean</th>' +
                '<th scope="col">Control mean</th>' +
                '<th scope="col">SMD</th>' +
                '<th scope="col">Status</th>' +
              '</tr>' +
            '</thead>' +
            '<tbody>' +
              covs.map(function (c) {
                let flagText = 'Balanced';
                let flagCls = 'dec-badge-ok';
                if (c.completeSeparation || c.rangesDisjoint) {
                  flagText = 'Severe (no overlap)';
                  flagCls = 'dec-badge-error';
                } else if (typeof c.absSmd === 'number' && c.absSmd >= 0.25) {
                  flagText = 'Severe';
                  flagCls = 'dec-badge-error';
                } else if (typeof c.absSmd === 'number' && c.absSmd >= 0.1) {
                  flagText = 'Imbalanced';
                  flagCls = 'dec-badge-warn';
                }
                const displayName = nodeMap ? nodeName(nodeMap, c.name) : String(c.name || '');
                const tMean = c.treated ? formatNum(c.treated.mean, 3) : 'N/A';
                const cMean = c.control ? formatNum(c.control.mean, 3) : 'N/A';
                const smdStr = c.smd === null || c.smd === undefined ? 'N/A' : formatSignedNum(c.smd, 3);
                return (
                  '<tr>' +
                    '<td>' + escProse(displayName) + '</td>' +
                    '<td class="mono">' + esc(tMean) + '</td>' +
                    '<td class="mono">' + esc(cMean) + '</td>' +
                    '<td class="mono">' + esc(smdStr) + '</td>' +
                    '<td><span class="dec-badge ' + flagCls + '">' + esc(flagText) + '</span></td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>';
    }

    return (
      '<div class="dec-section" aria-label="Balance and overlap diagnostics">' +
        '<div class="dec-section-head">' +
          '<h4>Balance &amp; overlap diagnostics</h4>' +
          '<span class="dec-badge ' + overlapBadgeCls + '">' + esc(overlapStatusLabel) + '</span>' +
        '</div>' +
        '<div class="dec-meta-strip">' +
          '<span>Max |SMD|: <strong class="mono">' + esc(formatNum(overlap.maxAbsSmd, 3)) + '</strong></span>' +
          '<span>Sparse cells: <strong class="mono">' + esc(String(overlap.sparseCellCount ?? 0)) + '</strong></span>' +
          '<span>Empty strata: <strong class="mono">' + esc(String(overlap.emptyStrataCount ?? 0)) + '</strong></span>' +
          '<span>Sparse strata: <strong class="mono">' + esc(String(overlap.sparseStrataCount ?? 0)) + '</strong></span>' +
        '</div>' +
        tinyHtml +
        covTableHtml +
      '</div>'
    );
  }

  function renderDescriptiveAssociationSubblock(assoc, outcomeUnit) {
    if (!assoc || typeof assoc !== 'object') return '';
    const estStr = formatStatWithUnit(assoc.estimate, outcomeUnit, 3, true);
    const ciStr = formatCiInterval(assoc.ci95, 3);
    const seStr = formatNum(assoc.se, 4);
    const pStr = formatPValue(assoc.pValue);
    const note = assoc.note ||
      'Unadjusted observational association (naive difference in means). Do not interpret as a causal effect without valid identification.';

    return (
      '<div class="emp-assoc-block dec-subpanel" aria-label="Unidentified association">' +
        '<div class="dec-section-head">' +
          '<h4>Descriptive contrast</h4>' +
          '<span class="dec-badge dec-badge-warn">' + esc(EVIDENCE_BADGES.UNIDENTIFIED) + '</span>' +
        '</div>' +
        '<div class="dec-stat-grid">' +
          '<div class="dec-stat"><span class="dec-stat-label">Unadjusted difference</span><strong class="dec-stat-val mono">' + esc(estStr) + '</strong></div>' +
          '<div class="dec-stat"><span class="dec-stat-label">95% CI</span><strong class="dec-stat-val mono">' + esc(ciStr) + '</strong></div>' +
          '<div class="dec-stat"><span class="dec-stat-label">SE</span><strong class="dec-stat-val mono">' + esc(seStr) + '</strong></div>' +
          '<div class="dec-stat"><span class="dec-stat-label">p-value</span><strong class="dec-stat-val mono">' + esc(pStr) + '</strong></div>' +
        '</div>' +
        '<div class="dec-meta-strip">' +
          '<span>Treated mean: <strong class="mono">' + esc(formatNum(assoc.meanTreated, 3)) + '</strong> (n=' + esc(String(assoc.nTreated ?? 'N/A')) + ')</span>' +
          '<span>Control mean: <strong class="mono">' + esc(formatNum(assoc.meanControl, 3)) + '</strong> (n=' + esc(String(assoc.nControl ?? 'N/A')) + ')</span>' +
        '</div>' +
        '<p class="dec-note">' + escProse(note) + '</p>' +
      '</div>'
    );
  }

  function renderEmpiricalReceiptDetails(result) {
    const privacyNote = result.privacyNote ||
      'Summary receipt only. Raw rows and unit identifiers stay in session memory and are excluded.';
    return (
      '<details class="inspector-details emp-receipt-details">' +
        '<summary>Reproducible summary receipt</summary>' +
        '<div class="dec-receipt-body">' +
          '<dl class="dec-kv-list">' +
            '<div><dt>Receipt version</dt><dd class="mono">' + esc(String(result.receiptVersion ?? 1)) + '</dd></div>' +
            '<div><dt>Estimator version</dt><dd class="mono">' + esc(String(result.estimatorVersion || 'N/A')) + '</dd></div>' +
            '<div><dt>Dataset SHA-256</dt><dd class="mono">' + esc(shortHash(result.datasetSha256)) + '</dd></div>' +
            '<div><dt>Graph digest</dt><dd class="mono">' + esc(shortHash(result.graphDigest)) + '</dd></div>' +
            '<div><dt>Config fingerprint</dt><dd class="mono">' + esc(shortHash(result.configFingerprint)) + '</dd></div>' +
          '</dl>' +
          '<p class="dec-note">' + escProse(privacyNote) + '</p>' +
          '<div class="dec-actions">' +
            '<button type="button" class="soft-button" id="emp-export-receipt">Export sanitized receipt JSON</button>' +
          '</div>' +
        '</div>' +
      '</details>'
    );
  }

  function renderEmpiricalResult(result, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const stale = Boolean(opts.stale);
    const staleReasons = Array.isArray(opts.staleReasons) ? opts.staleReasons : [];
    const nMap = buildNodeMap(opts.model);

    if (!result || typeof result !== 'object') {
      return (
        '<section class="emp-result-panel dec-panel" aria-label="Empirical causal estimate">' +
          '<header class="dec-header">' +
            '<h3>Empirical inference</h3>' +
          '</header>' +
          '<p class="dec-empty">Map treatment, outcome, and any required adjustment covariates, then run estimation to inspect empirical evidence.</p>' +
        '</section>'
      );
    }

    const outcomeUnit = (result.units && typeof result.units.outcome === 'string') ? result.units.outcome.trim() : '';
    const treatmentUnit = (result.units && typeof result.units.treatment === 'string') ? result.units.treatment.trim() : '';

    let staleBanner = '';
    if (stale) {
      const formattedReasons = staleReasons
        .filter(function (r) { return r !== null && r !== undefined && String(r).trim() !== ''; })
        .map(formatStaleReason);
      const reasonSuffix = formattedReasons.length > 0
        ? ' Reasons: ' + formattedReasons.join(', ') + '.'
        : '';
      staleBanner =
        '<div class="dec-stale-banner" role="alert">' +
          'Inputs or causal graph changed since this empirical receipt was computed.' +
          escProse(reasonSuffix) +
          ' Re-run estimation to update.' +
        '</div>';
    }

    const bodyStaleCls = stale ? ' emp-stale' : '';
    const isBlocked = !result.ok || result.classification !== 'conditional_causal_estimate' || !result.causalEligible;

    if (isBlocked) {
      const reasons = collectUniqueMessages(result.errors);
      const idDiag = result.diagnostics && result.diagnostics.identification ? result.diagnostics.identification : null;
      if (idDiag && Array.isArray(idDiag.reasons)) {
        const idMsgs = collectUniqueMessages(idDiag.reasons);
        for (let i = 0; i < idMsgs.length; i += 1) {
          if (reasons.indexOf(idMsgs[i]) === -1) reasons.push(idMsgs[i]);
        }
      }
      if (reasons.length === 0) {
        reasons.push('Causal identification or estimation gate failed; causal label withheld.');
      }

      const diagBlocks = [];
      if (idDiag && Array.isArray(idDiag.openedColliderPaths) && idDiag.openedColliderPaths.length > 0) {
        diagBlocks.push(
          '<div class="dec-subblock">' +
            '<strong>Opened collider path(s):</strong>' +
            '<ul class="dec-list mono">' +
              idDiag.openedColliderPaths.map(function (p) {
                return '<li>' + esc(formatPath(p, nMap)) + '</li>';
              }).join('') +
            '</ul>' +
          '</div>'
        );
      }
      if (idDiag && Array.isArray(idDiag.unblockedBackdoorPaths) && idDiag.unblockedBackdoorPaths.length > 0) {
        diagBlocks.push(
          '<div class="dec-subblock">' +
            '<strong>Unblocked backdoor path(s):</strong>' +
            '<ul class="dec-list mono">' +
              idDiag.unblockedBackdoorPaths.map(function (p) {
                return '<li>' + esc(formatPath(p, nMap)) + '</li>';
              }).join('') +
            '</ul>' +
          '</div>'
        );
      }
      if (idDiag && idDiag.strategy === 'randomized_experiment') {
        if (idDiag.explicitAssignmentConfirmed === false || idDiag.hasRandomizationProtocol === false) {
          diagBlocks.push(
            '<p class="dec-note">Randomization design evidence is incomplete: explicit assignment confirmation and randomization protocol description are both required.</p>'
          );
        }
      }

      const overlapDiag = result.diagnostics && result.diagnostics.overlap ? result.diagnostics.overlap : null;
      if (overlapDiag && overlapDiag.positivityViolated) {
        diagBlocks.push(
          '<p class="dec-note">Positivity / overlap gate failed across treatment arms within selected covariates.</p>'
        );
      }

      const caveats = collectUniqueMessages(result.caveats);
      const caveatsHtml = caveats.length > 0
        ? '<div class="dec-section"><h4>Caveats</h4><ul class="dec-list">' +
            caveats.map(function (c) { return '<li>' + escProse(c) + '</li>'; }).join('') +
          '</ul></div>'
        : '';

      return (
        '<section class="emp-result-panel dec-panel' + bodyStaleCls + '" aria-label="Empirical causal estimate">' +
          '<header class="dec-header">' +
            '<div class="dec-title-group">' +
              '<h3>Empirical inference</h3>' +
              '<div class="dec-badges">' +
                '<span class="dec-badge dec-badge-error">' + esc(EVIDENCE_BADGES.BLOCKED) + '</span>' +
              '</div>' +
            '</div>' +
          '</header>' +
          staleBanner +
          '<div class="dec-body' + bodyStaleCls + '">' +
            '<div class="dec-notice dec-notice-error" role="alert">' +
              '<div class="dec-notice-title">Causal estimate withheld</div>' +
              '<ul class="dec-list">' +
                reasons.map(function (r) { return '<li>' + escProse(r) + '</li>'; }).join('') +
              '</ul>' +
              diagBlocks.join('') +
            '</div>' +
            renderDescriptiveAssociationSubblock(result.descriptiveAssociation, outcomeUnit) +
            renderEmpiricalExclusions(result.sampleSummary) +
            renderEmpiricalBalanceAndOverlap(result.diagnostics, nMap) +
            caveatsHtml +
            renderEmpiricalReceiptDetails(result) +
          '</div>' +
        '</section>'
      );
    }

    // Identified conditional causal estimate
    const isWelch = result.method === 'welch_two_sample' || result.strategy === 'randomized_experiment';
    const methodLabel = isWelch
      ? 'Welch two-sample t'
      : 'QR OLS Backdoor (HC3 / HC2)';
    const activeSeLabel = isWelch ? 'Welch' : String(result.seType || 'HC3');

    const estStr = formatStatWithUnit(result.estimate, outcomeUnit, 3, true);
    const ciStr = formatCiInterval(result.ci95, 3);
    const sePrimaryStr = formatNum(result.se, 4);
    const dfStr = formatNum(result.df, 2);
    const pStr = formatPValue(result.pValue);

    const seExtraHtml = !isWelch && (result.seHC3 !== null || result.seHC2 !== null)
      ? '<div class="dec-stat"><span class="dec-stat-label">Robust SE (HC3 / HC2)</span><strong class="dec-stat-val mono">' +
          esc(formatNum(result.seHC3, 4)) + ' / ' + esc(formatNum(result.seHC2, 4)) +
        '</strong></div>'
      : '';

    const tc = result.treatmentCoding;
    const codingText = tc
      ? '1 = ' + String(tc.treatedValue) + ' vs 0 = ' + String(tc.controlValue)
      : '1 vs 0';

    const adjSet = Array.isArray(result.adjustmentSet) ? result.adjustmentSet : [];
    const adjText = isWelch
      ? 'None (randomized assignment)'
      : adjSet.length === 0
        ? 'Empty set {}'
        : '{' + adjSet.map(function (id) { return nodeName(nMap, id); }).join(', ') + '}';

    const metaItems = [
      '<span>Treatment coding: <strong class="mono">' + escProse(codingText) + '</strong></span>',
      '<span>Adjustment set: <strong class="mono">' + escProse(adjText) + '</strong></span>'
    ];
    if (result.population) {
      metaItems.push('<span>Population: <strong>' + escProse(result.population) + '</strong></span>');
    }
    if (result.period) {
      metaItems.push('<span>Period: <strong>' + escProse(result.period) + '</strong></span>');
    }
    if (treatmentUnit || outcomeUnit) {
      const unitsSummary = (treatmentUnit ? 'T: ' + treatmentUnit : '') +
        (treatmentUnit && outcomeUnit ? '; ' : '') +
        (outcomeUnit ? 'Y: ' + outcomeUnit : '');
      metaItems.push('<span>Units: <strong>' + escProse(unitsSummary) + '</strong></span>');
    }

    let comparisonHtml = '';
    if (result.descriptiveAssociation && typeof result.descriptiveAssociation === 'object') {
      const naiveStr = formatStatWithUnit(result.descriptiveAssociation.estimate, outcomeUnit, 3, true);
      comparisonHtml =
        '<div class="emp-comparison dec-subpanel" aria-label="Unadjusted versus adjusted comparison">' +
          '<div class="dec-section-head">' +
            '<h4>Unadjusted vs adjusted contrast</h4>' +
            '<span class="dec-badge dec-badge-warn">' + esc(EVIDENCE_BADGES.UNIDENTIFIED) + '</span>' +
          '</div>' +
          '<div class="emp-compare-row">' +
            '<div class="emp-compare-item">' +
              '<span class="dec-stat-label">Unadjusted association (non-causal)</span>' +
              '<strong class="mono">' + esc(naiveStr) + '</strong>' +
            '</div>' +
            '<div class="emp-compare-item">' +
              '<span class="dec-stat-label">Adjusted conditional ATE</span>' +
              '<strong class="mono">' + esc(estStr) + '</strong>' +
            '</div>' +
          '</div>' +
        '</div>';
    }

    const assumptions = collectUniqueMessages(result.assumptions);
    const caveats = collectUniqueMessages(result.caveats);
    const noPromoNote =
      'No automatic ATE-to-edge promotion is performed: empirical ATE estimates remain separate from structural DAG edge coefficients.';
    if (caveats.indexOf(noPromoNote) === -1) {
      caveats.push(noPromoNote);
    }

    const assumptionsHtml =
      '<div class="dec-section" aria-label="Assumptions and caveats">' +
        '<h4>Assumptions &amp; caveats</h4>' +
        (assumptions.length > 0
          ? '<ul class="dec-list">' +
              assumptions.map(function (a) { return '<li>' + escProse(a) + '</li>'; }).join('') +
            '</ul>'
          : '') +
        (caveats.length > 0
          ? '<ul class="dec-list dec-caveats">' +
              caveats.map(function (c) { return '<li>' + escProse(c) + '</li>'; }).join('') +
            '</ul>'
          : '') +
      '</div>';

    return (
      '<section class="emp-result-panel dec-panel' + bodyStaleCls + '" aria-label="Empirical causal estimate">' +
        '<header class="dec-header">' +
          '<div class="dec-title-group">' +
            '<h3>Empirical ATE estimate</h3>' +
            '<div class="dec-badges">' +
              '<span class="dec-badge dec-badge-ok">' + esc(EVIDENCE_BADGES.EMPIRICAL) + '</span>' +
              '<span class="dec-badge dec-badge-neutral">' + esc(methodLabel) + '</span>' +
            '</div>' +
          '</div>' +
        '</header>' +
        staleBanner +
        '<div class="dec-body' + bodyStaleCls + '">' +
          '<div class="dec-stat-grid">' +
            '<div class="dec-stat dec-stat-primary">' +
              '<span class="dec-stat-label">Point estimate (ATE)</span>' +
              '<strong class="dec-stat-val mono">' + esc(estStr) + '</strong>' +
            '</div>' +
            '<div class="dec-stat">' +
              '<span class="dec-stat-label">95% CI (statistical confidence interval)</span>' +
              '<strong class="dec-stat-val mono">' + esc(ciStr) + '</strong>' +
            '</div>' +
            '<div class="dec-stat">' +
              '<span class="dec-stat-label">SE (' + esc(activeSeLabel) + ')</span>' +
              '<strong class="dec-stat-val mono">' + esc(sePrimaryStr) + '</strong>' +
            '</div>' +
            seExtraHtml +
            '<div class="dec-stat">' +
              '<span class="dec-stat-label">df</span>' +
              '<strong class="dec-stat-val mono">' + esc(dfStr) + '</strong>' +
            '</div>' +
            '<div class="dec-stat">' +
              '<span class="dec-stat-label">Two-sided p-value</span>' +
              '<strong class="dec-stat-val mono">' + esc(pStr) + '</strong>' +
            '</div>' +
          '</div>' +
          '<p class="dec-note">Statistical 95% confidence interval under the sampling estimator (distinct from structural sensitivity bounds).</p>' +
          '<div class="dec-meta-strip">' + metaItems.join('') + '</div>' +
          comparisonHtml +
          renderEmpiricalExclusions(result.sampleSummary) +
          renderEmpiricalBalanceAndOverlap(result.diagnostics, nMap) +
          assumptionsHtml +
          renderEmpiricalReceiptDetails(result) +
        '</div>' +
      '</section>'
    );
  }

  /* =========================================================================
   * 3. Phase 4A: Decision Optimizer Renderer
   * ========================================================================= */

  function formatConstraintReadout(cr) {
    if (!cr || typeof cr !== 'object') return '';
    const label = cr.label ? String(cr.label) : (cr.nodeId || 'Constraint');
    const actualStr = formatValue(cr.actual, cr.unit || '');
    return label + ': ' + actualStr;
  }

  function renderOptimizerResult(optResult, model, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const stale = Boolean(opts.stale);
    const nMap = buildNodeMap(model);
    const staleCls = stale ? ' opt-stale' : '';

    if (!optResult || typeof optResult !== 'object') {
      return (
        '<section class="opt-panel dec-panel" aria-label="Decision optimizer">' +
          '<header class="dec-header">' +
            '<div class="dec-title-group">' +
              '<h3>Decision optimizer</h3>' +
              '<div class="dec-badges">' +
                '<span class="dec-badge dec-badge-structural">' + esc(EVIDENCE_BADGES.STRUCTURAL) + '</span>' +
              '</div>' +
            '</div>' +
          '</header>' +
          '<p class="dec-empty">Select manipulable intervention variables, set a discrete grid and any constraints, then run optimization under assumed structural equations.</p>' +
          '<p class="dec-note">' + escProse(STRUCTURAL_CAVEAT) + '</p>' +
        '</section>'
      );
    }

    const caveatText = optResult.caveat || STRUCTURAL_CAVEAT;
    const staleBanner = stale
      ? '<div class="dec-stale-banner" role="alert">Model parameters, fixed overrides, or constraints changed since this run. Re-run optimization to update.</div>'
      : '';

    // Cancelled run
    if (optResult.cancelled === true || optResult.status === 'cancelled') {
      const evaluated = Number.isFinite(optResult.evaluatedCount)
        ? optResult.evaluatedCount
        : (optResult.counts && Number.isFinite(optResult.counts.evaluated) ? optResult.counts.evaluated : 0);
      const total = Number.isFinite(optResult.totalCombinations)
        ? optResult.totalCombinations
        : (optResult.counts && Number.isFinite(optResult.counts.total) ? optResult.counts.total : 0);
      return (
        '<section class="opt-panel dec-panel' + staleCls + '" aria-label="Decision optimizer">' +
          '<header class="dec-header">' +
            '<div class="dec-title-group">' +
              '<h3>Decision optimizer</h3>' +
              '<div class="dec-badges">' +
                '<span class="dec-badge dec-badge-structural">' + esc(EVIDENCE_BADGES.STRUCTURAL) + '</span>' +
                '<span class="dec-badge dec-badge-warn">Cancelled</span>' +
              '</div>' +
            '</div>' +
          '</header>' +
          staleBanner +
          '<div class="dec-body' + staleCls + '">' +
            '<div class="dec-notice dec-notice-warn" role="status">' +
              'Optimization cancelled after <span class="mono">' + esc(String(evaluated)) + '</span> of <span class="mono">' + esc(String(total)) + '</span> combinations.' +
            '</div>' +
            '<p class="dec-note">' + escProse(caveatText) + '</p>' +
          '</div>' +
        '</section>'
      );
    }

    // Validation / execution error
    if (!optResult.ok) {
      const errList = collectUniqueMessages(
        Array.isArray(optResult.errors) && optResult.errors.length > 0
          ? optResult.errors
          : [optResult.error || optResult.message || 'Optimization configuration is invalid.']
      );
      const codeHtml = optResult.code
        ? '<span class="dec-tag mono">' + esc(String(optResult.code)) + '</span>'
        : '';
      return (
        '<section class="opt-panel dec-panel' + staleCls + '" aria-label="Decision optimizer">' +
          '<header class="dec-header">' +
            '<div class="dec-title-group">' +
              '<h3>Decision optimizer</h3>' +
              '<div class="dec-badges">' +
                '<span class="dec-badge dec-badge-structural">' + esc(EVIDENCE_BADGES.STRUCTURAL) + '</span>' +
                '<span class="dec-badge dec-badge-error">Validation error</span>' +
                codeHtml +
              '</div>' +
            '</div>' +
          '</header>' +
          staleBanner +
          '<div class="dec-body' + staleCls + '">' +
            '<div class="dec-notice dec-notice-error" role="alert">' +
              '<div class="dec-notice-title">Optimization blocked</div>' +
              '<ul class="dec-list">' +
                errList.map(function (e) { return '<li>' + escProse(e) + '</li>'; }).join('') +
              '</ul>' +
            '</div>' +
            '<p class="dec-note">' + escProse(caveatText) + '</p>' +
          '</div>' +
        '</section>'
      );
    }

    const objName = optResult.objectiveNodeName || nodeName(nMap, optResult.objectiveNodeId);
    const objUnit = typeof optResult.objectiveUnit === 'string' && optResult.objectiveUnit !== ''
      ? optResult.objectiveUnit
      : nodeUnit(nMap, optResult.objectiveNodeId);
    const dirLabel = optResult.direction === 'minimize' ? 'Minimize' : 'Maximize';
    const counts = optResult.counts && typeof optResult.counts === 'object' ? optResult.counts : {};
    const tested = Number.isFinite(counts.evaluated) ? counts.evaluated : 0;
    const feasibleCount = Number.isFinite(counts.feasible) ? counts.feasible : 0;
    const constraintFailed = Number.isFinite(counts.constraintFailed) ? counts.constraintFailed : 0;
    const domainInvalid = Number.isFinite(counts.domainInvalid) ? counts.domainInvalid : 0;
    const refObjStr = formatValue(optResult.referenceObjectiveValue, objUnit);
    const fpShort = shortHash(optResult.fingerprint);

    const summaryStrip =
      '<div class="dec-meta-strip">' +
        '<span>Tested: <strong class="mono">' + esc(String(tested)) + '</strong></span>' +
        '<span>Feasible: <strong class="mono">' + esc(String(feasibleCount)) + '</strong></span>' +
        '<span>Constraint failed: <strong class="mono">' + esc(String(constraintFailed)) + '</strong></span>' +
        '<span>Domain invalid: <strong class="mono">' + esc(String(domainInvalid)) + '</strong></span>' +
        '<span>Reference: <strong class="mono">' + esc(refObjStr) + '</strong></span>' +
        '<span>Fingerprint: <strong class="mono">' + esc(fpShort) + '</strong></span>' +
      '</div>';

    // Infeasible grid
    if (optResult.status === 'infeasible' || optResult.feasible === false || !optResult.best) {
      const cSummary = Array.isArray(optResult.constraintSummary) ? optResult.constraintSummary : [];
      const constraintFailHtml = cSummary.length > 0
        ? '<ul class="dec-list">' +
            cSummary.map(function (c) {
              return '<li>' + escProse(c.label) + ': <span class="mono">' + esc(String(c.failedCount ?? 0)) + '</span> point(s) failed</li>';
            }).join('') +
          '</ul>'
        : '';

      const domainSamples = Array.isArray(optResult.domainInvalidSamples) ? optResult.domainInvalidSamples : [];
      const domainHtml = domainInvalid > 0
        ? '<p class="dec-note">Log-domain / evaluation restrictions excluded <span class="mono">' + esc(String(domainInvalid)) + '</span> grid point(s)' +
            (domainSamples[0] && domainSamples[0].reason ? ' (e.g. ' + escProse(domainSamples[0].reason) + ')' : '') +
          '.</p>'
        : '';

      return (
        '<section class="opt-panel dec-panel' + staleCls + '" aria-label="Decision optimizer">' +
          '<header class="dec-header">' +
            '<div class="dec-title-group">' +
              '<h3>' + esc(dirLabel) + ' ' + escProse(objName) + '</h3>' +
              '<div class="dec-badges">' +
                '<span class="dec-badge dec-badge-structural">' + esc(EVIDENCE_BADGES.STRUCTURAL) + '</span>' +
                '<span class="dec-badge dec-badge-warn">Infeasible</span>' +
              '</div>' +
            '</div>' +
          '</header>' +
          staleBanner +
          '<div class="dec-body' + staleCls + '">' +
            summaryStrip +
            '<div class="dec-notice dec-notice-warn" role="status">' +
              '<div class="dec-notice-title">No feasible solution on tested grid</div>' +
              '<p>' +
                escProse(optResult.reason || ('0 of ' + tested + ' tested points satisfied all constraints and domain restrictions.')) +
              '</p>' +
              '<p class="dec-note">Failed constraints: <strong class="mono">' + esc(String(constraintFailed)) + '</strong>, invalid log-domain / evaluation: <strong class="mono">' + esc(String(domainInvalid)) + '</strong>. No recommendation is fabricated.</p>' +
              constraintFailHtml +
              domainHtml +
            '</div>' +
            '<p class="dec-note">' + escProse(caveatText) + '</p>' +
          '</div>' +
        '</section>'
      );
    }

    // Feasible recommendation
    const best = optResult.best;
    const decisionVars = Array.isArray(optResult.searchResolution) && optResult.searchResolution.length > 0
      ? optResult.searchResolution.map(function (v) {
          return {
            nodeId: v.nodeId,
            name: v.name || nodeName(nMap, v.nodeId),
            unit: typeof v.unit === 'string' && v.unit !== '' ? v.unit : nodeUnit(nMap, v.nodeId)
          };
        })
      : Object.keys(best.decisionValues || {}).map(function (id) {
          return { nodeId: id, name: nodeName(nMap, id), unit: nodeUnit(nMap, id) };
        });

    const bestInputsHtml = decisionVars.map(function (v) {
      const val = best.decisionValues ? best.decisionValues[v.nodeId] : null;
      return (
        '<div class="dec-stat">' +
          '<span class="dec-stat-label">' + escProse(v.name) + '</span>' +
          '<strong class="dec-stat-val mono">' + esc(formatValue(val, v.unit)) + '</strong>' +
        '</div>'
      );
    }).join('');

    const bestObjStr = formatValue(best.objectiveValue, objUnit);
    const bestDeltaVal = best.objectiveDeltaVsReference !== undefined
      ? best.objectiveDeltaVsReference
      : optResult.objectiveDeltaVsReference;
    const bestDeltaStr = formatDelta(bestDeltaVal, objUnit);
    const deltaCls = bestDeltaVal > 0 ? 'dec-val-pos' : bestDeltaVal < 0 ? 'dec-val-neg' : '';

    const tieNoticeHtml = optResult.tieCount > 1
      ? '<p class="dec-notice dec-notice-info" role="note">Tie notice: <strong class="mono">' +
          esc(String(optResult.tieCount)) +
        '</strong> feasible grid points tied for the best objective value within tolerance. Showing the canonical first tie.</p>'
      : '';

    const bestConstraints = Array.isArray(best.constraintResults) ? best.constraintResults : [];
    const bestConstraintsHtml = bestConstraints.length > 0
      ? '<div class="dec-meta-strip">' +
          bestConstraints.map(function (cr) {
            return '<span>' + escProse(formatConstraintReadout(cr)) + '</span>';
          }).join('') +
        '</div>'
      : '';

    const topRows = Array.isArray(optResult.topFeasible)
      ? optResult.topFeasible.slice(0, MAX_OPTIMIZER_ALTERNATIVES)
      : [];
    const hasConstraints = topRows.some(function (r) {
      return Array.isArray(r.constraintResults) && r.constraintResults.length > 0;
    });

    const altTableHtml = topRows.length > 0
      ? '<div class="dec-section" aria-label="Top feasible alternatives">' +
          '<h4>Top feasible alternatives</h4>' +
          '<div class="dec-table-wrap">' +
            '<table class="dec-table">' +
              '<thead>' +
                '<tr>' +
                  '<th scope="col">Rank</th>' +
                  decisionVars.map(function (v) {
                    return '<th scope="col">' + escProse(v.name) + '</th>';
                  }).join('') +
                  '<th scope="col">' + escProse(objName) + '</th>' +
                  '<th scope="col">Delta vs Reference</th>' +
                  (hasConstraints ? '<th scope="col">Constraints</th>' : '') +
                '</tr>' +
              '</thead>' +
              '<tbody>' +
                topRows.map(function (cand, idx) {
                  const candDelta = cand.objectiveDeltaVsReference;
                  const cDeltaCls = candDelta > 0 ? 'dec-val-pos' : candDelta < 0 ? 'dec-val-neg' : '';
                  const cList = Array.isArray(cand.constraintResults)
                    ? cand.constraintResults.map(formatConstraintReadout).join('; ')
                    : '';
                  return (
                    '<tr' + (idx === 0 ? ' class="opt-best-row"' : '') + '>' +
                      '<td class="mono">' + esc(String(idx + 1)) + '</td>' +
                      decisionVars.map(function (v) {
                        const val = cand.decisionValues ? cand.decisionValues[v.nodeId] : null;
                        return '<td class="mono">' + esc(formatValue(val, v.unit)) + '</td>';
                      }).join('') +
                      '<td class="mono">' + esc(formatValue(cand.objectiveValue, objUnit)) + '</td>' +
                      '<td class="mono ' + cDeltaCls + '">' + esc(formatDelta(candDelta, objUnit)) + '</td>' +
                      (hasConstraints ? '<td class="mono">' + escProse(cList || 'None') + '</td>' : '') +
                    '</tr>'
                  );
                }).join('') +
              '</tbody>' +
            '</table>' +
          '</div>' +
        '</div>'
      : '';

    return (
      '<section class="opt-panel dec-panel' + staleCls + '" aria-label="Decision optimizer">' +
        '<header class="dec-header">' +
          '<div class="dec-title-group">' +
            '<h3>' + esc(dirLabel) + ' ' + escProse(objName) + '</h3>' +
            '<div class="dec-badges">' +
              '<span class="dec-badge dec-badge-structural">' + esc(EVIDENCE_BADGES.STRUCTURAL) + '</span>' +
              '<span class="dec-badge dec-badge-ok">Feasible</span>' +
            '</div>' +
          '</div>' +
        '</header>' +
        staleBanner +
        '<div class="dec-body' + staleCls + '">' +
          summaryStrip +
          '<div class="opt-best-card dec-subpanel" aria-label="Best feasible tested point">' +
            '<div class="dec-section-head">' +
              '<h4>Best feasible tested point</h4>' +
            '</div>' +
            '<div class="dec-stat-grid">' +
              bestInputsHtml +
              '<div class="dec-stat dec-stat-primary">' +
                '<span class="dec-stat-label">' + escProse(objName) + '</span>' +
                '<strong class="dec-stat-val mono">' + esc(bestObjStr) + '</strong>' +
              '</div>' +
              '<div class="dec-stat">' +
                '<span class="dec-stat-label">Delta vs Reference</span>' +
                '<strong class="dec-stat-val mono ' + deltaCls + '">' + esc(bestDeltaStr) + '</strong>' +
              '</div>' +
            '</div>' +
            bestConstraintsHtml +
            tieNoticeHtml +
            '<div class="dec-actions">' +
              '<button type="button" class="primary" id="opt-create-scenario">Create scenario from recommendation</button>' +
            '</div>' +
          '</div>' +
          altTableHtml +
          '<p class="dec-note">' + escProse(caveatText) + '</p>' +
        '</div>' +
      '</section>'
    );
  }

  /* =========================================================================
   * 4. Phase 4B: Experiment Design & Analysis Renderers
   * ========================================================================= */

  function renderExperimentPlan(planResult, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const stale = Boolean(opts.stale);
    const staleCls = stale ? ' exp-stale' : '';

    if (!planResult || typeof planResult !== 'object') {
      return (
        '<section class="exp-plan-panel dec-panel" aria-label="Experiment plan">' +
          '<header class="dec-header">' +
            '<div class="dec-title-group">' +
              '<h3>Experiment plan</h3>' +
              '<span class="dec-badge dec-badge-neutral">' + esc(EVIDENCE_BADGES.EXPERIMENT_PLAN) + '</span>' +
            '</div>' +
          '</header>' +
          '<p class="dec-empty">Specify objective, primary outcome, baseline SD, practical MDE, and target power to calculate fixed-horizon two-arm sizing (locked two-sided \u03B1 = 0.05, equal 50/50 split).</p>' +
        '</section>'
      );
    }

    const staleBanner = stale
      ? '<div class="dec-stale-banner" role="alert">Plan inputs changed since this sample-size calculation ran. Re-run planning to update.</div>'
      : '';

    if (!planResult.ok || !planResult.plan || !planResult.sizing) {
      const errs = collectUniqueMessages(
        Array.isArray(planResult.errors) && planResult.errors.length > 0
          ? planResult.errors
          : [planResult.message || 'Experiment plan specification is invalid.']
      );
      return (
        '<section class="exp-plan-panel dec-panel' + staleCls + '" aria-label="Experiment plan">' +
          '<header class="dec-header">' +
            '<div class="dec-title-group">' +
              '<h3>Experiment plan</h3>' +
              '<div class="dec-badges">' +
                '<span class="dec-badge dec-badge-error">Plan validation failed</span>' +
              '</div>' +
            '</div>' +
          '</header>' +
          staleBanner +
          '<div class="dec-body' + staleCls + '">' +
            '<div class="dec-notice dec-notice-error" role="alert">' +
              '<div class="dec-notice-title">Fix plan validation errors</div>' +
              '<ul class="dec-list">' +
                errs.map(function (e) { return '<li>' + escProse(e) + '</li>'; }).join('') +
              '</ul>' +
            '</div>' +
          '</div>' +
        '</section>'
      );
    }

    const plan = planResult.plan;
    const sizing = planResult.sizing;
    const outcomeUnit = plan.outcomeUnit || '';
    const title = plan.title ? plan.title : 'Fixed-horizon experiment plan';
    const fpShort = shortHash(planResult.planFingerprint);

    const durationHtml = sizing.estimatedDays !== null && sizing.estimatedDays !== undefined
      ? '<div class="dec-stat">' +
          '<span class="dec-stat-label">Estimated recruitment</span>' +
          '<strong class="dec-stat-val mono">' + esc(String(sizing.estimatedDays)) + ' days</strong>' +
          '<span class="dec-stat-sub mono">' + esc(formatNum(sizing.eligibleUnitsPerDay, 1)) + ' eligible/day' +
            (sizing.attritionAdjusted && sizing.estimatedDaysWithoutAttrition !== null
              ? ' (base: ' + esc(String(sizing.estimatedDaysWithoutAttrition)) + ' days)'
              : '') +
          '</span>' +
        '</div>'
      : '';

    const metaItems = [
      '<span>Primary outcome: <strong>' + escProse(plan.primaryOutcome) + '</strong> (' + escProse(outcomeUnit) + ')</span>',
      '<span>Arms: <strong>' + escProse(plan.treatmentLabel) + '</strong> vs <strong>' + escProse(plan.controlLabel) + '</strong></span>',
      '<span>Randomization unit: <strong>' + escProse(plan.randomizationUnit) + '</strong></span>',
      '<span>Two-sided \u03B1: <strong class="mono">0.05 (95% CI, locked)</strong></span>',
      '<span>Target power: <strong class="mono">' + esc(formatPercent(plan.power, 1)) + '</strong></span>',
      '<span>Allocation: <strong class="mono">50/50 (equal)</strong></span>',
      '<span>Practical MDE: <strong class="mono">' + esc(formatStatWithUnit(plan.mde, outcomeUnit, 3, false)) + '</strong></span>',
      '<span>Baseline SD: <strong class="mono">' + esc(formatStatWithUnit(plan.baselineSd, outcomeUnit, 3, false)) + '</strong></span>'
    ];
    if (plan.eligibility) {
      metaItems.push('<span>Eligibility criteria: <strong>' + escProse(plan.eligibility) + '</strong></span>');
    }
    if (plan.window) {
      metaItems.push('<span>Observation window: <strong>' + escProse(plan.window) + '</strong></span>');
    }

    const guardrails = Array.isArray(plan.guardrails) ? plan.guardrails : [];
    const guardrailsHtml = guardrails.length > 0
      ? '<div class="dec-section">' +
          '<h4>Guardrail metrics</h4>' +
          '<ul class="dec-inline-list">' +
            guardrails.map(function (g) { return '<li>' + escProse(g) + '</li>'; }).join('') +
          '</ul>' +
        '</div>'
      : '';

    const secondary = Array.isArray(plan.secondaryOutcomes) ? plan.secondaryOutcomes : [];
    const secondaryHtml = secondary.length > 0
      ? '<div class="dec-section">' +
          '<div class="dec-section-head">' +
            '<h4>Secondary outcomes</h4>' +
            '<span class="dec-badge dec-badge-warn">Exploratory (unadjusted for multiplicity)</span>' +
          '</div>' +
          '<ul class="dec-inline-list">' +
            secondary.map(function (s) {
              const sName = typeof s === 'string' ? s : (s && s.name ? s.name : '');
              return '<li>' + escProse(sName) + '</li>';
            }).join('') +
          '</ul>' +
          '<p class="dec-note">' + escProse(SECONDARY_OUTCOME_DISCLOSURE) + '</p>' +
        '</div>'
      : '';

    const assumptions = collectUniqueMessages(planResult.assumptions);
    const warnings = collectUniqueMessages(planResult.warnings);

    const policiesHtml =
      '<div class="dec-section">' +
        '<h4>Design policies</h4>' +
        '<ul class="dec-list">' +
          '<li><strong>Stopping policy:</strong> ' + escProse(plan.stoppingPolicy) + '</li>' +
          '<li><strong>Missingness policy:</strong> ' + escProse(plan.missingnessPolicy) + '</li>' +
          '<li><strong>SRM action policy:</strong> ' + escProse(plan.srmActionPolicy) + '</li>' +
        '</ul>' +
      '</div>';

    return (
      '<section class="exp-plan-panel dec-panel' + staleCls + '" aria-label="Experiment plan">' +
        '<header class="dec-header">' +
          '<div class="dec-title-group">' +
            '<h3>' + escProse(title) + '</h3>' +
            '<div class="dec-badges">' +
              '<span class="dec-badge dec-badge-neutral">' + esc(EVIDENCE_BADGES.EXPERIMENT_PLAN) + '</span>' +
              '<span class="dec-tag mono">Plan ' + esc(fpShort) + '</span>' +
            '</div>' +
          '</div>' +
        '</header>' +
        staleBanner +
        '<div class="dec-body' + staleCls + '">' +
          '<dl class="dec-brief-list">' +
            '<div><dt>Objective</dt><dd>' + escProse(plan.objective) + '</dd></div>' +
            '<div><dt>Estimand</dt><dd>' + escProse(plan.estimand) + '</dd></div>' +
          '</dl>' +
          '<div class="dec-stat-grid">' +
            '<div class="dec-stat dec-stat-primary">' +
              '<span class="dec-stat-label">Base sizing (per arm / total)</span>' +
              '<strong class="dec-stat-val mono">' + esc(String(sizing.nPerArm)) + ' / ' + esc(String(sizing.nTotal)) + '</strong>' +
            '</div>' +
            '<div class="dec-stat">' +
              '<span class="dec-stat-label">Attrition-adjusted (per arm / total)</span>' +
              '<strong class="dec-stat-val mono">' + esc(String(sizing.nPerArmWithAttrition)) + ' / ' + esc(String(sizing.nTotalWithAttrition)) + '</strong>' +
              '<span class="dec-stat-sub mono">Attrition: ' + esc(formatPercent(sizing.attritionRate, 1)) +
                (sizing.attritionBufferTotal > 0 ? ' (+' + esc(String(sizing.attritionBufferTotal)) + ' buffer)' : '') +
              '</span>' +
            '</div>' +
            durationHtml +
          '</div>' +
          '<div class="dec-meta-strip">' + metaItems.join('') + '</div>' +
          guardrailsHtml +
          secondaryHtml +
          policiesHtml +
          (warnings.length > 0
            ? '<div class="dec-notice dec-notice-warn" role="note">' +
                '<div class="dec-notice-title">Planning warnings</div>' +
                '<ul class="dec-list">' +
                  warnings.map(function (w) { return '<li>' + escProse(w) + '</li>'; }).join('') +
                '</ul>' +
              '</div>'
            : '') +
          (assumptions.length > 0
            ? '<div class="dec-section"><h4>Assumptions &amp; disclosures</h4><ul class="dec-list">' +
                assumptions.map(function (a) { return '<li>' + escProse(a) + '</li>'; }).join('') +
              '</ul></div>'
            : '') +
          '<p class="dec-note">' + escProse(planResult.privacyNote || '') + '</p>' +
          '<div class="dec-actions">' +
            '<button type="button" class="soft-button" id="exp-export-plan">Export plan summary JSON</button>' +
          '</div>' +
        '</div>' +
      '</section>'
    );
  }

  function renderSyntheticAssignmentPreview(previewResult) {
    if (!previewResult || typeof previewResult !== 'object') {
      return (
        '<section class="exp-preview-panel dec-panel" aria-label="Synthetic assignment preview">' +
          '<header class="dec-header">' +
            '<h3>Synthetic assignment preview</h3>' +
            '<span class="dec-badge dec-badge-warn">Synthetic preview only</span>' +
          '</header>' +
          '<p class="dec-empty">Generate a deterministic local preview of seeded arm allocation before running an experiment.</p>' +
          '<p class="dec-note">' + escProse(SYNTHETIC_PREVIEW_NOTE) + '</p>' +
        '</section>'
      );
    }

    const noteText = previewResult.note || SYNTHETIC_PREVIEW_NOTE;

    if (!previewResult.ok) {
      return (
        '<section class="exp-preview-panel dec-panel" aria-label="Synthetic assignment preview">' +
          '<header class="dec-header">' +
            '<h3>Synthetic assignment preview</h3>' +
            '<span class="dec-badge dec-badge-error">Preview error</span>' +
          '</header>' +
          '<div class="dec-notice dec-notice-warn" role="note">' + escProse(noteText) + '</div>' +
          '<div class="dec-notice dec-notice-error" role="alert">' + escProse(previewResult.message || 'Unable to generate synthetic assignment preview.') + '</div>' +
        '</section>'
      );
    }

    const assignments = Array.isArray(previewResult.assignments) ? previewResult.assignments : [];
    const shown = assignments.slice(0, MAX_SYNTHETIC_PREVIEW_ROWS);
    const total = Number.isFinite(previewResult.total) ? previewResult.total : assignments.length;
    const countNote = total > shown.length
      ? 'Showing first ' + shown.length + ' of ' + total + ' synthetic units (bounded local preview).'
      : 'Showing all ' + shown.length + ' of ' + total + ' synthetic units.';

    return (
      '<section class="exp-preview-panel dec-panel" aria-label="Synthetic assignment preview">' +
        '<header class="dec-header">' +
          '<div class="dec-title-group">' +
            '<h3>Synthetic assignment preview</h3>' +
            '<div class="dec-badges">' +
              '<span class="dec-badge dec-badge-warn">Synthetic preview only</span>' +
            '</div>' +
          '</div>' +
        '</header>' +
        '<div class="dec-notice dec-notice-warn" role="note">' + escProse(noteText) + '</div>' +
        '<div class="dec-meta-strip">' +
          '<span>Seed: <strong class="mono">' + esc(String(previewResult.seed)) + '</strong></span>' +
          '<span>Allocation: <strong class="mono">' + esc(formatPercent(previewResult.allocation, 1)) + '</strong></span>' +
          '<span>Treated: <strong class="mono">' + esc(String(previewResult.treatedCount ?? 0)) + '</strong></span>' +
          '<span>Control: <strong class="mono">' + esc(String(previewResult.controlCount ?? 0)) + '</strong></span>' +
          '<span>Total: <strong class="mono">' + esc(String(total)) + '</strong></span>' +
        '</div>' +
        '<div class="dec-table-wrap">' +
          '<table class="dec-table">' +
            '<thead>' +
              '<tr>' +
                '<th scope="col">#</th>' +
                '<th scope="col">Synthetic unit ID</th>' +
                '<th scope="col">Assigned arm</th>' +
                '<th scope="col">Code</th>' +
              '</tr>' +
            '</thead>' +
            '<tbody>' +
              shown.map(function (row, idx) {
                return (
                  '<tr>' +
                    '<td class="mono">' + esc(String(idx + 1)) + '</td>' +
                    '<td class="mono">' + esc(row.unitId) + '</td>' +
                    '<td><span class="dec-cell-type">' + esc(row.arm) + '</span></td>' +
                    '<td class="mono">' + esc(String(row.code)) + '</td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>' +
        '<p class="dec-note mono">' + esc(countNote) + '</p>' +
      '</section>'
    );
  }

  function renderSrmBlock(srm) {
    if (!srm || typeof srm !== 'object') return '';
    let statusText = 'Invalid';
    let statusCls = 'dec-badge-error';
    if (srm.status === 'pass') {
      statusText = 'Pass';
      statusCls = 'dec-badge-ok';
    } else if (srm.status === 'caution') {
      statusText = 'Caution';
      statusCls = 'dec-badge-warn';
    } else if (srm.status === 'serious_mismatch') {
      statusText = 'Serious mismatch (recommendation blocked)';
      statusCls = 'dec-badge-error';
    }

    const adequacyText = srm.adequateExpectedCounts
      ? 'Adequate expected counts (>= 5 per arm)'
      : 'Inadequate expected counts (< 5 per arm; asymptotic chi-squared p-value unreliable)';

    const obsTShare = Number.isFinite(srm.observedTreatmentShare)
      ? formatPercent(srm.observedTreatmentShare, 1)
      : 'N/A';
    const obsCShare = Number.isFinite(srm.observedTreatmentShare)
      ? formatPercent(1 - srm.observedTreatmentShare, 1)
      : 'N/A';

    return (
      '<div class="dec-section exp-srm-block" aria-label="Sample Ratio Mismatch diagnostics">' +
        '<div class="dec-section-head">' +
          '<h4>Sample Ratio Mismatch (SRM, pre-exclusion)</h4>' +
          '<span class="dec-badge ' + statusCls + '">' + esc(statusText) + '</span>' +
        '</div>' +
        '<div class="dec-table-wrap">' +
          '<table class="dec-table">' +
            '<thead>' +
              '<tr>' +
                '<th scope="col">Arm</th>' +
                '<th scope="col">Observed</th>' +
                '<th scope="col">Expected</th>' +
                '<th scope="col">Observed share</th>' +
              '</tr>' +
            '</thead>' +
            '<tbody>' +
              '<tr>' +
                '<td>Treated</td>' +
                '<td class="mono">' + esc(String(srm.observedTreated ?? 'N/A')) + '</td>' +
                '<td class="mono">' + esc(formatNum(srm.expectedTreated, 1)) + '</td>' +
                '<td class="mono">' + esc(obsTShare) + '</td>' +
              '</tr>' +
              '<tr>' +
                '<td>Control</td>' +
                '<td class="mono">' + esc(String(srm.observedControl ?? 'N/A')) + '</td>' +
                '<td class="mono">' + esc(formatNum(srm.expectedControl, 1)) + '</td>' +
                '<td class="mono">' + esc(obsCShare) + '</td>' +
              '</tr>' +
            '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="dec-meta-strip">' +
          '<span>\u03C7\u00B2 (df=1): <strong class="mono">' + esc(formatNum(srm.chiSquare, 4)) + '</strong></span>' +
          '<span>p-value: <strong class="mono">' + esc(formatPValue(srm.pValue)) + '</strong></span>' +
          '<span>Adequacy: <strong>' + esc(adequacyText) + '</strong></span>' +
        '</div>' +
      '</div>'
    );
  }

  function renderAttritionAndComplianceBlock(attrition, compliance) {
    if (!attrition && !compliance) return '';
    let attritionHtml = '';
    if (attrition && typeof attrition === 'object') {
      const diffPp = formatNum((attrition.attritionDiff || 0) * 100, 1) + ' pp';
      const overallAssigned = (attrition.assignedTreated || 0) + (attrition.assignedControl || 0);
      const overallAnalyzed = (attrition.analyzedTreated || 0) + (attrition.analyzedControl || 0);
      const overallMissing = (attrition.missingTreated || 0) + (attrition.missingControl || 0);

      let attrWarnHtml = '';
      if (attrition.severeAttritionFlag) {
        attrWarnHtml =
          '<div class="dec-notice dec-notice-error" role="alert">' +
            'Severe outcome attrition or differential missingness detected (arm difference ' + esc(diffPp) +
            ', overall ' + esc(formatPercent(attrition.overallAttritionRate, 1)) + '); causal recommendations blocked.' +
          '</div>';
      } else if (attrition.differentialAttritionWarning) {
        attrWarnHtml =
          '<div class="dec-notice dec-notice-warn" role="note">' +
            'Differential or elevated outcome attrition warning (arm difference ' + esc(diffPp) +
            ', overall ' + esc(formatPercent(attrition.overallAttritionRate, 1)) + '); interpret ITT estimate cautiously.' +
          '</div>';
      }

      attritionHtml =
        '<div class="dec-section" aria-label="Attrition and outcome missingness">' +
          '<h4>Attrition &amp; outcome completeness</h4>' +
          attrWarnHtml +
          '<div class="dec-table-wrap">' +
            '<table class="dec-table">' +
              '<thead>' +
                '<tr>' +
                  '<th scope="col">Arm</th>' +
                  '<th scope="col">Assigned (ITT)</th>' +
                  '<th scope="col">Analyzed</th>' +
                  '<th scope="col">Missing / excluded</th>' +
                  '<th scope="col">Attrition rate</th>' +
                '</tr>' +
              '</thead>' +
              '<tbody>' +
                '<tr>' +
                  '<td>Treated</td>' +
                  '<td class="mono">' + esc(String(attrition.assignedTreated)) + '</td>' +
                  '<td class="mono">' + esc(String(attrition.analyzedTreated)) + '</td>' +
                  '<td class="mono">' + esc(String(attrition.missingTreated)) + '</td>' +
                  '<td class="mono">' + esc(formatPercent(attrition.attritionRateTreated, 1)) + '</td>' +
                '</tr>' +
                '<tr>' +
                  '<td>Control</td>' +
                  '<td class="mono">' + esc(String(attrition.assignedControl)) + '</td>' +
                  '<td class="mono">' + esc(String(attrition.analyzedControl)) + '</td>' +
                  '<td class="mono">' + esc(String(attrition.missingControl)) + '</td>' +
                  '<td class="mono">' + esc(formatPercent(attrition.attritionRateControl, 1)) + '</td>' +
                '</tr>' +
                '<tr>' +
                  '<td>Overall</td>' +
                  '<td class="mono">' + esc(String(overallAssigned)) + '</td>' +
                  '<td class="mono">' + esc(String(overallAnalyzed)) + '</td>' +
                  '<td class="mono">' + esc(String(overallMissing)) + '</td>' +
                  '<td class="mono">' + esc(formatPercent(attrition.overallAttritionRate, 1)) + ' (diff ' + esc(diffPp) + ')</td>' +
                '</tr>' +
              '</tbody>' +
            '</table>' +
          '</div>' +
        '</div>';
    }

    let complianceHtml = '';
    if (compliance && typeof compliance === 'object') {
      complianceHtml =
        '<div class="dec-section" aria-label="Descriptive compliance summary">' +
          '<div class="dec-section-head">' +
            '<h4>Descriptive compliance</h4>' +
            '<span class="dec-badge dec-badge-neutral">Descriptive only (ITT preserved)</span>' +
          '</div>' +
          '<div class="dec-meta-strip">' +
            '<span>Treated compliance: <strong class="mono">' + esc(formatPercent(compliance.treatedComplianceRate, 1)) + '</strong></span>' +
            '<span>Control compliance: <strong class="mono">' + esc(formatPercent(compliance.controlComplianceRate, 1)) + '</strong></span>' +
            '<span>Overall compliance: <strong class="mono">' + esc(formatPercent(compliance.overallComplianceRate, 1)) + '</strong></span>' +
          '</div>' +
          '<p class="dec-note">' +
            escProse(
              compliance.note ||
              'Descriptive compliance summary only. Causal effect is estimated strictly by original randomized assignment (Intention-to-Treat), never per-protocol.'
            ) +
          '</p>' +
        '</div>';
    }

    return attritionHtml + complianceHtml;
  }

  function renderSecondaryOutcomesBlock(secondaryOutcomes) {
    if (!Array.isArray(secondaryOutcomes) || secondaryOutcomes.length === 0) return '';
    return (
      '<div class="dec-section" aria-label="Exploratory secondary outcomes">' +
        '<div class="dec-section-head">' +
          '<h4>Exploratory secondary outcomes</h4>' +
          '<span class="dec-badge dec-badge-warn">Exploratory (unadjusted for multiplicity)</span>' +
        '</div>' +
        '<div class="dec-table-wrap">' +
          '<table class="dec-table">' +
            '<thead>' +
              '<tr>' +
                '<th scope="col">Outcome</th>' +
                '<th scope="col">n (T / C)</th>' +
                '<th scope="col">ITT estimate</th>' +
                '<th scope="col">95% CI</th>' +
                '<th scope="col">p-value</th>' +
                '<th scope="col">Status</th>' +
              '</tr>' +
            '</thead>' +
            '<tbody>' +
              secondaryOutcomes.map(function (sec) {
                const status = sec.ok ? 'Exploratory' : ('Unavailable (' + String(sec.errorCode || 'error') + ')');
                return (
                  '<tr>' +
                    '<td>' + escProse(sec.column) + '</td>' +
                    '<td class="mono">' + esc(String(sec.nTreated ?? 0)) + ' / ' + esc(String(sec.nControl ?? 0)) + '</td>' +
                    '<td class="mono">' + esc(sec.ok ? formatSignedNum(sec.estimate, 3) : 'N/A') + '</td>' +
                    '<td class="mono">' + esc(sec.ok ? formatCiInterval(sec.ci95, 3) : 'N/A') + '</td>' +
                    '<td class="mono">' + esc(sec.ok ? formatPValue(sec.pValue) : 'N/A') + '</td>' +
                    '<td><span class="dec-cell-type">' + escProse(status) + '</span></td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>' +
        '<p class="dec-note">' + escProse(SECONDARY_OUTCOME_DISCLOSURE) + '</p>' +
      '</div>'
    );
  }

  function renderExperimentReceiptDetails(analysisResult) {
    const privacyNote = analysisResult.privacyNote ||
      'Plan and summary receipt only. Raw rows and unit identifiers stay in session memory and are excluded from exports.';
    return (
      '<details class="inspector-details exp-receipt-details">' +
        '<summary>Reproducible analysis receipt</summary>' +
        '<div class="dec-receipt-body">' +
          '<dl class="dec-kv-list">' +
            '<div><dt>Plan fingerprint</dt><dd class="mono">' + esc(shortHash(analysisResult.planFingerprint)) + '</dd></div>' +
            '<div><dt>Dataset SHA-256</dt><dd class="mono">' + esc(shortHash(analysisResult.datasetSha256)) + '</dd></div>' +
            '<div><dt>Analysis fingerprint</dt><dd class="mono">' + esc(shortHash(analysisResult.analysisFingerprint)) + '</dd></div>' +
            '<div><dt>Receipt version</dt><dd class="mono">' + esc(String(analysisResult.receiptVersion ?? 1)) + '</dd></div>' +
          '</dl>' +
          '<p class="dec-note">' + escProse(privacyNote) + '</p>' +
          '<div class="dec-actions">' +
            '<button type="button" class="soft-button" id="exp-export-receipt">Export sanitized analysis receipt</button>' +
          '</div>' +
        '</div>' +
      '</details>'
    );
  }

  function renderExperimentAnalysis(analysisResult, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const stale = Boolean(opts.stale);
    const staleCls = stale ? ' exp-stale' : '';

    if (!analysisResult || typeof analysisResult !== 'object') {
      return (
        '<section class="exp-analysis-panel dec-panel" aria-label="Experiment analysis">' +
          '<header class="dec-header">' +
            '<div class="dec-title-group">' +
              '<h3>Experiment analysis</h3>' +
              '<span class="dec-badge dec-badge-neutral">' + esc(EVIDENCE_BADGES.EXPERIMENT_ITT) + '</span>' +
            '</div>' +
          '</header>' +
          '<p class="dec-empty">Upload experiment outcomes and map unit ID, assignment, and primary outcome columns to run Intention-to-Treat analysis with pre-exclusion SRM checks.</p>' +
        '</section>'
      );
    }

    const staleBanner = stale
      ? '<div class="dec-stale-banner" role="alert">Experiment plan, dataset, or column mapping changed since this analysis ran. Re-run analysis to update.</div>'
      : '';

    // Hard-blocked / failed analysis
    if (!analysisResult.ok) {
      const errs = collectUniqueMessages(
        Array.isArray(analysisResult.errors) && analysisResult.errors.length > 0
          ? analysisResult.errors
          : analysisResult.blockReasons
      );
      if (errs.length === 0) {
        errs.push('Experiment analysis blocked by design or data-integrity gates.');
      }

      return (
        '<section class="exp-analysis-panel dec-panel' + staleCls + '" aria-label="Experiment analysis">' +
          '<header class="dec-header">' +
            '<div class="dec-title-group">' +
              '<h3>Experiment analysis</h3>' +
              '<div class="dec-badges">' +
                '<span class="dec-badge dec-badge-neutral">' + esc(EVIDENCE_BADGES.EXPERIMENT_ITT) + '</span>' +
                '<span class="dec-badge dec-badge-error">' + esc(EVIDENCE_BADGES.BLOCKED) + '</span>' +
                '<span class="dec-badge dec-badge-error">Blocked: validity concern</span>' +
              '</div>' +
            '</div>' +
          '</header>' +
          staleBanner +
          '<div class="dec-body' + staleCls + '">' +
            '<div class="dec-notice dec-notice-error" role="alert">' +
              '<div class="dec-notice-title">Analysis blocked</div>' +
              '<ul class="dec-list">' +
                errs.map(function (e) { return '<li>' + escProse(e) + '</li>'; }).join('') +
              '</ul>' +
            '</div>' +
            renderSrmBlock(analysisResult.srm) +
            renderAttritionAndComplianceBlock(analysisResult.attrition, analysisResult.compliance) +
            renderExperimentReceiptDetails(analysisResult) +
          '</div>' +
        '</section>'
      );
    }

    const statusMeta = DECISION_STATUS_META[analysisResult.decisionStatus] || {
      label: 'Inconclusive (CI includes 0)',
      cls: 'dec-badge-neutral'
    };

    const planSummary = analysisResult.planSummary || {};
    const outcomeUnit = planSummary.outcomeUnit || '';
    const primary = analysisResult.primary || {};
    const sig = analysisResult.significance || {};

    const blockedBanner = analysisResult.recommendationBlocked
      ? '<div class="dec-notice dec-notice-error" role="alert">' +
          '<div class="dec-section-head">' +
            '<div class="dec-notice-title">Recommendation blocked</div>' +
            '<span class="dec-badge dec-badge-error">' + esc(EVIDENCE_BADGES.BLOCKED) + '</span>' +
          '</div>' +
          '<ul class="dec-list">' +
            collectUniqueMessages(analysisResult.blockReasons).map(function (r) {
              return '<li>' + escProse(r) + '</li>';
            }).join('') +
          '</ul>' +
        '</div>'
      : '';

    const estStr = formatStatWithUnit(primary.estimate, outcomeUnit, 3, true);
    const ciStr = formatCiInterval(primary.ci95, 2);
    const seStr = formatNum(primary.se, 4);
    const dfStr = formatNum(primary.df, 2);
    const pStr = formatPValue(primary.pValue);
    const mdeStr = planSummary.mde !== undefined
      ? formatStatWithUnit(planSummary.mde, outcomeUnit, 3, false)
      : 'N/A';

    const ciIncludesZero = !sig.statisticallySignificant;
    const zeroGuardNote = ciIncludesZero
      ? '<p class="dec-note"><strong>Inconclusive interval:</strong> The 95% confidence interval includes 0; compatible with both positive and negative effects inside ' +
          '<span class="mono">' + esc(ciStr) + '</span>. Do not interpret this result as proof of zero effect.</p>'
      : '';

    const warnings = collectUniqueMessages(analysisResult.warnings);
    const assumptions = collectUniqueMessages(analysisResult.assumptions);

    return (
      '<section class="exp-analysis-panel dec-panel' + staleCls + '" aria-label="Experiment analysis">' +
        '<header class="dec-header">' +
          '<div class="dec-title-group">' +
            '<h3>' + escProse(planSummary.primaryOutcome || 'Primary outcome ITT analysis') + '</h3>' +
            '<div class="dec-badges">' +
              '<span class="dec-badge dec-badge-ok">' + esc(EVIDENCE_BADGES.EXPERIMENT_ITT) + '</span>' +
              '<span class="dec-badge ' + statusMeta.cls + '">' + esc(statusMeta.label) + '</span>' +
            '</div>' +
          '</div>' +
        '</header>' +
        staleBanner +
        '<div class="dec-body' + staleCls + '">' +
          blockedBanner +
          '<div class="dec-section" aria-label="Primary outcome ITT estimate">' +
            '<h4>Primary outcome ITT estimate</h4>' +
            '<div class="dec-stat-grid">' +
              '<div class="dec-stat dec-stat-primary">' +
                '<span class="dec-stat-label">ITT difference</span>' +
                '<strong class="dec-stat-val mono">' + esc(estStr) + '</strong>' +
              '</div>' +
              '<div class="dec-stat">' +
                '<span class="dec-stat-label">95% CI (statistical)</span>' +
                '<strong class="dec-stat-val mono">' + esc(ciStr) + '</strong>' +
              '</div>' +
              '<div class="dec-stat">' +
                '<span class="dec-stat-label">Welch SE</span>' +
                '<strong class="dec-stat-val mono">' + esc(seStr) + '</strong>' +
              '</div>' +
              '<div class="dec-stat">' +
                '<span class="dec-stat-label">df</span>' +
                '<strong class="dec-stat-val mono">' + esc(dfStr) + '</strong>' +
              '</div>' +
              '<div class="dec-stat">' +
                '<span class="dec-stat-label">Two-sided p-value</span>' +
                '<strong class="dec-stat-val mono">' + esc(pStr) + '</strong>' +
              '</div>' +
              '<div class="dec-stat">' +
                '<span class="dec-stat-label">Practical MDE</span>' +
                '<strong class="dec-stat-val mono">' + esc(mdeStr) + '</strong>' +
              '</div>' +
            '</div>' +
            '<div class="dec-meta-strip">' +
              '<span>' + escProse(planSummary.treatmentLabel || 'Treated') + ' mean: <strong class="mono">' + esc(formatNum(primary.meanTreated, 3)) + '</strong> (n=' + esc(String(primary.nTreated ?? 'N/A')) + ')</span>' +
              '<span>' + escProse(planSummary.controlLabel || 'Control') + ' mean: <strong class="mono">' + esc(formatNum(primary.meanControl, 3)) + '</strong> (n=' + esc(String(primary.nControl ?? 'N/A')) + ')</span>' +
              (planSummary.eligibility
                ? '<span>Eligibility criteria: <strong>' + escProse(planSummary.eligibility) + '</strong></span>'
                : '') +
              (planSummary.window
                ? '<span>Observation window: <strong>' + escProse(planSummary.window) + '</strong></span>'
                : '') +
            '</div>' +
            (analysisResult.interpretation
              ? '<p class="dec-interpretation">' + escProse(analysisResult.interpretation) + '</p>'
              : '') +
            zeroGuardNote +
          '</div>' +
          renderSrmBlock(analysisResult.srm) +
          renderAttritionAndComplianceBlock(analysisResult.attrition, analysisResult.compliance) +
          renderSecondaryOutcomesBlock(analysisResult.secondaryOutcomes) +
          (warnings.length > 0
            ? '<div class="dec-notice dec-notice-warn" role="note">' +
                '<div class="dec-notice-title">Warnings</div>' +
                '<ul class="dec-list">' +
                  warnings.map(function (w) { return '<li>' + escProse(w) + '</li>'; }).join('') +
                '</ul>' +
              '</div>'
            : '') +
          (assumptions.length > 0
            ? '<div class="dec-section"><h4>Assumptions</h4><ul class="dec-list">' +
                assumptions.map(function (a) { return '<li>' + escProse(a) + '</li>'; }).join('') +
              '</ul></div>'
            : '') +
          renderExperimentReceiptDetails(analysisResult) +
        '</div>' +
      '</section>'
    );
  }

  const api = Object.freeze({
    EVIDENCE_BADGES,
    STRUCTURAL_CAVEAT,
    SYNTHETIC_PREVIEW_NOTE,
    esc,
    sanitizeProse,
    formatNum,
    formatPValue,
    formatValue,
    formatDelta,
    renderDatasetProfile,
    renderEmpiricalResult,
    renderOptimizerResult,
    renderExperimentPlan,
    renderSyntheticAssignmentPreview,
    renderExperimentAnalysis
  });

  if (isNode) {
    module.exports = api;
  } else {
    root.CausalDecisionUI = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
