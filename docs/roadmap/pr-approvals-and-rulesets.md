# Plan of Action: PR Approvals, Rulesets, Bypasses & Compliance Audit

This plan maps what is **already ready**, what is **partially ready**, and what **must be built** across `stravin-dev/core` and `stravin-dev/platform` to deliver hierarchical **Branch**, **Tag**, and **Push** rulesets across **Repository**, **Organization**, and **Parent Organization** scopes, composable pull request approvals, status-check rules (`SUCCESS` / `SKIPPED` / `NEUTRAL`), scoped bypasses, and high-compliance Rule Insights auditability per [ADR-0007](../adr/0007-pr-approvals-rulesets-bypasses-and-audit.md).

---

## 1. System Readiness Audit (Current Codebase Ground Truth)

### 1.1 Readiness Summary by Subsystem

| Subsystem | Status | Already Ready | Gaps / Not Ready Yet |
| :--- | :--- | :--- | :--- |
| **`stravin-auth`** (`platform/internal/auth`) | **Mostly Ready** | Coarse RBAC hierarchy (`read < write < maintainer < admin < owner`), single-query `GetEffectiveRole`, bounded nested orgs (`ancestor_ids`, `full_path`), cross-cutting teams (`auth.org_teams`, `auth.org_team_members`, `auth.team_role_bindings`), SSH/GPG key store. | Batch role/team/ancestry lookup RPC for Gate/Review (resolve effective roles, team memberships, and org `ancestor_ids` in one call) to avoid N+1 RPCs during policy evaluation. |
| **`stravin-review`** (`platform/internal/review`) | **Partial** | PR lifecycle (`OPEN`/`DRAFT`/`MERGED`/`CLOSED`), review submission (`APPROVED`/`CHANGES_REQUESTED`/`COMMENTED`), inline comment threads + resolve/unresolve, GPG/SSH commit signature verification, Core `GitData` client (`GetDiff`, `GetBlob`, `ListTree`), server-side eligibility endpoint for Gate. | 1. `Review` struct & DB lack `commit_oid`, `tree_oid`, `dismissed_at`, `dismissed_by`, `dismissal_reason`.<br>2. No self-approval block or `last_pusher_id` tracking on PRs.<br>3. No `CODEOWNERS` parser/matcher or auto-reviewer assignment.<br>4. `enforceMergePolicy` (`gate_policy.go`) hard-blocks direct merge whenever `len(RequiredChecks) > 0` instead of asking Gate to evaluate PR-head checks.<br>5. No repository custom properties store for org-level ruleset targeting.<br>6. Repo Settings `rulesets` currently persists inert UI JSON into `review.repositories.settings_json` rather than calling `stravin-gate`. |
| **`stravin-run`** (`platform/internal/run`) | **Mostly Ready** | Temporal DAG execution, `ConclusionSuccess` + `ConclusionSkipped` already emitted (`internal/run/model.go`), `app_id` + `runner_pool` verdict binding, `tree_oid` verdict reuse, `STRAVIN_RUN` JetStream events, reusable `workflow_call` seam ([ADR-0005](../adr/0005-workflow-execution-and-runner-runtime.md)). | Expose/standardize query endpoint for latest check conclusions per `(tenant_id, repo_id, commit_oid)` (including `NEUTRAL`, `SKIPPED`, `ACTION_REQUIRED`, `PENDING`) so Gate can evaluate checks on direct PR merges as well as merge-queue speculative builds; wire `required_workflows` trigger/verdict binding. |
| **`stravin-gate`** (`platform/internal/gate`) | **Partial** | Temporal merge-queue workflows, speculative batches, `PolicyEvaluator`, 6-tuple `ValidateVerdictBinding`, `EligibilityProvider` server-side fetch (anti-spoofing), `ApprovalRecord.CodeownerGroups` field stub, `STRAVIN_GATE` JetStream publisher. | 1. Single flat `gate.branch_policies` table per `(repo_id, branch_pattern)`—no multi-ruleset, no `branch` / `tag` / `push` categories, and no org/parent-org inheritance.<br>2. No `enforcement` mode (`active` / `evaluate` / `disabled`).<br>3. `PolicyEvaluator` only counts raw unique approvers—no `min_role`, no `CODEOWNERS` group satisfaction, no `distinct_from_codeowners`, no `require_last_push_approval`, no metadata/commit-pattern rules.<br>4. `VerdictConclusion` enum lacks `SKIPPED` and `NEUTRAL` (only `PASSED` passes today).<br>5. Zero bypass model (`bypass_actors`, `always` vs `pull_request_only` vs `exempt`, `bypass_reason`).<br>6. Zero compliance audit log (`gate.rule_evaluations`, `gate.ruleset_audit_log`).<br>7. No Tier 1 Wasm hook compiler/deployer to Core. |
| **`stravin-core`** (`stravin-dev/core`) | **Mostly Ready** | Tier 1 `wazero` Wasm pre-receive engine (`HookHostABI` v2: `get_push_context`, `list_new_commits_v2`, `diff_tree_v2`, `read_blob_chunk_v2`, `set_verdict`; dual-hash SHA-1/SHA-256), `fail_mode: closed`, `ConfigureWasmHook` (`internal/admin`), org-level hook inheritance (`T#{tenant_id}#ORG#{org_id}`), `stravin-relay` JetStream `ref.updated` events, `GitData` gRPC (`GetDiff`, `GetBlob`). | 1. Expose HTTP/gRPC Admin API for `ConfigureWasmHook` so `stravin-gate` can deploy/update compiled Branch/Tag/Push Wasm hooks automatically.<br>2. Support multi-level org ancestor hook chain (`ancestor_ids`) or Gate-compiled flattened repo hook bundle.<br>3. Propagate Git push options (e.g., `-o bypass-reason=...`) into `wirePushContext` and `ref.updated` events for audited break-glass pushes. |
| **`stravin-webhooks` & `stravin-notify`** | **Ready (Wiring Needed)** | JetStream consumers for `STRAVIN_GATE`, HMAC-SHA256 webhook delivery with DLQ, RBAC-filtered in-app/email/Slack notifications. | Subscribe to new `gate.rule.evaluated` and `gate.rule.bypassed` event types and surface high-priority bypass alert templates. |
| **`stravin-web` (BFF + SPA)** (`platform/web`) | **Partial** | PR Detail 4-tab layout, Merge Box shell, `RepoSettingsPage` has `rulesets` and `branches` tabs; Org/Sub-Org settings shell exists. | 1. Wire Repo, Org, and Parent-Org Rulesets UI (Branch, Tag, and Push categories) to `stravin-gate` CRUD APIs (replace `settings_json.rulesets` stub) and display inherited ancestor org rulesets read-only.<br>2. Upgrade PR Merge Box to show per-ruleset / per-rule checklist (`CODEOWNERS` groups, role-gated approvals, check badges with `Skipped` passing state, explicit **Bypass & Merge** modal with reason input).<br>3. Add **Rule Insights** audit view (repo + org + parent org) with filters and CSV/JSON export. |

