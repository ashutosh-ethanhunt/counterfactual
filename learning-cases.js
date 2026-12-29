/* Counterfactual Phase 7: Original Synthetic Business Case Catalog & Deterministic Fixtures.
 * Zero-dependency UMD module (browser global: CausalLearningCases, Node: module.exports).
 *
 * Scientific & safety invariants:
 *   - All four businesses, models, and datasets are 100% invented and explicitly labelled synthetic.
 *   - Pure declarative case data only: zero executable expressions, zero HTML, zero em dashes.
 *   - Every seed model passes CausalSchema.validate() and CausalWorkspaceStore.validateAllScenarios().
 *   - Every numeric oracle is independently verified against Counterfactual's authoritative engines.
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

  const CASE_SCHEMA_VERSION = 1;

  function deepFreeze(obj) {
    if (!obj || typeof obj !== 'object' || Object.isFrozen(obj)) return obj;
    Object.freeze(obj);
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i += 1) {
      deepFreeze(obj[keys[i]]);
    }
    return obj;
  }

  function cloneJson(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function ensureCanonicalV1Fields(m) {
    const out = cloneJson(m);
    out.schemaVersion = 1;
    out.meta = Object.assign(
      { id: 'synthetic-case', title: 'Synthetic case', description: '', createdAt: null, updatedAt: null },
      out.meta || {}
    );
    if (out.meta.createdAt === undefined) out.meta.createdAt = null;
    if (out.meta.updatedAt === undefined) out.meta.updatedAt = null;
    out.provenance = Object.assign(
      { sourceType: 'assumption', citation: 'Counterfactual synthetic learning case', strength: 'low', rationale: 'Synthetic teaching fixture.', updatedAt: null },
      out.provenance || {}
    );
    out.nodes = (out.nodes || []).map(function (n) {
      const p = Object.assign(
        { sourceType: 'assumption', citation: '', strength: 'low', rationale: '', updatedAt: null },
        n.provenance || {}
      );
      return Object.assign({}, n, { observed: n.observed !== false, provenance: p });
    });
    out.edges = (out.edges || []).map(function (e) {
      const p = Object.assign(
        { sourceType: 'assumption', citation: '', strength: 'low', rationale: '', updatedAt: null },
        e.provenance || {}
      );
      return Object.assign({}, e, { provenance: p });
    });
    out.layout = out.layout && typeof out.layout === 'object' ? out.layout : { positions: {} };
    if (!out.layout.positions) out.layout.positions = {};
    if (!out.layout.viewport || typeof out.layout.viewport !== 'object') {
      out.layout.viewport = { panX: 0, panY: 0, zoom: 1 };
    }
    return out;
  }

  /* =========================================================================
   * Seed Models (canonical schemaVersion: 1, all-scenario validated)
   * ========================================================================= */

  function buildCase1SeedModel() {
    const WS = resolveDep('CausalWorkspaceStore', './workspace-store.js');
    if (WS && typeof WS.createSeedModelV1 === 'function') {
      const m = WS.createSeedModelV1();
      m.meta = Object.assign({}, m.meta, {
        id: 'case-1-kaveri-retail',
        title: 'Kaveri Home Retail (Synthetic Case 1)'
      });
      return m;
    }
    throw new Error('CausalWorkspaceStore is required to build Case 1 seed model.');
  }

  function buildCase2SeedModel() {
    const DS = resolveDep('CausalDataset', './dataset.js');
    if (DS && typeof DS.createSyntheticConfoundedDataset === 'function') {
      const conf = DS.createSyntheticConfoundedDataset();
      const m = cloneJson(conf.model);
      m.meta = Object.assign({}, m.meta, {
        id: 'case-2-narmada-loyalty',
        title: 'Narmada Mart Loyalty Coupon (Synthetic Case 2)'
      });
      if (!m.layout || !m.layout.positions) {
        m.layout = {
          positions: {
            confounder_z: { x: 180, y: 80 },
            treatment: { x: 180, y: 290 },
            outcome: { x: 520, y: 190 }
          }
        };
      }
      if (!Array.isArray(m.scenarios) || m.scenarios.length === 0) {
        m.scenarios = [
          { id: 'reference', name: 'Reference', isReference: true, overrides: {} }
        ];
      }
      return m;
    }
    throw new Error('CausalDataset is required to build Case 2 seed model.');
  }

  function buildCase3SeedModel() {
    // Deccan Fresh: exact closed-form 5-node linear model verified by Gate A & Gate B oracles:
    // units_sold = 100 + 3.0*promo_spend + 0.8*(store_reach - 60) + 5*(cold_chain - 1)
    // gross_margin = 40 + 0.5*promo_spend + 0.2*(store_reach - 60) + 2.5*(cold_chain - 1)
    return {
      schemaVersion: 1,
      meta: {
        id: 'case-3-deccan-fresh',
        title: 'Deccan Fresh Allocation (Synthetic Case 3)',
        description: 'Synthetic multi-lever allocation model for bounded discrete optimization practice.'
      },
      nodes: [
        {
          id: 'cold_chain',
          name: 'Cold-chain readiness',
          role: 'context',
          unit: 'index',
          base: 1,
          observed: true,
          note: 'Fixed seasonal logistics index (context variable, not directly optimized).',
          provenance: { sourceType: 'assumption', strength: 'medium', rationale: 'Synthetic operational baseline.' }
        },
        {
          id: 'promo_spend',
          name: 'Trade promo spend',
          role: 'intervention',
          unit: '₹ Cr',
          base: 0,
          observed: true,
          bounds: { min: 0, max: 8 },
          note: 'Manipulable trade promotion budget tested at 0, 4, or 8 ₹ Cr.',
          provenance: { sourceType: 'assumption', strength: 'medium', rationale: 'Synthetic discrete candidate levels.' }
        },
        {
          id: 'store_reach',
          name: 'Store reach',
          role: 'intervention',
          unit: '%',
          base: 60,
          observed: true,
          bounds: { min: 60, max: 80 },
          note: 'Manipulable regional retail coverage tested at 60%, 70%, or 80%.',
          provenance: { sourceType: 'assumption', strength: 'medium', rationale: 'Synthetic coverage options.' }
        },
        {
          id: 'units_sold',
          name: 'Units sold',
          role: 'outcome',
          unit: 'k units',
          base: 100,
          observed: true,
          note: 'Quarterly synthetic volume response.',
          provenance: { sourceType: 'assumption', strength: 'low', rationale: 'Synthetic volume model.' }
        },
        {
          id: 'gross_margin',
          name: 'Gross margin',
          role: 'objective',
          unit: '₹ Cr',
          base: 40,
          observed: true,
          note: 'Objective metric combining volume margin less promo and coverage costs.',
          provenance: { sourceType: 'assumption', strength: 'low', rationale: 'Synthetic margin accounting.' }
        }
      ],
      edges: [
        {
          id: 'df_e1',
          from: 'cold_chain',
          to: 'units_sold',
          coefficient: 5,
          transform: 'linear',
          note: 'Higher cold-chain readiness raises sell-through volume.',
          provenance: { sourceType: 'assumption', strength: 'low', rationale: 'Synthetic context effect.' }
        },
        {
          id: 'df_e2',
          from: 'promo_spend',
          to: 'units_sold',
          coefficient: 3,
          transform: 'linear',
          bounds: { min: 2, max: 4 },
          note: 'Each ₹1 Cr in trade promo adds 3k units under the synthetic linear model.',
          provenance: { sourceType: 'assumption', strength: 'low', rationale: 'Synthetic promo elasticity.' }
        },
        {
          id: 'df_e3',
          from: 'store_reach',
          to: 'units_sold',
          coefficient: 0.8,
          transform: 'linear',
          bounds: { min: 0.5, max: 1.1 },
          note: 'Each +1 percentage point of store reach adds 0.8k units.',
          provenance: { sourceType: 'assumption', strength: 'low', rationale: 'Synthetic reach lift.' }
        },
        {
          id: 'df_e4',
          from: 'units_sold',
          to: 'gross_margin',
          coefficient: 0.5,
          transform: 'linear',
          note: '₹0.5 Cr margin contribution per 1k units sold.',
          provenance: { sourceType: 'assumption', strength: 'medium', rationale: 'Synthetic unit margin.' }
        },
        {
          id: 'df_e5',
          from: 'promo_spend',
          to: 'gross_margin',
          coefficient: -1,
          transform: 'linear',
          note: 'Direct ₹1 Cr cost per ₹1 Cr of trade promo spend.',
          provenance: { sourceType: 'assumption', strength: 'high', rationale: 'Accounting identity in synthetic case.' }
        },
        {
          id: 'df_e6',
          from: 'store_reach',
          to: 'gross_margin',
          coefficient: -0.2,
          transform: 'linear',
          note: 'Logistics and merchandising cost of ₹0.2 Cr per +1 percentage point of reach.',
          provenance: { sourceType: 'assumption', strength: 'medium', rationale: 'Synthetic coverage cost.' }
        }
      ],
      scenarios: [
        { id: 'reference', name: 'Reference', isReference: true, overrides: {} },
        {
          id: 'aggressive_push',
          name: 'Aggressive push (unconstrained)',
          isReference: false,
          overrides: {
            promo_spend: { mode: 'do', value: 8 },
            store_reach: { mode: 'do', value: 80 }
          }
        }
      ],
      layout: {
        positions: {
          cold_chain: { x: 90, y: 70 },
          promo_spend: { x: 90, y: 230 },
          store_reach: { x: 90, y: 390 },
          units_sold: { x: 430, y: 170 },
          gross_margin: { x: 760, y: 270 }
        }
      }
    };
  }

  function buildCase4SeedModel() {
    return {
      schemaVersion: 1,
      meta: {
        id: 'case-4-sahyadri-cloud',
        title: 'Sahyadri Cloud Onboarding (Synthetic Case 4)',
        description: 'Synthetic SaaS onboarding model for fixed-horizon experiment sizing, SRM, and ITT practice.'
      },
      nodes: [
        {
          id: 'onboarding_checklist',
          name: 'Guided checklist',
          role: 'intervention',
          unit: 'binary',
          base: 0,
          observed: true,
          note: 'Randomized onboarding treatment (0 = standard flow, 1 = guided checklist).',
          provenance: { sourceType: 'assumption', strength: 'medium', rationale: 'Planned two-arm 50/50 experiment.' }
        },
        {
          id: 'activation_rate',
          name: 'Week-1 activation',
          role: 'mediator',
          unit: '%',
          base: 40,
          observed: true,
          note: 'Intermediate activation milestone.',
          provenance: { sourceType: 'assumption', strength: 'low', rationale: 'Synthetic hypothesized mediator.' }
        },
        {
          id: 'weekly_spend',
          name: 'Weekly account revenue',
          role: 'outcome',
          unit: 'USD',
          base: 50,
          observed: true,
          note: 'Primary fixed-horizon experiment outcome (baseline mean 50 USD, SD 10 USD, MDE 2 USD).',
          provenance: { sourceType: 'assumption', strength: 'low', rationale: 'Synthetic primary outcome hypothesis.' }
        },
        {
          id: 'net_retention',
          name: 'Net account value',
          role: 'objective',
          unit: 'USD',
          base: 42,
          observed: true,
          note: 'Downstream retention value net of onboarding support.',
          provenance: { sourceType: 'assumption', strength: 'low', rationale: 'Synthetic business objective.' }
        }
      ],
      edges: [
        {
          id: 'sc_e1',
          from: 'onboarding_checklist',
          to: 'activation_rate',
          coefficient: 8,
          transform: 'linear',
          note: 'Hypothesized +8 percentage point activation lift.',
          provenance: { sourceType: 'assumption', strength: 'low', rationale: 'To be tested via randomized experiment.' }
        },
        {
          id: 'sc_e2',
          from: 'activation_rate',
          to: 'weekly_spend',
          coefficient: 0.35,
          transform: 'linear',
          note: 'Hypothesized revenue lift per percentage point of activation.',
          provenance: { sourceType: 'assumption', strength: 'low', rationale: 'Synthetic structural link.' }
        },
        {
          id: 'sc_e3',
          from: 'weekly_spend',
          to: 'net_retention',
          coefficient: 0.8,
          transform: 'linear',
          note: 'Net retention contribution from weekly account revenue.',
          provenance: { sourceType: 'assumption', strength: 'medium', rationale: 'Synthetic margin factor.' }
        }
      ],
      scenarios: [
        { id: 'reference', name: 'Reference', isReference: true, overrides: {} },
        {
          id: 'hypothesized_rollout',
          name: 'Hypothesized checklist rollout',
          isReference: false,
          overrides: { onboarding_checklist: { mode: 'do', value: 1 } }
        }
      ],
      layout: {
        positions: {
          onboarding_checklist: { x: 90, y: 200 },
          activation_rate: { x: 340, y: 200 },
          weekly_spend: { x: 600, y: 200 },
          net_retention: { x: 860, y: 200 }
        }
      }
    };
  }

  /* =========================================================================
   * Deterministic Synthetic Experiment Outcome CSV Fixtures (Case 4)
   * ========================================================================= */

  function buildCase4SrmBrokenCsv() {
    // 300 treated vs 200 control -> Pearson chi2 = (300-250)^2/250 + (200-250)^2/250 = 20.0, p = 7.744e-6 < 0.01
    const lines = ['account_id,arm,weekly_revenue'];
    const offsets = [-6, -3, 0, 3, 6];
    for (let i = 0; i < 300; i += 1) {
      lines.push('srm_t_' + String(i + 1).padStart(3, '0') + ',1,' + (53 + offsets[i % 5]));
    }
    for (let i = 0; i < 200; i += 1) {
      lines.push('srm_c_' + String(i + 1).padStart(3, '0') + ',0,' + (50 + offsets[i % 5]));
    }
    return lines.join('\n');
  }

  function buildCase4UnderpoweredCsv() {
    // 40 treated vs 40 control (n=80 vs 786 planned) -> decisionStatus: 'underpowered_or_tiny', recommendationBlocked: true
    const lines = ['account_id,arm,weekly_revenue'];
    const offsets = [-6, -3, 0, 3, 6];
    for (let i = 0; i < 40; i += 1) {
      lines.push('up_t_' + String(i + 1).padStart(3, '0') + ',1,' + (53 + offsets[i % 5]));
      lines.push('up_c_' + String(i + 1).padStart(3, '0') + ',0,' + (50 + offsets[i % 5]));
    }
    return lines.join('\n');
  }

  function buildCase4BalancedSupportedCsv() {
    // 400 treated vs 400 control, exact lift +3.0 USD, within-arm SD ~4.24 (SE ~0.30, 95% CI [2.41, 3.59] > MDE 2.0)
    const lines = ['account_id,arm,weekly_revenue'];
    const offsets = [-6, -3, 0, 3, 6];
    for (let i = 0; i < 400; i += 1) {
      lines.push('bal_t_' + String(i + 1).padStart(3, '0') + ',1,' + (53 + offsets[i % 5]));
      lines.push('bal_c_' + String(i + 1).padStart(3, '0') + ',0,' + (50 + offsets[i % 5]));
    }
    return lines.join('\n');
  }

  function getCaseDatasets(caseId) {
    const DS = resolveDep('CausalDataset', './dataset.js');
    if (caseId === 'case_2_loyalty_inference' && DS) {
      return {
        confounded: DS.createSyntheticConfoundedDataset(),
        randomized: DS.createSyntheticRandomizedDataset()
      };
    }
    if (caseId === 'case_4_sahyadri_experiments' && DS) {
      const srmCsv = buildCase4SrmBrokenCsv();
      const underCsv = buildCase4UnderpoweredCsv();
      const balCsv = buildCase4BalancedSupportedCsv();
      const mapping = {
        unitIdColumn: 'account_id',
        assignmentColumn: 'arm',
        treatedValue: '1',
        controlValue: '0',
        outcomeColumn: 'weekly_revenue'
      };
      return {
        srmBroken: {
          id: 'case4-srm-broken',
          label: 'Sahyadri SRM-skewed log (300/200, synthetic)',
          csv: srmCsv,
          dataset: DS.parseCSV(srmCsv),
          mapping
        },
        underpowered: {
          id: 'case4-underpowered',
          label: 'Sahyadri early peek pilot (40/40, synthetic)',
          csv: underCsv,
          dataset: DS.parseCSV(underCsv),
          mapping
        },
        balancedSupported: {
          id: 'case4-balanced-supported',
          label: 'Sahyadri full fixed-horizon run (400/400, synthetic)',
          csv: balCsv,
          dataset: DS.parseCSV(balCsv),
          mapping
        }
      };
    }
    return {};
  }

  /* =========================================================================
   * Four Original Synthetic Business Case Definitions (Declarative Only)
   * ========================================================================= */

  const CASE_CATALOG = deepFreeze([
    {
      caseSchemaVersion: CASE_SCHEMA_VERSION,
      id: 'case_1_retail_foundations',
      version: 1,
      order: 1,
      title: 'Kaveri Home Retail: Campaign Spend Tradeoff',
      businessName: 'Kaveri Home Retail (Synthetic)',
      difficulty: 'Foundations',
      syntheticDisclosure: 'Synthetic learning case with an invented retail business and assumed structural equations. Not fitted empirical data.',
      decisionObjective: 'Decide whether a ₹10 Cr advertising campaign increases or decreases Net contribution, and test how sensitive that conclusion is to structural assumptions.',
      skillsPracticed: ['Directed causal graphs', 'Explicit do(0) vs Clear', 'Opposite-sign path attribution', 'Sensitivity bounds vs confidence intervals'],
      expectedOutcome: 'Reconcile Campaign Revenue (+₹8 Cr to ₹105 Cr) with Net contribution (−₹6.8 Cr to ₹32 Cr = +₹3.2 Cr − ₹10 Cr) and run a structural sensitivity sweep.',
      steps: [
        {
          id: 'c1_s1_attribution',
          kind: 'action',
          title: 'Inspect Campaign attribution against Reference',
          prompt: 'Switch to Scenario lab with the Campaign scenario active and inspect why Revenue rises to ₹105 Cr while Net contribution falls to ₹32 Cr (delta −₹6.8 Cr).',
          targetView: 'scenario',
          targetSectionId: 'attribution-section',
          condition: {
            type: 'view_and_scenario_delta',
            requiredView: 'scenario',
            scenarioId: 'campaign',
            outcomeNodeId: 'revenue',
            expectedOutcomeValue: 105,
            objectiveNodeId: 'profit',
            expectedObjectiveValue: 32,
            expectedObjectiveDelta: -6.8,
            tolerance: 0.05
          },
          hint: 'Open Scenario lab, ensure Campaign is active, and review the Path attribution waterfall for Net contribution.',
          explanation: 'Under the assumed structural equations, do(Advertising = ₹10 Cr) lifts Brand awareness by +10 points via the log edge, adding +₹8 Cr to Revenue and +₹3.2 Cr to Net contribution, which is outweighed by the direct −₹10 Cr spend cost (+3.2 − 10 = −6.8).',
          limitation: 'These numbers follow deterministically from the assumed graph equations; no historical campaign data has been fitted.'
        },
        {
          id: 'c1_s2_do_zero',
          kind: 'action',
          title: 'Set an explicit do(0) override on Advertising',
          prompt: 'Return to Causal canvas, select Advertising in Campaign, and set its intervention value explicitly to 0 ₹ Cr (confirming that explicit do(0) cuts incoming edges and returns Net contribution to ₹38.8 Cr).',
          targetView: 'canvas',
          targetSectionId: null,
          targetNodeId: 'ads',
          condition: {
            type: 'explicit_do_override_check',
            nodeId: 'ads',
            expectedValue: 0,
            tolerance: 1e-6
          },
          hint: 'On Causal canvas, click Advertising, enter 0 in the Intervention value (do) field, and check that Override active stays shown.',
          explanation: 'Setting an explicit do(Advertising = 0) holds Advertising fixed at 0 even if upstream parents change, whereas Clear restores the structural equation.',
          limitation: 'Context overrides represent alternative conditions; intervention overrides replace the target structural equation.'
        },
        {
          id: 'c1_s3_sensitivity',
          kind: 'action',
          title: 'Run a structural sensitivity sweep on Net contribution',
          prompt: 'Open Structural sensitivity in Scenario lab and run a sweep (saved bounds or Exploratory ±25%) targeting Net contribution.',
          targetView: 'scenario',
          targetSectionId: 'sensitivity-section',
          condition: {
            type: 'fresh_sensitivity_run',
            targetNodeId: 'profit'
          },
          hint: 'Go to Scenario lab -> Structural sensitivity, keep Target = Net contribution, and click Run sensitivity or Exploratory ±25%.',
          explanation: 'One-at-a-time sensitivity sweeps reveal which assumed edge coefficients shift Net contribution most across plausible ranges.',
          limitation: 'Sensitivity sweeps test one parameter at a time and do not model joint probability distributions.'
        },
        {
          id: 'c1_s4_epistemic_check',
          kind: 'knowledge',
          title: 'Distinguish structural sensitivity from statistical confidence',
          prompt: 'A stakeholder claims the Net contribution sensitivity range proves a 95% probability of profit falling in that interval. What is the accurate statement?',
          targetView: 'scenario',
          targetSectionId: 'sensitivity-section',
          question: {
            inputType: 'choice',
            options: [
              { id: 'a', label: 'The range is a deterministic parameter sweep conditional on assumed equations, not a probabilistic confidence interval.' },
              { id: 'b', label: 'The range is equivalent to a 95% Welch confidence interval from observed retail data.' },
              { id: 'c', label: 'Because Revenue increased by +₹8 Cr, the campaign is empirically proven profitable.' }
            ],
            correctOptionId: 'a'
          },
          hint: 'Look at the disclosure label rendered directly above the sensitivity chart.',
          explanation: 'Sensitivity bounds are deterministic sweeps over assumed structural parameters. Estimating a statistical confidence interval requires empirical data and an explicit identification strategy.',
          limitation: 'Before committing ₹10 Cr, test the assumed awareness response empirically or run a controlled experiment.'
        }
      ],
      oracles: {
        reference: { awareness: 50, revenue: 97, profit: 38.8 },
        campaign: { awareness: 60, revenue: 105, profit: 32, revenueDelta: 8, profitDelta: -6.8, positivePath: 3.2, negativePath: -10 }
      },
      decisionMemo: {
        headline: 'Conditional recommendation: hold the ₹10 Cr campaign pending empirical validation',
        summary: 'Under Kaveri Home Retail synthetic assumptions, Campaign lifts Revenue from ₹97 Cr to ₹105 Cr (+₹8 Cr) but reduces Net contribution from ₹38.8 Cr to ₹32 Cr (−₹6.8 Cr = +₹3.2 Cr indirect margin − ₹10 Cr spend).',
        assumptions: [
          'Logarithmic awareness response (coef 9.1024, scale 5) and 40% contribution margin on incremental revenue.',
          'No unmodeled competitor response, inventory stockout, or multi-quarter carryover.'
        ],
        neededEvidence: 'Empirical lift estimate or controlled regional test of Advertising -> Brand awareness -> Revenue.',
        nextStep: 'Move to Case 2 to distinguish biased observational association from backdoor-identified empirical ATE.'
      }
    },
    {
      caseSchemaVersion: CASE_SCHEMA_VERSION,
      id: 'case_2_loyalty_inference',
      version: 1,
      order: 2,
      title: 'Narmada Mart: Loyalty Coupon Confounding',
      businessName: 'Narmada Mart (Synthetic)',
      difficulty: 'Causal inference',
      syntheticDisclosure: 'Synthetic learning case with generated observational (n=160) and randomized (n=80) customer datasets. Rows remain in browser memory only.',
      decisionObjective: 'Separate a biased +7 naive observational lift from the true +3 conditional causal effect of Narmada Mart loyalty coupons.',
      skillsPracticed: ['Backdoor identification', 'Confounding bias', 'Overlap and SMD diagnostics', 'Association vs conditional causal effect'],
      expectedOutcome: 'Observe causal blocking on unadjusted confounded data (+7 non-causal), recover +3 via valid backdoor adjustment {confounder_z}, and recognize DAG assumptions.',
      steps: [
        {
          id: 'c2_s1_naive_blocked',
          kind: 'action',
          title: 'Observe why naive observational comparison (+7) is blocked',
          prompt: 'In Evidence review -> Empirical causal inference, load the Synthetic confounded demo dataset and run estimation with Backdoor adjustment and NO covariates selected (empty adjustment set).',
          targetView: 'evidence',
          targetSectionId: 'empirical-section',
          condition: {
            type: 'empirical_blocked_naive',
            expectedAssociation: 7,
            tolerance: 0.05
          },
          hint: 'Go to Evidence review -> Empirical causal inference, click Load synthetic confounded demo, keep confounder_z unchecked, and click Estimate ATE.',
          explanation: 'With confounder_z unadjusted, the open backdoor path treatment <- confounder_z -> outcome inflates the raw mean difference to +7. Counterfactual blocks causal labeling and marks +7 strictly as an unidentified descriptive association.',
          limitation: 'Raw rows stay strictly in browser session memory and are never saved or transmitted.'
        },
        {
          id: 'c2_s2_naive_check',
          kind: 'knowledge',
          title: 'Diagnose the +7 naive observational lift',
          prompt: 'What is the unadjusted +7 difference between coupon recipients and non-recipients in this synthetic dataset?',
          targetView: 'evidence',
          targetSectionId: 'empirical-section',
          question: {
            inputType: 'choice',
            options: [
              { id: 'a', label: 'A non-causal descriptive association biased by +4 from confounder_z.' },
              { id: 'b', label: 'An unbiased causal ATE because the sample has 160 independent units.' },
              { id: 'c', label: 'Proof that loyalty coupons should be rolled out immediately.' }
            ],
            correctOptionId: 'a'
          },
          hint: 'Sample size alone never removes confounding bias when an open backdoor path exists.',
          explanation: 'High-baseline customers (confounder_z = 1) were both more likely to receive the coupon and had higher baseline spend, inflating the unadjusted contrast by +4.',
          limitation: 'Always check DAG backdoor paths before interpreting observational contrasts.'
        },
        {
          id: 'c2_s3_backdoor_adjusted',
          kind: 'action',
          title: 'Recover the +3 conditional ATE with valid backdoor adjustment',
          prompt: 'Select confounder_z in the Empirical adjustment set (matching Backdoor analysis) and re-run empirical estimation to obtain the conditional causal ATE of +3.',
          targetView: 'evidence',
          targetSectionId: 'empirical-section',
          condition: {
            type: 'empirical_identified_ate',
            requiredStrategy: 'backdoor',
            requiredAdjustment: ['confounder_z'],
            expectedAte: 3,
            tolerance: 0.05
          },
          hint: 'Check confounder_z under Adjustment set covariates in the Empirical inference panel, then click Estimate ATE.',
          explanation: 'Adjusting for confounder_z blocks the only backdoor path in the synthetic DAG, recovering the true conditional ATE of +3.0 (matching the separate synthetic randomized benchmark of +3.0).',
          limitation: 'Empirical estimates are never auto-promoted into structural graph edge coefficients.'
        },
        {
          id: 'c2_s4_dag_assumption_check',
          kind: 'knowledge',
          title: 'State the epistemic limit of backdoor adjustment',
          prompt: 'Does passing the backdoor criterion on our drawn DAG prove that no unmeasured confounders bias the +3 estimate?',
          targetView: 'evidence',
          targetSectionId: 'backdoor-section',
          question: {
            inputType: 'choice',
            options: [
              { id: 'a', label: 'No. Backdoor identification is a logical property of the assumed DAG; omitted confounders remain a threat.' },
              { id: 'b', label: 'Yes. If SMD and overlap look balanced on observed covariates, unmeasured confounding is impossible.' },
              { id: 'c', label: 'Yes. Running OLS with HC3 standard errors eliminates all confounding.' }
            ],
            correctOptionId: 'a'
          },
          hint: 'Check the structural identification disclaimer in the Backdoor analysis panel.',
          explanation: 'Backdoor adjustment removes bias only from measured confounders represented in a correctly specified DAG. Robust standard errors (HC2/HC3) address heteroskedasticity, not omitted variables.',
          limitation: 'When unobserved confounding is plausible, design a randomized experiment (Case 4).'
        }
      ],
      oracles: {
        confoundedNaive: 7.0,
        confoundedAdjusted: 3.0,
        randomizedBenchmark: 3.0
      },
      decisionMemo: {
        headline: 'Conditional finding: coupon lift is +3.0 units after controlling for confounder_z, not +7.0',
        summary: 'Unadjusted comparison overstates coupon impact by +4.0 units (+7.0 non-causal association). Controlling for confounder_z yields +3.0 (aligned with the +3.0 synthetic randomized benchmark).',
        assumptions: [
          'The drawn DAG omits no unmeasured common causes of coupon assignment and spend.',
          'Positivity/overlap holds across confounder_z strata and units are independent.'
        ],
        neededEvidence: 'Audit real coupon targeting rules for additional confounders or validate with a 50/50 randomized experiment.',
        nextStep: 'Move to Case 3 to optimize multiple manipulable levers under explicit budget constraints.'
      }
    },
    {
      caseSchemaVersion: CASE_SCHEMA_VERSION,
      id: 'case_3_deccan_optimization',
      version: 1,
      order: 3,
      title: 'Deccan Fresh: Constrained Multi-Lever Allocation',
      businessName: 'Deccan Fresh (Synthetic)',
      difficulty: 'Decision optimization',
      syntheticDisclosure: 'Synthetic learning case with an invented fresh-produce distributor and exact linear structural equations across 9 discrete grid points.',
      decisionObjective: 'Maximize Gross margin across Trade promo spend (₹ Cr) and Store reach (%) under a weighted budget cap of 44 ₹ Cr, diagnose a 2-way tie, and verify infeasibility.',
      skillsPracticed: ['Manipulable interventions vs context', 'Weighted unlike-unit budget constraints', 'Tie inspection and scenario creation', 'Infeasible constraint diagnosis'],
      expectedOutcome: 'Find the ₹46 Cr 2-way tie under 1×promo + 0.5×reach <= 44 ₹ Cr, create a scenario explicitly from the feasible recommendation, and confirm units_sold >= 150 is infeasible.',
      steps: [
        {
          id: 'c3_s1_weighted_opt',
          kind: 'action',
          title: 'Run constrained optimization with a weighted budget cap (<= 44 ₹ Cr)',
          prompt: 'In Scenario lab -> Decision optimizer, keep Objective = Gross margin (Maximize), test Trade promo spend at 0, 4, 8 and Store reach at 60, 70, 80, add a weighted budget sum 1×promo_spend + 0.5×store_reach <= 44 (unit ₹ Cr), and run optimization.',
          targetView: 'scenario',
          targetSectionId: 'optimizer-section',
          condition: {
            type: 'optimizer_feasible_weighted',
            objectiveNodeId: 'gross_margin',
            expectedObjectiveValue: 46,
            expectedTieCount: 2,
            tolerance: 0.05
          },
          hint: 'In Decision optimizer: set promo_spend discrete values 0,4,8 and store_reach 60,70,80. Under Budget sum, select both levers, enable Conversion weights (1 for promo_spend, 0.5 for store_reach), target unit ₹ Cr, max 44, add constraint, then click Run optimization.',
          explanation: 'The unconstrained grid optimum (8, 80) costs 48 ₹ Cr and violates the 44 ₹ Cr cap. Eight of nine combinations are feasible, producing an exact 2-way tie at ₹46 Cr between (4, 80) (budget 44, 128k units) and (8, 70) (budget 43, 132k units).',
          limitation: 'Only the 9 discrete grid points were evaluated; continuous values between grid points were not searched.'
        },
        {
          id: 'c3_s2_numeric_oracle',
          kind: 'knowledge',
          title: 'Verify the constrained Gross margin optimum',
          prompt: 'Enter the maximum feasible Gross margin (in ₹ Cr) achieved under the weighted budget constraint <= 44 ₹ Cr.',
          targetView: 'scenario',
          targetSectionId: 'optimizer-section',
          question: {
            inputType: 'number',
            unit: '₹ Cr',
            expectedValue: 46,
            tolerance: 0.05
          },
          hint: 'Read the best feasible objective value shown at the top of the Decision optimizer result.',
          explanation: 'Both (4, 80) and (8, 70) achieve Gross margin = 40 + 0.5×promo + 0.2×(reach − 60) = ₹46 Cr (+₹6 Cr vs Reference ₹40 Cr).',
          limitation: 'Adding a secondary volume floor (Units sold >= 130 k units) breaks the tie uniquely in favor of (8, 70) at 132 k units.'
        },
        {
          id: 'c3_s3_create_scenario',
          kind: 'action',
          title: 'Create a practice scenario explicitly from the feasible recommendation',
          prompt: 'Click Create scenario from recommendation in Decision optimizer to materialize the feasible allocation in the practice workspace without touching your real workspace.',
          targetView: 'scenario',
          targetSectionId: 'optimizer-section',
          condition: {
            type: 'optimizer_scenario_created',
            objectiveNodeId: 'gross_margin',
            expectedObjectiveValue: 46,
            tolerance: 0.05
          },
          hint: 'After running the feasible weighted optimization, click Create scenario from recommendation.',
          explanation: 'Counterfactual never creates or overwrites scenarios automatically; explicit user action turns a verified feasible grid point into a comparable scenario.',
          limitation: 'In practice mode, this scenario stays strictly in memory until you explicitly export or save a copy.'
        },
        {
          id: 'c3_s4_infeasible_and_limit',
          kind: 'action',
          title: 'Confirm infeasible target detection (Units sold >= 150)',
          prompt: 'Add a variable bound constraint Units sold >= 150 and re-run optimization to verify that 0/9 grid points are feasible and no recommendation is fabricated.',
          targetView: 'scenario',
          targetSectionId: 'optimizer-section',
          condition: {
            type: 'optimizer_infeasible'
          },
          hint: 'Add a variable bound constraint on Units sold with operator >= and value 150, then click Run optimization.',
          explanation: 'The highest volume on the 9-point grid is 140 k units at (8, 80). Because 0/9 combinations satisfy >= 150, Counterfactual reports Infeasible and blocks scenario creation.',
          limitation: 'Bounded discrete search is conditional on assumed equations and the tested grid; it never claims global continuous optimality.'
        }
      ],
      oracles: {
        reference: { promo_spend: 0, store_reach: 60, units_sold: 100, gross_margin: 40, weightedBudget: 30 },
        unconstrainedBest: { promo_spend: 8, store_reach: 80, units_sold: 140, gross_margin: 48, weightedBudget: 48 },
        weightedBudgetTies: [
          { promo_spend: 4, store_reach: 80, units_sold: 128, gross_margin: 46, weightedBudget: 44 },
          { promo_spend: 8, store_reach: 70, units_sold: 132, gross_margin: 46, weightedBudget: 43 }
        ],
        tieBrokenFloor130: { promo_spend: 8, store_reach: 70, units_sold: 132, gross_margin: 46, weightedBudget: 43 },
        infeasibleFloor: 150
      },
      decisionMemo: {
        headline: 'Conditional allocation: choose (8 ₹ Cr promo, 70% reach) if volume >= 130k matters; otherwise (4, 80) ties at ₹46 Cr',
        summary: 'Across 9 tested combinations under the 44 ₹ Cr weighted cap, (4, 80) and (8, 70) tie at ₹46 Cr Gross margin (+₹6 Cr vs Reference). (8, 70) uses 1 ₹ Cr less weighted budget and yields 132k vs 128k units; targets >= 150k units are infeasible on this grid.',
        assumptions: [
          'Linear marginal returns for promo_spend (+3k units/₹ Cr) and store_reach (+0.8k units/%), fixed cold_chain = 1.',
          'Weighted budget conversion (0.5 ₹ Cr per % reach) accurately reflects operational cost.'
        ],
        neededEvidence: 'Empirical elasticity validation of promo_spend and store_reach, plus sensitivity testing if promo returns diminish.',
        nextStep: 'Move to Case 4 to design a fixed-horizon randomized experiment that tests causal lift cleanly.'
      }
    },
    {
      caseSchemaVersion: CASE_SCHEMA_VERSION,
      id: 'case_4_sahyadri_experiments',
      version: 1,
      order: 4,
      title: 'Sahyadri Cloud: Fixed-Horizon Experiment & SRM Audit',
      businessName: 'Sahyadri Cloud (Synthetic)',
      difficulty: 'Evidence design',
      syntheticDisclosure: 'Synthetic learning case with an invented SaaS product and deterministic generated outcome datasets (SRM-broken 300/200, underpowered 40/40, and balanced 400/400). No live experiment is executed.',
      decisionObjective: 'Size a fixed-horizon 50/50 onboarding experiment (α = 0.05, 80% power), distinguish recruitment from observation window, and diagnose SRM and power failures.',
      skillsPracticed: ['Fixed-horizon power & MDE sizing', 'Attrition & duration vs observation window', 'Pre-exclusion SRM check', 'ITT analysis & inconclusive CI discipline'],
      expectedOutcome: 'Verify exact 393/arm (786 total) sizing at SD=10/MDE=2, catch the 300/200 SRM failure (χ²=20, p=7.74e-6) blocking rollout, and interpret uncertainty honestly.',
      steps: [
        {
          id: 'c4_s1_plan_sizing',
          kind: 'action',
          title: 'Size the fixed-horizon experiment plan (SD = 10, MDE = 2)',
          prompt: 'In Experiments -> Plan experiment, configure baseline SD = 10, practical MDE = 2, power = 0.80 (locked α = 0.05, 50/50), and compute the plan to verify 393 analyzed accounts/arm (786 total).',
          targetView: 'experiments',
          targetSectionId: 'exp-plan-section',
          condition: {
            type: 'experiment_plan_sized',
            expectedPerArm: 393,
            expectedTotal: 786
          },
          hint: 'Go to Experiments, fill required plan fields with Baseline SD = 10, Practical MDE = 2, Power = 0.8, Attrition = 0, and click Compute sample size.',
          explanation: 'Under the normal approximation for equal 50/50 fixed-horizon arms (z_0.975 = 1.96, z_0.80 = 0.8416), n/arm = ceil(2 × 10² × (1.96 + 0.8416)² / 2²) = 393 analyzed units per arm (786 total).',
          limitation: 'Adding 10% expected attrition increases required enrollment to 437/arm (874 total), and recruitment days are separate from the post-assignment observation window.'
        },
        {
          id: 'c4_s2_sizing_check',
          kind: 'knowledge',
          title: 'Confirm required analyzed sample per arm',
          prompt: 'How many analyzed accounts per arm are required for SD = 10 USD, MDE = 2 USD, 80% power, two-sided α = 0.05, 50/50 split?',
          targetView: 'experiments',
          targetSectionId: 'exp-plan-section',
          question: {
            inputType: 'number',
            unit: 'accounts/arm',
            expectedValue: 393,
            tolerance: 0
          },
          hint: 'Read Required analyzed per arm in the computed experiment plan brief.',
          explanation: 'Exact fixed-horizon sizing requires 393 analyzed accounts per arm (786 total). Running only 40/arm against this plan is severely underpowered and blocks rollout recommendations.',
          limitation: 'Peeking early without a sequential design inflates false-positive rates.'
        },
        {
          id: 'c4_s3_srm_diagnosis',
          kind: 'action',
          title: 'Detect Sample Ratio Mismatch (300 treated vs 200 control)',
          prompt: 'Load the Case 4 SRM-skewed synthetic dataset (300/200) in Experiments -> Analyze outcomes and run pre-exclusion SRM & ITT analysis to verify that rollout recommendations are blocked.',
          targetView: 'experiments',
          targetSectionId: 'exp-analysis-section',
          condition: {
            type: 'experiment_srm_blocked'
          },
          hint: 'Use the Load SRM-skewed dataset (300/200) button inside the Lesson dock, verify columns (account_id, arm, weekly_revenue), and click Run ITT & SRM analysis.',
          explanation: 'Observed 300 treated vs 200 control against expected 50/50 yields Pearson χ² = 20.0 (p = 7.74e-6 < 0.01), triggering serious_mismatch and blocking causal rollout recommendations regardless of the raw mean lift.',
          limitation: 'Even when an experiment passes SRM, an underpowered sample (e.g., 40/40) blocks positive rollout claims.'
        },
        {
          id: 'c4_s4_validity_check',
          kind: 'knowledge',
          title: 'Choose the defensible conclusion after SRM or inconclusive CI',
          prompt: 'If a fixed-horizon experiment fails SRM (p < 0.01) or finishes with a clean SRM but a 95% CI spanning zero, what is the defensible action?',
          targetView: 'experiments',
          targetSectionId: 'exp-analysis-section',
          question: {
            inputType: 'choice',
            options: [
              { id: 'a', label: 'Block causal claims on SRM failure until randomization/logging is fixed; treat a zero-spanning CI as inconclusive, never proof of zero effect.' },
              { id: 'b', label: 'Drop 100 random treated rows to force 200/200 balance and ship if p < 0.05.' },
              { id: 'c', label: 'If the 95% CI includes zero, conclude the onboarding checklist has exactly zero causal effect.' }
            ],
            correctOptionId: 'a'
          },
          hint: 'Remember: SRM indicates broken assignment or logging integrity, and non-significance is never proof of a null effect.',
          explanation: 'Post-hoc row deletion cannot repair a broken randomization or logging pipeline. Fix assignment instrumentation, then run a clean, fully powered fixed-horizon experiment (such as the 400/400 balanced reference run).',
          limitation: 'Counterfactual simulates local planning and analysis only; it never executes live user assignment.'
        }
      ],
      oracles: {
        defaultPlan: { sd: 10, mde: 2, power: 0.8, alpha: 0.05, attrition: 0, nPerArm: 393, nTotal: 786 },
        attritionVariant: { sd: 15, mde: 3, power: 0.8, alpha: 0.05, attrition: 0.1, dailyUnits: 100, nPerArm: 393, nTotal: 786, nPerArmWithAttrition: 437, nTotalWithAttrition: 874, estimatedDays: 9 },
        srmBroken: { treated: 300, control: 200, chiSquare: 20.0, pValue: 7.74421643104407e-6, status: 'serious_mismatch', recommendationBlocked: true },
        underpowered: { treated: 40, control: 40, decisionStatus: 'underpowered_or_tiny', recommendationBlocked: true },
        balancedSupported: { treated: 400, control: 400, estimate: 3.0, ciExceedsMde: true, decisionStatus: 'supported_positive' }
      },
      decisionMemo: {
        headline: 'Hold rollout: audit assignment pipeline after 300/200 SRM failure before running a 393/arm fixed-horizon test',
        summary: 'Sizing at SD = 10 USD, MDE = 2 USD, 80% power, α = 0.05 requires 393 analyzed accounts/arm (786 total; 437/arm enrolled at 10% attrition). The logged 300/200 split fails pre-exclusion SRM (χ² = 20.0, p = 7.74e-6) and invalidates causal interpretation.',
        assumptions: [
          'Independent randomization units (accounts), fixed horizon without peeking, and two-arm 50/50 assignment.',
          'Observation window matures for all enrolled accounts prior to final ITT evaluation.'
        ],
        neededEvidence: 'Engineering root-cause fix for the 60/40 assignment skew, followed by a clean 393+/arm fixed-horizon run.',
        nextStep: 'Inspect the balanced 400/400 synthetic reference dataset to contrast a valid SRM-passing ITT result (+3.0 USD, 95% CI above MDE 2.0) against the SRM-blocked log.'
      }
    }
  ]);

  function listCases() {
    return CASE_CATALOG;
  }

  function getCaseById(caseId) {
    return CASE_CATALOG.find(function (c) { return c.id === caseId; }) || null;
  }

  function getCaseSeedModel(caseId) {
    if (caseId === 'case_1_retail_foundations') return ensureCanonicalV1Fields(buildCase1SeedModel());
    if (caseId === 'case_2_loyalty_inference') return ensureCanonicalV1Fields(buildCase2SeedModel());
    if (caseId === 'case_3_deccan_optimization') return ensureCanonicalV1Fields(buildCase3SeedModel());
    if (caseId === 'case_4_sahyadri_experiments') return ensureCanonicalV1Fields(buildCase4SeedModel());
    return null;
  }

  const api = Object.freeze({
    CASE_SCHEMA_VERSION,
    listCases,
    getCaseById,
    getCaseSeedModel,
    getCaseDatasets
  });

  if (isNode) {
    module.exports = api;
  } else {
    root.CausalLearningCases = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
