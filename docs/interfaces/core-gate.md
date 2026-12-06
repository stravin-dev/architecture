# Stravin Core ⟷ Stravin Gate

This specification defines the contract between **Stravin Core** (bare Git storage engine) and **Stravin Gate** (serialized merge queues, branch protection, policy checks, and agent guardrails).

## 1. Boundary & Ownership

| Concern | Source of Truth | Private Implementation Details (Never Crosses Boundary) |
| :--- | :--- | :--- |
| **Synchronous push enforcement (native ruleset evaluator + `wazero` Wasm runtime for custom hooks), atomic DynamoDB Ref-CAS, `failover_epoch` fencing** | **Stravin Core** | Native `RulesetEvaluator`, `PolicyData` RAM cache, `wazero` module LRU cache, Wasm bulkhead semaphore and separate content-pass pool, DynamoDB `TransactWriteItems` (<= 45 refs), `stravin-ctrl` lease state |
| **Branch protection policy definitions, published scope `PolicyData` documents (vNext; legacy compiled `.wasm` bundles until the Phase 4 cutover), merge-queue state machine, speculative batch ordering** | **Stravin Gate** | Queue scheduler, speculative tree planner, policy publisher, approval/check rule engine |
| **Speculative merge refs (`refs/stravin/gate/{queue_id}/{entry_id}`)** | **Stravin Core** (storage) / **Stravin Gate** (lifecycle) | Core stores refs like any other Git ref; Gate creates, updates, and garbage-collects them |
| **Protected-ref writes (`refs/heads/main`, release branches)** | **Stravin Core** (enforces on every ref-write path) / **Stravin Gate** (authorizes via Gate Merge Token + published ruleset `PolicyData`) | A service identity alone never authorizes a protected write: Core requires a valid, single-use Gate Merge Token pinned to the evaluated transition ([ADR-0007](../adr/0007-pr-approvals-rulesets-bypasses-and-audit.md) §0) |

## 2. Interaction Flow

```mermaid
sequenceDiagram
    participant Gate as Stravin Gate (Temporal Workflows)
    participant Admin as Stravin Core (admin / S3 + DDB)
    participant Node as Stravin Core (stravin-node)
    participant Ctrl as Stravin Core (stravin-ctrl)

    Note over Gate,Admin: Policy Publishing (on ruleset change, vNext ADR-0007)
    Gate->>Admin: ConfigureRulesetPolicy (signed scope PolicyData, data only) -> advance scope pointer
    Admin-->>Gate: Published (bundle_sha256, fail_mode=closed)

    Note over Gate,Node: Speculative Merge & Atomic Commit
    Gate->>Ctrl: GET /v1/lease/status (verify home_region & failover_epoch)
    Ctrl-->>Gate: {mode: ACTIVE, epoch: 3}
    Gate->>Node: Create speculative merge commit on refs/stravin/gate/{q}/{entry}
    Node-->>Gate: speculative_commit_oid + tree_oid

    Note over Gate: Wait for Stravin Run verdicts (see run-gate.md)
    Note over Gate: DecideAndLand reuses speculative_commit_oid when base is unchanged

    Gate->>Node: Atomic Ref-CAS refs/heads/main (old_oid -> merged_oid, expected_epoch=3, merge_token)
    Node->>Node: Verify Gate Merge Token (local JWKS, target_ref + old/new OID pin)
    Node->>Node: Native ancestor ruleset chain (PushContext v3, PolicyData RAM cache) || S3 PutObject
    Node->>Node: DynamoDB TransactWriteItems (Ref-CAS + RH#s w/ verdict_summary + MS#m + JTI# conditional put)
    Node-->>Gate: 200 OK (committed_oid, ulid) or REF_CONFLICT / EPOCH_CONFLICT
```

## 3. Auth, Tenancy & Trust Boundary