---

## 2. Phased Plan of Attack

```mermaid
flowchart LR
    P1["Phase 1\nReview & Auth Foundations\n(commit_oid, Dismissal,\nSelf-Approval, CODEOWNERS,\nRepo Properties)"]
    P2["Phase 2\nGate Hierarchical Rulesets\n(Repo/Org/Parent-Org,\nBranch/Tag/Push Schemas,\nApprovals & Checks)"]
    P3["Phase 3\nScoped Bypasses &\nBreak-Glass Controls"]
    P4["Phase 4\nCompliance Audit Log\n(Rule Insights, Hash Chain,\nWebhooks/Notify)"]
    P5["Phase 5\nCore Tier 1 Wasm\nBranch, Tag & Push\nHook Parity"]
    P6["Phase 6\nWeb UI: Org/Repo Rulesets,\nMerge Box & Rule Insights"]

    P1 --> P2
    P2 --> P3
    P2 --> P4
    P3 --> P4
    P3 --> P5
    P4 --> P6
    P5 --> P6
```

### Phase 1: Stravin Review & Auth Approval Foundations

**Goal:** Ensure `stravin-review` and `stravin-auth` produce complete, tamper-proof approval, `CODEOWNERS`, commit-authorship, and repository-property facts for `stravin-gate`.

- **Migrations (`platform/migrations/review/`):**
    - Add `commit_oid`, `tree_oid`, `dismissed_at`, `dismissed_by`, `dismissal_reason` to `review.reviews`.
    - Add `last_pusher_id` to `review.pull_requests` (updated on PR open and every `core.ref.updated` sync event).
    - Add `custom_properties_json` (`JSONB`) on `review.repositories` for org/parent-org ruleset targeting.
