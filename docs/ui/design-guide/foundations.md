# Foundations: Tokens, Typography & Spacing

Stravin's visual system combines warm architectural neutrals (**Basalt**, **Slate**, **Limestone**), a three-step mineral teal scale (**Glacier Mint**, **Strata Teal**, **Abyss Teal**), and a single focal accent (**Rivet Terracotta**). All tokens live in `stravin-dev/platform/web/packages/ui/src/tokens.css` and stay synchronized with `stravin-dev/assets/BRANDING.md`.

## Brand Color Tokens

### Semantic Theme Tokens (Dark & Light)

Use semantic tokens (`bg-canvas`, `bg-surface`, `border-border-subtle`, `text-text-primary`, `text-text-muted`, `text-link`) in component code so every surface adapts automatically to `data-theme="dark"` and `data-theme="light"`.

| Semantic Token | Dark (`slate`, Default) | Light (`default`) | Usage |
| :--- | :--- | :--- | :--- |
| `--color-canvas` | `#0E1116` (Basalt 950) | `#F7F6F2` (Limestone 50) | Page background, diff canvas, log viewport |
| `--color-surface` | `#161B22` (Slate 900) | `#EAE7DF` (Limestone 100) | Cards, panels, top bar, navigation rails |
| `--color-surface-elevated` | `#252D38` (Slate 800) | `#D5D0C5` (Limestone 200) | Hover states, nested chrome, dropdown surfaces |
| `--color-border-subtle` | `#252D38` (Slate 800) | `#D5D0C5` (Limestone 200) | Card borders, row dividers, input outlines |
| `--color-text-primary` | `#F7F6F2` (Limestone 50) | `#14181F` (Ink 900) | Headings, primary body copy, active tab labels |
| `--color-text-muted` | `#93A0B0` (Slate 400) | `#525C68` (Ink 500) | Timestamps, secondary metadata, inactive tabs |
| `--color-link` / `--color-accent-fg` | `#64C5B9` (Glacier Mint) | `#1C6E66` (Abyss Teal) | Interactive links, active focus rings |
| `--color-accent-fg-subtle` | `rgba(42, 157, 143, 0.18)` | `rgba(28, 110, 102, 0.12)` | Active nav pill fill, selected item tint |
| `--color-danger-fg` | `#E06D53` (Rivet Terracotta) | `#B0422A` (Rivet Terracotta Dark) | Destructive labels, danger modal titles |
| `--color-danger-subtle` | `rgba(224, 109, 83, 0.22)` | `rgba(176, 66, 42, 0.14)` | Destructive hover fills, danger callouts |
| `--color-btn-primary-bg` | `#2A9D8F` (Strata Teal) | `#2A9D8F` (Strata Teal) | Primary button fill |
| `--color-btn-primary-fg` | `#F7F6F2` (Limestone 50) | `#F7F6F2` (Limestone 50) | Primary button label |
| `--color-btn-primary-hover-bg` | `#1C6E66` (Abyss Teal) | `#1C6E66` (Abyss Teal) | Primary button hover fill |

### Multi-Layer Product Accents

Each Stravin product layer owns a dedicated accent token used on 2px active tab underlines, product badges, and domain indicators:

| Product Layer | Token | Accent Name | Hex | Surface Scope |
| :--- | :--- | :--- | :--- | :--- |
| **Stravin Core** | `--color-accent-core` | Strata Teal | `#2A9D8F` | Code tab, Git refs, branch chips, primary CTAs |
| **Stravin Review** | `--color-accent-review` | Blueprint Blue | `#5B8DEF` | Pull Requests tab, stacked diff strips, review badges |
| **Stravin Run** | `--color-accent-run` | Rivet Terracotta | `#E06D53` | Actions tab, live workflow runs, runner pools |
| **Stravin Index** | `--color-accent-index` | Ochre Amber | `#D4A34B` | Global search affordances, symbol hover popovers |
| **Stravin Gate** | `--color-accent-gate` | Forged Steel | `#7A8B99` | Merge Queue badges, branch protection policy states |

### Semantic Status Tokens

| State | Token | Dark Hex | Light Hex | Usage |
| :--- | :--- | :--- | :--- | :--- |
| **Success** | `--color-status-success` | `#34D399` | `#047857` | Passing CI checks, open PR state, verified signatures |
| **Success Emphasis** | `--color-status-success-emphasis` | `#059669` | `#047857` | Solid success fills |
| **Warning** | `--color-status-warning` | `#FBBF24` | `#B45309` | Pending checks, outdated branch, caution notices |
| **Warning Emphasis** | `--color-status-warning-emphasis` | `#D97706` | `#B45309` | Solid warning indicators |
| **Danger** | `--color-status-danger` | `#FB7185` | `#BE123C` | Failed checks, blocked merges, error alerts |
| **Danger Emphasis** | `--color-status-danger-emphasis` | `#E11D48` | `#BE123C` | Solid error badges |
| **Info** | `--color-status-info` | `#60A5FA` | `#1D4ED8` | Informational alerts, neutral announcements |
| **Merged** | `--color-status-merged` | `#A78BFA` | `#6D28D9` | Merged pull requests |
| **Merged Emphasis** | `--color-status-merged-emphasis` | `#7C3AED` | `#6D28D9` | Solid merged pills |

### Interactive Brand Colors Playground

