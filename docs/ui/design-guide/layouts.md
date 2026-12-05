# Layouts & Sections

Every screen in the Stravin web shell composes from a small set of canonical layout shells and list primitives in `@stravin/ui`. Below are the authoritative layout definitions illustrated with real `1440×900` captures from the live Stravin web application and interactive React playgrounds.

## Layout Inventory

| Layout / Section | Package Export | Responsive Behavior | Primary Screens |
| :--- | :--- | :--- | :--- |
| **`TwoColumnFilterLayout`** | `@stravin/ui` | `@container` + `@4xl` (`896px`): `220px` left rail + fluid main column; collapses below `896px` into a click-to-open full overlay with auto-close on selection and `Back` / `Escape` without changing | Pull Requests list, Actions Runs list, Global Search, Notifications |
| **`FilterSidebar`** | `@stravin/ui` | Grouped filter links with count pills, active teal border/tint, and optional footer slot | Paired with `TwoColumnFilterLayout` |
| **`SettingsShellLayout`** | `@stravin/ui` | `@container` + `@4xl` (`896px`): grouped left navigation rail + fluid settings column; collapses below `896px` into a click-to-open full overlay with auto-close on selection and `Back` / `Escape` without changing | User Settings (`/settings`), Org Settings, Repo Settings |
| **`OverviewRailLayout`** | Shell pattern | Fluid main column (`min-w-0 flex-1`) + fixed right metadata rail (`300px` at `>= 1440px`, `260px` at `1024px–1439px`); stacks below `1024px` | Repository Overview, Organization Overview, PR Detail |
| **`SplitFileViewerLayout`** | Shell pattern | Collapsible left `FileTreePanel` + fluid code/preview/blame pane with breadcrumb & sticky file header | Repository blob viewer, tree navigation, blame view |
| **`SectionHeader` + `SearchFilterBar` + `ListCard`** | `@stravin/ui` | Consistent `h2` + count badge + primary CTA, `h-8`/`h-9` search/filter toolbar, and bordered `ListCard` with header bar and divided rows | Repos, Pull Requests, Actions Runs, Sub-orgs, People |

---

## `TwoColumnFilterLayout` & `FilterSidebar`

Use `TwoColumnFilterLayout` whenever a list screen needs scoped left-rail views (such as `Pull requests`, `Authored by me`, `Review requests`, or workflow filters) alongside a searchable `ListCard`.

- **Desktop (`>= 896px` / `@4xl`)**: Fixed `220px` left `FilterSidebar` (`shrink-0`) separated by `gap-6` from the fluid main pane (`min-w-0`).
- **Tablet & Mobile (`< 896px`)**: Sidebar collapses into a compact trigger button above the main pane; clicking opens a full overlay with `Back` / `Escape` to close without changing and auto-closes upon selecting a filter.
- **Active Item Styling**: Highlighted with `border-strata-teal/50 bg-accent-fg-subtle text-text-primary` and right-aligned monospace count badges.

### Live Capture: Pull Requests List

<figure class="design-screenshot" markdown>
![Live Stravin Pull Requests list showing TwoColumnFilterLayout, FilterSidebar, SectionHeader, SearchFilterBar, and ListCard](../assets/screenshots/pulls-list.png)
<figcaption><strong>Pull Requests List (<code>/hello/bar/pulls</code>)</strong> — <code>TwoColumnFilterLayout</code> + <code>FilterSidebar</code> on the left; <code>SectionHeader</code>, <code>SearchFilterBar</code>, and <code>ListCard</code> with status tabs, Author/Labels/Reviews/Sort <code>SelectMenu</code> filters, <code>ConventionalTitle</code> pills, and <code>LabelPill</code> tags.</figcaption>
</figure>

### Live Capture: Actions & Workflows List

<figure class="design-screenshot" markdown>
![Live Stravin Actions list showing TwoColumnFilterLayout, FilterSidebar, Run workflow CTA, filter menus, and EmptyState](../assets/screenshots/actions-list.png)
<figcaption><strong>Actions &amp; Workflows (<code>/docsdemo/demo-app/actions</code>)</strong> — Identical <code>TwoColumnFilterLayout</code> + <code>FilterSidebar</code> shell paired with the Rivet Terracotta <code>Actions</code> underline tab, <code>Auto-refresh: 30s</code> pill, five <code>SelectMenu</code> dropdowns, and dashed <code>EmptyState</code>.</figcaption>
</figure>

