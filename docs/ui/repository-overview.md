# Repository Overview (`Code` Tab)

The Repository Overview (`Code` tab) is the default landing surface for every repository (`/:org/:repo` and nested `/:org/:suborg.../:repo`). It shares the unified shell top header and 4-tab attached repository navigation (`Code | Pull Requests | Actions | Settings`; `Merge Queue` is hidden from active nav for now) used across **Stravin Review**, **Stravin Run**, and **Stravin Settings**, pairing fast Git tree browsing and blame inspection with verified commit metadata and an uncluttered `About` rail.

![Stravin Repository Overview mockup](assets/repo-overview.png)

## Key Elements

- **Shared Repository Chrome:** Identical top header (`StravinMark`, `org / repo` switcher, visibility pill, `/` global `Stravin Index` search modal, `+` quick create, inbox, profile avatar) and attached repository tab bar with `Code` highlighted by a 2px Strata Teal underline and modifier-click / middle-click support.
- **Ref Switcher & Primary Toolbar:**
    - **Branch / Tag Switcher (`main`):** Strata Teal-bordered selector supporting instant search across branches and tags, alongside direct `branches` and `tags` links. Switching branches while viewing a file keeps the current file open with the new branch's contents (falling back cleanly to repo root if the path does not exist on the target branch).
    - **`Go to file` (`GoToFileInput`):** Inline prefix-filtered file finder dropdown positioned in the file viewer controls for instant path navigation without expanding nested directories.
    - **Primary `Clone` CTA:** Strata Teal dropdown button exposing HTTPS (`stravin-edge` smart HTTP v2), SSH, and one-click copy commands.
- **Latest Commit Bar with Cryptographic Verification:** Anchors the top of the file tree card (and aligns above the file viewer content when viewing a blob) with committer avatar, `@handle`, commit subject, Glacier Mint `Verified` badge (validated against registered GPG or SSH public keys in `stravin-auth`), short monospace SHA, relative timestamp, and total commit count.
- **File Tree & Blob Viewer (`FileTreePanel` + `CodeBlobViewer` + `FileBlameViewer`):**
    - **Root File Tree Table:** Displays directories first (with Strata Teal folder icons) followed by root files, each paired with its latest touching commit subject and relative age.
    - **File Viewer Layout:** Opening a file displays a non-collapsible left **`FileTreePanel`** (`Files` header positioned cleanly above the tree container with no redundant inner tree search box), an aligned file path header (showing repo name and path breadcrumbs), the latest file-touching commit bar, and **`Preview | Code | Blame`** view mode tabs:
        - **`Preview`:** Sanitized rendered preview for Markdown and supported rich formats (`SafeHtmlRenderer`).
        - **`Code`:** Syntax-highlighted source view with symbol outline (`FileOutlineSymbolsPanel`) and **Stravin Index** symbol hover.
        - **`Blame` (`FileBlameViewer`):** Line-by-line contiguous blame hunks served by `GET /v1/catalog/repos/{org}/{repo}/blame` (`internal/review/blame.go`, walking up to 100 path-touching commits), enriched with commit SHA, author avatar, diff stats, and linked pull request numbers.
- **Sanitized `README.md` Preview Card:** Renders the repository's root README directly below the file tree inside a sandboxed, XSS-sanitized Markdown pipeline (`Sanitized Markdown` indicator). Raw HTML `<script>`, unsafe `javascript:` URIs, and untrusted inline styles are stripped before delivery.
- **Right `About` Rail (`300px`):**
    - **About:** Repository description (persisted via Postgres), documentation URL, Strata Teal topic pills, license, and `README.md` link.
    - **Contributors:** Avatar strip of top contributors with total count.
    - **Languages:** Proportional multi-segment language bar and exact percentage breakdown.

## Code Browsing & Verification Flow

```mermaid
flowchart LR
    Ref["1. Select Ref (Branch / Tag Switcher)"]
    Tree["2. Load Tree & Latest Commits (Core GitData API)"]
    Verify["3. Verify Commit Signature (stravin-auth GPG/SSH)"]
    Readme["4. Render Sanitized README (stravin-web BFF)"]
    Index["5. Fuzzy Jump & Symbol Hover (Stravin Index)"]

    Ref --> Tree --> Verify
    Tree --> Readme
    Tree --> Index
```

## Responsive Behavior

| Breakpoint | Layout & Rail Adaptation | Toolbar, File Tree & README |
| :--- | :--- | :--- |
| **Wide Desktop (`>= 1440px`)** | `100%` fluid width (`padding-inline: 28px`); fluid main pane + fixed `300px` right `About` rail | Full 3-column file tree (name, latest commit message, age); single-row ref toolbar and full `README.md` width |
| **Desktop (`1024px - 1439px`)** | `100%` fluid width (`padding-inline: 20px`); compact `260px` right `About` rail | File tree commit messages truncate cleanly with ellipsis; `About` rail stays pinned on the right |
| **Tablet (`768px - 1023px`)** | `100%` fluid width (`padding-inline: 16px`); `About` rail collapses into a compact summary strip above the tree + expandable drawer | Branch switcher and `Clone` CTA stay on one line; `README.md` fills full viewport width |
| **Mobile (`< 768px`)** | Single-column `100%` width (`padding-inline: 12px`); horizontally scrollable repo tab bar | File tree switches to 2 columns (name + relative age); latest commit bar wraps SHA and `Verified` pill cleanly with zero horizontal page scroll |

## Product Interface Grounding

- **Core Read-Only Git Data API (`stravin-node`):** Serves tree listings, blob contents, ref lists, and last-touching commit metadata over internal gRPC without touching write paths ([Core ⟷ Review](../interfaces/core-review.md)).
- **Core ⟷ Index:** Backs `Go to file` (`t`) fuzzy path lookup and inline symbol definitions in the file viewer ([Core ⟷ Index](../interfaces/core-index.md)).
- **Platform Auth (`stravin-auth`):** Validates commit GPG and SSH signatures surfaced by the `Verified` badge and enforces repository read RBAC ([Platform Auth](../interfaces/platform-auth.md)).
- **Implementation Tracking:** Grounded against core Git browsing API and platform repository overview work items `stravin-dev/core#195`, `stravin-dev/platform#32`, and `stravin-dev/platform#33`.
