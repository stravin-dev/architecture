# Checkout Acceleration & Lazy-Blob Virtual Filesystem

This document specifies the four-tier checkout acceleration architecture decided in [ADR-0008: Four-Tier Checkout Acceleration and Opt-In Lazy-Blob Virtual Filesystem](../adr/0008-checkout-acceleration-and-lazy-blob-vfs.md). It spans **Stravin Core** (`stravin-edge`, `stravin-node`, `stravin-pack`), **Stravin Run** (`stravin-run`, `stravin-runner`), and **Stravin Actions** (`stravin-actions/checkout`).

> **Implementation Status:** Tier 1's underlying `TieredPackCache` (Valkey `≤ 8 MiB` + S3 spillover `≤ 64 MiB` + `singleflight`) and Tier 2's S3 bundle key layout (`bundles/{tenant_id}/{repo_id}/latest.bundle`) exist in `stravin-dev/core` (`v1.12.x`). Canonical `filter=blob:none` key normalization (Tier 1), end-to-end `bundle-uri` offload wiring (Tier 2), the Commit Snapshot + Tree Manifest & tenant-scoped blob API (Tier 3), and opt-in client-side VFS checkout (Tier 4) are **Proposed / Planned** (`vNext`).

---

## 1. Four-Tier Architecture Overview

No single checkout mechanism is optimal for every repository size, client capability, and access pattern. Stravin layers four complementary tiers so every client—from an unmodified developer `git` binary to an ephemeral CI runner or autonomous agent—automatically uses the fastest supported path and falls back cleanly when a higher tier is unavailable.

| Tier | Mechanism | Target Workload | Client Requirement | Core Compute Cost (Warm) | Data Plane |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Tier 1** | Canonicalized `filter=blob:none` pack cache | High-fanout shallow/blobless clones of any repo size | Standard Git (Protocol v2) | **Zero** (`stravin-edge` Valkey hit) | Valkey `≤ 8 MiB`, S3 `≤ 64 MiB` |
| **Tier 2** | Protocol v2 `bundle-uri` (`latest.bundle`) | Full clones or history-heavy builds of repos `> 64 MiB` | Standard Git (`transfer.bundleURI=true`) + `git:bundle:read` scope | **Near-zero** (delta only on `stravin-node`) | Direct presigned S3 / CDN GET |
| **Tier 3** | Commit Snapshot + Tree Manifest & tenant-scoped blob API | Packfile-free metadata + on-demand blob reads (VFS, Index, Review, agents) | HTTP client with `commit_oid`-pinned token | **Zero** (Valkey/S3 manifest + presigned blob GET) | Valkey + S3 `{oid[0:2]}/{tenant_id}/blobs/{oid}` (or `/v1/cache/cas/*` proxy) |
| **Tier 4** | Opt-in client-side VFS / lazy-blob checkout | Large-monorepo CI jobs & agent tasks reading a small fraction of files | `stravin-runner` + FUSE/VFS host + `stravin-actions/checkout` opt-in | **Zero** for unopened files; lazy Tier 3 hydration on `open()` | Local `.git` + virtual working tree + Tier 3 blob plane |

