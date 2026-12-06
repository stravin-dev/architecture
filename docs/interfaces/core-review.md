# Stravin Core ⟷ Stravin Review

This specification defines the contract between **Stravin Core** (bare Git storage engine) and **Stravin Review** (pull requests, stacked diffs, inline review, and repository browser).

## 1. Boundary & Ownership

| Concern | Source of Truth | Private Implementation Details (Never Crosses Boundary) |
| :--- | :--- | :--- |
| **Git objects, packs, refs, `default_branch`, `object_format`** | **Stravin Core** | S3 pack layout, DynamoDB `RS#s`/`RH#s`/`MS#m` sharding, `stravin-node` NVMe cache, `stravin-pack` compaction |
| **PR lifecycle, review comments, approvals, stacked-diff topology (`base_ref` -> parent `head_ref`), draft state** | **Stravin Review** | Review SQL/document database, inline comment anchoring heuristics, UI notification preferences |
| **PR synthetic/head refs (`refs/stravin/pr/{pr_id}/head`, `refs/stravin/pr/{pr_id}/merge`)** | **Stravin Core** (storage) / **Stravin Review** (lifecycle) | Core stores refs via Ref-CAS; Review decides when to create, update, retarget, or clean them up |
| **Synchronous push guardrails (native ruleset evaluator + Tier 1 Wasm custom hooks)** | **Stravin Core** (execution on **every** ref-write path: receive-pack, `MergeRefs`, `DeleteRef`, `CreateCommitAndUpdateRef`) | Native `RulesetEvaluator` and `PolicyData` cache, `wazero` module cache, bulkhead semaphore; Review surfaces rejection messages to web-editor commits, merges, and deletions |

## 2. Interaction Flow

```mermaid
sequenceDiagram
    actor Dev as Developer / Agent
    participant Edge as Stravin Core (stravin-edge)
    participant Node as Stravin Core (stravin-node)
    participant Relay as Stravin Core (stravin-relay)
    participant NATS as NATS JetStream (STRAVIN_CORE)
    participant Review as Stravin Review

    Dev->>Edge: git push origin feature-branch (Smart HTTP/SSH)
    Edge->>Node: gRPC stravin.core.v1.GitWire/Stream (Cilium eBPF, 0 proxy hop)
    Node->>Node: Index pack + S3 PutObject || Wasm pre-receive
    Node->>Node: DynamoDB TransactWriteItems (RS + RH + MS)
    Node-->>Dev: Push ACK (new commit_oid)

    Note over Node,Relay: DynamoDB Streams transactional outbox (RH#s INSERT)
    Relay->>NATS: Publish stravin.core.<tenant>.<repo>.ref.updated (Nats-Msg-Id, traceparent) [vNext]
    NATS-->>Review: Durable consumer delivery (review-core-refs)
    Review->>Review: Match branch to open PRs / stacked diffs
    Review->>Node: gRPC GitData.CompareDiff(base_oid, head_oid) [vNext]
    Node-->>Review: Changed paths, hunks, merge_base_oid
    Review->>Review: Re-anchor inline comments & update PR revision

    opt Web UI Edit / PR Branch Update / Branch Deletion / Merge to a ref with no active PR rules
        Review->>Edge: git-receive-pack or gRPC GitData.CreateCommitAndUpdateRef / DeleteRef / MergeRefs [hook chain runs]
        Edge-->>Review: Committed new_oid, REF_CONFLICT, or hook REJECT
    end
    Note over Review,Node: Merges to ruleset-protected refs go through Gate POST /v1/merges (see review-gate.md §4.2)
```

## 3. Auth, Tenancy & Trust Boundary

