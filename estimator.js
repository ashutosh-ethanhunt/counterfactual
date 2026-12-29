/* Pure, deterministic, identification-gated empirical causal inference engine
 * for Counterfactual (Phase 2A).
 * Zero-dependency UMD module (browser global: CausalEstimator, Node: module.exports).
 *
 * Statistical scope (v1):
 *   - Estimand: Binary treatment (1 vs 0) average total effect (ATE) on one
 *     numeric outcome under independent units (one row per unit).
 *   - Strategy 1 ('randomized_experiment'): requires explicit randomization
 *     design evidence; computes ITT two-arm Welch difference in means, exact
 *     Welch-Satterthwaite df, and exact Student-t 95% CI and two-sided p-value.
 *   - Strategy 2 ('backdoor'): requires a declared DAG, a valid selected
 *     observed adjustment set verified via CausalGraph, mapped covariates,
 *     overlap/positivity diagnostics, and rank-aware Householder QR OLS with
 *     HC2 and HC3 heteroskedasticity-robust standard errors.
 *
 * Privacy & evidence separation:
 *   - Produces immutable summary receipts free of raw dataset rows and unit IDs.
 *   - Never promotes empirical ATE estimates into structural DAG edge coefficients.
 *   - Never mutates input dataset or causal model objects.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;

  function getDatasetModule() {
    if (isNode) {
      return require('./dataset.js');
    }
    if (!root.CausalDataset) {
      throw new Error('CausalDataset must be loaded before CausalEstimator.');
    }
    return root.CausalDataset;
  }

  function getGraphModule() {
    if (isNode) {
      return require('./causal-graph.js');
    }
    if (!root.CausalGraph) {
      throw new Error('CausalGraph must be loaded before CausalEstimator.');
    }
    return root.CausalGraph;
  }

  /* =========================================================================
   * 1. Constants & Frozen Thresholds
   * ========================================================================= */

  const ESTIMATOR_VERSION = '1.0.0';
  const RECEIPT_VERSION = 1;
  const SUPPORTED_ESTIMAND = 'ATE_BINARY_1_VS_0';

  const PRIVACY_NOTE =
    'Summary receipt only. Raw dataset rows and unit identifiers remain strictly in session memory and are excluded from this receipt.';

  const UNVERIFIED_IMPORT_NOTE =
    'Imported empirical receipts are unverified metadata only and do not authenticate empirical evidence.';

  const OVERLAP_THRESHOLDS = Object.freeze({
    MIN_ARM_N: 2,
    TINY_SAMPLE_N_PER_ARM: 15,
    MIN_CELL_COUNT: 5,
    SMD_WARNING: 0.1,
    SMD_SEVERE: 0.25,
    LEVERAGE_CAP: 0.999999
  });

  const DISCRETE_MAX_CARDINALITY = 12;
  const DISCRETE_MAX_JOINT_STRATA = 12;
  const DEFAULT_RANK_TOL = 1e-10;
  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  const ALLOWED_RECEIPT_KEYS = Object.freeze([
    'ok',
    'receiptVersion',
    'estimatorVersion',
    'classification',
    'causalEligible',
    'estimand',
    'strategy',
    'method',
    'seType',
    'population',
    'period',
    'units',
    'treatmentCoding',
    'adjustmentSet',
    'designEvidence',
    'assumptions',
    'caveats',
    'errors',
    'datasetSha256',
    'graphDigest',
    'configFingerprint',
    'sampleSummary',
    'estimate',
    'se',
    'seHC2',
    'seHC3',
    'df',
    'ci95',
    'pValue',
    'descriptiveAssociation',
    'diagnostics',
    'configMeta',
    'computedAt',
    'privacyNote',
    'unverifiedImportNote'
  ]);

  /* =========================================================================
   * Utility Helpers
   * ========================================================================= */

  function cmpStr(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function normalizeZero(n) {
    return n === 0 ? 0 : n;
  }

  function isPlainObject(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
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

  function welfordStats(values) {
    const n = values.length;
    if (n === 0) {
      return { n: 0, mean: NaN, variance: NaN, sd: NaN, min: NaN, max: NaN };
    }
    let mean = 0;
    let m2 = 0;
    let min = values[0];
    let max = values[0];
    for (let i = 0; i < n; i += 1) {
      const x = values[i];
      if (x < min) min = x;
      if (x > max) max = x;
      const delta = x - mean;
      mean += delta / (i + 1);
      m2 += delta * (x - mean);
    }
    const variance = n >= 2 ? m2 / (n - 1) : NaN;
    return {
      n,
      mean: normalizeZero(mean),
      variance: n >= 2 ? normalizeZero(variance) : NaN,
      sd: n >= 2 ? normalizeZero(Math.sqrt(Math.max(0, variance))) : NaN,
      min: normalizeZero(min),
      max: normalizeZero(max)
    };
  }

  function validateFiniteNumericArray(arr) {
    if (!Array.isArray(arr)) return false;
    for (let i = 0; i < arr.length; i += 1) {
      if (typeof arr[i] !== 'number' || !Number.isFinite(arr[i])) {
        return false;
      }
    }
    return true;
  }

  /* =========================================================================
   * 2. High-Precision Pure-JS Student-t Distribution Functions
   * ========================================================================= */

  // Lanczos approximation (g = 7, n = 9) accurate to ~15 digits for Re(z) > 0.
  const LANCZOS_COEFFS = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7
  ];

  function logGamma(z) {
    if (typeof z !== 'number' || !Number.isFinite(z)) {
      throw new RangeError('logGamma requires a finite number.');
    }
    if (z <= 0) {
      throw new RangeError('logGamma requires z > 0.');
    }
    if (z < 0.5) {
      return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
    }
    const zz = z - 1;
    let x = LANCZOS_COEFFS[0];
    for (let i = 1; i < LANCZOS_COEFFS.length; i += 1) {
      x += LANCZOS_COEFFS[i] / (zz + i);
    }
    const t = zz + 7.5;
    return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(x);
  }

  // Modified Lentz algorithm for the incomplete beta continued fraction.
  function betacf(a, b, x) {
    const MAX_ITER = 400;
    const EPS = 3e-15;
    const FPMIN = 1e-300;

    const qab = a + b;
    const qap = a + 1;
    const qam = a - 1;

    let c = 1;
    let d = 1 - (qab * x) / qap;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    d = 1 / d;
    let h = d;

    for (let m = 1; m <= MAX_ITER; m += 1) {
      const m2 = 2 * m;

      // Even step
      let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c;
      if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      h *= d * c;

      // Odd step
      aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c;
      if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      const del = d * c;
      h *= del;

      if (Math.abs(del - 1) <= EPS) {
        break;
      }
    }
    return h;
  }

  // Computes I_x(a, b) given both x and oneMinusX = 1 - x accurately to avoid
  // cancellation when x is close to 1 (e.g. large df with small t).
  function regIncompleteBetaPair(x, oneMinusX, a, b) {
    if (x <= 0) return 0;
    if (oneMinusX <= 0 || x >= 1) return 1;

    const logFront =
      logGamma(a + b) -
      logGamma(a) -
      logGamma(b) +
      a * Math.log(x) +
      b * Math.log(oneMinusX);
    const bt = Math.exp(logFront);

    if (x < (a + 1) / (a + b + 2)) {
      const val = (bt * betacf(a, b, x)) / a;
      return val < 0 ? 0 : val > 1 ? 1 : val;
    }
    const comp = (bt * betacf(b, a, oneMinusX)) / b;
    const val = 1 - comp;
    return val < 0 ? 0 : val > 1 ? 1 : val;
  }

  function studentTPdf(t, df) {
    const logC =
      logGamma((df + 1) / 2) -
      logGamma(df / 2) -
      0.5 * Math.log(df * Math.PI);
    const logKernel = -((df + 1) / 2) * Math.log1p((t * t) / df);
    return Math.exp(logC + logKernel);
  }

  function tPValueTwoSided(tStat, df) {
    if (typeof df !== 'number' || !Number.isFinite(df) || df <= 0) {
      throw new RangeError('tPValueTwoSided requires finite df > 0.');
    }
    if (typeof tStat !== 'number' || Number.isNaN(tStat)) {
      throw new RangeError('tPValueTwoSided requires a numeric tStat (not NaN).');
    }
    if (!Number.isFinite(tStat)) {
      return 0;
    }
    const absT = Math.abs(tStat);
    if (absT === 0) return 1;

    const t2 = absT * absT;
    const denom = df + t2;
    const x = df / denom;
    const oneMinusX = t2 / denom;
    return regIncompleteBetaPair(x, oneMinusX, df / 2, 0.5);
  }

  function tCriticalTwoSided(df, alpha) {
    const a = alpha === undefined ? 0.05 : alpha;
    if (typeof df !== 'number' || !Number.isFinite(df) || df <= 0) {
      throw new RangeError('tCriticalTwoSided requires finite df > 0.');
    }
    if (typeof a !== 'number' || !Number.isFinite(a) || a <= 0 || a >= 1) {
      throw new RangeError('tCriticalTwoSided requires 0 < alpha < 1.');
    }

    // Exact closed form for Cauchy (df = 1)
    if (df === 1) {
      return Math.tan((Math.PI * (1 - a)) / 2);
    }

    // Bracket root of f(t) = tPValueTwoSided(t, df) - a = 0 (strictly decreasing in t > 0)
    let lo = 0;
    let hi = 1;
    let iterExpand = 0;
    while (tPValueTwoSided(hi, df) > a && iterExpand < 100) {
      lo = hi;
      hi *= 2;
      iterExpand += 1;
    }

    // Safeguarded Newton-Bisection
    let t = 0.5 * (lo + hi);
    for (let iter = 0; iter < 120; iter += 1) {
      const f = tPValueTwoSided(t, df) - a;
      if (f > 0) {
        lo = t;
      } else {
        hi = t;
      }

      if (Math.abs(f) <= 1e-14 * Math.min(a, 1 - a) || hi - lo <= 1e-13 * Math.max(1, t)) {
        break;
      }

      const dfdt = -2 * studentTPdf(t, df);
      let nextT = NaN;
      if (dfdt < 0 && Number.isFinite(dfdt)) {
        nextT = t - f / dfdt;
      }
      if (!Number.isFinite(nextT) || nextT <= lo || nextT >= hi) {
        nextT = 0.5 * (lo + hi);
      }
      t = nextT;
    }

    return normalizeZero(t);
  }

  /* =========================================================================
   * 3. Two-Arm Welch Kernel (Reused by experiment.js)
   * ========================================================================= */

  function welchTwoSample(treatedValues, controlValues, opts) {
    const options = isPlainObject(opts) ? opts : {};
    const alpha = options.alpha === undefined ? 0.05 : options.alpha;

    if (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
      return {
        ok: false,
        errorCode: 'INVALID_ALPHA',
        message: 'alpha must be a finite number strictly between 0 and 1.',
        estimate: null,
        se: null,
        df: null,
        tStat: null,
        tCrit: null,
        ci95: null,
        ci: null,
        pValue: null,
        tinySampleWarning: false,
        warnings: []
      };
    }

    if (!validateFiniteNumericArray(treatedValues) || !validateFiniteNumericArray(controlValues)) {
      return {
        ok: false,
        errorCode: 'INVALID_INPUT',
        message: 'treatedValues and controlValues must be arrays of finite numbers.',
        estimate: null,
        se: null,
        df: null,
        tStat: null,
        tCrit: null,
        ci95: null,
        ci: null,
        pValue: null,
        tinySampleWarning: false,
        warnings: []
      };
    }

    const nTreated = treatedValues.length;
    const nControl = controlValues.length;
    const tinySampleWarning =
      nTreated < OVERLAP_THRESHOLDS.TINY_SAMPLE_N_PER_ARM ||
      nControl < OVERLAP_THRESHOLDS.TINY_SAMPLE_N_PER_ARM;
    const warnings = [];
    if (tinySampleWarning) {
      warnings.push('Small sample size: avoid claiming sign certainty or extrapolating from tiny arms.');
    }

    if (nTreated < OVERLAP_THRESHOLDS.MIN_ARM_N || nControl < OVERLAP_THRESHOLDS.MIN_ARM_N) {
      return {
        ok: false,
        errorCode: 'INSUFFICIENT_ARM_SIZE',
        message:
          'Each arm requires at least ' +
          OVERLAP_THRESHOLDS.MIN_ARM_N +
          ' finite observations (received treated=' +
          nTreated +
          ', control=' +
          nControl +
          ').',
        nTreated,
        nControl,
        estimate: null,
        se: null,
        df: null,
        tStat: null,
        tCrit: null,
        ci95: null,
        ci: null,
        pValue: null,
        tinySampleWarning,
        warnings
      };
    }

    const stT = welfordStats(treatedValues);
    const stC = welfordStats(controlValues);
    const estimate = normalizeZero(stT.mean - stC.mean);
    const termT = stT.variance / nTreated;
    const termC = stC.variance / nControl;
    const seSq = termT + termC;

    if (!Number.isFinite(seSq) || seSq <= 0) {
      return {
        ok: false,
        errorCode: 'ZERO_VARIANCE',
        message:
          'Combined sample variance across both arms is zero; cannot compute a valid Welch standard error, confidence interval, or p-value.',
        nTreated,
        nControl,
        meanTreated: stT.mean,
        meanControl: stC.mean,
        varTreated: stT.variance,
        varControl: stC.variance,
        sdTreated: stT.sd,
        sdControl: stC.sd,
        estimate,
        se: null,
        df: null,
        tStat: null,
        tCrit: null,
        ci95: null,
        ci: null,
        pValue: null,
        tinySampleWarning,
        warnings
      };
    }

    if (stT.variance === 0 || stC.variance === 0) {
      warnings.push('One treatment arm has zero sample variance; Welch degrees of freedom rely solely on the variable arm.');
    }

    const se = normalizeZero(Math.sqrt(seSq));
    const denom = (termT * termT) / (nTreated - 1) + (termC * termC) / (nControl - 1);
    const df = normalizeZero((seSq * seSq) / denom);
    const tStat = normalizeZero(estimate / se);
    const tCrit = tCriticalTwoSided(df, alpha);
    const ci = [normalizeZero(estimate - tCrit * se), normalizeZero(estimate + tCrit * se)];
    const tCrit95 = alpha === 0.05 ? tCrit : tCriticalTwoSided(df, 0.05);
    const ci95 =
      alpha === 0.05
        ? ci.slice()
        : [normalizeZero(estimate - tCrit95 * se), normalizeZero(estimate + tCrit95 * se)];
    const pValue = normalizeZero(tPValueTwoSided(tStat, df));

    return {
      ok: true,
      method: 'welch_two_sample',
      alpha,
      nTreated,
      nControl,
      meanTreated: stT.mean,
      meanControl: stC.mean,
      varTreated: stT.variance,
      varControl: stC.variance,
      sdTreated: stT.sd,
      sdControl: stC.sd,
      estimate,
      se,
      df,
      tStat,
      tCrit,
      ci95,
      ci,
      pValue,
      tinySampleWarning,
      warnings
    };
  }

  /* =========================================================================
   * 4. Rank-Aware Householder QR OLS + HC2/HC3 Robust Standard Errors
   * ========================================================================= */

  function olsBackdoorHC(Y, T, XCovs, opts) {
    const options = isPlainObject(opts) ? opts : {};
    const seType = options.seType === undefined ? 'HC3' : options.seType;
    const alpha = options.alpha === undefined ? 0.05 : options.alpha;
    const rankTol = options.rankTol === undefined ? DEFAULT_RANK_TOL : options.rankTol;
    const leverageCap =
      options.leverageCap === undefined ? OVERLAP_THRESHOLDS.LEVERAGE_CAP : options.leverageCap;

    if (seType !== 'HC3' && seType !== 'HC2') {
      return {
        ok: false,
        errorCode: 'UNSUPPORTED_SE_TYPE',
        message: 'seType must be "HC3" or "HC2".'
      };
    }

    if (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
      return {
        ok: false,
        errorCode: 'INVALID_ALPHA',
        message: 'alpha must be a finite number strictly between 0 and 1.'
      };
    }

    if (!validateFiniteNumericArray(Y) || !validateFiniteNumericArray(T) || Y.length !== T.length) {
      return {
        ok: false,
        errorCode: 'INVALID_INPUT',
        message: 'Y and T must be equal-length arrays of finite numbers.'
      };
    }

    const n = Y.length;
    let k = 0;
    let covRows = null;

    if (XCovs === undefined || XCovs === null) {
      k = 0;
    } else if (Array.isArray(XCovs)) {
      if (XCovs.length === 0) {
        k = 0;
      } else {
        if (XCovs.length !== n) {
          return {
            ok: false,
            errorCode: 'INVALID_INPUT',
            message: 'XCovs row count (' + XCovs.length + ') must match Y length (' + n + ').'
          };
        }
        if (!Array.isArray(XCovs[0])) {
          return {
            ok: false,
            errorCode: 'INVALID_INPUT',
            message: 'Each entry of XCovs must be a numeric covariate array.'
          };
        }
        k = XCovs[0].length;
        for (let i = 0; i < n; i += 1) {
          const row = XCovs[i];
          if (!Array.isArray(row) || row.length !== k || !validateFiniteNumericArray(row)) {
            return {
              ok: false,
              errorCode: 'INVALID_INPUT',
              message: 'All XCovs rows must have equal length ' + k + ' with finite numbers.'
            };
          }
        }
        covRows = XCovs;
      }
    } else {
      return {
        ok: false,
        errorCode: 'INVALID_INPUT',
        message: 'XCovs must be an array of covariate rows or omitted.'
      };
    }

    const p = 2 + k; // [1, T, ...XCovs]
    if (n <= p + 1) {
      return {
        ok: false,
        errorCode: 'INSUFFICIENT_SAMPLE_SIZE',
        n,
        p,
        df: n - p,
        message:
          'OLS requires n > p + 1 observations (received n=' + n + ', p=' + p + ').'
      };
    }

    // Check non-constant treatment T
    let minT = T[0];
    let maxT = T[0];
    for (let i = 1; i < n; i += 1) {
      if (T[i] < minT) minT = T[i];
      if (T[i] > maxT) maxT = T[i];
    }
    if (minT === maxT) {
      return {
        ok: false,
        errorCode: 'CONSTANT_TREATMENT',
        n,
        p,
        message: 'Treatment vector T has zero variation; cannot estimate treatment effect.'
      };
    }

    // Build column-major matrix X (p columns of length n), keep unscaled copy,
    // and equilibrate each column to unit L2 norm for scale-invariant QR rank detection.
    const origCols = new Array(p);
    const cols = new Array(p);
    const colScales = new Float64Array(p);

    for (let c = 0; c < p; c += 1) {
      origCols[c] = new Float64Array(n);
    }
    for (let i = 0; i < n; i += 1) {
      origCols[0][i] = 1;
      origCols[1][i] = T[i];
      for (let j = 0; j < k; j += 1) {
        origCols[2 + j][i] = covRows[i][j];
      }
    }

    for (let c = 0; c < p; c += 1) {
      const src = origCols[c];
      let normSq = 0;
      for (let i = 0; i < n; i += 1) {
        normSq += src[i] * src[i];
      }
      const scale = Math.sqrt(normSq);
      colScales[c] = scale;
      const scaled = new Float64Array(n);
      if (scale > 0) {
        const invScale = 1 / scale;
        for (let i = 0; i < n; i += 1) {
          scaled[i] = src[i] * invScale;
        }
      }
      cols[c] = scaled;
    }

    const qty = Float64Array.from(Y);
    const perm = new Array(p);
    for (let c = 0; c < p; c += 1) perm[c] = c;

    // Upper-triangular R (p x p) and stored Householder vectors for forming thin Q.
    const R = new Array(p);
    for (let i = 0; i < p; i += 1) R[i] = new Float64Array(p);
    const hhVecs = new Array(p);
    const hhBetas = new Float64Array(p);

    let maxDiag = 0;
    let rank = 0;

    for (let j = 0; j < p; j += 1) {
      // Column pivoting: choose column c in [j..p-1] with largest remaining norm.
      let piv = j;
      let maxNormSq = -1;
      for (let c = j; c < p; c += 1) {
        const col = cols[c];
        let s = 0;
        for (let i = j; i < n; i += 1) {
          s += col[i] * col[i];
        }
        if (s > maxNormSq) {
          maxNormSq = s;
          piv = c;
        }
      }

      if (piv !== j) {
        const tmpCol = cols[j];
        cols[j] = cols[piv];
        cols[piv] = tmpCol;

        const tmpPerm = perm[j];
        perm[j] = perm[piv];
        perm[piv] = tmpPerm;

        // Swap previously filled entries in R rows 0..j-1
        for (let r = 0; r < j; r += 1) {
          const tmpR = R[r][j];
          R[r][j] = R[r][piv];
          R[r][piv] = tmpR;
        }
      }

      const norm = Math.sqrt(Math.max(0, maxNormSq));
      if (j === 0) {
        maxDiag = norm;
      }

      if (norm === 0 || maxDiag === 0 || norm <= rankTol * maxDiag) {
        break;
      }

      rank += 1;

      // Construct Householder reflector for column j, rows j..n-1
      const colJ = cols[j];
      const x0 = colJ[j];
      const diagVal = x0 >= 0 ? -norm : norm;
      const vLen = n - j;
      const v = new Float64Array(vLen);
      v[0] = x0 - diagVal;
      let vNormSq = v[0] * v[0];
      for (let i = 1; i < vLen; i += 1) {
        const val = colJ[j + i];
        v[i] = val;
        vNormSq += val * val;
      }

      const betaH = vNormSq > 0 ? 2 / vNormSq : 0;
      hhVecs[j] = v;
      hhBetas[j] = betaH;
      R[j][j] = diagVal;

      // Apply Householder reflector to trailing columns c = j+1..p-1
      for (let c = j + 1; c < p; c += 1) {
        const colC = cols[c];
        let dot = 0;
        for (let i = 0; i < vLen; i += 1) {
          dot += v[i] * colC[j + i];
        }
        const scale = betaH * dot;
        for (let i = 0; i < vLen; i += 1) {
          colC[j + i] -= scale * v[i];
        }
        R[j][c] = colC[j];
      }

      // Apply Householder reflector to qty = Q^T Y
      let dotY = 0;
      for (let i = 0; i < vLen; i += 1) {
        dotY += v[i] * qty[j + i];
      }
      const scaleY = betaH * dotY;
      for (let i = 0; i < vLen; i += 1) {
        qty[j + i] -= scaleY * v[i];
      }
    }

    if (rank < p) {
      return {
        ok: false,
        errorCode: 'RANK_DEFICIENT',
        n,
        p,
        rank,
        expectedRank: p,
        collinearColumns: perm.slice(rank),
        message:
          'Design matrix is rank-deficient (rank ' +
          rank +
          ' < expected ' +
          p +
          '); covariates are collinear or constant.'
      };
    }

    // Back-substitution: R * betaPiv = qty[0..p-1]
    const betaPiv = new Float64Array(p);
    for (let i = p - 1; i >= 0; i -= 1) {
      let sum = qty[i];
      for (let c = i + 1; c < p; c += 1) {
        sum -= R[i][c] * betaPiv[c];
      }
      betaPiv[i] = sum / R[i][i];
    }

    // Unpermute and unscale beta: beta = D^{-1} * P * betaPiv
    const beta = new Array(p);
    for (let j = 0; j < p; j += 1) {
      const origIdx = perm[j];
      beta[origIdx] = normalizeZero(betaPiv[j] / colScales[origIdx]);
    }

    // Compute upper-triangular R^{-1} by solving R * Rinv = I_p
    const Rinv = new Array(p);
    for (let i = 0; i < p; i += 1) Rinv[i] = new Float64Array(p);
    for (let col = 0; col < p; col += 1) {
      Rinv[col][col] = 1 / R[col][col];
      for (let row = col - 1; row >= 0; row -= 1) {
        let sum = 0;
        for (let m = row + 1; m <= col; m += 1) {
          sum -= R[row][m] * Rinv[m][col];
        }
        Rinv[row][col] = sum / R[row][row];
      }
    }

    // Form thin Q (n x p) by backward accumulation of Householder reflections on [I_p; 0]
    const Q = new Array(p); // column-major: Q[c][i] is entry (i, c)
    for (let c = 0; c < p; c += 1) {
      Q[c] = new Float64Array(n);
      Q[c][c] = 1;
    }
    for (let j = p - 1; j >= 0; j -= 1) {
      const v = hhVecs[j];
      const betaH = hhBetas[j];
      const vLen = v.length;
      for (let c = j; c < p; c += 1) {
        const qCol = Q[c];
        let dot = 0;
        for (let i = 0; i < vLen; i += 1) {
          dot += v[i] * qCol[j + i];
        }
        const scale = betaH * dot;
        for (let i = 0; i < vLen; i += 1) {
          qCol[j + i] -= scale * v[i];
        }
      }
    }

    // Compute residuals e_i, leverages h_i = ||Q_{i,:}||^2, and check extreme leverage
    const residuals = new Float64Array(n);
    const leverages = new Float64Array(n);
    let maxLeverage = 0;
    let rss = 0;

    for (let i = 0; i < n; i += 1) {
      let fitted = 0;
      for (let c = 0; c < p; c += 1) {
        fitted += origCols[c][i] * beta[c];
      }
      const e = Y[i] - fitted;
      residuals[i] = e;
      rss += e * e;

      let h = 0;
      for (let c = 0; c < p; c += 1) {
        const qic = Q[c][i];
        h += qic * qic;
      }
      leverages[i] = h;
      if (h > maxLeverage) maxLeverage = h;
    }

    if (1 - maxLeverage <= 1e-6 || maxLeverage >= leverageCap) {
      return {
        ok: false,
        errorCode: 'EXTREME_LEVERAGE',
        n,
        p,
        rank,
        expectedRank: p,
        maxLeverage: normalizeZero(maxLeverage),
        message:
          'Extreme observation leverage detected (max h_i = ' +
          maxLeverage.toFixed(6) +
          '); HC2/HC3 variance estimator is undefined or numerically unstable.'
      };
    }

    // Compute HC2 and HC3 sandwich covariance matrices using G = X(X^T X)^{-1} = Q R^{-T} P^T
    // For row i, g_i = P * R^{-1} * q_i, so V = sum_i w_i * g_i * g_i^T (guaranteed PSD, zero condition squaring).
    const Vhc2 = new Array(p);
    const Vhc3 = new Array(p);
    for (let r = 0; r < p; r += 1) {
      Vhc2[r] = new Float64Array(p);
      Vhc3[r] = new Float64Array(p);
    }

    const uRow = new Float64Array(p);
    const gRow = new Float64Array(p);

    for (let i = 0; i < n; i += 1) {
      // uRow = R^{-1} * q_i (R^{-1} is upper triangular)
      for (let r = 0; r < p; r += 1) {
        const rinvR = Rinv[r];
        let s = 0;
        for (let c = r; c < p; c += 1) {
          s += rinvR[c] * Q[c][i];
        }
        uRow[r] = s;
      }
      // Unpermute and unscale: gRow = D^{-1} * P * uRow
      for (let r = 0; r < p; r += 1) {
        const origIdx = perm[r];
        gRow[origIdx] = uRow[r] / colScales[origIdx];
      }

      const oneMinusH = 1 - leverages[i];
      const e2 = residuals[i] * residuals[i];
      const w2 = e2 / oneMinusH;
      const w3 = e2 / (oneMinusH * oneMinusH);

      for (let r = 0; r < p; r += 1) {
        const gr = gRow[r];
        const v2r = Vhc2[r];
        const v3r = Vhc3[r];
        for (let c = r; c < p; c += 1) {
          const prod = gr * gRow[c];
          v2r[c] += w2 * prod;
          v3r[c] += w3 * prod;
        }
      }
    }

    // Mirror upper triangle to lower triangle
    for (let r = 0; r < p; r += 1) {
      for (let c = 0; c < r; c += 1) {
        Vhc2[r][c] = Vhc2[c][r];
        Vhc3[r][c] = Vhc3[c][r];
      }
    }

    const estimate = beta[1];
    const varHC2 = Vhc2[1][1];
    const varHC3 = Vhc3[1][1];
    const seHC2 = normalizeZero(Math.sqrt(Math.max(0, varHC2)));
    const seHC3 = normalizeZero(Math.sqrt(Math.max(0, varHC3)));
    const se = seType === 'HC2' ? seHC2 : seHC3;
    const df = n - p;

    if (!Number.isFinite(se) || se <= 0) {
      return {
        ok: false,
        errorCode: 'ZERO_VARIANCE',
        n,
        p,
        rank,
        expectedRank: p,
        df,
        estimate,
        se: 0,
        seHC2,
        seHC3,
        maxLeverage: normalizeZero(maxLeverage),
        message:
          'Estimated robust standard error is zero (zero residual variance); cannot compute a valid t-statistic, CI, or p-value.'
      };
    }

    const tStat = normalizeZero(estimate / se);
    const tCrit = tCriticalTwoSided(df, alpha);
    const ci = [normalizeZero(estimate - tCrit * se), normalizeZero(estimate + tCrit * se)];
    const tCrit95 = alpha === 0.05 ? tCrit : tCriticalTwoSided(df, 0.05);
    const ci95 =
      alpha === 0.05
        ? ci.slice()
        : [normalizeZero(estimate - tCrit95 * se), normalizeZero(estimate + tCrit95 * se)];
    const pValue = normalizeZero(tPValueTwoSided(tStat, df));

    const warnings = [];
    if (maxLeverage > 0.5) {
      warnings.push(
        'High maximum observation leverage (' +
          maxLeverage.toFixed(3) +
          '); HC3 standard errors can be sensitive to influential observations.'
      );
    }

    return {
      ok: true,
      method: 'ols_backdoor_qr_' + seType.toLowerCase(),
      seType,
      alpha,
      n,
      p,
      rank,
      expectedRank: p,
      df,
      beta,
      estimate,
      se,
      seHC2,
      seHC3,
      tStat,
      tCrit,
      ci95,
      ci,
      pValue,
      maxLeverage: normalizeZero(maxLeverage),
      residualSumSquares: normalizeZero(rss),
      warnings
    };
  }

  /* =========================================================================
   * 5. Overlap & Covariate Balance Diagnostics
   * ========================================================================= */

  function computeOverlapAndBalance(T, XCovs, covariateNames) {
    const names = Array.isArray(covariateNames) ? covariateNames : [];
    const n = Array.isArray(T) ? T.length : 0;
    const k = Array.isArray(XCovs) && XCovs.length > 0 && Array.isArray(XCovs[0]) ? XCovs[0].length : 0;

    if (k === 0) {
      return {
        covariateCount: 0,
        covariates: [],
        strataEvaluated: false,
        strataCount: 0,
        strata: [],
        maxAbsSmd: 0,
        imbalancedCovariates: [],
        severeImbalance: false,
        positivityViolated: false,
        emptyStrataCount: 0,
        sparseStrataCount: 0,
        sparseCellCount: 0,
        extrapolationRisk: false,
        warnings: []
      };
    }

    const covariates = [];
    const warnings = [];
    const imbalancedCovariates = [];
    const discreteIndices = [];

    let maxAbsSmd = 0;
    let severeImbalance = false;
    let anyDisjointRange = false;
    let anyCompleteSeparation = false;
    let anyCovExtrapolation = false;

    for (let j = 0; j < k; j += 1) {
      const name = typeof names[j] === 'string' && names[j].length > 0 ? names[j] : 'covariate_' + j;
      const treatedVals = [];
      const controlVals = [];
      const uniqueAll = new Set();

      for (let i = 0; i < n; i += 1) {
        const x = XCovs[i][j];
        uniqueAll.add(x);
        if (T[i] === 1) treatedVals.push(x);
        else controlVals.push(x);
      }

      const stT = welfordStats(treatedVals);
      const stC = welfordStats(controlVals);
      const pooledVar =
        Number.isFinite(stT.variance) && Number.isFinite(stC.variance)
          ? (stT.variance + stC.variance) / 2
          : NaN;
      const pooledSd = Number.isFinite(pooledVar) ? Math.sqrt(Math.max(0, pooledVar)) : NaN;

      let smd = null;
      let absSmd = null;
      let completeSeparation = false;

      if (Number.isFinite(pooledSd) && pooledSd > 0) {
        smd = normalizeZero((stT.mean - stC.mean) / pooledSd);
        absSmd = normalizeZero(Math.abs(smd));
      } else if (stT.mean === stC.mean) {
        smd = 0;
        absSmd = 0;
      } else {
        // Zero variance in both arms with distinct means => complete separation!
        smd = null;
        absSmd = null;
        completeSeparation = true;
        anyCompleteSeparation = true;
        severeImbalance = true;
      }

      const overlapMin = Math.max(stT.min, stC.min);
      const overlapMax = Math.min(stT.max, stC.max);
      const rangesDisjoint = overlapMin > overlapMax;
      const zeroVarianceInArm = stT.variance === 0 || stC.variance === 0;
      const rangeDiffers = stT.min !== stC.min || stT.max !== stC.max;
      const covExtrapolation = rangesDisjoint || completeSeparation || (zeroVarianceInArm && rangeDiffers);

      if (rangesDisjoint) anyDisjointRange = true;
      if (covExtrapolation) anyCovExtrapolation = true;

      if (absSmd !== null) {
        if (absSmd > maxAbsSmd) maxAbsSmd = absSmd;
        if (absSmd >= OVERLAP_THRESHOLDS.SMD_SEVERE) {
          severeImbalance = true;
          imbalancedCovariates.push(name);
          warnings.push(
            'Severe covariate imbalance on "' +
              name +
              '" (|SMD| = ' +
              absSmd.toFixed(3) +
              ' >= ' +
              OVERLAP_THRESHOLDS.SMD_SEVERE +
              ').'
          );
        } else if (absSmd >= OVERLAP_THRESHOLDS.SMD_WARNING) {
          imbalancedCovariates.push(name);
          warnings.push(
            'Moderate covariate imbalance on "' +
              name +
              '" (|SMD| = ' +
              absSmd.toFixed(3) +
              ' >= ' +
              OVERLAP_THRESHOLDS.SMD_WARNING +
              ').'
          );
        }
      } else if (completeSeparation) {
        imbalancedCovariates.push(name);
        warnings.push(
          'Complete separation on "' +
            name +
            '": treated and control arms take disjoint constant values.'
        );
      }

      if (rangesDisjoint) {
        warnings.push(
          'Disjoint covariate support on "' +
            name +
            '": treated range [' +
            stT.min +
            ', ' +
            stT.max +
            '] does not overlap control range [' +
            stC.min +
            ', ' +
            stC.max +
            '].'
        );
      } else if (zeroVarianceInArm && rangeDiffers) {
        warnings.push(
          'Zero variance within one treatment arm on "' +
            name +
            '"; regression extrapolates outside observed arm support.'
        );
      }

      const isDiscrete = uniqueAll.size <= DISCRETE_MAX_CARDINALITY;
      if (isDiscrete) {
        discreteIndices.push(j);
      }

      covariates.push({
        name,
        isDiscrete,
        uniqueCount: uniqueAll.size,
        treated: {
          n: stT.n,
          mean: stT.mean,
          sd: Number.isFinite(stT.sd) ? stT.sd : null,
          min: stT.min,
          max: stT.max
        },
        control: {
          n: stC.n,
          mean: stC.mean,
          sd: Number.isFinite(stC.sd) ? stC.sd : null,
          min: stC.min,
          max: stC.max
        },
        smd,
        absSmd,
        overlapRange: rangesDisjoint ? null : [normalizeZero(overlapMin), normalizeZero(overlapMax)],
        rangesDisjoint,
        zeroVarianceInArm,
        completeSeparation,
        extrapolationRisk: covExtrapolation
      });
    }

    // Discrete strata cell count checks (joint when <= 12 combinations, plus marginal fallback)
    let strataEvaluated = false;
    const strata = [];
    let emptyStrataCount = 0;
    let sparseStrataCount = 0;
    let sparseCellCount = 0;

    if (discreteIndices.length > 0) {
      const jointCounts = new Map();
      let exceededJointCap = false;

      for (let i = 0; i < n; i += 1) {
        let key = '';
        for (let d = 0; d < discreteIndices.length; d += 1) {
          if (d > 0) key += '\u001f';
          key += String(XCovs[i][discreteIndices[d]]);
        }
        let cell = jointCounts.get(key);
        if (!cell) {
          if (jointCounts.size >= DISCRETE_MAX_JOINT_STRATA) {
            exceededJointCap = true;
            break;
          }
          cell = { treated: 0, control: 0 };
          jointCounts.set(key, cell);
        }
        if (T[i] === 1) cell.treated += 1;
        else cell.control += 1;
      }

      if (!exceededJointCap) {
        strataEvaluated = true;
        const sortedKeys = Array.from(jointCounts.keys()).sort(cmpStr);
        for (let s = 0; s < sortedKeys.length; s += 1) {
          const cell = jointCounts.get(sortedKeys[s]);
          const emptyArm = cell.treated === 0 || cell.control === 0;
          const treatedSparse = cell.treated > 0 && cell.treated < OVERLAP_THRESHOLDS.MIN_CELL_COUNT;
          const controlSparse = cell.control > 0 && cell.control < OVERLAP_THRESHOLDS.MIN_CELL_COUNT;
          const sparse = treatedSparse || controlSparse;
          if (emptyArm) emptyStrataCount += 1;
          if (sparse) sparseStrataCount += 1;
          if (treatedSparse) sparseCellCount += 1;
          if (controlSparse) sparseCellCount += 1;
          // Opaque stratum index avoids echoing arbitrary raw values.
          strata.push({
            stratumIndex: s,
            nTotal: cell.treated + cell.control,
            nTreated: cell.treated,
            nControl: cell.control,
            emptyArm,
            sparse
          });
        }
      } else {
        // Marginal discrete checks per discrete covariate when joint product > 12
        strataEvaluated = true;
        let stratumIdx = 0;
        for (let d = 0; d < discreteIndices.length; d += 1) {
          const colIdx = discreteIndices[d];
          const margCounts = new Map();
          for (let i = 0; i < n; i += 1) {
            const key = String(XCovs[i][colIdx]);
            let cell = margCounts.get(key);
            if (!cell) {
              cell = { treated: 0, control: 0 };
              margCounts.set(key, cell);
            }
            if (T[i] === 1) cell.treated += 1;
            else cell.control += 1;
          }
          const sortedKeys = Array.from(margCounts.keys()).sort(cmpStr);
          for (let s = 0; s < sortedKeys.length; s += 1) {
            const cell = margCounts.get(sortedKeys[s]);
            const emptyArm = cell.treated === 0 || cell.control === 0;
            const treatedSparse = cell.treated > 0 && cell.treated < OVERLAP_THRESHOLDS.MIN_CELL_COUNT;
            const controlSparse = cell.control > 0 && cell.control < OVERLAP_THRESHOLDS.MIN_CELL_COUNT;
            const sparse = treatedSparse || controlSparse;
            if (emptyArm) emptyStrataCount += 1;
            if (sparse) sparseStrataCount += 1;
            if (treatedSparse) sparseCellCount += 1;
            if (controlSparse) sparseCellCount += 1;
            strata.push({
              stratumIndex: stratumIdx++,
              covariate: covariates[colIdx].name,
              nTotal: cell.treated + cell.control,
              nTreated: cell.treated,
              nControl: cell.control,
              emptyArm,
              sparse
            });
          }
        }
      }
    }

    if (emptyStrataCount > 0) {
      warnings.push(
        'Positivity violation: ' +
          emptyStrataCount +
          ' discrete covariate stratum/strata have zero units in either the treated or control arm.'
      );
    }
    if (sparseStrataCount > 0) {
      warnings.push(
        'Sparse overlap: ' +
          sparseStrataCount +
          ' discrete covariate stratum/strata have fewer than ' +
          OVERLAP_THRESHOLDS.MIN_CELL_COUNT +
          ' observations in an arm.'
      );
    }

    const positivityViolated = emptyStrataCount > 0 || anyDisjointRange || anyCompleteSeparation;
    const extrapolationRisk = positivityViolated || anyCovExtrapolation || severeImbalance;

    return {
      covariateCount: k,
      covariates,
      strataEvaluated,
      strataCount: strata.length,
      strata,
      maxAbsSmd: normalizeZero(maxAbsSmd),
      imbalancedCovariates,
      severeImbalance,
      positivityViolated,
      emptyStrataCount,
      sparseStrataCount,
      sparseCellCount,
      extrapolationRisk,
      warnings
    };
  }

  /* =========================================================================
   * 6. Deterministic Config Fingerprinting & Staleness Detection
   * ========================================================================= */

  function normalizeString(val) {
    return typeof val === 'string' ? val.trim() : '';
  }

  function normalizePrimitiveToken(val) {
    if (val === undefined || val === null) return null;
    if (typeof val === 'number') return Number.isFinite(val) ? String(normalizeZero(val)) : null;
    if (typeof val === 'boolean') return val ? 'true' : 'false';
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return trimmed === '' ? null : trimmed;
    }
    return null;
  }

  function canonicalizeAdjustmentSet(adjustmentSet, strategy) {
    if (strategy === 'randomized_experiment') return [];
    if (!Array.isArray(adjustmentSet)) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < adjustmentSet.length; i += 1) {
      const id = adjustmentSet[i];
      if (typeof id === 'string' && id.trim() !== '' && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    out.sort(cmpStr);
    return out;
  }

  function canonicalizeDesignEvidence(designEvidence, strategy) {
    if (strategy !== 'randomized_experiment') return null;
    if (!isPlainObject(designEvidence)) {
      return { explicitAssignmentConfirmed: false, randomizationProtocol: '' };
    }
    return {
      explicitAssignmentConfirmed: designEvidence.explicitAssignmentConfirmed === true,
      randomizationProtocol: normalizeString(designEvidence.randomizationProtocol)
    };
  }

  function extractModelNodeUnits(model, relevantNodeIds) {
    const out = {};
    if (!model || !Array.isArray(model.nodes)) return out;
    const nodeById = new Map();
    for (let i = 0; i < model.nodes.length; i += 1) {
      const n = model.nodes[i];
      if (n && typeof n === 'object' && typeof n.id === 'string') {
        nodeById.set(n.id, n);
      }
    }
    const sortedIds = Array.from(new Set(relevantNodeIds.filter((id) => typeof id === 'string' && id.length > 0))).sort(cmpStr);
    for (let i = 0; i < sortedIds.length; i += 1) {
      const id = sortedIds[i];
      const node = nodeById.get(id);
      if (node) {
        out[id] = typeof node.unit === 'string' ? node.unit.trim() : '';
      }
    }
    return out;
  }

  function buildConfigFingerprintBasis(dataset, model, spec) {
    const safeSpec = isPlainObject(spec) ? spec : {};
    const estimand = safeSpec.estimand === undefined ? SUPPORTED_ESTIMAND : safeSpec.estimand;
    const strategy = typeof safeSpec.strategy === 'string' ? safeSpec.strategy : null;
    const seType =
      strategy === 'randomized_experiment'
        ? 'welch'
        : safeSpec.seType === undefined
          ? 'HC3'
          : safeSpec.seType;
    const adjustmentSet = canonicalizeAdjustmentSet(safeSpec.adjustmentSet, strategy);
    const designEvidence = canonicalizeDesignEvidence(safeSpec.designEvidence, strategy);

    const mapping = isPlainObject(safeSpec.mapping) ? safeSpec.mapping : {};
    const treatmentMap = isPlainObject(mapping.treatment) ? mapping.treatment : {};
    const outcomeMap = isPlainObject(mapping.outcome) ? mapping.outcome : {};
    const rawCovs = Array.isArray(mapping.covariates) ? mapping.covariates : [];

    const canonicalCovs = [];
    const relevantNodeIds = [];
    if (typeof treatmentMap.nodeId === 'string') relevantNodeIds.push(treatmentMap.nodeId);
    if (typeof outcomeMap.nodeId === 'string') relevantNodeIds.push(outcomeMap.nodeId);

    for (let i = 0; i < rawCovs.length; i += 1) {
      const c = rawCovs[i];
      if (!isPlainObject(c)) continue;
      if (typeof c.nodeId === 'string') relevantNodeIds.push(c.nodeId);
      canonicalCovs.push({
        nodeId: typeof c.nodeId === 'string' ? c.nodeId : null,
        column: typeof c.column === 'string' ? c.column : null,
        unit: normalizeString(c.unit)
      });
    }
    canonicalCovs.sort(function (a, b) {
      const c1 = cmpStr(String(a.nodeId || ''), String(b.nodeId || ''));
      return c1 !== 0 ? c1 : cmpStr(String(a.column || ''), String(b.column || ''));
    });

    for (let i = 0; i < adjustmentSet.length; i += 1) {
      relevantNodeIds.push(adjustmentSet[i]);
    }

    const datasetSha256 =
      dataset && typeof dataset === 'object' && typeof dataset.rawSha256 === 'string'
        ? dataset.rawSha256
        : null;

    let graphDigest = null;
    try {
      const Graph = getGraphModule();
      if (model && typeof model === 'object' && Array.isArray(model.nodes) && Array.isArray(model.edges)) {
        graphDigest = Graph.graphDigest(model);
      }
    } catch (_err) {
      graphDigest = null;
    }

    const modelNodeUnits = extractModelNodeUnits(model, relevantNodeIds);
    const mappingUnits = {
      treatment: normalizeString(treatmentMap.unit),
      outcome: normalizeString(outcomeMap.unit),
      covariates: canonicalCovs.reduce(function (acc, c) {
        if (c.nodeId) acc[c.nodeId] = c.unit;
        return acc;
      }, {})
    };

    const canonicalMapping = {
      designStructure:
        mapping.designStructure === undefined || mapping.designStructure === null
          ? 'independent_units'
          : mapping.designStructure,
      unitIdColumn:
        typeof mapping.unitIdColumn === 'string' && mapping.unitIdColumn !== ''
          ? mapping.unitIdColumn
          : null,
      treatment: {
        nodeId: typeof treatmentMap.nodeId === 'string' ? treatmentMap.nodeId : null,
        column: typeof treatmentMap.column === 'string' ? treatmentMap.column : null,
        treatedValue: normalizePrimitiveToken(treatmentMap.treatedValue),
        controlValue: normalizePrimitiveToken(treatmentMap.controlValue),
        unit: mappingUnits.treatment
      },
      outcome: {
        nodeId: typeof outcomeMap.nodeId === 'string' ? outcomeMap.nodeId : null,
        column: typeof outcomeMap.column === 'string' ? outcomeMap.column : null,
        unit: mappingUnits.outcome
      },
      covariates: canonicalCovs,
      population: normalizeString(mapping.population),
      period: normalizeString(mapping.period)
    };

    const payload = {
      estimatorVersion: ESTIMATOR_VERSION,
      receiptVersion: RECEIPT_VERSION,
      datasetSha256,
      graphDigest,
      estimand,
      strategy,
      seType,
      adjustmentSet,
      designEvidence,
      mapping: canonicalMapping,
      modelNodeUnits
    };

    return {
      payload,
      datasetSha256,
      graphDigest,
      estimand,
      strategy,
      seType,
      adjustmentSet,
      designEvidence,
      mappingUnits,
      modelNodeUnits,
      canonicalMapping
    };
  }

  function computeConfigFingerprint(dataset, model, spec) {
    const Dataset = getDatasetModule();
    const basis = buildConfigFingerprintBasis(dataset, model, spec);
    return Dataset.canonicalFingerprint(basis.payload, RECEIPT_VERSION);
  }

  function unwrapReceipt(receiptOrWrapper) {
    if (!isPlainObject(receiptOrWrapper)) return null;
    if (isPlainObject(receiptOrWrapper.receipt) && receiptOrWrapper.configFingerprint === undefined) {
      return receiptOrWrapper.receipt;
    }
    return receiptOrWrapper;
  }

  function isReceiptStale(receiptOrWrapper, dataset, model, spec) {
    const receipt = unwrapReceipt(receiptOrWrapper);
    if (!receipt || typeof receipt.configFingerprint !== 'string') {
      return { stale: true, reasons: ['missing_or_invalid_receipt'] };
    }

    const Dataset = getDatasetModule();
    const basis = buildConfigFingerprintBasis(dataset, model, spec);
    const currentFingerprint = Dataset.canonicalFingerprint(basis.payload, RECEIPT_VERSION);

    if (
      currentFingerprint === receipt.configFingerprint &&
      basis.datasetSha256 === receipt.datasetSha256 &&
      basis.graphDigest === receipt.graphDigest
    ) {
      return { stale: false, reasons: [] };
    }

    const reasons = [];
    if (basis.datasetSha256 !== receipt.datasetSha256) {
      reasons.push('dataset_changed');
    }
    if (basis.graphDigest !== receipt.graphDigest) {
      reasons.push('graph_structure_changed');
    }
    if (receipt.estimatorVersion !== ESTIMATOR_VERSION || receipt.receiptVersion !== RECEIPT_VERSION) {
      reasons.push('version_changed');
    }
    if (basis.estimand !== receipt.estimand) {
      reasons.push('estimand_changed');
    }
    if (basis.strategy !== receipt.strategy) {
      reasons.push('strategy_changed');
    }
    if (basis.seType !== receipt.seType) {
      reasons.push('se_type_changed');
    }

    const prevAdj = Array.isArray(receipt.adjustmentSet) ? receipt.adjustmentSet : [];
    if (JSON.stringify(basis.adjustmentSet) !== JSON.stringify(prevAdj)) {
      reasons.push('adjustment_set_changed');
    }

    if (JSON.stringify(basis.designEvidence) !== JSON.stringify(receipt.designEvidence || null)) {
      reasons.push('design_evidence_changed');
    }

    const prevMeta = isPlainObject(receipt.configMeta) ? receipt.configMeta : null;
    if (prevMeta) {
      const mappingUnitsChanged =
        JSON.stringify(basis.mappingUnits) !== JSON.stringify(prevMeta.mappingUnits || null);
      const modelUnitsChanged =
        JSON.stringify(basis.modelNodeUnits) !== JSON.stringify(prevMeta.modelNodeUnits || null);
      if (mappingUnitsChanged || modelUnitsChanged) {
        reasons.push('units_changed');
      }
      if (
        prevMeta.canonicalMapping &&
        JSON.stringify(basis.canonicalMapping) !== JSON.stringify(prevMeta.canonicalMapping) &&
        !mappingUnitsChanged
      ) {
        reasons.push('mapping_or_config_changed');
      }
    } else if (isPlainObject(receipt.units)) {
      if (
        basis.mappingUnits.treatment !== receipt.units.treatment ||
        basis.mappingUnits.outcome !== receipt.units.outcome
      ) {
        reasons.push('units_changed');
      }
    }

    if (reasons.length === 0) {
      reasons.push('config_fingerprint_changed');
    }

    return { stale: true, reasons };
  }

  /* =========================================================================
   * 7. Main Identification-Gated Entry Point: estimateATE
   * ========================================================================= */

  function computeDescriptiveAssociation(Y, T) {
    const treatedY = [];
    const controlY = [];
    for (let i = 0; i < Y.length; i += 1) {
      if (T[i] === 1) treatedY.push(Y[i]);
      else controlY.push(Y[i]);
    }
    if (treatedY.length < OVERLAP_THRESHOLDS.MIN_ARM_N || controlY.length < OVERLAP_THRESHOLDS.MIN_ARM_N) {
      return null;
    }

    const welch = welchTwoSample(treatedY, controlY);
    if (welch.ok) {
      return {
        classification: 'unidentified_association',
        causalEligible: false,
        method: 'naive_difference_in_means',
        estimate: welch.estimate,
        meanTreated: welch.meanTreated,
        meanControl: welch.meanControl,
        se: welch.se,
        df: welch.df,
        ci95: welch.ci95,
        pValue: welch.pValue,
        nTreated: welch.nTreated,
        nControl: welch.nControl,
        note: 'Unadjusted observational association (naive difference in means). Do not interpret as a causal effect without valid identification.'
      };
    }

    const stT = welfordStats(treatedY);
    const stC = welfordStats(controlY);
    return {
      classification: 'unidentified_association',
      causalEligible: false,
      method: 'naive_difference_in_means',
      estimate: normalizeZero(stT.mean - stC.mean),
      meanTreated: stT.mean,
      meanControl: stC.mean,
      se: null,
      df: null,
      ci95: null,
      pValue: null,
      nTreated: stT.n,
      nControl: stC.n,
      note: 'Unadjusted observational association (naive difference in means); standard error unavailable (' + welch.errorCode + '). Do not interpret as a causal effect.'
    };
  }

  function buildReceipt(fields) {
    const receipt = {
      ok: Boolean(fields.ok),
      receiptVersion: RECEIPT_VERSION,
      estimatorVersion: ESTIMATOR_VERSION,
      classification: fields.classification,
      causalEligible: Boolean(fields.causalEligible),
      estimand: fields.estimand,
      strategy: fields.strategy,
      method: fields.method || null,
      seType: fields.seType || null,
      population: fields.population || '',
      period: fields.period || '',
      units: {
        treatment: fields.units && fields.units.treatment ? fields.units.treatment : '',
        outcome: fields.units && fields.units.outcome ? fields.units.outcome : ''
      },
      treatmentCoding: fields.treatmentCoding || null,
      adjustmentSet: Array.isArray(fields.adjustmentSet) ? fields.adjustmentSet.slice() : [],
      designEvidence: fields.designEvidence || null,
      assumptions: Array.isArray(fields.assumptions) ? fields.assumptions.slice() : [],
      caveats: Array.isArray(fields.caveats) ? fields.caveats.slice() : [],
      errors: Array.isArray(fields.errors) ? fields.errors.slice() : [],
      datasetSha256: fields.datasetSha256 || null,
      graphDigest: fields.graphDigest || null,
      configFingerprint: fields.configFingerprint || null,
      sampleSummary: fields.sampleSummary || {
        nTotal: 0,
        nUsed: 0,
        nTreated: 0,
        nControl: 0,
        exclusions: null
      },
      estimate: fields.estimate !== undefined ? fields.estimate : null,
      se: fields.se !== undefined ? fields.se : null,
      seHC2: fields.seHC2 !== undefined ? fields.seHC2 : null,
      seHC3: fields.seHC3 !== undefined ? fields.seHC3 : null,
      df: fields.df !== undefined ? fields.df : null,
      ci95: Array.isArray(fields.ci95) ? fields.ci95.slice() : null,
      pValue: fields.pValue !== undefined ? fields.pValue : null,
      descriptiveAssociation: fields.descriptiveAssociation || null,
      diagnostics: fields.diagnostics || {
        identification: null,
        overlap: null,
        balance: null,
        tinySample: {
          flagged: false,
          nTreated: 0,
          nControl: 0,
          threshold: OVERLAP_THRESHOLDS.TINY_SAMPLE_N_PER_ARM,
          message: null
        },
        rank: null
      },
      configMeta: fields.configMeta || null,
      computedAt: fields.computedAt,
      privacyNote: PRIVACY_NOTE,
      unverifiedImportNote: UNVERIFIED_IMPORT_NOTE
    };

    return deepFreeze(receipt);
  }

  function estimateATE(dataset, model, spec) {
    const Dataset = getDatasetModule();
    const Graph = getGraphModule();

    const safeSpec = isPlainObject(spec) ? spec : {};
    const computedAt =
      typeof safeSpec.computedAt === 'string' && safeSpec.computedAt.trim().length > 0
        ? safeSpec.computedAt.trim()
        : new Date().toISOString();

    const basis = buildConfigFingerprintBasis(dataset, model, safeSpec);
    let configFingerprint = null;
    try {
      configFingerprint = Dataset.canonicalFingerprint(basis.payload, RECEIPT_VERSION);
    } catch (_err) {
      configFingerprint = null;
    }

    const configMeta = {
      mappingUnits: basis.mappingUnits,
      modelNodeUnits: basis.modelNodeUnits,
      canonicalMapping: basis.canonicalMapping
    };

    const baseMeta = {
      estimand: basis.estimand,
      strategy: basis.strategy,
      seType: basis.seType,
      population: basis.canonicalMapping.population,
      period: basis.canonicalMapping.period,
      units: {
        treatment: basis.mappingUnits.treatment,
        outcome: basis.mappingUnits.outcome
      },
      adjustmentSet: basis.adjustmentSet,
      designEvidence: basis.designEvidence,
      datasetSha256: basis.datasetSha256,
      graphDigest: basis.graphDigest,
      configFingerprint,
      configMeta,
      computedAt
    };

    // Step 0: Validate spec, estimand, strategy, seType, and DAG structure
    const preErrors = [];
    if (!isPlainObject(spec)) {
      preErrors.push({
        code: 'INVALID_SPEC',
        path: 'spec',
        message: 'Estimation specification must be a plain object.'
      });
    }
    if (basis.estimand !== SUPPORTED_ESTIMAND) {
      preErrors.push({
        code: 'UNSUPPORTED_ESTIMAND',
        path: 'estimand',
        message:
          'Unsupported estimand "' +
          String(basis.estimand) +
          '". v1 supports only binary treatment 1 vs 0 ATE ("' +
          SUPPORTED_ESTIMAND +
          '") on one numeric outcome.'
      });
    }
    if (basis.strategy !== 'randomized_experiment' && basis.strategy !== 'backdoor') {
      preErrors.push({
        code: 'UNSUPPORTED_STRATEGY',
        path: 'strategy',
        message: 'strategy must be "randomized_experiment" or "backdoor".'
      });
    }
    if (basis.strategy === 'backdoor' && basis.seType !== 'HC3' && basis.seType !== 'HC2') {
      preErrors.push({
        code: 'UNSUPPORTED_SE_TYPE',
        path: 'seType',
        message: 'Backdoor OLS requires seType "HC3" or "HC2".'
      });
    }

    let builtGraph = null;
    try {
      builtGraph = Graph.buildGraph(model);
    } catch (err) {
      preErrors.push({
        code: 'INVALID_DAG',
        path: 'model',
        message: 'Invalid causal DAG: ' + (err && err.message ? err.message : String(err))
      });
    }

    if (preErrors.length > 0) {
      return buildReceipt(
        Object.assign({}, baseMeta, {
          ok: false,
          classification: 'blocked',
          causalEligible: false,
          errors: preErrors,
          caveats: ['Estimation blocked before analysis due to invalid specification or DAG structure.']
        })
      );
    }

    // Step 1: Mapping Gate via CausalDataset.validateMapping
    const mapRes = Dataset.validateMapping(dataset, model, safeSpec.mapping);
    const mapSummary = mapRes.summary || {};
    const sampleSummary = {
      nTotal: mapSummary.nTotal || 0,
      nUsed: mapSummary.nUsed || 0,
      nTreated: mapSummary.nTreated || 0,
      nControl: mapSummary.nControl || 0,
      exclusions: mapSummary.exclusions || null
    };

    const treatmentCoding = mapSummary.treatment
      ? {
          nodeId: mapSummary.treatment.nodeId,
          column: mapSummary.treatment.column,
          treatedValue: mapSummary.treatment.treatedValue,
          controlValue: mapSummary.treatment.controlValue
        }
      : null;

    const tinyFlagged =
      sampleSummary.nTreated < OVERLAP_THRESHOLDS.TINY_SAMPLE_N_PER_ARM ||
      sampleSummary.nControl < OVERLAP_THRESHOLDS.TINY_SAMPLE_N_PER_ARM;
    const tinySampleDiag = {
      flagged: tinyFlagged,
      nTreated: sampleSummary.nTreated,
      nControl: sampleSummary.nControl,
      threshold: OVERLAP_THRESHOLDS.TINY_SAMPLE_N_PER_ARM,
      message: tinyFlagged
        ? 'Small sample size: avoid claiming sign certainty or extrapolating from tiny arms.'
        : null
    };

    const caveats = [];
    if (Array.isArray(mapRes.warnings)) {
      for (let i = 0; i < mapRes.warnings.length; i += 1) {
        caveats.push(mapRes.warnings[i].message);
      }
    }

    if (!mapRes.ok || !mapRes.analysisData) {
      return buildReceipt(
        Object.assign({}, baseMeta, {
          ok: false,
          classification: 'blocked',
          causalEligible: false,
          treatmentCoding,
          sampleSummary,
          errors: mapRes.errors,
          caveats: caveats.concat(['Mapping validation failed; empirical estimation was blocked.']),
          diagnostics: {
            identification: null,
            overlap: null,
            balance: null,
            tinySample: tinySampleDiag,
            rank: null
          }
        })
      );
    }

    const { Y, T, XCovs, covariateNames } = mapRes.analysisData;

    // Step 2A: Randomized Experiment Strategy
    if (basis.strategy === 'randomized_experiment') {
      const ev = basis.designEvidence;
      const hasConfirmedAssignment = ev.explicitAssignmentConfirmed === true;
      const hasProtocol = ev.randomizationProtocol.length > 0;
      const idDiag = {
        strategy: 'randomized_experiment',
        explicitAssignmentConfirmed: hasConfirmedAssignment,
        hasRandomizationProtocol: hasProtocol
      };

      const rctErrors = [];
      if (!hasConfirmedAssignment) {
        rctErrors.push({
          code: 'MISSING_RANDOMIZATION_CONFIRMATION',
          path: 'designEvidence.explicitAssignmentConfirmed',
          message:
            'Randomized strategy requires explicit confirmation that treatment was randomly assigned (designEvidence.explicitAssignmentConfirmed === true). Do not treat observational data as randomized.'
        });
      }
      if (!hasProtocol) {
        rctErrors.push({
          code: 'MISSING_RANDOMIZATION_PROTOCOL',
          path: 'designEvidence.randomizationProtocol',
          message:
            'Randomized strategy requires a non-empty designEvidence.randomizationProtocol describing the assignment mechanism.'
        });
      }

      if (rctErrors.length > 0) {
        const descAssoc =
          safeSpec.computeDescriptiveContrast === true ? computeDescriptiveAssociation(Y, T) : null;
        return buildReceipt(
          Object.assign({}, baseMeta, {
            ok: false,
            classification: 'blocked',
            causalEligible: false,
            method: 'welch_two_sample',
            seType: 'welch',
            treatmentCoding,
            sampleSummary,
            errors: rctErrors,
            descriptiveAssociation: descAssoc,
            caveats: caveats.concat([
              'Randomized causal estimation blocked because explicit randomization design evidence was not provided.'
            ]),
            diagnostics: {
              identification: idDiag,
              overlap: null,
              balance: null,
              tinySample: tinySampleDiag,
              rank: null
            }
          })
        );
      }

      const treatedY = [];
      const controlY = [];
      for (let i = 0; i < Y.length; i += 1) {
        if (T[i] === 1) treatedY.push(Y[i]);
        else controlY.push(Y[i]);
      }

      const welch = welchTwoSample(treatedY, controlY);
      if (!welch.ok) {
        return buildReceipt(
          Object.assign({}, baseMeta, {
            ok: false,
            classification: 'blocked',
            causalEligible: false,
            method: 'welch_two_sample',
            seType: 'welch',
            treatmentCoding,
            sampleSummary,
            errors: [{ code: welch.errorCode, path: 'outcome', message: welch.message }],
            caveats: caveats.concat(welch.warnings || []),
            diagnostics: {
              identification: idDiag,
              overlap: null,
              balance: null,
              tinySample: tinySampleDiag,
              rank: null
            }
          })
        );
      }

      const rctAssumptions = [
        'Valid random treatment assignment according to the documented randomization protocol (no unmeasured confounding by design).',
        'No interference / SUTVA: each unit is independent (one row per randomized unit) and one unit\'s assignment does not affect another unit\'s outcome.',
        'Consistency: binary treatment 1 vs 0 represents well-defined assigned interventions.',
        'Intention-to-treat (ITT) outcome completeness: outcome missingness is non-differential or accounted for by explicit exclusions.'
      ];

      const rctCaveats = caveats.concat(welch.warnings || []);
      rctCaveats.push(
        'Welch t-interval assumes approximate normality of arm sample means; finite-sample accuracy depends on arm size and outcome skewness.'
      );

      return buildReceipt(
        Object.assign({}, baseMeta, {
          ok: true,
          classification: 'conditional_causal_estimate',
          causalEligible: true,
          method: 'welch_two_sample',
          seType: 'welch',
          treatmentCoding,
          sampleSummary,
          estimate: welch.estimate,
          se: welch.se,
          seHC2: null,
          seHC3: null,
          df: welch.df,
          ci95: welch.ci95,
          pValue: welch.pValue,
          descriptiveAssociation: null,
          assumptions: rctAssumptions,
          caveats: rctCaveats,
          errors: [],
          diagnostics: {
            identification: idDiag,
            overlap: null,
            balance: null,
            tinySample: tinySampleDiag,
            rank: null
          }
        })
      );
    }

    // Step 2B: Observational Backdoor Strategy
    const treatmentId = mapSummary.treatment.nodeId;
    const outcomeId = mapSummary.outcome.nodeId;

    // Descriptive naive contrast (explicitly labeled unidentified_association, NEVER causal)
    const descriptiveAssociation =
      safeSpec.computeDescriptiveContrast === false ? null : computeDescriptiveAssociation(Y, T);

    const blockErrors = [];

    if (
      safeSpec.adjustmentSet !== undefined &&
      safeSpec.adjustmentSet !== null &&
      (!Array.isArray(safeSpec.adjustmentSet) ||
        safeSpec.adjustmentSet.some(function (id) {
          return typeof id !== 'string' || id.trim() === '';
        }))
    ) {
      blockErrors.push({
        code: 'INVALID_ADJUSTMENT_SET',
        path: 'adjustmentSet',
        message: 'adjustmentSet must be an array of non-empty graph node ID strings.'
      });
    }

    const selectedZ = basis.adjustmentSet;
    const backdoorAnalysis = Graph.analyzeBackdoor(builtGraph, treatmentId, outcomeId);

    // Check unknown nodes in selectedZ before calling isValidAdjustmentSet
    const unknownAdjNodes = selectedZ.filter(function (id) {
      return !builtGraph.nodeById.has(id);
    });
    if (unknownAdjNodes.length > 0) {
      blockErrors.push({
        code: 'UNKNOWN_ADJUSTMENT_NODE',
        path: 'adjustmentSet',
        message: 'Adjustment set contains unknown graph node(s): ' + unknownAdjNodes.join(', ')
      });
    }

    let validAdj = null;
    if (unknownAdjNodes.length === 0) {
      validAdj = Graph.isValidAdjustmentSet(builtGraph, treatmentId, outcomeId, selectedZ);
      if (!validAdj.valid) {
        const reasonsText = validAdj.reasons.map((r) => r.message).join(' ');
        blockErrors.push({
          code: 'INVALID_ADJUSTMENT_SET',
          path: 'adjustmentSet',
          message: 'Selected adjustment set is not backdoor-valid: ' + reasonsText
        });
      }
    }

    if (backdoorAnalysis.searchTruncated) {
      caveats.push(
        'Minimal adjustment set enumeration was truncated on this large graph; exact d-separation was still evaluated for your selected adjustment set.'
      );
    }

    // Verify every selected adjustment node is mapped in mapping.covariates and observed !== false
    const covIndexByNodeId = new Map();
    for (let i = 0; i < covariateNames.length; i += 1) {
      covIndexByNodeId.set(covariateNames[i], i);
    }

    const unmappedAdj = [];
    const unobservedAdj = [];
    for (let i = 0; i < selectedZ.length; i += 1) {
      const nodeId = selectedZ[i];
      const node = builtGraph.nodeById.get(nodeId);
      if (node && node.observed === false) {
        unobservedAdj.push(nodeId);
      }
      if (!covIndexByNodeId.has(nodeId)) {
        unmappedAdj.push(nodeId);
      }
    }

    if (unobservedAdj.length > 0) {
      blockErrors.push({
        code: 'UNOBSERVED_ADJUSTMENT_COVARIATE',
        path: 'adjustmentSet',
        message: 'Selected adjustment node(s) are unobserved (observed: false): ' + unobservedAdj.join(', ')
      });
    }
    if (unmappedAdj.length > 0) {
      blockErrors.push({
        code: 'UNMAPPED_ADJUSTMENT_COVARIATE',
        path: 'mapping.covariates',
        message:
          'Selected adjustment node(s) are not mapped to dataset columns in mapping.covariates: ' +
          unmappedAdj.join(', ')
      });
    }

    const identificationDiag = {
      strategy: 'backdoor',
      treatment: treatmentId,
      outcome: outcomeId,
      identifiable: backdoorAnalysis.identifiable,
      blockedByDefault: backdoorAnalysis.blockedByDefault,
      reason: backdoorAnalysis.reason,
      searchTruncated: backdoorAnalysis.searchTruncated,
      pathsTruncated: backdoorAnalysis.pathsTruncated,
      minimalAdjustmentSets: backdoorAnalysis.minimalAdjustmentSets,
      selectedAdjustmentSet: selectedZ.slice(),
      selectedSetValid: validAdj ? validAdj.valid : false,
      reasons: validAdj ? validAdj.reasons : [],
      includesTreatmentOrOutcome: validAdj ? validAdj.includesTreatmentOrOutcome : false,
      includesDescendantOfTreatment: validAdj ? validAdj.includesDescendantOfTreatment : false,
      mediatorBiasNodes: validAdj ? validAdj.mediatorBiasNodes : [],
      usesUnobserved: validAdj ? validAdj.usesUnobserved : unobservedAdj,
      openedColliderPaths: validAdj ? validAdj.openedColliderPaths : [],
      unblockedBackdoorPaths: validAdj
        ? validAdj.unblockedBackdoorPaths
        : backdoorAnalysis.unblockedBackdoorPaths
    };

    // Extract selected adjustment columns (if all selectedZ are mapped)
    let XSelected = null;
    let overlapDiag = null;
    let balanceDiag = null;
    let olsRes = null;

    if (unmappedAdj.length === 0) {
      const colIndices = selectedZ.map((id) => covIndexByNodeId.get(id));
      XSelected = new Array(Y.length);
      for (let r = 0; r < Y.length; r += 1) {
        const srcRow = XCovs[r];
        const dstRow = new Array(colIndices.length);
        for (let c = 0; c < colIndices.length; c += 1) {
          dstRow[c] = srcRow[colIndices[c]];
        }
        XSelected[r] = dstRow;
      }

      overlapDiag = computeOverlapAndBalance(T, XSelected, selectedZ);
      balanceDiag = {
        maxAbsSmd: overlapDiag.maxAbsSmd,
        severeImbalance: overlapDiag.severeImbalance,
        imbalancedCovariates: overlapDiag.imbalancedCovariates,
        covariates: overlapDiag.covariates.map((c) => ({
          name: c.name,
          smd: c.smd,
          absSmd: c.absSmd,
          treatedMean: c.treated.mean,
          controlMean: c.control.mean
        }))
      };

      if (overlapDiag.positivityViolated) {
        blockErrors.push({
          code: 'POSITIVITY_VIOLATION',
          path: 'diagnostics.overlap',
          message:
            'Empirical positivity / overlap violation detected across treatment arms within selected adjustment covariates; causal estimation is blocked.'
        });
      }

      if (overlapDiag.warnings.length > 0) {
        for (let i = 0; i < overlapDiag.warnings.length; i += 1) {
          caveats.push(overlapDiag.warnings[i]);
        }
      }

      // Run OLS only to verify rank/leverage/inference if no positivity violation;
      // causal estimate is still withheld whenever ANY blockError is present.
      if (!overlapDiag.positivityViolated) {
        olsRes = olsBackdoorHC(Y, T, XSelected, { seType: basis.seType });
        if (!olsRes.ok) {
          blockErrors.push({
            code: olsRes.errorCode,
            path: 'estimator.ols',
            message: olsRes.message
          });
        }
      }
    }

    const rankDiag = olsRes
      ? {
          rank: olsRes.rank !== undefined ? olsRes.rank : null,
          expectedRank: olsRes.expectedRank !== undefined ? olsRes.expectedRank : 2 + selectedZ.length,
          fullRank: olsRes.ok === true,
          maxLeverage: olsRes.maxLeverage !== undefined ? olsRes.maxLeverage : null
        }
      : null;

    if (tinySampleDiag.flagged) {
      caveats.push(tinySampleDiag.message);
    }

    // Hard block gate: withhold causal label and estimate whenever ANY gate fails
    if (blockErrors.length > 0 || !olsRes || !olsRes.ok) {
      const blockedClassification =
        descriptiveAssociation !== null ? 'unidentified_association' : 'blocked';
      caveats.push(
        'Causal estimation was blocked by identification, overlap, or numerical rank gates. Any displayed naive contrast is an unidentified observational association only.'
      );

      return buildReceipt(
        Object.assign({}, baseMeta, {
          ok: false,
          classification: blockedClassification,
          causalEligible: false,
          method: 'ols_backdoor_qr_' + basis.seType.toLowerCase(),
          seType: basis.seType,
          treatmentCoding,
          sampleSummary,
          estimate: null,
          se: null,
          seHC2: null,
          seHC3: null,
          df: null,
          ci95: null,
          pValue: null,
          descriptiveAssociation,
          assumptions: [],
          caveats,
          errors: blockErrors,
          diagnostics: {
            identification: identificationDiag,
            overlap: overlapDiag,
            balance: balanceDiag,
            tinySample: tinySampleDiag,
            rank: rankDiag
          }
        })
      );
    }

    const exchangeabilityAssumption =
      selectedZ.length > 0
        ? 'No unmeasured confounding (conditional exchangeability) given the selected observed adjustment set {' +
          selectedZ.join(', ') +
          '}.'
        : 'No unmeasured confounding (unconditional exchangeability; empty adjustment set {} under declared DAG).';

    const backdoorAssumptions = [
      'Declared DAG correctness: the causal graph accurately represents treatment, outcome, and pretreatment relationships.',
      exchangeabilityAssumption,
      'Positivity / overlap: both treated and control units have non-zero assignment probability across covariate strata.',
      'Consistency: binary treatment 1 vs 0 corresponds to a well-defined intervention with no hidden versions.',
      'No interference / SUTVA: observations represent independent units (one row per unit).',
      'Linear additive conditional-mean and constant-effect functional-form restriction: the OLS treatment coefficient equals the population ATE only under linear additive covariate adjustment or homogeneous treatment effects across Z (do not generalize as a nonparametric ATE).'
    ];

    const finalCaveats = caveats.concat(olsRes.warnings || []);
    finalCaveats.push(
      'Structural DAG backdoor validity is a logical property of the assumed graph, not empirical proof that all confounders are measured.'
    );

    return buildReceipt(
      Object.assign({}, baseMeta, {
        ok: true,
        classification: 'conditional_causal_estimate',
        causalEligible: true,
        method: olsRes.method,
        seType: olsRes.seType,
        treatmentCoding,
        sampleSummary,
        estimate: olsRes.estimate,
        se: olsRes.se,
        seHC2: olsRes.seHC2,
        seHC3: olsRes.seHC3,
        df: olsRes.df,
        ci95: olsRes.ci95,
        pValue: olsRes.pValue,
        descriptiveAssociation,
        assumptions: backdoorAssumptions,
        caveats: finalCaveats,
        errors: [],
        diagnostics: {
          identification: identificationDiag,
          overlap: overlapDiag,
          balance: balanceDiag,
          tinySample: tinySampleDiag,
          rank: rankDiag
        }
      })
    );
  }

  /* =========================================================================
   * 8. Sanitized Summary Export Helper
   * ========================================================================= */

  function sanitizeReceiptForExport(receiptOrWrapper) {
    const src = unwrapReceipt(receiptOrWrapper);
    if (!src) {
      throw new TypeError('sanitizeReceiptForExport expects a receipt plain object.');
    }

    const out = {};
    const seen = new WeakSet();
    for (let i = 0; i < ALLOWED_RECEIPT_KEYS.length; i += 1) {
      const k = ALLOWED_RECEIPT_KEYS[i];
      if (Object.prototype.hasOwnProperty.call(src, k)) {
        out[k] = sanitizeJsonClone(src[k], seen);
      }
    }

    // Always enforce canonical privacy and unverified-import notices on exported summary.
    out.privacyNote = PRIVACY_NOTE;
    out.unverifiedImportNote = UNVERIFIED_IMPORT_NOTE;
    if (out.receiptVersion === undefined) out.receiptVersion = RECEIPT_VERSION;
    if (out.estimatorVersion === undefined) out.estimatorVersion = ESTIMATOR_VERSION;

    return deepFreeze(out);
  }

  /* =========================================================================
   * Public UMD API (strictly zero ATE-to-edge promotion methods)
   * ========================================================================= */

  const api = Object.freeze({
    ESTIMATOR_VERSION,
    RECEIPT_VERSION,
    SUPPORTED_ESTIMAND,
    PRIVACY_NOTE,
    UNVERIFIED_IMPORT_NOTE,
    OVERLAP_THRESHOLDS,
    tPValueTwoSided,
    tCriticalTwoSided,
    welchTwoSample,
    olsBackdoorHC,
    computeOverlapAndBalance,
    computeConfigFingerprint,
    isReceiptStale,
    sanitizeReceiptForExport,
    estimateATE
  });

  if (isNode) {
    module.exports = api;
  } else {
    root.CausalEstimator = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