Toggle Zensical's theme switcher in the top header to watch all semantic tokens update live:

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · Brand Colors &amp; Semantic Tokens</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=brand-colors" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="brand-colors"
    title="Brand Colors & Semantic Tokens interactive playground"
    src="../../../playground/index.html?story=brand-colors&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

## Typography Scale

Stravin pairs three font stacks defined in `tokens.css`:

| Role | Token | Font Stack | Usage |
| :--- | :--- | :--- | :--- |
| **Display** | `--font-display` | `"Space Grotesk", "Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif` | Wordmark, page titles (`h1`), section headers (`h2`), panel titles (`h3`), repo names |
| **UI Sans** | `--font-sans` | `"Inter", ui-sans-serif, system-ui, sans-serif` | Navigation, forms, PR descriptions, buttons, badges, general prose |
| **Monospace** | `--font-mono` | `"JetBrains Mono", ui-monospace, SFMono-Regular, monospace` | Commit SHAs, branch refs, diffs, workflow logs, search qualifiers, CLI snippets |

### Heading & Text Hierarchy

| Level | Tailwind Classes | Size / Weight | Usage |
| :--- | :--- | :--- | :--- |
| **`h1` Page Title** | `font-display text-xl font-semibold text-text-primary` | `20px` / `600` | Top-level view headings (`All pull requests`, `All workflows`, `Public profile`) |
| **`h2` Section Header** | `font-display text-lg font-semibold text-text-primary` | `18px` / `600` | `SectionHeader` titles, org sections (`Sub-organizations`, `Pinned Repositories`) |
| **`h3` Panel Heading** | `font-display text-sm font-semibold text-text-primary` | `14px` / `600` | `Panel` titles, sidebar card titles (`About`, `Contributors`, `Languages`) |
| **Body Copy** | `text-sm text-text-primary` | `14px` / `400` | Prose, form inputs (`h-9`), PR conversation comments |
| **Compact UI / Metadata** | `text-xs text-text-muted` | `12px` / `400` | List metadata, timestamps, compact toolbar inputs (`h-8`) |
| **Micro Labels / Group Headers** | `text-[11px] font-semibold uppercase tracking-wider text-text-muted` | `11px` / `600` | `FilterSidebar` and `SettingsShellLayout` group headings |
| **Mono Metadata** | `font-mono text-xs text-text-muted` | `12px` / `400` | Short SHAs (`5c923c7`), file paths, counts, latency metrics |

## Margin, Padding, Gap & Border Radius Standards

Consistent rhythm across every screen prevents uneven control heights and cluttered panels:

| Surface / Pattern | Standard Utility Classes | Exact Pixels | Notes |
| :--- | :--- | :--- | :--- |
| **App Shell Horizontal Padding** | `px-3 md:px-4 lg:px-5 2xl:px-6` | `12px` / `16px` / `20px` / `24px` | Full-width (`100%`) fluid canvas at all breakpoints |
| **Compact Toolbar Row** | `h-8 px-2.5 text-xs` | `32px` height | List filters, `Button size="sm"`, `SelectMenu`, `CopyButton size="sm"` |
| **Standard Form Row** | `h-9 px-3 text-sm` | `36px` height | Settings inputs, `Button size="md"`, modal form fields |
| **Standard Card / Panel** | `rounded-lg border border-border-subtle bg-surface p-4` | `8px` radius, `16px` padding | `Panel`, sidebar info cards, README container |
| **List Card Header & Rows** | `px-4 py-2.5` (header) / `px-4 py-3` (rows) | `16px × 10px` / `16px × 12px` | `ListCard` header bar and `divide-y divide-border-subtle` rows |
| **Modal Dialog Surface** | `rounded-xl shadow-2xl` with `px-5 py-4` header/body | `12px` radius, `20px × 16px` | Native `<dialog>` via `ModalDialog` with blurred backdrop |
| **Controls & Inputs** | `rounded-md` | `6px` radius | Buttons, text inputs, dropdown triggers, sidebar active pills |
| **Badges & Pills** | `rounded-full` | Pill | `Badge`, `VerifiedBadge`, `LabelPill`, `ConventionalTitle` pills |
| **Section Stack Spacing** | `space-y-4` or `space-y-6` | `16px` / `24px` | Vertical separation between sections on a page |
| **Toolbar Control Gap** | `gap-2` (controls) / `gap-3` (cards) / `gap-6` (layout columns) | `8px` / `12px` / `24px` | Horizontal and grid gaps |

### Interactive Typography & Spacing Playground

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · Typography &amp; Spacing</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=typography-spacing" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="typography-spacing"
    title="Typography & Spacing interactive playground"
    src="../../../playground/index.html?story=typography-spacing&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

## Brand Mark (`StravinMark`)

`StravinMark` renders the isometric interlocking **"S"** monogram on a `100×100` grid with theme-aware WCAG AA fills (`--color-mark-top`, `--color-mark-bottom`) and the Rivet Terracotta corner anchor (`#E06D53`).

- Use `h-6 w-6` (`24px`) in the global top bar alongside the org/repo breadcrumb.
- Use `h-7 w-7` (`28px`) or `h-8 w-8` (`32px`) on auth modals and marketing headers.
- Never drop below `16px` (`h-4 w-4`) or override the terracotta corner anchor color.

### Interactive StravinMark Playground

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · StravinMark</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=stravin-mark" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="stravin-mark"
    title="StravinMark interactive playground"
    src="../../../playground/index.html?story=stravin-mark&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>
