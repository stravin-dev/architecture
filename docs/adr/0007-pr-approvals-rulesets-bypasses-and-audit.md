# ADR-0007: Composable PR Approval Rulesets, Status Checks, Scoped Bypasses, and Compliance Rule Insights

- **Status:** Proposed (Draft for Review)
- **Date:** 2026-12-05
- **Scope:** Repository and organization rulesets, multi-rule PR approval composition (CODEOWNERS + role-gated approvals), status check conclusion semantics (`SUCCESS` / `SKIPPED` / `NEUTRAL`), scoped bypass actors and break-glass controls, Tier 1 Wasm push-hook parity, and immutable compliance Rule Insights across **Stravin Gate**, **Stravin Review**, **Stravin Auth**, **Stravin Run**, **Stravin Core**, **Stravin Webhooks**, **Stravin Notify**, and **Stravin Web**.

## Context

Stravin currently implements a single flat `gate.branch_policies` record per `(tenant_id, repo_id, branch_pattern)` (`stravin-dev/platform/internal/gate/model.go`). While sufficient for Wave 3 merge-queue bring-up, real engineering organizations and regulated industries (SOC 2, ISO 27001, HIPAA, PCI-DSS, FedRAMP) require GitHub-parity pull request approval and branch governance semantics that a single flat row cannot express:

1. **Composable, Independent Rules:** Teams routinely layer separate rules on the same branch—for example, *requiring 1 CODEOWNER approval* **and** *requiring 2 additional approvals from principals with at least `maintainer` role*—and inherit non-weakening baseline rules from parent organizations ([ADR-0006](0006-nested-orgs-and-team-overlays.md)).
2. **Nuanced Check Semantics:** Conditional CI jobs (path-filtered workflows, `if:` conditions) finish as `SKIPPED` (or `NEUTRAL`). Required status checks must treat `SUCCESS` and (when allowed) `SKIPPED` as passing while blocking on `FAILURE`, `TIMED_OUT`, `CANCELLED`, or missing/pending checks—and must work for **both** direct merges and merge-queue merges.
3. **Scoped Bypasses:** Organizations need controlled break-glass and automation bypasses scoped by org role, repo role, team, user, or app—with explicit `always` vs. `pull_request_only` modes—without letting repo admins weaken org-mandated rulesets.
4. **High-Compliance Auditability:** Auditors require an immutable, queryable record of **every rule encounter**: which rulesets and rules applied, who approved (and with what role / CODEOWNERS group), whether checks passed or were skipped, whether a rule passed, failed, or was bypassed, and who invoked the bypass with what justification.

## Decision

We evolve **Stravin Gate** from single-row `branch_policies` to a **Hierarchical, Additive Ruleset Engine** with **Stravin Review** supplying authoritative PR/CODEOWNERS/approval facts, **Stravin Auth** supplying effective roles and team memberships, **Stravin Run** supplying check conclusions, and **Stravin Core** enforcing push-time parity via compiled Tier 1 Wasm hooks.

```mermaid
flowchart TD
    subgraph Config["Ruleset Hierarchy (Additive / Non-Weakening)"]
        RootOrg["Root Org Rulesets\n(scope: org, depth 0)"]
        SubOrg["Sub-Org Rulesets\n(scope: org, ancestor_ids)"]
        RepoRS["Repository Rulesets\n(scope: repo)"]
    end

    subgraph Facts["Authoritative Fact Providers"]
        Review["Stravin Review\nPRs, Reviews (commit_oid),\nCODEOWNERS, Unresolved Threads,\nLast Pusher, Signatures"]
        Auth["Stravin Auth\nEffective Role per Approver,\nTeam Expansion, Org Ancestors"]
        Run["Stravin Run\nCheck Conclusions\n(SUCCESS, SKIPPED, NEUTRAL, FAILURE)"]
    end

    subgraph Engine["Stravin Gate (Policy & Audit Authority)"]
        Resolver["Target & Ruleset Resolver\n(Active + Evaluate Modes)"]
        Evaluator["Rule Evaluators\nApprovals | CODEOWNERS | Checks |\nSignatures | Linear History | Threads"]
        Bypass["Bypass Evaluator\n(always | pull_request_only | exempt)"]
        Audit["Immutable Rule Insights Log\ngate.rule_evaluations\n(Hash-Chained Append-Only)"]
        WasmComp["Tier 1 Wasm Policy Compiler\n(Push-Time Enforcement)"]
    end

    subgraph Enforcement["Enforcement & Downstream"]
        Core["Stravin Core (stravin-node)\nwazero Pre-Receive Hook\n(fail_mode: closed)"]
        Events["NATS JetStream (STRAVIN_GATE)\ngate.rule.evaluated | gate.rule.bypassed"]
        Hooks["stravin-webhooks (SIEM) &\nstravin-notify (Security Alerts)"]
        UI["stravin-web\nPR Merge Box, Rulesets Settings,\nRule Insights Dashboard"]
    end

    RootOrg --> Resolver
    SubOrg --> Resolver
    RepoRS --> Resolver

    Review --> Evaluator
    Auth --> Evaluator
    Run --> Evaluator
    Auth --> Bypass

    Resolver --> Evaluator --> Bypass --> Audit
    Resolver --> WasmComp --> Core
    Audit --> Events --> Hooks
    Audit --> UI
    Evaluator --> UI
```

