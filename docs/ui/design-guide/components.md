# Component Catalog

Interactive Storybook-style reference for every shared primitive, navigation control, overlay, and container exported by `@stravin/ui`. Every playground below is live—change controls, type into inputs, open menus and dialogs, and toggle Zensical's light/dark theme to verify both palettes.

---

## Primitives

### `Button`

Primary action control with four semantic variants (`primary`, `secondary`, `ghost`, `danger`) and two canonical heights: `sm` (`h-8` / `32px` for toolbars) and `md` (`h-9` / `36px` for forms and primary CTAs).

- **When to use**: Use at most one `primary` button per screen section (`New pull request`, `Run workflow`, `Save changes`). Use `ghost` for toolbar actions and `danger` for destructive confirmations.
- **Key props**: `variant?: "primary" | "secondary" | "ghost" | "danger"`, `size?: "sm" | "md"`, `disabled?: boolean`, `aria-busy?: boolean`.

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · Button</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=button" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="button"
    title="Button interactive playground"
    src="../../../playground/index.html?story=button&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

### `Badge` & `VerifiedBadge`

Compact `rounded-full` pill indicators for product layers (`core`, `review`, `run`, `index`, `gate`), semantic states (`neutral`, `success`, `warning`, `danger`), and GPG/SSH commit signature verification (`VerifiedBadge`).

- **When to use**: Inline counts on tabs and headers, product-layer tags, CI/PR states, and commit signature pills in `CommitShaActions` and PR headers.
- **Key props**:
    - `Badge`: `variant?: "neutral" | "core" | "review" | "run" | "index" | "gate" | "success" | "warning" | "danger"`.
    - `VerifiedBadge`: `status: SignatureStatus`, `keyFingerprint?: string`, `signerEmail?: string`, `compact?: boolean`.

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · Badge &amp; VerifiedBadge</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=badge" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="badge"
    title="Badge and VerifiedBadge interactive playground"
    src="../../../playground/index.html?story=badge&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

### `Avatar`

Identity thumbnail supporting circular `user` avatars and rounded-square `org` avatars across five sizes (`xs`, `sm`, `md`, `lg`, `xl`), with safe image URL validation, deterministic gradient-mesh fallback, and initials rendering.

- **When to use**: Author attributions, top-bar profile menu, organization headers, contributor rails, and settings profile uploaders (`AvatarUploader`).
- **Key props**: `kind: "user" | "org"`, `name: string`, `src?: string | null`, `size?: "xs" | "sm" | "md" | "lg" | "xl"`.

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · Avatar</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=avatar" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="avatar"
    title="Avatar interactive playground"
    src="../../../playground/index.html?story=avatar&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

### `AlertBanner`

Accessible inline status and error banner (`role="status"` / `role="alert"`) with four semantic variants (`info`, `success`, `warning`, `error`) and optional dismiss control.

- **When to use**: Form save confirmations, API error notices inside `SettingsShellLayout`, and branch-protection policy warnings.
- **Key props**: `variant?: "info" | "success" | "warning" | "error"`, `onDismiss?: () => void`, `children: ReactNode`.

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · AlertBanner</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=alert-banner" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="alert-banner"
    title="AlertBanner interactive playground"
    src="../../../playground/index.html?story=alert-banner&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

### `CopyButton`

Clipboard action button backed by `useCopyToClipboard` with automatic `Copied` confirmation state and `aria-live` feedback in both labeled and `iconOnly` modes.

- **When to use**: Clone URL panels, commit SHA pills (`CommitShaActions`), webhook signing secrets, and CLI snippet bars.
- **Key props**: `value: string`, `label?: string`, `iconOnly?: boolean`, `variant?: ButtonVariant`, `size?: ButtonSize`, `timeoutMs?: number`.

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · CopyButton</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=copy-button" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="copy-button"
    title="CopyButton interactive playground"
    src="../../../playground/index.html?story=copy-button&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

### `MarkdownAlert`

Pure React GitHub-style blockquote callouts (`note`, `tip`, `important`, `warning`, `caution`) with colored left accent bars and zero raw HTML injection.

- **When to use**: Automatically rendered inside `MarkdownContent` for `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, and `[!CAUTION]` blocks in READMEs and PR descriptions.
- **Key props**: `type: "note" | "tip" | "important" | "warning" | "caution"`, `children: ReactNode`.

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · MarkdownAlert</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=markdown-alert" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="markdown-alert"
    title="MarkdownAlert interactive playground"
    src="../../../playground/index.html?story=markdown-alert&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

### `ConventionalTitle`

Parses Conventional Commits 1.0.0 prefixes (`feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `ci`, `build`, `chore`, `style`, `revert`, plus optional `(scope)` and `!` breaking marker) into color-coded `--cc-*` pills while gracefully falling back to plain text.

