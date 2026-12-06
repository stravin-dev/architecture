# Rulesets, PR Approvals & Rule Insights (`Gate` + `Review`)

This specification defines the full-stack UI design for **Repository, Organization, and Parent-Organization Rulesets** (**Branch**, **Tag**, and **Push** categories), **composable PR approval workflows**, **scoped break-glass bypasses**, and **Rule Insights compliance audit logs** per [ADR-0007](../adr/0007-pr-approvals-rulesets-bypasses-and-audit.md) and the [PR Approvals & Rulesets Plan](../roadmap/pr-approvals-and-rulesets.md).

All screens compose from Stravin's canonical `@stravin/ui` layouts and components ([Foundations](design-guide/foundations.md), [Layouts](design-guide/layouts.md), [Components](design-guide/components.md)): `SettingsShellLayout`, `OverviewRailLayout`, `TwoColumnFilterLayout` + `FilterSidebar`, `SectionHeader`, `SearchFilterBar`, `ListCard`, `Panel`, `EmptyState`, `Badge`, `VerifiedBadge`, `AlertBanner`, `SelectMenu`, `Button`, `ModalDialog`, and `ResponsiveDrawer`.

!!! warning "Mockup images predate Revision 2"
    The four PNG mockups below were rendered before the design-review revisions. **This text is authoritative** wherever it differs from an image. The [Mockup Refresh List](#6-mockup-refresh-list) names every visual change each PNG needs when the UI is implemented.

## Visual Language

| Element | Component & Token | Copy |
| :--- | :--- | :--- |
| **Inherited ruleset** | `Badge variant="neutral"` (Slate) + lock icon | `Inherited · Root org (acme)` / `Inherited · Parent org (acme/eng)` and a `Read-only` pill. Never purple: purple (`--color-status-merged`) means **Merged** everywhere in Stravin. |
| **Long provenance chains** | `Badge variant="neutral"` | Show the nearest two scopes, then `+N more` with a tooltip listing the full path (up to five org levels under ADR-0006 `max_depth`). |
| **Enforced on push** | `Badge variant="gate"` (`--color-accent-gate`, Forged Steel) | `Enforced on push`. Tooltip: *"Stravin Core checks this rule on every push, merge, and web edit."* No user-facing copy mentions Wasm, tiers, or hooks. |
| **Not enforced on push yet** (rollout) | `Badge variant="warning"` | `Not enforced on push yet` until the repository's Phase 4/6 cutover is live. |
| **Active** | `Badge variant="success"` | `Active` |
| **Evaluate (shadow)** | `Badge` styled with `--color-status-info` + `AlertBanner variant="info"` where explained | `Evaluate`. Never warning yellow: yellow means "pending, wait for it". |
| **Disabled** | `Badge variant="neutral"` | `Disabled` |
| **Bypassed / Exempt** | `Badge variant="danger"` / `Badge variant="neutral"` | `Bypassed` / `Exempt (automation)` |

---

## 1. Rulesets List (Repo, Org & Parent-Org Inheritance)

![Stravin Rulesets list showing inherited root-org Push ruleset, parent-org Branch ruleset, repository Branch and Tag rulesets, and Evaluate shadow mode](assets/rulesets-list.png)

### Key Elements

- **Navigation (aligned with [Settings](settings.md)):** Rulesets live under the **`Rules & Gate`** rail group in `SettingsShellLayout` at **Root Org**, **Sub-Org**, and **Repository** scope: `Rulesets`, `Merge Queue`, `CODEOWNERS`, and (org scope only) `Custom Properties`. Rule Insights is **not** a settings page (§4); the group footer links *View Rule Insights →*.
- **Category Creation Menu (`+ New ruleset`, `SelectMenu`):** **Branch ruleset**, **Tag ruleset**, **Push ruleset**, each with a one-line hint. Tag and Push stay hidden until Phase 6.
- **Section header:** `SectionHeader` with a short description that wraps (never truncates) beside the `+ New ruleset` button: *"Inherited rulesets come from parent organizations and can't be changed here."*
- **Inherited rows first:** Ancestor rulesets render at the top of the `ListCard` with the inherited badge and `Read-only` pill (see Visual Language). Clicking opens a read-only view with *"Managed by acme/eng admins"*.
- **Row indicators:** enforcement badge, category, target summary, rule count, and `Enforced on push` on rows that contain push-time rules.
- **Effective rules tab:** `Rulesets | Effective rules` underline tabs. **Effective rules** takes a branch or tag (`main`, `release/2.4`) and shows the merged requirement set with per-requirement provenance tooltips, backed by `GET /v1/repos/{repo_id}/rulesets/effective?ref=`.
- **Conflict flags:** a ruleset whose settings conflict with an ancestor (for example an empty merge-method intersection) shows `AlertBanner variant="error"` naming the conflicting ancestor ruleset.

---

## 2. Ruleset CRUD Editor (Composable Rules & Per-Rule Bypass)

![Stravin Ruleset editor showing Target Branches, Bypass List with Always and Pull request only modes, and composable CODEOWNERS, role-gated approval, and status check rules](assets/ruleset-editor.png)

### Key Elements

- **Header Controls:** `Active | Evaluate | Disabled` segmented control, the ruleset's `policy_version` (with a note that every change is recorded in the configuration audit log), and a primary `Save ruleset` button. Saves send `If-Match`; a `412` shows `AlertBanner variant="warning"`: *"Someone else changed this ruleset. Review their changes and save again."*
- **Evaluate impact preview:** switching an `Evaluate` ruleset to `Active` opens a confirmation showing *"Would have blocked N of the last 50 merges"* with links to those decisions (`shadow-impact` endpoint).
- **Target Selector Card:**
    - **Branch / Tag Rulesets:** `Include` and `Exclude` pattern chips (`~DEFAULT_BRANCH`, `release/*`, `v*`). Help text: *"`*` matches within one folder; `**` matches across folders."* Short forms are normalized to full refs on save.
    - **Org Rulesets:** **Target Repositories** card with `~ALL`, explicit repositories, repository path globs (relative to this org, e.g. `eng/payments`), and governed custom properties (e.g. `tier=production`).
    - **Push Rulesets:** apply to all refs of targeted repositories (no ref-pattern card). Forks are governed only by their own matching rulesets.
- **Default Bypass List:** an optional ruleset-level list used by rules set to `Inherits default`. The **`Apply to all rules…`** action opens a confirmation listing every affected rule and warning on `deletion`, `non_fast_forward`, and `required_signatures`. Actor pickers enforce the ADR-0007 scope rules: `Repo role` actors appear only on repository rulesets, teams are limited to teams owned at or above this scope, and `Exempt` is offered only for apps (with a required reason). The system merge principal is never listed.
- **One Row per Rule Type:** every `rule_type` is its own card row with its own enable toggle, inline parameter chips, enforcement-surface badge, and **its own bypass pill** (`Inherits default`, `Custom: @acme/release-eng · PR only`, or `No bypass`). The former combined "Ref protection" card is split into separate rows:

| Row | Surface Badge | Example Bypass Pill |
| :--- | :--- | :--- |
| `Block force pushes` (`non_fast_forward`) | `Enforced on push` | `No bypass` |
| `Block deletion` (`deletion`) | `Enforced on push` | `No bypass` |
| `Require conversation resolution` | — (merge rule) | `Inherits default` |
| `Allowed merge methods` (Squash, Fast-forward) | — (merge rule) | `Inherits default` |
| `Code owners review` (1 per matched group, humans only) | — | `Custom: @acme/release-eng · PR only` |
| `Pull request approvals` (2 `Maintainer+`, humans only, dismiss stale, require last-push approval) | — | `Inherits default` |
| `Required status checks` (`Skipped OK` / `Must run`, trusted source) | — | `No bypass` |

- **Approval rule parameters:** chips for `Min approvals`, `Min role`, `Counts: Humans` (`eligible_principal_kinds`), `Dismiss stale on push`, `Require last-push approval`, `Exclude commit authors`, `Distinct from code owners`, and `Keep approvals on identical tree` (help text: *"Covers message amends and re-signing, not rebases."*).
- **Status check binding:** each check chip shows its name, source app, workflow file, and `From target branch` / `Pinned SHA` provenance. Tooltip: *"Runs from the PR's own copy of this workflow don't count."*
- **`CODEOWNERS` settings page:** shows parse errors and groups with no eligible members as `AlertBanner variant="error"` items.

---

## 3. PR Merge Box & Break-Glass Bypass

![Stravin PR Detail showing multi-ruleset merge box grouped by parent-org and repo provenance, CODEOWNERS and Maintainer role checks, Skipped check pass state, Evaluate shadow warning, and Bypass confirmation modal](assets/pr-approvals-bypass.png)

### Key Elements

- **Requirement Checklist (`OverviewRailLayout` main column):** default **By requirement** view collapses duplicate rule types across rulesets into one requirement with provenance tooltips (*"Required by Parent org · acme/eng and Repository"*); a `By ruleset` toggle shows the grouped view.
    - **`CODEOWNERS` breakdown:** matched paths (`/payments/* → @acme/payments-owners`), who approved, role at evaluation, and group counts (`1 / 1 met`). Changes to a `CODEOWNERS` file show the implicit owner requirement.
    - **Role-gated approvals:** exact shortfall (`1 / 2 met`, *"1 more Maintainer+ approval needed"*). Approvals from the author, the initiator of an agent PR, or (when configured) agents are listed as *"Doesn't count"* with the reason.
    - **Checks:** `Passed`, `Skipped · allowed` (passing), `Must run`, `Failed`, and `Untrusted run` (fork or PR-modified workflow) with an `Approve and run trusted checks` action for maintainers.
    - **Push rules:** matched Push rulesets appear in the checklist so content restrictions are visible before merge.
    - **Evaluate (shadow):** `AlertBanner variant="info"`: *"Evaluate: this would fail under 'Release Policy' once it's active. It doesn't block this merge."*
- **Merge CTA:** the normal `Merge` / `Add to merge queue` button stays `Button variant="primary"` (Strata Teal) and is disabled while any active rule fails.
- **Bypass CTA (separate, never the primary button):** `Button variant="danger"` labeled `Bypass rules…`, shown to authorized actors only.
    - **Partially authorized:** when any failing rule is not bypassable by the viewer, the button renders **disabled** with an inline reason: *"Not bypassable: Root org · Block deletion. Contact acme admins."*
    - **Authority copy:** the footer and the modal show the **same** per-rule authority (for example `Release Policy · Code owners review — via @acme/release-eng (PR only)`), computed from the effective per-rule bypass list.
- **Bypass Modal (`ModalDialog titleVariant="danger" size="md" placement="center"`):**
    - Opens with `AlertBanner variant="error"`: *"You're about to merge without meeting N required rules. This is recorded and your org owners are alerted."*
    - Lists **every failing rule** with its owning ruleset and the authority that permits the bypass.
    - Shows the short `evaluated_policy_digest` and head commit it is bound to. If the PR or policy changes, submit returns `409` and the modal shows *"Requirements changed. Review the updated list."*
    - Requires a **Bypass reason** textarea (1–1,000 characters).
    - Multi-rule bypass requires typing `bypass N rules` before the confirm button enables.
    - **Queue-aware actions:** with an active merge queue, the default confirm is `Bypass and add to queue` (`Button variant="danger"`). `Bypass queue and merge now` appears only when the viewer can also bypass the merge-queue rule.
- **Gate outage:** merge controls disable with `AlertBanner variant="warning"`: *"Merging is temporarily unavailable."*

---

## 4. Rule Insights Compliance Audit Log

![Stravin Rule Insights compliance audit log showing SHA-256 chain verification badge, Category and Result filters, expanded BYPASSED evidence snapshot with hash chain and trace_id, and CSV/JSON export](assets/rule-insights-audit.png)

### Key Elements

- **Route & access (outside Settings):** `/{org_path}/-/insights/rules` and `/{org_path}/{repo}/-/insights/rules` (ADR-0006 `/-/` convention), linked from the repository and organization tab bars for permitted viewers. Viewing requires the `audit:view` permission: scope `admin`/`owner`, or membership in a team bound to the scope with `audit:view` (for example an infosec or auditor team overlay with otherwise `read` access). Auditors never need admin or settings access.
- **Layout:** `TwoColumnFilterLayout` + `FilterSidebar` saved views: **All**, **Bypasses**, **Exemptions**, **Failures**, **Push rejections**, **Evaluate**, **Config changes**. `SearchFilterBar` free-text (PR, commit, actor, ruleset, reason) plus `SelectMenu` filters for `Category` (`Branch` / `Tag` / `Push`), `Result` (`PASSED` / `FAILED` / `BYPASSED` / `EXEMPT`), `Evaluate` (`EVALUATE_PASSED` / `EVALUATE_FAILED`), `Ruleset`, actor kind, and time range. Empty results use `EmptyState`.
- **Integrity header:** a `Badge variant="success"` reading `Chain verified · checkpoint ckpt_… · 5 min ago`, backed by the verifier job and anchored checkpoint. On a mismatch it becomes `Badge variant="danger"` `Verification failed` with an `AlertBanner variant="error"`. Never a static "verified" label.
- **Export:** `Export CSV` and `Export JSON` are both `Button variant="secondary"`.
- **Expandable Evidence Drawer:**
    - Left column: per-ruleset and per-rule outcomes (`PASSED`, `BYPASSED`, `EXEMPT`, `EVALUATE_FAILED`), approver role at evaluation and `actor_kind`, per-rule bypass actor, mode, and verbatim reason.
    - Right column (monospace): `decision_id`, `head_oid → merged_commit_oid`, `author / initiator / last_pusher`, `evaluated_policy_digest`, `chain_partition:seq`, `event_hash` + `prev_event_hash`, and a W3C `trace_id` link.
- **Config changes view:** shows chained ruleset, bypass-list, property, rename, move, and default-branch changes with before/after diffs; enforcement downgrades are highlighted with `Badge variant="danger"`.

---

## 5. Responsive Behavior

Breakpoints follow the layout tokens in [Layouts](design-guide/layouts.md) rather than restating rail widths.

| Container / Viewport | Rulesets & Editor (`SettingsShellLayout`) | PR Merge Box & Bypass Modal (`OverviewRailLayout`) | Rule Insights (`TwoColumnFilterLayout`) |
| :--- | :--- | :--- | :--- |
| **`>= 1440px`** | Grouped rail + fluid settings column; 2-column Target + Bypass grid | Fluid main column + wide right rail; centered `ModalDialog size="md"` | Filter rail + 6-column table, 2-column evidence drawer |
| **`1024px – 1439px`** | Same shell; chips wrap | Fluid main column + compact right rail | Filter rail + table with summary truncation |
| **Container `< @4xl` (`896px`)** | Rail collapses into the shell's overlay section switcher; single-column rule rows | — | Filter rail collapses into the click-to-open overlay |
| **`< 1024px`** | — | Right rail stacks below the checklist | — |
| **`< 768px`** | Stacked rule rows with sticky `Save ruleset` bar | Single-column checklist; bypass flow opens in `ResponsiveDrawer` (full height) with the same content and danger styling | Card-per-event rows with an expandable evidence accordion |

---

## 6. Mockup Refresh List

The PNGs in `docs/ui/assets/` must be regenerated when the UI is implemented. Changes needed per image:

| Mockup | Required Visual Changes |
| :--- | :--- |
| `rulesets-list.png` | Replace purple `Inherited` badges with neutral Slate + lock icon; replace every `Tier 1 Wasm` badge (rows, cards, and the global tab-bar pill) with `Enforced on push` in the Gate accent; `Evaluate` badge in info blue; fix the truncated header text; rename the rail group to `Rules & Gate` (`Rulesets`, `Merge Queue`, `CODEOWNERS`, `Custom Properties` on org scope) and move `Rule Insights` out of Settings; add the `Rulesets` / `Effective rules` tabs; repo-level `Custom Properties` shown read-only for ancestor-defined properties. |
| `ruleset-editor.png` | Split the "Ref protection" card into separate `Block force pushes`, `Block deletion`, `Require conversation resolution`, and `Allowed merge methods` rows, each with its own bypass pill; remove `Tier 1 Wasm` copy; remove the system merge principal from the bypass list and limit `Exempt` to apps; show the `pull_request_approvals` rule's `Custom` pill as replacing (not extending) the default; add `Counts: Humans` and check provenance chips. |
| `pr-approvals-bypass.png` | Keep `Merge` in Strata Teal and move bypass to a separate `Button variant="danger"`; modal uses the danger title, an error `AlertBanner`, centered placement, type-to-confirm, and the composite `evaluated_policy_digest` + head commit; reconcile footer and modal authority (no `Org Owner` vs `Team · PR only` mismatch); with the `pull_request_approvals` custom list, an org owner is **not** shown as able to bypass that rule; show `Bypass and add to queue`; add the matched root-org Push ruleset to the checklist; `Evaluate` notice in info blue; add the disabled-bypass reason state. |
| `rule-insights-audit.png` | Move to the `/-/insights/rules` route with `TwoColumnFilterLayout` + `FilterSidebar` saved views; integrity badge shows checkpoint ID and last-verified time; results split into `enforced_result` / `shadow_result` (`EVALUATE_FAILED`, not `EVALUATE_FAIL`); `Export CSV` and `Export JSON` both secondary; the `feat/keys` push row shows `push_rejected` from Core; the bypass row must be consistent with the per-rule bypass list (no `org_role:owner` bypass of a rule whose custom list excludes owners); remove `Tier 1 Wasm` copy. |

## Related Documents

- [ADR-0007: Composable Rulesets, PR Approvals, Bypasses & Audit](../adr/0007-pr-approvals-rulesets-bypasses-and-audit.md)
- [Plan of Action: PR Approvals & Rulesets](../roadmap/pr-approvals-and-rulesets.md)
- [Pull Requests UI](pull-requests.md)
- [Settings UI](settings.md)
- [UI Design Guide — Foundations](design-guide/foundations.md)
- [UI Design Guide — Layouts](design-guide/layouts.md)
- [UI Design Guide — Components](design-guide/components.md)
