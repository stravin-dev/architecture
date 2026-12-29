# ADR-0008: Four-Tier Checkout Acceleration and Opt-In Lazy-Blob Virtual Filesystem

- **Status:** Proposed
- **Date:** 2026-12-28
- **Scope:** Four-tier Git checkout acceleration across **Stravin Core** (`stravin-edge`, `stravin-node`, `stravin-pack`), **Stravin Run** (`stravin-run`, `stravin-runner`), and **Stravin Actions** (`stravin-actions/checkout`): (1) canonicalized Protocol v2 `filter=blob:none` partial-clone caching in `TieredPackCache`, (2) end-to-end Protocol v2 `bundle-uri` presigned S3 offload, (3) a packfile-free Commit Snapshot + Tree Manifest API with tenant-scoped content-addressed blob hydration, and (4) an opt-in client-side virtual filesystem (lazy-blob) checkout mode with local Merkle root verification.

## Context

Stravin Core (`v1.12.x`) already accelerates standard clone bursts through `stravin-edge`'s two-tier pack response cache (`TieredPackCache`: Valkey `≤ 8 MiB` hot tier, S3 spillover `≤ 64 MiB`, `5m` TTL, and in-process `singleflight` coalescing) and `stravin-node`'s pure-Go Protocol v2 `ls-refs` fast path (see [Performance & Throughput Scaling](../core/performance.md)).

While effective for small and medium repositories, two structural bottlenecks remain for large monorepos and high-fanout CI / autonomous agent swarms:

1. **The `64 MiB` Full-Clone Pack-Cache Ceiling:** When a repository's full-clone packfile exceeds `64 MiB`, `TieredPackCache` drops the capture buffer and every concurrent clone falls through to `stravin-node` (`git-upload-pack`), competing for CPU, memory, and the `STRAVIN_NODE_MAX_UPLOAD_PACKS` semaphore.
2. **Cache Key Fragmentation Across Heterogeneous Clients:** `UploadPackCacheKey` currently hashes raw Protocol v2 request bytes verbatim, including non-semantic client metadata such as `agent=` and `session-id=`. Identical shallow or blobless fetches from different Git client versions or runner images miss each other's cached responses.
3. **Unwired `bundle-uri` Offload:** Although `stravin-core` defines `bundles/{tenant_id}/{repo_id}/latest.bundle`, Tier-1 bundle hooks, and `bundle-uri` validation helpers, end-to-end capability advertisement, `git:bundle:read` scope gating, and presigned S3 offload are not yet wired for unmodified Git clients.
4. **Upfront Blob Materialization Tax:** Even when pack transfer is offloaded, standard `git checkout` writes every tracked blob in the working tree to disk. In large monorepos, most CI jobs (linters, targeted test shards, documentation checks) and autonomous agent tasks read only a small subset of tracked files, paying full transfer and disk I/O latency for files they never open.

## Decision

We adopt a **four-tier, progressively accelerating checkout architecture** in which every tier preserves strict tenant isolation, zero direct AWS credentials on clients/runners, and automatic fallback to standard Git transport:

```mermaid
flowchart LR
    Client["Client / Runner / Agent"]
    Edge["stravin-edge\n(Auth + Tenant Gate)"]
    Valkey["Valkey Hot Tier\n(<= 8 MiB packs,\nsnapshots)"]
    S3["Regional S3\n(pack-cache <= 64 MiB,\nlatest.bundle,\n{tenant_id}/blobs/{oid})"]
    CAS["stravin-run / Provider\n/v1/cache/cas/* Proxy\n(optional read-through)"]
    Node["stravin-node\n(git-upload-pack /\ncold object hydration)"]
    Pack["stravin-pack\n(Tier-1 latest.bundle)"]

    Client -->|"Tier 1: v2 filter=blob:none\n(canonical key)"| Edge
    Client -->|"Tier 2: v2 bundle-uri\n(git:bundle:read)"| Edge
    Client -->|"Tier 3/4: Snapshot + Manifest\n& lazy blob open()"| Edge
    Edge --> Valkey
    Edge --> S3
    Edge --> Node
    Client -.->|"Presigned GET\n(bundle / blob)"| S3
    Client -.->|"Optional local NVMe\nread-through"| CAS
    CAS -.-> S3
    Pack -->|"Publish latest.bundle"| S3
```