- **Cilium eBPF Transport & Network Policy:** Gate communicates with `stravin-edge`, `stravin-node` (`GateOps`), `stravin-ctrl`, and NATS JetStream over **Cilium (eBPF)** transparent WireGuard/SPIFFE mTLS with `CiliumNetworkPolicy` allowlists (or app-level TLS 1.3 mTLS locally).
- **Mandatory App-Level Tenancy Check:** Cilium verifies workload identity, NOT `tenant_id`. Every `GateOps` RPC, `stravin-ctrl` query, and Gate JetStream consumer MUST verify `tenant_id` in constant time in application code.
- **Gate Merge Principal:** Gate authenticates to `stravin-edge` / `stravin-node` with a dedicated per-tenant service identity `actor_id = "svc:stravin-gate"` and short-lived scoped token (`scopes: ["git:read", "git:write:gate-refs", "git:write:protected"]`, `exp <= 5m`). *vNext (ADR-0007):* `git:write:protected` alone is no longer sufficient; every protected-ref transition also carries a Gate Merge Token (§4.4). `svc:stravin-gate` is an implicit system principal and never appears in ruleset bypass lists.
- **Hermetic Wasm Boundary (Implemented in Core v1.12.x):** Gate compiles branch-protection rules (protected ref globs, allowed pusher `actor_id`s, linear-history / signed-commit / path-restriction checks) into a pure WebAssembly module uploaded via `admin.Service.ConfigureWasmHook`. Because `stravin-node` executes Tier 1 Wasm with **zero network and zero disk access**, Core enforces Gate's protection policy at line speed (~1–10 ms) without ever making a synchronous network RPC back to Gate during `git push`.
- **Fail-Closed Guarantee:** Gate MUST configure its protection Wasm hooks with `fail_mode: "closed"` (`ddb.FailModeClosed`) so a Wasm timeout (`50 ms` default / `250 ms` max) or memory cap (`16–64 MB`) rejects the push rather than bypassing branch protection.
- **Control-Plane Fencing (`stravin-ctrl`):** Gate queries `stravin-ctrl` using Bearer `AdminToken` (read-only `/v1/lease/status`) to observe regional `failover_epoch` and `write_state` (`ACTIVE` | `DRAINING` | `READ_ONLY`).
- **Post-Quantum Crypto-Agility:** Gate merge/policy signing envelopes (`alg`/`kid`), S3-backed `PolicyData` storage, header size limits, and pod-to-pod HNDL transport posture follow [Post-Quantum Cryptography (PQC) Readiness & Crypto-Agility](../security/post-quantum-readiness.md).

## 4. Synchronous Interfaces

### 4.1 Tier 1 Wasm Hook Deployment & `HookHostABI` — *Implemented in Core v1.12.x*

Gate deploys policy `.wasm` binaries via `internal/admin.Service.ConfigureWasmHook` (Go facade / `stravin-admin` CLI today; HTTP/gRPC Admin API in vNext), storing binaries at `s3://git-objects-{region}/hooks/{wasm_sha256}.wasm` and binding them under `PK=T#{tenant_id}#REPO#{repo_id}, SK=HOOKS` (with optional org-level inheritance at `T#{tenant_id}#ORG#{org_id}`).

Inside `wazero`, Gate's `.wasm` module imports the `"stravin"` host module (`internal/hooks/wasm/abi.go`):

- `get_push_context(outPtr, outCap) -> int32`: Returns JSON `wirePushContext` (`tenant_id`, `repo_id`, `org_id`, `actor_id`, `object_format`, `updates: [{ref, old_oid, new_oid}]`).
- `list_new_commits_v2(oldPtr, oldLen, newPtr, newLen, limit, outPtr, outCap) -> int32`: Dual-hash (40-hex SHA-1 or 64-hex SHA-256) commit walk (default cap 1,000 commits).
- `diff_tree_v2(oldTreePtr, oldTreeLen, newTreePtr, newTreeLen, limit, outPtr, outCap) -> int32`: Dual-hash tree diff (default cap 1,000 entries, max 10,000).
- `read_blob_chunk_v2(blobPtr, blobLen, offset, maxBytes, outPtr, outCap) -> int32`: Chunked blob read (default cap 10 MiB total).
- `set_verdict(decision, msgPtr, msgLen) -> int32`: Emits `0` (`ALLOW`), `1` (`REJECT`), or `2` (JSON `HookVerdict` with per-ref `ref_verdicts`).