### Interactive `TwoColumnFilterLayout` & `FilterSidebar` Playground

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · TwoColumnFilterLayout &amp; FilterSidebar</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=two-column-filter-layout" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="two-column-filter-layout"
    title="TwoColumnFilterLayout and FilterSidebar interactive playground"
    src="../../../playground/index.html?story=two-column-filter-layout&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

---

## `SettingsShellLayout`

`SettingsShellLayout` unifies User, Organization, Team, and Repository settings under one shell with:

- **Grouped Left Navigation Rail**: Supports optional `group` headers (`Access`, `Code, planning, and automation`, `Integrations`, `Security`) and icon + label items.
- **Mobile Drawer Switcher**: Below `lg` (`1024px`), renders a compact section selector button with optional `mobileBadge` that opens a `ResponsiveDrawer`.
- **Built-in Feedback Banners**: Accepts `statusMessage` and `error` props rendered as accessible `AlertBanner` notices above the active settings panel.

### Live Capture: User Settings Shell

<figure class="design-screenshot" markdown>
![Live Stravin User Settings page showing SettingsShellLayout with grouped left navigation and Public profile form](../assets/screenshots/settings-shell.png)
<figcaption><strong>User Settings (<code>/settings</code>)</strong> — <code>SettingsShellLayout</code> with grouped sidebar sections (<code>Public profile</code>, <code>Access</code>, <code>Code, planning, and automation</code>), avatar upload <code>Panel</code>, and <code>h-9</code> form controls.</figcaption>
</figure>

### Interactive `SettingsShellLayout` Playground

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · SettingsShellLayout</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=settings-shell-layout" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="settings-shell-layout"
    title="SettingsShellLayout interactive playground"
    src="../../../playground/index.html?story=settings-shell-layout&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

---

## `OverviewRailLayout` & `SplitFileViewerLayout`

Overview pages pair a fluid main column with a fixed right metadata rail (`300px` wide at `>= 1440px`, `260px` at `1024px–1439px`) containing stacked `Panel` cards (`About`, `Contributors`, `Languages`, `People`, `Top Languages`). When inspecting files, `SplitFileViewerLayout` mounts a collapsible `FileTreePanel` beside the `Preview | Code | Blame` viewer.

### Live Capture: Repository Overview (`Code`)

<figure class="design-screenshot" markdown>
![Live Stravin Repository Overview showing branch switcher, latest commit bar, file list, README preview, and About/Contributors/Languages right rail](../assets/screenshots/repo-overview.png)
<figcaption><strong>Repository Overview (<code>/hello/bar</code>)</strong> — <code>OverviewRailLayout</code> with branch selector, <code>Go to file</code> shortcut, Strata Teal <code>Clone</code> CTA, <code>ConventionalTitle</code> + <code>VerifiedBadge</code> + <code>CommitShaActions</code> commit bar, file tree, rendered <code>README.md</code>, and right metadata rail.</figcaption>
</figure>

### Live Capture: Organization Overview

<figure class="design-screenshot" markdown>
![Live Stravin Organization Overview showing Markdown description, nested Sub-organizations ListCard, Pinned Repositories grid, and People/Languages right rail](../assets/screenshots/org-overview.png)
<figcaption><strong>Organization Overview (<code>/hello</code>)</strong> — <code>OverviewRailLayout</code> combining rendered Markdown description, <code>SearchFilterBar</code> + <code>ListCard</code> for nested sub-organizations (<code>Show nested</code> + <code>Sort</code>), 2-column <code>Pinned Repositories</code> cards, and right-rail <code>People</code> and <code>Top Languages</code> panels.</figcaption>
</figure>

---

## `SectionHeader`, `SearchFilterBar` & `ListCard`

Every searchable collection in Stravin—repositories, pull requests, workflow runs, sub-organizations, and members—uses the same three-part vertical composition:

1. **`SectionHeader`**: `font-display` title, optional count `Badge`, optional bottom divider (`bordered`), and right-aligned primary `actions`.
2. **`SearchFilterBar`**: Full-width search input with optional `rightSlot` for `SelectMenu` sort/filter controls and toggles.
3. **`ListCard`**: Bordered `rounded-lg bg-surface` container with a `px-4 py-2.5` header bar (`headerLeft` / `headerRight`) and `divide-y divide-border-subtle` rows (or an `EmptyState` when zero results match).

### Interactive List Primitives Playground

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · SectionHeader, SearchFilterBar &amp; ListCard</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=list-primitives" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="list-primitives"
    title="SectionHeader, SearchFilterBar, and ListCard interactive playground"
    src="../../../playground/index.html?story=list-primitives&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>
