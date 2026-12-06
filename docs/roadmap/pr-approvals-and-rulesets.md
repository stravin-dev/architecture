# Plan of Action: PR Approvals, Rulesets, Bypasses & Compliance Audit

This plan maps what is **already ready**, what is **partially ready**, and what **must be built** across `stravin-dev/core` and `stravin-dev/platform` to deliver GitHub-parity pull request approvals, composable rulesets, status-check rules (`SUCCESS` / `SKIPPED` / `NEUTRAL`), scoped bypasses, and high-compliance Rule Insights auditability per [ADR-0007](../adr/0007-pr-approvals-rulesets-bypasses-and-audit.md).

---

## 1. System Readiness Audit (Current Codebase Ground Truth)

### 1.1 Readiness Summary by Subsystem

| Subsystem | Status | Already Ready | Gaps / Not Ready Yet |
| :--- | :--- | :--- | :--- |
| **`stravin-auth`** (`platform/internal/auth`) | **Mostly Ready** | Coarse RBAC hierarchy (`read < write < maintainer < admin < owner`), single-query `GetEffectiveRole`, bounded nested orgs (`ancestor_ids`, `full_path`), cross-cutting teams (`auth.org_teams`, `auth.org_team_members`, `auth.team_role_bindings`), SSH/GPG key store. | Batch role/team lookup RPC for Gate/Review (e.g., resolve effective roles + team memberships for all PR approvers in one call) to avoid N+1 RPCs during policy evaluation. |
| **`stravin-review`** (`platform/internal/review`) | **Partial** | PR lifecycle (`OPEN`/`DRAFT`/`MERGED`/`CLOSED`), review submission (`APPROVED`/`CHANGES_REQUESTED`/`COMMENTED`), inline comment threads + resolve/unresolve, GPG/SSH commit signature verification, Core `GitData` client (`GetDiff`, `GetBlob`, `ListTree`), server-side eligibility endpoint for Gate. | 1. `Review` struct & DB lack `commit_oid`, `tree_oid`, `dismissed_at`, `dismissed_by`, `dismissal_reason`.<br>2. No self-approval block or `last_pusher_id` tracking on PRs.<br>3. No `CODEOWNERS` parser/matcher or auto-reviewer assignment.<br>4. `enforceMergePolicy` (`gate_policy.go`) hard-blocks direct merge whenever `len(RequiredChecks) > 0` instead of asking Gate to evaluate PR-head checks.<br>5. Repo Settings `rulesets` currently persists inert UI JSON into `review.repositories.settings_json` rather than calling `stravin-gate`. |
| **`stravin-run`** (`platform/internal/run`) | **Mostly Ready** | Temporal DAG execution, `ConclusionSuccess` + `ConclusionSkipped` already emitted (`internal/run/model.go`), `app_id` + `runner_pool` verdict binding, `tree_oid` verdict reuse, `STRAVIN_RUN` JetStream events. | Expose/standardize query endpoint for latest check conclusions per `(tenant_id, repo_id, commit_oid)` (including `NEUTRAL`, `SKIPPED`, `ACTION_REQUIRED`, `PENDING`) so Gate can evaluate checks on direct PR merges as well as merge-queue speculative builds. |
| **`stravin-gate`** (`platform/internal/gate`) | **Partial** | Temporal merge-queue workflows, speculative batches, `PolicyEvaluator`, 6-tuple `ValidateVerdictBinding`, `EligibilityProvider` server-side fetch (anti-spoofing), `ApprovalRecord.CodeownerGroups` field stub, `STRAVIN_GATE` JetStream publisher. | 1. Single flat `gate.branch_policies` table per `(repo_id, branch_pattern)`—no multi-ruleset or org/sub-org inheritance.<br>2. No `enforcement` mode (`active` / `evaluate` / `disabled`).<br>3. `PolicyEvaluator` only counts raw unique approvers—no `min_role`, no CODEOWNERS group satisfaction, no `distinct_from_codeowners`, no `require_last_push_approval`.<br>4. `VerdictConclusion` enum lacks `SKIPPED` and `NEUTRAL` (only `PASSED` passes today).<br>5. Zero bypass model (`bypass_actors`, `always` vs `pull_request_only`, `bypass_reason`).<br>6. Zero compliance audit log (`gate.rule_evaluations`, `gate.ruleset_audit_log`).<br>7. No Tier 1 Wasm hook compiler/deployer to Core. |
| **`stravin-core`** (`stravin-dev/core`) | **Mostly Ready** | Tier 1 `wazero` Wasm pre-receive engine (`HookHostABI` v2, dual-hash SHA-1/SHA-256), `fail_mode: closed`, `ConfigureWasmHook` (`internal/admin`), org-level hook inheritance (`T#{tenant_id}#ORG#{org_id}`), `stravin-relay` JetStream `ref.updated` events, `GitData` gRPC (`GetDiff`, `GetBlob`). | 1. Expose HTTP/gRPC Admin API for `ConfigureWasmHook` so `stravin-gate` can deploy/update compiled policy hooks automatically.<br>2. Propagate Git push options (e.g., `-o bypass-reason=...`) into `wirePushContext` and `ref.updated` events for audited break-glass pushes. |
| **`stravin-webhooks` & `stravin-notify`** | **Ready (Wiring Needed)** | JetStream consumers for `STRAVIN_GATE`, HMAC-SHA256 webhook delivery with DLQ, RBAC-filtered in-app/email/Slack notifications. | Subscribe to new `gate.rule.evaluated` and `gate.rule.bypassed` event types and surface high-priority bypass alert templates. |
| **`stravin-web` (BFF + SPA)** (`platform/web`) | **Partial** | PR Detail 4-tab layout, Merge Box shell, `RepoSettingsPage` has a `rulesets` tab and `branches` tab. | 1. Wire `rulesets` UI (repo + org settings) to `stravin-gate` CRUD APIs (replace `settings_json.rulesets` stub).<br>2. Upgrade PR Merge Box to show per-ruleset / per-rule checklist (CODEOWNERS groups, role-gated approvals, check badges with `Skipped` green/neutral state, explicit **Bypass & Merge** modal with reason input).<br>3. Add **Rule Insights** audit view (repo + org) with filters and CSV/JSON export. |