### 1. Tier 1 — Canonicalized `filter=blob:none` Partial-Clone Caching (`stravin-edge`)

- Canonicalize Protocol v2 `command=fetch` requests before computing `UploadPackCacheKey` in `stravin-edge`: strip non-semantic capability lines (`agent=`, `session-id=`) and normalize deterministic argument ordering while preserving all semantic fetch parameters (`want`, `deepen`, `filter`, `ofs-delta`, `thin-pack`, `include-tag`, `object-format`).
- Explicitly support and cache canonical `--depth=1 --filter=blob:none` (and `--filter=blob:none`) fetches in `TieredPackCache` (Valkey `≤ 8 MiB`, S3 spillover `≤ 64 MiB`, `singleflight` coalescing). Because commit + tree responses exclude file blobs, even large monorepos fit comfortably inside the `8 MiB` Valkey tier, allowing high-fanout CI matrices and agent swarms to fetch commit/tree state with zero `stravin-node` packfile compute.
- Cache keys remain strictly scoped to `(tenant_id, repo_id, git_protocol, canonical_request)` and are checked strictly **after** `edge.AuthorizeTenant` and commit-pinning validation.

### 2. Tier 2 — End-to-End Protocol v2 `bundle-uri` Presigned S3 Offload (`stravin-core`)

