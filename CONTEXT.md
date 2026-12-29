# Counterfactual · Domain Glossary

Canonical terms for the Counterfactual causal workspace, identity, and tenant isolation domain. This file is a pure domain glossary free of storage, transport, or framework implementation details.

## Identity & Tenancy Concepts

- **Account (Principal)**: A locally provisioned user identity with a unique canonical username, a display name, and a credential verifier. An account is the sole authority for owning personal workspaces.
- **Session**: A bounded, revocable authenticated context established after credential verification for one account. Every protected workspace operation requires an active, unrevoked session.
- **Personal Workspace**: A named, durable container owned by exactly one account, holding one canonical causal model snapshot, its stable workspace identity, its monotonic revision number, and timestamps.
- **Unclaimed Legacy Workspace**: A workspace created before account ownership existed, carrying no owner. It remains isolated and inaccessible to every user until a trusted local operator explicitly adopts it into a chosen account.
- **Owner Isolation**: The tenancy invariant guaranteeing that an account can list, read, create, and update only its own personal workspaces, and receives an indistinguishable not-found outcome for both nonexistent workspaces and workspaces owned by another account.

## Core Model Concepts

- **Canonical Model**: The versioned structural causal model document containing metadata, provenance, variables (nodes), directed relationships (edges), scenarios, and canvas layout.
- **Variable (Node)**: A named quantity in the causal DAG with a role (`context`, `intervention`, `mediator`, `outcome`, or `objective`), unit, reference baseline (`base`), observability flag (`observed`), optional sensitivity bounds, note, and provenance.
- **Relationship (Edge)**: A directed structural assumption from one variable to another with a numeric coefficient, transform (`linear` or `log`), required positive finite `scale` on `log` edges, optional sensitivity bounds, note, provenance, and optional unverified receipt metadata.
- **Scenario**: A named set of explicit structural overrides (`do(X = v)` for interventions or contextual conditions for context variables) evaluated against the single designated **Reference** scenario.
- **Explicit Override**: A deliberate intervention or context value override in a scenario, preserved even when equal to the variable's baseline so incoming causal edges remain cut until cleared.
- **Layout**: Visual canvas coordinates and viewport framing, kept separate from causal graph semantics.

## Versioning & Identity Concepts (Strictly Distinct)

- **Model Schema Version**: Format version of the canonical causal model document (currently `1`). Governs structural migration and forward-compatibility checks, not edit count.
- **API Contract Version**: Wire contract version of the workspace and authentication interface (currently `v1`).
- **Storage Migration Version**: Schema evolution version of the durable workspace store.
- **Workspace Revision**: Strictly monotonically increasing positive integer (`1, 2, 3, ...`) incremented on every persisted change to a workspace, including layout-only edits. Guards optimistic concurrency within a single owner's workspace.
- **Graph Digest**: Deterministic, layout-invariant fingerprint of causal graph topology (each variable's `id`, `role`, and `observed` flag, and each relationship's `from`, `to`, and `transform`). Moving a node, changing numeric coefficients/baselines/log scales, or editing scenario overrides does not change the Graph Digest, which is why **Workspace Revision** — never Graph Digest — tracks persisted edits.

## Storage & Epistemic Boundaries

- **Standalone Browser Workspace**: The single workspace retained inside the browser when running without a local workspace server or when the user explicitly chooses browser-only mode without signing in. Never requires an account and is never silently uploaded to a server.
- **Session-Only Analytical State**: Uploaded local datasets (raw rows, unit identifiers), empirical ATE estimations, optimizer search results, and experiment plans or analyses. Exists only for the active session and is never persisted as workspace state, stored with account/session records, or exported with a model.
- **Unverified Receipt Metadata**: Optional scalar summary metadata attached to an imported relationship. Preserved strictly as unverified metadata; never elevated to verified empirical proof and never permitted to carry raw observations.
- **Revision Conflict**: A rejected save occurring when an authenticated owner submits changes against an outdated workspace revision because another tab of the same account already committed a newer revision. Resolved explicitly without blind overwrite.

## Explainable Decision Copilot Concepts

- **Decision Brief**: A compact, on-demand explanation grounded in the active causal model, selected variable or relationship, active scenario against Reference, and current session results. Exists strictly in memory for the active workspace and session.
- **Evidence Snapshot**: A bounded, versioned, immutable capture of authoritative evidence items extracted from the current structural graph, scenario evaluations, and active session workbenches. Fingerprinted solely on causal/analytical semantics so visual canvas moves or theme switches do not invalidate it.
- **Evidence Item**: One cited, opaque-referenced fact inside an Evidence Snapshot carrying its epistemic classification, canonical numeric values and units, assumptions, limitations, freshness (`current`, `stale`, or `missing`), unverified/synthetic flags, and a read-only navigation target.
- **Evidence Classification**: Explicit epistemic label keeping causal claims honest:
  - *Structural Model Conditional*: Follows from assumed equations, scenario interventions, sensitivity sweeps, or bounded discrete optimization (never probabilistic confidence or empirical proof).
  - *Descriptive Association (Non-Causal)*: Observed difference without a valid identification strategy or valid adjustment set.
  - *Empirical Estimate (Conditional)*: Observational average treatment effect conditional on the specified DAG, adjustment set, positivity/overlap, and unconfoundedness assumptions.
  - *Randomized Experiment (ITT)*: Fixed-horizon intention-to-treat analysis subject to sample ratio mismatch (SRM) and statistical power checks.
  - *Blocked or Insufficient*: Missing workbench run, invalid adjustment set, infeasible constraint set, failed SRM, or underpowered experiment design.
- **Evidence-Only Mode vs Model-Assisted Mode**: Evidence-only mode is always available (including offline) and renders deterministic briefs strictly from authoritative evidence without any language model. Model-assisted mode is an explicit, previewed opt-in over a verified local runtime that may only rank existing evidence references and select allowlisted explanation templates or next-step navigation actions; authoritative numbers, units, classifications, and limitations are always rendered deterministically from the Evidence Snapshot.
- **Allowlisted Navigation Action**: A validated, read-only jump to an existing workspace view, analytical section, variable, or relationship. Copilot actions never mutate the model, save workspaces, upload data, or execute external commands.

## Interactive Learning & Business Case Concepts

- **Business Case**: A versioned, self-contained, explicitly synthetic decision problem paired with an immutable canonical seed model, optional bounded synthetic datasets, ordered learning steps, and a verified decision memo.
- **Practice Sandbox**: An isolated, temporary learning session loaded from a case's immutable seed model that suspends autosave and never overwrites the user's active workspace, history, or private storage. Exiting restores the exact original workspace; keeping practice work requires an explicit user-confirmed export or save-as-new-workspace action.
- **Verified Action Checkpoint**: A hands-on step whose completion is evaluated deterministically against the live canonical model, scenario evaluation, or fresh workbench receipt (never a button click alone). Becomes stale if subsequent edits invalidate the underlying condition.
- **Knowledge Check**: A structured prediction or interpretation response (choice or unit-qualified numeric entry with explicit tolerance) graded deterministically against an independently verified oracle answer.
- **Step Status Semantics**: Every step tracks an honest state (`pending`, `passed`, `skipped`, or `stale`). Users may read ahead or skip freely, and skipped steps are never counted as passed or inflated into fabricated mastery scores.
- **Challenge Mode**: An optional learning toggle that withholds hints and solution explanations until the user explicitly requests them.
