# Plan of Action: PR Approvals, Rulesets, Bypasses & Compliance Audit

This plan maps what is **already ready**, what is **partially ready**, and what **must be built** across `stravin-dev/core` and `stravin-dev/platform` to deliver hierarchical **Branch**, **Tag**, and **Push** rulesets across **Repository**, **Organization**, and **Parent Organization** scopes, composable pull request approvals with agent separation of duties, trusted status-check rules (`SUCCESS` / `SKIPPED` / `NEUTRAL`), scoped bypasses, and externally anchored Rule Insights per [ADR-0007](../adr/0007-pr-approvals-rulesets-bypasses-and-audit.md).

!!! info "Ordering principle (Revision 2)"
    Core enforcement on **every** ref-write path and the **immutable, anchored audit** path land **before** any bypass ships. Bypass stays behind the `rulesets.bypass_enabled` flag until Phases 0, 3, and 4 are live and `rule.bypassed` alerting is verified end to end.

!!! info "Performance gates (Revision 3)"
    Every cutover is gated on the [ADR-0007 §8](../adr/0007-pr-approvals-rulesets-bypasses-and-audit.md) latency budgets and benchmarks. Most importantly, `make load-test` with active Push, Branch, and Tag rulesets must sustain `>= 100 req/s` with 0 errors before Phases 4 and 6 ship.

---

## 1. System Readiness Audit (Current Codebase Ground Truth)

### 1.1 Readiness Summary by Subsystem

| Subsystem | Status | Already Ready | Gaps / Not Ready Yet |
| :--- | :--- | :--- | :--- |
| **`stravin-auth`** (`platform/internal/auth`) | **Mostly Ready** | Coarse RBAC hierarchy (`read < write < maintainer < admin < owner`), single-query `GetEffectiveRole`, bounded nested orgs (`ancestor_ids`, `full_path`), cross-cutting teams (`auth.org_teams`, `auth.org_team_members`, `auth.team_role_bindings`), SSH/GPG key store. | 1. Batch principal RPC returning **per-scope** `effective_org_role` for each ancestor org (never descendant or repo bindings), repo role, team IDs, and `actor_kind`.<br>2. `ExpandTeamMembers`.<br>3. Signing-key resolve endpoint + `gpg_key.revoked` / `ssh_signing_key.revoked` events for Core's key cache.<br>4. `on_behalf_of` claim on agent tokens. |
| **`stravin-review`** (`platform/internal/review`) | **Partial** | PR lifecycle, review submission, inline threads + resolve, GPG/SSH signature verification, Core `GitData` client (`GetDiff`, `GetBlob`, `ListTree`, `MergeRefs`, `DeleteRef`), eligibility endpoint for Gate. | 1. `Review` lacks `commit_oid`, `tree_oid`, manual-dismissal fields.<br>2. No self-approval block, `last_pusher_id`, or `initiator_id`.<br>3. No `CODEOWNERS` parser/matcher (must cover every changed path via `ListChangedPaths`).<br>4. Direct merge calls `MergeRefs` itself (`service.go:693`); protected merges must move to Gate (`POST /v1/merges`).<br>5. No governed custom-property schemas or policy-relevant mutation guard (`POST /v1/rulesets/impact`).<br>6. Repo Settings `rulesets` persists inert JSON in `settings_json`. |
| **`stravin-run`** (`platform/internal/run`) | **Mostly Ready** | Temporal DAG execution, `ConclusionSuccess` + `ConclusionSkipped`, `app_id` + `runner_pool` verdict binding, `tree_oid` reuse, `STRAVIN_RUN` events, reusable `workflow_call` seam ([ADR-0005](../adr/0005-workflow-execution-and-runner-runtime.md)). | 1. Check-conclusion query per `(tenant_id, repo_id, commit_oid)` incl. `NEUTRAL`, `ACTION_REQUIRED`, `PENDING`.<br>2. **Workflow provenance** on every verdict (`workflow_path`, `workflow_source_oid`, `workflow_source`, `runner_pool`).<br>3. Resolve **required** workflows from the target branch for PRs on protected targets; `Approve and run trusted checks` for fork PRs.<br>4. Verdict binding on `check_binding_digest` instead of global `policy_version`. |
| **`stravin-gate`** (`platform/internal/gate`) | **Partial** | Temporal merge-queue workflows, speculative batches, `PolicyEvaluator`, `ValidateVerdictBinding`, `EligibilityProvider`, `STRAVIN_GATE` publisher. | 1. Flat `gate.branch_policies`; no categories, layers, or composition.<br>2. No `active` / `evaluate` / `disabled`.<br>3. Evaluator counts raw approvers only.<br>4. `VerdictConclusion` lacks `SKIPPED` / `NEUTRAL`.<br>5. No single merge executor or Merge Tokens (direct merge lives in Review).<br>6. No bypass model.<br>7. No audit log, chain, or anchoring.<br>8. No scope `PolicyData` publisher. |
| **`stravin-core`** (`stravin-dev/core`) | **Partial (not "Mostly Ready")** | Tier 1 `wazero` pre-receive engine (`HookHostABI` v2), `fail_mode: closed`, `ConfigureWasmHook` (Go facade), org-level hook binding (single `ORG#`), `stravin-relay` `ref.updated`, `GitData` gRPC. | 1. **`MergeRefs` and `DeleteRef` skip the hook entirely** (`gitdata_merge.go`, `gitdata_delete_ref.go`); `CreateCommitAndUpdateRef` must run it too.<br>2. `wirePushContext` carries only `actor_id`: no roles, teams, `actor_kind`, push options, or Gate authorization.<br>3. ABI lacks new-object enumeration, sizes in diffs, paging, native content rules, and signature status; branch creation diffs the whole tree.<br>4. Rejected pushes leave no record (no DynamoDB write, no event).<br>5. No ancestor hook chain (`ancestor_org_ids` on repo `META`).<br>6. No Merge Token verification.<br>7. No network Admin API for `ConfigureWasmHook`.<br>8. No native ruleset evaluator, `PolicyData` cache, or `ConfigureRulesetPolicy`; no path-only `ListChangedPaths`. |
| **`stravin-webhooks` & `stravin-notify`** | **Ready (Wiring Needed)** | `STRAVIN_GATE` consumers, HMAC-SHA256 delivery with DLQ, RBAC-filtered notifications. | Subscribe to `rule.bypassed`, `ruleset.enforcement_downgraded`, `audit.verification_failed` (high priority), `rule.exempted`, `audit.checkpoint`; make `rule.evaluated` opt-in per subscription. |
| **`stravin-web` (BFF + SPA)** (`platform/web`) | **Partial** | PR Detail layout, Merge Box shell, `RepoSettingsPage` tabs, Org settings shell. | Rules & Gate settings section aligned with [Settings](../ui/settings.md), merge-box requirement checklist, bypass modal, Rule Insights route outside Settings with auditor access ([UI spec](../ui/rulesets-and-approvals.md)). |