### 4.2 Regional Lease & Fencing Inspection — *Implemented in Core v1.12.x*

`stravin-ctrl` (`internal/ctrl/http.go`) exposes:

- `GET /v1/lease/status` — Returns active regional lease mode (`ACTIVE`, `DRAINING`, `READ_ONLY`) and current `failover_epoch`. Gate pauses merge attempts immediately if `write_state != ACTIVE`.

### 4.3 Atomic Server-Side Merge & Ref-CAS API — *Proposed Core Extension (vNext)*

Today Gate can perform speculative merges and protected-branch pushes over Smart HTTP `git-receive-pack` (backed by Core's atomic Ref-CAS). To eliminate full clones in Gate workers and pass explicit `expected_epoch` fencing, Core vNext adds:

```protobuf
syntax = "proto3";
package stravin.core.v1;

service GateOps {
  rpc ComputeMergeTree(ComputeMergeTreeRequest) returns (ComputeMergeTreeResponse);
  rpc AtomicRefCAS(AtomicRefCASRequest) returns (AtomicRefCASResponse);
}

message ComputeMergeTreeRequest {
  string tenant_id = 1;
  string repo_id = 2;
  string base_oid = 3;         // current target branch or prior speculative commit
  repeated string head_oids = 4; // 1 for single PR, N for stacked-diff group
  string strategy = 5;         // "merge" | "squash" | "rebase"
  string target_ref = 6;       // e.g. "refs/stravin/gate/main/qe_01JDF..."
  string commit_message = 7;
  Signature author = 8;
  Signature committer = 9;
}

message ComputeMergeTreeResponse {
  bool conflict = 1;
  repeated string conflict_paths = 2;
  string merge_commit_oid = 3;
  string merge_tree_oid = 4;
}

message AtomicRefCASRequest {
  string tenant_id = 1;
  string repo_id = 2;
  uint64 expected_epoch = 3;   // must match repo META failover_epoch
  string idempotency_key = 4;
  repeated RefTransition updates = 5; // max 45 (ddb.MaxAtomicPushRefs)
  string merge_token = 6;      // vNext (ADR-0007): required for protected-ref transitions
}

message RefTransition {
  string ref_name = 1;
  string old_oid = 2;
  string new_oid = 3;
}
```

### 4.4 Ruleset Enforcement Contract (ADR-0007) — *Proposed Core Extension (vNext)*

[ADR-0007](../adr/0007-pr-approvals-rulesets-bypasses-and-audit.md) §0 and §5 require the following Core changes before Gate can rely on push-time ruleset enforcement:

- **Hook on every ref-write path:** `receive-pack`, `GitData.MergeRefs`, `GitData.DeleteRef`, `GitData.CreateCommitAndUpdateRef`, and `GateOps.AtomicRefCAS` all run the hook chain with `PushContext.operation` set accordingly. Today `MergeRefs` and `DeleteRef` skip the hook entirely.
- **Gate Merge Token:** an Ed25519/ES256 JWT signed by Gate's per-tenant merge key (Gate JWKS, cached by Core) with claims `tenant_id`, `repo_id`, `target_ref`, `expected_base_oid`, `evaluated_head_oid`, `result_oid`, `decision_id`, `evaluated_policy_digest`, `jti`, `exp <= 60s`. Core verifies the signature locally, that `target_ref` matches, and that the transition equals `expected_base_oid -> result_oid`. Single use is enforced by a conditional `PutItem` (`PK = T#{tenant_id}#JTI#{jti}`, `attribute_not_exists`, DynamoDB TTL = `exp + 60 s`) inside the **same** `TransactWriteItems` as the ref CAS (no Valkey on `stravin-node`, no extra round trip). Core does **not** check commit ancestry or trees: `result_oid` comes from Gate's trusted `ComputeMergeTree` (or the reused speculative commit) and is pinned in the signed single-use token, which is correct for `merge`, `rebase` (new commit OIDs), `fast_forward`, and 3-way `squash` (tree = `merge_tree(base, head)`) alike. `evaluated_head_oid` is an audit and correlation claim only. A valid token also skips principal-claims resolution (`svc:stravin-gate` + `gate_authorization`). Only then is `gate_authorization.verified = true` passed to the hook. Protected targets without it fail with `MERGE_TOKEN_REQUIRED`.
- **`PushContext` v3 (`get_push_context`):** adds `operation`, `principal` (`actor_id`, `actor_kind`, `on_behalf_of`, per-ancestor-scope `org_roles[]`, `repo_role`, `team_ids[]` (only teams owned by the repo's org or ancestors, capped at 128 with `team_ids_truncated`), `claims_epoch`), `push_options[]`, and `gate_authorization`. On the wire protocol, `stravin-edge` resolves claims from its Valkey-cached `stravin-auth` snapshot (TTL `<= 60 s`, key `auth:claims:{tenant}:{principal}:{claims_epoch}:{repo_id}` so revocations and role changes invalidate in O(1) with one `INCR`) and forwards them edge → node in a workload-signed header. On RPCs, claims ride in the Auth-signed scoped Core token (lifetime `<= 60 s`), verified by `stravin-node` against the cached Auth JWKS. `stravin-node` stays Valkey-free. Policy documents reference roles and teams symbolically, so role changes never require republishing.
- **Ancestor ruleset chain & native evaluator (decision):** Core evaluates `[root_org, parent_orgs..., direct_org, repo]` scope policies, all-must-allow, resolved from `ancestor_org_ids` stored on repo `META` (maintained from auth lifecycle events). Built-in rulesets run in one fleet-wide native Go `RulesetEvaluator` from signed, data-only scope `PolicyData` documents (published via the Admin API `ConfigureRulesetPolicy`), cached in node RAM by `(tenant_id, scope_id, bundle_sha256)`. A `5 s` background loop refreshes pointers only for the node's **active working set** (scopes touched within an LRU-bounded `5–15 min` idle window) via batched `BatchGetItem` + jitter, and cold loads are wrapped in per-`(tenant_id, scope_id)` `singleflight`, so a warm push does **0** extra DynamoDB reads, **0** Wasm compiles, and never takes the Wasm bulkhead. Org `PolicyData` carries matched repositories using symbolic `~ALL` targeting (`match_all: true` + exclusions) or explicit `repo_id` sets; Gate republishes data on selector changes. Wasm (ABI v3) remains for custom tenant hooks only. This replaces the "chain **or** flattened bundle" open question.
- **Host capabilities (ABI v3):** `list_new_objects_v3` (objects new to the repository with path, mode, size; tree-OID memoized path attribution), `evaluate_content_rules_v3` (native streaming Push-rule pass with pre-compiled hash-set / radix-trie / linear-time glob matchers, bounded by pack size, not diff entry count), `diff_tree_v3` with `size_bytes`, paged `list_new_commits_v3`, and `get_signature_status_v3` (native verification against an in-process, revocation-aware signing-key cache with `(commit_oid, key_fingerprint, key_rev_epoch)` memoization). The content pass and signature checks run in a bounded pool separate from the Wasm bulkhead. Over-cap behavior per rule family follows ADR-0007 §5.4.
- **Push options:** receive-pack advertises `push-options` so `-o bypass-reason=` reaches the hook.

```protobuf
message HookVerdictRecord {           // verdict_summary on RH#s (accepted, < 1 KB) or sharded HV# item -> stravin-relay -> hook.verdict
  string tenant_id = 1;
  string repo_id = 2;
  string verdict_id = 3;              // ULID
  string operation = 4;               // receive_pack | web_commit | delete_ref | merge_refs | atomic_ref_cas
  string decision = 5;                // ALLOW | REJECT
  repeated RefTransition updates = 6;
  string actor_id = 7;
  string actor_kind = 8;
  repeated RuleOutcome rule_outcomes = 9;   // rule_id, result (PASS|FAIL|BYPASSED|EXEMPT|DEFERRED|EVALUATE_*), bypass attribution
  repeated string bundle_sha256 = 10;      // one per scope PolicyData in the evaluated chain
  repeated string push_options = 11;
  string decision_id = 12;            // set when a Gate Merge Token authorized the write
  uint32 coalesced_count = 13;        // identical rejections within 1 s
  bool protected_ref = 14;            // any updated ref is covered by an active PR/ref rule (drives Gate's audit tier)
}
```

**Verdict storage (no extra WCU on routine pushes):** for an accepted write, Core embeds a compact `verdict_summary` attribute on the `RH#s` ref-history item it already writes in the ref transaction whenever that item stays `< 1 KB` (0 extra items, 0 extra WCU). On multi-ref pushes (`N > 1` refs in one `TransactWriteItems`), `verdict_summary` is embedded on one `RH#s` item (or deduped by `verdict_id` in `stravin-relay`) and spills to a sharded `HV#` item whenever `RH#s` would exceed `1 KB`. Larger verdicts and every rejection use a separate `HV#` item whose partition key is sharded like `RH#s`: `PK = T#{tenant_id}#REPO#{repo_id}#HV#{fnv64a(verdict_id) % S}`, `SK = HV#{verdict_id}`, so one busy repository never concentrates verdict writes on a single partition.

## 5. Asynchronous Events & Streams

### 5.1 Core -> Gate: Protected-Ref Drift Notifications (`STRAVIN_CORE` JetStream)

- **Implemented in Core v1.12.x (`internal/hooks/async/dispatcher.go`):** `stravin-hook` currently emits flat signed HTTP `push` webhooks for protected branches (`refs/heads/main`, etc.).
- **Proposed Core Extension (vNext — NATS JetStream):** `stravin-relay` (renamed from `stravin-hook` in `vNext`) publishes to `STRAVIN_CORE` on `stravin.core.<tenant_id>.<repo_id>.ref.updated` with `Nats-Msg-Id: <idempotency_key>` and W3C `traceparent` headers. Gate binds durable pull consumer `gate-core-drift` on `stravin.core.*.*.ref.updated`.
- **Why Gate Subscribes & Temporal Workflows:** If an authorized bypass push (e.g., break-glass admin push) or a `stravin-ctrl` failover rewind mutates `refs/heads/main` out-of-band, Gate receives `core.ref.updated` with `(ref, oid, prev_oid, epoch)` and delivers a signal to its active **Temporal** merge-queue workflow, which immediately invalidates in-flight speculative queue entries built on the stale base and rebuilds the speculative chain from the new `oid`. Gate executes `GateOps` (`ComputeMergeTree`, `AtomicRefCAS`) as idempotent Temporal activities fenced by `idempotency_key`, `old_oid`, and `expected_epoch`. **Stravin Core** remains permanently Temporal-free.

### 5.2 Core -> Gate: Hook Verdicts (`STRAVIN_CORE` JetStream) — *Proposed Core Extension (vNext, ADR-0007)*

- `stravin.core.<tenant_id>.<repo_id>.hook.verdict` carries a `HookVerdictRecord` (§4.4) for every accepted write evaluated by a ruleset, every rejected write, and every deferred or shadow outcome. Accepted writes record it in the **same** `TransactWriteItems` as the ref update (embedded `verdict_summary` on `RH#s`, or a sharded `HV#` item when larger); rejections store a sharded `HV#` item with a single `PutItem` before the rejection returns (fail closed if that write fails, plus a best-effort direct NATS publish and alert). `stravin-relay` streams both forms at-least-once with `Nats-Msg-Id = verdict_id`.
- Gate binds durable consumer `gate-core-verdicts` and hands each record to its asynchronous audit appender ([ADR-0007](../adr/0007-pr-approvals-rulesets-bypasses-and-audit.md) §4.3), which deduplicates candidates before SHA-256 chain linking and ACKs JetStream messages **only after** the batch Postgres transaction commits. Protected-ref writes and every non-routine outcome are chained into `gate.rule_evaluations` (`push_rejected`, `direct_push`, `tag_push`, `ref_delete`, `web_commit`); routine passes on unprotected refs go to the cold audit sink unless the root org enables `audit_all_passed_pushes` (§4.1).
- `ref.updated` additionally carries `decision_id` when a Gate Merge Token authorized the write, so Gate reconciles merges whose audit append was interrupted.

## 6. Shared Data Contracts & Identifiers

- **Speculative Ref Namespace:** `refs/stravin/gate/{target_branch_slug}/{queue_entry_id}` — isolated from user branches (`refs/heads/*`) and Review refs (`refs/stravin/pr/*`).
- **Atomic Batch Limit:** `AtomicRefCAS` inherits Core's hard DynamoDB transaction limit of **45 refs per transaction** (`ddb.MaxAtomicPushRefs = 45`). Stacked merges exceeding 45 simultaneous ref updates must be split or use a single target branch update plus async cleanup of speculative refs.
- **Policy Bundle Digest (reconciled with ADR-0007 §7.3):** `bundle_sha256` is the SHA-256 of one published scope `PolicyData` document (data only, no code) and is what Core reports in verdicts. (This was previously called `policy_version`.) `policy_version` now means the monotonic per-ruleset version in Gate, and `evaluated_policy_digest` is the composite digest Gate pins into Merge Tokens and audit rows.

## 7. Failure Modes, Timeouts & Idempotency

| Failure Scenario | Behavior & Degradation | Timeout / Retry Policy |
| :--- | :--- | :--- |
| **`REF_CONFLICT` on `AtomicRefCAS`** | Target branch moved concurrently (e.g., break-glass push). Gate does NOT blindly retry; it reads the new `head_oid` and resets speculative entries. | Non-retryable (`409` / `FAILED_PRECONDITION`). |
| **`EPOCH_CONFLICT` or `write_state != ACTIVE`** | Core regional failover or drain is in progress. Gate freezes the merge queue for the repo until `stravin-ctrl` reports `ACTIVE` at the new `failover_epoch`. | Poll `/v1/lease/status` with 2 s–30 s exponential backoff. |
| **Gate Wasm hook times out or OOMs on `stravin-node`** | Because `fail_mode: "closed"`, Core rejects the push and streams the error over Git side-band. Gate alerts on elevated hook errors and can roll back to the previous `wasm_sha256`. | Wasm timeout: 50 ms default, 250 ms hard cap. |
| **Orphaned speculative refs after Gate crash** | Gate runs a background sweeper deleting `refs/stravin/gate/*` entries not referenced by any active queue entry older than 1 hour. | Delete via zero-OID Ref-CAS (`old_oid -> ZeroOID`). |
| **Merge Token invalid, expired, reused, or transition mismatch** | Core rejects with `MERGE_TOKEN_REQUIRED` / `MERGE_TOKEN_INVALID`; Gate aborts the decision (no audit row) and re-evaluates from fresh facts. | Non-retryable for the same token; new decision required. |
| **Scope `PolicyData` cannot be loaded on a cold node cache** | Core rejects writes to the affected repository (`fail_mode: "closed"`) and alerts; warm nodes keep enforcing the last verified document until their next successful refresh. | Active working set (LRU `5–15 min` idle window) refreshed every `5 s` via batched `BatchGetItem` + jitter; cold loads deduplicated via per-`(tenant_id, scope_id)` `singleflight`. |
| **Inline evaluation budget exceeded** | Protected targets reject with `INLINE_EVALUATION_BUDGET_EXCEEDED` (land via PR); unprotected refs accept with `deferred_rule_ids[]` and Gate blocks merging that content until it passes. | Budget: `250 ms` hook + `500 ms` host content pass (tenant-configurable up to `2 s`). |

## 8. Meet-in-the-Middle Bridge Checklist

### Side A: Stravin Core Build Checklist

- [ ] Maintain dual-hash `HookHostABI` v2, `fail_mode: closed`, and `stravin-ctrl` lease/epoch endpoints (Implemented in Core v1.12.x).
- [ ] Expose HTTP/gRPC Admin API wrapping `internal/admin.Service.ConfigureWasmHook` for automated Gate policy deployment (vNext).
- [ ] Implement idempotent `stravin.core.v1.GateOps` (`ComputeMergeTree`, `AtomicRefCAS` with `expected_epoch`, `idempotency_key`, and app-level `tenant_id` check) on `stravin-node` (vNext).
- [ ] Publish `stravin.core.<tenant_id>.<repo_id>.ref.updated` to `STRAVIN_CORE` JetStream from `stravin-relay` (renamed from `stravin-hook` in `vNext`) (vNext).
- [ ] Run the hook chain on `MergeRefs`, `DeleteRef`, `CreateCommitAndUpdateRef`, and `AtomicRefCAS`; verify Gate Merge Tokens (DynamoDB `JTI#` conditional put in the ref transaction); ship `PushContext` v3, host capabilities (ABI v3), push options, the native `RulesetEvaluator` over the ancestor chain with the `PolicyData` RAM cache and `ConfigureRulesetPolicy`, the separate content-pass pool, and verdict records (`RH#s` `verdict_summary` / sharded `HV#`) + `hook.verdict` events (vNext, ADR-0007 Phase 0).
- [ ] Pass the ADR-0007 §8 benchmark gates (`make load-test` with active rulesets `>= 100 req/s`, 0 errors; 200k-file large-push microbenchmark) before the Phase 4 and Phase 6 cutovers.

### Side B: Stravin Gate Build Checklist

- [ ] Compile branch-protection rules into deterministic, zero-I/O Wasm modules targeting `"stravin"` `HookHostABI` v2 (`*_v2` exports for SHA-1 and SHA-256).
- [ ] Fence all merges with `expected_epoch`, execute `GateOps` as idempotent Temporal activities with deterministic `idempotency_key`s, and bind durable JetStream consumer `gate-core-drift` on `STRAVIN_CORE` to signal queue workflows on drift.
- [ ] Isolate all speculative refs under `refs/stravin/gate/*` and garbage-collect them on merge or eviction.
- [ ] Enforce `len(updates) <= 45` per atomic transaction.
- [ ] Publish per-scope, data-only ruleset `PolicyData` with symbolic actor references, mint Gate Merge Tokens inside `DecideAndLand` (reusing the speculative commit when the base is unchanged), and consume `hook.verdict` into Rule Insights through the asynchronous audit appender (ADR-0007).

### Shared Contract-Test Fixtures

- `fixtures/core-gate/policy-hook.wasm` + `fixtures/core-gate/hook-push-cases.json` — Sample Wasm policy module tested against `stravin-node` `Engine.Evaluate` for allowed Gate principal, rejected direct push, and SHA-256 repo.
- `fixtures/core-gate/atomic-ref-cas-conflicts.json` — `REF_CONFLICT` and `EPOCH_CONFLICT` response vectors.
- `fixtures/core-gate/merge-token-cases.json` — Valid token for each merge method (`merge`, `rebase`, `fast_forward`, 3-way `squash` onto a moved base), expired token, reused `jti` (conditional-put failure), mismatched `expected_base_oid` or `result_oid`, and missing token on a protected ref.
- `fixtures/core-gate/push-context-v3.json` — Claims vectors for human, agent (`on_behalf_of`), app, and child-org owner (no parent `owner` role) principals across all five `operation` values.
- `fixtures/core-gate/hook-verdict-records.json` — Accepted (embedded `verdict_summary` and spilled `HV#`), rejected (coalesced), deferred, and shadow `HookVerdictRecord` payloads.