- **Review Service (`platform/internal/review/`):**
    - Block author self-approval (`reviewer_id == pr.author_id` -> `422 Unprocessable Entity` / `ErrSelfApprovalForbidden`).
    - Implement `POST /v1/repos/{repo_id}/pulls/{pr_id}/reviews/{review_id}/dismiss` (enforces `restrict_review_dismissals` ruleset policy; records `dismissed_by`, `dismissal_reason`, `dismissed_at`).
    - Implement `CODEOWNERS` parser + last-match-wins matcher reading `.stravin/CODEOWNERS` -> `CODEOWNERS` -> `docs/CODEOWNERS` from `target_branch` via Core `GitData.GetBlob`, matched against `GitData.GetDiff` (`old_path` + `path`).
    - Auto-request matched code owners on PR open/sync and expose matched owner groups + parse errors in `GET /v1/prs/{pr_id}/eligibility`.
- **Auth Service (`platform/internal/auth/`):**
    - Add batch principal-context RPC (`ResolvePrincipalsForRepo(tenant_id, repo_id, principal_ids[]) -> {effective_role, team_ids[], org_ancestor_ids[]}`) and `ExpandTeamMembers(tenant_id, team_ids[])`.
- **Exit Criteria:** Unit + integration tests verify self-approval rejection, stale approval binding to `commit_oid`, manual dismissal, `CODEOWNERS` rename coverage, and enriched `EligibilitySnapshot`.

### Phase 2: Stravin Gate Hierarchical Rulesets & Check Semantics

**Goal:** Replace single-row `branch_policies` evaluation with additive **Repository + Organization + Parent-Organization** rulesets across **Branch**, **Tag**, and **Push** categories.

- **Migrations (`platform/migrations/gate/`):**
    - Create `gate.rulesets` (`scope_type: org | repo`, `scope_id`, `target_category: branch | tag | push`, `name`, `enforcement: active | evaluate | disabled`, `target_refs_json`, `target_repos_json`, `default_bypass_actors_json`, `require_bypass_reason`, `policy_version`).
    - Create `gate.ruleset_rules` (`ruleset_id`, `rule_type`, `params_json`, `bypass_policy: inherit | override | none`, `bypass_actors_json`).
    - Auto-migrate existing `gate.branch_policies` rows into repo-scoped active Branch rulesets.
- **Gate Engine (`platform/internal/gate/`):**
    - Implement hierarchical resolver fetching all matching rulesets across `[root_org, parent_orgs..., direct_org, repo]` using `stravin-auth` `ancestor_ids` and matching `target_repos_json` (`~ALL`, explicit IDs, name globs, custom properties).
    - Implement modular rule evaluators:
        - **Branch PR & Approval:** `pull_request_approvals` (`min_approvals`, `min_role`, `allowed_team_ids`, `dismiss_stale_reviews_on_push`, `preserve_approvals_on_identical_tree`, `require_last_push_approval`, `block_on_changes_requested`, `restrict_review_dismissals`, `distinct_from_codeowners`), `code_owners_review`, `require_conversation_resolution`, `allowed_merge_methods`.
        - **Branch Checks & Governance:** `required_status_checks` with `VerdictSkipped` and `VerdictNeutral` added to `VerdictConclusion` (`allow_skipped`, `allow_neutral`, `require_branch_up_to_date`, strict `app_id` binding), `required_workflows`, `required_deployments`, `code_scanning`, `merge_queue`.
        - **Branch History & Patterns:** `required_linear_history`, `required_signatures`, `required_signoff`, `commit_message_pattern`, `commit_author_email_pattern`, `committer_email_pattern`, `branch_name_pattern`.
        - **Tag & Push Rule Definitions:** schema validation and policy compilation descriptors for Tag (`creation`, `update`, `deletion`, `non_fast_forward`, `required_signatures`, `tag_name_pattern`) and Push (`file_path_restriction`, `max_file_path_length`, `file_extension_restriction`, `max_file_size`) rulesets.
    - Wire `stravin-review` direct-merge path (`enforceMergePolicy`) to call Gate's `POST /v1/policies/evaluate` (evaluating `stravin-run` head-commit checks when `merge_queue` is not enabled), removing the hard block on `len(RequiredChecks) > 0`.
- **Exit Criteria:** Table-driven tests verify multi-level inheritance (root org + parent org + repo), layered approval rules (*1 `CODEOWNERS` + 2 maintainers* in both overlapping and `distinct_from_codeowners: true` modes), `SKIPPED` vs `FAILURE` vs `PENDING` checks, `evaluate` shadow mode, and direct-merge check verification.