---

## 2. Phased Plan of Attack

```mermaid
flowchart LR
    P0["Phase 0\nCore Enforcement Track\n(all ref writes, PushContext v3,\nABI v3, Merge Tokens,\nhook.verdict, ancestor chain)"]
    P1["Phase 1\nReview & Auth Foundations\n(commit_oid, SoD, CODEOWNERS,\nper-scope roles, governed props)"]
    P2["Phase 2\nGate Branch MVP\n+ Single Merge Executor\n+ Merge-Box Checklist"]
    P3["Phase 3\nImmutable Audit &\nRule Insights\n(chain + anchor + verifier)"]
    P4["Phase 4\nPush-Time Enforcement\nCutover (Branch A1)"]
    P5["Phase 5\nScoped Bypasses\n(flagged until P3 + P4 live)"]
    P6["Phase 6\nTag & Push Rulesets\n+ Metadata Rules"]
    P7["Phase 7\nFull Rulesets UI\n(effective rules, impact preview)"]

    P0 --> P2
    P1 --> P2
    P0 --> P3
    P2 --> P3
    P0 --> P4
    P3 --> P4
    P3 --> P5
    P4 --> P5
    P4 --> P6
    P3 --> P6
    P5 --> P7
    P6 --> P7
```

Every phase also ships its `proto/` (`buf`) contract changes (`stravin.gate.v1`, `stravin.review.v1`, `stravin.auth.v1`, `stravin.core.v1`), `(tenant_id, id)` composite keys on every new table, and the matching interface-page updates.