---

## 2. Phased Plan of Attack

```mermaid
flowchart LR
    P1["Phase 1\nReview Foundations\n(commit_oid, Dismissal,\nSelf-Approval, CODEOWNERS)"]
    P2["Phase 2\nGate Composable Rulesets\n(Org/Repo Hierarchy,\nRole & Check Semantics)"]
    P3["Phase 3\nScoped Bypasses &\nBreak-Glass Controls"]
    P4["Phase 4\nCompliance Audit Log\n(Rule Insights, Hash Chain,\nWebhooks/Notify)"]
    P5["Phase 5\nCore Tier 1 Wasm\nPush-Hook Parity"]
    P6["Phase 6\nWeb UI: Rulesets,\nMerge Box & Rule Insights"]

    P1 --> P2
    P2 --> P3
    P2 --> P4
    P3 --> P4
    P3 --> P5
    P4 --> P6
    P5 --> P6
```

### Phase 1: Stravin Review & Auth Approval Foundations

**Goal:** Ensure `stravin-review` produces complete, tamper-proof approval, CODEOWNERS, and commit-authorship facts for `stravin-gate`.

- **Migrations (`platform/migrations/review/`):**
    - Add `commit_oid`, `tree_oid`, `dismissed_at`, `dismissed_by`, `dismissal_reason` to `review.reviews`.
    - Add `last_pusher_id` to `review.pull_requests` (updated on PR open and every `core.ref.updated` sync event).
- **Review Service (`platform/internal/review/`):**
    - Block author self-approval (`reviewer_id == pr.author_id` -> `422 Unprocessable Entity` / `ErrSelfApprovalForbidden`).
    - Implement `POST /v1/repos/{repo_id}/pulls/{pr_id}/reviews/{review_id}/dismiss` (requires `maintainer`+ or review author; records `dismissed_by`, `dismissal_reason`, `dismissed_at`).
    - Implement `CODEOWNERS` parser + gitignore-style last-match-wins matcher reading `.stravin/CODEOWNERS` -> `.github/CODEOWNERS` -> `CODEOWNERS` -> `docs/CODEOWNERS` from `target_branch` via Core `GitData.GetBlob`, matched against `GitData.GetDiff` (`old_path` + `path`).
    - Auto-request matched code owners on PR open/sync and expose matched owner groups + parse errors in `GET /v1/prs/{pr_id}/eligibility`.
- **Auth Service (`platform/internal/auth/`):**
    - Add batch principal-context RPC (`ResolvePrincipalsForRepo(tenant_id, repo_id, principal_ids[]) -> {effective_role, team_ids[]}`) and `ExpandTeamMembers(tenant_id, team_ids[])` for CODEOWNERS team resolution.
- **Exit Criteria:** Unit + integration tests verify self-approval rejection, stale approval binding to `commit_oid`, manual dismissal, CODEOWNERS rename coverage, and enriched `EligibilitySnapshot`.

### Phase 2: Stravin Gate Composable Rulesets & Check Semantics

