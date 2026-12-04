# Stravin Architecture & Design

**Stravin** is a stateless, multi-region hosted Git platform built in Go on AWS S3 and DynamoDB. It separates durable object storage from reference linearization so repositories scale to high concurrent push and fetch rates without penalizing home-region write latency for cross-region high availability.

!!! info "Current Implementation Status (`stravin-dev/core` `v1.22.x` + `stravin-dev/platform`)"
    **Implemented today (Local Docker Compose):**

    - **`stravin-dev/core` (`v1.22.0`):** Full local Docker Compose stack backed by **Floci** (S3, DynamoDB, DynamoDB Streams, KMS), **Valkey** (tiered pack-response cache + `jti` revocation), and **NATS JetStream**, with all five Go daemons (`stravin-edge`, `stravin-node`, `stravin-pack`, `stravin-ctrl`, `stravin-relay`), the `stravin.core.v1.GitData` gRPC API (`GetDiff`, `GetBlob`, `ListTree`, `ListRefs`, `GetCommitLog`, `InitRepo`, `MergeRefs`, `DeleteRef`), dynamic SSH key resolution and per-repo RBAC via `stravin-auth`, KMS-encrypted `S3PackCache`, `stravin-admin` CLI, `stravin-loadgen`, and `stravin-chaos`.
    - **`stravin-dev/platform`:** Full platform monorepo running locally in Docker Compose with Geo-Ready **PostgreSQL** (`auth`, `review`, `run`, `gate`, `webhooks`, `notify` schemas), **Temporal** dev server, all 9 Go services (`stravin-web`, `stravin-auth`, `stravin-review`, `stravin-run`, `stravin-runner`, `stravin-gate`, `stravin-index`, `stravin-webhooks`, `stravin-notify`), `stravin-migrate`, and the **React 19 + Tailwind CSS + `@pierre/diffs` + `@pierre/trees`** SPA.
    - **`stravin-dev/observability` & `stravin-dev/actions`:** Consolidated **OpenTelemetry + Grafana LGTM** observability stack (`stravin-obs` network, 9 provisioned Grafana dashboards including `stravin-temporal`) and 8 first-party standard workflow actions (`checkout`, `cache`, `upload-artifact`, `download-artifact`, `setup-go`, `setup-node`, `setup-python`, `templates`).

    **TBD / Planned (not yet built):** Production Kubernetes deployment manifests, Helm umbrella charts, autoscaling controllers (HPA/KEDA), **Cilium (eBPF)** production service mesh, and real AWS multi-region provisioning.

## Platform Overview

Stravin is structured as a bare Git storage engine (**Stravin Core**) carrying modular upper platform layers:

| Layer | Name | Scope |
| :--- | :--- | :--- |
| **Bare Git Engine** | **Stravin Core** | Multi-region Git wire protocol (SSH / Smart HTTP), immutable S3 packfile storage, DynamoDB Ref-CAS, Wasm hooks, and sharded compaction |
| **Code Review & UI** | **Stravin Review** | Pull requests, stacked diffs, inline review, and repository browser |
| **CI / Runners** | **Stravin Run** | Ephemeral build/test runners, pipelines, and isolated execution sandboxes |
| **Code Search** | **Stravin Index** | Trigram full-text search, symbol navigation, and cross-repository dependency graphs |
| **Merge & Policy** | **Stravin Gate** | Serialized merge queues, branch protection, policy checks, and agent guardrails |

## Three-Tier Naming Convention

Stravin separates brand identity from operational clarity across three tiers:

1. **Umbrella Platform (`Stravin`):** A coined two-syllable root (*strata* for layered S3 packfiles and compaction tiers + *rivet/tenon* for atomic immutable binding). Avoiding Git-specific terms at the umbrella level lets CI, code review, search, and merge queues sit cleanly underneath.
2. **Product Layers (`Stravin <Noun>`):** Each functional layer pairs the platform name with a single plain noun: `Stravin Core`, `Stravin Review`, `Stravin Run`, `Stravin Index`, and `Stravin Gate`.
3. **Go Daemons & Admin CLI (`stravin-<role>`):** Every service binary, container image, and `cmd/` package maps directly to its operational role:
    - `stravin-edge` — SSH / Smart HTTP ingress, authentication, tiered Valkey + S3 full-clone pack response cache, and home-region routing proxy
    - `stravin-node` — Stateless virtual Git replica with warm NVMe bare-repo caches, pure-Go Protocol v2 `ls-refs`, and `wazero` Wasm sync hook execution
    - `stravin-pack` — Out-of-band sharded packfile compaction, index generation, and delayed garbage collection
    - `stravin-ctrl` — Multi-region failover orchestration, regional write leases, fencing epochs, and post-failover integrity scrubbing
    - `stravin-relay` — Pure DynamoDB Streams -> NATS JetStream (`STRAVIN_CORE`) transactional outbox relay (replaced `stravin-hook` per [ADR-0001](adr/0001-platform-transport-events-webhooks.md); outbound HTTP webhooks live in `stravin-webhooks`)
    - `stravin-admin` (`cmd/stravin-admin`) — Operational CLI for managing repositories (`repo`), Tier 1 Wasm hooks (`hook`), and Tier 2 webhooks (`webhook`)

## Organization Repositories & Licensing

Splitting repositories by role keeps open-source engine code, documentation, marketing copy, and brand assets on clean legal and deployment boundaries.

| Repository | Purpose | Go Module / Hosting | License |
| :--- | :--- | :--- | :--- |
| `stravin-dev/core` | Stateless, multi-region Git storage engine in Go backed by S3 and DynamoDB | `stravin.dev/core` (via `?go-get=1` vanity import tag) | **Apache 2.0** |
| `stravin-dev/platform` | Unified platform monorepo (Go services: `auth`, `review`, `run`, `runner`, `gate`, `index`, `webhooks`, `notify`, `web`, `migrate`; Geo-Ready Postgres migrations; React 19 UI; local Docker Compose) | `stravin.dev/platform` | **Apache 2.0** |
| `stravin-dev/observability` | Consolidated local OpenTelemetry Gateway + Grafana LGTM stack (`prometheus`, `tempo`, `loki`, `grafana` on `:3001`) and 9 provisioned health-tree dashboards | Local Compose (`stravin-obs`) | **Apache 2.0** |
| `stravin-dev/actions` | First-party standard actions (`checkout`, `cache`, `upload-artifact`, `download-artifact`, `setup-go`, `setup-node`, `setup-python`) and YAML/CUE workflow templates per [ADR-0005](adr/0005-workflow-execution-and-runner-runtime.md) | `stravin-dev/actions/*@v1` | **Apache 2.0** |
| `stravin-dev/architecture` | Platform architecture and technical design documentation (this site) | GitHub Pages subdomain of `stravin.dev` | **Apache 2.0** |
| `stravin-dev/website` | Official apex marketing site (`stravin.dev`), Astro on Cloudflare Workers (also serves `?go-get=1` vanity middleware) | `stravin.dev` | **All Rights Reserved** (or Split License: Apache 2.0 code + All Rights Reserved copy/assets) |
| `stravin-dev/assets` | Brand identity, SVG marks, color palette, typography, and visual assets | Static brand asset repository | **All Rights Reserved** |
| `stravin-dev/.github` | Organization profile README, community health files, and reusable workflow templates | GitHub org defaults | **Apache 2.0** |

!!! note "Brand & Visual Assets"
    All Stravin logos, SVG lockups, typography specifications, color palettes, and CSS design tokens are maintained separately in `stravin-dev/assets`.

### Licensing Rationale

- **Apache 2.0 for `stravin-dev/core`:** Chosen over MIT for three infrastructure-grade protections: an explicit contributor patent grant with a defensive retaliation clause, explicit trademark reservation in Section 6 (preventing forks from appropriating the **Stravin** brand), and frictionless enterprise adoption aligned with CNCF norms. Apache 2.0 remains fully permissive for proprietary or commercial upper layers.
- **GPLv2 Subprocess Boundary:** Upstream `git/git` is licensed under GPLv2-only, which is incompatible with Apache 2.0 for direct linking (such as static `cgo` linking without an exception). `stravin-dev/core` avoids derivative-work coupling by invoking `git` binaries (`git-upload-pack`, `git-receive-pack`, `git index-pack`) strictly as separate OS subprocesses communicating over pipes/stdin/stdout, alongside pure-Go packfile and protocol implementations.
- **All Rights Reserved / Split License for `stravin-dev/website`:** Keeping `stravin-dev/website` public provides free GitHub Actions minutes without granting open-source reuse of marketing copy or design. Default copyright (**All Rights Reserved**) is the simplest boundary; a split license (Apache 2.0 for Astro/Workers source code, All Rights Reserved for copy and visual assets) is used only if sharing Workers middleware openly is desired.