### Phase 0: Core Enforcement Track (`stravin-dev/core`, runs in parallel with Phase 1)

**Goal:** Make Core able to enforce rulesets on **every** ref-write path with verified identity and safe limits. Tracked as its own Core issues and release train.

- **All ref-write paths:** run the hook chain on `MergeRefs`, `DeleteRef`, `CreateCommitAndUpdateRef`, and `AtomicRefCAS` with a synthesized `PushContext` (`operation` field).
- **`PushContext` v3:** verified principal claims (`actor_kind`, per-scope `org_roles[]`, `repo_role`, ancestor-owned `team_ids[]` capped at 128, `on_behalf_of`, `claims_epoch`), `push_options[]` (advertise `push-options` capability), and `gate_authorization`. Edge reads claims from its Valkey cache; `stravin-node` reads them from Auth-signed scoped tokens (RPCs) and stays Valkey-free.
- **Gate Merge Token verification:** cached Gate JWKS, transition pinning (`target_ref`, `expected_base_oid`, `result_oid`; no ancestry or tree checks, so `rebase` and 3-way `squash` land correctly), single-use `jti` via a DynamoDB conditional put inside the ref `TransactWriteItems`; `MERGE_TOKEN_REQUIRED` on protected targets.
- **Native ruleset evaluator:** one fleet-wide Go `RulesetEvaluator` over the ancestor chain, reading signed data-only scope `PolicyData` (with symbolic `~ALL` org targeting via `match_all: true` + exclusions) from a node RAM cache whose `5 s` pointer refresh loop is bounded to the active working set (LRU `5–15 min` idle window, batched `BatchGetItem` + jitter, 0 DynamoDB reads on warm pushes) and whose cold loads use per-`(tenant_id, scope_id)` `singleflight`; Wasm kept for custom hooks only.
- **Host capabilities (ABI v3):** `list_new_objects_v3` (tree-OID memoized), `evaluate_content_rules_v3` (native streaming pass with pre-compiled matchers), `diff_tree_v3` with sizes, paged `list_new_commits_v3`, `get_signature_status_v3` with an in-process revocation-aware signing-key cache and verification memoization; content pass and signature checks in a pool separate from the Wasm bulkhead.
- **Verdict outbox:** compact `verdict_summary` embedded on `RH#s` for accepted writes while `< 1 KB` (0 extra WCU; on multi-ref pushes, embedded on one `RH#s` or deduped by `verdict_id` in `stravin-relay` and spilled to `HV#` whenever `RH#s` would exceed `1 KB`), sharded `HV#` items for larger verdicts and for rejections (coalesced); `stravin-relay` publishes `stravin.core.<tenant>.<repo>.hook.verdict`; `ref.updated` carries `decision_id`.
- **Ancestor chain:** `ancestor_org_ids` on repo `META` (fed by auth lifecycle events) and all-must-allow chain evaluation.
- **Admin API:** authenticated HTTP/gRPC `ConfigureRulesetPolicy` (repo + org scope `PolicyData`, data only) alongside the existing `ConfigureWasmHook` for custom hooks.
- **`GitData.ListChangedPaths`:** path-only streaming diff (no hunks) for `CODEOWNERS` and Push-rule path coverage.
- **Exit Criteria:** Contract tests prove `MergeRefs`/`DeleteRef`/web commits are rejected by a deny-all policy; protected `AtomicRefCAS` without a valid token fails and a replayed `jti` fails; valid tokens land for `merge`, `rebase`, `fast_forward`, and 3-way `squash`; branch creation on a 200k-file repo evaluates only new objects within budget (ADR-0007 §8.2 benchmark 2a); every rejection produces exactly one `hook.verdict` event.

### Phase 1: Stravin Review & Auth Foundations

**Goal:** Complete, tamper-proof approval, separation-of-duties, `CODEOWNERS`, and governed-property facts.