- **When to use**: Commit list rows, latest commit bars on Repository Overview, and Pull Request list/detail titles.
- **Key props**: `text: string`, `className?: string`.

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · ConventionalTitle</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=conventional-title" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="conventional-title"
    title="ConventionalTitle interactive playground"
    src="../../../playground/index.html?story=conventional-title&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

### `SelectMenu`

Keyboard-accessible single-select dropdown menu with optional `prefix` (`Sort:`, `Author:`, `Branch:`), menu header title, radio checkmarks, and left/right alignment.

- **When to use**: Filter and sort dropdowns inside `SearchFilterBar` and `ListCard` headers. Avoid raw browser `<select>` elements in toolbars.
- **Key props**: `ariaLabel: string`, `value: string`, `options: readonly SelectMenuOption[]`, `onChange: (value: string) => void`, `prefix?: string`, `menuTitle?: string`, `align?: "left" | "right"`, `fullWidth?: boolean`, `disabled?: boolean`.

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · SelectMenu</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=select-menu" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="select-menu"
    title="SelectMenu interactive playground"
    src="../../../playground/index.html?story=select-menu&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

---

## Navigation & Overlays

### `UnderlineTabs`

Horizontal tab bar supporting both `tablist` (in-page panels) and `nav` (routed sections) semantics, optional count `Badge`s, full-width stretching, and per-product 2px active underlines (`border-strata-teal`, `border-accent-review`, `border-accent-run`, `border-accent-gate`).

- **When to use**: Attached repository/organization top navigation bars and PR detail sub-tabs (`Conversation`, `Commits`, `Checks`, `Files Changed`).
- **Key props**: `ariaLabel: string`, `items: readonly UnderlineTabItem<T>[]`, `activeId: T`, `onSelect: (id: T) => void`, `variant?: "tablist" | "nav"`, `fullWidth?: boolean`, `accentClass?: string`.

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · UnderlineTabs</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=underline-tabs" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="underline-tabs"
    title="UnderlineTabs interactive playground"
    src="../../../playground/index.html?story=underline-tabs&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

### `DropdownMenu`

Keyboard-navigable action menu (`ArrowUp`/`ArrowDown`/`Escape`) anchored to any trigger element, supporting leading icons, disabled items, and `danger` destructive actions.

- **When to use**: Row-level overflow actions (`...`), branch/PR action menus, and top-bar `+ Create` or profile menus.
- **Key props**: `ariaLabel: string`, `trigger: ReactNode`, `items: readonly DropdownMenuItem[]`, `align?: "left" | "right"`, `widthClass?: string`.

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · DropdownMenu</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=dropdown-menu" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="dropdown-menu"
    title="DropdownMenu interactive playground"
    src="../../../playground/index.html?story=dropdown-menu&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

### `ModalDialog`

Native top-layer `<dialog>` overlay styled with `rounded-xl shadow-2xl`, `px-5 py-4` header/body spacing, Escape dismissal, backdrop light-dismiss, and `overscroll-behavior: contain` scroll containment via `tokens.css`.

- **When to use**: Destructive confirmations (`titleVariant="danger"`), create/edit modals, and keyboard-triggered dialogs (`GlobalSearchModal`, `AuthModal`).
- **Key props**: `open: boolean`, `onClose: () => void`, `title: string`, `titleVariant?: "default" | "danger"`, `size?: "sm" | "md" | "lg"`, `placement?: "center" | "top"`, `footer?: ReactNode`.

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · ModalDialog</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=modal-dialog" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="modal-dialog"
    title="ModalDialog interactive playground"
    src="../../../playground/index.html?story=modal-dialog&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>

---

## Containers & Zero States

### `Panel` & `EmptyState`

`Panel` is the standard `rounded-lg border border-border-subtle bg-surface p-4` surface container with optional `title`, `description`, and right-aligned `actions`. Pair it with `EmptyState` (dashed border, centered title, description, and recovery CTA) whenever a collection or panel has zero records.

- **When to use**: Settings cards, webhook delivery logs, sidebar metadata cards, and zero-data placeholders across lists and panels.
- **Key props**:
    - `Panel`: `title?: string`, `description?: string`, `actions?: ReactNode`, `children: ReactNode`.
    - `EmptyState`: `title: string`, `description?: string`, `action?: ReactNode`.

<div class="stravin-story-wrap">
  <div class="stravin-story-header">
    <span class="stravin-story-header__title">Live Playground · Panel &amp; EmptyState</span>
    <a class="stravin-story-header__link" href="../../../playground/index.html?story=panel-empty-state" target="_blank" rel="noopener">Open standalone ↗</a>
  </div>
  <iframe
    class="stravin-story-frame"
    data-story="panel-empty-state"
    title="Panel and EmptyState interactive playground"
    src="../../../playground/index.html?story=panel-empty-state&embed=1&theme=dark"
    loading="lazy"
  ></iframe>
</div>
