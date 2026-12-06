# ADR-0007: Composable Rulesets (Branch, Tag & Push), PR Approvals, Scoped Bypasses, and Compliance Rule Insights

- **Status:** Proposed (Draft for Review)
- **Date:** 2026-12-05
- **Scope:** Hierarchical repository, organization, and parent-organization rulesets across three ruleset categories (**Branch**, **Tag**, and **Push**), multi-rule PR approval composition (`CODEOWNERS` + role-gated approvals), status check conclusion semantics (`SUCCESS` / `SKIPPED` / `NEUTRAL`), scoped bypass actors and break-glass controls, Tier 1 Wasm push-hook parity, and immutable compliance Rule Insights across **Stravin Gate**, **Stravin Review**, **Stravin Auth**, **Stravin Run**, **Stravin Core**, **Stravin Webhooks**, **Stravin Notify**, and **Stravin Web**.

## Context

Stravin currently implements a single flat `gate.branch_policies` record per `(tenant_id, repo_id, branch_pattern)` (`stravin-dev/platform/internal/gate/model.go`). While sufficient for Wave 3 merge-queue bring-up, enterprise engineering organizations and regulated industries (SOC 2, ISO 27001, HIPAA, PCI-DSS, FedRAMP) require layered repository and organization governance that a single flat row cannot express:

1. **Multi-Level Scoping (Repo, Org & Parent Orgs):** Governance must be definable at a **repository**, its **direct organization**, or any **ancestor/parent organization** in Stravin's bounded org hierarchy ([ADR-0006](0006-nested-orgs-and-team-overlays.md)), with org-level rulesets targeting all repos, explicit repos, repo-name globs, or repository custom properties.
2. **Distinct Ruleset Categories:** Governance spans three different enforcement surfaces—**Branch Rulesets** (ref lifecycle, PR approvals, checks, history/metadata patterns), **Tag Rulesets** (release tag immutability and naming), and **Push Rulesets** (repository-wide file path, extension, path-length, and file-size guards enforced at `git push` time).
3. **Composable, Independent Approval Rules:** Teams routinely layer separate rules on the same branch—for example, *requiring 1 `CODEOWNERS` approval* **and** *requiring 2 additional approvals from principals with at least `maintainer` role*—and inherit non-weakening baseline rules from parent organizations.
4. **Nuanced Check Semantics:** Conditional CI jobs (path-filtered workflows, `if:` conditions) finish as `SKIPPED` (or `NEUTRAL`). Required status checks must treat `SUCCESS` and (when allowed) `SKIPPED` as passing while blocking on `FAILURE`, `TIMED_OUT`, `CANCELLED`, or missing/pending checks—and must work for **both** direct merges and merge-queue merges.
5. **Scoped Bypasses:** Organizations need controlled break-glass and automation bypasses scoped by org role, repo role, team, user, or app—with explicit `always` vs. `pull_request_only` modes—without letting repository or child-org admins weaken parent-org rulesets.
6. **High-Compliance Auditability:** Auditors require an immutable, queryable record of **every rule encounter**: which rulesets and rules applied, who approved (and with what role / `CODEOWNERS` group), whether checks passed or were skipped, whether a rule passed, failed, or was bypassed, and who invoked the bypass with what justification.

## Decision

We evolve **Stravin Gate** from single-row `branch_policies` to a **Hierarchical, Additive Ruleset Engine** supporting **Branch**, **Tag**, and **Push** rulesets across **Repository**, **Organization**, and **Parent Organization** scopes. **Stravin Review** supplies authoritative PR/`CODEOWNERS`/approval facts, **Stravin Auth** supplies effective roles, team memberships, and org ancestry, **Stravin Run** supplies check conclusions, and **Stravin Core** enforces push-time rules (Branch push guards, Tag guards, and Push rulesets) via compiled Tier 1 Wasm hooks.