- **Migrations (`platform/migrations/review/`):** `commit_oid`, `tree_oid`, manual-dismissal fields on `review.reviews`; `last_pusher_id` and `initiator_id` on `review.pull_requests`; `review.org_property_definitions` + `custom_properties_json` on `review.repositories`.
- **Review Service:**
    - Block self-approval by author **and** initiator (`422 ErrSelfApprovalForbidden`); record `actor_kind` on reviews.
    - Manual dismissal endpoint enforcing `restrict_review_dismissals`; no physical dismissal on push.
    - `CODEOWNERS` parser/matcher reading from the target branch over `GitData.ListChangedPaths` (fail closed above `100,000` paths), with the immutable match cache keyed by `(tenant_id, repo_id, codeowners_blob_oid, base_oid, head_oid)` storing `matched_owner_groups[]`, `matched_path_count`, and a bounded sample of `5–10` paths per group (`24 h` TTL + LFU, `< 10 KB` per entry), implicit ownership of `CODEOWNERS` files, unsatisfiable-group detection.
    - Eligibility reads for the merge executor: `review_state_rev` on every snapshot and `POST /v1/prs/eligibility:batch` for stacks.
    - Property edits restricted to the defining org's `admin`/`owner`; rename/move/default-branch/property mutations call Gate's impact check (stubbed to allow until Phase 2) and emit chained config audit events once Phase 3 lands.
- **Auth Service:** `ResolvePrincipalsForRepo` returning per-scope org roles, `ExpandTeamMembers`, signing-key resolve + revocation events, `on_behalf_of` on agent tokens, the `claims_epoch` key (O(1) claims-cache invalidation), ancestor-owned `team_ids[]` capped at 128, and claims embedded in `<= 60 s` scoped Core tokens.
- **Exit Criteria:** Tests verify author/initiator self-approval rejection, logical staleness by `commit_oid`, `CODEOWNERS` rename coverage across a 1,200-file diff, the `CODEOWNERS` large-diff benchmark (500 rules × 10,000 paths: `< 100 ms` cold, `< 2 ms` cached; ADR-0007 §8.2), and that a child-org owner does **not** receive `owner` for the parent org scope.

### Phase 2: Gate Branch MVP, Single Merge Executor & Merge-Box Checklist

**Goal:** Replace `branch_policies` with layered **Branch** rulesets for the MVP rule set, with Gate executing every protected merge.

- **MVP rule set:** repo + org **Branch** rulesets with `pull_request_approvals`, `code_owners_review`, `required_status_checks` (provenance binding, `SKIPPED`/`NEUTRAL`), `require_conversation_resolution`, `allowed_merge_methods`, `merge_queue` (singleton), plus `deletion` / `non_fast_forward` (enforced by the legacy hooks until Phase 4); `active` and `evaluate` modes. **No bypass.**
- **Migrations:** `gate.rulesets`, `gate.ruleset_rules`, `gate.merge_decisions` (operational, non-chained), `gate.repo_matched_rulesets` (materialized matching); auto-migrate `branch_policies`.
- **Gate Engine:** hierarchical resolver, composition rules and save-time validation (§1.5 of ADR-0007), `/v1/rulesets` CRUD with `If-Match` on the integer `policy_version`, `effective` endpoint, `POST /v1/rulesets/impact`.
- **Single merge executor:** `POST /v1/merges` + `DecideAndLand` (parallel fresh-fact reads incl. batch eligibility → digest → `ComputeMergeTree`, skipped on queue lands that reuse an unchanged-base speculative commit → Merge Token → `policy_version` re-check → `AtomicRefCAS`), shared by queue lands, with per-PR evaluation inside `FULL_STACK_ATOMIC` groups.
- **Merge-box evaluation cache:** viewer-independent Valkey key `(tenant_id, repo_id, pr_id, base_oid, head_oid, ruleset_set_version, review_state_rev, checks_state_rev)` with Review passing `review_state_rev` / `base_oid` / `head_oid` in the request and Gate maintaining Valkey `checks_state_rev` / `ruleset_set_version` pointers via its NATS consumers (1 Valkey RTT, 0 Review/Run RPCs on hits), per-viewer bypass overlay, `(pr_id, base_oid, head_oid)` `singleflight` + trailing-edge coalescing (ADR-0007 §4.7).
- **Review:** protected direct merges call `POST /v1/merges`; Review keeps `MergeRefs` only for unprotected refs; remove the `len(RequiredChecks) > 0` hard block.
- **Web (moved here from the old UI phase):** merge-box requirement checklist (grouped by requirement with provenance, `Evaluate` shown in info styling) so `evaluate` mode is visible as soon as it ships.
- **Downstream doc (tracked):** update [Pull Requests UI](../ui/pull-requests.md) to the new merge-box contract (requirement checklist, Gate-executed merge, *"Merging is temporarily unavailable"* state) in this phase.
- **Hook continuity:** migrated `branch_policies` keep compiling to the existing hook format; new push-time rules show *"Not enforced on push yet"*.
- **Exit Criteria:** Table-driven tests for root + parent + repo layering, *1 `CODEOWNERS` + 2 maintainers* (overlapping and distinct), agent approvals excluded by default, check spoofing via a PR-modified workflow rejected, empty merge-method intersection rejected at save, a concurrent push between evaluate and land aborting the land with no audit row, and `DecideAndLand` / `evaluate` meeting the ADR-0007 §8.1 budgets (queue land `< 80 ms` p99; evaluate hit `< 15 ms` p99).