## Stravin Core Design Documents

- [System Topology & Request Flows](core/topology.md) — Architectural comparison with GitHub Project Rubicon and Cursor Continuity, multi-region topology, Go service responsibilities, and write/read/compaction flows.
- [Storage Layer: S3 & DynamoDB](core/storage.md) — Immutable sharded S3 pack plane, durability-before-visibility, S3 CRR + RTC, DynamoDB Global Tables (MREC vs. MRSC), and adaptive key-sharded schema.
- [Multi-Region HA & Consistency](core/ha-consistency.md) — Resolving the metadata-before-blob race condition, transparent origin fallback, disaster failover scrub and ref rewind, split-brain fencing, and CAP/PACELC analysis.
- [Performance & Throughput Scaling](core/performance.md) — Single-repository throughput ceilings across workload regimes, DynamoDB and S3 bottleneck math, tiered LSM compaction, and shard read fan-out mitigation.
- [Server-Side Hooks](core/hooks.md) — Three-tier hook architecture combining synchronous `wazero` WebAssembly gates overlapped with S3 uploads, DynamoDB Streams transactional outbox for async hooks, `HookHostABI`, and resource guardrails.
- [Sandboxed Execution & Multi-Tenancy](core/isolation-multitenancy.md) — Linux namespace/cgroup v2 sandboxing vs. tenant-pinned microVMs, Git config lockdown, multi-tenant performance impact, avoiding orders-of-magnitude traps, and Day-1 architectural seams.

## Product-Stack Interfaces

Dedicated meet-in-the-middle interface contracts across **Stravin Core**, **Stravin Review**, **Stravin Run**, **Stravin Index**, **Stravin Gate**, and platform foundation services (**Stravin Webhooks** `stravin-webhooks`, **Stravin Auth** `stravin-auth`, and **Stravin Notify** `stravin-notify`), backed by **Cilium (eBPF)** transport, **NATS JetStream** internal events, and **Temporal** durable workflows for Run and Gate:

- [Product-Stack Interface Overview & Matrix](interfaces/index.md) — System-wide topology, intersection matrix, shared canonical identifiers, Cilium + app-level tenancy rules, NATS JetStream event envelope, Temporal workflow boundaries, and versioning conventions.
- [Core ⟷ Review](interfaces/core-review.md) — Git Smart HTTP/SSH, proposed read-only Git Data/Diff gRPC API, PR ref namespaces, `stravin.core.*.*.ref.updated` JetStream events, and Tier 1 Wasm hook rejections.
- [Core ⟷ Run](interfaces/core-run.md) — Ephemeral runner clone/fetch leveraging Valkey+S3 pack cache and `bundle-uri`, scoped Git tokens, push/tag JetStream triggers, and Run's Temporal workflows.
- [Core ⟷ Index](interfaces/core-index.md) — Incremental indexing and replay backfill from `STRAVIN_CORE` JetStream events, tree/blob read path, `default_branch` and `object_format` metadata, and repository tombstones.
- [Core ⟷ Gate](interfaces/core-gate.md) — Protected-ref enforcement via synchronous `wazero` Wasm pre-receive hooks (`HookHostABI`), atomic Ref-CAS merges, speculative refs (`refs/stravin/gate/*`), `failover_epoch` fencing, and Gate's Temporal workflows.
- [Review ⟷ Run](interfaces/review-run.md) — Check suite/run lifecycle over NATS JetStream, inline annotations, live log streaming URLs, idempotent re-run/cancel commands, stacked-diff check inheritance, and Run's Temporal workflows.
- [Review ⟷ Gate](interfaces/review-gate.md) — PR approval and policy eligibility snapshots, idempotent enqueue/dequeue/priority API, JetStream queue feedback, atomic stacked-diff merge groups, and Gate's Temporal workflows.
- [Run ⟷ Gate](interfaces/run-gate.md) — Speculative merge-queue batch builds, JetStream verdicts bound to `(tree_oid, commit_oid, policy_version, app_id)`, fast cancellation on queue eviction/reset, and independent Temporal workflows for Run and Gate.
- [Review ⟷ Index](interfaces/review-index.md) — PR diff code intelligence (hover, go-to-definition, find-references, cross-repo callers) over Cilium mTLS with RBAC filtering and graceful lag fallback.
- [External Webhooks](interfaces/external-webhooks.md) — Dedicated `stravin-webhooks` service consuming internal NATS JetStream streams for outbound machine-to-machine HTTP delivery, KMS HMAC-SHA256 signing, SSRF isolation, and DLQ replay.
- [Platform Auth](interfaces/platform-auth.md) — Dedicated `stravin-auth` IAM/Auth/STS service: standalone-first local auth, pluggable `IdentityProvider` SSO seam (Phase 1 OIDC, optional WorkOS SSO, future SAML 2.0) and `DirectorySyncAdapter` seam (native SCIM 2.0, optional WorkOS Directory Sync), local JWKS + Valkey `jti` deny-list off the hot path, and `STRAVIN_AUTH` revocation events.
- [Platform Notify](interfaces/platform-notify.md) — Dedicated `stravin-notify` human-facing user notification service (parallel to `stravin-webhooks`): preferences, quiet hours, digest batching, `stravin-auth` RBAC leak prevention, and pluggable `ChannelAdapter` delivery (In-App Inbox + WS/SSE, Email, Web Push, Slack/Teams/Discord).
- [Run Artifacts & Cache](interfaces/run-artifacts-cache.md) — Dual-mode `STRAVIN_RUNTIME_URL` and `STRAVIN_CACHE_URL` wire contract shared by `stravin-run`, `stravin-runner`, and `stravin-dev/actions`.

