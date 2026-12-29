# Counterfactual Portfolio Walkthrough & Demo Guide

> **Synthetic Case Disclaimer:** Every company, causal model, and dataset in this walkthrough (**Kaveri Home Retail**, **Narmada Mart**, **Deccan Fresh**, and **Sahyadri Cloud**) is 100% invented and deterministically generated for analytical demonstration. No real company records, customer data, or empirical business outcomes are depicted.

All screenshots below are captured directly from the verified `0.8.0-rc.1` static offline demo bundle (`26` allowlisted browser files + `release-manifest.json`, `static-offline`, zero `/api/v1/*` or external network calls) in **Google Chrome `159.0.8154.113`** (`27/27` production JS modules syntax-checked, `328/328` tests passing on Node `v26.15.0`).

---

## 1. Primary End-to-End Walkthrough: Kaveri Home Retail (Synthetic Case 1)

**Decision question:** Should Kaveri Home Retail approve a ₹10 Cr advertising campaign when top-line Revenue rises, or does the spend erode Net contribution once direct campaign cost is deducted?

### Step 1: Map the Causal Structure on the Causal Canvas

Launch **Learn -> Kaveri Home Retail: Campaign Spend Tradeoff** to load the 6-variable `schemaVersion: 1` model inside the isolated in-memory Practice Sandbox:

- **Context:** `Seasonality` (base `1 index`)
- **Interventions:** `Advertising` (base `0 ₹ Cr`), `Distribution` (base `65 %`)
- **Mediator:** `Brand awareness` (base `50 index`)
- **Outcome:** `Revenue` (base `97 ₹ Cr`)
- **Objective:** `Net contribution` (base `38.8 ₹ Cr`)

Key structural assumptions:
- `Advertising -> Brand awareness`: logarithmic diminishing-returns response (`coefficient = 10 / ln(3) ≈ 9.1024`, `scale = 5`), calibrated so `do(Advertising = ₹10 Cr)` adds `+10` awareness points.
- `Brand awareness -> Revenue`: linear `+0.8 ₹ Cr` per awareness point (`+10 × 0.8 = +₹8 Cr`).
- `Revenue -> Net contribution`: linear `0.4` incremental contribution margin (`+₹8 Cr × 0.4 = +₹3.2 Cr`).
- `Advertising -> Net contribution`: direct linear `-1.0` cost deduction (`-₹10 Cr`).

![Causal canvas and inspector showing Kaveri Home Retail in Oxford Mineral light theme](screenshots/01-canvas-oxford-mineral.png)
*Figure 1: Causal canvas and inspector for Kaveri Home Retail in **Oxford Mineral** (light theme) on the `1440px` desktop viewport. Dashed arrows denote assumed structural effects rather than fitted empirical estimates.*

### Step 2: Compare Scenarios & Reconcile Opposite-Sign Path Attribution

Switch to **Scenario lab** with the **Campaign** scenario active (`do(Advertising = ₹10 Cr)`):

| Metric | Reference | Campaign (`do(Advertising = 10)`) | Delta vs Reference |
| --- | --- | --- | --- |
| Brand awareness | `50 index` | `60 index` | `+10 index` |
| Revenue | `₹97 Cr` | `₹105 Cr` | `+₹8 Cr` |
| **Net contribution** | **`₹38.8 Cr`** | **`₹32 Cr`** | **`−₹6.8 Cr`** |

In **Causal path attribution** (Target = `Net contribution`), the waterfall decomposes the exact `−₹6.8 Cr` drop into two opposing structural paths:
- **Positive indirect path** (`Advertising -> Brand awareness -> Revenue -> Net contribution`): `+₹3.2 Cr`
- **Negative direct cost path** (`Advertising -> Net contribution`): `−₹10 Cr`
- **Reconciled net effect:** `−₹6.8 Cr = +₹3.2 Cr − ₹10 Cr`

Headline Revenue rises by `+₹8 Cr` (`₹97 Cr -> ₹105 Cr`), yet Net contribution falls by `−₹6.8 Cr` (`₹38.8 Cr -> ₹32 Cr`).

![Scenario lab campaign attribution waterfall in Obsidian Aurora dark theme](screenshots/02-scenario-attribution-obsidian-aurora.png)
*Figure 2: **Scenario lab** in **Obsidian Aurora** (dark theme), showing the `Reference` vs `Campaign` comparison and exact `−₹6.8 Cr = +₹3.2 Cr − ₹10 Cr` path attribution waterfall.*