### Phase 3: Immutable Audit & Rule Insights

**Goal:** Auditor-ready, tamper-evident record of every terminal decision and policy-relevant change, verifiable outside Gate's database.

- **Migrations:** `gate.rule_evaluations` (`enforced_result`, `shadow_result`, normalized `ruleset_results_json`, 16 chains per repo partitioned by `fnv64a(event_id)`, the four ADR-0007 §4.1 indexes), `gate.ruleset_audit_log` (chained per scope), `gate.audit_chain_heads` (appender lease, `last_verified_seq`, `last_verified_hash`), monthly partitions, retention and legal-hold metadata.
- **Audit appender:** asynchronous, batched single writer per chain (`<= 500` events or `50 ms` per batch; deduplicates against already-committed IDs before computing SHA-256 chain links, re-linking on retry conflict; one multi-row `INSERT` + one head `UPDATE`; ACKs JetStream `hook.verdict` messages only after the batch Postgres transaction commits) draining `LANDED` decisions, Core `hook.verdict` (accepted, rejected, deferred, shadow), and config mutations including property, rename, move, default-branch changes. Routine passes on unprotected refs go to the cold audit sink unless `audit_all_passed_pushes` is on. Merge-box dry runs are never persisted.
- **Anchoring & verification:** 5-minute Merkle checkpoints signed by a per-tenant KMS key into an Object Lock (compliance mode) bucket + `audit.checkpoint` event; hourly **incremental** verifier over `(last_verified_seq, checkpoint_seq]` with `last_verified_at` / `checkpoint_id`; full recomputation only for compliance exports.
- **Query API:** `GET /v1/repos/{repo_id}/rule-insights`, `GET /v1/orgs/{org_id}/rule-insights` (descendants included), export (`csv` / `json`), gated by `audit:view` (admins or team bindings) rather than settings access.
- **Events:** `rule.evaluated` (opt-in webhook delivery), `ruleset.enforcement_downgraded`, `audit.verification_failed`.
- **Web:** Rule Insights at `/{org_path}/-/insights/rules` and `/{org_path}/{repo}/-/insights/rules`.
- **Downstream docs (tracked):** update [External Webhooks](../interfaces/external-webhooks.md) and [Platform ⟷ Notify](../interfaces/platform-notify.md) with the `rule.evaluated`, `rule.bypassed`, `rule.exempted`, `ruleset.enforcement_downgraded`, `audit.verification_failed`, and `audit.checkpoint` events in this phase.
- **Exit Criteria:** E2E tests verify chain integrity, detection of a rewritten row by the verifier against the anchored checkpoint, a rejected push appearing as `push_rejected`, a *disable → merge → re-enable* sequence producing a downgrade alert, and the audit chain contention benchmark (500 req/s `main`-targeted rejections + 20 merges/s: 0 lock timeouts, `< 10 ms` p99 `DecideAndLand` DB latency, `< 5 s` audit lag; ADR-0007 §8.2).

### Phase 4: Push-Time Enforcement Cutover (Branch A1)

**Goal:** Gate publishes scope `PolicyData` for Branch ref-lifecycle rules and Core's native evaluator enforces them on every ref-write path.

