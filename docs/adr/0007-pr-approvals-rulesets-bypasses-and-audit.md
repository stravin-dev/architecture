# ADR-0007: Composable Rulesets (Branch, Tag & Push), PR Approvals, Scoped Bypasses, and Compliance Rule Insights

- **Status:** Proposed (Draft for Review, Revision 2 — addresses the Opus 5.5 and Carbon Medium design reviews on `stravin-dev/architecture#36`)
- **Date:** 2026-12-05
- **Scope:** Hierarchical repository, organization, and parent-organization rulesets across three ruleset categories (**Branch**, **Tag**, and **Push**), multi-rule PR approval composition (`CODEOWNERS` + role-gated approvals), agent and bot separation of duties, status check conclusion semantics (`SUCCESS` / `SKIPPED` / `NEUTRAL`) with trusted check provenance, scoped bypass actors and break-glass controls, enforcement on **every** Core ref-write path, Gate as the single protected-ref merge executor, and tamper-evident, externally anchored compliance Rule Insights across **Stravin Gate**, **Stravin Review**, **Stravin Auth**, **Stravin Run**, **Stravin Core**, **Stravin Webhooks**, **Stravin Notify**, and **Stravin Web**.

## Context

Stravin currently implements a single flat `gate.branch_policies` record per `(tenant_id, repo_id, branch_pattern)` (`stravin-dev/platform/internal/gate/model.go`). While sufficient for Wave 3 merge-queue bring-up, enterprise engineering organizations and regulated industries (SOC 2, ISO 27001, HIPAA, PCI-DSS, FedRAMP) require layered repository and organization governance that a single flat row cannot express:

1. **Multi-Level Scoping (Repo, Org & Parent Orgs):** Governance must be definable at a **repository**, its **direct organization**, or any **ancestor/parent organization** in Stravin's bounded org hierarchy ([ADR-0006](0006-nested-orgs-and-team-overlays.md)), with org-level rulesets targeting all repos, explicit repos, repo-path globs, or governed repository custom properties.
2. **Distinct Ruleset Categories:** Governance spans three enforcement surfaces—**Branch Rulesets** (ref lifecycle, PR approvals, checks, history/metadata patterns), **Tag Rulesets** (release tag immutability and naming), and **Push Rulesets** (repository-wide file path, extension, path-length, and file-size guards on content entering the repository).
3. **Composable, Independent Approval Rules:** Teams layer separate rules on the same branch—for example, *1 `CODEOWNERS` approval* **and** *2 additional approvals from principals with at least `maintainer` role*—and inherit non-weakening baseline rules from parent organizations.
4. **Nuanced Check Semantics:** Conditional CI jobs finish as `SKIPPED` (or `NEUTRAL`). Required status checks must treat `SUCCESS` and (when allowed) `SKIPPED` as passing while blocking on `FAILURE`, `TIMED_OUT`, `CANCELLED`, or missing/pending checks, for **both** direct merges and merge-queue merges, and only from **trusted** workflow provenance.
5. **Humans, Agents & Bots:** Stravin's positioning is developer **and** agent workflows. Approval and bypass rules must distinguish human, agent, app, and service principals and must stop a human from approving their own agent's work.
6. **Scoped Bypasses:** Organizations need controlled break-glass and automation bypasses scoped by org role, repo role, team, user, or app—with explicit `always` vs. `pull_request_only` modes—without letting repository or child-org admins weaken or escape parent-org rulesets.
7. **High-Compliance Auditability:** Auditors require an immutable, queryable, externally verifiable record of every **terminal** rule decision (merges, queue lands, accepted and rejected pushes, bypasses, exemptions) and every **policy-relevant configuration change**.

## Decision

We evolve **Stravin Gate** from single-row `branch_policies` to a **Hierarchical, Additive Ruleset Engine** supporting **Branch**, **Tag**, and **Push** rulesets across **Repository**, **Organization**, and **Parent Organization** scopes, and we make four structural commitments that the rest of this ADR depends on:

1. **Every ref write is enforced (§0).** Stravin Core runs the ruleset hook chain on **every** ref transition—`git-receive-pack`, `GitData.MergeRefs`, `GitData.DeleteRef`, `GitData.CreateCommitAndUpdateRef`, and `GateOps.AtomicRefCAS`—not only on `git push`.
2. **Gate is the single protected-ref merge executor (§0.2).** Direct merges and queue merges both run inside one Gate decide-and-land activity. Core accepts a PR-style write to a ruleset-protected ref only with a short-lived, single-use **Gate Merge Token** pinned to the exact Git state Gate evaluated. Evaluate-then-merge can no longer race.
3. **Core receives verified principal claims (§5).** `stravin-edge` / `stravin-node` inject verified identity claims (`actor_kind`, per-scope org roles, repo role, team IDs, `on_behalf_of`, push options, Gate authorization) into `PushContext` v3, so compiled policy bundles reference roles and teams **symbolically** and never need recompiling on role changes.
4. **Audit is complete, honest, and externally anchored (§4).** Rejected pushes reach Gate through a durable Core `hook.verdict` outbox; terminal decisions and configuration mutations are hash-chained; chain heads are checkpointed to write-once storage outside Gate's Postgres; bypass ships only after this audit path and Core enforcement are live (roadmap ordering).

**Stravin Review** supplies authoritative PR/`CODEOWNERS`/approval/initiator facts, **Stravin Auth** supplies per-scope effective roles, team memberships, org ancestry, and signing keys, **Stravin Run** supplies check conclusions with workflow provenance, and **Stravin Core** enforces push-time and ref-write rules.

```mermaid
flowchart TD
    subgraph Hierarchy["Ruleset Scoping Hierarchy (Additive / Non-Weakening)"]
        RootOrg["Root Org Rulesets\n(scope: org, depth 0)"]
        ParentOrg["Parent / Sub-Org Rulesets\n(scope: org, ancestor_ids)"]
        RepoRS["Repository Rulesets\n(scope: repo)"]
    end

    subgraph Facts["Authoritative Fact Providers"]
        Review["Stravin Review\nPRs, Reviews (commit_oid),\nCODEOWNERS, Threads,\nAuthor / Initiator / Last Pusher"]
        Auth["Stravin Auth\nPer-Scope Org Roles, Repo Role,\nTeams, actor_kind, Signing Keys"]
        Run["Stravin Run\nCheck Conclusions +\nWorkflow Provenance"]
    end

    subgraph Engine["Stravin Gate (Policy, Merge Executor & Audit Authority)"]
        Resolver["Scope & Target Resolver\n(Active + Evaluate Modes)"]
        Evaluator["Rule Evaluators + Composition"]
        Bypass["Per-Rule Bypass Evaluator"]
        Executor["Single Merge Executor\n(decide + mint Merge Token + land)"]
        Audit["Rule Insights\n(hash-chained terminal decisions)"]
        Compiler["Scope Policy Bundle Compiler"]
    end

    subgraph CoreBox["Stravin Core"]
        Edge["stravin-edge / GitData interceptor\n(verified principal claims)"]
        Hook["Ancestor Hook Chain\n(all ref-write paths, fail closed)"]
        Outbox["DynamoDB HV# verdict items\n-> stravin-relay -> hook.verdict"]
    end

    subgraph Down["Downstream"]
        Anchor["Write-Once Checkpoints\n(S3 Object Lock + SIEM)"]
        Events["STRAVIN_GATE events\nrule.bypassed | ruleset.enforcement_downgraded"]
        UI["stravin-web\nRulesets, Merge Box, Rule Insights"]
    end

    RootOrg --> Resolver
    ParentOrg --> Resolver
    RepoRS --> Resolver
    Review --> Evaluator
    Auth --> Evaluator
    Run --> Evaluator
    Resolver --> Evaluator --> Bypass --> Executor
    Executor -->|"AtomicRefCAS + Merge Token"| Hook
    Resolver --> Compiler --> Hook
    Edge --> Hook --> Outbox --> Audit
    Executor --> Audit
    Audit --> Anchor
    Audit --> Events
    Audit --> UI
    Evaluator --> UI
```

