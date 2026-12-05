# Stravin UI Design Guide

The **Stravin UI Design Guide** is the canonical reference for visual tokens, typography, spacing, layout shells, and interactive React components across the Stravin web platform.

Every live playground embedded in these pages runs the real **`@stravin/ui`** components from **`stravin-dev/platform`** via the **`@stravin/design-system`** catalog app—staying in lockstep with production code rather than static mockups.

[Open Standalone Interactive Catalog](../../playground/index.html){ .md-button .md-button--primary }

## Design System Architecture

The design system spans three repositories with clear ownership boundaries:

- **`stravin-dev/assets`** (`BRANDING.md`): Canonical brand identity, isometric `StravinMark` geometry, mineral teal & terracotta color palette, and multi-layer product accents.
- **`stravin-dev/platform`**:
    - `web/packages/ui` (`@stravin/ui`): Source of truth for `tokens.css`, semantic dark/light theme tokens, accessible primitives, overlays, list primitives, and layout shells (`platform @ 1b6b77d`).
    - `web/apps/design-system` (`@stravin/design-system`): Standalone Vite + React Storybook-style catalog exporting 18 interactive stories with embed mode (`?story=<id>&embed=1&theme=dark|light`) and `postMessage` theme/resize synchronization.
- **`stravin-dev/architecture`** (`docs/ui/design-guide/`): Architectural design documentation, live screenshots from the Stravin web shell, and embedded interactive playgrounds compiled into `docs/playground/` during CI deployment.

```mermaid
flowchart LR
    Assets["stravin-dev/assets<br/>BRANDING.md & Mark"] --> UI["@stravin/ui<br/>tokens.css & Components"]
    UI --> Shell["@stravin/shell<br/>Live Web App"]
    UI --> DS["@stravin/design-system<br/>18 Interactive Stories"]
    DS -->|vite build -> docs/playground| Docs["stravin-dev/architecture<br/>Zensical Design Guide"]
    Shell -->|1440x900 PNG captures| Docs
```

## Naming Conventions

Consistent naming lets engineers across Core, Review, Run, Index, and Gate compose screens without inventing one-off styles:

1. **CSS Custom Properties (`tokens.css`)**:
    - Raw palette colors use `--color-<mineral>-<step>` (e.g., `--color-basalt-950`, `--color-strata-teal`).
    - Theme-adaptive semantic colors use `--color-<role>` (e.g., `--color-canvas`, `--color-surface`, `--color-border-subtle`, `--color-text-primary`, `--color-link`).
    - Product accents use `--color-accent-<product>` (`core`, `review`, `run`, `index`, `gate`).
    - Status colors use `--color-status-<state>` (`success`, `warning`, `danger`, `info`, `merged`).
2. **React Components (`@stravin/ui`)**:
    - **Primitives**: Single-purpose controls and indicators (`Button`, `Badge`, `VerifiedBadge`, `Avatar`, `AlertBanner`, `CopyButton`, `MarkdownAlert`, `ConventionalTitle`, `SelectMenu`).
    - **Navigation & Overlays**: Interactive chrome and top-layer surfaces (`UnderlineTabs`, `DropdownMenu`, `ModalDialog`, `ResponsiveDrawer`).
    - **Data & Lists**: Composable section and collection containers (`SectionHeader`, `SearchFilterBar`, `ListCard`, `Panel`, `EmptyState`).
    - **Layouts**: Page-level responsive shells (`TwoColumnFilterLayout`, `FilterSidebar`, `SettingsShellLayout`).
3. **Story IDs (`@stravin/design-system`)**:
    - Lowercase kebab-case matching the component or pattern name (e.g., `brand-colors`, `two-column-filter-layout`, `modal-dialog`).
    - Embedded iframes use `?story=<id>&embed=1&theme=dark|light` and automatically sync with Zensical's light/dark toggle via `assets/javascripts/story-embed.js`.

## Quick-Reference Guide

| Section | What It Covers | Embedded Live Stories |
| :--- | :--- | :--- |
| **[Foundations](foundations.md)** | Dark & light semantic tokens, mineral palette, product accents, status tokens, typography scale, `h-8`/`h-9` control heights, padding/radius standards | `brand-colors`, `typography-spacing`, `stravin-mark` |
| **[Layouts & Sections](layouts.md)** | `TwoColumnFilterLayout`, `FilterSidebar`, `SettingsShellLayout`, `SplitFileViewerLayout`, `OverviewRailLayout`, `SectionHeader`, `SearchFilterBar`, `ListCard` + live app screenshots | `two-column-filter-layout`, `settings-shell-layout`, `list-primitives` |
| **[Component Catalog](components.md)** | Interactive Storybook-style reference with live props, variants, accessibility notes, and when-to-use guidance for every `@stravin/ui` primitive and overlay | `button`, `badge`, `avatar`, `alert-banner`, `copy-button`, `markdown-alert`, `conventional-title`, `select-menu`, `underline-tabs`, `dropdown-menu`, `modal-dialog`, `panel-empty-state` |

## Local Playground Build

`docs/playground/` is generated build output (gitignored) built from `stravin-dev/platform`:

```bash
# Assumes ../platform sits alongside this repo (override with PLATFORM_DIR=/path/to/platform)
./scripts/build-playground.sh

# Build and serve the full docs site with live embedded playgrounds
uv run zensical build --strict
uv run zensical serve
```