```mermaid
flowchart TD
    subgraph Hierarchy["Ruleset Scoping Hierarchy (Additive / Non-Weakening)"]
        RootOrg["Root Org Rulesets\n(scope: org, depth 0)"]
        ParentOrg["Parent / Sub-Org Rulesets\n(scope: org, ancestor_ids)"]
        RepoRS["Repository Rulesets\n(scope: repo)"]
    end

    subgraph Categories["Ruleset Categories"]
        BranchCat["Branch Rulesets\n(Refs, PR Approvals, Checks,\nWorkflows, History & Patterns)"]
        TagCat["Tag Rulesets\n(Tag Lifecycle, Signatures,\nTag Name Patterns)"]
        PushCat["Push Rulesets\n(Global File Path, Extension,\nPath Length, Max File Size)"]
    end

    subgraph Facts["Authoritative Fact Providers"]
        Review["Stravin Review\nPRs, Reviews (commit_oid),\nCODEOWNERS, Unresolved Threads,\nLast Pusher, Signatures"]
        Auth["Stravin Auth\nEffective Role per Approver,\nTeam Expansion, Org Ancestors"]
        Run["Stravin Run\nCheck Conclusions\n(SUCCESS, SKIPPED, NEUTRAL, FAILURE)"]
    end

    subgraph Engine["Stravin Gate (Policy & Audit Authority)"]
        Resolver["Scope & Target Resolver\n(Active + Evaluate Modes)"]
        Evaluator["Rule Evaluators\nApprovals | CODEOWNERS | Checks |\nSignatures | Linear History | Patterns"]
        Bypass["Bypass Evaluator\n(always | pull_request_only | exempt)"]
        Audit["Immutable Rule Insights Log\ngate.rule_evaluations\n(Hash-Chained Append-Only)"]
        WasmComp["Tier 1 Wasm Policy Compiler\n(Branch Push + Tag + Push Rules)"]
    end

    subgraph Enforcement["Enforcement & Downstream"]
        Core["Stravin Core (stravin-node)\nwazero Pre-Receive Hook\n(fail_mode: closed)"]
        Events["NATS JetStream (STRAVIN_GATE)\ngate.rule.evaluated | gate.rule.bypassed"]
        Hooks["stravin-webhooks (SIEM) &\nstravin-notify (Security Alerts)"]
        UI["stravin-web\nPR Merge Box, Org/Repo Rulesets,\nRule Insights Dashboard"]
    end

    RootOrg --> Resolver
    ParentOrg --> Resolver
    RepoRS --> Resolver

    Resolver --> BranchCat
    Resolver --> TagCat
    Resolver --> PushCat

    Review --> Evaluator
    Auth --> Evaluator
    Run --> Evaluator
    Auth --> Bypass

    BranchCat --> Evaluator
    Evaluator --> Bypass --> Audit
    BranchCat --> WasmComp
    TagCat --> WasmComp
    PushCat --> WasmComp
    WasmComp --> Core
    Audit --> Events --> Hooks
    Audit --> UI
    Evaluator --> UI
```

---

## 1. Hierarchical Scoping (Repository, Organization & Parent Organizations)

### 1.1 Scopes & Inheritance

Rulesets live in `stravin-gate` (`gate.rulesets`) and attach at any level of Stravin's bounded hierarchy ([ADR-0006](0006-nested-orgs-and-team-overlays.md)):

| Scope | Owning Entity | Repository Selector | Ref Selector | Who Can Create / Edit |
| :--- | :--- | :--- | :--- | :--- |
| **Root Organization (`scope_type = 'org'`, `depth = 0`)** | Root `org_id` | `~ALL`, explicit `repo_ids`, repo-name `include`/`exclude` `fnmatch` patterns, or repository custom properties (e.g., `tier=production`, `compliance=pci`) | Per category (`Branch`: ref patterns; `Tag`: tag patterns; `Push`: all refs globally) | `admin` or `owner` on root org |
| **Parent / Sub-Organization (`scope_type = 'org'`, `depth = 1..max_depth`)** | Sub-org `org_id` | Same repository selectors, bounded strictly to repositories inside `org_id` and its descendant sub-orgs | Per category | `admin` or `owner` on `org_id` or any ancestor org |
| **Repository (`scope_type = 'repo'`)** | `repo_id` | Implicitly `repo_id` only | Per category | `admin` or `owner` on `repo_id` (including inherited org `admin`/`owner`) |

### 1.2 Additive Evaluation Invariant