---

## 0. Enforcement Points & Ref-Write Paths

### 0.1 Every Ref-Write Path Runs the Hook Chain

Rulesets only mean something if no write path skips them. Core enforces the compiled ancestor hook chain (§5.2) on every ref transition with a synthesized `PushContext` v3 whose `operation` field names the path:

| Ref-Write Path | Typical Caller | `PushContext.operation` | Enforcement |
| :--- | :--- | :--- | :--- |
| `git-receive-pack` (Smart HTTP / SSH) | Developers, agents, CI | `receive_pack` | Full hook chain on every updated ref. |
| `GitData.CreateCommitAndUpdateRef` | Review web editor, suggested changes, conflict resolution | `web_commit` | Full hook chain, including Push rules on the new objects Core creates. Actor claims are the end user's (never the Review service). |
| `GitData.DeleteRef` | Review branch/tag deletion | `delete_ref` | Full hook chain (`deletion` rules for branches and tags). |
| `GitData.MergeRefs` | Review (non-protected refs only) | `merge_refs` | Full hook chain. On a ref covered by any active PR rule (A2/A3), Core rejects with `MERGE_TOKEN_REQUIRED` unless a valid Gate Merge Token is attached. |
| `GateOps.AtomicRefCAS` | Gate merge executor, queue lands, speculative refs | `atomic_ref_cas` | Full hook chain. Protected-ref transitions require a valid Gate Merge Token; `refs/stravin/gate/*` speculative refs are writable only by `svc:stravin-gate`. |

There is no ref-write RPC that bypasses the chain. A service credential alone (including `svc:stravin-review` and `svc:stravin-gate`) never authorizes a protected-ref write.

### 0.2 Gate as the Single Merge Executor (No Evaluate-Then-Merge Race)

Review no longer calls `MergeRefs` for refs covered by active PR rules. Both direct merges ("fast lane", `merge_queue` inactive) and queue lands use one Gate Temporal activity, `DecideAndLand`:

1. **Read live facts** inside the activity: Review eligibility at the pinned `head_oid` (`GET /v1/prs/{pr_id}/eligibility?head_oid=`), Run verdicts with provenance, per-scope roles and team memberships from Auth, target-branch `CODEOWNERS`, and the matched rulesets' `policy_version`s.
2. **Evaluate and decide**, producing `decision_id`, `evaluated_policy_digest` (§7.3), `expected_base_oid`, and `evaluated_head_oid`. A bypass request is honored only if its submitted digest equals this digest.
3. **Compute the merge** via `GateOps.ComputeMergeTree(base_oid = expected_base_oid)`.
4. **Mint a Gate Merge Token** (signed by Gate's per-tenant merge key, published through Gate's JWKS):

    ```json
    {
      "iss": "stravin-gate",
      "tenant_id": "acme",
      "repo_id": "monorepo",
      "target_ref": "refs/heads/main",
      "expected_base_oid": "1a2b...",
      "evaluated_head_oid": "9f8e...",
      "result_oid": "c3d4...",
      "decision_id": "dec_01JE...",
      "evaluated_policy_digest": "epd_7c1f...",
      "jti": "jti_01JE...",
      "exp": "<= iat + 60s"
    }
    ```

5. **Re-check `policy_version`** of every matched ruleset (single indexed read). If any changed since step 2, abort and re-evaluate.
6. **Land** with `AtomicRefCAS(old_oid = expected_base_oid, new_oid = result_oid, expected_epoch, merge_token)`. Core verifies the token signature off the hot path (cached JWKS), checks `old_oid == expected_base_oid`, `new_oid == result_oid`, that `evaluated_head_oid` is a parent of (merge/rebase) or the tree source of (squash) `result_oid`, and that `jti` is unused (Valkey single-use set, TTL = token lifetime). Only then does the hook chain see `gate_authorization.verified = true` for that transition.
7. **Record the outcome**: on success, append the terminal `gate.rule_evaluations` row with `merged_commit_oid` (§4.1). On `REF_CONFLICT`, `EPOCH_CONFLICT`, or hook rejection, mark the operational `gate.merge_decisions` row `ABORTED` and write **no** chained terminal row and **no** `rule.bypassed` alert.

**Guarantees:** the land is linearizable on Git state (base and head are pinned and CAS-fenced). Review and policy state are bounded-stale by at most the token lifetime (`<= 60 s`), and policy edits inside that window abort the land (step 5). Core includes `decision_id` in the `ref.updated` event, so a Gate crash between step 6 and step 7 is reconciled deterministically by the `gate-core-drift` consumer (no phantom or missing audit rows).

### 0.3 Gate Unavailability

Because Gate executes protected merges, a Gate outage **fails closed** for protected-ref merges: the merge box disables merge with *"Merging is temporarily unavailable"*. Browsing, reviews, comments, and CI continue. Non-protected refs (no active PR rules) still merge through Review's `MergeRefs` path, which Core hook-checks.

---

## 1. Hierarchical Scoping (Repository, Organization & Parent Organizations)

### 1.1 Scopes & Inheritance

Rulesets live in `stravin-gate` (`gate.rulesets`) and attach at any level of Stravin's bounded hierarchy ([ADR-0006](0006-nested-orgs-and-team-overlays.md)):

| Scope | Owning Entity | Repository Selector | Ref Selector | Who Can Create / Edit |
| :--- | :--- | :--- | :--- | :--- |
| **Root Organization (`scope_type = 'org'`, `depth = 0`)** | Root `org_id` | `~ALL`, explicit `repo_ids`, repo-path `include`/`exclude` globs (§1.4), or governed custom properties (§1.3) | Per category (`Branch`: ref patterns; `Tag`: tag patterns; `Push`: all refs) | `admin` or `owner` on the root org |
| **Parent / Sub-Organization (`scope_type = 'org'`, `depth = 1..max_depth`)** | Sub-org `org_id` | Same selectors, bounded to repositories inside `org_id` and its descendant sub-orgs | Per category | `admin` or `owner` on `org_id` or any ancestor org |
| **Repository (`scope_type = 'repo'`)** | `repo_id` | Implicitly `repo_id` only | Per category | `admin` or `owner` on `repo_id` (including inherited org `admin`/`owner`) |

### 1.2 Additive Evaluation Invariant

For a given `(tenant_id, repo_id, target_ref)` (or all refs for Push rulesets), Gate resolves the repository's materialized ancestry `[root_org, parent_orgs..., direct_org]` from `stravin-auth` and collects **every** matching ruleset across `[root_org, parent_orgs..., direct_org, repo]`:

- **No Child Weakening:** A sub-organization or repository ruleset can only **add** or **tighten** requirements; it can never disable, override, or add bypass actors to an ancestor's ruleset, and it can never detach the repository from an ancestor's selectors (§1.3).
- **Deterministic Aggregation:** Every matching ruleset with `enforcement IN ('active', 'evaluate')` is evaluated independently. Parameters that cannot be evaluated independently follow the composition table (§1.5).
- **Enforcement Modes:**
    - **`active`**: Failing rules block the PR merge, merge-queue enqueue, or ref write unless an authorized bypass applies.
    - **`evaluate`** (Shadow / Dry-Run): Rules are evaluated on every **terminal** event (merge, queue land, accepted or rejected push) and the outcome is recorded in the same audit row as `shadow_result` (`EVALUATE_PASSED` / `EVALUATE_FAILED`) without blocking.
    - **`disabled`**: Stored for drafting; skipped during evaluation.

### 1.3 Governance Escape Controls (Properties, Renames, Moves, Default Branch, `CODEOWNERS`)

Parent targeting must not be escapable from below. The following are **policy-relevant mutations**:

| Mutation | Owning Service | Guard | Audit & Event |
| :--- | :--- | :--- | :--- |
| **Custom property value change** | `stravin-review` (`review.repositories.custom_properties_json`) | Properties are defined by **org-owned schemas** (`review.org_property_definitions`: `org_id`, `name`, `allowed_values[]`, `required`, `editor_min_role`). Only `admin`/`owner` on the **defining org or its ancestors** may set a value. Repository admins and child-org admins cannot edit ancestor-defined properties. | Chained `gate.ruleset_audit_log` entry (`PROPERTY_CHANGE`) + `review.repo.properties_changed` → Gate re-resolves selectors and recompiles affected scope bundles. |
| **Repository rename or move (`repo.renamed`, `repo.moved`)** | `stravin-review` / `stravin-auth` | Before committing, Review calls Gate `POST /v1/rulesets/impact`. If the mutation would drop any matching `active`/`evaluate` ruleset owned by scope `S`, the caller must hold `admin` on `S` (otherwise `403 POLICY_SCOPE_REQUIRED`). | Chained config entry (`REPO_RENAMED` / `REPO_MOVED`) with before/after matched ruleset IDs. |
| **Org move (`org.moved`)** | `stravin-auth` | Same impact check across every repository in the moved subtree, requiring `admin` on every departing ancestor scope whose rulesets would stop applying. | Chained config entry (`ORG_MOVED`). |
| **Default branch change** | `stravin-review` → Core `META` | Same impact check for rulesets targeting `~DEFAULT_BRANCH`. | Chained config entry (`DEFAULT_BRANCH_CHANGED`). |
| **`CODEOWNERS` change** | PR on the target branch | `CODEOWNERS` files are **implicitly owned**: a PR modifying any `CODEOWNERS` location requires approval from owners of that file path as resolved from the **target-branch** `CODEOWNERS`; if no entry covers it, the implicit owner group is repository `admin`s (`@repo-admins`). Enabled whenever a `code_owners_review` rule applies (`protect_codeowners_file`, default `true`, may only be turned off at the scope that owns the rule). | Recorded in the PR's terminal audit row (`codeowners_file_changed: true`). |

### 1.4 Pattern Dialect & Normalization

- **Ref patterns** use gitignore-style `wildmatch`: `*` does **not** cross `/`, `**` does, `?` matches one non-`/` character. Branch ruleset patterns are stored fully qualified (`refs/heads/release/*`); the UI displays and accepts short forms (`release/*`) and normalizes on save. Tag patterns normalize to `refs/tags/...`.
- **Repository path globs** on org rulesets match the repository's `full_path` **relative to the ruleset's owning org** (for example `eng/payments` under `acme`), never only the leaf name, using the same dialect.
- **Special selectors:** `~DEFAULT_BRANCH` (resolved live from Core `META`) and `~ALL`.

### 1.5 Composition of Non-Additive Parameters

Constraints such as `min_approvals` compose naturally (each rule must pass). Configuration-like parameters compose by this table, and Gate validates conflicts at save time:

| Parameter | Composition Across Matching Rulesets | Save-Time Validation |
| :--- | :--- | :--- |
| Approval / `CODEOWNERS` rules | Each rule evaluated independently (effective maximum). | None. |
| `allowed_merge_methods` | **Intersection**; `required_linear_history` removes `merge`. | A **child** save producing an empty intersection for any currently matched ref is rejected (`422 RULESET_CONFLICT`). A **parent** save producing one succeeds (parents are never blocked by descendants) but lists affected descendants; at evaluation an empty set blocks with `MERGE_METHOD_CONFLICT` and flags the child ruleset in Settings. |
| `merge_queue` (all queue params) | **Singleton:** owned by the highest (closest-to-root) scope that defines it. | A lower scope may not define `merge_queue` when an ancestor does (`422 MERGE_QUEUE_OWNED_BY_ANCESTOR`). |
| `required_status_checks` | **Union** of checks. The same `check_name` with different bindings must satisfy **every** binding; `allow_skipped` / `allow_neutral` combine with logical **AND**. | Warning on conflicting bindings for the same name. |
| `require_branch_up_to_date`, `require_conversation_resolution`, `required_linear_history`, `required_signatures`, `required_signoff` | Logical **OR** (any ruleset requiring it makes it required). | None. |
| `dismiss_stale_reviews_on_push`, `require_last_push_approval` | Evaluated **per rule**. Staleness is computed **logically** by Gate from `review.commit_oid` vs `head_commit_oid`; Review never physically dismisses on push. `dismissed_*` fields are reserved for manual dismissals. | None. |
| Metadata patterns (`commit_message_pattern`, email and name patterns) | Logical **AND** (all must pass). | None. |
| Push rules | `max_file_size` / `max_file_path_length`: **minimum**; restricted paths and extensions: **union** (exceptions apply only within the ruleset that declares them). | None. |
| Bypass actors | **Never composed** across rulesets; per-rule intersection (§3.4). | — |

---

## 2. Ruleset Categories & Rule Catalog

Every ruleset belongs to exactly one category (`target_category: 'branch' | 'tag' | 'push'`).

### 2.1 Category A: Branch Rulesets (`target_category = 'branch'`)

Target branches via `include`/`exclude` selectors (`~DEFAULT_BRANCH`, `~ALL`, exact `refs/heads/main`, or globs such as `refs/heads/release/*`).

#### A1. Branch Ref Lifecycle Rules *(Enforced by Core on every ref-write path)*

| Rule Type | Semantics |
| :--- | :--- |
| `creation` | Restrict who can create branches matching target patterns (evaluated on verified principal claims). |
| `update` | Restrict who can update matching branches outside the Gate merge path (optional `update_allows_fetch_and_merge`). |
| `deletion` | Block deletion of matching branches (`receive_pack` and `DeleteRef`). |
| `non_fast_forward` | Block force pushes (history rewrites) on matching branches. |

#### A2. Pull Request & Approval Rules *(Enforced by Gate + Review)*

Multiple independent approval rules can coexist inside a single ruleset or across layered rulesets—for example, *1 `CODEOWNERS` approval* plus *2 approvals from `maintainer` or higher*:

- **`pull_request_approvals`:**
    - `min_approvals` (`int >= 0`): Minimum distinct eligible approvers required by this rule.
    - `min_role` (`write` | `maintainer` | `admin` | `owner`, default `write`): Minimum effective repo role an approver must hold **at evaluation time** (resolved live; an approval stops counting after a role downgrade). The role used is recorded per approver in the audit row.
    - `allowed_team_ids` (`string[]`, optional): Restricts eligible approvers to members of listed teams.
    - `eligible_principal_kinds` (`human` | `agent` | `app`, default `[human]`): Which principal kinds may count. Agent approvals never count unless explicitly listed.
    - `dismiss_stale_reviews_on_push` (`bool`): Approvals bound to `commit_oid != head_commit_oid` stop counting (computed logically, §1.5).
    - `preserve_approvals_on_identical_tree` (`bool`, default `false`): When `new_tree_oid == approved_tree_oid`, approvals keep counting. This covers commit-message amends and re-signing; a rebase onto a moved base almost never yields an identical tree, so it is **not** a clean-rebase feature.
    - `require_last_push_approval` (`bool`): The principal who pushed `head_commit_oid` (`last_pusher_id`) cannot satisfy this rule. **Precedence:** this check applies even when `preserve_approvals_on_identical_tree` keeps the approval alive—an approver who pushes an identical-tree amend becomes `last_pusher_id` and is disqualified.
    - `exclude_commit_authors` (`bool`, default `false`): Principals who authored or committed any commit in the PR range (mapped to principals via verified emails) cannot count.
    - `block_on_changes_requested` (`bool`, default `true`): An active `CHANGES_REQUESTED` review from an eligible reviewer blocks merge until superseded or manually dismissed. Deactivating the reviewer (SCIM) does **not** clear the block; it must be dismissed under `restrict_review_dismissals`.
    - `restrict_review_dismissals` (`allowed_roles[]`, `allowed_team_ids[]`, `allowed_user_ids[]`): Restricts who may manually dismiss reviews.
    - `distinct_from_codeowners` (`bool`, default `false`): When `true`, this rule requires `min_approvals` **excluding** approvers consumed by a `code_owners_review` rule.
- **`code_owners_review`:**
    - `min_approvals_per_owner_group` (`int >= 1`, default `1`): Minimum approving members from **each** owner group matched by the PR diff.
    - `min_role` (default `write`) and `eligible_principal_kinds` (default `[human]`): As above.
    - `require_owner_for_all_paths` (`bool`, default `false`): When `true`, any changed path with no matching owner fails (`CODEOWNERS_UNOWNED_PATH`). When `false`, unowned paths are governed only by other approval rules.
    - `protect_codeowners_file` (`bool`, default `true`): §1.3.
    - `fail_on_parse_error` (`bool`, default `true`): Malformed `CODEOWNERS` on the target branch fails closed (`CODEOWNERS_PARSE_ERROR`).
    - **Unsatisfiable groups:** a matched group with zero members eligible under `min_role` / `eligible_principal_kinds` fails closed (`CODEOWNERS_GROUP_UNSATISFIABLE`) and raises an inline warning in **Settings → Rules & Gate → CODEOWNERS**.
    - **Trusted Resolution (`stravin-review`):** Reads `CODEOWNERS` only from the `target_branch` tip via Core `GitData.GetBlob` using precedence `.stravin/CODEOWNERS` -> `CODEOWNERS` -> `docs/CODEOWNERS` (never from the PR head). Matches **all** changed paths by paging `GitData.CompareDiff` to completion (both `old_path` and `path` on renames/deletes)—never only the first `max_files = 500` page. Above a hard ceiling of `100,000` changed paths, the rule fails closed (`CODEOWNERS_DIFF_TOO_LARGE`). Uses last-match-wins gitignore semantics and expands `@org/team-slug` via `stravin-auth`.
- **`require_conversation_resolution`:** All non-outdated inline diff threads must be resolved before merge.
- **`allowed_merge_methods`:** Allowlist of `merge`, `squash`, `rebase`, `fast_forward` (composition: §1.5).

**Universal Separation-of-Duties Invariants (non-configurable, enforced in Review and Gate):**