```mermaid
flowchart TD
    subgraph ClientSide["Runner / Agent / Developer Host"]
        Checkout["stravin-actions/checkout\nor standard git"]
        VFS["stravin-runner VFS Driver\n(Opt-in, Tier 4)"]
        LocalGit["Local .git + Index\n(Merkle-verified)"]
        LocalCache["Local Runner Blob Cache\n(CoW on write)"]
    end

    subgraph EdgePlane["Stravin Core — stravin-edge"]
        Auth["Auth + edge.AuthorizeTenant\n(commit_oid pin + jti check)"]
        PackCache["TieredPackCache + Singleflight\n(Tier 1: canonical v2 fetch)"]
        BundleGate["bundle-uri Scope Gate\n(Tier 2: git:bundle:read)"]
        SnapAPI["Snapshot + Tree Manifest API\n(Tier 3)"]
        BlobAPI["Tenant Blob Presign / Read API\n(Tier 3)"]
    end

    subgraph StoragePlane["Regional Storage & Cache"]
        Valkey["Valkey\n(<= 8 MiB packs + hot manifests)"]
        S3Pack["S3 Pack & Bundle Plane\n(pack-cache <= 64 MiB,\nlatest.bundle)"]
        S3Blob["S3 Tenant Blob Plane\n({oid[0:2]}/{tenant_id}/blobs/{oid})"]
        CASProxy["stravin-run / Provider\n/v1/cache/cas/* NVMe Proxy"]
    end

    subgraph ComputePlane["Stravin Core — stravin-node & stravin-pack"]
        Node["stravin-node\n(git-upload-pack & cold extraction)"]
        Pack["stravin-pack\n(Tier-1 latest.bundle publisher)"]
    end

    Checkout -->|"Tier 4 opt-in"| VFS
    Checkout -->|"Tier 1 / Tier 2 fallback"| Auth
    VFS --> LocalGit
    VFS --> LocalCache
    VFS -->|"Snapshot + lazy open()"| Auth
    Auth --> PackCache
    Auth --> BundleGate
    Auth --> SnapAPI
    Auth --> BlobAPI

    PackCache --> Valkey
    PackCache --> S3Pack
    PackCache -.->|"Miss"| Node
    BundleGate -.->|"Presigned GET"| S3Pack
    SnapAPI --> Valkey
    SnapAPI --> S3Pack
    SnapAPI -.->|"Cold miss"| Node
    BlobAPI -.->|"Presigned GET"| S3Blob
    BlobAPI -.->|"Cold miss extract"| Node
    VFS -.->|"Optional local read-through"| CASProxy
    CASProxy -.-> S3Blob
    Pack --> S3Pack
```

---

## 2. Tier 1: Canonicalized `filter=blob:none` Partial-Clone Caching

### 2.1 Why Blobless Partial Clones Fit the Valkey Tier

In `stravin-edge` (`internal/edge/pack_cache.go`), `TieredPackCache` stores hot responses `≤ 8 MiB` in Valkey (`DefaultPackCacheValkeyMaxEntryBytes`) and spills responses up to `64 MiB` (`DefaultPackCacheS3MaxEntryBytes`) to S3 under `pack-cache/v1/{key[0:2]}/{key}.bin`, with `5m` TTL and `PackCacheCoordinator` in-process `singleflight`.

For a large monorepo whose full checkout exceeds `64 MiB`, a full clone cannot be cached and every concurrent agent or CI job triggers `git-upload-pack` on `stravin-node`. A shallow blobless fetch (`--depth=1 --filter=blob:none`) returns only the commit and tree objects—excluding all file blobs—so the response typically fits well within the `8 MiB` Valkey tier.

### 2.2 Canonical Protocol v2 Request Keying

Today, `UploadPackCacheKey` hashes raw request bytes verbatim:

```text
SHA-256(repo_key || 0x00 || git_protocol || 0x00 || request_bytes)
```

Because Protocol v2 clients include non-semantic capability lines (`agent=git/2.x.y`, `session-id=<uuid>`) and may order capabilities differently across OS images, identical `--depth=1 --filter=blob:none` fetches from heterogeneous runners miss each other's cache entries.

Tier 1 upgrades `stravin-edge` to parse and canonicalize Protocol v2 `command=fetch` requests before hashing:

1. **Eligibility Check:** Accept complete Protocol v2 `command=fetch` requests ending in flush-pkt (`0000`) with at least one immutable `want <oid>`, a `done` line, and **zero** `have ` or mutable `want-ref ` lines. Explicitly allow `deepen 1` (and `deepen <N>`) and `filter blob:none`.
2. **Non-Semantic Stripping:** Drop `agent=` and `session-id=` capability lines prior to hashing.
3. **Deterministic Ordering:** Preserve and deterministically sort semantic capability and argument tokens (`object-format`, `ofs-delta`, `thin-pack`, `include-tag`, `deepen`, `filter`, sorted `want <oid>` list) before computing:

```text
SHA-256(repo_key || 0x00 || git_protocol || 0x00 || canonical_fetch_bytes)
```