- **Gate publisher:** per-scope, data-only `PolicyData` (no code compiled, symbolic actor references, symbolic `~ALL` org targeting via `match_all: true` + exclusions), published via the Core Admin API `ConfigureRulesetPolicy`, `bundle_sha256` recorded in the config audit log.
- **Cutover:** per-repository switch from legacy hooks to the native chain; legacy hooks removed only after a repository's chain is verified live.
- **Exit Criteria:** `deletion` / `non_fast_forward` / `creation` / `update` enforced identically via `receive-pack`, `DeleteRef`, web commits, and `MergeRefs`; role changes take effect within the claims TTL without republishing; `make load-test` (10 agents, 0 devs, 5 min) with active root-org Push + Branch + Tag rulesets sustains `>= 100 req/s` with 0 errors and `< 5%` p99 push-latency regression (ADR-0007 §8.2 benchmark 1).

### Phase 5: Scoped Bypasses & Break-Glass (behind `rulesets.bypass_enabled`)

**Goal:** Per-rule bypass with digest-bound acknowledgment, honest auditing, and no cross-scope escalation.

- **Gate bypass evaluator:** `inherit` / `override` (replace) / `none`; actor scope semantics (`org_role` at the owning scope, `repo_role` only on repo rulesets, teams owned at or above scope, `exempt` for apps only with `exempt_reason`); per-rule intersection; author/initiator guard; mandatory digest on both bypass forms; **Bypass & Enqueue** vs **Bypass Queue & Merge Now**.
- **Core:** `always` push bypass requires `-o bypass-reason=` when configured; `pull_request_only` blocked on push.
- **Web:** bypass modal (danger styling, itemized rules, type-to-confirm `bypass N rule(s)` for every bypass), disabled-bypass explanations.
- **Exit Criteria:** Security tests prove bypassing `pull_request_approvals` never bypasses `deletion`; a child-org owner cannot satisfy a parent `org_role:owner` actor; an `always` actor cannot bypass approvals on their own PR; stale digest → `409`; missing reason → `422`; every bypass and exemption appears in Rule Insights with an alert.

### Phase 6: Tag & Push Rulesets + Metadata Rules

**Goal:** Ship the remaining categories once Core content evaluation and audit are live.

- Tag rules (`creation`, `update`, `deletion`, `required_signatures`, `tag_name_pattern`), Push rules (native content pass), and A4 metadata/signature rules, evaluated both in Core and in the Gate merge executor.
- **Exit Criteria:** A secret added and removed within one push is rejected; a 50 MiB blob is rejected without blob reads; large imports to unprotected branches defer rather than false-reject; the 100-commit × 100-rule content pass on a 200k-file repo stays `< 50 ms` and `make load-test` with all three categories active still sustains `>= 100 req/s` (ADR-0007 §8.2 benchmarks 1 and 2b).

### Phase 7: Full Rulesets UI

**Goal:** Complete editors and usability affordances per [Rulesets, PR Approvals & Rule Insights UI](../ui/rulesets-and-approvals.md).

- Rules & Gate settings at root org, sub-org, and repository scope; one row per rule with its own bypass control; **Effective rules** view; **evaluate impact preview** before switching to `Active`; refreshed mockups.
- **Exit Criteria:** Docker Compose E2E: create parent-org Push + Branch rulesets and repo Branch + Tag rulesets, verify merge blocked → approve + skipped conditional check → merge via Gate → inspect Rule Insights; verify break-glass bypass records justification, fires an alert, and verifies against the anchored chain.

### Future (no owning service yet)

- `required_deployments` and `code_scanning` stay schema-reserved until a producer service exists.

---

## 3. Locked-In Defaults

1. **Overlapping vs. Distinct Approvers (`distinct_from_codeowners`):** `false` by default, configurable per rule.
2. **Identical-Tree Preservation (`preserve_approvals_on_identical_tree`):** `false` by default; covers amends and re-signing only, and never overrides `require_last_push_approval`.
3. **Eligible Approver Kinds (`eligible_principal_kinds`):** `[human]` by default for approval and `CODEOWNERS` rules.
4. **Author / Initiator Bypass Guard (`bypass_disallowed_for_author`):** `true` by default for `pull_request_approvals` and `code_owners_review`.
5. **Audit Chain & Anchoring:** 16 chains per repository (partitioned by event ID), asynchronous batched append, routine unprotected-ref passes in cold audit (opt-in chaining via `audit_all_passed_pushes`), 5-minute anchored checkpoints, hourly incremental verification, 7-year default retention.
6. **Gate Outage Behavior:** protected-ref merges fail closed.