**Goal:** Replace single-row `branch_policies` evaluation with additive, hierarchical rulesets supporting independent approval rules and full status-check semantics.

- **Migrations (`platform/migrations/gate/`):**
    - Create `gate.rulesets` (`scope_type: org | repo`, `scope_id`, `name`, `enforcement: active | evaluate | disabled`, `target_refs_json`, `target_repos_json`, `bypass_actors_json`, `require_bypass_reason`, `policy_version`).
    - Create `gate.ruleset_rules` (`ruleset_id`, `rule_type`, `params_json`).
    - Auto-migrate existing `gate.branch_policies` rows into repo-scoped active rulesets.
- **Gate Engine (`platform/internal/gate/`):**
    - Implement hierarchical resolver fetching all matching rulesets across `[root_org, ..., direct_org, repo]` using `stravin-auth` `ancestor_ids`.
    - Implement modular rule evaluators:
        - `pull_request_approvals` (`min_approvals`, `min_role`, `allowed_team_ids`, `dismiss_stale_reviews_on_push`, `preserve_approvals_on_identical_tree`, `require_last_push_approval`, `block_on_changes_requested`, `distinct_from_codeowners`).
        - `code_owners_review` (`min_approvals_per_owner_group`, `min_role`, `fail_on_parse_error`).
        - `required_status_checks` with `VerdictSkipped` and `VerdictNeutral` added to `VerdictConclusion` (`allow_skipped`, `allow_neutral`, `require_branch_up_to_date`, strict `app_id` binding).
        - `require_conversation_resolution`, `require_signed_commits`, `require_linear_history`, `restrict_merge_methods`, `merge_queue`.
    - Wire `stravin-review` direct-merge path (`enforceMergePolicy`) to call Gate's `POST /v1/policies/evaluate` (evaluating `stravin-run` head-commit checks when `merge_queue` is not enabled), removing the hard block on `len(RequiredChecks) > 0`.
- **Exit Criteria:** Table-driven tests verify layered ruleset composition (e.g., *1 CODEOWNER + 2 maintainers* with both overlapping and `distinct_from_codeowners: true` modes), `SKIPPED` vs `FAILURE` vs `PENDING` checks, `evaluate` shadow mode, and direct-merge check verification.

### Phase 3: Scoped Bypasses & Break-Glass Controls

**Goal:** Allow controlled, hierarchical bypasses for authorized roles, teams, users, and apps without weakening org governance.

- **Gate Bypass Evaluator (`platform/internal/gate/`):**
    - Evaluate `bypass_actors[]` per ruleset against `stravin-auth` effective role & team membership (`org_role`, `repo_role`, `team`, `user`, `app`).
    - Enforce per-ruleset intersection: actor must be authorized to bypass **every** ruleset that has a failing `active` rule.
    - Enforce `bypass_mode` (`exempt` | `always` | `pull_request_only`) and `require_bypass_reason`.
    - Enforce edit authorization: only `admin`/`owner` at the ruleset's owning scope (or ancestor org) can mutate `bypass_actors[]`.
- **Review Merge API (`platform/internal/review/`):**
    - Accept optional `bypass: bool` and `bypass_reason: string` on `POST /v1/repos/{repo_id}/pulls/{pr_id}/merge` and forward to Gate for authoritative authorization + audit recording.
- **Exit Criteria:** Security tests prove a repo `admin` cannot bypass an org ruleset unless explicitly listed, `pull_request_only` actors cannot bypass direct push, and missing `bypass_reason` is rejected with `422`.

### Phase 4: Compliance Auditability (Rule Insights) & Real-Time Alerts

**Goal:** Deliver immutable, auditor-ready tracking of every rule encounter, approval, check verdict, and bypass.

- **Migrations (`platform/migrations/gate/`):**
    - Create append-only `gate.rule_evaluations` (with per-repo SHA-256 hash chain `prev_event_hash` -> `event_hash`) and `gate.ruleset_audit_log`.
- **Gate Audit Writer & Query API (`platform/internal/gate/`):**
    - Synchronously persist `gate.rule_evaluations` on every merge, queue-land, direct-push, and `evaluate`-mode encounter; persist `gate.ruleset_audit_log` on every ruleset mutation.
    - Expose `GET /v1/repos/{repo_id}/rule-insights` and `GET /v1/orgs/{org_id}/rule-insights` (paginated, filterable by `result`, `ruleset_id`, `actor_id`, `branch`, `since`/`until`) plus `GET .../rule-insights/export?format=csv|json`.
    - Publish `gate.rule.evaluated` and `gate.rule.bypassed` to `STRAVIN_GATE` JetStream.
