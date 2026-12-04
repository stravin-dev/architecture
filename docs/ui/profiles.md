# Profiles (`User` & `Organization`)

Stravin's User and Organization Profile screens provide fast orientation across people, teams, pinned repositories, and recent engineering activity while keeping private repositories and restricted activity strictly RBAC-scoped.

## Unified Ownership Model (Personal Orgs vs. Multi-Member Orgs)

Every Stravin user automatically receives an implicit **Personal Organization** (`is_personal = true`, `slug = username`, sole `owner` = the user). All repositories live inside an organization namespace (`/{owner}/{repo}`):

- **Personal Organization (`is_personal = true`):** Rendered with the **User Profile** layout as a special case—showing bio, avatar (personal organizations mirror the owning user's avatar), signing key badge, 52-week contribution heatmap, and activity timeline instead of multi-member `Organizations` or `People` management tabs. Creating a personal repository places it inside the user's personal organization. Personal organizations are strictly leaf-only (`depth = 0`, no sub-organizations).
- **Multi-Member Organization (`is_personal = false`):** Rendered with the **Organization Profile** layout—exposing `Overview`, `Organizations` (when `depth < 3`), `Repositories`, `Pull Requests`, `People`, and `Settings`, email-verified member invitations, bounded nested sub-organizations (`depth 0..3`, up to 4 path segments per [ADR-0006](../adr/0006-nested-orgs-and-team-overlays.md)), and multi-owner RBAC (`read`, `write`, `maintainer`, `admin`, `owner`). (`Teams` remains implemented in `stravin-auth` as cross-cutting overlays but is hidden from active org nav for now.)

## User Profile (`/:username`)

![Stravin User Profile mockup](assets/user-profile.png)

### Key Elements

- **Left Profile Sidebar (`280px`):** Displays the user's avatar or initials badge, full name, `@handle`, concise bio, profile actions (`Edit profile` / `Keys`), follower and following counts, organization membership (`@stravin-dev`), location, website link, and a `GPG & SSH Commit Signing` indicator backed by `stravin-auth`.
- **Organizations Card:** Lists public organization memberships (and private memberships visible to the current viewer) with canonical `StravinMark` icons and role badges (`Owner`, `Maintainer`, `Member`).
- **Context Tab Bar (`Overview | Repositories | Activity`, plus `Settings` for self):** Attached to the unified shell top header with a 2px Strata Teal active underline and modifier-click / middle-click support so navigation mirrors the repository workspace.
- **Pinned Repositories (2x2 Grid):** Highlights up to four flagship repositories with visibility pill, concise summary, primary language dot, license, release/branch ref, and live PR or Run status badge.
- **52-Week Contribution Heatmap:** Renders daily commit, pull request, review, and Gate merge activity across a 52-week grid using Stravin's Strata Teal / Glacier Mint intensity ramp (`#1B222C` -> `#163F3B` -> `#1C6E66` -> `#2A9D8F` -> `#64C5B9`).
- **Recent Contribution Activity Timeline:** Lists recent merged PRs (with Gate batch numbers), review approvals, verified pushes, and opened stacked PRs in reverse chronological order.

## Organization Profile (`/:org` & Nested `/:org/:suborg...`)

![Stravin Organization Profile mockup](assets/org-profile.png)

### Key Elements

- **Organization Header Band:** Pairs the organization's avatar (`StravinMark` or custom S3-backed avatar) with its display name, canonical path (`/{org_path}` resolved via `GET /api/v1/resolve` with no `/o/` prefix), Markdown-rendered description (up to 10,000 runes with Write/Preview editing in Settings), location, website link, repository/member totals, and primary org actions (`Invite member`, `+ New Repository` for authorized roles).
- **Organization Tab Bar (`Overview | Organizations | Repositories | Pull Requests | People | Settings`):** Attached to the unified shell header with modifier-click / middle-click support. The **`Organizations`** tab appears for non-personal organizations at `depth < 3` (supporting bounded nesting `depth 0..3` via `GET /api/v1/orgs/{org}/children`). The `Teams` tab is hidden from active navigation for now.
- **Overview Sections (Auto-Hidden When Empty):**
    - **Pinned Repositories Strip:** Compact clickable repository cards highlighting pinned organization repositories (with inline pin/unpin toggle on the `Repositories` list). Hidden automatically when no repositories are pinned.
    - **Sub-Organizations Section (`SubOrgsListView`):** Repo-style list of child organizations with search bar and **`Show nested`** checkbox (`?recursive=true` on `GET /api/v1/orgs/{org}/children`). Hidden automatically on Overview when the organization has no sub-organizations.
- **Filterable Repository List (`RepositoriesListView`):** Full-width searchable card (`Find a repository...`, `Type`, `Language`, `Sort`, pin/unpin toggle, and **`Show nested`** checkbox backed by `?recursive=true` on org repository listings) showing visibility, summary, primary language dot, license, last update timestamp, open PR pill, and latest **Stravin Run** status pill.
- **Org Pull Requests Tab (`OrgPullsTab`):** Aggregates pull requests across the organization with sidebar filter icons.
- **Redesigned `People` Tab (`PeopleListView`):** Merges active organization members and greyed-out pending email invitations into a single unified list with inline role selectors, permission provenance badges (`Inherited from ...`, `Via team ...`, `Direct`), and resend/revoke invitation actions.
- **Right Rail (`300px`):**
    - **People Card:** Member avatar grid with role breakdown (`Owners`, `Maintainers`, `Members`).
    - **Top Languages Card:** Proportional multi-segment language bar and percentage table aggregated across repositories visible to the viewer.

## Creation & Invitation Flows

### `+ New Repository` Flow

Accessible from the top navigation `+` menu, User Profile, and Organization Profile headers:

- **Owner Selector:** Defaults to the signed-in user's personal organization (`is_personal = true`) or the active organization context, and lists only multi-member organizations where the user holds repository creation permission.
- **Repository Fields:** Repository `name` (URL slug validation), optional `description`, visibility selector (`Public` or `Private`), configurable `default_branch` (default `main`), and optional initialization toggles (`Add a README file`, `Choose a license`).
- **Submission:** Calls the Go BFF (`stravin-web`), which creates platform metadata in `stravin-review` and initializes Git storage in `stravin-core` under the chosen organization namespace (`/{owner}/{repo}`).

### `+ New Organization` Flow

Accessible from the top navigation `+` menu and the User Profile Organizations card:

- **Organization Fields:** Unique `slug` (URL handle), `display_name`, and optional `description`.
- **Ownership Assignment:** Submits `POST /v1/orgs` via `stravin-web` -> `stravin-auth`; the creating user is atomically assigned the `owner` role (`is_personal = false`) and redirected to the new Organization Profile.

### `Invite member` Flow (Org Profile / `People` Tab)

Available to organization `owner` and `admin` principals on multi-member organizations (`is_personal = false`):

- **Send Invitation Modal (`Invite member`):** Accepts target `email` (or existing `@username`) and RBAC `role` (`read`, `write`, `maintainer`, `admin`, `owner`; only an `owner` can invite another `owner`). Submitting calls `POST /v1/orgs/{org}/invitations`; the invitee is **not** added to `org_memberships` until email acceptance.
- **Pending Invitations List (`People` Tab):** Displays all pending invitations (`GET /v1/orgs/{org}/invitations`) with target email, role pill, inviter, and expiration timestamp, paired with inline **`Resend`** (`POST /v1/orgs/{org}/invitations/{id}/resend`) and **`Revoke`** (`DELETE /v1/orgs/{org}/invitations/{id}`) actions.
- **Invite Acceptance Screen (`/invitations/:token`):** Opened from the transactional email delivered by `stravin-notify`. Shows the target organization, inviter, assigned role, and expiration; requires the viewer to be authenticated with a verified email matching the invitation before enabling **`Accept invitation`** (`POST /v1/invitations/{token}/accept`).

## RBAC & Visibility Rules

Profile endpoints enforce server-side authorization inside the Go BFF (`stravin-web`) and `stravin-auth` before any repository metadata, heatmap counts, or timeline events leave the backend:

| Surface | Unauthenticated / Non-Member | Organization Member | Organization Owner / Admin |
| :--- | :--- | :--- | :--- |
| **User Profile Metadata** | Public bio, location, website, public org badges | Same + shared private org badges | Same + org role management links |
| **Pinned & Listed Repositories** | Public repositories only; private pins omitted silently | Public + private repositories where viewer holds `read` or higher | All organization repositories |
| **Contribution Heatmap** | Public repository counts only (optional user setting to include anonymized private counts) | Public + shared-access private counts | Public + shared-access private counts |
| **Activity Timeline** | Public events only; zero private repo names or commit titles leaked | Events from public + authorized private repos | Events from public + authorized private repos |
| **Org `People`, `Teams`, `Settings`** | Public members only; `Teams` and `Settings` tabs hidden | Full member directory & visible teams; `Settings` hidden | Full directory, team CRUD, domain verification, and `Settings` tab |

## Responsive Behavior

| Breakpoint | Layout & Rail Adaptation | Grids, Heatmap & Lists |
| :--- | :--- | :--- |
| **Wide Desktop (`>= 1440px`)** | `100%` fluid width (`padding-inline: 28px`); `280px` left profile sidebar (User) or `300px` right metadata rail (Org) | 2x2 User pins, 4-column Org pins, full 52-week heatmap, single-row repo list with right-aligned PR/Run pills |
| **Desktop (`1024px - 1439px`)** | `100%` fluid width (`padding-inline: 20px`); compact `250px` sidebar/rail | 2x2 pin grids on both User and Org profiles; heatmap scales smoothly inside card |
| **Tablet (`768px - 1023px`)** | Stacked top identity header; right Org rail collapses below pinned repos as 2-column summary cards | Horizontal scroll container on 52-week heatmap; repo filter controls wrap cleanly onto two lines |
| **Mobile (`< 768px`)** | Single-column `100%` width (`padding-inline: 12px`); horizontally scrollable tab bar | 1-column pinned cards; compact activity timeline rows; PR/Run pills wrap under repository metadata with zero horizontal page scroll |

## Product Interface Grounding

- **Platform Auth (`stravin-auth`):** Resolves user/org identity, role memberships, GPG/SSH signing key badges, and DNS-verified organization domains ([Platform Auth](../interfaces/platform-auth.md), [ADR-0003](../adr/0003-platform-auth-and-sso-seam.md)).
- **Web Frontend & Go BFF (`stravin-web`):** Aggregates RBAC-filtered repository lists, contribution heatmaps, and activity feeds without exposing internal service tokens to the browser ([ADR-0004](../adr/0004-frontend-stack-spa-go-bff.md)).
- **Implementation Tracking:** Grounded against platform profile and navigation work items (`stravin-dev/platform#31`, `stravin-dev/platform#33`) and Wave 6 org/repo lifecycle and invitation work items (`wave-6-org-repo-lifecycle`: `stravin-dev/platform#36`, `stravin-dev/platform#37`, `stravin-dev/platform#38`).