For a given `(tenant_id, repo_id, target_ref)` (or all refs for Push rulesets), Gate resolves the repository's materialized organization ancestry `[root_org, parent_orgs..., direct_org]` from `stravin-auth` (`ancestor_ids || org_id`) and collects **every** matching ruleset across `[root_org, parent_orgs..., direct_org, repo]`:

- **No Child Weakening:** A sub-organization or repository ruleset can only **add** or **tighten** requirements; it can never disable, override, or add bypass actors to an ancestor organization's ruleset.
- **Deterministic Aggregation:** Every matching ruleset with `enforcement IN ('active', 'evaluate')` is evaluated independently, and every rule within each ruleset is reported in the evaluation result and audit record.
- **Enforcement Modes:**
    - **`active`**: Failing rules block the PR merge, merge-queue enqueue, or Git push unless an authorized bypass applies.
    - **`evaluate`** (Shadow / Dry-Run): Evaluates all rules on every real push/PR/merge and records `EVALUATE_PASS` / `EVALUATE_FAIL` in Rule Insights without blocking. Allows compliance teams to validate new policies before enforcement.
    - **`disabled`**: Stored for drafting; skipped during evaluation.

---

## 2. Ruleset Categories & Rule Catalog

Every ruleset belongs to exactly one category (`target_category: 'branch' | 'tag' | 'push'`).

### 2.1 Category A: Branch Rulesets (`target_category = 'branch'`)

Target branches via `include`/`exclude` selectors (`~DEFAULT_BRANCH`, `~ALL`, exact `refs/heads/main`, or `fnmatch` globs such as `refs/heads/release/*`).

#### A1. Branch Ref Lifecycle Rules *(Enforced in Core Tier 1 Wasm)*

| Rule Type | Semantics |
| :--- | :--- |
| `creation` | Restrict who can create branches matching target patterns. |
| `update` | Restrict who can push updates directly to matching branches (optional `update_allows_fetch_and_merge`). |
| `deletion` | Block deletion of matching branches. |
| `non_fast_forward` | Block force pushes (history rewrites) on matching branches. |

#### A2. Pull Request & Approval Rules *(Enforced in Gate + Review)*

Multiple independent approval rules can coexist inside a single ruleset or across layered org/repo rulesets—for example, *1 `CODEOWNERS` approval* plus *2 approvals from `maintainer` or higher*:

- **`pull_request_approvals`:**
    - `min_approvals` (`int >= 0`): Minimum distinct eligible approvers required by this rule.
    - `min_role` (`write` | `maintainer` | `admin` | `owner`, default `write`): Minimum effective repo role (resolved live via `stravin-auth` `GetEffectiveRole`) an approver must hold for their approval to count.
    - `allowed_team_ids` (`string[]`, optional): Restricts eligible approvers for this rule to members of listed teams.
    - `dismiss_stale_reviews_on_push` (`bool`): Invalidates approvals bound to `commit_oid != head_commit_oid` on new pushes.
    - `preserve_approvals_on_identical_tree` (`bool`, default `false`): Optional relaxation for clean rebases where `new_tree_oid == approved_tree_oid`.
    - `require_last_push_approval` (`bool`): Prevents the principal who pushed `head_commit_oid` (`last_pusher_id`) from satisfying approval requirements (prevents a maintainer from pushing a commit onto someone else's PR and self-approving).
    - `block_on_changes_requested` (`bool`, default `true`): Any active `CHANGES_REQUESTED` review from an eligible reviewer blocks merge until superseded or dismissed.
    - `restrict_review_dismissals` (`allowed_roles[]`, `allowed_team_ids[]`, `allowed_user_ids[]`): Restricts who may manually dismiss reviews.
    - `distinct_from_codeowners` (`bool`, default `false`): When `false`, a code owner who also holds `min_role` counts toward both rules; when `true` (strict separation of duties), this rule requires `min_approvals` **excluding** approvers consumed by a `code_owners_review` rule.
- **`code_owners_review`:**
    - `min_approvals_per_owner_group` (`int >= 1`, default `1`): Minimum approving members required from **each** distinct owner group matched by the PR diff.
    - `min_role` (`write` | `maintainer` | `admin` | `owner`, default `write`): Minimum effective repo role for a code owner's approval to count.
    - `fail_on_parse_error` (`bool`, default `true`): Malformed `CODEOWNERS` on the target branch fails closed (`CODEOWNERS_PARSE_ERROR`).
    - **Trusted Resolution (`stravin-review`):** Reads `CODEOWNERS` exclusively from `target_branch` tip via Core `GitData.GetBlob` using precedence `.stravin/CODEOWNERS` -> `CODEOWNERS` -> `docs/CODEOWNERS` (never from the untrusted PR head branch). Matches all changed paths from `GitData.GetDiff` (both `old_path` and `path` on renames/deletes) using last-match-wins `fnmatch`/gitignore semantics, expands `@org/team-slug` via `stravin-auth`, and auto-requests matched owners on PR open/sync.
- **`require_conversation_resolution`:** All non-outdated inline diff threads must be resolved before merge.
- **`allowed_merge_methods`:** Allowlist of `merge`, `squash`, `rebase`, `fast_forward`.
- **Universal Non-Configurable Invariant:** The PR author (`pr.author_id`) can **never** approve their own pull request (enforced in both `stravin-review` and `stravin-gate`).

#### A3. Status Checks, Workflows, Security & Merge Queue Rules *(Enforced in Gate + Run)*

- **`required_status_checks`:** Binds each required check to `(check_name, app_id, allow_skipped, allow_neutral)` plus `require_branch_up_to_date`:

| Check Conclusion (`stravin-run` / Checks API) | Default Evaluation | Configurable? |
| :--- | :--- | :--- |
| `SUCCESS` / `PASSED` | **PASS** | Always pass |
| `SKIPPED` | **PASS** (when `allow_skipped: true`, default `true`) | Per-check `allow_skipped` flag (set `false` to require execution) |
| `NEUTRAL` | **PASS** (when `allow_neutral: true`, default `true`) | Per-check `allow_neutral` flag |
| `FAILURE` / `FAILED` | **FAIL** | Always fail (bypassable only via ruleset bypass) |
| `TIMED_OUT` / `CANCELLED` / `ACTION_REQUIRED` / `STALE` / `EXTERNAL_INFRA_ERROR` | **FAIL** | Always fail |
| `INFRA_ERROR` (Run-only per [ADR-0002](0002-external-runner-seam-and-oidc-auth.md)) | **RETRY / PENDING** (never PASS) | Triggers Gate non-blame requeue |
| Missing / `QUEUED` / `IN_PROGRESS` | **FAIL (`CHECK_PENDING`)** | Always fail until terminal |

    - **Strict `app_id` Binding ([ADR-0002](0002-external-runner-seam-and-oidc-auth.md)):** Every required check binds to an explicit `app_id` (default `"stravin-run"`) and trusted runner pool so untrusted apps or fork PR pools cannot spoof required checks.
    - **Direct Merge & Merge Queue Parity:** When `merge_queue` is not active, Gate evaluates required checks against `pr.head_commit_oid` during direct merge. When `merge_queue` is active, direct merge is blocked (unless bypassed) and Gate validates checks against the speculative merge commit on the `gate` runner pool.
- **`required_workflows`:** Mandates that specific centralized/reusable `stravin-run` workflows (pinned by repo + path + ref/SHA per [ADR-0005](0005-workflow-execution-and-runner-runtime.md)) run and pass before merge—ideal for org-wide compliance/security pipelines.
- **`required_deployments`:** Requires specified deployment environments (e.g., `staging`) to succeed before merge.
- **`code_scanning`:** Blocks merge when code-scanning alerts introduced by the PR exceed configured severity thresholds (`critical` / `high` / `medium`).
- **`merge_queue`:** Enables serialized speculative merge queue (`max_batch_size`, `default_stack_merge_mode`, `allow_tree_oid_reuse`, `timeout_seconds`, `max_infra_retries`).

#### A4. Commit History, Integrity & Metadata Pattern Rules *(Enforced in Core Tier 1 Wasm + Gate)*

| Rule Type | Semantics |
| :--- | :--- |
| `required_linear_history` | Disallows merge commits; enforces fast-forward, squash, or rebase. |
| `required_signatures` | Requires `VERIFIED` GPG/SSH commit signatures (all commits or tip commit, configurable) via `stravin-auth`. |
| `required_signoff` | Requires `Signed-off-by:` DCO commit trailer. |
| `commit_message_pattern` | Regex / `starts_with` / `ends_with` / `contains` (with optional `negate`) on commit messages. |
| `commit_author_email_pattern` | Pattern/domain restriction on commit author email. |
| `committer_email_pattern` | Pattern/domain restriction on committer email. |
| `branch_name_pattern` | Pattern restriction on branch names. |

---

### 2.2 Category B: Tag Rulesets (`target_category = 'tag'`)

Target Git tags via `include`/`exclude` selectors (`~ALL`, exact `refs/tags/v1.0.0`, or `fnmatch` globs such as `refs/tags/v*`). Enforced synchronously in `stravin-core` Tier 1 Wasm hooks and audited in `stravin-gate`:

| Rule Type | Semantics |
| :--- | :--- |
| `creation` | Restrict who can create matching tags. |
| `update` | Restrict updating/moving existing tags. |
| `deletion` | Block deletion of matching tags (release immutability). |
| `non_fast_forward` | Block force-updating tags. |
| `required_signatures` | Require verified cryptographic tag/commit signatures on release tags. |
| `tag_name_pattern` | Enforce naming conventions (e.g., SemVer `^v[0-9]+\.[0-9]+\.[0-9]+`). |

---

### 2.3 Category C: Push Rulesets (`target_category = 'push'`)

Apply globally across **all refs** of targeted repositories (and their fork networks) with **no** ref-pattern selector. Enforced synchronously at `git push` time inside `stravin-core` (`stravin-node` Tier 1 `wazero` Wasm pre-receive hook, `fail_mode: closed`) before objects commit to S3/DynamoDB:

| Rule Type | Semantics |
| :--- | :--- |
| `file_path_restriction` | Block commits adding/modifying restricted file or folder paths (`fnmatch` syntax, with optional allowed exceptions). |
| `max_file_path_length` | Block pushes containing file paths longer than `max_path_length` characters. |
| `file_extension_restriction` | Block pushes containing forbidden file extensions (e.g., `.exe`, `.pem`, `.key`, `.p12`, with optional exceptions). |
| `max_file_size` | Block pushes containing any blob exceeding `max_file_size_bytes` (e.g., 5 MiB / 50 MiB). |

---

## 3. Granular Per-Rule Bypasses & Bulk-Bypass Usability

Bypass authority is enforced **per rule** (`gate.ruleset_rules`), never blindly across an entire ruleset. Granting a team permission to bypass `pull_request_approvals` never grants them permission to bypass `deletion` (deleting `main`), `non_fast_forward` (force-pushing), or `required_signatures`.

### 3.1 Bypass Actor Entry

```json
{
  "actor_type": "org_role | repo_role | team | user | app",
  "actor_id": "owner | admin | maintainer | team_01J... | usr_01J... | svc:stravin-gate",
  "bypass_mode": "always | pull_request_only | exempt"
}
```

### 3.2 Bypass Modes

| `bypass_mode` | Direct `git push` / Ref Action | PR Merge Bypassing Unmet Rule | Audited in Rule Insights? |
| :--- | :--- | :--- | :--- |
| **`exempt`** | Allowed for this rule | Allowed without explicit bypass flag | Yes (recorded as `EXEMPT`) |
| **`always`** | Allowed for this rule (optional `-o bypass-reason="..."`) | Allowed with explicit `bypass_rule_ids[]` + `bypass_reason` | Yes (`BYPASSED` + real-time event) |
| **`pull_request_only`** | **Blocked** (enforced in Core Wasm hook) | Allowed with explicit `bypass_rule_ids[]` + `bypass_reason` | Yes (`BYPASSED` + real-time event) |

### 3.3 Per-Rule Ownership + Ruleset Bulk Default (Usability at Scale)

To keep administration ergonomic when a ruleset contains many rules while preserving strict per-rule isolation:

- **Per-Rule `bypass_policy` (`inherit` | `override` | `none`):**
    - **`override` (Explicit per-rule list):** The rule uses its own `bypass_actors[]` list (e.g., `pull_request_approvals` allows `@acme/release-eng` in `pull_request_only` mode, while `deletion` allows **only** `org_role:owner` or `none`).
    - **`none` (Non-bypassable):** Explicitly blocks all bypasses for this rule (except `svc:stravin-gate` where required for merge execution), even if the ruleset defines a bulk default.
    - **`inherit` (Opt-in to ruleset default):** Inherits the ruleset's `default_bypass_actors[]` template so admins do not have to re-enter the same actors on 10 rules.
- **Explicit "Apply to All Rules" Action (With Visibility):** In the ruleset editor, an admin can apply a bypass actor to all rules in a ruleset via an explicit confirmation dialog listing every affected rule (and explicitly warning if high-risk rules like `deletion` or `non_fast_forward` are included, allowing them to stay pinned to `override`/`none`).

### 3.4 Multi-Rule & Hierarchy Bypass Evaluation

- **Per-Rule Intersection:** If an operation fails rules `{R1, R2, R3}` across one or more rulesets, the actor MUST be authorized to bypass **every** failing rule individually. If even one failing rule is `none` or excludes the actor, the operation is blocked.
- **No Privilege Escalation Across Scopes:** A repository `admin` (or child-org `admin`) cannot bypass a rule in a parent-org ruleset unless that specific parent-org rule authorizes them, and cannot edit that parent-org ruleset.
- **Explicit Runtime Acknowledgment ("Bypass All Failing Rules with Knowledge"):**
    - On PR merge, the API accepts `bypass_rule_ids[]` (explicit list of failing rule IDs) or `bypass_all_failing: true` **paired with** the exact `evaluated_policy_digest` (and `acknowledged_rule_ids[]`) so a concurrent policy change or newly failing rule can never be bypassed accidentally.
    - In the UI, the Bypass Modal displays **every failing rule by name and owning ruleset**; when multiple rules fail and the actor can bypass all of them, a single **"Bypass all N failing rules"** confirmation is available only after displaying the full itemized list and collecting `bypass_reason`.
- **Mandatory Justification:** Rulesets support `require_bypass_reason: bool` (default `true`). Any `BYPASSED` merge or break-glass push requires a non-empty `bypass_reason` (max 1,000 chars) persisted verbatim alongside the exact `bypassed_rule_ids[]`.

---

## 4. Compliance Auditability & Rule Insights

To satisfy audit controls in high-compliance industries (SOC 2 Type II, ISO 27001, HIPAA, PCI-DSS, FedRAMP), `stravin-gate` maintains two immutable, append-only Geo-Ready PostgreSQL tables:

### 4.1 `gate.rule_evaluations` (Every Rule Encounter)

Written synchronously inside the merge / queue-land / push-hook decision path (and on `evaluate`-mode encounters):

| Column | Type | Purpose |
| :--- | :--- | :--- |
| `(tenant_id, id)` | `TEXT` (ULID/UUIDv7) | Geo-Ready composite primary key. |
| `org_id`, `repo_id`, `target_category`, `target_ref` | `TEXT` | Exact repository, ruleset category (`branch`/`tag`/`push`), and ref governed. |
| `event_kind` | `TEXT` | `pr_merge` \| `queue_land` \| `direct_push` \| `tag_push` \| `pr_dry_run` |
| `pull_request_id`, `pr_number` | `TEXT`, `BIGINT` | Associated PR (empty/0 for direct/tag pushes). |
| `base_commit_oid`, `head_commit_oid`, `merged_commit_oid` | `TEXT` | Exact Git OIDs evaluated and landed. |
| `actor_id` | `TEXT` | Principal who executed the merge or push. |
| `pr_author_id`, `last_pusher_id` | `TEXT` | Author and last-push principal for separation-of-duties verification. |
| `overall_result` | `TEXT` | `PASSED` \| `FAILED` \| `BYPASSED` \| `EVALUATE_FAILED` |
| `bypass_used` | `BOOLEAN` | Whether any rule was bypassed. |
| `bypass_actor_id`, `bypass_actor_type`, `bypass_mode`, `bypass_reason` | `TEXT` | Full bypass attribution and justification. |
| `ruleset_results_json` | `JSONB` | Immutable snapshot of every matched ruleset (`ruleset_id`, `ruleset_name`, `scope_type`, `scope_id`, `target_category`, `policy_version`, `enforcement`) and every rule outcome (`rule_id`, `rule_type`, `result`, `approvers[]`, `checks[]`, `unmet_requirements[]`). |
| `prev_event_hash`, `event_hash` | `TEXT` | Per-repo SHA-256 hash chain for tamper-evident audit verification. |
| `trace_id`, `occurred_at` | `TEXT`, `TIMESTAMPTZ` | OTel trace correlation and UTC timestamp. |

### 4.2 `gate.ruleset_audit_log` (Configuration Change Audit)

Records every `CREATE`, `UPDATE`, `DELETE`, and `ENFORCEMENT_CHANGE` on `gate.rulesets` with `(actor_id, scope_type, scope_id, before_json, after_json, policy_version, occurred_at)` so auditors can prove rules were not temporarily disabled to bypass controls.

### 4.3 Real-Time Events & Downstream Integration

- **`STRAVIN_GATE` JetStream:**
    - `stravin.gate.<tenant_id>.<repo_id>.rule.evaluated` — emitted on every terminal merge/push evaluation.
    - `stravin.gate.<tenant_id>.<repo_id>.rule.bypassed` — high-priority event emitted whenever `bypass_used = true`, consumed by:
        - **`stravin-webhooks`**: forwards to external SIEM / compliance pipelines (Splunk, Datadog, Panther).
        - **`stravin-notify`**: sends immediate security/compliance alerts to org owners or configured Slack/Teams channels.

---

## 5. Core Tier 1 Wasm Push-Hook Parity

Direct `git push` (branches, tags, and push rulesets) hits `stravin-core` (`stravin-node`) directly without passing through `stravin-review`. To guarantee zero policy gap:

1. Whenever an active Branch, Tag, or Push ruleset changes in `stravin-gate`, Gate compiles a compact, deterministic policy bundle targeting Core's `"stravin"` `HookHostABI` v2 (`diff_tree_v2`, `list_new_commits_v2`, `read_blob_chunk_v2`, `get_push_context`, `set_verdict`) into a Tier 1 Wasm module.
2. Gate deploys the `.wasm` artifact to `stravin-core` via Core's Admin Wasm Hook API (`ConfigureWasmHook`, `fail_mode: "closed"`), binding repo-level hooks at `T#{tenant_id}#REPO#{repo_id}` and org/parent-org hooks at `T#{tenant_id}#ORG#{org_id}`.
3. When a principal with an `always` bypass pushes directly, Core allows the push and emits `stravin.core.<tenant_id>.<repo_id>.ref.updated` with `actor_id` and push options (`-o bypass-reason=...`) so `stravin-gate` records the `direct_push` / `tag_push` bypass in `gate.rule_evaluations` and invalidates stale speculative queue entries.

---

## 6. Compatibility & Migration from `gate.branch_policies`

- Existing `gate.branch_policies` rows migrate automatically into equivalent repo-scoped Branch rulesets (`target_category = 'branch'`, `enforcement = 'active'`) via an idempotent SQL migration.
- Existing `GET/PUT /v1/repos/{repo_id}/policies/{branch_pattern}` endpoints remain as a thin compatibility shim over the default repo Branch ruleset during rollout, then deprecate once `stravin-web` switches exclusively to `/v1/rulesets`.
- Repo Settings UI's currently un-enforced `settings_json.rulesets` field in `stravin-review` (`RepoSettingsPage.tsx`) is replaced by live `stravin-gate` ruleset CRUD APIs so there is a single source of truth.

## Related Documents

- [Roadmap: PR Approvals, Rulesets & Audit Plan of Action](../roadmap/pr-approvals-and-rulesets.md)
- [UI Design & Mockups: Rulesets, PR Approvals & Rule Insights](../ui/rulesets-and-approvals.md)
- [Review ⟷ Gate Interface](../interfaces/review-gate.md)
- [Core ⟷ Gate Interface](../interfaces/core-gate.md)
- [Run ⟷ Gate Interface](../interfaces/run-gate.md)
- [ADR-0002: External Runner Seam & OIDC Auth](0002-external-runner-seam-and-oidc-auth.md)
- [ADR-0006: Bounded Nested Organizations & Team Overlays](0006-nested-orgs-and-team-overlays.md)