4. **Post-Auth Execution:** Cache lookup and `singleflight` coalescing run strictly **after** `edge.AuthorizeTenant` and `commit_oid` pin verification.

---

## 3. Tier 2: End-to-End Protocol v2 `bundle-uri` Presigned S3 Offload

For repositories larger than `64 MiB` where an unmodified Git client requires full history or bulk blob transfer, Tier 2 offloads the base pack directly to regional S3 (or CDN edge) using Git Protocol v2 `bundle-uri` (see [Core ⟷ Run §4.2](../interfaces/core-run.md#42-precomputed-bundle-uri-bootstrap-proposed-core-extension-vnext)):

1. **Bundle Publishing (`stravin-pack`):** Tier-1 compaction generates a clean Git bundle and atomically publishes it to `bundles/{tenant_id}/{repo_id}/latest.bundle` in the repository's regional S3 bucket.
2. **Scoped Capability Advertisement (`stravin-edge` / `stravin-node`):**
   - Advertise `bundle-uri` in Protocol v2 capabilities **only** when `latest.bundle` exists and is fresh **and** the caller's token explicitly carries `git:bundle:read`.
   - Auto-grant `git:bundle:read` to Cilium-attested internal runner pools; make it opt-in for authorized external OIDC leases.
   - Suppress `bundle-uri` advertisement and reject `command=bundle-uri` for `commit_oid`-pinned external tokens lacking `git:bundle:read`.
3. **Presigned Offload:** On `command=bundle-uri`, `stravin-edge` validates the generated HTTPS URL (`gitexec.ValidateBundleURI`, rejecting non-HTTPS schemes) and returns a presigned S3 GET URL with TTL clamped to `min(token_remaining_ttl, 120s)`.
4. **Delta Completion:** The Git client downloads `latest.bundle` directly from S3 and executes a tiny follow-up `command=fetch` against `stravin-node` for only the commits added since the last bundle build.

---

## 4. Tier 3: Packfile-Free Commit Snapshot + Tree Manifest & Tenant-Scoped Blob API

Tier 3 decouples checkout from Git packfile negotiation by exposing two immutable, content-addressed, read-only HTTP surfaces on `stravin-edge`.

### 4.1 Commit Snapshot + Tree Manifest Endpoint

```http
GET /v1/repos/{tenant_id}/{repo_id}/snapshots/{commit_oid} HTTP/1.1
Host: git.stravin.internal
Authorization: Bearer <commit_oid-pinned-token>
Accept: application/json
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
```

**Response (`200 OK`):**

```json
{
  "tenant_id": "acme",
  "repo_id": "monorepo",
  "commit_oid": "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
  "root_tree_oid": "9f8e7d6c5b4a9f8e7d6c5b4a9f8e7d6c5b4a9f8e",
  "object_format": "sha1",
  "commit_object_b64": "...",
  "manifest_encoding": "zstd-ndjson-v1",
  "manifest_url": "https://s3.region.amazonaws.com/.../snapshots/v1/...?X-Amz-Expires=120",
  "manifest_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "entry_count": 48210
}
```

- **Small Manifests (`≤ 4 MiB`):** May be returned inline (or served directly from Valkey) to avoid a second RTT.
- **Large Manifests (`> 4 MiB`):** Stored compressed (`zstd`) in S3 under `snapshots/v1/{commit_oid[0:2]}/{tenant_id}/{repo_id}/{commit_oid}.manifest.zst` and served via a short-lived presigned GET URL (`TTL ≤ min(token_remaining_ttl, 120s)`) with `manifest_sha256` integrity digest.
- **Deterministic Manifest Entries:** Each record carries `(path, mode, blob_oid, size_bytes)` sorted in canonical Git tree order (including gitlink/submodule `160000` and symlink `120000` modes) so any client can reconstruct exact Git tree objects byte-for-byte.
- **Cold Generation:** On Valkey + S3 miss, `stravin-edge` coalesces concurrent requests via `singleflight` and calls `stravin-node` once to walk the commit's tree and persist the immutable manifest.

### 4.2 Tenant-Scoped Content-Addressed Blob Fetch API

To hydrate individual blobs without negotiating packfiles—and to share warm immutable blob objects across forks and multi-repo workspaces within the same tenant—Core stores extracted blobs under a **strictly tenant-scoped, prefix-sharded S3 layout**:

```text
s3://git-objects-{region}/
  {oid[0:2]}/{tenant_id}/blobs/{oid}
```

**Batch Presign Endpoint (`stravin-edge`):**

```http
POST /v1/repos/{tenant_id}/{repo_id}/blobs:presign HTTP/1.1
Host: git.stravin.internal
Authorization: Bearer <commit_oid-pinned-token>
Content-Type: application/json

{
  "commit_oid": "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
  "oids": ["4b825dc642cb6eb9a060e54bf8d69288fbee4904"]
}
```

- **Tenant-Scoped Deduplication (Never Cross-Tenant):** Because the key is `{oid[0:2]}/{tenant_id}/blobs/{oid}`, forks and multi-repo workspaces belonging to `tenant_id` automatically hit warm blobs without client upload-back. Blobs are **never** shared across different `tenant_id` values.
- **Cold-Miss Hydration:** If a requested `oid` is not yet materialized under `{oid[0:2]}/{tenant_id}/blobs/{oid}`, `stravin-edge` requests extraction from `stravin-node` (coalesced by `singleflight`), writes the immutable raw blob idempotently to S3, and returns the presigned GET URL (`TTL ≤ min(token_remaining_ttl, 120s)`).
- **Optional Read-Through via `stravin-run` `/v1/cache/cas/*` Proxy:** In cloud or third-party microVM pools with a co-located NVMe proxy ([Run Artifacts & Cache §2.2](../interfaces/run-artifacts-cache.md#22-regional-placement-third-party-provider-override-policy)), `stravin-runner` may route blob reads through the tenant-scoped `/v1/cache/cas/*` proxy so adjacent jobs on the same host/AZ hit local NVMe before falling back to Core's presigned S3 URLs. No client upload-back is required; blobs remain read-only from the runner's perspective.

---

## 5. Tier 4: Opt-In Client-Side Virtual Filesystem Checkout

Tier 4 runs inside `stravin-runner` and is enabled explicitly via `stravin-actions/checkout` (opt-in input, disabled by default until proven per workload).

```mermaid
sequenceDiagram
    participant Action as stravin-actions/checkout
    participant Runner as stravin-runner (VFS Driver)
    participant Edge as stravin-edge
    participant BlobStore as S3 / NVMe CAS Proxy
    participant Job as Build / Agent Process

    Action->>Runner: Request VFS checkout (repo, commit_oid, token)
    Runner->>Edge: GET /v1/repos/{tenant}/{repo}/snapshots/{commit_oid}
    Edge-->>Runner: Commit object + root_tree_oid + Tree Manifest
    Runner->>Runner: Init .git, write commit, rebuild all tree objects bottom-up
    Runner->>Runner: Verify computed_root_tree_oid == commit.root_tree_oid
    Note over Runner: Fail closed on any Merkle mismatch
    Runner->>Runner: Write .git/index (exact modes, OIDs, sizes)
    Runner->>Runner: Mount virtual working tree (0 blob bytes on disk)
    Runner-->>Action: Checkout complete (HEAD -> commit_oid)

    Job->>Runner: stat("services/api/main.go")
    Runner-->>Job: Exact size & mode from manifest (0 network I/O)

    Job->>Runner: open("services/api/main.go", O_RDONLY)
    alt Local Runner Cache Hit
        Runner-->>Job: Serve verified bytes from local cache
    else First Open (Cache Miss)
        Runner->>Edge: POST /v1/repos/{tenant}/{repo}/blobs:presign (oid)
        Edge-->>Runner: Presigned GET URL (TTL <= 120s)
        Runner->>BlobStore: HTTPS GET blob
        BlobStore-->>Runner: Raw blob bytes
        Runner->>Runner: Verify Git object hash == manifest blob_oid
        Runner->>Runner: Persist to local runner cache
        Runner-->>Job: Return file descriptor
    end

    Job->>Runner: open("services/api/main.go", O_WRONLY)
    Runner->>Runner: Copy-on-Write materialize to local writable layer
    Runner-->>Job: Writable file descriptor
```

### 5.1 Local `.git` Reconstruction & Merkle Root Verification

1. **Initialize Bare Metadata:** Create `.git/objects`, `.git/refs`, `HEAD` (detached at `commit_oid`), and `config` with matching `extensions.objectformat` (`sha1` or `sha256`).
2. **Verify Commit Object:** Hash `commit_object_b64` with the Git object header (`commit <len>\0<payload>`) and assert the digest equals the requested `commit_oid`. Extract `root_tree_oid` from the verified commit payload.
3. **Bottom-Up Tree Reconstruction:** Group manifest entries by directory depth. For each directory from deepest leaf up to the repository root, construct the canonical Git tree object (`<mode> <name>\0<raw_oid_bytes>` sorted by Git's tree-entry ordering rules), compute its object hash, and write the tree object into `.git/objects`.
4. **Merkle Root Assertion:** Assert `computed_root_tree_oid == commit.root_tree_oid`. If they differ by even one bit, **abort checkout immediately**, delete the partial workspace, and fail closed with an integrity error.
5. **Index Population:** Write `.git/index` entries using the verified `(path, mode, blob_oid, size_bytes)` tuples and matching virtual `stat` metadata so `git status`, `git diff`, and `git rev-parse HEAD` operate without hydrating untouched files.

### 5.2 Lazy Hydration & Copy-on-Write Semantics

- **Metadata Operations (`stat`, `readdir`, `readlink`):** Served purely from the in-memory manifest with zero network calls.
- **Read Hydration (`open` with read flags):** Fetches the blob from local runner cache if present; otherwise hydrates from the tenant-scoped blob API (with bounded single-flight deduplication and optional small-batch prefetch for sibling files), verifies `git_blob_hash(bytes) == manifest.blob_oid` before exposing any byte, and caches locally.
- **Write Operations (`open` with write/truncate, `unlink`, `rename`, `chmod`):** Triggers copy-on-write (CoW): if modifying an existing virtual file, hydrate and verify first, then promote the file into the runner's local writable overlay. Untouched files remain virtual.
- **Submodules:** When `submodules: false` (default), gitlink (`160000`) entries appear as empty directories matching standard Git behavior. When `submodules: true|recursive`, submodule checkouts either recurse via Tier 4 (if hosted in the same tenant) or fall back cleanly to Tier 1/2.

---

## 6. Security, Tenant Isolation & Trust Boundaries

| Control | Requirement |
| :--- | :--- |
| **Tenant Boundary** | Every S3 prefix (`pack-cache/v1/`, `bundles/{tenant_id}/`, `snapshots/v1/.../{tenant_id}/`, `{oid[0:2]}/{tenant_id}/blobs/{oid}`) and Valkey key is strictly scoped to `tenant_id`. Cross-tenant blob deduplication is forbidden. |
| **Authorization Order** | `edge.AuthorizeTenant`, scope checks (`git:read`, `git:bundle:read`), `commit_oid` pin validation, and Valkey `jti` revocation checks execute **before** any cache lookup or presign call. |
| **Blob Reachability Scoping** | When a token is pinned to `commit_oid`, `blobs:presign` validates that requested `oid`s belong to the authorized tenant and repository scope (or are members of the pinned commit's verified manifest), preventing arbitrary tenant-wide OID probing by `untrusted-pr` jobs. |
| **Cryptographic Integrity** | Tier 4 clients independently verify `commit_oid`, bottom-up Merkle `root_tree_oid`, and every hydrated `blob_oid`. Any mismatch fails closed. |
| **Path & Symlink Safety** | Manifest ingestion rejects `..` traversal components, leading `/`, NUL bytes, duplicate entries, and symlinks targeting `.git/`. |
| **Zero Storage Credentials** | Runners never receive AWS IAM credentials for Core's S3 bucket or DynamoDB table. Presigned URLs expire in `≤ min(token_remaining_ttl, 120s)`. |

---

## 7. Failure Modes, Graceful Fallback & Teardown

| Failure Scenario | Behavior |
| :--- | :--- |
| **Host lacks FUSE / VFS support (e.g., unprivileged container)** | `stravin-actions/checkout` detects VFS unavailability before mount and falls back automatically to Tier 1 (`--depth=1 --filter=blob:none`) or Tier 2 (`bundle-uri`), logging a structured notice. |
| **Snapshot API unavailable or returns `5xx` / `404`** | `stravin-actions/checkout` falls back cleanly to standard Protocol v2 Git checkout (Tier 1 / Tier 2). |
| **Merkle root or hydrated blob hash mismatch** | **Never falls back silently.** Fails closed immediately with `INTEGRITY_ERROR`, emits a security alert/span attribute, and aborts the job. |
| **Transient blob hydration timeout / `429` / `503`** | VFS driver retries with bounded exponential backoff + jitter (respecting job cancellation context); persistent failure returns `EIO` to the reading process and marks the job `INFRA_ERROR`. |
| **Valkey or S3 pack cache unavailable (Tier 1)** | `TieredPackCache` logs a warning and forwards transparently to `stravin-node`. |
| **Job completion or `< 200 ms` cancellation** | `stravin-runner` unmounts the virtual working tree (lazy unmount fallback if a child process lingers after `SIGKILL`), wipes local blob scratch space, and revokes the job's token `jti`. |

---

## 8. Observability & Phased Rollout

### 8.1 Key Telemetry & Metrics

- **Tier 1 (`stravin-edge`):** Pack cache hit/miss ratio and bytes served segmented by `tier` (`valkey`, `s3`, `singleflight`) and `fetch_class` (`full`, `blobless_partial`).
- **Tier 2 (`stravin-edge`, `stravin-pack`):** `bundle-uri` advertisements, presigned URL issuances, bundle age at serve time, and `git:bundle:read` scope suppressions.
- **Tier 3 (`stravin-edge`, `stravin-node`):** Snapshot manifest cache hit/miss ratio, manifest generation latency, tenant blob presign latency, and cold-miss blob extraction count.
- **Tier 4 (`stravin-runner`):** Checkout wall-clock duration, Merkle verification duration, percentage of manifest files hydrated per job, blob hydration p50/p99 latency, and fallback/integrity-error counts. Every call propagates W3C `traceparent` so runner checkout spans link directly to `stravin-edge` and `stravin-node` traces.

### 8.2 Phased Rollout

1. **Phase 1 — Tier 1 (`stravin-edge`):** Ship canonical Protocol v2 key normalization for `--depth=1 --filter=blob:none` in `TieredPackCache` with unit and concurrent singleflight tests.
2. **Phase 2 — Tier 2 (`stravin-pack` + `stravin-edge` + `stravin-node`):** Wire end-to-end `bundle-uri` (`latest.bundle`) generation, `git:bundle:read` gating, and presigned S3 offload; verify with unmodified `git` clients.
3. **Phase 3 — Tier 3 (`stravin-edge` + `stravin-node`):** Ship Commit Snapshot + Tree Manifest API and tenant-scoped `{oid[0:2]}/{tenant_id}/blobs/{oid}` presign/hydration API with tenant isolation tests.
4. **Phase 4 — Tier 4 (`stravin-runner` + `stravin-run` + `stravin-actions/checkout`):** Ship opt-in VFS checkout runtime, Merkle root verifier, optional `/v1/cache/cas/*` read-through proxy support, and `stravin-actions/checkout` opt-in inputs with automatic fallback.

---

## Related Documents

- [ADR-0008: Four-Tier Checkout Acceleration and Opt-In Lazy-Blob Virtual Filesystem](../adr/0008-checkout-acceleration-and-lazy-blob-vfs.md)
- [Performance & Throughput Scaling](performance.md)
- [Storage Layer: S3 & DynamoDB](storage.md)
- [Core ⟷ Run Interface](../interfaces/core-run.md)
- [Run Artifacts & Cache Interface](../interfaces/run-artifacts-cache.md)
