/* Pure, deterministic fixed-horizon two-arm randomized experiment planning,
 * seeded synthetic assignment preview, Sample Ratio Mismatch (SRM) diagnostics,
 * and Intention-to-Treat (ITT) analysis for Counterfactual (Phase 4B).
 * Zero-dependency UMD module (browser global: CausalExperiment, Node: module.exports).
 *
 * Statistical scope (v1):
 *   - Design: Two-arm fixed-horizon independently randomized units, numeric primary outcome.
 *   - Sizing: Equal 50/50 allocation normal approximation with two-sided alpha locked at 0.05
 *     (matching 95% confidence intervals). Attrition inflation reported separately.
 *   - Preview: Deterministic SHA-256 seeded assignment invariant to input row order, strictly
 *     for local planning previews (never assigns live users or rerandomizes uploaded data).
 *   - Analysis: Strict ITT by original randomized assignment reusing CausalEstimator.welchTwoSample.
 *     SRM Pearson chi-squared (df = 1) evaluated on all randomized units BEFORE outcome exclusions.
 *     Blocks clustered/repeated/sequential/adaptive designs, duplicate/conflicting unit IDs,
 *     invalid assignments, per-protocol substitution, peeking, serious SRM, severe attrition,
 *     zero variance, and tiny/underpowered conclusions.
 *
 * Privacy discipline:
 *   - Plans and analysis receipts contain summary metadata and statistics only.
 *   - Raw unit rows, raw cells, and raw unit identifiers remain strictly in session memory
 *     and are never written to receipts, exports, errors, or warnings.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;

  function getDatasetModule() {
    if (isNode) {
      return require('./dataset.js');
    }
    if (!root.CausalDataset) {
      throw new Error('CausalDataset must be loaded before CausalExperiment.');
    }
    return root.CausalDataset;
  }

  function getEstimatorModule() {
    if (isNode) {
      return require('./estimator.js');
    }
    if (!root.CausalEstimator) {
      throw new Error('CausalEstimator must be loaded before CausalExperiment.');
    }
    return root.CausalEstimator;
  }

  /* =========================================================================
   * 1. Constants & Frozen Thresholds
   * ========================================================================= */

  const EXPERIMENT_VERSION = '1.0.0';
  const PLAN_VERSION = 1;
  const RECEIPT_VERSION = 1;
  const LOCKED_ALPHA = 0.05;
  const LOCKED_ALLOCATION = 0.5;
  const SRM_ALERT_THRESHOLD = 0.01;
  const SRM_CAUTION_THRESHOLD = 0.05;

  const PRIVACY_NOTE =
    'Plan and summary receipt only. Raw unit rows and identifiers remain strictly in session memory and are excluded from exports.';

  const SYNTHETIC_PREVIEW_NOTE =
    'Local deterministic synthetic assignment preview for planning only. Never assigns live users or rerandomizes uploaded observations.';

  const UNVERIFIED_IMPORT_NOTE =
    'Imported experiment plans and receipts are unverified metadata only and do not authenticate empirical evidence.';

  const SECONDARY_OUTCOME_DISCLOSURE =
    'Exploratory secondary outcome without multiple-testing adjustment; do not use for confirmatory decisions.';

  const EXPERIMENT_THRESHOLDS = Object.freeze({
    LOCKED_ALPHA,
    LOCKED_ALLOCATION,
    SRM_ALERT_THRESHOLD,
    SRM_CAUTION_THRESHOLD,
    MIN_EXPECTED_SRM_COUNT: 5,
    TINY_SAMPLE_N_PER_ARM: 15,
    NORMAL_APPROX_SMALL_N_PER_ARM: 30,
    UNDERPOWERED_WARNING_RATIO: 0.8,
    FAR_BELOW_PLANNED_RATIO: 0.5,
    ATTRITION_DIFF_WARNING: 0.05,
    ATTRITION_DIFF_SEVERE: 0.1,
    OVERALL_ATTRITION_WARNING: 0.15,
    OVERALL_ATTRITION_SEVERE: 0.3,
    MAX_PREVIEW_UNITS: 50000
  });

  const SUPPORTED_DESIGN_TYPES = Object.freeze(['two_arm_fixed_horizon']);
  const UNSUPPORTED_DESIGN_TYPES = Object.freeze([
    'clustered',
    'repeated',
    'longitudinal',
    'sequential',
    'adaptive',
    'multi_arm'
  ]);
  const SUPPORTED_DESIGN_STRUCTURES = Object.freeze(['independent_units']);
  const UNSUPPORTED_DESIGN_STRUCTURES = new Set(UNSUPPORTED_DESIGN_TYPES);

  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  const MISSING_STRING_TOKENS = new Set([
    '',
    'na',
    'n/a',
    'null',
    'nan',
    'none',
    'undefined'
  ]);

  const COMPLIED_TRUE_TOKENS = new Set(['1', 'true', 'yes', 'y', 'complied']);
  const COMPLIED_FALSE_TOKENS = new Set(['0', 'false', 'no', 'n', 'noncomplied', 'non-complied']);

  const ALLOWED_PLAN_EXPORT_KEYS = Object.freeze([
    'ok',
    'planVersion',
    'experimentVersion',
    'plan',
    'sizing',
    'assumptions',
    'warnings',
    'planFingerprint',
    'createdAt',
    'privacyNote',
    'unverifiedImportNote'
  ]);

  const ALLOWED_ANALYSIS_EXPORT_KEYS = Object.freeze([
    'ok',
    'receiptVersion',
    'experimentVersion',
    'estimatorVersion',
    'analysisMode',
    'estimand',
    'planFingerprint',
    'datasetSha256',
    'analysisFingerprint',
    'planSummary',
    'mappingSummary',
    'sampleSummary',
    'srm',
    'attrition',
    'compliance',
    'primary',
    'secondaryOutcomes',
    'significance',
    'decisionStatus',
    'recommendationBlocked',
    'recommendationAllowed',
    'blockReasons',
    'interpretation',
    'assumptions',
    'warnings',
    'errors',
    'computedAt',
    'privacyNote',
    'unverifiedImportNote'
  ]);

  /* =========================================================================
   * Utility Helpers
   * ========================================================================= */

  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  function normalizeZero(n) {
    return n === 0 ? 0 : n;
  }

  function isPlainObject(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  function hasForbiddenKeyRecursive(value, seen) {
    if (value === null || typeof value !== 'object') return false;
    if (seen.has(value)) return false;
    seen.add(value);
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (hasForbiddenKeyRecursive(value[i], seen)) {
          seen.delete(value);
          return true;
        }
      }
      seen.delete(value);
      return false;
    }
    const names = Object.getOwnPropertyNames(value);
    for (let i = 0; i < names.length; i += 1) {
      const k = names[i];
      if (FORBIDDEN_KEYS.has(k) || FORBIDDEN_KEYS.has(k.trim())) {
        seen.delete(value);
        return true;
      }
      if (hasForbiddenKeyRecursive(value[k], seen)) {
        seen.delete(value);
        return true;
      }
    }
    seen.delete(value);
    return false;
  }

  function deepFreeze(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Object.isFrozen(obj)) return obj;
    Object.freeze(obj);
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i += 1) {
      deepFreeze(obj[keys[i]]);
    }
    return obj;
  }

  function sanitizeJsonClone(value, seen) {
    if (value === null || value === undefined) return null;
    const t = typeof value;
    if (t === 'boolean' || t === 'string') return value;
    if (t === 'number') return Number.isFinite(value) ? normalizeZero(value) : null;
    if (t !== 'object') return null;

    if (seen.has(value)) return null;
    seen.add(value);

    if (Array.isArray(value)) {
      const out = new Array(value.length);
      for (let i = 0; i < value.length; i += 1) {
        out[i] = sanitizeJsonClone(value[i], seen);
      }
      seen.delete(value);
      return out;
    }

    const out = {};
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (FORBIDDEN_KEYS.has(k)) continue;
      const v = value[k];
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      out[k] = sanitizeJsonClone(v, seen);
    }
    seen.delete(value);
    return out;
  }

  function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
  }

  function isMissingValue(raw) {
    if (raw === null || raw === undefined) return true;
    if (typeof raw === 'number') return Number.isNaN(raw);
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      return trimmed === '' || MISSING_STRING_TOKENS.has(trimmed.toLowerCase());
    }
    return false;
  }

  function canonicalToken(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'boolean') return raw ? 'true' : 'false';
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) return null;
      return String(normalizeZero(raw));
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed === '' || MISSING_STRING_TOKENS.has(trimmed.toLowerCase())) return null;
      return trimmed;
    }
    return null;
  }

  function formatCiBound(x) {
    if (typeof x !== 'number' || !Number.isFinite(x)) return 'N/A';
    return Number(x.toFixed(4)).toString();
  }

  function normalizeStringList(val) {
    if (val === undefined || val === null) return [];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return trimmed ? [trimmed] : [];
    }
    if (!Array.isArray(val)) return null;
    const out = [];
    const seen = new Set();
    for (let i = 0; i < val.length; i += 1) {
      if (!isNonEmptyString(val[i])) return null;
      const s = val[i].trim();
      if (!seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    }
    return out;
  }

  /* =========================================================================
   * 2. High-Precision erfc, Normal Quantile, and Chi-Squared (df = 1)
   * ========================================================================= */

  const SQRT_PI = Math.sqrt(Math.PI);
  const TWO_OVER_SQRT_PI = 2 / SQRT_PI;
  const SQRT_TWO_PI = Math.sqrt(2 * Math.PI);

  /**
   * High-precision complementary error function erfc(x), accurate to < 1e-14
   * across all real arguments:
   *  - Positive Kummer power series for |x| <= 1.25 (zero alternating cancellation)
   *  - Laplace continued fraction via Modified Lentz for |x| > 1.25 (all-positive terms)
   */
  function erfc(x) {
    if (typeof x !== 'number' || Number.isNaN(x)) {
      throw new RangeError('erfc requires a numeric argument (not NaN).');
    }
    if (x === 0) return 1;
    if (x === Infinity) return 0;
    if (x === -Infinity) return 2;
    if (x < 0) return normalizeZero(2 - erfc(-x));

    const x2 = x * x;

    if (x <= 1.25) {
      // Positive series: erf(x) = (2/sqrt(pi)) * exp(-x^2) * sum_{n>=0} (2^n * x^(2n+1)) / (2n+1)!!
      let term = x;
      let sum = x;
      for (let n = 1; n <= 200; n += 1) {
        term *= (2 * x2) / (2 * n + 1);
        sum += term;
        if (term <= sum * 1e-16) {
          break;
        }
      }
      const erfVal = TWO_OVER_SQRT_PI * Math.exp(-x2) * sum;
      const res = 1 - erfVal;
      return res < 0 ? 0 : res > 1 ? 1 : normalizeZero(res);
    }

    // Laplace continued fraction: erfc(x) = (exp(-x^2) / sqrt(pi)) / (x + (1/2)/(x + 1/(x + (3/2)/(x + ...))))
    const FPMIN = 1e-300;
    let f = x;
    let c = x;
    let d = 0;

    for (let k = 1; k <= 500; k += 1) {
      const a = 0.5 * k;
      d = x + a * d;
      if (Math.abs(d) < FPMIN) d = FPMIN;
      d = 1 / d;

      c = x + a / c;
      if (Math.abs(c) < FPMIN) c = FPMIN;

      const del = c * d;
      f *= del;
      if (Math.abs(del - 1) <= 1e-16) {
        break;
      }
    }

    const res = Math.exp(-x2) / (SQRT_PI * f);
    return res < 0 ? 0 : res > 1 ? 1 : normalizeZero(res);
  }

  // Acklam rational approximation coefficients for inverse standard normal CDF.
  const ACKLAM_A = [
    -3.969683028665376e1,
    2.209460984245205e2,
    -2.759285104469687e2,
    1.38357751867269e2,
    -3.066479806614716e1,
    2.506628277459239
  ];
  const ACKLAM_B = [
    -5.447609879822406e1,
    1.615858368580409e2,
    -1.556989798598866e2,
    6.680131188771972e1,
    -1.328068155288572e1
  ];
  const ACKLAM_C = [
    -7.784894002430293e-3,
    -3.223964580411365e-1,
    -2.400758277161838,
    -2.549732539343734,
    4.374664141464968,
    2.938163982698783
  ];
  const ACKLAM_D = [
    7.784695709041462e-3,
    3.224671290700398e-1,
    2.445134137142996,
    3.754408661907416
  ];
  const ACKLAM_P_LOW = 0.02425;
  const ACKLAM_P_HIGH = 1 - ACKLAM_P_LOW;

  /**
   * Inverse standard normal CDF Phi^{-1}(p) using Peter Acklam's rational
   * approximation (< 1.15e-9) refined by one Halley iteration (< 1e-15).
   */
  function normalQuantile(p) {
    if (typeof p !== 'number' || !Number.isFinite(p) || p <= 0 || p >= 1) {
      throw new RangeError('normalQuantile requires a finite probability strictly between 0 and 1.');
    }
    if (p === 0.5) return 0;

    let x;
    if (p < ACKLAM_P_LOW) {
      const q = Math.sqrt(-2 * Math.log(p));
      x =
        (((((ACKLAM_C[0] * q + ACKLAM_C[1]) * q + ACKLAM_C[2]) * q + ACKLAM_C[3]) * q + ACKLAM_C[4]) *
          q +
          ACKLAM_C[5]) /
        ((((ACKLAM_D[0] * q + ACKLAM_D[1]) * q + ACKLAM_D[2]) * q + ACKLAM_D[3]) * q + 1);
    } else if (p <= ACKLAM_P_HIGH) {
      const q = p - 0.5;
      const r = q * q;
      x =
        ((((((ACKLAM_A[0] * r + ACKLAM_A[1]) * r + ACKLAM_A[2]) * r + ACKLAM_A[3]) * r + ACKLAM_A[4]) *
          r +
          ACKLAM_A[5]) *
          q) /
        (((((ACKLAM_B[0] * r + ACKLAM_B[1]) * r + ACKLAM_B[2]) * r + ACKLAM_B[3]) * r + ACKLAM_B[4]) *
          r +
          1);
    } else {
      const q = Math.sqrt(-2 * Math.log(1 - p));
      x =
        -(
          (((((ACKLAM_C[0] * q + ACKLAM_C[1]) * q + ACKLAM_C[2]) * q + ACKLAM_C[3]) * q + ACKLAM_C[4]) *
            q +
            ACKLAM_C[5]) /
          ((((ACKLAM_D[0] * q + ACKLAM_D[1]) * q + ACKLAM_D[2]) * q + ACKLAM_D[3]) * q + 1)
        );
    }

    // One Halley refinement step lifts accuracy from ~1e-9 to full double precision (~1e-15)
    if (Math.abs(x) < 30) {
      const err = 0.5 * erfc(-x / Math.SQRT2) - p;
      const u = err * SQRT_TWO_PI * Math.exp(0.5 * x * x);
      const denom = 1 + 0.5 * x * u;
      if (Number.isFinite(u) && Number.isFinite(denom) && denom !== 0) {
        const refined = x - u / denom;
        if (Number.isFinite(refined)) {
          x = refined;
        }
      }
    }

    return normalizeZero(x);
  }

  /**
   * Exact upper-tail survival function P(X^2_1 >= chi2) = erfc(sqrt(chi2 / 2)).
   */
  function chiSquare1PValue(chi2) {
    if (typeof chi2 !== 'number' || Number.isNaN(chi2) || chi2 < 0) {
      throw new RangeError('chiSquare1PValue requires a non-negative number (not NaN).');
    }
    if (!Number.isFinite(chi2)) return 0;
    if (chi2 === 0) return 1;
    return erfc(Math.sqrt(chi2 / 2));
  }

  /* =========================================================================
   * 3. Experiment Planning & Normal-Approximation Power Sizing
   * ========================================================================= */

  function buildCanonicalPlanPayload(plan, sizing) {
    return {
      planVersion: PLAN_VERSION,
      designType: plan.designType,
      title: plan.title,
      objective: plan.objective,
      estimand: plan.estimand,
      randomizationUnit: plan.randomizationUnit,
      unitIdField: plan.unitIdField,
      eligibility: plan.eligibility,
      window: plan.window,
      primaryOutcome: plan.primaryOutcome,
      outcomeUnit: plan.outcomeUnit,
      treatmentLabel: plan.treatmentLabel,
      controlLabel: plan.controlLabel,
      alpha: plan.alpha,
      power: plan.power,
      allocation: plan.allocation,
      baselineSd: plan.baselineSd,
      mde: plan.mde,
      attritionRate: plan.attritionRate,
      eligibleUnitsPerDay: plan.eligibleUnitsPerDay,
      srmAlertThreshold: plan.srmAlertThreshold,
      guardrails: plan.guardrails,
      stoppingPolicy: plan.stoppingPolicy,
      missingnessPolicy: plan.missingnessPolicy,
      srmActionPolicy: plan.srmActionPolicy,
      secondaryOutcomes: plan.secondaryOutcomes.map((s) => s.name),
      sizingMethod: sizing.method,
      nPerArm: sizing.nPerArm,
      nTotal: sizing.nTotal,
      nPerArmWithAttrition: sizing.nPerArmWithAttrition,
      nTotalWithAttrition: sizing.nTotalWithAttrition
    };
  }

  function computePlanFingerprint(plan, sizing) {
    const Dataset = getDatasetModule();
    const payload = buildCanonicalPlanPayload(plan, sizing);
    return Dataset.canonicalFingerprint(payload, PLAN_VERSION);
  }

  function failPlan(errors) {
    const first = errors[0] || { code: 'INVALID_PLAN', field: 'spec', message: 'Invalid experiment plan.' };
    return deepFreeze({
      ok: false,
      planVersion: PLAN_VERSION,
      experimentVersion: EXPERIMENT_VERSION,
      errorCode: first.code,
      message: first.message,
      errors,
      plan: null,
      sizing: null,
      assumptions: [],
      warnings: [],
      planFingerprint: null,
      createdAt: null,
      privacyNote: PRIVACY_NOTE
    });
  }

  function planExperiment(spec) {
    if (!isPlainObject(spec)) {
      return failPlan([
        { code: 'INVALID_SPEC', field: 'spec', message: 'planExperiment requires a plain specification object.' }
      ]);
    }
    if (hasForbiddenKeyRecursive(spec, new WeakSet())) {
      return failPlan([
        {
          code: 'UNSAFE_INPUT',
          field: 'spec',
          message: 'Forbidden prototype keys are not permitted in experiment plan specifications.'
        }
      ]);
    }

    const errors = [];
    const warnings = [];

    // 1. Design type validation
    const designType = spec.designType === undefined ? 'two_arm_fixed_horizon' : spec.designType;
    if (typeof designType !== 'string' || designType !== 'two_arm_fixed_horizon') {
      errors.push({
        code: 'UNSUPPORTED_DESIGN_TYPE',
        field: 'designType',
        message:
          'Only "two_arm_fixed_horizon" independently randomized two-arm designs are supported in v1; clustered, repeated, longitudinal, sequential, adaptive, and multi-arm designs are explicitly excluded.'
      });
    }

    // 2. Locked alpha validation (two-sided 0.05 matching 95% CI)
    const alpha = spec.alpha === undefined ? LOCKED_ALPHA : spec.alpha;
    if (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha !== LOCKED_ALPHA) {
      errors.push({
        code: 'UNSUPPORTED_ALPHA',
        field: 'alpha',
        message:
          'Two-sided alpha is locked at 0.05 in v1 to match the 95% confidence interval; other alpha levels are unsupported.'
      });
    }

    // 3. Locked equal 50/50 allocation validation
    const allocation = spec.allocation === undefined ? LOCKED_ALLOCATION : spec.allocation;
    if (typeof allocation !== 'number' || !Number.isFinite(allocation) || allocation !== LOCKED_ALLOCATION) {
      errors.push({
        code: 'UNSUPPORTED_ALLOCATION',
        field: 'allocation',
        message: 'Equal 50/50 allocation is required in v1; unequal allocation sizing is not yet supported.'
      });
    }

    // 4. Numerical sizing parameters
    const baselineSd = spec.baselineSd;
    if (typeof baselineSd !== 'number' || !Number.isFinite(baselineSd) || baselineSd <= 0) {
      errors.push({
        code: 'INVALID_BASELINE_SD',
        field: 'baselineSd',
        message: 'baselineSd must be a finite number strictly greater than 0.'
      });
    }

    const mde = spec.mde;
    if (typeof mde !== 'number' || !Number.isFinite(mde) || mde <= 0) {
      errors.push({
        code: 'INVALID_MDE',
        field: 'mde',
        message: 'mde (practical minimum detectable effect) must be a finite number strictly greater than 0.'
      });
    }

    const power = spec.power;
    if (typeof power !== 'number' || !Number.isFinite(power) || power <= 0.05 || power >= 0.9999) {
      errors.push({
        code: 'INVALID_POWER',
        field: 'power',
        message: 'power must be a finite number strictly inside (0.05, 0.9999).'
      });
    }

    const attritionRate = spec.attritionRate === undefined || spec.attritionRate === null ? 0 : spec.attritionRate;
    if (
      typeof attritionRate !== 'number' ||
      !Number.isFinite(attritionRate) ||
      attritionRate < 0 ||
      attritionRate >= 0.9
    ) {
      errors.push({
        code: 'INVALID_ATTRITION_RATE',
        field: 'attritionRate',
        message: 'attritionRate must be a finite number in [0, 0.9).'
      });
    }

    let eligibleUnitsPerDay = null;
    if (spec.eligibleUnitsPerDay !== undefined && spec.eligibleUnitsPerDay !== null) {
      if (
        typeof spec.eligibleUnitsPerDay !== 'number' ||
        !Number.isFinite(spec.eligibleUnitsPerDay) ||
        spec.eligibleUnitsPerDay <= 0
      ) {
        errors.push({
          code: 'INVALID_ELIGIBLE_UNITS_PER_DAY',
          field: 'eligibleUnitsPerDay',
          message: 'eligibleUnitsPerDay, when supplied, must be a finite number strictly greater than 0.'
        });
      } else {
        eligibleUnitsPerDay = normalizeZero(spec.eligibleUnitsPerDay);
      }
    }

    const srmAlertThreshold =
      spec.srmAlertThreshold === undefined || spec.srmAlertThreshold === null
        ? SRM_ALERT_THRESHOLD
        : spec.srmAlertThreshold;
    if (
      typeof srmAlertThreshold !== 'number' ||
      !Number.isFinite(srmAlertThreshold) ||
      srmAlertThreshold <= 0 ||
      srmAlertThreshold > SRM_CAUTION_THRESHOLD
    ) {
      errors.push({
        code: 'INVALID_SRM_THRESHOLD',
        field: 'srmAlertThreshold',
        message: 'srmAlertThreshold must be a finite number in (0, 0.05].'
      });
    }

    // 5. Required plan metadata
    const requiredTextFields = [
      'objective',
      'estimand',
      'randomizationUnit',
      'primaryOutcome',
      'outcomeUnit',
      'treatmentLabel',
      'controlLabel'
    ];
    for (let i = 0; i < requiredTextFields.length; i += 1) {
      const f = requiredTextFields[i];
      if (!isNonEmptyString(spec[f])) {
        errors.push({
          code: 'MISSING_REQUIRED_METADATA',
          field: f,
          message: 'Required experiment plan field "' + f + '" must be a non-empty string.'
        });
      }
    }

    // Optional lists
    const guardrails = normalizeStringList(spec.guardrails);
    if (guardrails === null) {
      errors.push({
        code: 'INVALID_GUARDRAILS',
        field: 'guardrails',
        message: 'guardrails must be a non-empty string or array of non-empty strings.'
      });
    }

    const secondaryOutcomeNames = normalizeStringList(spec.secondaryOutcomes);
    if (secondaryOutcomeNames === null) {
      errors.push({
        code: 'INVALID_SECONDARY_OUTCOMES',
        field: 'secondaryOutcomes',
        message: 'secondaryOutcomes must be a non-empty string or array of non-empty strings.'
      });
    }

    if (errors.length > 0) {
      return failPlan(errors);
    }

    // 6. Normal-approximation two-arm equal-allocation sizing
    const zAlpha = normalQuantile(1 - LOCKED_ALPHA / 2);
    const zPower = normalQuantile(power);
    const rawNPerArm = (2 * baselineSd * baselineSd * Math.pow(zAlpha + zPower, 2)) / (mde * mde);

    if (!Number.isFinite(rawNPerArm) || rawNPerArm <= 0 || rawNPerArm > Number.MAX_SAFE_INTEGER / 4) {
      return failPlan([
        {
          code: 'SIZING_OVERFLOW',
          field: 'mde',
          message: 'Computed sample size exceeds safe integer bounds; check baselineSd and mde scale.'
        }
      ]);
    }

    const nPerArm = Math.ceil(rawNPerArm);
    const nTotal = 2 * nPerArm;
    const attritionAdjusted = attritionRate > 0;
    const nPerArmWithAttrition = attritionAdjusted ? Math.ceil(nPerArm / (1 - attritionRate)) : nPerArm;
    const nTotalWithAttrition = 2 * nPerArmWithAttrition;
    const attritionBufferPerArm = nPerArmWithAttrition - nPerArm;
    const attritionBufferTotal = nTotalWithAttrition - nTotal;

    const estimatedDays =
      eligibleUnitsPerDay !== null ? Math.ceil(nTotalWithAttrition / eligibleUnitsPerDay) : null;
    const estimatedDaysWithoutAttrition =
      eligibleUnitsPerDay !== null ? Math.ceil(nTotal / eligibleUnitsPerDay) : null;

    const secondaryOutcomes = secondaryOutcomeNames.map((name) => ({
      name,
      exploratory: true,
      multiplicityAdjusted: false,
      multiplicityDisclosure: SECONDARY_OUTCOME_DISCLOSURE
    }));

    const stoppingPolicy = isNonEmptyString(spec.stoppingPolicy)
      ? spec.stoppingPolicy.trim()
      : 'Fixed-horizon design: evaluate primary outcome once at planned horizon; no interim peeking or early stopping for significance.';

    const missingnessPolicy = isNonEmptyString(spec.missingnessPolicy)
      ? spec.missingnessPolicy.trim()
      : 'Strict Intention-to-Treat (ITT) denominator on all randomized units; report arm-level missingness and flag differential attrition.';

    const srmActionPolicy = isNonEmptyString(spec.srmActionPolicy)
      ? spec.srmActionPolicy.trim()
      : 'Block causal recommendations and investigate randomization/logging integrity whenever SRM p < ' +
        srmAlertThreshold +
        '.';

    const plan = {
      designType: 'two_arm_fixed_horizon',
      title: isNonEmptyString(spec.title) ? spec.title.trim() : null,
      objective: spec.objective.trim(),
      estimand: spec.estimand.trim(),
      randomizationUnit: spec.randomizationUnit.trim(),
      unitIdField: isNonEmptyString(spec.unitIdField) ? spec.unitIdField.trim() : null,
      eligibility: isNonEmptyString(spec.eligibility) ? spec.eligibility.trim() : null,
      window: isNonEmptyString(spec.window) ? spec.window.trim() : null,
      primaryOutcome: spec.primaryOutcome.trim(),
      outcomeUnit: spec.outcomeUnit.trim(),
      treatmentLabel: spec.treatmentLabel.trim(),
      controlLabel: spec.controlLabel.trim(),
      alpha: LOCKED_ALPHA,
      twoSided: true,
      power: normalizeZero(power),
      allocation: LOCKED_ALLOCATION,
      baselineSd: normalizeZero(baselineSd),
      mde: normalizeZero(mde),
      attritionRate: normalizeZero(attritionRate),
      eligibleUnitsPerDay,
      srmAlertThreshold: normalizeZero(srmAlertThreshold),
      guardrails,
      stoppingPolicy,
      missingnessPolicy,
      srmActionPolicy,
      secondaryOutcomes
    };

    const sizing = {
      method: 'normal_approximation_equal_arm',
      formula: 'nPerArm = ceil(2 * baselineSd^2 * (z_{1 - alpha/2} + z_power)^2 / mde^2)',
      alpha: LOCKED_ALPHA,
      power: normalizeZero(power),
      allocation: LOCKED_ALLOCATION,
      zAlpha,
      zPower,
      rawNPerArm,
      nPerArm,
      nTotal,
      attritionRate: normalizeZero(attritionRate),
      attritionAdjusted,
      nPerArmWithAttrition,
      nTotalWithAttrition,
      attritionBufferPerArm,
      attritionBufferTotal,
      eligibleUnitsPerDay,
      estimatedDays,
      estimatedDaysWithoutAttrition
    };

    const assumptions = [
      'Normal approximation sizing: nPerArm = ceil(2 * sigma^2 * (z_{1-alpha/2} + z_power)^2 / MDE^2) approximates exact noncentral t-distribution power; for small planned arms (n < 30/arm), exact t-based sizing requires slightly more units.',
      'Fixed-horizon no-peeking rule: analyze once after reaching the prespecified horizon; interim peeking or optional stopping inflates Type I error above alpha = 0.05.',
      'Independent randomization units (SUTVA): one row per randomized unit with no clustering, repeated measures, or cross-unit interference.',
      'Equal 50/50 random allocation with common planning standard deviation (baselineSd) across arms.',
      'Intention-to-Treat (ITT) primary analysis: estimate causal effect by original randomized assignment; never substitute per-protocol comparisons.'
    ];

    if (secondaryOutcomes.length > 0) {
      assumptions.push(
        'Secondary outcomes are strictly exploratory without multiple-testing adjustment; confirmatory decisions rely solely on the primary outcome.'
      );
    }

    if (nPerArm < EXPERIMENT_THRESHOLDS.TINY_SAMPLE_N_PER_ARM) {
      warnings.push(
        'Planned sample size per arm (' +
          nPerArm +
          ') is below 15; tiny samples cannot support high-confidence causal recommendations and normal approximation noticeably underestimates exact t-distribution sizing.'
      );
    } else if (nPerArm < EXPERIMENT_THRESHOLDS.NORMAL_APPROX_SMALL_N_PER_ARM) {
      warnings.push(
        'Planned sample size per arm (' +
          nPerArm +
          ') is below 30; normal-approximation sizing slightly underestimates exact noncentral t-distribution requirements.'
      );
    }

    if (guardrails.length === 0) {
      warnings.push(
        'No guardrail metrics were specified in the plan; prespecifying safety/quality guardrails is recommended before running any experiment.'
      );
    }

    if (attritionRate >= 0.2) {
      warnings.push(
        'Anticipated attrition rate (' +
          Math.round(attritionRate * 100) +
          '%) is high; inflating enrollment does not cure bias if missingness differs systematically between arms.'
      );
    }

    const planFingerprint = computePlanFingerprint(plan, sizing);
    const createdAt = new Date().toISOString();

    return deepFreeze({
      ok: true,
      planVersion: PLAN_VERSION,
      experimentVersion: EXPERIMENT_VERSION,
      plan,
      sizing,
      assumptions,
      warnings,
      planFingerprint,
      createdAt,
      privacyNote: PRIVACY_NOTE
    });
  }

  function isPlanStale(planResult, currentSpec) {
    if (!isPlainObject(planResult) || !planResult.ok || !isNonEmptyString(planResult.planFingerprint)) {
      return true;
    }
    const fresh = planExperiment(currentSpec);
    if (!fresh.ok) return true;
    return fresh.planFingerprint !== planResult.planFingerprint;
  }

  /* =========================================================================
   * 4. Deterministic Seeded Synthetic Assignment Preview
   * ========================================================================= */

  function previewSyntheticAssignment(unitIds, seed, allocation) {
    const alloc = allocation === undefined ? LOCKED_ALLOCATION : allocation;

    function failPreview(errorCode, message) {
      return deepFreeze({
        ok: false,
        errorCode,
        message,
        seed: null,
        allocation: null,
        total: 0,
        treatedCount: 0,
        controlCount: 0,
        observedTreatmentShare: null,
        assignments: null,
        isSyntheticPreview: true,
        inMemoryOnly: true,
        note: SYNTHETIC_PREVIEW_NOTE,
        privacyNote: PRIVACY_NOTE
      });
    }

    if (!Array.isArray(unitIds) || unitIds.length === 0) {
      return failPreview('INVALID_UNIT_IDS', 'unitIds must be a non-empty array of unique unit ID strings.');
    }
    if (unitIds.length > EXPERIMENT_THRESHOLDS.MAX_PREVIEW_UNITS) {
      return failPreview(
        'TOO_MANY_UNITS',
        'unitIds length (' +
          unitIds.length +
          ') exceeds maximum preview limit of ' +
          EXPERIMENT_THRESHOLDS.MAX_PREVIEW_UNITS +
          '.'
      );
    }

    let seedStr;
    if (typeof seed === 'string' && seed.trim().length > 0) {
      seedStr = seed;
    } else if (typeof seed === 'number' && Number.isFinite(seed)) {
      seedStr = String(normalizeZero(seed));
    } else {
      return failPreview('INVALID_SEED', 'seed must be a non-empty string or finite number.');
    }

    if (typeof alloc !== 'number' || !Number.isFinite(alloc) || alloc <= 0 || alloc >= 1) {
      return failPreview('INVALID_ALLOCATION', 'allocation must be a finite number strictly between 0 and 1.');
    }

    const Dataset = getDatasetModule();
    const seen = new Set();
    const assignments = new Array(unitIds.length);
    let treatedCount = 0;
    let controlCount = 0;

    for (let i = 0; i < unitIds.length; i += 1) {
      const rawId = unitIds[i];
      if (!isNonEmptyString(rawId)) {
        return failPreview(
          'INVALID_UNIT_ID',
          'Every unit ID must be a non-empty string (invalid entry at index ' + i + ').'
        );
      }
      const idKey = rawId.trim();
      if (seen.has(idKey)) {
        return failPreview(
          'DUPLICATE_UNIT_ID',
          'Duplicate unit ID detected in preview list; every unit ID must be unique.'
        );
      }
      seen.add(idKey);

      const digest = Dataset.sha256Hex(seedStr + ':' + rawId);
      const u = parseInt(digest.slice(0, 8), 16) / 0x100000000;
      const isTreated = u < alloc;
      if (isTreated) {
        treatedCount += 1;
      } else {
        controlCount += 1;
      }
      assignments[i] = {
        unitId: rawId,
        arm: isTreated ? 'treatment' : 'control',
        code: isTreated ? 1 : 0
      };
    }

    return deepFreeze({
      ok: true,
      seed: seedStr,
      allocation: normalizeZero(alloc),
      total: unitIds.length,
      treatedCount,
      controlCount,
      observedTreatmentShare: normalizeZero(treatedCount / unitIds.length),
      assignments,
      isSyntheticPreview: true,
      inMemoryOnly: true,
      note: SYNTHETIC_PREVIEW_NOTE,
      privacyNote: PRIVACY_NOTE
    });
  }

  /* =========================================================================
   * 5. Sample Ratio Mismatch (SRM) Check — Pearson Chi-Squared (df = 1)
   * ========================================================================= */

  function checkSRM(observedTreated, observedControl, expectedTreatmentShare, opts) {
    const share = expectedTreatmentShare === undefined ? LOCKED_ALLOCATION : expectedTreatmentShare;
    const options = isPlainObject(opts) ? opts : {};
    const alertThreshold =
      options.alertThreshold === undefined ? SRM_ALERT_THRESHOLD : options.alertThreshold;
    const cautionThreshold =
      options.cautionThreshold === undefined ? SRM_CAUTION_THRESHOLD : options.cautionThreshold;
    const minExpectedCount =
      options.minExpectedCount === undefined
        ? EXPERIMENT_THRESHOLDS.MIN_EXPECTED_SRM_COUNT
        : options.minExpectedCount;

    function failSRM(errorCode, message) {
      return deepFreeze({
        ok: false,
        errorCode,
        message,
        method: 'pearson_chi_square_gof',
        observedTreated: null,
        observedControl: null,
        total: null,
        expectedTreatmentShare: null,
        expectedControlShare: null,
        observedTreatmentShare: null,
        expectedTreated: null,
        expectedControl: null,
        chiSquare: null,
        df: 1,
        pValue: null,
        alertThreshold,
        cautionThreshold,
        adequateExpectedCounts: false,
        status: 'invalid',
        srmFlagged: false,
        limitations: [],
        warnings: []
      });
    }

    if (
      typeof observedTreated !== 'number' ||
      !Number.isInteger(observedTreated) ||
      observedTreated < 0
    ) {
      return failSRM('INVALID_COUNTS', 'observedTreated must be a non-negative finite integer.');
    }
    if (
      typeof observedControl !== 'number' ||
      !Number.isInteger(observedControl) ||
      observedControl < 0
    ) {
      return failSRM('INVALID_COUNTS', 'observedControl must be a non-negative finite integer.');
    }

    const total = observedTreated + observedControl;
    if (total <= 0) {
      return failSRM('EMPTY_COUNTS', 'Total randomized units (observedTreated + observedControl) must be > 0.');
    }

    if (typeof share !== 'number' || !Number.isFinite(share) || share <= 0 || share >= 1) {
      return failSRM(
        'INVALID_EXPECTED_SHARE',
        'expectedTreatmentShare must be a finite number strictly between 0 and 1.'
      );
    }

    if (
      typeof alertThreshold !== 'number' ||
      !Number.isFinite(alertThreshold) ||
      alertThreshold <= 0 ||
      alertThreshold >= 0.5
    ) {
      return failSRM('INVALID_THRESHOLD', 'alertThreshold must be a finite number in (0, 0.5).');
    }
    if (
      typeof cautionThreshold !== 'number' ||
      !Number.isFinite(cautionThreshold) ||
      cautionThreshold < alertThreshold ||
      cautionThreshold >= 0.5
    ) {
      return failSRM(
        'INVALID_THRESHOLD',
        'cautionThreshold must be a finite number in [alertThreshold, 0.5).'
      );
    }

    const expectedControlShare = 1 - share;
    const expectedTreated = total * share;
    const expectedControl = total * expectedControlShare;
    const adequateExpectedCounts =
      expectedTreated >= minExpectedCount && expectedControl >= minExpectedCount;

    const diffT = observedTreated - expectedTreated;
    const diffC = observedControl - expectedControl;
    const chiSquare = normalizeZero((diffT * diffT) / expectedTreated + (diffC * diffC) / expectedControl);
    const pValue = normalizeZero(chiSquare1PValue(chiSquare));
    const observedTreatmentShare = normalizeZero(observedTreated / total);

    const srmFlagged = pValue < alertThreshold;
    let status = 'pass';
    if (srmFlagged) {
      status = 'serious_mismatch';
    } else if (pValue < cautionThreshold) {
      status = 'caution';
    }

    const warnings = [];
    const limitations = [
      'Pearson chi-squared goodness-of-fit test (df = 1) checks aggregate allocation balance only; passing SRM does not guarantee absence of subtle covariate imbalance or logging bugs.'
    ];

    if (!adequateExpectedCounts) {
      const msg =
        'Expected count in at least one arm is below ' +
        minExpectedCount +
        ' (expectedTreated=' +
        expectedTreated.toFixed(2) +
        ', expectedControl=' +
        expectedControl.toFixed(2) +
        '); Pearson chi-squared asymptotic p-value is unreliable for small expected counts.';
      warnings.push(msg);
      limitations.push(msg);
    }

    if (status === 'serious_mismatch') {
      warnings.push(
        'Serious Sample Ratio Mismatch detected (p = ' +
          pValue.toExponential(3) +
          ' < ' +
          alertThreshold +
          '); causal recommendations are blocked until randomization and data pipeline integrity are verified.'
      );
    } else if (status === 'caution') {
      warnings.push(
        'Sample Ratio Mismatch caution (p = ' +
          pValue.toFixed(4) +
          ' < ' +
          cautionThreshold +
          '); inspect assignment logs and unit deduplication carefully.'
      );
    }

    return deepFreeze({
      ok: true,
      method: 'pearson_chi_square_gof',
      observedTreated,
      observedControl,
      total,
      expectedTreatmentShare: normalizeZero(share),
      expectedControlShare: normalizeZero(expectedControlShare),
      observedTreatmentShare,
      expectedTreated: normalizeZero(expectedTreated),
      expectedControl: normalizeZero(expectedControl),
      chiSquare,
      df: 1,
      pValue,
      alertThreshold: normalizeZero(alertThreshold),
      cautionThreshold: normalizeZero(cautionThreshold),
      adequateExpectedCounts,
      status,
      srmFlagged,
      limitations,
      warnings
    });
  }

  /* =========================================================================
   * 6. Fixed-Horizon ITT Experiment Analysis
   * ========================================================================= */

  function resolvePlanInput(planOrSpec) {
    if (!isPlainObject(planOrSpec)) {
      return {
        ok: false,
        errors: [
          {
            code: 'INVALID_PLAN',
            field: 'planOrSpec',
            message: 'analyzeExperiment requires a valid planExperiment result or plan specification object.'
          }
        ]
      };
    }
    if (hasForbiddenKeyRecursive(planOrSpec, new WeakSet())) {
      return {
        ok: false,
        errors: [
          {
            code: 'UNSAFE_INPUT',
            field: 'planOrSpec',
            message: 'Forbidden prototype keys are not permitted in plan input.'
          }
        ]
      };
    }

    if (hasOwn(planOrSpec, 'ok')) {
      if (planOrSpec.ok !== true || !isPlainObject(planOrSpec.plan) || !isPlainObject(planOrSpec.sizing)) {
        return {
          ok: false,
          errors:
            Array.isArray(planOrSpec.errors) && planOrSpec.errors.length > 0
              ? planOrSpec.errors.slice()
              : [
                  {
                    code: 'INVALID_PLAN',
                    field: 'planOrSpec',
                    message: 'Provided experiment plan is not valid; resolve plan validation errors before analysis.'
                  }
                ]
        };
      }
      // Re-validate canonical plan fields via planExperiment to guarantee no tampered plan bypasses gates
      const rechecked = planExperiment({
        designType: planOrSpec.plan.designType,
        title: planOrSpec.plan.title,
        objective: planOrSpec.plan.objective,
        estimand: planOrSpec.plan.estimand,
        randomizationUnit: planOrSpec.plan.randomizationUnit,
        unitIdField: planOrSpec.plan.unitIdField,
        eligibility: planOrSpec.plan.eligibility,
        window: planOrSpec.plan.window,
        primaryOutcome: planOrSpec.plan.primaryOutcome,
        outcomeUnit: planOrSpec.plan.outcomeUnit,
        treatmentLabel: planOrSpec.plan.treatmentLabel,
        controlLabel: planOrSpec.plan.controlLabel,
        alpha: planOrSpec.plan.alpha,
        power: planOrSpec.plan.power,
        allocation: planOrSpec.plan.allocation,
        baselineSd: planOrSpec.plan.baselineSd,
        mde: planOrSpec.plan.mde,
        attritionRate: planOrSpec.plan.attritionRate,
        eligibleUnitsPerDay: planOrSpec.plan.eligibleUnitsPerDay,
        srmAlertThreshold: planOrSpec.plan.srmAlertThreshold,
        guardrails: planOrSpec.plan.guardrails,
        stoppingPolicy: planOrSpec.plan.stoppingPolicy,
        missingnessPolicy: planOrSpec.plan.missingnessPolicy,
        srmActionPolicy: planOrSpec.plan.srmActionPolicy,
        secondaryOutcomes: Array.isArray(planOrSpec.plan.secondaryOutcomes)
          ? planOrSpec.plan.secondaryOutcomes.map((s) => (typeof s === 'string' ? s : s && s.name))
          : []
      });
      return rechecked;
    }

    return planExperiment(planOrSpec);
  }

  function buildCanonicalMappingSummary(mapping) {
    const secondary = Array.isArray(mapping.secondaryOutcomeColumns)
      ? mapping.secondaryOutcomeColumns.slice()
      : [];
    return {
      unitIdColumn: mapping.unitIdColumn || null,
      assignmentColumn: mapping.assignmentColumn || null,
      treatedValue: canonicalToken(mapping.treatedValue),
      controlValue: canonicalToken(mapping.controlValue),
      outcomeColumn: mapping.outcomeColumn || null,
      secondaryOutcomeColumns: secondary,
      complianceColumn: mapping.complianceColumn || null,
      compliedValue:
        mapping.compliedValue !== undefined && mapping.compliedValue !== null
          ? canonicalToken(mapping.compliedValue)
          : null,
      designStructure: mapping.designStructure || 'independent_units',
      strictAssignment: mapping.strictAssignment !== false
    };
  }

  function computeAnalysisFingerprint(planFingerprint, datasetSha256, mappingSummary) {
    const Dataset = getDatasetModule();
    const Estimator = getEstimatorModule();
    return Dataset.canonicalFingerprint(
      {
        receiptVersion: RECEIPT_VERSION,
        experimentVersion: EXPERIMENT_VERSION,
        estimatorVersion: Estimator.ESTIMATOR_VERSION,
        analysisMode: 'ITT',
        planFingerprint: planFingerprint || null,
        datasetSha256: datasetSha256 || null,
        mappingSummary
      },
      RECEIPT_VERSION
    );
  }

  function parseComplianceCell(raw, compliedToken) {
    if (isMissingValue(raw)) return 'missing';
    const tok = canonicalToken(raw);
    if (tok === null) return 'missing';
    if (compliedToken !== null) {
      return tok === compliedToken ? 'complied' : 'noncomplied';
    }
    const lower = tok.toLowerCase();
    if (COMPLIED_TRUE_TOKENS.has(lower)) return 'complied';
    if (COMPLIED_FALSE_TOKENS.has(lower)) return 'noncomplied';
    return 'unrecognized';
  }

  function analyzeExperiment(dataset, planOrSpec, mapping) {
    const Dataset = getDatasetModule();
    const Estimator = getEstimatorModule();
    const computedAt = new Date().toISOString();

    const errors = [];
    const warnings = [];
    const blockReasons = [];

    const datasetValid =
      isPlainObject(dataset) &&
      Array.isArray(dataset.columns) &&
      Array.isArray(dataset.rows) &&
      isNonEmptyString(dataset.rawSha256);

    if (!datasetValid) {
      errors.push({
        code: 'INVALID_DATASET',
        field: 'dataset',
        message: 'analyzeExperiment requires a parsed dataset from CausalDataset.parseCSV or parseJSON.'
      });
    }

    const planRes = resolvePlanInput(planOrSpec);
    if (!planRes.ok) {
      for (let i = 0; i < planRes.errors.length; i += 1) {
        errors.push(planRes.errors[i]);
      }
    }

    if (!isPlainObject(mapping)) {
      errors.push({
        code: 'INVALID_MAPPING',
        field: 'mapping',
        message: 'analyzeExperiment requires a plain mapping object.'
      });
    } else if (hasForbiddenKeyRecursive(mapping, new WeakSet())) {
      errors.push({
        code: 'UNSAFE_INPUT',
        field: 'mapping',
        message: 'Forbidden prototype keys are not permitted in mapping.'
      });
    }

    const safeMapping = isPlainObject(mapping) ? mapping : {};
    const mappingSummary = buildCanonicalMappingSummary(safeMapping);
    const planFingerprint = planRes.ok ? planRes.planFingerprint : null;
    const datasetSha256 = datasetValid ? dataset.rawSha256 : null;
    const analysisFingerprint = computeAnalysisFingerprint(planFingerprint, datasetSha256, mappingSummary);

    const planSummary = planRes.ok
      ? {
          designType: planRes.plan.designType,
          objective: planRes.plan.objective,
          estimand: planRes.plan.estimand,
          randomizationUnit: planRes.plan.randomizationUnit,
          eligibility: planRes.plan.eligibility,
          window: planRes.plan.window,
          primaryOutcome: planRes.plan.primaryOutcome,
          outcomeUnit: planRes.plan.outcomeUnit,
          treatmentLabel: planRes.plan.treatmentLabel,
          controlLabel: planRes.plan.controlLabel,
          alpha: planRes.plan.alpha,
          power: planRes.plan.power,
          allocation: planRes.plan.allocation,
          baselineSd: planRes.plan.baselineSd,
          mde: planRes.plan.mde,
          plannedNPerArm: planRes.sizing.nPerArm,
          plannedNTotal: planRes.sizing.nTotal,
          plannedNPerArmWithAttrition: planRes.sizing.nPerArmWithAttrition,
          plannedNTotalWithAttrition: planRes.sizing.nTotalWithAttrition,
          srmAlertThreshold: planRes.plan.srmAlertThreshold
        }
      : null;

    function buildBlockedResult(partial) {
      const mergedErrors = errors.slice();
      const reasons = blockReasons.slice();
      for (let i = 0; i < mergedErrors.length; i += 1) {
        if (reasons.indexOf(mergedErrors[i].message) === -1) {
          reasons.push(mergedErrors[i].message);
        }
      }
      return deepFreeze(
        Object.assign(
          {
            ok: false,
            receiptVersion: RECEIPT_VERSION,
            experimentVersion: EXPERIMENT_VERSION,
            estimatorVersion: Estimator.ESTIMATOR_VERSION,
            analysisMode: 'ITT',
            estimand: planRes.ok ? planRes.plan.estimand : null,
            planFingerprint,
            datasetSha256,
            analysisFingerprint,
            planSummary,
            mappingSummary,
            sampleSummary: null,
            srm: null,
            attrition: null,
            compliance: null,
            primary: null,
            secondaryOutcomes: [],
            significance: null,
            decisionStatus: 'blocked_validity',
            recommendationBlocked: true,
            recommendationAllowed: false,
            blockReasons: reasons,
            interpretation:
              'Experiment analysis blocked: ' +
              (mergedErrors[0] ? mergedErrors[0].message : 'validity or design gate failed.'),
            assumptions: [],
            warnings,
            errors: mergedErrors,
            computedAt,
            privacyNote: PRIVACY_NOTE,
            unverifiedImportNote: UNVERIFIED_IMPORT_NOTE
          },
          partial || {}
        )
      );
    }

    // Hard design & methodology blocks on mapping
    if (safeMapping.usePerProtocol === true) {
      errors.push({
        code: 'PER_PROTOCOL_FORBIDDEN',
        field: 'mapping.usePerProtocol',
        message:
          'Per-protocol causal substitution breaks randomization and introduces selection bias; ITT analysis by original randomized assignment is required.'
      });
    }

    if (safeMapping.interimLook === true || safeMapping.allowPeeking === true) {
      errors.push({
        code: 'PEEKING_FORBIDDEN',
        field: 'mapping.interimLook',
        message:
          'Interim peeking and early stopping are unsupported in fixed-horizon experiments because optional stopping inflates Type I error.'
      });
    }

    const designStructure =
      safeMapping.designStructure === undefined ? 'independent_units' : safeMapping.designStructure;
    if (
      typeof designStructure !== 'string' ||
      UNSUPPORTED_DESIGN_STRUCTURES.has(designStructure) ||
      designStructure !== 'independent_units'
    ) {
      errors.push({
        code: 'UNSUPPORTED_DESIGN_STRUCTURE',
        field: 'mapping.designStructure',
        message:
          'Only "independent_units" designs (one row per randomized unit) are supported; clustered, repeated, longitudinal, sequential, adaptive, and multi-arm designs are blocked.'
      });
    }

    if (errors.length > 0) {
      return buildBlockedResult();
    }

    // Column & coding validation
    const colSet = new Set(dataset.columns);
    const { unitIdColumn, assignmentColumn, outcomeColumn, complianceColumn } = safeMapping;

    if (!isNonEmptyString(unitIdColumn) || !colSet.has(unitIdColumn)) {
      errors.push({
        code: 'INVALID_UNIT_ID_COLUMN',
        field: 'mapping.unitIdColumn',
        message: 'mapping.unitIdColumn must reference an existing column in the dataset.'
      });
    }
    if (!isNonEmptyString(assignmentColumn) || !colSet.has(assignmentColumn)) {
      errors.push({
        code: 'INVALID_ASSIGNMENT_COLUMN',
        field: 'mapping.assignmentColumn',
        message: 'mapping.assignmentColumn must reference an existing column in the dataset.'
      });
    }
    if (!isNonEmptyString(outcomeColumn) || !colSet.has(outcomeColumn)) {
      errors.push({
        code: 'INVALID_OUTCOME_COLUMN',
        field: 'mapping.outcomeColumn',
        message: 'mapping.outcomeColumn must reference an existing column in the dataset.'
      });
    }

    const primaryCols = [unitIdColumn, assignmentColumn, outcomeColumn].filter(Boolean);
    if (new Set(primaryCols).size !== primaryCols.length) {
      errors.push({
        code: 'DUPLICATE_MAPPED_COLUMNS',
        field: 'mapping',
        message: 'unitIdColumn, assignmentColumn, and outcomeColumn must be distinct columns.'
      });
    }

    if (complianceColumn !== undefined && complianceColumn !== null) {
      if (!isNonEmptyString(complianceColumn) || !colSet.has(complianceColumn)) {
        errors.push({
          code: 'INVALID_COMPLIANCE_COLUMN',
          field: 'mapping.complianceColumn',
          message: 'mapping.complianceColumn, when supplied, must reference an existing dataset column.'
        });
      } else if (
        complianceColumn === unitIdColumn ||
        complianceColumn === assignmentColumn ||
        complianceColumn === outcomeColumn
      ) {
        errors.push({
          code: 'DUPLICATE_MAPPED_COLUMNS',
          field: 'mapping.complianceColumn',
          message: 'mapping.complianceColumn must be distinct from unitIdColumn, assignmentColumn, and outcomeColumn.'
        });
      }
    }

    const treatedTok = canonicalToken(safeMapping.treatedValue);
    const controlTok = canonicalToken(safeMapping.controlValue);
    if (treatedTok === null || controlTok === null) {
      errors.push({
        code: 'INVALID_TREATMENT_CODING',
        field: 'mapping.treatedValue',
        message: 'Both treatedValue and controlValue must be non-missing primitive values.'
      });
    } else if (treatedTok === controlTok) {
      errors.push({
        code: 'INVALID_TREATMENT_CODING',
        field: 'mapping.controlValue',
        message: 'treatedValue and controlValue must be distinct.'
      });
    }

    let secondaryCols = [];
    if (safeMapping.secondaryOutcomeColumns !== undefined && safeMapping.secondaryOutcomeColumns !== null) {
      if (!Array.isArray(safeMapping.secondaryOutcomeColumns)) {
        errors.push({
          code: 'INVALID_SECONDARY_OUTCOME_COLUMNS',
          field: 'mapping.secondaryOutcomeColumns',
          message: 'mapping.secondaryOutcomeColumns must be an array of column names.'
        });
      } else {
        const secSeen = new Set();
        for (let i = 0; i < safeMapping.secondaryOutcomeColumns.length; i += 1) {
          const c = safeMapping.secondaryOutcomeColumns[i];
          if (!isNonEmptyString(c) || !colSet.has(c)) {
            errors.push({
              code: 'INVALID_SECONDARY_OUTCOME_COLUMNS',
              field: 'mapping.secondaryOutcomeColumns',
              message: 'Every secondary outcome column must reference an existing dataset column.'
            });
            break;
          }
          if (c === unitIdColumn || c === assignmentColumn || c === outcomeColumn || c === complianceColumn) {
            errors.push({
              code: 'DUPLICATE_MAPPED_COLUMNS',
              field: 'mapping.secondaryOutcomeColumns',
              message: 'Secondary outcome columns must be distinct from primary mapped columns.'
            });
            break;
          }
          if (!secSeen.has(c)) {
            secSeen.add(c);
            secondaryCols.push(c);
          }
        }
      }
    }

    if (dataset.rows.length === 0) {
      errors.push({
        code: 'EMPTY_DATASET',
        field: 'dataset.rows',
        message: 'Dataset contains zero rows.'
      });
    }

    if (errors.length > 0) {
      return buildBlockedResult();
    }

    // Single deterministic scan over all rows (strict ITT denominator BEFORE outcome exclusions!)
    const strictAssignment = safeMapping.strictAssignment !== false;
    const compliedTok =
      safeMapping.compliedValue !== undefined && safeMapping.compliedValue !== null
        ? canonicalToken(safeMapping.compliedValue)
        : null;

    const seenUnitArms = new Map();
    let missingUnitIdCount = 0;
    let duplicateUnitIdCount = 0;
    let conflictingAssignmentUnitCount = 0;

    let missingAssignmentCount = 0;
    let invalidAssignmentCount = 0;

    let assignedTreated = 0;
    let assignedControl = 0;

    let missingOutcomeTreated = 0;
    let missingOutcomeControl = 0;
    let nonNumericOutcomeTreated = 0;
    let nonNumericOutcomeControl = 0;

    const treatedOutcomes = [];
    const controlOutcomes = [];

    const complianceStats = complianceColumn
      ? {
          treated: { complied: 0, noncomplied: 0, missing: 0, unrecognized: 0 },
          control: { complied: 0, noncomplied: 0, missing: 0, unrecognized: 0 }
        }
      : null;

    const secondaryBuckets = secondaryCols.map((col) => ({
      column: col,
      treated: [],
      control: [],
      missingTreated: 0,
      missingControl: 0,
      nonNumericTreated: 0,
      nonNumericControl: 0
    }));

    const rows = dataset.rows;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];

      // 1. Unit ID uniqueness check
      const rawUnit = row[unitIdColumn];
      const unitTok = isMissingValue(rawUnit) ? null : String(rawUnit).trim();
      if (unitTok === null || unitTok === '') {
        missingUnitIdCount += 1;
      }

      // 2. Assignment check
      const rawArm = row[assignmentColumn];
      let armCode = null; // 1 = treated, 0 = control
      if (isMissingValue(rawArm)) {
        missingAssignmentCount += 1;
      } else {
        const armTok = canonicalToken(rawArm);
        if (armTok === treatedTok) {
          armCode = 1;
        } else if (armTok === controlTok) {
          armCode = 0;
        } else {
          invalidAssignmentCount += 1;
        }
      }

      if (unitTok !== null && unitTok !== '') {
        if (seenUnitArms.has(unitTok)) {
          duplicateUnitIdCount += 1;
          const prevArm = seenUnitArms.get(unitTok);
          if (prevArm !== armCode) {
            conflictingAssignmentUnitCount += 1;
          }
          continue;
        }
        seenUnitArms.set(unitTok, armCode);
      }

      if (armCode === null) {
        continue;
      }

      // Count in ITT randomized denominator BEFORE outcome inspection
      if (armCode === 1) {
        assignedTreated += 1;
      } else {
        assignedControl += 1;
      }

      // 3. Outcome numeric parsing (no silent zero coercion)
      const parsedY = Dataset.parseStrictNumber(row[outcomeColumn]);
      if (parsedY.valid) {
        if (armCode === 1) {
          treatedOutcomes.push(parsedY.value);
        } else {
          controlOutcomes.push(parsedY.value);
        }
      } else if (parsedY.missing) {
        if (armCode === 1) {
          missingOutcomeTreated += 1;
        } else {
          missingOutcomeControl += 1;
        }
      } else {
        if (armCode === 1) {
          nonNumericOutcomeTreated += 1;
        } else {
          nonNumericOutcomeControl += 1;
        }
      }

      // 4. Optional descriptive compliance tracking (never alters ITT arm!)
      if (complianceStats) {
        const bucket = armCode === 1 ? complianceStats.treated : complianceStats.control;
        const cState = parseComplianceCell(row[complianceColumn], compliedTok);
        bucket[cState] += 1;
      }

      // 5. Optional exploratory secondary outcomes (strictly by original ITT arm!)
      for (let s = 0; s < secondaryBuckets.length; s += 1) {
        const sb = secondaryBuckets[s];
        const parsedSec = Dataset.parseStrictNumber(row[sb.column]);
        if (parsedSec.valid) {
          if (armCode === 1) sb.treated.push(parsedSec.value);
          else sb.control.push(parsedSec.value);
        } else if (parsedSec.missing) {
          if (armCode === 1) sb.missingTreated += 1;
          else sb.missingControl += 1;
        } else {
          if (armCode === 1) sb.nonNumericTreated += 1;
          else sb.nonNumericControl += 1;
        }
      }
    }

    const totalRows = rows.length;
    const totalAssigned = assignedTreated + assignedControl;
    const analyzedTreated = treatedOutcomes.length;
    const analyzedControl = controlOutcomes.length;
    const excludedTreated = missingOutcomeTreated + nonNumericOutcomeTreated;
    const excludedControl = missingOutcomeControl + nonNumericOutcomeControl;

    const sampleSummary = {
      totalRows,
      uniqueUnits: seenUnitArms.size,
      missingUnitIdCount,
      duplicateUnitIdCount,
      conflictingAssignmentUnitCount,
      missingAssignmentCount,
      invalidAssignmentCount,
      assignedTreated,
      assignedControl,
      totalAssigned,
      analyzedTreated,
      analyzedControl,
      totalAnalyzed: analyzedTreated + analyzedControl,
      excludedTreated,
      excludedControl,
      missingOutcomeTreated,
      missingOutcomeControl,
      nonNumericOutcomeTreated,
      nonNumericOutcomeControl
    };

    // Integrity hard blocks (privacy-safe: never mention raw unit IDs or raw cell text!)
    if (missingUnitIdCount > 0) {
      errors.push({
        code: 'MISSING_UNIT_ID',
        field: 'mapping.unitIdColumn',
        message:
          missingUnitIdCount +
          ' row(s) have missing unit identifiers; every randomized unit must have a valid unique ID.'
      });
    }
    if (duplicateUnitIdCount > 0) {
      errors.push({
        code: 'DUPLICATE_UNIT_ID',
        field: 'mapping.unitIdColumn',
        message:
          'Detected ' +
          duplicateUnitIdCount +
          ' duplicate unit ID row(s)' +
          (conflictingAssignmentUnitCount > 0
            ? ' including ' + conflictingAssignmentUnitCount + ' with conflicting arm assignments'
            : '') +
          '; fixed-horizon ITT requires exactly one row per randomized unit.'
      });
    }
    if (strictAssignment && (missingAssignmentCount > 0 || invalidAssignmentCount > 0)) {
      errors.push({
        code: 'INVALID_ASSIGNMENT_VALUE',
        field: 'mapping.assignmentColumn',
        message:
          'Found ' +
          (missingAssignmentCount + invalidAssignmentCount) +
          ' row(s) with missing (' +
          missingAssignmentCount +
          ') or unrecognized (' +
          invalidAssignmentCount +
          ') randomized assignment values; resolve assignment coding before ITT analysis.'
      });
    }
    if (totalAssigned === 0) {
      errors.push({
        code: 'NO_VALID_ASSIGNMENTS',
        field: 'mapping.assignmentColumn',
        message: 'No rows matched the specified treatment or control assignment values.'
      });
    }

    if (errors.length > 0) {
      return buildBlockedResult({ sampleSummary });
    }

    if (nonNumericOutcomeTreated + nonNumericOutcomeControl > 0) {
      warnings.push(
        'Excluded ' +
          (nonNumericOutcomeTreated + nonNumericOutcomeControl) +
          ' row(s) with non-numeric primary outcome values (no zero coercion applied).'
      );
    }

    // SRM evaluated strictly BEFORE outcome exclusions
    const srm = checkSRM(assignedTreated, assignedControl, planRes.plan.allocation, {
      alertThreshold: planRes.plan.srmAlertThreshold
    });
    if (srm.warnings.length > 0) {
      for (let i = 0; i < srm.warnings.length; i += 1) {
        warnings.push(srm.warnings[i]);
      }
    }

    // Attrition / missingness diagnostics per arm
    const attritionRateTreated = assignedTreated > 0 ? excludedTreated / assignedTreated : 0;
    const attritionRateControl = assignedControl > 0 ? excludedControl / assignedControl : 0;
    const overallAttritionRate = totalAssigned > 0 ? (excludedTreated + excludedControl) / totalAssigned : 0;
    const attritionDiff = Math.abs(attritionRateTreated - attritionRateControl);
    const differentialAttritionWarning =
      attritionDiff >= EXPERIMENT_THRESHOLDS.ATTRITION_DIFF_WARNING ||
      overallAttritionRate >= EXPERIMENT_THRESHOLDS.OVERALL_ATTRITION_WARNING;
    const severeAttritionFlag =
      attritionDiff >= EXPERIMENT_THRESHOLDS.ATTRITION_DIFF_SEVERE ||
      overallAttritionRate >= EXPERIMENT_THRESHOLDS.OVERALL_ATTRITION_SEVERE;

    const attrition = {
      assignedTreated,
      assignedControl,
      analyzedTreated,
      analyzedControl,
      missingTreated: excludedTreated,
      missingControl: excludedControl,
      missingOutcomeTreated,
      missingOutcomeControl,
      nonNumericOutcomeTreated,
      nonNumericOutcomeControl,
      attritionRateTreated: normalizeZero(attritionRateTreated),
      attritionRateControl: normalizeZero(attritionRateControl),
      overallAttritionRate: normalizeZero(overallAttritionRate),
      attritionDiff: normalizeZero(attritionDiff),
      differentialAttritionWarning,
      severeAttritionFlag
    };

    if (severeAttritionFlag) {
      warnings.push(
        'Severe outcome attrition/missingness detected (treated=' +
          (attritionRateTreated * 100).toFixed(1) +
          '%, control=' +
          (attritionRateControl * 100).toFixed(1) +
          '%, diff=' +
          (attritionDiff * 100).toFixed(1) +
          ' pp); causal recommendations are blocked due to potential attrition bias.'
      );
    } else if (differentialAttritionWarning) {
      warnings.push(
        'Outcome attrition/missingness warning (treated=' +
          (attritionRateTreated * 100).toFixed(1) +
          '%, control=' +
          (attritionRateControl * 100).toFixed(1) +
          '%, diff=' +
          (attritionDiff * 100).toFixed(1) +
          ' pp); interpret ITT estimate cautiously.'
      );
    }

    // Descriptive compliance report (strictly descriptive, NEVER substitutes for ITT)
    let compliance = null;
    if (complianceStats) {
      const tKnown = complianceStats.treated.complied + complianceStats.treated.noncomplied;
      const cKnown = complianceStats.control.complied + complianceStats.control.noncomplied;
      const allKnown = tKnown + cKnown;
      compliance = {
        column: complianceColumn,
        descriptiveOnly: true,
        note:
          'Descriptive compliance summary only. Causal effect is estimated strictly by original randomized assignment (Intention-to-Treat); per-protocol substitution is prohibited.',
        treatedComplied: complianceStats.treated.complied,
        treatedNoncomplied: complianceStats.treated.noncomplied,
        treatedMissing: complianceStats.treated.missing,
        treatedUnrecognized: complianceStats.treated.unrecognized,
        treatedComplianceRate: tKnown > 0 ? normalizeZero(complianceStats.treated.complied / tKnown) : null,
        controlComplied: complianceStats.control.complied,
        controlNoncomplied: complianceStats.control.noncomplied,
        controlMissing: complianceStats.control.missing,
        controlUnrecognized: complianceStats.control.unrecognized,
        controlComplianceRate: cKnown > 0 ? normalizeZero(complianceStats.control.complied / cKnown) : null,
        overallComplianceRate:
          allKnown > 0
            ? normalizeZero((complianceStats.treated.complied + complianceStats.control.complied) / allKnown)
            : null
      };
    }

    // Primary ITT contrast via CausalEstimator.welchTwoSample
    const welch = Estimator.welchTwoSample(treatedOutcomes, controlOutcomes, { alpha: LOCKED_ALPHA });

    // Exploratory secondary outcomes via CausalEstimator.welchTwoSample (strictly ITT + exploratory disclosure)
    const secondaryOutcomes = secondaryBuckets.map((sb) => {
      const sw = Estimator.welchTwoSample(sb.treated, sb.control, { alpha: LOCKED_ALPHA });
      return {
        column: sb.column,
        exploratory: true,
        multiplicityAdjusted: false,
        multiplicityDisclosure: SECONDARY_OUTCOME_DISCLOSURE,
        ok: sw.ok,
        nTreated: sb.treated.length,
        nControl: sb.control.length,
        missingTreated: sb.missingTreated + sb.nonNumericTreated,
        missingControl: sb.missingControl + sb.nonNumericControl,
        estimate: sw.estimate,
        se: sw.se,
        df: sw.df,
        ci95: sw.ci95,
        pValue: sw.pValue,
        errorCode: sw.ok ? null : sw.errorCode,
        warnings: sw.warnings || []
      };
    });

    if (!welch.ok) {
      errors.push({
        code: welch.errorCode || 'WELCH_ESTIMATION_FAILED',
        field: 'primary',
        message: welch.message || 'Primary Welch ITT estimation failed.'
      });
      return buildBlockedResult({
        sampleSummary,
        srm,
        attrition,
        compliance,
        primary: welch,
        secondaryOutcomes
      });
    }

    if (welch.warnings && welch.warnings.length > 0) {
      for (let i = 0; i < welch.warnings.length; i += 1) {
        warnings.push(welch.warnings[i]);
      }
    }

    // Sample adequacy & power checks
    const tinySampleWarning =
      welch.tinySampleWarning === true ||
      analyzedTreated < EXPERIMENT_THRESHOLDS.TINY_SAMPLE_N_PER_ARM ||
      analyzedControl < EXPERIMENT_THRESHOLDS.TINY_SAMPLE_N_PER_ARM;

    const plannedNPerArm = planRes.sizing.nPerArm;
    const minAnalyzedArm = Math.min(analyzedTreated, analyzedControl);
    const achievedPlannedFraction = plannedNPerArm > 0 ? minAnalyzedArm / plannedNPerArm : null;
    const underpoweredWarning =
      plannedNPerArm > 0 && minAnalyzedArm < plannedNPerArm * EXPERIMENT_THRESHOLDS.UNDERPOWERED_WARNING_RATIO;
    const farBelowPlanned =
      plannedNPerArm > 0 && minAnalyzedArm < plannedNPerArm * EXPERIMENT_THRESHOLDS.FAR_BELOW_PLANNED_RATIO;

    if (farBelowPlanned && !tinySampleWarning) {
      warnings.push(
        'Analyzed arm size (' +
          minAnalyzedArm +
          ') is below 50% of planned nPerArm (' +
          plannedNPerArm +
          '); experiment is substantially underpowered for the prespecified MDE.'
      );
    } else if (underpoweredWarning && !tinySampleWarning) {
      warnings.push(
        'Analyzed arm size (' +
          minAnalyzedArm +
          ') is below 80% of planned nPerArm (' +
          plannedNPerArm +
          '); statistical power is lower than planned.'
      );
    }

    // Statistical vs Practical Significance
    const mde = planRes.plan.mde;
    const ciLo = welch.ci95[0];
    const ciHi = welch.ci95[1];
    const statisticallySignificant = (ciLo > 0 || ciHi < 0) && welch.pValue < LOCKED_ALPHA;
    const direction = welch.estimate > 0 ? 'positive' : welch.estimate < 0 ? 'negative' : 'zero';
    const practicallyMeaningfulPoint = Math.abs(welch.estimate) >= mde;
    const ciExceedsMde = ciLo >= mde || ciHi <= -mde;
    const ciWithinMdeBand = ciLo > -mde && ciHi < mde;

    let practicalSignificance;
    if (ciExceedsMde) {
      practicalSignificance = 'exceeds_mde_with_95_ci';
    } else if (statisticallySignificant && practicallyMeaningfulPoint) {
      practicalSignificance = 'point_exceeds_mde_ci_overlaps_mde';
    } else if (statisticallySignificant && !practicallyMeaningfulPoint) {
      practicalSignificance = 'statistically_significant_below_mde';
    } else if (!statisticallySignificant && ciWithinMdeBand) {
      practicalSignificance = 'inconclusive_within_mde_band';
    } else {
      practicalSignificance = 'inconclusive_ci_spans_zero_and_mde';
    }

    const significance = {
      alpha: LOCKED_ALPHA,
      mde,
      statisticallySignificant,
      direction,
      practicallyMeaningfulPoint,
      ciExceedsMde,
      ciWithinMdeBand,
      practicalSignificance,
      tinySampleWarning,
      underpoweredWarning,
      farBelowPlanned,
      achievedPlannedFraction:
        achievedPlannedFraction !== null ? normalizeZero(achievedPlannedFraction) : null
    };

    // Validity & Recommendation Qualification
    let validityBlocked = false;
    if (srm.srmFlagged) {
      validityBlocked = true;
      blockReasons.push(
        'Serious Sample Ratio Mismatch (p = ' +
          srm.pValue.toExponential(3) +
          ' < ' +
          srm.alertThreshold +
          ') invalidates randomization integrity.'
      );
    }
    if (severeAttritionFlag) {
      validityBlocked = true;
      blockReasons.push(
        'Severe outcome attrition/missingness (diff = ' +
          (attritionDiff * 100).toFixed(1) +
          ' pp, overall = ' +
          (overallAttritionRate * 100).toFixed(1) +
          '%) threatens ITT internal validity.'
      );
    }

    let sizeBlocked = false;
    if (tinySampleWarning) {
      sizeBlocked = true;
      blockReasons.push(
        'Tiny analyzed sample size (treated=' +
          analyzedTreated +
          ', control=' +
          analyzedControl +
          ', threshold=' +
          EXPERIMENT_THRESHOLDS.TINY_SAMPLE_N_PER_ARM +
          '/arm) is insufficient for a conclusive causal recommendation.'
      );
    } else if (farBelowPlanned) {
      sizeBlocked = true;
      blockReasons.push(
        'Analyzed sample size (' +
          minAnalyzedArm +
          '/arm) is far below planned nPerArm (' +
          plannedNPerArm +
          '/arm); experiment is too underpowered for a conclusive recommendation.'
      );
    }

    let decisionStatus;
    let recommendationBlocked = false;
    let recommendationAllowed = false;
    let interpretation;

    const ciStr = '[' + formatCiBound(ciLo) + ', ' + formatCiBound(ciHi) + ']';
    const inconclusivePhrase =
      'Inconclusive: 95% CI includes 0 (compatible with effects between ' +
      ciStr +
      '); do not interpret as proof of no effect.';

    if (validityBlocked) {
      decisionStatus = 'blocked_validity';
      recommendationBlocked = true;
      recommendationAllowed = false;
      interpretation =
        'Causal recommendation blocked due to validity concern(s): ' +
        blockReasons.join(' ') +
        (statisticallySignificant ? '' : ' ' + inconclusivePhrase);
    } else if (sizeBlocked) {
      decisionStatus = 'underpowered_or_tiny';
      recommendationBlocked = true;
      recommendationAllowed = false;
      interpretation =
        'Causal recommendation blocked due to tiny or underpowered sample: ' +
        blockReasons.join(' ') +
        (statisticallySignificant
          ? ' Point estimate is ' + formatCiBound(welch.estimate) + ' (95% CI ' + ciStr + ').'
          : ' ' + inconclusivePhrase);
    } else if (!statisticallySignificant) {
      decisionStatus = 'inconclusive';
      recommendationBlocked = false;
      recommendationAllowed = false;
      interpretation = inconclusivePhrase;
    } else if (practicallyMeaningfulPoint) {
      decisionStatus = direction === 'positive' ? 'supported_positive' : 'supported_negative';
      recommendationBlocked = false;
      recommendationAllowed = true;
      interpretation =
        'Statistically significant (p = ' +
        (welch.pValue < 1e-4 ? welch.pValue.toExponential(3) : welch.pValue.toFixed(4)) +
        ', 95% CI ' +
        ciStr +
        ' excludes 0) and point estimate (' +
        formatCiBound(welch.estimate) +
        ' ' +
        planRes.plan.outcomeUnit +
        ') meets or exceeds the prespecified practical MDE (' +
        mde +
        ' ' +
        planRes.plan.outcomeUnit +
        ')' +
        (ciExceedsMde
          ? ' across the entire 95% CI.'
          : ', though the 95% CI overlaps the MDE boundary.');
    } else {
      decisionStatus = 'statistically_significant_not_practical';
      recommendationBlocked = false;
      recommendationAllowed = false;
      interpretation =
        'Statistically significant at alpha = 0.05 (95% CI ' +
        ciStr +
        ' excludes 0), but point estimate magnitude (' +
        formatCiBound(Math.abs(welch.estimate)) +
        ' ' +
        planRes.plan.outcomeUnit +
        ') is below the prespecified practical MDE (' +
        mde +
        ' ' +
        planRes.plan.outcomeUnit +
        '); do not conflate statistical significance with practical impact.';
    }

    const assumptions = [
      'Original randomized assignment (Intention-to-Treat) preserved; no per-protocol substitution applied.',
      'Fixed-horizon analysis performed without interim peeking or optional stopping.',
      'Independent randomized units (one row per unit, SUTVA / no interference).',
      'Two-arm Welch unequal-variance t-interval (alpha = 0.05, 95% CI) via CausalEstimator.welchTwoSample.',
      'SRM evaluated via Pearson chi-squared (df = 1) on full randomized counts prior to outcome exclusions.'
    ];

    return deepFreeze({
      ok: true,
      receiptVersion: RECEIPT_VERSION,
      experimentVersion: EXPERIMENT_VERSION,
      estimatorVersion: Estimator.ESTIMATOR_VERSION,
      analysisMode: 'ITT',
      estimand: planRes.plan.estimand,
      planFingerprint,
      datasetSha256,
      analysisFingerprint,
      planSummary,
      mappingSummary,
      sampleSummary,
      srm,
      attrition,
      compliance,
      primary: welch,
      secondaryOutcomes,
      significance,
      decisionStatus,
      recommendationBlocked,
      recommendationAllowed,
      blockReasons,
      interpretation,
      assumptions,
      warnings,
      errors: [],
      computedAt,
      privacyNote: PRIVACY_NOTE,
      unverifiedImportNote: UNVERIFIED_IMPORT_NOTE
    });
  }

  function isAnalysisStale(analysisResult, context) {
    if (
      !isPlainObject(analysisResult) ||
      !isNonEmptyString(analysisResult.analysisFingerprint) ||
      !isPlainObject(context)
    ) {
      return true;
    }
    const datasetSha256 =
      context.dataset && isNonEmptyString(context.dataset.rawSha256)
        ? context.dataset.rawSha256
        : null;
    const planRes = context.planResult ? resolvePlanInput(context.planResult) : null;
    const planFingerprint = planRes && planRes.ok ? planRes.planFingerprint : null;
    const mappingSummary = isPlainObject(context.mapping)
      ? buildCanonicalMappingSummary(context.mapping)
      : null;

    if (!datasetSha256 || !planFingerprint || !mappingSummary) {
      return true;
    }
    const expectedFp = computeAnalysisFingerprint(planFingerprint, datasetSha256, mappingSummary);
    return expectedFp !== analysisResult.analysisFingerprint;
  }

  /* =========================================================================
   * 7. Privacy-Safe Sanitized Exports
   * ========================================================================= */

  function exportPlanSummary(planResult) {
    if (!isPlainObject(planResult) || planResult.ok !== true || !isPlainObject(planResult.plan)) {
      throw new TypeError('exportPlanSummary expects a valid planExperiment result object.');
    }
    const out = {};
    const seen = new WeakSet();
    for (let i = 0; i < ALLOWED_PLAN_EXPORT_KEYS.length; i += 1) {
      const k = ALLOWED_PLAN_EXPORT_KEYS[i];
      if (hasOwn(planResult, k)) {
        out[k] = sanitizeJsonClone(planResult[k], seen);
      }
    }
    out.planVersion = PLAN_VERSION;
    out.experimentVersion = EXPERIMENT_VERSION;
    out.privacyNote = PRIVACY_NOTE;
    out.unverifiedImportNote = UNVERIFIED_IMPORT_NOTE;
    return deepFreeze(out);
  }

  function exportAnalysisReceipt(analysisResult) {
    if (!isPlainObject(analysisResult) || !hasOwn(analysisResult, 'analysisFingerprint')) {
      throw new TypeError('exportAnalysisReceipt expects an analyzeExperiment result object.');
    }
    const out = {};
    const seen = new WeakSet();
    for (let i = 0; i < ALLOWED_ANALYSIS_EXPORT_KEYS.length; i += 1) {
      const k = ALLOWED_ANALYSIS_EXPORT_KEYS[i];
      if (hasOwn(analysisResult, k)) {
        out[k] = sanitizeJsonClone(analysisResult[k], seen);
      }
    }
    out.receiptVersion = RECEIPT_VERSION;
    out.experimentVersion = EXPERIMENT_VERSION;
    out.privacyNote = PRIVACY_NOTE;
    out.unverifiedImportNote = UNVERIFIED_IMPORT_NOTE;
    return deepFreeze(out);
  }

  /* =========================================================================
   * Public UMD API
   * ========================================================================= */

  const api = Object.freeze({
    EXPERIMENT_VERSION,
    PLAN_VERSION,
    RECEIPT_VERSION,
    LOCKED_ALPHA,
    LOCKED_ALLOCATION,
    SRM_ALERT_THRESHOLD,
    SRM_CAUTION_THRESHOLD,
    PRIVACY_NOTE,
    SYNTHETIC_PREVIEW_NOTE,
    UNVERIFIED_IMPORT_NOTE,
    EXPERIMENT_THRESHOLDS,
    SUPPORTED_DESIGN_TYPES,
    UNSUPPORTED_DESIGN_TYPES,
    normalQuantile,
    erfc,
    chiSquare1PValue,
    computePlanFingerprint,
    planExperiment,
    isPlanStale,
    previewSyntheticAssignment,
    checkSRM,
    analyzeExperiment,
    isAnalysisStale,
    exportPlanSummary,
    exportAnalysisReceipt
  });

  if (isNode) {
    module.exports = api;
  } else {
    root.CausalExperiment = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
