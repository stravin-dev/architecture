# Post-Quantum Cryptography (PQC) Readiness & Crypto-Agility

- **Status:** Active Reference & Normative Standard
- **Last Audited:** 2026-12-05
- **Scope:** Direct Stravin application code, schemas, wire formats, and cross-service interface boundaries across `stravin-dev/core` (`v1.22.0`), `stravin-dev/platform`, `stravin-dev/actions`, `stravin-dev/observability`, and `stravin-dev/architecture` (including planned interfaces in `ADR-0007` (PR #36)).

---

## 1. Normative Crypto-Agility Rules

Every Stravin repository, service, and cross-service interface contract MUST adhere to the following rules so future post-quantum algorithm migrations require zero wire breaks or emergency schema rewrites:

1. **Versioned Encryption Envelopes:** Every at-rest ciphertext stored by Stravin MUST carry an explicit envelope header (`version`, key identifier or wrapped-DEK length, nonce, and authenticated associated data binding `tenant_id` / resource scope), matching `core/internal/crypto/cipher.go`. Raw unversioned `nonce || ciphertext` blobs are prohibited for new storage.
2. **Algorithm-Agile Signatures & JWKS (`alg` + `kid`):** All JWTs, JWS envelopes, and signed policy/checkpoint documents MUST carry explicit `alg` and `kid` headers and dispatch verification through an algorithm registry rather than hardcoded key types or fixed signature lengths. JWKS documents and verifiers MUST support mixed-algorithm retained keysets (e.g., `EdDSA` alongside RFC 9864 `AKP` / `ML-DSA`) for zero-downtime dual-verification rollouts.
3. **Unbounded Key & Signature Storage:** Database columns storing public keys, armored PGP blocks, COSE credentials, tokens, or ciphertexts MUST use unbounded `TEXT` or `BYTEA` (never `VARCHAR(N)` or `CHAR(N)`).
4. **Header & Item Size Budgets for PQC Payloads:**
    - Production HTTP/gRPC ingresses and proxies MUST configure header buffer limits to `>= 32 KB` to accommodate 3.3–4.6 KB ML-DSA signatures.
    - Internal service-to-service claims headers with large payloads (e.g., `x-stravin-principal-claims` carrying up to 128 `team_ids`) MUST NOT use PQC asymmetric signatures inside HTTP/2 headers; authenticate them via mTLS workload identity + compact HMAC-SHA256 or move large claims into the gRPC message body.
    - Large signed policy documents (e.g., `PolicyData`) MUST live in S3 (keyed by `bundle_sha256`) with only the pointer and hash in DynamoDB so PQC signatures never risk DynamoDB's 400 KB item cap.
5. **Pinned Hybrid PQC Key Exchange (HNDL Defense):**
    - All Stravin Go TLS 1.3 servers and clients MUST enforce `MinVersion: tls.VersionTLS13` with Go's hybrid PQC `X25519MLKEM768` curve preference intact, verified by automated tests.
    - Git SSH servers (`stravin-edge`) MUST advertise `mlkem768x25519-sha256` first in negotiated KEX, verified by automated tests, and accept `[]ssh.Signer` for multi-host-key dual-serving.
    - Production Kubernetes pod-to-pod traffic MUST NOT rely solely on classical X25519 WireGuard for HNDL defense on sensitive links (`stravin-edge <-> stravin-node`, `stravin-auth`, `stravin-webhooks`, OTLP collector); enable SPIFFE TLS 1.3 mTLS (`X25519MLKEM768`) or PQ-PSK WireGuard.
6. **Long-Lived Compliance Artifacts:** Signed audit checkpoints (e.g., `ADR-0007` (PR #36) S3 Object Lock Merkle checkpoints) MUST record explicit `hash_alg`, `sig_alg`, and `kms_key_id` metadata so long-lived anchors can upgrade to KMS `ML-DSA` (and `SHA-384`/`SHA-512` if required) without breaking historical chain verification.
7. **Classical Minimum Key-Strength Floor:** While RSA remains supported for interoperability (OIDC IdPs, WebAuthn, SSH), all RSA verification paths MUST enforce a `>= 2048`-bit modulus floor.

---

## 2. Threat Model & Responsibility Boundary

### 2.1 Headline Verdict

Stravin has a **strong cryptographic baseline** on symmetric encryption, hashing, key derivation, and database schemas, and already benefits from **Go 1.26** (`core`: Go 1.26.0, `platform`: Go 1.26.11), which enables hybrid post-quantum TLS 1.3 key exchange (`X25519MLKEM768`) by default:

- **Zero weak symmetric or legacy hash primitives** (`AES-128`, `DES`, `RC4`, `MD5`) exist anywhere in `core` or `platform`. The only two `crypto/sha1` usages are protocol-mandated (Git v2 pack/OIDs and OpenPGP v4 key fingerprints), and **both already have SHA-256 counterparts implemented** (`sha256` Git object format and RFC 9580 OpenPGP v6).
- **Zero `VARCHAR(N)` or fixed-length column caps** exist across all 24 PostgreSQL migrations in `platform/migrations/` — every public key, armored GPG block, COSE credential, token hash, and ciphertext column uses unbounded `TEXT` or `BYTEA`.
- **Six concrete crypto-agility gaps** exist in direct Stravin code and planned `ADR-0007` (PR #36) interfaces that must be hardened to keep future PQC adoption seamless:
    1. Hardcoded Ed25519-only JWT minting/verification in `platform/internal/auth/jwks.go` and classical-only JWK/alg allowlists in `core/internal/edge/jwks.go`, `core/internal/edge/auth_jwks.go`, and `platform/internal/auth/oidc.go`.
    2. Unversioned raw `nonce || ciphertext` AES-256-GCM encryption (no version byte, no `kid`, no AAD, no KMS wrap) in `platform/internal/webhooks/crypto.go`.
    3. Unrotated single-secret `HS256` JWTs without `kid` in `platform/internal/run/token.go` (plus an audience/algorithm mismatch with `stravin-edge`'s asymmetric JWKS verifier).
    4. Hardcoded classical algorithm allowlists in `platform/internal/auth/keys.go` (`ParseSSHPublicKey`) and `platform/internal/auth/webauthn.go` (`parseCOSEPublicKey`).
    5. Proxy/edge HTTP header size exposure (~5–11 KB) when `Authorization: Bearer`, `x-stravin-principal-claims`, or Gate Merge Tokens move from 64-byte Ed25519 signatures to 3.3–4.6 KB ML-DSA-65/87 signatures.
    6. Production pod-to-pod HNDL exposure if Cilium transparent WireGuard relies on classical X25519 without post-quantum pre-shared keys (PQ-PSK) or application-layer TLS 1.3 (`X25519MLKEM768`).

### 2.2 Quantum Threat Model & Urgency Tiers

| Threat Class | Primitives Affected | Quantum Algorithm | Urgency | Stravin Exposure |
| :--- | :--- | :--- | :--- | :--- |
| **Harvest-Now, Decrypt-Later (HNDL)** | Key exchange (TLS ECDHE/X25519, SSH KEX, WireGuard X25519), asymmetric key wrapping | Shor's algorithm (polynomial break) | **Immediate (P0)** | Intercepted Git clones/pushes, secrets, webhook payloads, or inter-service RPCs recorded today could be decrypted by a future CRQC. Go 1.26 TLS 1.3 (`X25519MLKEM768`) and `x/crypto/ssh` (`mlkem768x25519-sha256`) mitigate app-layer TLS/SSH; Cilium WireGuard and plaintext local/internal hops require explicit HNDL posture. |
| **Authentication & Signatures** | Ed25519, ECDSA (P-256/384/521), RSA (>=2048) for JWTs, OIDC, SSH host/user auth, WebAuthn, Git commits, Gate Merge Tokens, `PolicyData`, KMS Merkle checkpoints | Shor's algorithm (forgery once CRQC exists; no retroactive HNDL impact on short-lived tokens) | **Near-Term Agility (P1) / Medium-Term Migration (P2)** | Short-lived tokens (`<= 60s`–`5m`) cannot be forged retroactively, **except** long-lived compliance artifacts (signed Git commits, anchored `ADR-0007` (PR #36) audit checkpoints) whose verifiability spans years. Interface agility (`alg`/`kid`/size budgets) must land *before* `ADR-0007` ships. |
| **Symmetric Encryption, MACs, Hashing & KDFs** | AES-256-GCM, HMAC-SHA256, SHA-256/SHA-512, Argon2id, 256-bit CSPRNG tokens | Grover's algorithm (quadratic speedup halves effective key/preimage bit strength) | **Low / Monitor** | AES-256-GCM -> 128-bit post-quantum security (safe). HMAC-SHA256 with 256-bit keys -> 128-bit (safe). SHA-256 -> 128-bit preimage / ~85–128-bit collision (safe for current use; SHA-384/512 optional for multi-decade audit chains). Argon2id (64 MiB) -> memory-hard, quantum-resistant. **Git SHA-1 repos remain classically weak** and should default to SHA-256 for new repos when ecosystem allows. |

### 2.3 Responsibility Boundary: Stravin Direct Code vs. Upstream / External Services

| Layer | Owned Directly by Stravin | Owned by Upstream Libraries / External Services |
| :--- | :--- | :--- |
| **Transport (In-Transit)** | `core/internal/rpc/auth.go` (`tls.Config` policy, `MinVersion: TLS13`), `core/internal/edge/ssh.go` (`ssh.ServerConfig`), `platform` gRPC/HTTP/OTLP client TLS wiring | Go 1.26 `crypto/tls` (`X25519MLKEM768` default), `golang.org/x/crypto/ssh` v0.58/v0.59 (`mlkem768x25519-sha256`), edge CDN/proxy TLS, Cilium eBPF WireGuard/SPIFFE mTLS, AWS SDK v2 TLS, `pgx/v5` / `nats.go` / Valkey / Temporal TLS |
| **At-Rest Encryption** | `core/internal/crypto/cipher.go` (KMS envelope wire format, AAD, DEK cache), `platform/internal/webhooks/crypto.go` (secret cipher wire format) | AWS KMS (`GenerateDataKey` / `Decrypt` / future ML-KEM or PQC CMKs), S3 SSE-KMS, DynamoDB encryption at rest, PostgreSQL disk/volume encryption |
| **Tokens, Signing & Identity** | `platform/internal/auth/jwks.go` (JWKS mint/verify/rotate), `core/internal/edge/jwks.go` & `auth_jwks.go` (JWT verifier), `platform/internal/auth/oidc.go` (OIDC ID token verifier), `platform/internal/auth/keys.go` (SSH/GPG parsers), `platform/internal/auth/webauthn.go` (COSE/WebAuthn verifier), `platform/internal/run/token.go` (runtime JWTs), `platform/internal/review/signature.go` (Git commit sig verifier), `ADR-0007` (PR #36) Merge Tokens / `PolicyData` / `x-stravin-principal-claims` | Go `crypto/{ed25519,ecdsa,rsa,mlkem}` (and future stdlib `crypto/mldsa`), `ProtonMail/go-crypto/openpgp` v1.5.2 (via `circl` v1.6.3), OpenSSH client/server PQC standards, W3C WebAuthn / FIDO2 COSE PQC, external OIDC IdPs |
| **Integrity, Hashing & Secrets** | `core/internal/pack/types.go` (Git SHA-1/SHA-256), `core/internal/hooks/async/signer.go` & `platform/internal/webhooks/crypto.go` (HMAC-SHA256), `platform/internal/auth/password.go` (Argon2id), `platform/internal/auth/pat.go` (256-bit PAT/session/invite), `platform/internal/run/blob.go` (SigV4/HMAC URLs), `actions/cache/scripts/*` (SHA-256), `ADR-0007` (PR #36) audit hash chains | Go `crypto/{sha256,sha512,hmac}`, `golang.org/x/crypto/argon2`, Git upstream SHA-256 interoperability |

---

## 3. Current Cryptographic Inventory

### 3.1 Implemented Codebase Inventory

| Repo | File & Symbol | Current Algorithm / Library | Category | Quantum Risk | Owner |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `core` | `internal/crypto/cipher.go` (`KMSEnvelopeCipher`, `Encrypt`, `Decrypt`) | AWS KMS `AES_256` DEK wrap + local `AES-256-GCM` (`v1` envelope, 12B nonce, AAD = `header \|\| tenantID`, `SHA-256` cache key) | At-Rest | **Safe** (128-bit post-Grover; KMS CMK symmetric) | Stravin Direct (wire format) + AWS KMS |
| `core` | `internal/rpc/auth.go` (`LoadServerTLSCredentials`, `LoadClientTLSCredentials`) | `crypto/tls` `MinVersion: tls.VersionTLS13`, default `CurvePreferences` (Go 1.26 -> `X25519MLKEM768` hybrid KEX) + X.509 mTLS certs (RSA/ECDSA/Ed25519) | In-Transit / Auth | **KEX: PQC-Hybrid Safe**; **Cert sigs: Shor-broken** (upstream X.509) | Stravin Direct (policy) + Go 1.26 stdlib |
| `core` | `internal/rpc/auth.go` (`authorizeIncomingToken`) | Static shared bearer token (`x-stravin-internal-token`), `subtle.ConstantTimeCompare` | Auth | **Safe** (if >=256-bit entropy over TLS) | Stravin Direct |
| `core` | `internal/edge/ssh.go` (`NewSSHServer`, `LoadOrGenerateHostKey`) | `golang.org/x/crypto/ssh` v0.58.0; default KEX (`mlkem768x25519-sha256` supported); `ed25519` ephemeral host key | In-Transit / Auth | **KEX: PQC-Hybrid capable**; **Host/User key auth: Shor-broken** | Stravin Direct + `x/crypto/ssh` |
| `core` | `internal/edge/jwks.go` (`ParseJWKS`, `ParsePEMPublicKey`) & `internal/edge/auth_jwks.go` (`verifyJWTSignature`) | `EdDSA` (Ed25519), `ES256` (P-256), `RS256` (RSA >=2048) via Go stdlib `crypto/*` | Signing / Auth | **Shor-broken** (short-lived tokens: low HNDL, needs alg agility) | Stravin Direct |
| `core` | `internal/edge/auth_ssh_remote.go` (`AuthenticateSSHKey`, `verifyResolvedKey`) | `ssh.FingerprintSHA256`, `ssh.ParseAuthorizedKey`, constant-time key byte compare | Auth | **Fingerprint: Safe**; **SSH key alg: Shor-broken** | Stravin Direct + `x/crypto/ssh` |
| `core` | `internal/hooks/async/signer.go` (`SignPayload`, `VerifySignature`) | `HMAC-SHA256` (`X-Stravin-Signature-256: sha256=<hex>`) | Signing / Auth | **Safe** (128-bit post-Grover) | Stravin Direct |
| `core` | `internal/hooks/wasm/engine.go`, `internal/admin/service.go` | `SHA-256` content addressing of Wasm hook bundles (`hooks/{sha256}.wasm`) | Integrity | **Safe** | Stravin Direct |
| `core` | `internal/pack/types.go`, `internal/gitexec/gitexec.go`, `internal/gitexec/gitdata.go` | Git dual-hash `SHA-1` (default) and `SHA-256` (`--object-format=sha1\|sha256`) | Integrity | **SHA-1: Classically broken**; **SHA-256: Safe** | Stravin Direct + Git |
| `core` | `internal/telemetry/provider.go` (`otlptracegrpc.WithInsecure`) | Plaintext OTLP gRPC (local dev mode) | In-Transit | **Unencrypted** (must enable TLS in prod) | Stravin Direct + OTel SDK |
| `platform` | `internal/auth/jwks.go` (`JWKSManager`, `MintToken`, `VerifyToken`) | Hardcoded `Ed25519` (`EdDSA` / `OKP`), ephemeral in-memory keys, `maxRetained=3` | Signing / Auth | **Shor-broken** (and zero algorithm agility) | Stravin Direct |
| `platform` | `internal/auth/oidc.go` (`NativeOIDCProvider`, `verifyJWKSignature`, `PKCEChallengeS256`) | `EdDSA`, `RS256` (missing 2048-bit floor), `ES256`; PKCE `S256` (`SHA-256`); 32B `crypto/rand` state/nonce | Signing / Auth | **ID token sigs: Shor-broken**; **PKCE/state: Safe** | Stravin Direct + External OIDC IdPs |
| `platform` | `internal/auth/webauthn.go` (`WebAuthnVerifier`, `parseCOSEPublicKey`, `verifyWebAuthnSignature`) | Hand-rolled COSE parser: `EdDSA (-8)`, `ES256 (-7)`, `RS256 (-257, >=2048b)`; `SHA-256` rpID/clientData | Auth | **Shor-broken** (no COSE `kty=7` AKP support) | Stravin Direct + Browser/FIDO2 |
| `platform` | `internal/auth/keys.go` (`ParseSSHPublicKey`, `ParseGPGPublicKey`) | SSH allowlist: `ed25519`, `ecdsa-sha2-nistp{256,384,521}`, `rsa (>=2048b)`; OpenPGP v4 (`SHA-1` fp per RFC 4880) & v6 (`SHA-256` fp per RFC 9580) | Auth / Signing | **Key algs: Shor-broken**; **OpenPGP v6 fp: Safe** | Stravin Direct + `x/crypto/ssh` |
| `platform` | `internal/auth/password.go` (`PasswordHasher`) | `Argon2id` (`m=64 MiB, t=3, p=4, salt=16B, key=32B`), PHC format | KDF / Auth | **Safe** (memory-hard, Grover-resistant) | Stravin Direct + `x/crypto/argon2` |
| `platform` | `internal/auth/pat.go` (`GeneratePAT`, `GenerateSessionSecret`, `GenerateInvitationToken`, `HashSecret`) | 32-byte (256-bit) `crypto/rand` secrets + `SHA-256` hex hash at rest | Auth / Hashing | **Safe** (128-bit post-Grover) | Stravin Direct |
| `platform` | `internal/auth/workos.go` (`SignWorkOSWebhook`), `internal/auth/avatar_s3.go` (`signSigV4`) | `HMAC-SHA256` (WorkOS webhook & AWS SigV4) | Signing / Auth | **Safe** | Stravin Direct |
| `platform` | `internal/review/signature.go` (`SignatureVerifier`, `verifyPGP`, `verifySSH`) | `ProtonMail/go-crypto/openpgp` v1.5.2 (via `circl` v1.6.3) + `x/crypto/ssh` SSHSIG v1 (`sha256`/`sha512`) | Signing (Long-Lived) | **Classical sigs: Shor-broken**; **Library ready for RFC 9580 PQC** | Stravin Direct + `openpgp`/`circl` + `x/crypto` |
| `platform` | `internal/webhooks/crypto.go` (`AESGCMCipher`, `SignPayload`) | `AES-256-GCM` (raw unversioned `12B nonce \|\| ct`, nil AAD, ephemeral/static key) + `HMAC-SHA256` (`whsec_` 32B secret) | At-Rest / Signing | **Safe** (128-bit post-Grover), **but lacks envelope versioning/KMS** | Stravin Direct |
| `platform` | `internal/run/token.go` (`TokenManager`) | `HS256` (`HMAC-SHA256`) JWTs (`STRAVIN_RUNTIME_TOKEN`, `git:read`), single unrotated 32B secret, no `kid` | Signing / Auth | **Safe** (symmetric), **but lacks `kid`/rotation & diverges from JWKS** | Stravin Direct |
| `platform` | `internal/run/blob.go` (`LocalBlobStorage`, `S3PresignedBlobStorage`) | `HMAC-SHA256` presigned URLs + AWS SigV4 (`AWS4-HMAC-SHA256`) + `SHA-256` part ETag | Signing / Integrity | **Safe** | Stravin Direct |
| `platform` | `internal/web/middleware.go` (`generateCSRFToken`, `CSRFMiddleware`) | 32-byte `crypto/rand` double-submit CSRF token, `subtle.ConstantTimeCompare`, HSTS | Auth / Web | **Safe** | Stravin Direct |
| `platform` | `cmd/stravin-{index,review,run,web}/main.go`, `pkg/telemetry/telemetry.go` | `grpc/credentials/insecure` + `otlptracegrpc.WithInsecure()` (local dev) | In-Transit | **Unencrypted in local mode** (relies on Cilium/TLS in prod) | Stravin Direct |
| `actions` | `cache/scripts/restore.sh`, `cache/scripts/save.sh` | `SHA-256` cache key version digest & archive integrity verification; Bearer token (`STRAVIN_RUNTIME_TOKEN`) | Integrity / Auth | **Safe** | Stravin Direct |
| `observability` | `config/otel-gateway.yaml`, `config/loki.yaml`, `docker-compose.yml` | OTLP gRPC `tls: insecure: true`; Loki `auth_enabled: false`; Grafana anonymous admin (local dev stack) | In-Transit / Auth | **Unencrypted (dev-only)**; prod requires TLS 1.3 + auth | Stravin Direct (config) + OTel/Grafana |

### 3.2 Planned Architecture & `ADR-0007` (PR #36) Cryptographic Interfaces

| Source ADR / Doc | Planned Cryptographic Interface | Specified Primitive / Mechanism | Quantum Risk & Agility Notes |
| :--- | :--- | :--- | :--- |
| `ADR-0007` (PR #36) §0.2, [Core ⟷ Gate](../interfaces/core-gate.md) | **Gate Merge Token** (`AtomicRefCAS`, `TTL <= 60s`, single-use DDB `JTI#`) | Signed by Gate per-tenant merge key, published via Gate JWKS, verified locally by `stravin-node` | **Shor-broken** if Ed25519-only; must support algorithm-agile JWKS (`alg`/`kid`) and `>= 16 KB` gRPC metadata budget for ML-DSA-65/87. |
| `ADR-0007` (PR #36) §5.2, §5.5, [Core ⟷ Gate](../interfaces/core-gate.md) | **Signed Scope `PolicyData`** (`ConfigureRulesetPolicy`, cached in `stravin-node` RAM) | Signed by Gate per-tenant policy key; `bundle_sha256` recorded in audit log & verdicts | **Shor-broken** if Ed25519-only; must use a versioned detached/envelope signature (`version`, `alg`, `kid`, `sig`) and keep large `PolicyData` in S3 (pointer in DDB) to respect the 400 KB DDB item cap. |
| `ADR-0007` (PR #36) §5.1, [Core ⟷ Review](../interfaces/core-review.md) | **`x-stravin-principal-claims`** (edge -> node) & **Auth-signed scoped Core token** (Review -> Core `GitData`, `TTL <= 60s`) | Workload-signed header / Auth JWKS JWT carrying `org_roles[]`, `repo_role`, up to 128 `team_ids[]` | **Header bloat risk** when combined with PQC signatures (128 team ULIDs ~3.5 KB + ML-DSA-65 sig ~4.4 KB = ~8.5 KB, exceeding 8 KB default proxy/gRPC header limits). |
| `ADR-0007` (PR #36) §4.3 | **Audit Hash Chain & External Anchoring** (`gate.rule_evaluations`, `gate.ruleset_audit_log`, S3 Object Lock) | `SHA-256(prev \|\| JCS(row))`, genesis `"stravin-audit-v1"`, Merkle root signed every 5m with per-tenant **KMS audit key** | **Hash chain: Grover-safe** (128-bit); **KMS Merkle checkpoint signature: Long-lived & Shor-broken** if classical ECDSA/RSA — prime candidate for AWS KMS ML-DSA (`ML_DSA_65`/`ML_DSA_87`) once available, with explicit `alg`/`kid` metadata in checkpoint JSON. |
| `ADR-0007` (PR #36) §5.3 | **Native `get_signature_status_v3`** on `stravin-node` | Verifies Git commit GPG/SSH signatures in native Go against `stravin-auth` signing-key cache | Must share a single algorithm-agile verifier package with `stravin-review` (`internal/review/signature.go`) so OpenPGP v6 / PQC SSHSIG upgrades land once for both. |
| [ADR-0003](../adr/0003-platform-auth-and-sso-seam.md) | **Future Native SAML 2.0** (`IdentityProvider` seam) | XML Signature (XMLDSig) against pinned IdP X.509 cert | **Shor-broken** (RSA/ECDSA XMLDSig); keep strictly behind `IdentityProvider` seam inside `stravin-auth`. |
| [Core ⟷ Gate](../interfaces/core-gate.md), [Platform Auth](../interfaces/platform-auth.md) | **Production Pod-to-Pod Mesh** | Cilium eBPF transparent WireGuard + SPIFFE mTLS | **HNDL Risk on WireGuard:** standard WireGuard uses classical X25519; SPIFFE X.509 mTLS relies on TLS 1.3 (`X25519MLKEM768`) + classical X.509 leaf certs. |

---

## 4. Interface Boundary & Size-Limit Audit

### 4.1 Wire & Storage Size Budgets

PQC and hybrid primitives are **10x–100x larger** than Ed25519/X25519:

| Primitive | Public Key | Signature / Ciphertext | Base64url Overhead (Sig/CT) |
| :--- | :--- | :--- | :--- |
| Ed25519 / X25519 (current) | 32 B | 64 B / 32 B | ~86 B / ~43 B |
| ML-KEM-768 / `X25519MLKEM768` | 1,184 B / 1,216 B | 1,088 B / 1,120 B | ~1,452 B / ~1,494 B |
| ML-KEM-1024 | 1,568 B | 1,568 B | ~2,092 B |
| ML-DSA-65 (NIST Level 3) | 1,952 B | 3,309 B | **~4,412 B** |
| ML-DSA-87 (NIST Level 5) | 2,592 B | 4,627 B | **~6,170 B** |
| SLH-DSA-SHA2-128s / 256s | 32 B / 64 B | 7,856 B / 29,792 B | ~10.5 KB / ~39.7 KB |

Audit of every Stravin storage and wire boundary against these sizes:

1. **HTTP Headers & gRPC Metadata — HIGH RISK (`Authorization: Bearer`, `x-stravin-principal-claims`, Gate Merge Token):**
    - Go's `http.DefaultMaxHeaderBytes` is 1 MiB and gRPC's default `MaxHeaderListSize` is 16 MiB (`google.golang.org/grpc`), so Stravin's Go servers will not immediately reject a 6–10 KB header.
    - **However, L7 proxies and ingress controllers (edge CDNs, Envoy, nginx, AWS ALB) commonly enforce 8 KB–16 KB per-header or total-header limits.**
    - An **Auth-signed scoped Core token** (`ADR-0007` (PR #36) §5.1) with up to 128 `team_ids` (~3.5 KB JSON, ~4.7 KB base64url) + an **ML-DSA-65 signature** (~4.4 KB base64url) = **~9.2 KB** in a single `Authorization` or `x-stravin-principal-claims` header (or **~11 KB** with ML-DSA-87) — guaranteed to trip 8 KB proxy limits.
    - **Mitigation:** Keep `x-stravin-principal-claims` (internal edge -> node over mTLS gRPC) authenticated via **HMAC-SHA256** (64 B) or **mTLS workload identity** rather than a PQC asymmetric signature, OR pass large claims in the gRPC message body (`RequestMeta`) instead of HTTP/2 headers; for external JWTs, cap claims tightly and set ingress/proxy header buffers to `>= 32 KB` (and prefer ML-DSA-65 over SLH-DSA for wire tokens).
2. **DynamoDB Item Limits (400 KB hard cap, 1 KB `RH#s` budget) — MEDIUM RISK (`PolicyData`):**
    - `RH#s` (`ADR-0007` (PR #36) §4.4): embeds only `verdict_summary` while `< 1 KB`, spilling to sharded `HV#` otherwise. Does **not** store raw commit signatures -> **Safe**.
    - `JTI#` replay-protection item (`ADR-0007` (PR #36) §0.2): stores only `PK = T#{tenant_id}#JTI#{jti}` + TTL -> **Safe**.
    - `RULESET_POLICY` / `PolicyData` (`ADR-0007` (PR #36) §5.2): an ML-DSA-87 signature adds ~4.6 KB (negligible vs. 400 KB), **unless** `PolicyData` is stored inline in DynamoDB alongside thousands of explicit `repo_ids`. Keeping the signed `PolicyData` document in **S3** (keyed by `bundle_sha256`) with only the pointer + hash in DynamoDB guarantees immunity from the 400 KB DDB cap.
3. **PostgreSQL Schemas (`platform/migrations/`) — PASS (PQC-Ready):**
    - Verified across all 24 SQL migration files: **zero `VARCHAR(N)` or `CHAR(N)` columns exist**.
    - `auth.public_keys.public_key_material` (`TEXT`), `auth.gpg_keys.armored_key` (`TEXT`), `auth.passkey_credentials.public_key_cose` (`BYTEA`), `webhooks.endpoints.signing_secret_ciphertext` (`BYTEA`), and `auth.sessions.token_hash` (`TEXT`) all accept multi-kilobyte PQC keys/ciphertexts with zero schema migration.
4. **KMS Envelope Wire Format (`core/internal/crypto/cipher.go`) — PASS (PQC-Ready Length):**
    - Format: `[1B version=1][2B uint16 encDEKLen][encDEK][12B nonce][ciphertext + 16B GCM tag]`.
    - `uint16` `encDEKLen` permits up to **65,535 bytes** for the wrapped DEK — easily accommodating future KMS PQC-wrapped DEK blobs (e.g., ML-KEM-1024 ciphertext is 1,568 bytes).
5. **JWKS & OIDC Response Caps (`core/internal/edge/jwks.go`, `platform/internal/auth/oidc.go`) — PASS:**
    - `maxJWKSResponseBytes = 1 MiB` and `maxOIDCResponseBytes = 1 MiB`. Even 50 retained ML-DSA-87 public keys (~175 KB JSON) fit with >5x headroom.
6. **Git Commit Signature Parser (`platform/internal/review/signature.go`) — PASS:**
    - `ParseRawGitCommit` collects multi-line `gpgsig` headers with no fixed buffer cap, so 4–30 KB PQC OpenPGP/SSHSIG blocks parse cleanly.
7. **Webhook Signature Headers (`core/internal/hooks/async/signer.go`, `platform/internal/webhooks/crypto.go`) — PASS:**
    - Uses `HMAC-SHA256` (`X-Stravin-Signature-256: sha256=<64-hex>`), which is already quantum-safe and stays fixed at 71 bytes.

### 4.2 Algorithm Agility & Negotiation Gaps

| Component | File & Location | Hardcoded Assumption | Impact on PQC Migration |
| :--- | :--- | :--- | :--- |
| **`stravin-auth` JWKS Manager** | `platform/internal/auth/jwks.go` | Concrete `ed25519.PublicKey`/`PrivateKey` structs; `Document()` hardcodes `Kty: "OKP", Crv: "Ed25519", Alg: "EdDSA"`; `VerifyToken()` rejects `hdr.Alg != "EdDSA"` and `len(sigBytes) != 64`. | **Blocks** adding `ML-DSA-65` / `AKP` (RFC 9864) or hybrid dual-issuance without refactoring `signingKey` to a polymorphic `SigningKey` interface. |
| **`stravin-edge` JWKS Verifier** | `core/internal/edge/jwks.go` & `auth_jwks.go` | `parseRawJWK` switches only on `"OKP"` (Ed25519), `"EC"` (P-256), `"RSA"` (>=2048); `isAllowedJWTAlg` allows only `EdDSA`, `ES256`, `RS256`; no `"AKP"` (`pub` field per RFC 9864). | **Blocks** `stravin-edge` (and `stravin-node` if sharing this verifier for Gate Merge Tokens) from accepting PQC JWTs. |
| **OIDC ID Token Verifier** | `platform/internal/auth/oidc.go` | `verifyJWKSignature` switches only on `EdDSA`, `RS256`, `ES256`. `RS256` branch omits the `>= 2048`-bit modulus check enforced in `core/internal/edge/jwks.go`. | **Blocks** PQC-signed IdP ID tokens; classical hardening gap on RSA key size floor. |
| **SSH Public Key Registration** | `platform/internal/auth/keys.go` | `ParseSSHPublicKey` allowlists only `ed25519`, `ecdsa-sha2-nistp*`, `ssh-rsa`. | **Rejects** future OpenSSH PQC user key algorithms until allowlist is extended. |
| **WebAuthn COSE Verifier** | `platform/internal/auth/webauthn.go` | Hand-rolled CBOR/COSE parser accepts only `kty` 1/2/3 and `alg` `-8`/`-7`/`-257`. | **Rejects** future FIDO2/WebAuthn PQC passkeys (COSE `kty=7` AKP / ML-DSA). |
| **Webhook Secret Cipher** | `platform/internal/webhooks/crypto.go` | Raw `nonce (12B) \|\| ciphertext \|\| tag (16B)` with `nil` AAD, **no version byte**, **no `kid`**, and no KMS envelope. | **Cannot** rotate master key or migrate to KMS envelope encryption without breaking existing `signing_secret_ciphertext` rows or fragile trial decryption. |
| **Run Runtime Token Manager** | `platform/internal/run/token.go` | Hardcoded `alg: "HS256"`, **no `kid` header**, single unrotated `secret []byte`. Also mints `HS256` for `AudienceCoreEdge`, which `stravin-edge`'s asymmetric JWKS verifier rejects. | **Cannot** rotate signing secret without invalidating all in-flight jobs; diverges from platform-wide JWKS architecture. |
| **OpenPGP Key Parser** | `platform/internal/auth/keys.go` | **Good:** Already supports OpenPGP v6 (RFC 9580, SHA-256 fingerprint) and falls back to `gpg-alg-%d` for unknown alg IDs (including PQC draft IDs 30–36). | Ready at registration layer; verification delegates to `ProtonMail/go-crypto/openpgp` (which already includes `circl`). |

### 4.3 Key Lifecycle & Dual-Verification Readiness

- **What works today:**
    - `platform/internal/auth/jwks.go` retains `maxRetained` (default 3) keys indexed by `kid` for overlap-safe rotation.
    - `core/internal/edge/jwks.go` performs lock-free atomic map swaps (`atomic.Pointer`) and rate-limited on-demand JWKS refresh on unknown `kid` (`defaultJWKSRefreshCooldown = 10s`).
    - `webhooks.endpoints` supports dual-secret rotation (`signing_secret_ciphertext` + `previous_secret_ciphertext` + `secret_rotated_at`).
- **What is missing for PQC dual-verification:**
    - `auth/jwks.go` generates ephemeral in-memory keys on process restart (no KMS/HSM backing or persistent key store) and cannot serve mixed algorithms (`EdDSA` + `ML-DSA-65`) simultaneously across `kid`s.
    - `webhooks/crypto.go` lacks a key-version / envelope header on stored ciphertexts, preventing zero-downtime re-encryption from local AES-GCM to KMS envelope encryption.
    - `run/token.go` has no `kid` or retained previous-secret slice.
    - `core/internal/edge/ssh.go` registers a single `hostKey` (`cfg.AddHostKey(hostKey)`), though `golang.org/x/crypto/ssh.ServerConfig` natively supports multiple `AddHostKey` calls — adding a second PQC host key requires accepting `[]ssh.Signer` in `NewSSHServer`.

### 4.4 Symmetric, Hashing & Transport (HNDL) Posture

- **Symmetric & Hashing (Strong):**
    - Every symmetric cipher is **AES-256-GCM** (`core/internal/crypto/cipher.go`, `platform/internal/webhooks/crypto.go`).
    - Every MAC is **HMAC-SHA256** with 256-bit keys (`core/internal/hooks/async/signer.go`, `platform/internal/webhooks/crypto.go`, `platform/internal/run/{token,blob}.go`, `platform/internal/auth/{workos,avatar_s3}.go`).
    - Passwords use **Argon2id** (`64 MiB, t=3, p=4`); opaque tokens use **256-bit CSPRNG + SHA-256**.
    - Git SHA-256 repositories (`--object-format=sha256`) are already implemented and tested in `core/internal/pack/` and `core/internal/gitexec/`.
    - **Audit hash chain (`ADR-0007` (PR #36) §4.3):** `SHA-256(prev || JCS(row))` with domain-separated genesis `"stravin-audit-v1"` is Grover-safe today. Including an explicit `hash_alg` field (default `"sha256"`) in `gate.audit_chain_heads` and checkpoint manifests enables clean upgrade to `sha384`/`sha512` for multi-decade compliance archives without breaking historical verification.
- **Transport / HNDL Posture (Mixed — Needs Prod Verification):**
    - **Go 1.26 TLS 1.3 (`core/internal/rpc/auth.go`):** Enforces `MinVersion: tls.VersionTLS13` with default `CurvePreferences` -> **automatically negotiates `X25519MLKEM768` hybrid PQC KEX**.
    - **Git SSH (`core/internal/edge/ssh.go`):** Uses `golang.org/x/crypto/ssh` v0.58.0 with default `KeyExchanges` -> supports `mlkem768x25519-sha256` hybrid PQC KEX. Pin and assert `mlkem768x25519-sha256` as first negotiated KEX in automated tests so future config changes never silently downgrade it.
    - **Internal Platform Services & OTLP (`platform/cmd/*`, `observability/config/*`):** Currently dial with `grpc/credentials/insecure` and `WithInsecure()` in local dev, relying on **Cilium eBPF WireGuard/SPIFFE mTLS** in production Kubernetes. **Critical HNDL caveat:** standard kernel WireGuard (`Noise_IKpsk2`) uses classical X25519 unless paired with a post-quantum pre-shared key (PQ-PSK) or application-layer TLS 1.3 (`X25519MLKEM768`). Relying solely on classical WireGuard for pod-to-pod traffic leaves inter-service Git packs and secrets exposed to HNDL if network traffic is captured.

---

## 5. Prioritized Migration Waves

### Wave 0 (P0) — Immediate HNDL Protection & Zero-Cost Hardening

1. **Pin & Test Hybrid PQC KEX on All TLS 1.3 & SSH Ingresses (`core`):**
    - Add unit/integration tests in `core/internal/rpc/auth_test.go` and `core/internal/edge/ssh_test.go` asserting that TLS 1.3 negotiates `tls.X25519MLKEM768` and SSH advertises `mlkem768x25519-sha256` first.
    - Prepare `NewSSHServer` (`core/internal/edge/ssh.go`) to accept `[]ssh.Signer` (calling `cfg.AddHostKey` for each) so classical Ed25519 and future PQC SSH host keys can be served simultaneously.
2. **Harden Production Pod-to-Pod HNDL Transport & Ingress Buffers (`platform`):**
    - Ensure production ingress (edge proxy / Envoy / ALB) has `X25519MLKEM768` enabled and HTTP header limits set to `>= 32 KB`.
    - For production Kubernetes pod-to-pod traffic, enable SPIFFE TLS 1.3 mTLS (`X25519MLKEM768`) on sensitive links (`stravin-edge <-> stravin-node`, `stravin-auth`, `stravin-webhooks`, OTLP collector) or configure PQ-PSK WireGuard instead of relying solely on classical X25519 WireGuard.
3. **Version-Tag Webhook Secret Ciphertext & Enforce RSA Floor (`platform`):**
    - Adopt a versioned envelope header in `platform/internal/webhooks/crypto.go` (`[1B version][2B keyID/encDEK len][...][12B nonce][ct+tag]` with tenant/endpoint AAD) plus legacy unversioned read fallback, unblocking KMS envelope encryption and future PQC DEK wrapping.
    - Enforce `pub.N.BitLen() >= 2048` in `platform/internal/auth/oidc.go` (`verifyJWKSignature`, `RS256` branch) to match `core/internal/edge/jwks.go`.

### Wave 1 (P1) — Near-Term Signing & Token Agility (Before `ADR-0007` Ships)

1. **Algorithm-Agile JWKS & JWT Verifiers (`platform` & `core`):**
    - Replace concrete `ed25519.PublicKey`/`PrivateKey` in `platform/internal/auth/jwks.go` with a polymorphic `SigningKey` interface (`KID() string`, `Alg() string`, `JWK() JWKDocument`, `Sign([]byte) ([]byte, error)`, `Verify([]byte, []byte) bool`).
    - Update `JWKDocument` in both `platform/internal/auth/jwks.go` and `core/internal/edge/jwks.go` (+ `auth_jwks.go`) to carry `Pub string` (`json:"pub,omitempty"`) per RFC 9864 `AKP` (`kty: "AKP"`) alongside `OKP`/`EC`/`RSA`, dispatching verification via an `alg`-keyed registry.
    - Support **mixed-algorithm retained keysets** so `EdDSA` and `ML-DSA-65` keys can coexist by `kid` during rolling migrations.
2. **Bake Crypto-Agility into `ADR-0007` (PR #36) Interfaces:**
    - **Gate Merge Token (`ADR-0007` §0.2):** Require `alg` + `kid` in JWS header; verify via the shared agile JWKS verifier; keep claims minimal so an ML-DSA-65 token stays `< 5.5 KB`.
    - **`PolicyData` Signature (`ADR-0007` §5.2, §5.5):** Wrap published `PolicyData` in a versioned signed envelope (`envelope_version`, `alg`, `kid`, `bundle_sha256`, `signature_b64`) and store the signed document in **S3** (pointer + `bundle_sha256` in DDB `RULESET_POLICY`).
    - **`x-stravin-principal-claims` (`ADR-0007` §5.1):** Do not sign 128-team claims payloads with a PQC asymmetric signature inside an HTTP/2 header; authenticate edge -> node via mTLS + compact HMAC-SHA256 or move claims into the gRPC message body (`RequestMeta`).
    - **Audit Checkpoints (`ADR-0007` §4.3):** Include `hash_alg: "sha256"`, `sig_alg`, and `kms_key_id` in every S3 Object Lock Merkle checkpoint manifest.
    - **Shared Commit Signature Verifier (`ADR-0007` §5.3):** Share a single algorithm-agile OpenPGP v6 + SSHSIG verifier contract across `stravin-review` and `stravin-node`.
3. **Unify `platform/internal/run/token.go` with `kid` Rotation & `stravin-auth` JWKS:**
    - Add `kid` + key-ring rotation to `TokenManager` for internal `HS256` runtime tokens, and route `AudienceCoreEdge` (`git:read`) tokens through `stravin-auth`'s agile JWKS signer so `stravin-edge` verifies them natively.

### Wave 2 (P2) — Medium-Term PQC Adoption as Upstream Standards Land

1. **Adopt ML-DSA-65 for KMS Audit Checkpoints & Internal Tokens:**
    - Once Go stdlib `crypto/mldsa` (or FIPS-validated AWS KMS `ML_DSA_65`) and RFC 9864 JOSE `AKP` stabilize, enable dual-issuance (`EdDSA` + `ML-DSA-65`) in `stravin-auth` and `stravin-gate`, prioritizing long-lived `ADR-0007` (PR #36) S3 Object Lock Merkle checkpoints first.
2. **Adopt PQC OpenPGP (RFC 9580 + ML-DSA/SLH-DSA), PQC SSHSIG & WebAuthn:**
    - Upgrade `ProtonMail/go-crypto` and `golang.org/x/crypto/ssh` as PQC commit signing and SSH key types finalize; extend allowlists in `platform/internal/auth/keys.go` and COSE `kty=7` support in `platform/internal/auth/webauthn.go`.
3. **Default New Repositories to Git SHA-256 (`--object-format=sha256`):**
    - `core` already supports SHA-256 repos end-to-end. Once Git client interoperability (`sha1`/`sha256` ref-conversion) matures, flip the default for new repositories from `sha1` to `sha256`.
4. **Upgrade Internal gRPC mTLS Certificates to PQC X.509:**
    - Track SPIFFE / Go `crypto/x509` ML-DSA certificate support; because `core/internal/rpc/auth.go` delegates cert parsing to Go stdlib `tls.LoadX509KeyPair` / `x509.CertPool`, adoption requires zero wire-format changes in Stravin code.

---

## 6. Related Documents

- [ADR-0002: External Runner Seam, State-Machine Ownership, and OIDC App Authentication](../adr/0002-external-runner-seam-and-oidc-auth.md) — Internal SPIFFE mTLS vs. external OIDC App trust roots and short-lived scoped tokens.
- [ADR-0003: Platform IAM, Authentication, STS, and Pluggable SSO Seam (`stravin-auth`)](../adr/0003-platform-auth-and-sso-seam.md) — Sole token issuer, JWKS discovery, Valkey `jti` deny-list, and pluggable SSO seams.
- [Platform Products ⟷ Stravin Auth Interface](../interfaces/platform-auth.md) — JWKS contract, STS token exchange, SSH/GPG key caching, and revocation events.
- [Stravin Core ⟷ Stravin Gate Interface](../interfaces/core-gate.md) — Tier 1 Wasm policy hooks, `GateOps`, and protected-branch merge enforcement.
- [Isolation & Multi-Tenancy](../core/isolation-multitenancy.md) — Tenant isolation boundaries and KMS envelope encryption in Stravin Core.