---

## 1. Ruleset Hierarchy & Additive Composition

### 1.1 Scopes & Inheritance

Rulesets live in `stravin-gate` (`gate.rulesets`) and attach to one of two scopes:

| Scope | Target Selector | Who Can Create / Edit | Inheritance Behavior |
| :--- | :--- | :--- | :--- |
| **Organization (`scope_type = 'org'`)** | `org_id` (root or sub-org per [ADR-0006](0006-nested-orgs-and-team-overlays.md)) + optional `repo_name_patterns` (`include[]`, `exclude[]`) + `ref_patterns` (`~DEFAULT_BRANCH`, `~ALL`, `refs/heads/*`, `refs/tags/*`) | Principals with `admin` or `owner` role on `org_id` (or an ancestor org) | Applies to all matching repositories in `org_id` and all descendant sub-organizations via `ancestor_ids`. |
| **Repository (`scope_type = 'repo'`)** | `repo_id` + `ref_patterns` (`include[]`, `exclude[]`) | Principals with `admin` or `owner` role on `repo_id` | Applies only to `repo_id`. |

### 1.2 Additive Evaluation Invariant

All matching rulesets across `[root_org, ..., direct_org, repo]` are evaluated **additively**:

- **No Child Weakening:** A sub-org or repository ruleset can only **add** requirements; it can never disable, override, or add bypass actors to an ancestor org ruleset.
- **Deterministic Aggregation:** For a given `(tenant_id, repo_id, target_ref)`, Gate collects every matching ruleset with `enforcement IN ('active', 'evaluate')` and evaluates every rule inside each ruleset independently.
- **Enforcement Modes:**
    - **`active`**: Failing rules block the PR merge, merge-queue enqueue, or Git push unless an authorized bypass applies.
    - **`evaluate`** (Shadow / Dry-Run): Evaluates all rules on every real push/PR/merge and records `EVALUATE_PASS` / `EVALUATE_FAIL` in Rule Insights without blocking the operation. Enables compliance teams to roll out new policies safely.
    - **`disabled`**: Persisted for editing; skipped during evaluation.

---

## 2. Rule Types & Pull Request Approval Composition

Each ruleset contains an ordered list of typed rules (`gate.ruleset_rules`). Multiple rules of the same or different types can coexist in one ruleset or across multiple rulesets.

### 2.1 Approval Rules (`pull_request_approvals`)

Supports expressing independent role-gated and team-gated approval rules—for example, *"2 approvals from `maintainer` or higher"* alongside a separate CODEOWNERS rule:

| Field | Type | Semantics |
| :--- | :--- | :--- |
| `min_approvals` | `int` (`>= 0`) | Minimum distinct eligible approvers required by this rule. |
| `min_role` | `write` \| `maintainer` \| `admin` \| `owner` | Minimum effective repo role (resolved live via `stravin-auth` `GetEffectiveRole`) an approver must hold for their approval to count. Default: `write`. |
| `allowed_team_ids` | `string[]` (optional) | If non-empty, only members of at least one listed team satisfy this rule. |
| `dismiss_stale_reviews_on_push` | `bool` | If `true`, approvals bound to a `commit_oid != head_commit_oid` are invalidated on new pushes. |
| `preserve_approvals_on_identical_tree` | `bool` | Optional relaxation for clean rebases where `new_tree_oid == approved_tree_oid`. Default: `false` (strict). |
| `require_last_push_approval` | `bool` | If `true`, the principal who pushed `head_commit_oid` (`last_pusher_id`) cannot satisfy approval requirements (prevents maintainer self-approval after pushing onto another author's PR). |
| `block_on_changes_requested` | `bool` | If `true`, any active `CHANGES_REQUESTED` review from a principal meeting `min_role` blocks merge until resolved or dismissed. Default: `true`. |
| `distinct_from_codeowners` | `bool` | If `false` (GitHub default), a CODEOWNER who also holds `min_role` counts toward both rules. If `true` (strict separation of duties), this rule requires `min_approvals` **excluding** approvers already consumed to satisfy a `code_owners_review` rule. |

**Universal Invariant (Non-Configurable):** The PR author (`pr.author_id`) can **never** approve their own pull request. Both `stravin-review` (on review submission) and `stravin-gate` (on evaluation) reject author self-approvals.

### 2.2 CODEOWNERS Rule (`code_owners_review`)

| Field | Type | Semantics |
| :--- | :--- | :--- |
| `min_approvals_per_owner_group` | `int` (`>= 1`, default `1`) | Minimum approving members required from **each** distinct owner group matched by the PR diff. |
| `min_role` | `write` \| `maintainer` \| `admin` \| `owner` | Minimum effective repo role required for a code owner's approval to count. Default: `write`. |
| `fail_on_parse_error` | `bool` | If `true` (default), a malformed `CODEOWNERS` file on the target branch fails closed (`CODEOWNERS_PARSE_ERROR`) rather than silently skipping ownership checks. |

**CODEOWNERS Resolution Rules (Owned by `stravin-review`):**

1. **Trusted Source Only:** `CODEOWNERS` is ALWAYS read from `target_branch` tip via Core `GitData.GetBlob`—never from the PR's head branch—using precedence `.stravin/CODEOWNERS` -> `.github/CODEOWNERS` -> `CODEOWNERS` -> `docs/CODEOWNERS`.
2. **Diff Matching:** Matches all changed paths from Core `GitData.GetDiff(base_oid, head_oid)`, including **both** `old_path` and `path` on renames/deletes so moving a protected file cannot evade its owners.
3. **Last-Match-Wins:** Follows standard gitignore-style last-matching-line precedence.
4. **Team Expansion:** Resolves `@org/team-slug` handles via `stravin-auth` into concrete principal IDs and auto-requests matched code owners as PR reviewers on PR open/sync.

### 2.3 Required Status Checks Rule (`required_status_checks`)

Each required check entry binds `(check_name, app_id, allow_skipped, allow_neutral)`:

| Check Conclusion (`stravin-run` / Checks API) | Default Evaluation | Configurable? |
| :--- | :--- | :--- |
| `SUCCESS` / `PASSED` | **PASS** | Always pass |
| `SKIPPED` | **PASS** (when `allow_skipped: true`, default `true`) | Per-check `allow_skipped` flag (set `false` to require execution) |
| `NEUTRAL` | **PASS** (when `allow_neutral: true`, default `true`) | Per-check `allow_neutral` flag |
| `FAILURE` / `FAILED` | **FAIL** | Always fail (bypassable only via ruleset bypass) |
| `TIMED_OUT` / `CANCELLED` / `ACTION_REQUIRED` / `STALE` / `EXTERNAL_INFRA_ERROR` | **FAIL** | Always fail |
| `INFRA_ERROR` (Run-only per [ADR-0002](0002-external-runner-seam-and-oidc-auth.md)) | **RETRY / PENDING** (never PASS) | Triggers Gate non-blame requeue |
| Missing / `QUEUED` / `IN_PROGRESS` | **FAIL (`CHECK_PENDING`)** | Always fail until terminal |

Additional check rule options:

- **`require_branch_up_to_date` (`bool`):** Requires `pr.base_commit_oid == target_branch.head_oid` (or merge-queue speculative verification).
- **Strict `app_id` Binding ([ADR-0002](0002-external-runner-seam-and-oidc-auth.md)):** Every required check is bound to an explicit `app_id` (default `"stravin-run"`) and trusted runner pool; an untrusted app or fork PR pool can never spoof a required check.
- **Direct Merge & Merge Queue Parity:**
    - When `merge_queue` rule is **not** active, `stravin-gate` evaluates required checks against `pr.head_commit_oid` (using `stravin-run`'s check verdicts for that commit/tree) during `POST /v1/policies/evaluate` and `POST /v1/repos/{repo_id}/pulls/{pr_id}/merge`.
    - When `merge_queue` rule **is** active, direct merge is blocked (unless bypassed) and `stravin-gate` validates required checks against the speculative merge commit on the `gate` runner pool.

### 2.4 Additional Governance Rules (Unified Under Rulesets)

To eliminate split-brain between legacy `branch_policies` and rulesets, the existing and standard branch-protection controls are modeled as rules inside the same ruleset schema:

- `require_conversation_resolution` — All non-outdated inline diff comment threads must be resolved.
- `require_signed_commits` — All commits in the PR (or tip commit, configurable) must have `VERIFIED` GPG/SSH signatures via `stravin-auth`.
- `require_linear_history` — Disallows merge commits; enforces fast-forward, squash, or rebase.
- `restrict_merge_methods` — Allowlist of `merge`, `squash`, `rebase`, `fast_forward`.
- `block_force_pushes` & `restrict_deletions` & `restrict_creations` — Enforced synchronously on `git push` by Core Tier 1 Wasm hooks.
- `require_pull_request` — Blocks direct pushes to matching refs unless actor has an `always` or `exempt` bypass (always includes `svc:stravin-gate`).
- `merge_queue` — Enables serialized speculative merge queue (`max_batch_size`, `default_stack_merge_mode`, `allow_tree_oid_reuse`, `timeout_seconds`, `max_infra_retries`).

---

## 3. Scoped Bypasses & Break-Glass Controls

Each ruleset defines an optional `bypass_actors[]` list:

```json
{
  "actor_type": "org_role | repo_role | team | user | app",
  "actor_id": "owner | admin | maintainer | team_01J... | usr_01J... | svc:stravin-gate",
  "bypass_mode": "always | pull_request_only | exempt"
}
```

### 3.1 Bypass Modes

| `bypass_mode` | Direct `git push` to Protected Ref | PR Merge Bypassing Unmet Rules | Audited in Rule Insights? |
| :--- | :--- | :--- | :--- |
| **`exempt`** | Allowed | Allowed without explicit bypass flag | Yes (recorded as `EXEMPT`) |
| **`always`** | Allowed (with optional push option `-o bypass-reason="..."`) | Allowed with explicit `bypass: true` + `bypass_reason` | Yes (`BYPASSED` + real-time event) |
| **`pull_request_only`** | **Blocked** (enforced in Core Wasm hook) | Allowed with explicit `bypass: true` + `bypass_reason` | Yes (`BYPASSED` + real-time event) |

### 3.2 Multi-Ruleset Bypass Semantics

When multiple rulesets apply to a target ref (e.g., an Org Compliance Ruleset + a Repo Team Ruleset):

- Bypass authorization is evaluated **per ruleset**.
- If a PR fails a rule in Ruleset A **and** a rule in Ruleset B, the actor MUST be an authorized bypass actor for **both** Ruleset A and Ruleset B to complete the merge.
- An actor who can bypass a repo ruleset **cannot** bypass an org ruleset unless the org ruleset explicitly lists them in its own `bypass_actors[]`.
- **Mandatory Justification:** Rulesets support `require_bypass_reason: bool` (default `true`). When enabled, any `bypass: true` merge or break-glass push requires a non-empty `bypass_reason` (max 1,000 chars) persisted verbatim in the audit log.

---

## 4. Compliance Auditability & Rule Insights

To meet audit requirements in high-compliance industries (SOC 2 Type II, ISO 27001, HIPAA, PCI-DSS, FedRAMP), `stravin-gate` maintains two immutable, append-only Geo-Ready PostgreSQL tables:

### 4.1 `gate.rule_evaluations` (Every Rule Encounter)

Written synchronously inside the merge / queue-land / push-hook decision path (and asynchronously on dry-run `evaluate` encounters):

| Column | Type | Purpose |
| :--- | :--- | :--- |
| `(tenant_id, id)` | `TEXT` (ULID/UUIDv7) | Geo-Ready composite primary key. |
| `org_id`, `repo_id`, `target_ref` | `TEXT` | Exact repository and ref governed. |
| `event_kind` | `TEXT` | `pr_merge` \| `queue_land` \| `direct_push` \| `pr_dry_run` |
| `pull_request_id`, `pr_number` | `TEXT`, `BIGINT` | Associated PR (empty/0 for direct pushes). |
| `base_commit_oid`, `head_commit_oid`, `merged_commit_oid` | `TEXT` | Exact Git OIDs evaluated and landed. |
| `actor_id` | `TEXT` | Principal who executed the merge or push. |
| `pr_author_id`, `last_pusher_id` | `TEXT` | Author and last-push principal for separation-of-duties verification. |
| `overall_result` | `TEXT` | `PASSED` \| `FAILED` \| `BYPASSED` \| `EVALUATE_FAILED` |
| `bypass_used` | `BOOLEAN` | Whether any rule was bypassed. |
| `bypass_actor_id`, `bypass_actor_type`, `bypass_mode`, `bypass_reason` | `TEXT` | Full bypass attribution and justification. |
| `ruleset_results_json` | `JSONB` | Immutable snapshot of every matched ruleset (`ruleset_id`, `ruleset_name`, `scope`, `policy_version`, `enforcement`) and every rule outcome (`rule_id`, `rule_type`, `result`, `approvers[]`, `checks[]`, `unmet_requirements[]`). |
| `prev_event_hash`, `event_hash` | `TEXT` | Optional per-repo SHA-256 hash chain for tamper-evident audit verification. |
| `trace_id`, `occurred_at` | `TEXT`, `TIMESTAMPTZ` | OTel trace correlation and UTC timestamp. |

### 4.2 `gate.ruleset_audit_log` (Configuration Change Audit)

Records every `CREATE`, `UPDATE`, `DELETE`, and `ENFORCEMENT_CHANGE` on `gate.rulesets` with `(actor_id, before_json, after_json, policy_version, occurred_at)` so auditors can prove rules were not temporarily disabled to sneak a change through.

### 4.3 Real-Time Events & Downstream Integration

- **`STRAVIN_GATE` JetStream:**
    - `stravin.gate.<tenant_id>.<repo_id>.rule.evaluated` — emitted on every terminal merge/push evaluation.
    - `stravin.gate.<tenant_id>.<repo_id>.rule.bypassed` — high-priority event emitted whenever `bypass_used = true`, consumed by:
        - **`stravin-webhooks`**: forwards to external SIEM / compliance pipelines (Splunk, Datadog, Panther).
        - **`stravin-notify`**: sends immediate security/compliance alerts to org owners or configured Slack/Teams channels.

---

## 5. Core Tier 1 Wasm Push-Hook Parity

Direct `git push` to protected refs bypasses `stravin-review` entirely and hits `stravin-core` (`stravin-node`). To guarantee zero policy gap:

1. Whenever an active ruleset changes in `stravin-gate`, Gate compiles a compact, deterministic policy bundle (protected ref globs, `require_pull_request`, `block_force_pushes`, `restrict_deletions`, `require_signed_commits`, `require_linear_history`, and resolved `always` / `exempt` bypass actor IDs + `svc:stravin-gate`) into a Tier 1 Wasm module (or data-driven Wasm template + config).
2. Gate deploys the `.wasm` artifact to `stravin-core` via Core's Admin Wasm Hook API (`ConfigureWasmHook`, `fail_mode: "closed"`), binding repo-level hooks at `T#{tenant_id}#REPO#{repo_id}` and org-level hooks at `T#{tenant_id}#ORG#{org_id}`.
3. When a user with an `always` bypass pushes directly to a protected branch, Core executes the hook, allows the push, and emits `stravin.core.<tenant_id>.<repo_id>.ref.updated` with `actor_id` and push metadata so `stravin-gate` records the `direct_push` bypass in `gate.rule_evaluations` and invalidates any in-flight speculative queue entries.

---

## 6. Compatibility & Migration from `gate.branch_policies`

- Existing `gate.branch_policies` rows are migrated automatically into equivalent repo-scoped `gate.rulesets` (`enforcement = 'active'`) via an idempotent SQL migration.
- Existing `GET/PUT /v1/repos/{repo_id}/policies/{branch_pattern}` endpoints remain as a thin compatibility shim over the default repo ruleset during rollout, then deprecate once `stravin-web` switches exclusively to `/v1/rulesets`.
- Repo Settings UI's currently un-enforced `settings_json.rulesets` field in `stravin-review` (`RepoSettingsPage.tsx`) is replaced by live `stravin-gate` ruleset CRUD APIs so there is a single source of truth.

## Related Documents

- [Roadmap: PR Approvals, Rulesets & Audit Plan of Action](../roadmap/pr-approvals-and-rulesets.md)
- [Review ⟷ Gate Interface](../interfaces/review-gate.md)
- [Core ⟷ Gate Interface](../interfaces/core-gate.md)
- [Run ⟷ Gate Interface](../interfaces/run-gate.md)
- [ADR-0002: External Runner Seam & OIDC Auth](0002-external-runner-seam-and-oidc-auth.md)
- [ADR-0006: Bounded Nested Organizations & Team Overlays](0006-nested-orgs-and-team-overlays.md)
