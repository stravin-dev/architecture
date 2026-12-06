# Rulesets, PR Approvals & Rule Insights (`Gate` + `Review`)

This specification defines the full-stack UI design for **Repository, Organization, and Parent-Organization Rulesets** (**Branch**, **Tag**, and **Push** categories), **composable PR approval workflows**, **scoped break-glass bypasses**, and **Rule Insights compliance audit logs** per [ADR-0007](../adr/0007-pr-approvals-rulesets-bypasses-and-audit.md) and the [PR Approvals & Rulesets Plan](../roadmap/pr-approvals-and-rulesets.md).

All screens compose from Stravin's canonical `@stravin/ui` layouts (`SettingsShellLayout`, `OverviewRailLayout`, `SectionHeader`, `SearchFilterBar`, `ListCard`, `Panel`, `ModalDialog`) and semantic theme tokens ([Foundations](design-guide/foundations.md), [Layouts](design-guide/layouts.md)).

---

## 1. Rulesets List (Repo, Org & Parent-Org Inheritance)

![Stravin Rulesets list showing inherited root-org Push ruleset, parent-org Branch ruleset, repository Branch and Tag rulesets, and Evaluate shadow mode](assets/rulesets-list.png)

### Key Elements

- **`SettingsShellLayout` Navigation:** Available at **Root Org**, **Sub-Org**, and **Repository** settings under `Code & Governance -> Rulesets`, keeping identical chrome across every scope.
- **Category & Scope Creation Menu (`+ New ruleset`):** Explicit three-category picker (**Branch ruleset**, **Tag ruleset**, **Push ruleset**) with one-line scope hints.
- **Additive Provenance Badges:** Inherited rulesets from root and parent organizations render at the top of the `ListCard` with purple `Inherited · Root Org (<slug>)` / `Inherited · Parent Org (<path>)` badges and a `Read-only` pill, making clear that child orgs and repos cannot weaken or bypass ancestor policies.
- **Enforcement & Runtime Indicators:**
    - `Active` (`--color-status-success`), `Evaluate (Shadow)` (`--color-status-warning`), and `Disabled` (`neutral`) pills.
    - `Tier 1 Wasm` (`--color-accent-core`) badge on Push, Tag, and Branch ref-protection rulesets enforced synchronously inside `stravin-core` (`stravin-node`).

---

## 2. Ruleset CRUD Editor (Composable Rules & Scoped Bypass List)

![Stravin Ruleset editor showing Target Branches, Bypass List with Always and Pull request only modes, and composable CODEOWNERS, role-gated approval, and status check rules](assets/ruleset-editor.png)

### Key Elements

- **Header Controls:** Inline `Active | Evaluate | Disabled` segmented control, policy digest (`pol_...`) with `gate.ruleset_audit_log` notice, and Strata Teal `Save Ruleset` CTA.
- **Target Selector Card:**
    - **Branch / Tag Rulesets:** `Include` and `Exclude` `fnmatch` pattern chips (`~DEFAULT_BRANCH`, `release/*`, `refs/tags/v*`).
    - **Org / Parent-Org Rulesets:** Additional **Target Repositories** card supporting `~ALL`, explicit repository allowlists, repo-name globs, and repository custom properties (e.g., `tier=production`).
    - **Push Rulesets:** Global across all refs and forks (no ref-pattern card); exposes `file_path_restriction`, `max_file_path_length`, `file_extension_restriction`, and `max_file_size` rules.
- **Ruleset Bypass Default & Per-Rule Overrides:** A ruleset defines an optional **Default Bypass List** (with an explicit **`Apply to all rules...`** bulk action that lists affected rules and warns on high-risk rules like `deletion` and `non_fast_forward`). Each individual rule displays a clear pill showing whether it **`Inherits default`**, defines a **`Per-rule override`** (e.g., `@acme/release-eng` allowed on `pull_request_approvals` only), or is pinned to **`No bypass`** (e.g., branch `deletion` and force pushes).
- **Composable Rules Stack:** Each rule is an independent card row with its own toggle, per-rule bypass control, and inline parameter chips—allowing teams to layer `code_owners_review` (1 per matched group), `pull_request_approvals` (2 `Maintainer+` with `Dismiss stale on push`, `Require last push approval`, `Distinct from CODEOWNERS: Off`, `Preserve on identical tree: Off`), `required_status_checks` (per-check `Skipped OK` vs `Must run` tags), and Tier 1 Wasm ref protection in one calm view.

---

## 3. PR Approvals Workflow, Multi-Ruleset Merge Box & Break-Glass Bypass

![Stravin PR Detail showing multi-ruleset merge box grouped by parent-org and repo provenance, CODEOWNERS and Maintainer role checks, Skipped check pass state, Evaluate shadow warning, and Bypass confirmation modal](assets/pr-approvals-bypass.png)

### Key Elements