- **Cilium eBPF Transport & Network Policy:** Internal gRPC and HTTP calls between Review and Core traverse **Cilium (eBPF)** transparent WireGuard/SPIFFE mTLS with `CiliumNetworkPolicy` allowlists (zero sidecar proxy hop on Core's 256 MiB Git streams; `stravin-edge` retains Go HRW `(tenant_id, repo_id)` pinning via headless Kubernetes Service).
- **Mandatory App-Level Tenancy Check:** Cilium verifies workload identity, NOT `tenant_id`. Every Core RPC/HTTP handler and every Review JetStream consumer MUST verify `tenant_id` in constant time in application code (matching `edge.AuthorizeTenant` in Core `v1.12.x`).
- **Git Wire Operations (Implemented in Core v1.12.x):** Review authenticates to `stravin-edge` over Smart HTTP (`Authorization: Bearer <token>`) or SSH. Core `v1.12.x` enforces `edge.AuthorizeTenant` so a Review credential minted for `tenant_id=acme` can never read or write another tenant's repo.
- **Scoped Service Tokens (Proposed Core Extension vNext):** Review exchanges end-user session identity for short-lived (5-minute) Core tokens containing `tenant_id`, `repo_id`, `actor_id` (original human/agent ID for audit and Wasm `PushContext.actor_id`), `actor_kind`, `on_behalf_of` (agent sessions), and `scopes` (`git:read`, `git:write:pr-refs`, `git:write`). *vNext (ADR-0007 §5.1):* for ref-write RPCs the Auth-signed token also carries the `PushContext` v3 principal claims (per-scope `org_roles[]`, `repo_role`, ancestor-owned `team_ids[]` capped at 128, `claims_epoch`) and then lives at most `60 s`; `stravin-node` verifies it against the cached Auth JWKS, so the node needs no Valkey lookup ([Core ⟷ Gate](core-gate.md) §4.4). The Review service identity never stands in for the user in hook evaluation.
- **Git Data Read API (Proposed Core Extension vNext):** Service-to-service gRPC over Cilium eBPF mTLS (or app-level TLS 1.3 mTLS locally via `RequireAndVerifyClientCert`, matching `internal/rpc/auth.go`), carrying signed service JWTs plus mandatory metadata `x-stravin-tenant-id`, `x-stravin-repo-id`, `x-stravin-actor-id`, and `traceparent`.
- **Event Transport Auth:** In Core `v1.12.x`, direct HTTP webhooks are verified via `X-Stravin-Signature-256` (`async.VerifySignature`). In `vNext`, Review consumes from NATS JetStream over Cilium mTLS + scoped NATS credentials (`stravin.core.*.*.ref.updated`) and verifies envelope `tenant_id` against the subject token.

## 4. Synchronous Interfaces

### 4.1 Git Wire Protocol — *Implemented in Core v1.12.x*

Review uses Smart HTTP/SSH on `stravin-edge` for web-editor commits, branch creation/deletion, and fallback cloning:

- `GET /{tenant_id}/{repo_id}.git/info/refs?service=git-upload-pack|git-receive-pack`
- `POST /{tenant_id}/{repo_id}.git/git-upload-pack` (`Git-Protocol: version=2`)
- `POST /{tenant_id}/{repo_id}.git/git-receive-pack` (decompressed body cap `256 MiB`)
- Internal `stravin-edge` -> `stravin-node` transport: `/stravin.core.v1.GitWire/Stream` with codec `stravin-gitwire` and headers `x-stravin-tenant-id`, `x-stravin-repo-id`, `x-stravin-operation`, `x-stravin-git-protocol`, `traceparent`.

### 4.2 Git Data & Diff gRPC API (`stravin.core.v1.GitData`) — *Implemented in Core `v1.22.x`*

To render PR diffs, file browsers, blame, and stacked-diff base comparisons without cloning full repositories into Review pods, `stravin-node` (`internal/rpc/gitdata.go`) exposes the stateless `stravin.core.v1.GitData` gRPC service backed by its warm NVMe cache and S3 pack plane:

- **Implemented RPCs on `stravin-node`:**
    - `GetDiff` — Computes diff entries (`path`, `old_path`, `change_kind`, `mime_type`, `is_binary`, `old_blob_oid`, `new_blob_oid`, `old_size_bytes`, `new_size_bytes`, `additions`, `deletions`, text `hunks`).
    - `GetBlob` — Streams raw blob bytes by OID with bounded size limits (backing `stravin-web`'s sandboxed blob proxy and `stravin-review`'s file viewer).
    - `ListTree` — Lists repository tree entries for directory browsing and file-tree navigation.
    - `ListRefs` — Lists repository branches and tags (`refs/heads/*`, `refs/tags/*`).
    - `GetCommitLog` — Walks commit history for commit logs, latest-touching file commits, and `stravin-review`'s file blame API (`GET /v1/catalog/repos/{org}/{repo}/blame`, walking up to 100 path-touching commits in `internal/review/blame.go`).
    - `InitRepo` — Initializes a repository in Core storage when created via `stravin-review`.
    - `MergeRefs` — Performs server-side ref merges (`stravin-dev/core` `v1.20.0`). *Gap (ADR-0007):* currently skips the hook; vNext runs the hook chain (`operation: merge_refs`) and rejects ruleset-protected targets with `MERGE_TOKEN_REQUIRED` unless a Gate Merge Token is attached. Review uses it only for refs with no active PR rules.
    - `DeleteRef` — Deletes branches and tags (`refs/heads/*`, `refs/tags/*`, `stravin-dev/core` `v1.21.0`–`v1.22.0`). *Gap (ADR-0007):* currently skips the hook; vNext runs the hook chain (`operation: delete_ref`) so branch and tag `deletion` rules apply.

Reference Protobuf shape:

```protobuf
syntax = "proto3";
package stravin.core.v1;

service GitData {
  rpc GetRepoMeta(GetRepoMetaRequest) returns (RepoMetaResponse);
  rpc ListRefs(ListRefsRequest) returns (ListRefsResponse);
  rpc GetCommit(GetCommitRequest) returns (CommitResponse);
  rpc ListTree(ListTreeRequest) returns (ListTreeResponse);
  rpc GetBlob(GetBlobRequest) returns (stream BlobChunk);
  rpc MergeBase(MergeBaseRequest) returns (MergeBaseResponse);
  rpc CompareDiff(CompareDiffRequest) returns (stream DiffFileEntry);
  rpc ListChangedPaths(ListChangedPathsRequest) returns (stream ChangedPath); // vNext (ADR-0007): path-only, no hunks
  rpc CreateCommitAndUpdateRef(CreateCommitRequest) returns (UpdateRefResponse);
}

message GetBlobRequest {
  string tenant_id = 1;
  string repo_id = 2;
  string blob_oid = 3;         // 40-hex (sha1) or 64-hex (sha256)
  uint64 max_bytes = 4;        // bounded streaming cap enforced by Core
}

message CompareDiffRequest {
  string tenant_id = 1;
  string repo_id = 2;
  string base_oid = 3;         // 40-hex (sha1) or 64-hex (sha256)
  string head_oid = 4;
  bool three_dot = 5;          // true => diff(merge_base(base, head), head)
  uint32 context_lines = 6;    // default 3
  uint32 max_files = 7;        // pagination cap (default 500)
  string page_token = 8;
}

message DiffFileEntry {
  string path = 1;
  string old_path = 2;         // populated on rename
  string change_kind = 3;      // "add" | "modify" | "delete" | "rename"
  string mime_type = 4;        // detected MIME type (e.g. "text/x-go", "image/png")
  bool is_binary = 5;
  string old_blob_oid = 6;
  string new_blob_oid = 7;
  uint64 old_size_bytes = 8;
  uint64 new_size_bytes = 9;
  uint32 additions = 10;
  uint32 deletions = 11;
  repeated DiffHunk hunks = 12; // empty ([]) for binary / non-text files
  bytes unified_patch = 13;     // empty for binary files; truncated if > max_patch_bytes
  bool patch_truncated = 14;
}

message ListChangedPathsRequest {  // vNext (ADR-0007)
  string tenant_id = 1;
  string repo_id = 2;
  string base_oid = 3;
  string head_oid = 4;
  bool three_dot = 5;          // true => diff(merge_base(base, head), head)
  uint32 max_paths = 6;        // hard ceiling; Core ends the stream with PATH_LIMIT_EXCEEDED above it (default 100,000)
}

message ChangedPath {
  string old_path = 1;         // empty on add
  string new_path = 2;         // empty on delete
  string change_kind = 3;      // "add" | "modify" | "delete" | "rename"
}
```

- **Pluggable Diff Renderer Metadata:** Every `DiffFileEntry` carries `mime_type`, `is_binary`, `old_blob_oid`, `new_blob_oid`, `old_size_bytes`, and `new_size_bytes` so Review's `DiffRenderer` registry ([Pull Requests UI](../ui/pull-requests.md), [ADR-0004](../adr/0004-frontend-stack-spa-go-bff.md)) can select code, image, binary fallback, or future renderers without extra metadata round-trips.
- **Bounded On-Demand Blob Streaming (`hunks: []` + `GetBlob`):** Binary and non-text files always return `hunks: []` (and empty `unified_patch`) in the diff JSON/gRPC response—diff responses never base64-inflate binary payloads. When a lazy-loaded renderer (for example `ImageDiffRenderer`) needs file contents, `stravin-web` streams raw `old_blob_oid` / `new_blob_oid` bytes on demand via `GitData.GetBlob` with a bounded `max_bytes` limit and serves them with `X-Content-Type-Options: nosniff` and strict CSP.
- **Complete Path Coverage for Policy (ADR-0007):** `CODEOWNERS` matching and Gate's Push-rule evaluation use `ListChangedPaths`, one streamed call that returns every changed path (both `old_path` and `new_path`) with no hunks, instead of paging `CompareDiff` 500 files at a time. Above `100,000` changed paths, `code_owners_review` fails closed (`CODEOWNERS_DIFF_TOO_LARGE`). Review caches `CODEOWNERS` match results immutably by `(tenant_id, repo_id, codeowners_blob_oid, base_oid, head_oid)`, storing `matched_owner_groups[]`, `matched_path_count`, and a bounded sample (e.g., first `5–10` paths per group) with a finite TTL (`24 h` + LFU eviction) so entries stay `< 10 KB`.

### 4.3 Tier 1 Wasm Hook Rejection Surface — *Implemented in Core v1.12.x*

When Review submits a commit (e.g., applying a suggested change or resolving a conflict in the UI), deletes a branch or tag, or merges into a ref with no active PR rules, Core executes the configured ruleset chain and custom hooks (native evaluator plus `HookHostABI`, `PushContext` v3 with the end user's claims). A `REJECT` verdict returns the hook's `message` and per-ref `ref_verdicts` over Git side-band stderr (or structured `FAILED_PRECONDITION` details on `CreateCommitAndUpdateRef`, `DeleteRef`, and `MergeRefs`) so Review can render the exact guardrail violation inline. `MERGE_TOKEN_REQUIRED` tells Review the target is ruleset-protected and the merge must go through Gate. Every rejection is also recorded as a Core `hook.verdict` event for Rule Insights.

### 4.4 Stacked PR Branch Resolution, Base Retargeting & Fast-Forward Ref Advancement — *Proposed Contract (vNext)*

Stravin supports first-class branch-on-branch stacked pull requests without hidden metadata refs or custom Git wire extensions:

- **Branch-on-Branch Stack Resolution:** When a PR's `base_ref` equals another open PR's `head_ref` (for example `PR #101 (feat/auth -> main)` <- `PR #102 (feat/auth-ui -> feat/auth)` <- `PR #103 (feat/auth-tests -> feat/auth-ui)`), **Stravin Review** resolves the contiguous directed chain in its PR graph and computes each PR's incremental diff via `GitData.CompareDiff(base_oid=parent_head_oid, head_oid=child_head_oid, three_dot=true)`. Review rejects cyclic `base_ref` chains before persisting.
- **Automatic Base-Branch Retargeting (Bottom-Up Merge):** When the bottom PR (`#101`) lands on `main` via `BOTTOM_UP_CASCADE`, Core emits `core.ref.updated` for `refs/heads/main` (and optional deletion of `refs/heads/feat/auth`). Review atomically updates `#102`'s `base_ref` from `refs/heads/feat/auth` to `refs/heads/main`, re-evaluates `GitData.MergeBase(main_oid, pr102_head_oid)` and `GitData.CompareDiff`, and emits `review.pr.base_retargeted` (`STRAVIN_REVIEW`) without requiring manual retargeting by the author.
- **Fast-Forward Ref Advancement:** For linear stacks and bottom-up merges, ref updates advance via fast-forward (`old_oid` is an ancestor of `new_oid` verified through `GitData.MergeBase` / `CreateCommitAndUpdateRef` with `fast_forward_only: true` and atomic DynamoDB `Ref-CAS`). Because fast-forward preserves exact commit and `tree_oid` identities, downstream PRs in the stack remain cleanly descendant of the new `main` tip with zero synthetic merge commits and maximum `tree_oid` CI verdict reuse.

## 5. Asynchronous Events & Streams

### 5.1 Core -> Review: Ref Update Event (`STRAVIN_CORE` JetStream)

- **Implemented (`stravin-dev/core` `v1.22.x` + `stravin-dev/platform`):** `stravin-relay` (which replaced `stravin-hook`) consumes DynamoDB Streams `INSERT` on `RH#s` and publishes the Standard Async Event Envelope to stream `STRAVIN_CORE` on subject `stravin.core.<tenant_id>.<repo_id>.ref.updated` with NATS headers `Nats-Msg-Id: <idempotency_key>`, `Stravin-Event-Type: core.ref.updated`, `Stravin-Schema-Version: 1.0`, and `traceparent`:

```json
{
  "event_id": "evt_01JDF8Z7Q2K9M4N6P8R0T2V4W6",
  "event_type": "core.ref.updated",
  "schema_version": "1.0",
  "occurred_at": "2026-11-24T22:15:03.412Z",
  "tenant_id": "acme",
  "repo_id": "monorepo",
  "traceparent": "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
  "idempotency_key": "acme:monorepo:refs/heads/feat/stack-1:01JDF8Z7Q2K9M4N6P8R0T2V4W6",
  "data": {
    "ref": "refs/heads/feat/stack-1",
    "oid": "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
    "prev_oid": "9999999999999999999999999999999999999999",
    "pack_id": "9c1185a5c5e9fc54612808977ee8f548b2258d31a1b2c3d4e5f60718293a4b5c",
    "ulid": "01JDF8Z7Q2K9M4N6P8R0T2V4W6",
    "epoch": 3,
    "actor_id": "usr_alice",
    "object_format": "sha1",
    "is_force_push": false
  }
}
```

- **Consumer & Ordering:** Review binds durable pull consumer `review-core-refs` on `STRAVIN_CORE` filtered to `stravin.core.*.*.ref.updated`. DynamoDB Streams guarantees per-shard ordering for a single `ref_name` (`RH#{fnv64a(ref) % S}`). JetStream deduplicates on `Nats-Msg-Id`, and Review deduplicates on `(tenant_id, repo_id, ref, ulid)`, ignoring out-of-order stale events whose `ulid` is older than the last applied revision for that ref.

## 6. Shared Data Contracts & Identifiers

- **Repository Identity:** `(tenant_id, repo_id)` + immutable `object_format` (`sha1` | `sha256`) and mutable `default_branch` (from Core `META`).
- **PR Reference Namespace:** Review-managed refs live strictly under `refs/stravin/pr/{pr_id}/head` and `refs/stravin/pr/{pr_id}/merge` so they never collide with user branches (`refs/heads/*`) or Gate refs (`refs/stravin/gate/*`).
- **Stacked Lineage:** Stored in Review as `(pr_id, base_ref, head_ref, stack_group_id)` resolved directly from user branch refs (`refs/heads/*`); Core remains unaware of PR groupings and enforces only atomic ref-CAS and fast-forward ancestry checks.
- **OID Encoding:** Always lowercase hex matching `object_format` (40 chars for `sha1`, 64 chars for `sha256`). Zero OID (`ddb.ZeroOIDForFormat`) represents ref creation (`old_oid`) or deletion (`new_oid`).

## 7. Failure Modes, Timeouts & Idempotency

| Failure Scenario | Behavior & Degradation | Timeout / Retry Policy |
| :--- | :--- | :--- |
| **`stravin-node` / `GitData` slow or unavailable** | Review serves cached PR metadata, comments, and approvals from its own DB; diff pane shows "Git diff temporarily unavailable" with manual retry. | `GetCommit`/`ListTree`: 2 s; `CompareDiff`: 10 s; 2 retries with jitter on `UNAVAILABLE`. |
| **Review consumer down or lagging** | Messages buffer durably in `STRAVIN_CORE` for the `review-core-refs` consumer; after `MaxDeliver` exhaustion, JetStream emits a DLQ advisory to `STRAVIN_DLQ`. | Review resumes from its JetStream consumer offset and runs a `ListRefs` reconciliation sweep on PR view when `head_oid` looks stale. |
| **Concurrent push during UI edit (`REF_CONFLICT`)** | Core Ref-CAS rejects the write atomically; Review reloads latest `head_oid` and prompts the user to rebase or re-apply. | Non-retryable (`409` / `FAILED_PRECONDITION`). |
| **Core regional failover (`failover_epoch` advance / ref rewind)** | Core may rewind un-replicated refs during `stravin-ctrl` scrub. Review detects `oid` mismatch via `core.ref.updated` or `ListRefs` and marks affected PR revisions as `rewound` rather than crashing. | Idempotent state convergence against Core's authoritative `RefState`. |

## 8. Meet-in-the-Middle Bridge Checklist

### Side A: Stravin Core Build Checklist

- [ ] Preserve `stravin-hook` per-ref `RH#s` ordering and `traceparent` propagation (Implemented in Core v1.12.x).
- [ ] Rename `stravin-hook` to `stravin-relay` and add NATS JetStream publisher targeting `stravin.core.<tenant_id>.<repo_id>.ref.updated` with `Nats-Msg-Id` = `idempotency_key` and additive fields (`prev_oid`, `ulid`, `epoch`, `actor_id`, `object_format`) (vNext).
- [ ] Implement read-only `stravin.core.v1.GitData` gRPC service on `stravin-node` with constant-time app-level `tenant_id` authorization (vNext).
- [ ] Support short-lived scoped tokens with `actor_id` forwarding to Wasm `PushContext` (vNext).
- [ ] Run the hook chain on `MergeRefs`, `DeleteRef`, and `CreateCommitAndUpdateRef`, require a Gate Merge Token for `MergeRefs` on ruleset-protected refs, accept principal claims from Auth-signed scoped tokens, and serve path-only `GitData.ListChangedPaths` (vNext, ADR-0007).

### Side B: Stravin Review Build Checklist

- [ ] Bind durable JetStream consumer `review-core-refs` on `STRAVIN_CORE` (`stravin.core.*.*.ref.updated`), verifying envelope `tenant_id` matches subject `tenant_id`.
- [ ] Store `(tenant_id, repo_id, object_format)` on every PR; never hardcode 40-char SHA-1 assumptions.
- [ ] Implement idempotent PR revision sync keyed by `(ref_name, ulid)`, branch-on-branch stack resolution (`base_ref` matching parent `head_ref`), and automatic `base_ref` retargeting on bottom-up fast-forward merges.
- [ ] Restrict all Review-managed refs to `refs/stravin/pr/{pr_id}/*`.
- [ ] Send merges to ruleset-protected refs to Gate (`POST /v1/merges`), match `CODEOWNERS` over `ListChangedPaths` with the immutable match cache, and render hook rejections on merges and deletions (ADR-0007).

### Shared Contract-Test Fixtures

- `fixtures/core-review/webhook-push-v1.json` — Legacy Core v1.12.x flat HTTP push webhook + expected `X-Stravin-Signature-256` vector.
- `fixtures/core-review/nats-ref-updated-vnext.json` — NATS JetStream `stravin.core.<tenant>.<repo>.ref.updated` message, headers (`Nats-Msg-Id`, `traceparent`), and branch create / fast-forward / force-push / delete cases (`sha1` and `sha256`).
- `fixtures/core-review/compare-diff-cases.json` — Rename, binary file, truncated large diff, and 3-dot merge-base test vectors.
- `fixtures/core-review/list-changed-paths-cases.json` — Rename (old and new path), delete, 10,000-path stream, and `PATH_LIMIT_EXCEEDED` above the ceiling.