### Step 3: Verify Explicit `do(0)` vs `Clear` Intervention Semantics

Return to **Causal canvas**, select `Advertising` under `Campaign`, and set its **Intervention value (do)** explicitly to `0`:
- Net contribution returns to `₹38.8 Cr`, and **Override active** remains displayed.
- **Why this matters:** An explicit `do(Advertising = 0)` keeps `Advertising` structurally clamped at `0` (cutting incoming causal arrows even if upstream parents are added or changed), whereas clicking **Clear** removes the intervention and restores the variable's structural equation.

### Step 4: Inspect Structural Sensitivity & Epistemic Caveat

In **Scenario lab -> Structural sensitivity**, keep Target = `Net contribution` and click **Run sensitivity** (or **Exploratory ±25%**). The one-at-a-time tornado chart ranks which assumed coefficients move Net contribution most across their ranges.

**Critical epistemic boundary:** Counterfactual explicitly labels this range a **deterministic parameter sweep conditional on assumed equations**, **not** a 95% statistical confidence interval and **not** empirical proof of profitability.

### Step 5: Open & Export the Decision Brief (.md)

Open the Inspector **Brief** panel (or `Cmd/Ctrl+K` -> **Open Decision Brief (evidence-grounded)**). In the public static demo, the brief runs strictly in deterministic **Evidence-Only** mode from the live `EvidenceSnapshot`:
- **Conditional recommendation:** Hold the ₹10 Cr campaign pending empirical validation.
- **Key assumptions flagged:** Logarithmic awareness response (`coef 9.1024`, `scale 5`), `40%` contribution margin, and no unmodeled competitor response or multi-quarter carryover.
- **Recommended next evidence step:** Estimate empirical lift on observational data with valid backdoor control (Case 2) or run a fixed-horizon controlled test of `Advertising -> Brand awareness -> Revenue` (Case 4).
- **Local Markdown export:** Click **Export brief (.md)** to download a print-ready plain-text Markdown brief (`<slug>-decision-brief.md`) containing workspace/sandbox disclosure (`Practice sandbox (Synthetic)`), `Campaign vs Reference`, snapshot fingerprint and graph digest, cited `[ev-XX]` findings with epistemic tags, assumptions, limitations, recommended next steps, and a privacy/scope disclaimer with zero network calls.

![Practice Sandbox lesson dock verified on Kaveri Home Retail in Oxford Mineral light theme](screenshots/03-learning-case-sandbox-light.png)
*Figure 3: Guided **Practice Sandbox** lesson dock verified on Case 1 (**Kaveri Home Retail**) in **Oxford Mineral** (light theme), showing verified action checkpoints and non-destructive sandbox isolation.*

---

## 2. Short Tours of Additional Capabilities (Cases 2, 3, and 4)

### Tour A: Narmada Mart (Confounded Observational Data, Synthetic Case 2)

- **Setup:** Load **Learn -> Narmada Mart: Loyalty Coupon Confounding** with its bundled synthetic datasets (`n = 160` observational confounded, `n = 80` randomized; held strictly in browser RAM).
- **Naive unadjusted contrast (`+7.0`):** In **Evidence review -> Empirical causal inference**, load the synthetic confounded demo and run **Estimate ATE** with an **empty** adjustment set. Because `treatment <- confounder_z -> outcome` remains open, Counterfactual **blocks causal labeling** and reports `+7.0` strictly as a non-causal descriptive association (inflated by `+4.0` from `confounder_z`).
- **Valid backdoor adjustment (`['confounder_z']` -> `+3.0`):** Check **Baseline Confounder Z** (`confounder_z`) in the adjustment set and re-run **Estimate ATE**. Blocking the backdoor path recovers the conditional causal ATE of **`+3.0`**, matching the separate synthetic randomized benchmark (**`+3.0`**).
- **Guardrail:** Passing the backdoor criterion is a logical property of the drawn DAG (it cannot rule out omitted confounders), and empirical estimates are never auto-promoted into structural edge coefficients.

### Tour B: Deccan Fresh (Constrained Multi-Lever Optimization, Synthetic Case 3)