- The PR author (`pr.author_id`) can **never** approve their own pull request.
- When an agent opens or updates a PR on behalf of a human, Review records `pr.initiator_id` (the human who triggered or owns the agent session; `on_behalf_of` in the agent's token). The initiator can **never** approve that PR either—a human approving their own agent's PR is self-approval.
- Approvals by an agent principal acting on behalf of a human never count as that human's approval.
- Every approver, author, initiator, and pusher is recorded with `actor_kind` in the audit row.

#### A3. Status Checks, Workflows & Merge Queue Rules *(Enforced by Gate + Run)*

**`required_status_checks`** binds each required check to a **trusted provenance tuple** plus `require_branch_up_to_date`:

```json
{
  "check_name": "security-scan",
  "app_id": "stravin-run",
  "workflow_path": ".stravin/workflows/security.yml",
  "workflow_source": "target_branch",
  "runner_pool_class": "trusted",
  "allow_skipped": true,
  "allow_neutral": true
}
```

The conclusion table below applies only to check runs whose provenance matches the binding:

| Check Conclusion (`stravin-run` / Checks API) | Default Evaluation | Configurable? |
| :--- | :--- | :--- |
| `SUCCESS` / `PASSED` | **PASS** | Always pass |
| `SKIPPED` | **PASS** (when `allow_skipped: true`, default `true`) | Per-check `allow_skipped` (set `false` to require execution) |
| `NEUTRAL` | **PASS** (when `allow_neutral: true`, default `true`) | Per-check `allow_neutral` |
| `FAILURE` / `FAILED` | **FAIL** | Bypassable only via ruleset bypass |
| `TIMED_OUT` / `CANCELLED` / `ACTION_REQUIRED` / `STALE` / `EXTERNAL_INFRA_ERROR` | **FAIL** | Always fail |
| `INFRA_ERROR` (Run-only per [ADR-0002](0002-external-runner-seam-and-oidc-auth.md)) | **RETRY / PENDING** (never PASS) | Triggers Gate non-blame requeue |
| Missing / `QUEUED` / `IN_PROGRESS` / provenance mismatch | **FAIL (`CHECK_PENDING` / `CHECK_UNTRUSTED`)** | Always fail until a trusted terminal run exists |

- **Anti-Spoofing Provenance Binding:** `app_id` alone stops other apps but not the PR author, who could add a workflow emitting `security-scan` under `app_id: stravin-run`. A check counts only when Run attests that the workflow definition was loaded from `workflow_source` (`target_branch` tip, or a `pinned_sha`), **not** from the PR head, and that it executed on a `trusted`-class pool (`protected` or `gate`). For PR events on a protected target, Run resolves **required** workflows from the target branch's definition; a PR-modified copy of a required workflow may run for feedback but never satisfies the requirement.
- **Fork PRs & Untrusted Pools:** Runs on `untrusted-pr` pools ([ADR-0002](0002-external-runner-seam-and-oidc-auth.md)) never satisfy required checks. For direct merges, Gate requires a trusted run on `head_commit_oid` (triggered by a maintainer `Approve and run trusted checks` action on the `protected` pool using target-branch definitions) or the merge queue's speculative build on the `gate` pool.
- **Direct Merge & Merge Queue Parity:** With `merge_queue` inactive, the merge executor evaluates trusted checks on `head_commit_oid` (plus `require_branch_up_to_date` against `expected_base_oid`). With `merge_queue` active, direct merge is blocked (unless the `merge_queue` rule itself is bypassed, §3.5) and Gate validates checks on the speculative merge commit on the `gate` pool.
- **`required_workflows`:** Mandates that specific centralized/reusable `stravin-run` workflows (pinned by repo + path + ref/SHA per [ADR-0005](0005-workflow-execution-and-runner-runtime.md)) run and pass before merge—the recommended form for org-wide compliance checks because the definition is pinned by construction.
- **`merge_queue`:** Enables the serialized speculative merge queue (`max_batch_size`, `default_stack_merge_mode`, `allow_tree_oid_reuse`, `timeout_seconds`, `max_infra_retries`). Singleton across layers (§1.5).
- **Stacks & Queue Lands:** In `FULL_STACK_ATOMIC` groups, **every PR** must satisfy approval and `CODEOWNERS` rules for **its own** diff; an unapproved child PR cannot ride on its parent's approvals. Immediately before every queue land, `DecideAndLand` re-reads live roles, target-branch `CODEOWNERS`, and ruleset versions (§0.2).
- **Deferred (no owning service yet):** `required_deployments` and `code_scanning` are **schema-reserved** and listed under *Future* in the roadmap. Gate rejects them as `active` until a producer service exists.

#### A4. Commit History, Integrity & Metadata Pattern Rules *(Enforced by Core on ref writes and by Gate at merge)*

| Rule Type | Semantics |
| :--- | :--- |
| `required_linear_history` | Disallows merge commits; enforces fast-forward, squash, or rebase. |
| `required_signatures` | Requires `VERIFIED` GPG/SSH signatures (all new commits or tip commit). Verified by a Core **host** function backed by a revocation-aware signing-key cache (§5.3), never inside Wasm. |
| `required_signoff` | Requires `Signed-off-by:` DCO trailer on new commits. |
| `commit_message_pattern` | Regex / `starts_with` / `ends_with` / `contains` (optional `negate`) on new commit messages. |
| `commit_author_email_pattern` | Pattern/domain restriction on commit author email. |
| `committer_email_pattern` | Pattern/domain restriction on committer email. |
| `branch_name_pattern` | Pattern restriction on branch names (creation only). |

All A4 rules are evaluated over commits **new to the repository** (not reachable from any existing ref), paged without a hard commit cap on the Gate merge path, and with the bounded behavior in §5.4 on the Core push path.

---

### 2.2 Category B: Tag Rulesets (`target_category = 'tag'`)

Target tags via `include`/`exclude` selectors (`~ALL`, exact `refs/tags/v1.0.0`, or globs such as `refs/tags/v*`). Enforced by Core on every ref-write path and audited in Gate:

| Rule Type | Semantics |
| :--- | :--- |
| `creation` | Restrict who can create matching tags. |
| `update` | Block moving an existing tag to a different object (covers what a separate tag `non_fast_forward` rule would; that rule type is not offered for tags). |
| `deletion` | Block deletion of matching tags (release immutability). |
| `required_signatures` | Require verified tag signatures (annotated tags) or verified target-commit signatures. |
| `tag_name_pattern` | Enforce naming conventions (e.g., SemVer `^v[0-9]+\.[0-9]+\.[0-9]+$`). |

---

### 2.3 Category C: Push Rulesets (`target_category = 'push'`)

Apply to **all refs** of targeted repositories with no ref-pattern selector, and to **all content entering the repository**, whatever the path:

- **Core (every ref-write path):** the host evaluates content rules natively over objects new to the repository (§5.4) before the write commits.
- **Gate (merge executor):** Push rules are evaluated again against the PR's effective new objects at decision time, so content that arrived on an unprotected branch, from a fork, or from a web edit is still checked before it lands on a protected ref. The merge box lists matched Push rulesets alongside Branch rulesets.
- **Forks:** a fork is a separate repository and is governed only by rulesets whose selectors match the fork itself. Content from a fork enters the target **only** through a PR merge, which Gate evaluates against the **target's** Push rules. Org path globs are never propagated into forks in other orgs, personal orgs, or other tenants.

| Rule Type | Semantics |
| :--- | :--- |
| `file_path_restriction` | Block adding/modifying restricted paths (wildmatch, optional allowed exceptions). |
| `max_file_path_length` | Block paths longer than `max_path_length` characters. |
| `file_extension_restriction` | Block forbidden extensions (e.g., `.exe`, `.pem`, `.key`, `.p12`, optional exceptions). |
| `max_file_size` | Block any blob larger than `max_file_size_bytes` (size from the pack index; no blob reads). |

Push rules inspect **every new object in every new commit**, so a secret added in commit 1 and deleted in commit 2 of the same push is still caught.

---

## 3. Granular Per-Rule Bypasses & Bulk-Bypass Usability

Bypass authority is enforced **per rule** (`gate.ruleset_rules`), never across an entire ruleset. Permission to bypass `pull_request_approvals` never grants permission to bypass `deletion`, `non_fast_forward`, or `required_signatures`.

### 3.1 Bypass Actor Entry

```json
{
  "actor_type": "org_role | repo_role | team | user | app",
  "actor_ref": "owner | admin | maintainer | team_01J... | usr_01J... | app_01J...",
  "bypass_mode": "always | pull_request_only | exempt",
  "exempt_reason": "required when bypass_mode = exempt"
}
```

**Actor scope semantics (normative):**

- **`org_role`** is evaluated as `effective_org_role(principal, ruleset.owning_org)`: the maximum role the principal holds on the ruleset's **owning org or its ancestors only**. Roles on descendant sub-orgs, direct repo bindings, and repo-targeted team bindings **never** satisfy an `org_role` actor. On a repository-scoped ruleset, the owning org is the repository's direct org.
- **`repo_role`** is evaluated as the repository's full effective role (ADR-0006 `MAX(role)`), and is only valid on **repository-scoped** rulesets. Gate rejects `repo_role` actors on org rulesets (`422 INVALID_ACTOR_SCOPE`), which closes the child-admin escalation path.
- **`team`** must reference a team owned by the ruleset's owning org or one of its ancestors, so membership is controlled only by admins at that scope or above.
- **`user`** must be a human principal; **`app`** must be a registered OIDC App or automation identity authenticating with a signed, short-lived token ([ADR-0002](0002-external-runner-seam-and-oidc-auth.md)).
- **Agents** are evaluated on their **own** principal identity. An agent acting `on_behalf_of` a human never inherits that human's bypass authority.
- **`svc:stravin-gate` is not a bypass actor.** It is an implicit system principal outside `bypass_actors`, and it authorizes protected writes only through Gate Merge Tokens (§0.2). Admins cannot add, remove, or exempt it.

### 3.2 Bypass Modes

| `bypass_mode` | Allowed Actor Types | Direct `git push` / Ref Action | PR Merge Bypassing Unmet Rule | Audit & Events |
| :--- | :--- | :--- | :--- | :--- |
| **`exempt`** | `app` **only** (signed automation tokens) | Allowed for this rule; the static `exempt_reason` is recorded | Allowed without a per-merge flag | `EXEMPT` per rule + `rule.exempted` event (normal priority). Never silent. |
| **`always`** | `org_role`, `repo_role`, `team`, `user`, `app` | Allowed; `-o bypass-reason="..."` **required** when `require_bypass_reason` is `true` | Allowed with `bypass_rule_ids[]` + `bypass_reason` + digest | `BYPASSED` per rule + high-priority `rule.bypassed` |
| **`pull_request_only`** | `org_role`, `repo_role`, `team`, `user`, `app` | **Blocked** by the Core hook | Allowed with `bypass_rule_ids[]` + `bypass_reason` + digest | `BYPASSED` per rule + high-priority `rule.bypassed` |

Human principals can never be `exempt`: every human bypass is explicit, justified, and alerted.

### 3.3 Per-Rule Policy + Ruleset Bulk Default

- **Per-Rule `bypass_policy` (`inherit` | `override` | `none`):**
    - **`inherit`**: The rule uses the ruleset's `default_bypass_actors[]`.
    - **`override`** (normative: **replace**): The rule uses **only** its own `bypass_actors[]`. The ruleset default does **not** apply to it.
    - **`none`**: Non-bypassable. No actor may bypass this rule.
- **Explicit "Apply to All Rules" Action:** The editor can apply an actor to all rules only through a confirmation dialog listing every affected rule, warning on high-risk rules (`deletion`, `non_fast_forward`, `required_signatures`), and letting them stay pinned to `override`/`none`.

### 3.4 Multi-Rule & Hierarchy Bypass Evaluation

- **Per-Rule Intersection:** If an operation fails rules `{R1, R2, R3}` across one or more rulesets, the actor must be authorized to bypass **every** failing `active` rule individually. If any failing rule is `none` or excludes the actor, the operation is blocked and the UI names the blocking rule ([UI §3](../ui/rulesets-and-approvals.md)).
- **No Privilege Escalation Across Scopes:** Actor scope semantics (§3.1) make a repository or child-org admin unable to satisfy a parent-org rule unless that specific parent rule lists an actor they genuinely satisfy at the parent's scope; they also cannot edit the parent ruleset (§1.1).
- **Author / Initiator Guard:** `bypass_disallowed_for_author` (default `true` for `pull_request_approvals` and `code_owners_review`) prevents a principal who is the PR's author, initiator, or last pusher from bypassing those rules on that PR, even with `always` authority.
- **Digest-Bound Acknowledgment (both forms):** Merge requests carry `bypass_rule_ids[]` **or** `bypass_all_failing: true` + `acknowledged_rule_ids[]`, and **always** `evaluated_policy_digest`. If the merge executor's fresh digest differs (new push, new failing rule, policy edit), the request fails with `409 POLICY_DIGEST_STALE` and nothing is bypassed.
- **Mandatory Justification:** `require_bypass_reason` (default `true`). Every `BYPASSED` merge or push needs a non-empty `bypass_reason` (max 1,000 chars) stored verbatim per bypassed rule. The Core hook enforces it for pushes via `PushContext.push_options` (§5.1).

### 3.5 Bypass vs. Merge Queue

When `merge_queue` is active:

- **Bypass & Enqueue (default):** Waives the authorized failing rules (e.g., `pull_request_approvals`) and still enqueues the PR, so speculative CI on the `gate` pool runs. `POST /v1/queues/entries` accepts the same bypass fields and digest.
- **Bypass Queue & Merge Now:** Only available when the actor may also bypass the `merge_queue` rule itself (and any failing check rule). The land invalidates speculative entries built on the previous base through the normal drift signal.

---

## 4. Compliance Auditability & Rule Insights

### 4.1 `gate.rule_evaluations` (Terminal Decisions Only)

One row per **terminal** decision: `pr_merge` (direct land), `queue_land`, `direct_push`, `tag_push`, `ref_delete`, `web_commit`, and `push_rejected`. Merge-box dry runs (`POST /v1/policies/evaluate`) are **never** persisted or chained; they are cached in Valkey keyed by `(pr_id, head_oid, evaluated_policy_digest)`. Shadow (`evaluate`) results ride on the terminal row; they never create rows of their own.

| Column | Type | Purpose |
| :--- | :--- | :--- |
| `(tenant_id, id)` | `TEXT` (UUIDv7) | Geo-Ready composite primary key. |
| `org_id`, `repo_id`, `target_category`, `target_ref` | `TEXT` | Repository, category, and ref governed. |
| `event_kind` | `TEXT` | `pr_merge` \| `queue_land` \| `direct_push` \| `tag_push` \| `ref_delete` \| `web_commit` \| `push_rejected` |
| `decision_id`, `source` | `TEXT` | Gate `decision_id` (merges) or Core verdict ULID (pushes); `source = gate \| core`. |
| `pull_request_id`, `pr_number` | `TEXT`, `BIGINT` | Associated PR (empty/0 for pushes). |
| `base_commit_oid`, `head_commit_oid`, `merged_commit_oid` | `TEXT` | Exact Git OIDs evaluated and landed. |
| `actor_id`, `actor_kind` | `TEXT` | Executing principal and kind (`human` \| `agent` \| `app` \| `service`). |
| `pr_author_id`, `pr_initiator_id`, `last_pusher_id` | `TEXT` | Separation-of-duties evidence. |
| `enforced_result` | `TEXT` | `PASSED` \| `FAILED` \| `BYPASSED` \| `EXEMPT` (active rulesets only). |
| `shadow_result` | `TEXT` | `NONE` \| `EVALUATE_PASSED` \| `EVALUATE_FAILED` (evaluate-mode rulesets only). |
| `bypass_used`, `exempt_used` | `BOOLEAN` | Summary flags; full attribution is per rule. |
| `evaluated_policy_digest` | `TEXT` | Digest the decision used (§7.3). |
| `ruleset_results_json` | `JSONB` | Snapshot of every matched ruleset (`ruleset_id`, `name`, `scope_type`, `scope_id`, `category`, `policy_version`, `enforcement`) and every rule outcome (`rule_id`, `rule_type`, `result`, `approvers[]` with `role_at_evaluation` and `actor_kind`, `checks[]` with provenance, `unmet_requirements[]`, and per-rule bypass attribution: `bypass_actor_id`, `bypass_actor_type`, `bypass_mode`, `bypass_reason`). |
| `chain_partition`, `chain_seq`, `prev_event_hash`, `event_hash` | `SMALLINT`, `BIGINT`, `TEXT` | Hash chain position (§4.3). |
| `trace_id`, `occurred_at` | `TEXT`, `TIMESTAMPTZ` | OTel correlation and UTC timestamp. |

### 4.2 `gate.ruleset_audit_log` (Policy-Relevant Configuration Changes, Chained)

Records every `CREATE`, `UPDATE`, `DELETE`, `ENFORCEMENT_CHANGE`, `BYPASS_LIST_CHANGE`, `PROPERTY_CHANGE`, `PROPERTY_SCHEMA_CHANGE`, `REPO_RENAMED`, `REPO_MOVED`, `ORG_MOVED`, and `DEFAULT_BRANCH_CHANGED` with `(tenant_id, id, actor_id, actor_kind, scope_type, scope_id, before_json, after_json, policy_version, occurred_at)`. It is hash-chained per owning scope with the same scheme as §4.3, so *disable → merge → re-enable* is provable.

A high-priority `stravin.gate.<tenant_id>.<scope_id>.ruleset.enforcement_downgraded` event fires on `active → evaluate|disabled`, ruleset deletion, any growth of a bypass list, an `exempt` addition, a property or rename change that drops a matching ruleset, and `protect_codeowners_file` being turned off.

### 4.3 Hash Chain, External Anchoring & Verification

- **Canonical hashing:** `event_hash = SHA-256(prev_event_hash || JCS(row_without_hash_fields))` using RFC 8785 JSON Canonicalization. Genesis per chain: `SHA-256("stravin-audit-v1" || tenant_id || chain_id)`.
- **Partitioned chains (no hot-row lock):** `gate.rule_evaluations` uses `16` chains per repository, partitioned by `fnv64a(target_ref) % 16`; each chain advances via a per-chain head row (`gate.audit_chain_heads`, row lock, no advisory locks—Geo-Ready compatible). Only terminal decisions are chained, so the write rate is bounded by real merges and pushes, never page views.
- **External anchoring:** Every `5` minutes (and on demand), Gate computes a Merkle root over all chain heads of a tenant (both tables), signs it with a per-tenant KMS audit key, and writes the checkpoint to an S3-compatible bucket with **Object Lock (compliance mode)** outside Gate's Postgres and outside the Gate service's delete permissions. The same checkpoint is emitted as `stravin.gate.<tenant_id>.audit.checkpoint` for SIEM delivery through `stravin-webhooks`. A database or service admin who rewrites a chain cannot rewrite the anchored checkpoints.
- **Verifier:** A scheduled Gate verifier job (hourly, plus on export) recomputes chains against the latest anchored checkpoint and stores `last_verified_at`, `checkpoint_id`, and status. The UI integrity badge reflects this job ([UI §4](../ui/rulesets-and-approvals.md)); a mismatch raises `audit.verification_failed` (high priority).

### 4.4 Write Guarantees (Stated Honestly)

| Event Source | Guarantee |
| :--- | :--- |
| **Gate merges and queue lands** | The chained row is written after the `AtomicRefCAS` result is known, in the same activity. Crashes are reconciled from Core's `ref.updated` (which carries `decision_id`). Exactly one terminal row per landed decision; none for aborted ones. |
| **Accepted pushes, deletes, web commits (incl. `always` bypass and `exempt`)** | Core writes an `HV#` verdict item in the **same** DynamoDB `TransactWriteItems` as the ref update, so the audit record is atomic with the write. `stravin-relay` streams it to `STRAVIN_CORE` `hook.verdict` (at-least-once), and Gate appends it to the chain (SLO: p99 < 30 s). |
| **Rejected pushes** | Core writes an `HV#` verdict item (single `PutItem`) before returning the rejection. Identical rejections by the same actor on the same ref within 1 s are coalesced with a count. If that write fails, the push is still rejected (fail closed) and Core emits a best-effort direct NATS publish plus a `hook_verdict_audit_write_failed` metric and alert. |

### 4.5 Retention, Legal Hold & Tenant Deletion

- `gate.rule_evaluations` and `gate.ruleset_audit_log` are range-partitioned monthly by `occurred_at`. Default retention is **7 years**, configurable per root org between 1 and 10 years. Anchored checkpoints are retained for the same period.
- **Legal hold** (per org or repo) suspends partition purges for the affected scope.
- **`org.deleted` / tenant offboarding:** audit rows are **not** cascade-deleted. They are tombstoned (read-only, hidden from product UI, still exportable by tenant owners and operators) until retention expires. Explicit erasure requests run as an operator action that records a final signed `ERASURE` checkpoint. Rows store principal IDs, not display names or emails.

### 4.6 Real-Time Events & Downstream Integration

- **`STRAVIN_GATE` JetStream:**
    - `...rule.evaluated` — every terminal decision. Outbound webhook delivery is **opt-in per subscription** to control volume.
    - `...rule.bypassed`, `...ruleset.enforcement_downgraded`, `...audit.verification_failed` — high-priority, delivered by default to:
        - **`stravin-webhooks`**: SIEM / compliance pipelines (Splunk, Datadog, Panther).
        - **`stravin-notify`**: immediate alerts to scope owners and configured Slack/Teams channels.
    - `...rule.exempted`, `...audit.checkpoint` — normal priority.

---

## 5. Core Enforcement Contract (`PushContext` v3, Hook Chain & ABI v3)

### 5.1 `PushContext` v3: Verified Principal Claims

Core resolves principal claims at its entry point (`stravin-edge` for the Git wire protocol; the `stravin-node` `GitData`/`GateOps` interceptor for RPCs) from the same Valkey-cached `stravin-auth` principal snapshot it already uses for RBAC (TTL `<= 60 s`, evicted on `principal.revoked` and `principal.role_changed`). Edge forwards claims to node in a workload-signed `x-stravin-principal-claims` header, so a client can never supply them. The hook receives:

```json
{
  "tenant_id": "acme",
  "repo_id": "monorepo",
  "operation": "receive_pack | web_commit | delete_ref | merge_refs | atomic_ref_cas",
  "object_format": "sha1",
  "principal": {
    "actor_id": "usr_01J...",
    "actor_kind": "human | agent | app | service",
    "on_behalf_of": "usr_01J... | null",
    "org_roles": [{"org_id": "org_acme", "role": "admin"}, {"org_id": "org_eng", "role": "owner"}],
    "repo_role": "maintainer",
    "team_ids": ["team_01J..."],
    "claims_epoch": 4
  },
  "push_options": ["bypass-reason=Sev-1 hotfix INC-4411"],
  "gate_authorization": {"verified": true, "decision_id": "dec_01JE...", "target_ref": "refs/heads/main"},
  "updates": [{"ref": "refs/heads/main", "old_oid": "...", "new_oid": "..."}]
}
```

- `org_roles[]` lists `effective_org_role(principal, org)` for **each** org in the repository's ancestor chain (role on that org or its ancestors only), so bundles can evaluate `org_role` actors at the ruleset's owning scope (§3.1).
- Bundles reference actors **symbolically** (`org_role:admin@org_acme`, `team_01J...`). Role and team changes take effect within the cache TTL with **no** recompile or redeploy.
- Core receive-pack advertises the `push-options` capability so `-o bypass-reason=` reaches the hook.

### 5.2 Ancestor Hook Chain (Decision)

Core evaluates a **chain of scope bundles** `[root_org, parent_orgs..., direct_org, repo]` and requires **all** to allow (any reject rejects). Each bundle is compiled by Gate for exactly one scope, so a parent-org change redeploys one bundle, not every descendant repository.

- Core stores the repository's `ancestor_org_ids` on repo `META` (materialized from `auth.repo.created` / `repo.moved` / `org.moved` events) and resolves bundles at `T#{tenant_id}#ORG#{org_id}` / `T#{tenant_id}#REPO#{repo_id}`.
- Because `stravin-node` knows neither repository slugs nor custom properties, each org bundle's **data section** carries the resolved set of matched `repo_id`s. Gate ships a data-only update when selectors re-resolve (property, rename, or move changes—all governed, §1.3).
- Shadow (`evaluate`) rulesets compile into the same bundles in report-only mode; their outcomes are carried in the verdict record (§4.4).

### 5.3 Signatures Outside Wasm

`required_signatures` is evaluated by a Core **host** function (`get_signature_status_v3`) implemented in native Go, before or alongside Wasm execution. It verifies against a signing-key cache populated from `stravin-auth` (same Valkey pattern and revocation eviction as SSH key resolution; `gpg_key.revoked` / `ssh_signing_key.revoked`). Results are `VERIFIED`, `UNVERIFIED`, or `UNKNOWN` (budget exhausted or key service unreachable). `UNKNOWN` fails the rule on the Core push path (§5.4) and never on the Gate merge path, where Review's verifier runs without the push budget.

### 5.4 ABI v3, Caps & Safe Degradation

| Capability | ABI v3 Addition | Why |
| :--- | :--- | :--- |
| New-object enumeration | `list_new_objects_v3(cursor)` streams trees/blobs **new to the repository** (from the received pack index or the objects Core created), with path attribution, mode, and `size_bytes`. | Branch creation (`old_oid = 0`) evaluates only new objects, never the whole tree; no false rejects on large repos. |
| Native content-rule evaluation | `evaluate_content_rules_v3(descriptor)`: the host applies compiled Push-rule descriptors (paths, extensions, path length, size) in a streaming native pass. | Bounded by pack size (`256 MiB` receive cap), not by a `10,000`-entry diff cap or Wasm memory. |
| Sizes in diffs | `diff_tree_v3` entries include `size_bytes`. | `max_file_size` never reads blobs (`read_blob_chunk` 10 MiB cap avoided). |
| Paged commit walk | `list_new_commits_v3(cursor, limit)` | Metadata rules can page past 1,000 commits within the time budget. |
| Signature status | `get_signature_status_v3(commit_oid)` | §5.3. |

**Over-cap behavior** (time budget: `250 ms` hook + `500 ms` host content pass, configurable per tenant up to `2 s`):

| Rule Family | Protected-Ref Target (rule applies to the updated ref) | Unprotected Ref (e.g., feature branch) |
| :--- | :--- | :--- |
| Push content rules | Fully evaluated natively (no file-count cap); only the pack-size cap applies. | Fully evaluated natively. |
| A4 metadata and signature rules | **Reject** with `INLINE_EVALUATION_BUDGET_EXCEEDED` and guidance to land the change through a PR (Gate evaluates without the push budget). | Rules targeting other refs do not apply. If a Push/Branch rule matching this ref could not finish, the push is accepted with `deferred_rule_ids[]` in the verdict, and Gate blocks merging that content into any protected ref until it passes. |
| Ref lifecycle (A1, Tag) | Always evaluated (constant cost). | Always evaluated. |

### 5.5 Policy Bundle Deployment

1. On any change to an `active` or `evaluate` Branch, Tag, or Push ruleset at scope `S`, Gate compiles `S`'s bundle (code + data) targeting `"stravin"` `HookHostABI` v3 and deploys it through Core's authenticated Admin API (`ConfigureWasmHook`, `fail_mode: "closed"`).
2. The deployed bundle's `bundle_sha256` is recorded in `gate.ruleset_audit_log` and in every verdict, so Core and Gate audits correlate.

---

## 6. Compatibility & Migration from `gate.branch_policies`

- Existing `gate.branch_policies` rows migrate into equivalent repo-scoped Branch rulesets (`enforcement = 'active'`) via an idempotent migration.
- **Hook continuity:** the existing branch-protection hooks stay deployed (legacy compiler) until the Phase 4 cutover. A new ruleset's push-time rules (`deletion`, `non_fast_forward`, Tag, Push) show *"Not enforced on push yet"* in the UI until the cutover is live for that repository; Push and Tag rule types stay hidden until Phase 6.
- Existing `GET/PUT /v1/repos/{repo_id}/policies/{branch_pattern}` endpoints remain as a compatibility shim over the default repo Branch ruleset, then deprecate once `stravin-web` uses `/v1/rulesets` exclusively.
- The Repo Settings `settings_json.rulesets` field in `stravin-review` is replaced by live `stravin-gate` ruleset CRUD (single source of truth). The legacy **Branches & Merge Gate** settings card redirects to **Rules & Gate → Rulesets** ([Settings UI](../ui/settings.md)).

## 7. API Contracts Summary

### 7.1 Ruleset CRUD & Effective Policy (Gate)

- `GET|POST /v1/{scope}/rulesets`, `GET|PATCH|DELETE /v1/{scope}/rulesets/{ruleset_id}` where `{scope}` is `orgs/{org_id}` or `repos/{repo_id}`. Mutations require `If-Match: <policy_version>` (optimistic concurrency, `412 Precondition Failed` on mismatch) and return composition conflicts as `422 RULESET_CONFLICT` with the conflicting ruleset IDs.
- `GET /v1/repos/{repo_id}/rulesets/effective?ref=refs/heads/main` returns the merged requirement set with per-requirement provenance (the **Effective rules** view).
- `POST /v1/rulesets/impact` returns which rulesets a proposed property/rename/move/default-branch change would add or drop, and the scopes whose `admin` is required.
- `GET /v1/{scope}/rulesets/{ruleset_id}/shadow-impact?last=50` returns how many recent terminal decisions an `evaluate` ruleset would have blocked (evaluate impact preview).

### 7.2 Evaluate, Merge & Bypass

The full request/response, `409`/`412`/`422` shapes, and failure modes live in [Review ⟷ Gate](../interfaces/review-gate.md) §4.2–4.4. Summary: `POST /v1/policies/evaluate` (dry run, never persisted), `POST /v1/merges` (Gate decide-and-land for direct merges), and `POST /v1/queues/entries` (enqueue), all accepting `bypass_rule_ids[]` / `bypass_all_failing` + `acknowledged_rule_ids[]`, `bypass_reason`, and the mandatory `evaluated_policy_digest` for any bypass.

### 7.3 Version & Digest Identifiers (Reconciled)

| Identifier | Definition | Used For |
| :--- | :--- | :--- |
| `policy_version` | Monotonic per-ruleset version (UUIDv7) bumped on every mutation. | `If-Match`, audit snapshots, merge-executor re-check (§0.2 step 5). |
| `bundle_sha256` | SHA-256 of a deployed scope bundle (code + data). Replaces the old meaning of `policy_version` in [Core ⟷ Gate](../interfaces/core-gate.md). | Core/Gate verdict correlation. |
| `evaluated_policy_digest` | `SHA-256(JCS({"rulesets": sorted [(ruleset_id, policy_version)], "base_oid", "head_oid", "failing_rule_ids": sorted []}))`. | Bypass acknowledgment, Merge Token, audit row. |
| `check_binding_digest` | SHA-256 of one required check's provenance binding (§2.1 A3). | Run verdict binding and `tree_oid` reuse, so unrelated ruleset edits do not invalidate verdicts or in-flight queue entries. |

## Related Documents

- [Roadmap: PR Approvals, Rulesets & Audit Plan of Action](../roadmap/pr-approvals-and-rulesets.md)
- [UI Design & Mockups: Rulesets, PR Approvals & Rule Insights](../ui/rulesets-and-approvals.md)
- [Review ⟷ Gate Interface](../interfaces/review-gate.md)
- [Core ⟷ Gate Interface](../interfaces/core-gate.md)
- [Core ⟷ Review Interface](../interfaces/core-review.md)
- [Run ⟷ Gate Interface](../interfaces/run-gate.md)
- [Platform ⟷ Auth Interface](../interfaces/platform-auth.md)
- [ADR-0002: External Runner Seam & OIDC Auth](0002-external-runner-seam-and-oidc-auth.md)
- [ADR-0006: Bounded Nested Organizations & Team Overlays](0006-nested-orgs-and-team-overlays.md)