### Phase 3: Granular Per-Rule Bypasses & Break-Glass Controls

**Goal:** Enforce bypass authority **per rule** (so bypassing an approval never bypasses branch deletion or force-push protection), while providing an explicit ruleset bulk-default helper and itemized "bypass all failing rules" confirmation for usability at scale.

- **Gate Bypass Evaluator (`platform/internal/gate/`):**
    - Resolve effective `bypass_actors[]` per rule (`inherit` from `ruleset.default_bypass_actors_json`, `override` with `rule.bypass_actors_json`, or `none`) against `stravin-auth` effective role & team membership (`org_role`, `repo_role`, `team`, `user`, `app`).
    - Enforce per-rule intersection: actor must be authorized to bypass **every** individual failing `active` rule across all matched rulesets.
    - Enforce `bypass_mode` (`exempt` | `always` | `pull_request_only`), `require_bypass_reason`, and `acknowledged_rule_ids[]` + `evaluated_policy_digest` freshness check so a newly failing rule can never be bypassed silently.
    - Enforce edit authorization: only `admin`/`owner` at the ruleset's owning scope (or an ancestor org) can mutate ruleset defaults or per-rule `bypass_actors[]`.
- **Review Merge API (`platform/internal/review/`):**
    - Accept optional `bypass_rule_ids[]` (or `bypass_all_failing: true` + `acknowledged_rule_ids[]` + `evaluated_policy_digest`) and `bypass_reason` on `POST /v1/repos/{repo_id}/pulls/{pr_id}/merge` and forward to Gate for authoritative per-rule authorization + audit recording.
- **Exit Criteria:** Security tests prove bypassing `pull_request_approvals` does not bypass `deletion` or `non_fast_forward`, a repo/child-org `admin` cannot bypass a parent-org rule unless explicitly listed on that rule, `pull_request_only` actors cannot bypass direct push, stale `acknowledged_rule_ids[]` is rejected with `409 Conflict`, and missing `bypass_reason` is rejected with `422`.

### Phase 4: Compliance Auditability (Rule Insights) & Real-Time Alerts

**Goal:** Deliver immutable, auditor-ready tracking of every rule encounter, approval, check verdict, and bypass across Branch, Tag, and Push rulesets.

- **Migrations (`platform/migrations/gate/`):**
    - Create append-only `gate.rule_evaluations` (with per-repo SHA-256 hash chain `prev_event_hash` -> `event_hash`) and `gate.ruleset_audit_log`.
- **Gate Audit Writer & Query API (`platform/internal/gate/`):**
    - Synchronously persist `gate.rule_evaluations` on every merge, queue-land, direct/tag/push hook encounter, and `evaluate`-mode encounter; persist `gate.ruleset_audit_log` on every ruleset mutation.
    - Expose `GET /v1/repos/{repo_id}/rule-insights` and `GET /v1/orgs/{org_id}/rule-insights` (including descendant orgs/repos, filterable by `target_category`, `result`, `ruleset_id`, `actor_id`, `branch`/`ref`, `since`/`until`) plus `GET .../rule-insights/export?format=csv|json`.
    - Publish `gate.rule.evaluated` and `gate.rule.bypassed` to `STRAVIN_GATE` JetStream.
- **Webhooks & Notify (`platform/internal/webhooks/`, `platform/internal/notify/`):**
    - Register `rule.evaluated` and `rule.bypassed` outbound webhook events (SIEM delivery) and security alert notifications for org owners on `rule.bypassed`.
- **Exit Criteria:** End-to-end tests verify hash-chain integrity, immutable audit records for `PASSED`, `FAILED`, `BYPASSED`, and `EVALUATE_FAILED` encounters, and real-time webhook/notify delivery on bypass.

### Phase 5: Core Tier 1 Wasm Push-Hook Parity (Branch, Tag & Push Rulesets)

**Goal:** Close the direct `git push` gap so Branch push guards, Tag rulesets, and Push rulesets (file paths, extensions, path lengths, file sizes) are enforced synchronously before S3/DynamoDB commit.

- **Stravin Core (`stravin-dev/core`):**
    - Expose authenticated HTTP/gRPC Admin endpoint wrapping `internal/admin.Service.ConfigureWasmHook` (repo + org scope).
    - Forward Git push options (`-o bypass-reason=...`) into `wirePushContext` and `STRAVIN_CORE` `ref.updated` event envelopes.