## UI Design

GitHub-familiar developer ergonomics styled with Stravin's architectural branding and optimized for clarity and progressive disclosure:

- [UI Design Overview & Shell](ui/index.md) — Design principles, canonical Stravin brand tokens, unified shell top header and attached tab nav, global search modal (`/search`), and responsive breakpoints.
- [Profiles (`User` & `Organization`)](ui/profiles.md) — Unified personal/multi-member org model, bounded nested organizations (`depth 0..3`), Markdown org descriptions, pin toggles, and redesigned `People` tab.
- [Repository Overview (`Code`)](ui/repository-overview.md) — Non-collapsible `FileTreePanel`, inline `GoToFileInput`, `Preview | Code | Blame` viewer, verified commit bar, sanitized `README.md`, and `About` rail.
- [Pull Requests (`Stravin Review`)](ui/pull-requests.md) — Pull Requests list with labels and sidebar filter icons, stacked diff strip, `@pierre/trees` collapsible Files Changed tree, `@pierre/diffs` inline line/range selection and `Suggest change`, and unified Checks & Gate merge box.
- [Actions & Workflows (`Stravin Run`)](ui/actions-runs.md) — Workflow run list with sidebar filter icons, `Hosted` vs `External OIDC` runner pools, visual Temporal Job DAG with `tree_oid` verdict reuse, and live streaming step logs.
- [Settings (`Auth`, `Gate`, `Webhooks`, `Notify`, `Runners`)](ui/settings.md) — Postgres `settings_json`-persisted user/org/team/repo settings, protected branches and Merge Queue toggles, standalone vs SSO add-on (`stravin-auth`), external webhook redelivery (`stravin-webhooks`), and user notification channels (`stravin-notify`).

## Architecture Decision Records