- **Multi-Ruleset Merge Box (`OverviewRailLayout`):** Groups every rule under its owning ruleset with clear provenance (`Parent Org · acme/eng`, `Repository`, `Evaluate (Shadow)`):
    - **`CODEOWNERS` Breakdown:** Displays matched paths (e.g., `/payments/* -> @acme/payments-owners`), who approved, their effective role, and group counts (`1 / 1 met`).
    - **Role-Gated Approvals:** Shows exact shortfall (`1 / 2 met`, *"1 more Maintainer+ needed"*), enforcing no self-approval and `last_pusher_id` checks.
    - **Status Check Semantics:** Distinguishes `Passed`, `Skipped · Allowed` (passing), `Must run`, and `Failed` checks across both direct merges and merge-queue runs.
    - **Shadow Mode (`Evaluate`) Visibility:** Renders non-blocking `Evaluate-Fail` notices in muted warning styling so developers see upcoming policy changes before enforcement.
- **Break-Glass Bypass Modal (`ModalDialog`):**
    - Visible **only** when the signed-in principal is authorized to bypass **every** individual failing active rule across all matched rulesets (non-bypassable rules disable bypass completely).
    - Lists **every failing rule individually** with its owning ruleset, matched per-rule bypass authority, and an explicit **"Acknowledge & bypass all N failing rules"** confirmation (bound to `acknowledged_rule_ids[]` and `evaluated_policy_digest` so a newly failing rule can never be bypassed silently).
    - Requires a non-empty **Bypass justification** textarea and shows an explicit compliance notice stating that the exact bypassed rule IDs are hash-chained in **Rule Insights** and dispatched to Org Owners and configured SIEM webhooks.
    - Primary destructive-emphasis confirmation button styled in Rivet Terracotta (`Confirm Bypass & Merge`).

---

## 4. Rule Insights Compliance Audit Log

![Stravin Rule Insights compliance audit log showing SHA-256 chain verification badge, Category and Result filters, expanded BYPASSED evidence snapshot with hash chain and trace_id, and CSV/JSON export](assets/rule-insights-audit.png)

### Key Elements

- **Integrity & Export Header:** Displays `SHA-256 Chain Verified ✓` (`--color-status-success`) and `Immutable Append-Only` pills alongside one-click `Export CSV` and `Export JSON` actions for compliance auditors.
- **Multi-Facet Filter Bar (`SearchFilterBar`):** Filters by free-text query (PR, commit OID, actor, ruleset, bypass reason), `Category` (`Branch` / `Tag` / `Push`), `Result` (`PASSED` / `FAILED` / `BYPASSED` / `EVALUATE_FAIL`), `Ruleset`, and time range—available at Repository, Organization, and Parent-Organization scopes.
- **Expandable Evidence Drawer:** Clicking any row expands the immutable `gate.rule_evaluations` snapshot inline:
    - Left column: per-ruleset and per-rule outcomes (`PASS`, `BYPASSED`, `EVALUATE_FAIL`), approver roles/`CODEOWNERS` groups, and verbatim `bypass_reason`.
    - Right column (monospace): `event_id`, `head_oid -> merged_commit_oid`, `author / last_pusher`, `bypass_actor` + mode, `event_hash` + `prev_event_hash`, and W3C `trace_id` link to observability traces.

---

## 5. Responsive Behavior

| Breakpoint | Rulesets & Editor (`SettingsShellLayout`) | PR Merge Box & Bypass Modal | Rule Insights Table |
| :--- | :--- | :--- | :--- |
| **Wide Desktop (`>= 1440px`)** | `228px` left rail + fluid main column; 2-column Target + Bypass grid | Fluid Merge Box + `290px` right rail; centered `520px` `ModalDialog` | Full 6-column table with 2-column expanded evidence drawer |
| **Desktop (`1024px – 1439px`)** | `220px` left rail; 2-column Target + Bypass grid wraps chips cleanly | Fluid Merge Box + `260px` right rail | 6-column table with compact summary truncation |
| **Tablet (`768px – 1023px`)** | Left rail collapses into overlay drawer (`SettingsShellLayout` `@4xl`); single-column editor cards | Right rail stacks below Merge Box; full-width bypass modal | Collapses `Category` badge into target cell; stacked evidence drawer |
| **Mobile (`< 768px`)** | Top section switcher chip; stacked rule rows with sticky `Save Ruleset` bar | Single-column checklist; bottom-sheet style bypass confirmation | Card-per-event audit rows with expandable evidence accordion |

## Related Documents

- [ADR-0007: Composable Rulesets, PR Approvals, Bypasses & Audit](../adr/0007-pr-approvals-rulesets-bypasses-and-audit.md)
- [Plan of Action: PR Approvals & Rulesets](../roadmap/pr-approvals-and-rulesets.md)
- [Pull Requests UI](pull-requests.md)
- [Settings UI](settings.md)
- [UI Design Guide — Foundations](design-guide/foundations.md)