- Wire end-to-end Protocol v2 `bundle-uri` offload across `stravin-pack`, `stravin-edge`, and `stravin-node` per [Core ⟷ Run §4.2](../interfaces/core-run.md#42-precomputed-bundle-uri-bootstrap-proposed-core-extension-vnext):
  - `stravin-pack` Tier-1 compaction maintains `bundles/{tenant_id}/{repo_id}/latest.bundle` in S3.
  - `stravin-edge` advertises `bundle-uri` **only** when a recent bundle exists **and** the authenticated token explicitly carries the `git:bundle:read` scope (auto-granted to Cilium-attested internal runner pools; opt-in for authorized external OIDC leases).
  - External `commit_oid`-pinned tokens lacking `git:bundle:read` never see `bundle-uri` and have `command=bundle-uri` rejected, preventing unrequested history exposure.
  - On `command=bundle-uri`, `stravin-edge` returns a presigned HTTPS S3 GET URL whose TTL is strictly clamped to `min(token_remaining_ttl, 120s)`.
- Unmodified standard `git` clients (`protocol.version=2`, `transfer.bundleURI=true`) download the base bundle directly from S3/CDN and fetch only the minimal delta from `stravin-node`.

### 3. Tier 3 — Packfile-Free Commit Snapshot + Tree Manifest API & Tenant-Scoped Blob Hydration (`stravin-core`)

- Expose a read-only **Commit Snapshot + Tree Manifest** endpoint on `stravin-edge` (`GET /v1/repos/{tenant}/{repo}/snapshots/{commit_oid}`), gated by `commit_oid`-pinned short-lived tokens (`TTL ≤ 120s` for external runners) and cached in Valkey + S3 with `singleflight` coalescing. The response provides the raw commit object, `root_tree_oid`, `object_format` (`sha1` or `sha256`), and a deterministic tree manifest (`path`, `mode`, `blob_oid`, `size_bytes`) sufficient to reconstruct every Git tree object locally.
- Expose a read-only **Tenant-Scoped Content-Addressed Blob Fetch API** on `stravin-edge` (returning short-lived presigned S3 GET URLs capped at `min(token_remaining_ttl, 120s)`, or proxied read-through via `stravin-run`'s `/v1/cache/cas/*` NVMe tier).
- Immutable blobs are keyed strictly under **`{oid[0:2]}/{tenant_id}/blobs/{oid}`** (strictly tenant-scoped, **never** cross-tenant). Forks and multi-repo workspaces within the same tenant share warm immutable blob entries automatically with zero client upload-back; cold misses hydrate on demand from `stravin-node` into the tenant's S3 blob prefix.

### 4. Tier 4 — Opt-In Client-Side Virtual Filesystem Checkout Mode (`stravin-runner` + `stravin-actions/checkout`)

- Add an **opt-in** lazy-blob virtual filesystem checkout mode in `stravin-runner` exposed via `stravin-actions/checkout`.
- On checkout:
  1. Fetch the Commit Snapshot + Tree Manifest from `stravin-edge`.
  2. Initialize a fresh `.git` directory, write the commit object, deterministically reconstruct every Git tree object bottom-up to the root, and **verify that the computed root tree OID exactly equals the commit's `root_tree_oid`** (fail-closed on any mismatch).
  3. Populate the Git index with exact file modes, OIDs, and byte sizes.
  4. Mount a virtual working tree exposing all tracked files with exact `stat` size and mode and **zero blob bytes materialized on disk**.
  5. On first `open()` / `read()`, hydrate the blob lazily from the tenant-scoped blob API (or co-located `/v1/cache/cas/*` read-through proxy), verify the hydrated blob's Git object hash against its manifest `blob_oid`, and store it locally (copy-on-write on `write()`).
- When VFS mode is not requested, unsupported by the runner host (for example, unprivileged containers lacking FUSE), or snapshot fetch fails, `stravin-actions/checkout` falls back automatically to Tier 1 (`--depth=1 --filter=blob:none`) or Tier 2 (`bundle-uri`) standard Git checkout.

## Alternatives Considered

| Alternative | Decision | Reason |
| :--- | :--- | :--- |
| **Raise S3 pack-cache cap past `64 MiB` only** | Rejected as sole solution | Buffering multi-hundred-MiB or multi-GiB pack responses in `stravin-edge` RAM creates memory pressure and still forces clients to download and write every blob upfront. |
| **Cross-tenant global blob deduplication (`blobs/{oid}`)** | Rejected | Allows cross-tenant existence/timing side-channel probes, complicates tenant deletion/crypto-shredding, and breaks per-tenant data-residency boundaries. Tenant-scoped `{oid[0:2]}/{tenant_id}/blobs/{oid}` captures fork and monorepo reuse safely. |
| **Server-side network filesystem (NFS / remote FUSE)** | Rejected | Couples runner I/O directly to server availability and round-trip latency, weakens sandbox network isolation, and expands blast radius across tenants. |
| **Mandatory VFS checkout for all jobs** | Rejected | Not all runner hosts or external containers permit FUSE mounts, and some build workloads (full-repo indexing, packaging) read nearly every file where Tier 2 `bundle-uri` is simpler and faster. Opt-in with automatic fallback preserves universal compatibility. |

## Security, Tenancy & Integrity Invariants

1. **Strict Tenant Isolation:** Every cache key (`TieredPackCache`, snapshot cache, `latest.bundle`, and tenant blob prefix `{oid[0:2]}/{tenant_id}/blobs/{oid}`) includes `tenant_id`. Application-level `edge.AuthorizeTenant` runs before any cache lookup or presign operation.
2. **Client-Side Merkle Integrity:** The VFS checkout client never trusts the manifest blindly. It reconstructs every Git tree object locally, verifies the root tree hash against `commit.root_tree_oid`, and hashes every lazily hydrated blob against its manifest `blob_oid` before returning bytes to user processes.
3. **Scoped Short-Lived Tokens & Revocation:** External runners use `commit_oid`-pinned short-lived tokens (`TTL ≤ 120s`) with `aud` pinning and Valkey `jti` revocation. Presigned S3 URLs for bundles and blobs never exceed `min(token_remaining_ttl, 120s)` and never expose AWS IAM credentials.
4. **Path Safety:** Manifest materialization rejects path traversal (`..`), NUL bytes, absolute paths, and `.git` symlink escapes.

## Consequences

### Positive

- **Zero `stravin-node` packfile compute on monorepo fan-out:** Tier 1 moves commit+tree fetches into Valkey (`≤ 8 MiB`), eliminating pack generation storms during CI matrix and agent-swarm bursts.
- **Unmodified Git offload for large repos:** Tier 2 offloads multi-hundred-MiB base pack transfers directly to S3/CDN without requiring custom Git clients.
- **Sub-second sparse-read checkouts:** Tiers 3 + 4 avoid upfront blob transfer and disk writes for jobs that touch only a small slice of a monorepo, while sharing warm immutable blobs across same-tenant forks and repos.
- **Clean incremental adoption:** Each tier delivers standalone value and degrades cleanly to the tier below it.

### Negative / Trade-Offs

- **Additional read-plane surface in `stravin-edge`:** Snapshot manifest generation and tenant-scoped blob hydration add new endpoints, S3 prefixes, and lifecycle/GC rules to `stravin-core`.
- **Host capability dependency for Tier 4:** Client-side VFS requires FUSE (or an equivalent OS virtual filesystem driver) on the runner host and strict unmount cleanup on job cancellation.
- **First-open latency variance:** Workloads that perform random small reads across thousands of uncached files will incur on-demand fetch latency unless prefetched or run with Tier 2 `bundle-uri`.

## Phased Rollout

1. **Phase 1 (Core — Tier 1):** Canonicalize Protocol v2 `filter=blob:none` fetch keys in `stravin-edge` `TieredPackCache` and add fan-out benchmarks/tests.
2. **Phase 2 (Core — Tier 2):** Wire end-to-end `bundle-uri` (`latest.bundle`) advertisement, `git:bundle:read` scope gating, and presigned S3 offload.
3. **Phase 3 (Core — Tier 3):** Implement the Commit Snapshot + Tree Manifest endpoint and tenant-scoped `{oid[0:2]}/{tenant_id}/blobs/{oid}` hydration API on `stravin-edge`.
4. **Phase 4 (Run & Actions — Tier 4):** Ship opt-in VFS checkout runtime in `stravin-runner`, optional `/v1/cache/cas/*` read-through blob proxying in `stravin-run`, and opt-in inputs in `stravin-actions/checkout` with automatic fallback.

## Related Documents

- [Checkout Acceleration & Lazy-Blob Virtual Filesystem Design](../core/checkout-acceleration.md) — Detailed wire contracts, data flows, Merkle verification algorithm, failure modes, and rollout plan.
- [Performance & Throughput Scaling](../core/performance.md) — Existing `TieredPackCache`, `ls-refs` fast path, and verified local load-test baseline.
- [Storage Layer: S3 & DynamoDB](../core/storage.md) — S3 prefix sharding and pack/bundle object layout.
- [Core ⟷ Run Interface](../interfaces/core-run.md) — Short-lived `commit_oid`-pinned tokens, `bundle-uri` contract (§4.2), and runner clone profiles.
- [Run Artifacts & Cache Interface](../interfaces/run-artifacts-cache.md) — `/v1/cache/cas/*` content-addressed cache contract and third-party NVMe proxy parity.
- [ADR-0002: External Runner Seam, State-Machine Ownership, and OIDC App Authentication](0002-external-runner-seam-and-oidc-auth.md) — Token scoping, `jti` revocation, and runner-pool isolation.
- [ADR-0005: Declarative YAML Workflow Execution, First-Party Action Repositories, and Runner Runtime](0005-workflow-execution-and-runner-runtime.md) — `stravin-runner` runtime model and `stravin-actions/checkout`.