- **Setup:** Load **Learn -> Deccan Fresh: Constrained Multi-Lever Allocation** (`cold_chain` context fixed at `1`; manipulable levers `promo_spend` in `{0, 4, 8} ₹ Cr` and `store_reach` in `{60, 70, 80} %`; Reference `units_sold = 100 k units`, `gross_margin = ₹40 Cr`).
- **Unconstrained grid optimum (`₹48 Cr`):** Across the 9 discrete combinations, `(8, 80)` achieves `₹48 Cr` Gross margin (`140 k units`) at a weighted budget of `48 ₹ Cr`.
- **Weighted unlike-unit budget constraint (`1 × promo_spend + 0.5 × store_reach <= 44 ₹ Cr`):** 8 of 9 grid points remain feasible, producing an exact **2-way tie at `₹46 Cr`** Gross margin:
  - `(4, 80)`: weighted budget `44 ₹ Cr`, `128 k units`
  - `(8, 70)`: weighted budget `43 ₹ Cr`, `132 k units`
- **Tie-breaker & explicit scenario creation:** Adding a secondary volume floor `units_sold >= 130 k units` breaks the tie uniquely in favor of **`(8, 70)`** (`132 k units`, `43 ₹ Cr` budget). Clicking **Create scenario from recommendation** explicitly materializes that point inside the practice workspace.
- **Infeasible target diagnosis (`units_sold >= 150 k units`):** Adding `units_sold >= 150` leaves `0/9` feasible combinations (grid max is `140 k units`); Counterfactual reports **Infeasible** and disables scenario creation.

### Tour C: Sahyadri Cloud (Fixed-Horizon Experiments & SRM Audit, Synthetic Case 4)

- **Setup:** Load **Learn -> Sahyadri Cloud: Fixed-Horizon Experiment & SRM Audit** (baseline mean `50 USD`, `SD = 10 USD`, `MDE = 2 USD`, `80%` power, locked two-sided `α = 0.05`, `50/50` split).
- **Fixed-horizon sizing:** In **Experiments -> Plan and sizing** (**Experiment plan and power sizing**), **Compute sample size** yields **`393` analyzed accounts per arm (`786` total)**. Adding `10%` expected attrition raises required enrollment to `437/arm` (`874` total), keeping recruitment days separate from the post-assignment observation window.
- **SRM failure blocks rollout (`300 / 200`):** Loading the synthetic SRM-skewed log (`300` treated vs `200` control) triggers Pearson **`χ² = 20.0`, `p = 7.74e-6 < 0.01`** (`serious_mismatch`), blocking causal rollout recommendations regardless of raw lift.
- **Underpowered guard (`40 / 40`) vs balanced reference (`400 / 400`):** The `40/40` early-peek dataset triggers `underpowered_or_tiny` (rollout blocked), whereas the `400/400` balanced fixed-horizon dataset passes SRM and supports `+3.0 USD` ITT lift with a 95% CI above the `2.0 USD` MDE (`supported_positive`).

---

## 3. Responsive Narrow-Viewport Layout

![Mobile 390px Scenario lab layout in Obsidian Aurora dark theme](screenshots/04-mobile-390-obsidian-aurora.png)
*Figure 4: Mobile `390px` **Scenario lab** layout in **Obsidian Aurora** (dark theme), verified at `0px` horizontal overflow with readable typography and accessible controls. (Physical iOS/Android touch ergonomics remain open for manual device QA.)*

---

## 4. Reproducible Click Sequence (Static Offline Demo)