- **Webhooks & Notify (`platform/internal/webhooks/`, `platform/internal/notify/`):**
    - Register `rule.evaluated` and `rule.bypassed` outbound webhook events (SIEM delivery) and security alert notifications for org owners on `rule.bypassed`.
- **Exit Criteria:** End-to-end tests verify hash-chain integrity, immutable audit records for `PASSED`, `FAILED`, `BYPASSED`, and `EVALUATE_FAILED` encounters, and real-time webhook/notify delivery on bypass.

### Phase 5: Core Tier 1 Wasm Push-Hook Parity

**Goal:** Close the direct `git push` gap so protected branches cannot be bypassed via CLI.

- **Stravin Core (`stravin-dev/core`):**
    - Expose authenticated HTTP/gRPC Admin endpoint wrapping `internal/admin.Service.ConfigureWasmHook` (repo + org scope).
    - Forward Git push options (`-o bypass-reason=...`) into `wirePushContext` and `STRAVIN_CORE` `ref.updated` event envelopes.
- **Stravin Gate (`platform/internal/gate/`):**
    - Build deterministic Tier 1 Wasm policy bundle compiler targeting Core's `"stravin"` `HookHostABI` v2 (`fail_mode: closed`), compiling protected ref globs, `require_pull_request`, `block_force_pushes`, `restrict_deletions`, `require_linear_history`, `require_signed_commits`, and `always`/`exempt` bypass actor IDs.
    - Trigger automatic hook re-deploy on ruleset mutations and record `direct_push` bypass encounters from `STRAVIN_CORE` `ref.updated` events into `gate.rule_evaluations`.
- **Exit Criteria:** Pushing directly to protected `main` via `git push` is rejected by `stravin-node` Wasm hook for regular users and `pull_request_only` bypass actors, allowed + audited for `always` bypass actors, and allowed for `svc:stravin-gate`.

### Phase 6: Web UI — Rulesets Settings, Enhanced PR Merge Box & Rule Insights

**Goal:** Expose the full workflow cleanly in `stravin-web` without cluttering everyday developer flows.

- **Settings (`platform/web/packages/settings/`):**
    - Replace the un-enforced `settings_json.rulesets` stub in `RepoSettingsPage.tsx` with live `stravin-gate` ruleset CRUD (and add Org Rulesets under Org Settings, showing inherited ancestor org rulesets as read-only badges in repo settings).
    - Rule builder supporting multiple independent approval rules, CODEOWNERS rule, required checks (with `Allow skipped` toggle), bypass actor picker (`org_role`, `repo_role`, `team`, `user`, `app` + `always` / `pull_request_only`), and `Active` / `Evaluate` / `Disabled` enforcement selector.
- **PR Detail Merge Box (`platform/web/packages/review/`):**
    - Group merge checklist by ruleset (showing inherited org badge vs repo ruleset), individual rule status (`Passed`, `Pending`, `Failed`, `Evaluate-Fail`), CODEOWNERS group breakdown with matched file paths, check conclusions with distinct `Skipped` pill, and an explicit **Bypass rules and merge** modal (visible only to authorized bypass actors) requiring `bypass_reason`.
- **Rule Insights (`platform/web/packages/gate/`):**
    - Repo & Org Rule Insights table showing timestamp, target ref, PR/commit, actor, ruleset outcomes, bypass badge + justification, expandable JSON evidence drawer, and one-click CSV/JSON compliance export.
- **Exit Criteria:** Full local E2E flow in Docker Compose: create org + repo rulesets (*1 CODEOWNER + 2 maintainers + CI check allowing skipped*), verify merge blocked -> approve + skip conditional check -> merge succeeds -> inspect Rule Insights; verify admin break-glass bypass records justification and fires alert.

---

## 3. Open Decisions to Confirm Before Merging This Plan

1. **Overlapping vs. Distinct Approvers Default:** When a repo has both *"1 CODEOWNER"* and *"2 maintainers"*, should a CODEOWNER who is also a `maintainer` count toward both rules by default (GitHub behavior, with `distinct_from_codeowners: true` opt-in), or default to distinct? *(Recommended: GitHub default `false`, configurable per rule.)*
2. **Stale Approval Dismissal on Identical-Tree Rebase:** Should `preserve_approvals_on_identical_tree` default to `false` (strict compliance: any new `commit_oid` dismisses) with opt-in `true` for fast-moving stacked PR teams? *(Recommended: `false` default, opt-in `true`.)*
3. **Audit Log Hash Chaining:** Should per-repo SHA-256 hash chaining (`prev_event_hash` -> `event_hash`) be enabled by default on `gate.rule_evaluations` in Phase 4? *(Recommended: Yes — negligible write cost, high compliance value.)*