- **Stravin Gate (`platform/internal/gate/`):**
    - Build deterministic Tier 1 Wasm policy bundle compiler targeting Core's `"stravin"` `HookHostABI` v2 (`fail_mode: closed`), compiling:
        - **Branch rules:** ref globs, `creation`, `update`, `deletion`, `non_fast_forward`, `required_linear_history`, `required_signatures`, `required_signoff`, commit/branch metadata patterns, and **per-rule** `always`/`exempt` bypass actor IDs (so e.g. `update` and `deletion` enforce independent bypass lists).
        - **Tag rules:** tag globs, `creation`, `update`, `deletion`, `non_fast_forward`, `required_signatures`, `tag_name_pattern`.
        - **Push rules:** `file_path_restriction`, `max_file_path_length`, `file_extension_restriction`, `max_file_size` using `diff_tree_v2` and blob size/chunk inspection.
    - Trigger automatic hook re-deploy on ruleset mutations (including ancestor org mutations affecting child repos) and record `direct_push` / `tag_push` bypass encounters from `STRAVIN_CORE` `ref.updated` events into `gate.rule_evaluations`.
- **Exit Criteria:** Direct `git push` violating Branch, Tag, or Push rulesets is rejected synchronously by `stravin-node` for regular users and `pull_request_only` bypass actors, allowed + audited for `always` bypass actors, and allowed for `svc:stravin-gate`.

### Phase 6: Web UI — Org/Repo Rulesets, Enhanced PR Merge Box & Rule Insights

**Goal:** Expose all three ruleset categories and hierarchical inheritance cleanly in `stravin-web` matching the UI specifications and mockups in [Rulesets, PR Approvals & Rule Insights UI](../ui/rulesets-and-approvals.md).

- **Settings (`platform/web/packages/settings/`):**
    - Replace the un-enforced `settings_json.rulesets` stub in `RepoSettingsPage.tsx` with live `stravin-gate` ruleset CRUD.
    - Add **Rulesets** management at **Root Org**, **Sub-Org**, and **Repository** settings with a category selector (**Branch**, **Tag**, **Push**), repository target selector (`~ALL`, explicit repos, name globs, custom properties) on org rulesets, and read-only inherited-ruleset badges showing exact parent-org provenance.
    - Rule builder supporting multiple independent approval rules, `CODEOWNERS` rule, required checks (with `Allow skipped` toggle), required workflows, commit/tag/push rules, bypass actor picker (`org_role`, `repo_role`, `team`, `user`, `app` + `always` / `pull_request_only`), and `Active` / `Evaluate` / `Disabled` enforcement selector.
- **PR Detail Merge Box (`platform/web/packages/review/`):**
    - Group merge checklist by ruleset (showing inherited parent-org vs direct-org vs repo provenance), individual rule status (`Passed`, `Pending`, `Failed`, `Evaluate-Fail`), `CODEOWNERS` group breakdown with matched file paths, check conclusions with distinct `Skipped` passing pill, and an explicit **Bypass rules and merge** modal (visible only to authorized bypass actors) requiring `bypass_reason`.
- **Rule Insights (`platform/web/packages/gate/`):**
    - Repo, Org, and Parent-Org Rule Insights table showing timestamp, category (`Branch` / `Tag` / `Push`), target ref, PR/commit, actor, ruleset outcomes, bypass badge + justification, expandable JSON evidence drawer, and one-click CSV/JSON compliance export.
- **Exit Criteria:** Full local E2E flow in Docker Compose: create parent-org Push + Branch rulesets and repo Branch + Tag rulesets (*1 `CODEOWNERS` + 2 maintainers + CI check allowing skipped*), verify merge blocked -> approve + skip conditional check -> merge succeeds -> inspect Rule Insights; verify admin break-glass bypass records justification and fires alert.

---

## 3. Locked-In Defaults

1. **Overlapping vs. Distinct Approvers (`distinct_from_codeowners`):** Defaults to `false` (a code owner who also holds `min_role` counts toward both rules), configurable per rule (`true` enforces strict distinct approvers).
2. **Stale Approval Dismissal on Identical Tree (`preserve_approvals_on_identical_tree`):** Defaults to `false` (any new `commit_oid` dismisses stale approvals when `dismiss_stale_reviews_on_push: true`), with opt-in `true` for teams that amend/squash without changing file contents.
3. **Audit Log Hash Chaining:** Enabled by default on `gate.rule_evaluations` using a per-repo SHA-256 hash chain (`prev_event_hash` -> `event_hash`).