- [ADR-0001: Platform Transport, Internal Events, External Webhooks, and Durable Workflows](adr/0001-platform-transport-events-webhooks.md) — Adopts Cilium (eBPF) sidecarless mTLS, NATS JetStream for internal async events, a dedicated `stravin-webhooks` service for outbound customer delivery, and Temporal as the official durable workflow engine for Run and Gate with a four-phase rollout plan.
- [ADR-0002: External Runner Seam, State-Machine Ownership, and OIDC App Authentication](adr/0002-external-runner-seam-and-oidc-auth.md) — Adopts a phased hybrid external runner seam (Phase 1 pull-based Job-Lease under Run's Temporal DAG; Phase 2 degraded-tier BYO-CI via `stravin-webhooks` + `app_id`-bound Checks API), scopes OIDC Apps strictly to external callers, and defines Core/Run/Gate security hardening invariants.
- [ADR-0003: Platform IAM, Authentication, STS, and Pluggable SSO Seam (`stravin-auth`)](adr/0003-platform-auth-and-sso-seam.md) — Defines standalone-first `stravin-auth` (passkeys, Argon2id, SSH keys, PATs, OIDC Apps, STS, coarse RBAC), pluggable `IdentityProvider` + `DirectorySyncAdapter` seams (OIDC, SCIM 2.0, optional WorkOS adapter, future SAML 2.0), local JWKS + Valkey `jti` hot-path isolation, and instant revocation propagation.
- [ADR-0004: Web Frontend Stack — Static TypeScript SPA + Go BFF (`stravin-web`)](adr/0004-frontend-stack-spa-go-bff.md) — Adopts a Vite-built Static TypeScript SPA (**React 19 + Tailwind CSS + `@pierre/diffs`** in the **`stravin-dev/platform`** monorepo, zero Node.js runtime in production) backed by a thin Go BFF (`stravin-web`), owning `HttpOnly`/`Secure`/`SameSite=Lax` cookie auth, mTLS/HTTP aggregation with `tenant_id` propagation, WebSocket/SSE stream proxying, strict CSP/security headers, and thin Go OpenGraph/SEO meta injection.
- [ADR-0005: Declarative YAML Workflow Execution, First-Party Action Repositories, and Runner Runtime](adr/0005-workflow-execution-and-runner-runtime.md) — Adopts `.stravin/workflows/*.yml` and `.cue` with shell-injection guardrails and file-based step commands, a `composite` + digest-pinned `oci` + optional sandboxed `wasm` action runtime (with no host `using: node`), first-party `stravin-dev/actions` repositories, a zero-dependency static Go `stravin-runner` with 1:1 local Docker parity, and Day-1 third-party microVM runner hooks.
- [ADR-0006: Bounded Nested Organizations, Monotonic Inheritance, and Cross-Cutting Team Overlays](adr/0006-nested-orgs-and-team-overlays.md) — Adopts bounded nested organizations (`depth 0..3`, configurable up to `4`), materialized `ancestor_ids`, shared sibling namespace invariant across orgs and repos, monotonic-only `MAX(role)` RBAC inheritance, cross-cutting `team_role_bindings`, immutable Core `(root_tenant_id, repo_id)` IDs, and canonical bare URLs (`GET /api/v1/resolve`) + `/-/` disambiguation.

## Implementation Roadmap

- [Full-Stack Build Waves](roadmap/full-stack-waves.md) — Implementation sequence from `stravin-dev/core` through the full `stravin-dev/platform` stack, React 19 web UI, Geo-Ready PostgreSQL schemas, and upcoming production Kubernetes/Cilium milestones.

## Operations & Tooling

- [Local Development](operations/local-dev.md) — 3-stack Docker Compose local development (`observability` -> `core` -> `platform`) using Floci (S3, DynamoDB, Streams, KMS), Valkey, NATS JetStream, Postgres, Temporal, `make load-test` / `make chaos-e2e`, and the upstream Floci PR policy.
- [Telemetry & Observability](operations/telemetry.md) — Consolidated OpenTelemetry + Grafana LGTM architecture in `stravin-dev/observability`, 9 provisioned health-tree dashboards (`stravin-overview`, `stravin-core`, `stravin-loadgen`, `stravin-valkey`, `stravin-events`, `stravin-platform-web-auth`, `stravin-platform-review-index`, `stravin-platform-run-gate`, `stravin-temporal`), and `GuardedMeter` cardinality enforcement.
- [Load Testing & Chaos Engineering](operations/load-testing.md) — Standalone `stravin-loadgen` (22 developer and AI agent Git scenarios, `BaseCloneCache`, `git fsck` oracle) and Toxiproxy `stravin-chaos` fault injection.
- [Service Scaling](operations/scaling.md) — Horizontal vs. vertical scaling playbooks and telemetry-driven triggers for Core daemons (`stravin-relay` in `vNext`) and `vNext` platform foundation services (**TBD / Planned** for production Kubernetes).
- [Zero-Downtime Deployment](operations/deployment.md) — Tool-agnostic Kubernetes rollout strategy covering N/N-1 compatibility, 4-wave regional Core ordering (`stravin-relay` in `vNext`), `vNext` platform service rollouts, and telemetry-gated rollbacks (**TBD / Planned** for production Kubernetes).