1. Build and open the clean static bundle (`node scripts/build-static-offline.mjs ./dist-static`) or open `./dist-static/index.html` directly in a browser.
2. In the top bar, confirm **Color theme** (`System`, `Oxford Mineral`, or `Obsidian Aurora`) and click **Learn**.
3. Select **Kaveri Home Retail: Campaign Spend Tradeoff** and click **Start practice case** to enter the isolated Practice Sandbox.
4. Click **Scenario lab** in the left rail, verify **Campaign** is selected, and review **Path attribution** (`Net contribution: ₹38.8 Cr -> ₹32 Cr`, `−₹6.8 Cr = +₹3.2 Cr − ₹10 Cr`).
5. Click **Causal canvas**, select the **Advertising** node, enter `0` in **Intervention value (do)**, and verify **Override active** remains shown while Net contribution returns to `₹38.8 Cr`.
6. Return to **Scenario lab**, scroll to **Structural sensitivity** (Target = `Net contribution`), click **Run sensitivity** (or **Exploratory ±25%**), and inspect the non-CI disclosure label.
7. Open **Brief** in the Inspector (or press `Cmd/Ctrl+K` -> **Open Decision Brief (evidence-grounded)**) to review the deterministic Evidence-Only synthesis, optionally click **Export brief (.md)** to save a local Markdown brief, and inspect the recommended next evidence step.
8. Optional quick switches via **Learn**:
   - **Narmada Mart:** **Evidence review -> Empirical causal inference** -> **Load synthetic confounded demo** -> **Estimate ATE** (empty set `+7` blocked) -> check **Baseline Confounder Z** -> **Estimate ATE** (`+3` identified).
   - **Deccan Fresh:** **Scenario lab -> Decision optimizer** -> check both intervention checkboxes (**Promotion spend** and **Store reach**) with discrete levels `0,4,8` and `60,70,80` -> in **Combined budget sum (unit-checked)**, select both levers, check **Use explicit conversion weights for unlike units**, set weights `1` and `0.5`, set **Target unit** to `₹ Cr`, set **Max sum** to `44`, and click **Add budget sum** -> **Run optimization** (`₹46 Cr` 2-way tie) -> add single-variable bound `units_sold >= 150` -> **Run optimization** (infeasible).
   - **Sahyadri Cloud:** **Experiments -> Plan and sizing** (**Experiment plan and power sizing**, `SD=10, MDE=2, power=0.8`) -> **Compute sample size** (`393/arm`, `786 total`) -> load `300/200` SRM log -> **Run ITT & SRM analysis** (`χ²=20, p=7.74e-6`, blocked).
9. Click **Exit practice** to discard temporary practice state and restore your original workspace verbatim.

---

## 5. 60 to 90 Second Live Demo Script (Zero Fake Features)

- **0:00–0:15 (Positioning & Offline Safety):** "Counterfactual is a zero-dependency causal decision workspace running completely offline in this static bundle, with zero API calls or external assets. Everything we are about to inspect uses explicit synthetic cases inside an isolated Practice Sandbox that never touches saved workspaces."
- **0:15–0:35 (Causal Canvas & Attribution: Kaveri Home Retail):** "In Kaveri Home Retail, switching to the ₹10 Cr Campaign scenario raises Revenue from ₹97 Cr to ₹105 Cr. In Scenario lab, Path attribution shows why that headline number misleads: indirect margin adds +₹3.2 Cr, direct spend subtracts ₹10 Cr, so Net contribution drops by ₹6.8 Cr to ₹32 Cr."
- **0:35–0:55 (Epistemic Discipline: Sensitivity & Confounding):** "Running a sensitivity sweep flags which assumed edge coefficients matter most, while explicitly stating this is a deterministic parameter sweep, not a 95% confidence interval. In Narmada Mart's observational dataset, leaving `confounder_z` unadjusted produces a +7 lift that Counterfactual blocks from causal labeling; adjusting for `confounder_z` recovers the true +3 conditional ATE."
- **0:55–1:15 (Constrained Optimization & Experiment Guardrails):** "In Deccan Fresh, adding a weighted budget cap across unlike units (`₹ Cr` and `%`) reveals a ₹46 Cr two-way tie and flags `units_sold >= 150` as infeasible instead of guessing. In Sahyadri Cloud, sizing yields 393 accounts per arm, and a 300/200 Sample Ratio Mismatch (`χ² = 20`) immediately blocks rollout recommendations."
- **1:15–1:30 (Evidence-Only Brief, Markdown Export & Theme Switch):** "Finally, the deterministic Evidence-Only Decision Brief synthesizes active assumptions, limitations, and read-only jumps without any unverified LLM calls, exports locally as plain-text Markdown, and switches cleanly between Oxford Mineral and Obsidian Aurora."

---

## 6. Reproducible Verification, Packaging & Benchmark Commands

Run from the Counterfactual project root (Node.js `>= 22.13.0` LTS, zero external npm dependencies):

```sh
npm test                       # Syntax checks + automated unit/integration/frontend test suites
npm run release:check          # Full release-readiness gate (static bundle, subpath, loopback auth smoke)
npm run build:source-export    # Clean source export excluding runtime data/ and stray files
npm run e2e:browser            # Automated headless browser E2E verification
npm run bench                  # Reproducible analytical engine and packaging benchmarks
```
