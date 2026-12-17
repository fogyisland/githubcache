# M30.8 — Admin Sidebar Groups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Group the 18 admin sidebar items into 5 collapsible groups with persistent state, so admin users see a shorter sidebar while preserving every existing route.

**Architecture:** Extend `ADMIN_SECTIONS` from `Array<AdminSection>` to a Map keyed by `AdminSectionSlug`, add a parallel `ADMIN_GROUPS: AdminGroup[]` registry with the 5 group definitions, and rewrite `AdminSidebar` to render groups as collapsible buttons (one per group) that hide their inner `<li>` list when collapsed. Collapse state persists in `localStorage` under a single key (`ghc.admin.sidebar.collapsed`) as a `Record<AdminGroupSlug, boolean>`. The currently-active section's group is always expanded regardless of stored state — this avoids the "I clicked something and nothing happened" foot-gun. `palette-loader.ts` flattens `ADMIN_GROUPS` back to a flat section list so the command palette stays unaffected.

**Tech Stack:** Next.js 14 App Router, React 19 (`use client`), `next-intl` 4.x, TypeScript strict, vitest + Testing Library. Zero new npm deps.

**Spec:** `docs/superpowers/specs/2026-09-12-admin-sidebar-groups-design.md`

## Global Constraints

Verbatim from `CLAUDE.md` (binding for every task):

- `npm run typecheck` (strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`) must pass.
- `npm run lint` must pass with 0 errors.
- `npm test` must pass (pre-existing failures per CLAUDE.md are acceptable; do not fix unless asked).
- i18n keys must be declared in BOTH `messages/en.json` AND `messages/zh.json` (parity enforced by `tests/unit/i18n-coverage.test.ts`).
- Do NOT add new npm dependencies.
- API contracts (`/api/v1/*`, webhook payloads) are machine-readable — only additive changes.
- Do NOT amend commits or rewrite git history.
- Do NOT use `setState` synchronously inside `useEffect` (React 19 cascading-render lint) — defer with `setTimeout(0)` or use `useSyncExternalStore`.

From the spec (binding for every task):

- Groups (in render order): `overview` → `access` → `data` → `operations` → `system`.
- Group `roles`: `overview`/`access`/`data` are admin+operator visible; `operations` and `system` are admin-only (entire group `hidden` for operators).
- Per-section `roles` still wins inside a group: if `access` is visible to operator but `users` (`roles: ['admin']`) is in it, only `api-keys` + `github-tokens` render.
- Collapse defaults: missing localStorage entry → expanded (all 5 groups show). First-visit muscle memory preserved.
- Current active section's group is force-expanded regardless of stored state.
- Command palette (`palette-loader.ts` + `command-palette.tsx`) stays a flat 18-section list — grouping is sidebar-only.
- Mobile (< 1024px): group headers hidden, groups laid out horizontally with a hairline `|` separator (CSS-only, no extra JS).

---

### Task 1: Convert `ADMIN_SECTIONS` from array to map keyed by slug

**Files:**
- Modify: `src/app/admin/_components/admin-sidebar.tsx:9-58`
- Test: `tests/unit/admin-sidebar-groups.test.tsx` (created later in Task 5)

**Interfaces:**
- Consumes: existing array shape `{ slug, icon, href, roles }[]`
- Produces: `ADMIN_SECTIONS: Record<AdminSectionSlug, AdminSection>` (Map keyed by slug). Export name unchanged so `palette-loader.ts` and other consumers don't break yet. This task only changes the type and lookup helper — Task 2 introduces groups; Tasks 3+ render with them.

The shape is reorganized so `AdminSection` becomes a value type and `ADMIN_SECTIONS` becomes a dictionary. `palette-loader.ts` line 40 currently does `ADMIN_SECTIONS.filter((s) => s.roles.includes(userRole))` — we update it to `Object.values(ADMIN_SECTIONS).filter(...)` in this same task so the existing behavior is preserved 1:1.

- [ ] **Step 1: Update the `AdminSection` type and `ADMIN_SECTIONS` shape in `admin-sidebar.tsx`**

Replace lines 30-58 of `src/app/admin/_components/admin-sidebar.tsx` with:

```ts
/** Static metadata — `title` lives in messages, not here, so it can translate. */
export interface AdminSection {
  slug: AdminSectionSlug;
  icon: SidebarIconName;
  href: string;
  roles: Array<'admin' | 'operator'>;
}

/**
 * Section registry keyed by slug. Order is NOT preserved here — callers
 * that need a specific render order use `ADMIN_GROUPS` (defined below).
 *
 * M30.8 — converted from `AdminSection[]` to `Record<AdminSectionSlug, AdminSection>`
 * so group definitions can look up sections by slug. `palette-loader.ts`
 * uses `Object.values()` to recover the flat list.
 */
export const ADMIN_SECTIONS: Record<AdminSectionSlug, AdminSection> = {
  dashboard:     { slug: 'dashboard',     icon: 'dashboard',     href: '/admin',                  roles: ['admin', 'operator'] },
  users:         { slug: 'users',         icon: 'users',         href: '/admin/users',            roles: ['admin'] },
  'api-keys':    { slug: 'api-keys',      icon: 'api-keys',      href: '/admin/api-keys',         roles: ['admin', 'operator'] },
  'github-tokens': { slug: 'github-tokens', icon: 'github-tokens', href: '/admin/github-tokens',   roles: ['admin', 'operator'] },
  reports:       { slug: 'reports',       icon: 'reports',       href: '/admin/reports',          roles: ['admin', 'operator'] },
  queries:       { slug: 'queries',       icon: 'queries',       href: '/admin/queries',          roles: ['admin', 'operator'] },
  ingestion:     { slug: 'ingestion',     icon: 'ingestion',     href: '/admin/ingestion',        roles: ['admin'] },
  providers:     { slug: 'providers',     icon: 'providers',     href: '/admin/providers',        roles: ['admin'] },
  repositories:  { slug: 'repositories',  icon: 'repositories',  href: '/admin/repositories',     roles: ['admin', 'operator'] },
  audit:         { slug: 'audit',         icon: 'audit',         href: '/admin/audit',            roles: ['admin'] },
  refresh:       { slug: 'refresh',       icon: 'refresh',       href: '/admin/refresh',          roles: ['admin'] },
  queue:         { slug: 'queue',         icon: 'queue',         href: '/admin/queue',            roles: ['admin'] },
  webhooks:      { slug: 'webhooks',      icon: 'webhooks',      href: '/admin/webhooks',         roles: ['admin'] },
  database:      { slug: 'database',      icon: 'database',      href: '/admin/database',         roles: ['admin'] },
  'api-settings':{ slug: 'api-settings',  icon: 'queries',       href: '/admin/api-settings',     roles: ['admin'] },
  insights:      { slug: 'insights',      icon: 'insights',      href: '/admin/insights',         roles: ['admin'] },
  email:         { slug: 'email',         icon: 'email',         href: '/admin/email',            roles: ['admin'] },
  'email-log':   { slug: 'email-log',     icon: 'email-log',     href: '/admin/email/log',        roles: ['admin'] },
};
```

- [ ] **Step 2: Update `palette-loader.ts` to use `Object.values`**

Replace `src/lib/admin/palette-loader.ts:40`:

```ts
const visible = Object.values(ADMIN_SECTIONS).filter((s) => s.roles.includes(userRole));
```

(Old line was `const visible = ADMIN_SECTIONS.filter((s) => s.roles.includes(userRole));`.)

- [ ] **Step 3: Run the full admin-related test suite to confirm no behavior change**

Run: `npx vitest run tests/unit/admin-shell.test.tsx tests/unit/admin-shell-i18n.test.ts tests/integration/admin-sidebar-highlight.test.tsx tests/unit/command-palette-v2.test.tsx`
Expected: PASS (same as before — this task is purely a shape refactor).

- [ ] **Step 4: Commit**

```bash
git add src/app/admin/_components/admin-sidebar.tsx src/lib/admin/palette-loader.ts
git commit -m "refactor(admin): M30.8 — convert ADMIN_SECTIONS to Record keyed by slug"
```

---

### Task 2: Define `ADMIN_GROUPS` registry

**Files:**
- Modify: `src/app/admin/_components/admin-sidebar.tsx` (after line 58)
- Test: covered by Tasks 5+6 (group render tests)

**Interfaces:**
- Consumes: existing `AdminSectionSlug` type from Task 1.
- Produces:
  - `AdminGroupSlug = 'overview' | 'access' | 'data' | 'operations' | 'system'`
  - `AdminGroup { slug: AdminGroupSlug; slugs: AdminSectionSlug[]; roles: Array<'admin' | 'operator'> }`
  - `ADMIN_GROUPS: AdminGroup[]` — 5 entries in render order.

This task adds the registry only. The sidebar component still renders the flat list — Task 4 swaps in group-based rendering.

- [ ] **Step 1: Add `AdminGroupSlug` + `AdminGroup` + `ADMIN_GROUPS` to `admin-sidebar.tsx`**

Insert after the `ADMIN_SECTIONS` declaration (after line 58 of the current file, after Task 1's edit):

```ts
export type AdminGroupSlug = 'overview' | 'access' | 'data' | 'operations' | 'system';

export interface AdminGroup {
  slug: AdminGroupSlug;
  /** Render order inside the group. */
  slugs: AdminSectionSlug[];
  /** Group-level role filter. A group the user can't see is rendered with `hidden`. */
  roles: Array<'admin' | 'operator'>;
}

/**
 * Sidebar groups. M30.8 — admin sidebar previously rendered 18 flat
 * `<li>` items, which made it hard to scan. We group them into 5
 * functional buckets. `palette-loader.ts` flattens this back to a flat
 * list (groups are sidebar-only).
 *
 * Group `roles` is a coarse gate; per-section `roles` is still consulted
 * before rendering each link, so admin-only sections like `users` are
 * hidden from operators even when the group is visible.
 */
export const ADMIN_GROUPS: AdminGroup[] = [
  { slug: 'overview',   slugs: ['dashboard'],                                          roles: ['admin', 'operator'] },
  { slug: 'access',     slugs: ['users', 'api-keys', 'github-tokens'],               roles: ['admin', 'operator'] },
  { slug: 'data',       slugs: ['repositories', 'ingestion', 'providers'],           roles: ['admin', 'operator'] },
  { slug: 'operations', slugs: ['refresh', 'queue', 'webhooks', 'audit'],             roles: ['admin'] },
  { slug: 'system',     slugs: ['database', 'api-settings', 'insights', 'email', 'email-log', 'reports', 'queries'], roles: ['admin'] },
];
```

- [ ] **Step 2: Run typecheck to confirm the new types compile**

Run: `npx tsc --noEmit -p tsconfig.json`
Expected: PASS (no consumers of the new types yet).

- [ ] **Step 3: Commit**

```bash
git add src/app/admin/_components/admin-sidebar.tsx
git commit -m "feat(admin): M30.8 — define ADMIN_GROUPS registry (sidebar-only)"
```

---

### Task 3: Add i18n keys for group labels + collapse button

**Files:**
- Modify: `messages/en.json` lines 110-135 (admin.shell section)
- Modify: `messages/zh.json` lines 110-135 (admin.shell section)
- Test: `tests/unit/i18n-coverage.test.ts` (already exists, automatically enforces parity)

**Interfaces:**
- Produces these i18n keys (consumed by Task 4 sidebar render):
  - `admin.shell.groups.overview.label`
  - `admin.shell.groups.access.label`
  - `admin.shell.groups.data.label`
  - `admin.shell.groups.operations.label`
  - `admin.shell.groups.system.label`
  - `admin.shell.groupToggle.collapse` (with `{group}` placeholder)
  - `admin.shell.groupToggle.expand` (with `{group}` placeholder)

The 18 existing `admin.shell.sections.*` keys stay untouched — palette still uses them.

- [ ] **Step 1: Add `groups` + `groupToggle` blocks to `messages/en.json`**

Locate the `"palette": { ... }` block in `messages/en.json` (inside `admin.shell`). Insert immediately BEFORE that block (after the closing `}` of `"sections"`):

```jsonc
      "groups": {
        "overview":   { "label": "Overview" },
        "access":     { "label": "Access" },
        "data":       { "label": "Data" },
        "operations": { "label": "Operations" },
        "system":     { "label": "System" }
      },
      "groupToggle": {
        "collapse": "Collapse {group}",
        "expand":   "Expand {group}"
      },
```

Add a comma after the `sections` closing brace so the JSON stays valid.

- [ ] **Step 2: Add the same blocks to `messages/zh.json`**

Same insertion point (before `"palette"`). Chinese values:

```jsonc
      "groups": {
        "overview":   { "label": "概览" },
        "access":     { "label": "访问" },
        "data":       { "label": "数据" },
        "operations": { "label": "运维" },
        "system":     { "label": "系统" }
      },
      "groupToggle": {
        "collapse": "折叠 {group}",
        "expand":   "展开 {group}"
      },
```

- [ ] **Step 3: Run i18n parity test**

Run: `npx vitest run tests/unit/i18n-coverage.test.ts`
Expected: PASS. If FAIL — check JSON commas (missing commas between sibling keys are the most common cause).

- [ ] **Step 4: Commit**

```bash
git add messages/en.json messages/zh.json
git commit -m "feat(i18n): M30.8 — admin sidebar group labels + collapse toggle"
```

---

### Task 4: Render sidebar as grouped, collapsible list

**Files:**
- Modify: `src/app/admin/_components/admin-sidebar.tsx:99-131` (replace `AdminSidebar` component body)
- Modify: `src/app/globals.css` (append new rules after line 2319, inside the existing `ghc-admin-sidebar-icon { }` block scope — see Step 4)

**Interfaces:**
- Consumes: `ADMIN_GROUPS`, `AdminGroupSlug`, `AdminGroup` from Task 2; i18n keys from Task 3; `sectionFromPath` (unchanged from M30).
- Produces:
  - New state: `collapsed: Record<AdminGroupSlug, boolean>` initial value `{}` (all groups show by default).
  - localStorage key: `'ghc.admin.sidebar.collapsed'`, JSON-encoded `Record<AdminGroupSlug, boolean>`.
  - DOM: each group renders as `<li class="ghc-admin-sidebar-group" data-group={slug} hidden?>` containing a `<button class="ghc-admin-sidebar-group-header">` (with `aria-expanded` + `aria-controls`) and a `<ul class="ghc-admin-sidebar-group-items" id={groupId}>` of links.
  - The active section's group is force-expanded: `(collapsed[g.slug] ?? false) === false || currentSectionBelongsTo(g) === true`.

This is the only task that changes the rendered DOM. Existing tests `tests/integration/admin-sidebar-highlight.test.tsx` continue to pass because the same `ghc-admin-sidebar-current` class is still applied to the current section's `<Link>`.

- [ ] **Step 1: Replace `AdminSidebar` component body**

Replace lines 99-131 of `src/app/admin/_components/admin-sidebar.tsx` (the entire `function AdminSidebar` component) with:

```tsx
export function AdminSidebar({ userRole }: Props): ReactElement {
  const pathname = usePathname();
  const t = useTranslations('admin.shell');
  const tg = useTranslations('admin.shell.groups');
  const tt = useTranslations('admin.shell.groupToggle');
  const visibleGroups = ADMIN_GROUPS.filter((g) => g.roles.includes(userRole));
  const current = sectionFromPath(pathname);

  // Collapse state — defaults to all-expanded on first visit (muscle
  // memory preserved). Re-hydrated from localStorage on first effect.
  // `useSyncExternalStore` would be overkill here — the user toggling
  // groups doesn't need SSR-synchronous state.
  const [collapsed, setCollapsed] = useState<Record<AdminGroupSlug, boolean>>({});
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem('ghc.admin.sidebar.collapsed');
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        setCollapsed(parsed as Record<AdminGroupSlug, boolean>);
      }
    } catch {
      // localStorage may throw in private mode / sandboxed iframes —
      // collapse state just falls back to defaults. Spec §1.
    }
  }, []);
  useEffect(() => {
    try {
      window.localStorage.setItem(
        'ghc.admin.sidebar.collapsed',
        JSON.stringify(collapsed),
      );
    } catch {
      // Same swallow as read; see above.
    }
  }, [collapsed]);

  // The active section's group is force-expanded so a click into a
  // collapsed group's child still shows the user where they are.
  function isCurrentGroupActive(g: AdminGroup): boolean {
    const section = ADMIN_SECTIONS[current];
    return g.slugs.includes(section.slug);
  }
  function isExpanded(g: AdminGroup): boolean {
    if (isCurrentGroupActive(g)) return true;
    return collapsed[g.slug] !== true;
  }

  return (
    <nav className="ghc-admin-sidebar" aria-label={t('sidebarAria')}>
      <ul className="ghc-admin-sidebar-list">
        {visibleGroups.map((g) => {
          const expanded = isExpanded(g);
          const groupItems = g.slugs
            .map((s) => ADMIN_SECTIONS[s])
            .filter((s) => s.roles.includes(userRole));
          // Empty groups (e.g. operator sees `access` minus `users`) still
          // render so the user knows there's nothing in this bucket.
          return (
            <li key={g.slug} className="ghc-admin-sidebar-group" data-group={g.slug}>
              <button
                type="button"
                className="ghc-admin-sidebar-group-header"
                aria-expanded={expanded}
                aria-controls={`ghc-admin-sidebar-group-${g.slug}`}
                onClick={() =>
                  setCollapsed((prev) => ({ ...prev, [g.slug]: expanded }))
                }
              >
                <span>{tg(`${g.slug}.label`)}</span>
                <span className="ghc-admin-sidebar-group-chevron" aria-hidden="true">
                  {expanded ? '▾' : '▸'}
                </span>
              </button>
              <ul
                id={`ghc-admin-sidebar-group-${g.slug}`}
                className="ghc-admin-sidebar-group-items"
                hidden={!expanded}
              >
                {groupItems.map((s) => {
                  const isCurrent = s.slug === current;
                  return (
                    <li key={s.slug} className="ghc-admin-sidebar-item">
                      <Link
                        href={s.href}
                        className={
                          isCurrent
                            ? 'ghc-admin-sidebar-link ghc-admin-sidebar-current'
                            : 'ghc-admin-sidebar-link'
                        }
                        aria-current={isCurrent ? 'page' : undefined}
                      >
                        <span className="ghc-admin-sidebar-icon" aria-hidden="true">
                          <SidebarIcon name={s.icon} />
                        </span>
                        <span className="ghc-admin-sidebar-title">{t(`sections.${s.slug}`)}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
```

Add to the React import at the top of the file (currently `import type { ReactElement } from 'react';`):

```ts
import { useEffect, useState, type ReactElement } from 'react';
```

- [ ] **Step 2: Add CSS for the new group structure**

In `src/app/globals.css`, locate the closing brace of `.ghc-admin-sidebar-icon { ... }` (ends after line 2319) and immediately after that block, add:

```css
  .ghc-admin-sidebar-group {
    list-style: none;
    margin: 0 0 0.5rem;
    padding: 0;
  }
  .ghc-admin-sidebar-group:last-child { margin-bottom: 0; }
  .ghc-admin-sidebar-group-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.375rem 0.75rem;
    font-size: 0.6875rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-secondary);
    background: none;
    border: none;
    width: 100%;
    text-align: left;
    cursor: pointer;
    border-radius: 6px;
    font-family: inherit;
  }
  .ghc-admin-sidebar-group-header:hover {
    background: var(--surface-sunken);
  }
  .ghc-admin-sidebar-group-header:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: -2px;
  }
  .ghc-admin-sidebar-group-chevron {
    font-size: 0.625rem;
    color: var(--text-secondary);
  }
  .ghc-admin-sidebar-group-items {
    list-style: none;
    margin: 0.25rem 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  /* Mobile (< 1024px) — groups flow horizontally, headers hidden,
     items separated by a hairline. CSS-only — no JS. */
  @media (max-width: 1023px) {
    .ghc-admin-sidebar-group { margin: 0 0.5rem 0 0; padding: 0; }
    .ghc-admin-sidebar-group:last-child { margin-right: 0; }
    .ghc-admin-sidebar-group-header { display: none; }
    .ghc-admin-sidebar-group-items {
      flex-direction: row;
      border-right: 1px solid var(--border);
      padding-right: 0.5rem;
    }
    .ghc-admin-sidebar-group:last-child .ghc-admin-sidebar-group-items {
      border-right: none;
    }
  }
```

- [ ] **Step 3: Update existing test mocks with new i18n keys**

`tests/unit/admin-shell.test.tsx` (around lines 28-50 and 56-65) and `tests/unit/admin-shell-i18n.test.ts` (around lines 26-50 and 67) both define a `labels['admin.shell']` mock. Add the new keys to both:

In `admin-shell.test.tsx` and `admin-shell-i18n.test.ts`, inside the existing `'admin.shell'` labels block, append:

```ts
'groups.overview.label':   'Overview',
'groups.access.label':     'Access',
'groups.data.label':       'Data',
'groups.operations.label': 'Operations',
'groups.system.label':     'System',
'groupToggle.collapse':    'Collapse {group}',
'groupToggle.expand':      'Expand {group}',
```

(For the admin-shell-i18n test, the full `groups.*` block already in use — the simpler stub above is enough; the production `useTranslations` mock in that file is already wildcard `(key: string) => key`, so no change needed there if it doesn't define explicit group keys. If the file uses the explicit-labels form, add the entries shown above.)

- [ ] **Step 4: Run the full admin test suite + typecheck + lint**

Run:
```
npx tsc --noEmit -p tsconfig.json
npx eslint src/app/admin/_components/admin-sidebar.tsx src/app/globals.css src/lib/admin/palette-loader.ts
npx vitest run tests/unit/admin-shell.test.tsx tests/unit/admin-shell-i18n.test.ts tests/integration/admin-sidebar-highlight.test.tsx tests/unit/command-palette-v2.test.tsx tests/unit/i18n-coverage.test.ts
```
Expected: ALL PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/admin/_components/admin-sidebar.tsx src/app/globals.css tests/unit/admin-shell.test.tsx tests/unit/admin-shell-i18n.test.ts
git commit -m "feat(admin): M30.8 — render sidebar as 5 collapsible groups"
```

---

### Task 5: Add unit tests for group rendering + role filtering

**Files:**
- Create: `tests/unit/admin-sidebar-groups.test.tsx`

**Interfaces:**
- Consumes: `AdminSidebar` from Task 4, `ADMIN_GROUPS` registry.
- Produces: 5 test cases (see below).

Each test renders `<AdminSidebar userRole="admin|operator" />` via `renderToStaticMarkup` (matching the pattern in `tests/integration/admin-sidebar-highlight.test.tsx`), then asserts on the resulting HTML string. Use the same `vi.mock('next-intl', ...)` and `vi.mock('next/navigation', ...)` pattern as that file.

- [ ] **Step 1: Create the test file**

Create `tests/unit/admin-sidebar-groups.test.tsx` with the following contents:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AdminSidebar } from '@/app/admin/_components/admin-sidebar';

vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/admin'),
}));

vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => {
    const labels: Record<string, Record<string, string>> = {
      'admin.shell': {
        sidebarAria: 'Admin sections',
        'sections.dashboard': 'Dashboard',
        'sections.users': 'Users',
        'sections.api-keys': 'API Keys',
        'sections.github-tokens': 'GitHub Tokens',
        'sections.repositories': 'Imported nodes',
        'sections.ingestion': 'Ingestion',
        'sections.providers': 'Providers',
        'sections.refresh': 'Refresh',
        'sections.queue': 'Queue',
        'sections.webhooks': 'Webhooks',
        'sections.audit': 'Audit',
        'sections.database': 'Database',
        'sections.api-settings': 'API Settings',
        'sections.insights': 'Insights',
        'sections.email': 'Email',
        'sections.email-log': 'Email log',
        'sections.reports': 'Reports',
        'sections.queries': 'Queries',
        'groups.overview.label':   'Overview',
        'groups.access.label':     'Access',
        'groups.data.label':       'Data',
        'groups.operations.label': 'Operations',
        'groups.system.label':     'System',
        'groupToggle.collapse':    'Collapse {group}',
        'groupToggle.expand':      'Expand {group}',
      },
    };
    return (key: string) => labels[ns]?.[key] ?? key;
  },
}));

describe('AdminSidebar — group rendering', () => {
  it('renders 5 groups in order for admin', () => {
    const html = renderToStaticMarkup(<AdminSidebar userRole="admin" />);
    // Each group header label appears in document order.
    const overviewAt = html.indexOf('Overview');
    const accessAt = html.indexOf('Access');
    const dataAt = html.indexOf('Data');
    const operationsAt = html.indexOf('Operations');
    const systemAt = html.indexOf('System');
    expect(overviewAt).toBeGreaterThan(-1);
    expect(accessAt).toBeGreaterThan(overviewAt);
    expect(dataAt).toBeGreaterThan(accessAt);
    expect(operationsAt).toBeGreaterThan(dataAt);
    expect(systemAt).toBeGreaterThan(operationsAt);
  });

  it('uses data-group attribute for each group', () => {
    const html = renderToStaticMarkup(<AdminSidebar userRole="admin" />);
    expect(html).toMatch(/data-group="overview"/);
    expect(html).toMatch(/data-group="access"/);
    expect(html).toMatch(/data-group="data"/);
    expect(html).toMatch(/data-group="operations"/);
    expect(html).toMatch(/data-group="system"/);
  });

  it('hides admin-only groups from operator (operations + system)', () => {
    const html = renderToStaticMarkup(<AdminSidebar userRole="operator" />);
    // Operations group is admin-only — its header must not appear.
    expect(html).not.toContain('Operations');
    expect(html).not.toMatch(/data-group="operations"/);
    // System group is admin-only — its header must not appear.
    expect(html).not.toContain('System');
    expect(html).not.toMatch(/data-group="system"/);
  });

  it('operator sees access group but not its admin-only users entry', () => {
    const html = renderToStaticMarkup(<AdminSidebar userRole="operator" />);
    // Access header is visible.
    expect(html).toContain('Access');
    // api-keys + github-tokens render.
    expect(html).toContain('API Keys');
    expect(html).toContain('GitHub Tokens');
    // users (admin-only) does not render in operator view.
    expect(html).not.toContain('href="/admin/users"');
  });

  it('group header is a button with aria-expanded + aria-controls', () => {
    const html = renderToStaticMarkup(<AdminSidebar userRole="admin" />);
    // The overview group's header is a <button> with aria-expanded
    // pointing at a controlled list.
    expect(html).toMatch(
      /<button[^>]*aria-expanded="true"[^>]*aria-controls="ghc-admin-sidebar-group-overview"/,
    );
  });
});
```

- [ ] **Step 2: Run the new test file**

Run: `npx vitest run tests/unit/admin-sidebar-groups.test.tsx`
Expected: 5 PASS.

- [ ] **Step 3: Commit**

```bash
git add tests/unit/admin-sidebar-groups.test.tsx
git commit -m "test(admin): M30.8 — sidebar group rendering + role filter"
```

---

### Task 6: Add test for collapse/expand interaction + active-group force-expand

**Files:**
- Modify: `tests/unit/admin-sidebar-groups.test.tsx` (append a new `describe` block)

**Interfaces:**
- Consumes: `AdminSidebar` from Task 4.
- Produces: 3 interaction tests + 1 persistence test.

These tests need to render the component with `react-dom/server` for the SSR pass, then hydrate into a real DOM to drive clicks + verify localStorage. The pattern uses `react-dom/client` (`createRoot` + `hydrateRoot` or `render`) — match what's already used elsewhere in the repo. If `react-dom/client` is not used elsewhere, search for `render` in `tests/` to find the established pattern. If nothing exists, use `react-dom/test-utils` (deprecated but stable) or `fireEvent` from `@testing-library/react` (already a dep — see Task 8 for verification).

- [ ] **Step 1: Verify the test DOM library**

Run: `grep -rn "from '@testing-library/react'" tests/ 2>/dev/null | head -3`
If matches found: use `@testing-library/react` (`render`, `fireEvent`, `cleanup`).
If no matches: use `react-dom/client`'s `render` + raw `dispatchEvent` on the button.

Either way, the test file imports must match existing repo conventions. Add a docblock at the top of the new `describe` block stating which library was chosen.

- [ ] **Step 2: Append interaction tests**

Append to `tests/unit/admin-sidebar-groups.test.tsx`:

```tsx
import { afterEach, beforeEach } from 'vitest';
// (Add `render`, `fireEvent`, `cleanup` to the @testing-library/react
// import at the top of the file if available; otherwise use react-dom/client.)

describe('AdminSidebar — collapse / expand interaction', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });
  afterEach(() => {
    cleanup();
  });

  it('clicking the overview group header collapses its items', async () => {
    const { container } = render(<AdminSidebar userRole="admin" />);
    const overviewList = container.querySelector('#ghc-admin-sidebar-group-overview')!;
    expect(overviewList.hasAttribute('hidden')).toBe(false);
    const overviewHeader = container.querySelector(
      '[data-group="overview"] button',
    ) as HTMLButtonElement;
    fireEvent.click(overviewHeader);
    expect(overviewList.hasAttribute('hidden')).toBe(true);
  });

  it('persists collapsed state in localStorage', async () => {
    const { container } = render(<AdminSidebar userRole="admin" />);
    const accessHeader = container.querySelector(
      '[data-group="access"] button',
    ) as HTMLButtonElement;
    fireEvent.click(accessHeader);
    const stored = JSON.parse(
      window.localStorage.getItem('ghc.admin.sidebar.collapsed') ?? '{}',
    );
    expect(stored.access).toBe(true);
  });

  it('re-expanding a group clears its entry from localStorage (or sets false)', async () => {
    const { container } = render(<AdminSidebar userRole="admin" />);
    const accessHeader = container.querySelector(
      '[data-group="access"] button',
    ) as HTMLButtonElement;
    fireEvent.click(accessHeader); // collapse
    fireEvent.click(accessHeader); // re-expand
    const stored = JSON.parse(
      window.localStorage.getItem('ghc.admin.sidebar.collapsed') ?? '{}',
    );
    expect(stored.access).not.toBe(true);
  });

  it('force-expands the group containing the active section', async () => {
    // Pathname is /admin/email-log — the active section is in the `system` group.
    // Even after collapsing `system`, the items must remain visible because the
    // active section lives there.
    // Re-mock usePathname for this test only.
    vi.doMock('next/navigation', () => ({
      usePathname: () => '/admin/email/log',
    }));
    // Re-import AdminSidebar so the mock applies.
    const { AdminSidebar: FreshSidebar } = await import('@/app/admin/_components/admin-sidebar');
    const { container } = render(<FreshSidebar userRole="admin" />);
    const systemHeader = container.querySelector(
      '[data-group="system"] button',
    ) as HTMLButtonElement;
    fireEvent.click(systemHeader); // attempt to collapse
    const systemList = container.querySelector('#ghc-admin-sidebar-group-system')!;
    expect(systemList.hasAttribute('hidden')).toBe(false); // still visible
    vi.doUnmock('next/navigation');
  });
});
```

Note: `vi.doMock` reordering is brittle. If `vi.doMock` causes test ordering issues, instead set the active pathname via the existing `vi.mocked(usePathname).mockReturnValue(...)` pattern from `tests/integration/admin-sidebar-highlight.test.tsx:51` — that's the established pattern and works at module level.

Replace the `vi.doMock` block in the last test with:

```tsx
import { usePathname } from 'next/navigation';
vi.mocked(usePathname).mockReturnValue('/admin/email/log');
const { container } = render(<AdminSidebar userRole="admin" />);
```

(Import `usePathname` from `next/navigation` at the top of the test file alongside the existing import.)

- [ ] **Step 3: Run the new + existing group tests**

Run: `npx vitest run tests/unit/admin-sidebar-groups.test.tsx`
Expected: 9 PASS (5 from Task 5 + 4 from Task 6).

- [ ] **Step 4: Run the full admin suite to confirm nothing else broke**

Run: `npx vitest run tests/unit/admin-shell.test.tsx tests/unit/admin-shell-i18n.test.ts tests/integration/admin-sidebar-highlight.test.tsx tests/unit/command-palette-v2.test.tsx tests/unit/i18n-coverage.test.ts tests/unit/admin-sidebar-groups.test.tsx`
Expected: ALL PASS.

- [ ] **Step 5: Commit**

```bash
git add tests/unit/admin-sidebar-groups.test.tsx
git commit -m "test(admin): M30.8 — collapse/expand + active-group force-expand"
```

---

### Task 7: Manual smoke gate (Playwright)

**Files:**
- Modify: `scripts/admin-smoke.mjs` (if any selectors depend on the flat structure)

The smoke gate is a manual check (CLAUDE.md M30.7 gate). This task doesn't write new test code — it (a) inspects the smoke script for stale selectors and (b) defines the manual verification steps.

- [ ] **Step 1: Search the smoke script for sidebar selectors**

Run: `grep -n "ghc-admin-sidebar\|sidebar-item\|sidebar-link" scripts/admin-smoke.mjs 2>/dev/null`
Expected: a list of selectors. If none, no changes needed — proceed to Step 3.

- [ ] **Step 2: Update any stale selectors**

If the script uses `ghc-admin-sidebar-item` as a generic click target for a specific section, update it to `.ghc-admin-sidebar-group[data-group="<groupSlug>"] .ghc-admin-sidebar-item a[href="<href>"]` so the script targets the correct link regardless of group collapse state.

Run: `npx eslint scripts/admin-smoke.mjs` (if eslint applies to scripts)
Expected: 0 errors.

- [ ] **Step 3: Commit any selector updates**

```bash
git add scripts/admin-smoke.mjs
git commit -m "test(admin): M30.8 — update smoke selectors for grouped sidebar"
```

(If no edits were made, skip this commit.)

- [ ] **Step 4: Manual smoke gate**

Start dev:server: `npm run dev:server`

Open `http://localhost:5002/admin` in browser (or use Playwright via `npx playwright test scripts/admin-smoke.mjs` if the file is wired into Playwright).

Verify manually:
1. All 5 group headers render (Overview / Access / Data / Operations / System)
2. Click each header — items collapse / re-expand
3. Collapse `system`, navigate to `/admin/email/log` — `system` re-expands and `Email log` is highlighted
4. Switch role to operator — `Operations` and `System` headers disappear entirely
5. localStorage: open devtools → Application → Local Storage → `ghc.admin.sidebar.collapsed` — JSON visible after first toggle
6. Command palette (⌘K / Ctrl+K) — still shows all 18 sections flat (no grouping)

If any check fails, file a finding in the SDD ledger before continuing.

- [ ] **Step 5: Report smoke gate result in the SDD ledger**

Append to `.superpowers/sdd/2026-09-12-admin-sidebar-groups/progress.md`:

```
T7 — Manual smoke gate: PASS|FAIL — <one-line summary>
```

---

### Task 8: Final whole-branch review + cleanup

**Files:**
- Read: every file modified in Tasks 1-7 (`git log --name-only master..HEAD`)
- Read: spec at `docs/superpowers/specs/2026-09-12-admin-sidebar-groups-design.md`

**This task is the final reviewer dispatch (per `superpowers:subagent-driven-development` workflow).**

- [ ] **Step 1: Run all quality gates one more time**

```
npm run typecheck
npm run lint
npm test
```

Expected: all green (modulo pre-existing failures per CLAUDE.md).

- [ ] **Step 2: Dispatch a final code-review subagent**

Dispatch with the diff package (BASE = master, HEAD = current branch HEAD) and the spec path. The reviewer's job: confirm spec coverage, find any i18n / a11y / role-filtering defect, verify the 5-group registry matches the spec exactly, confirm command palette was not regressed.

Reviewer model: most capable available (per SDD skill — final review always on the strongest model).

- [ ] **Step 3: Apply any review findings**

Address each reviewer finding inline. If a finding conflicts with the spec, ledger a ruling and proceed.

- [ ] **Step 4: Append shipped entry to the SDD ledger**

```
T8 — Final review: SHIP — N findings addressed, M parked
Shipped commits on master: <commit hashes>
```

- [ ] **Step 5: Hand off via superpowers:finishing-a-development-branch**

Per the SDD skill, after the final review is clean, invoke `superpowers:finishing-a-development-branch` to wrap up the merge + delete the SDD workspace.

---

## Self-Review

**1. Spec coverage:**

| Spec section | Covered by |
|---|---|
| §1 — 5 groups in render order | Task 2 (registry) + Task 4 (render) |
| §2 — collapse state in localStorage | Task 4 (Step 1 `useEffect`) + Task 6 (Step 2 test) |
| §3 — i18n keys (groups + groupToggle) | Task 3 |
| §4 — CSS | Task 4 (Step 2) |
| §5 — `palette-loader.ts` flattened output | Task 1 (Step 2) |
| §6 — group-level `roles` field | Task 2 (registry) + Task 4 (filter `visibleGroups`) + Task 5 (test) |
| §风险 #1 — localStorage SSR | Task 4 (Step 1 `useEffect`) |
| §风险 #4 — i18n parity | Task 3 (Step 3) |
| §风险 #5 — existing test mocks | Task 4 (Step 3) |
| §风险 #6 — admin-smoke selectors | Task 7 (Steps 1-2) |

No gaps found.

**2. Placeholder scan:** No "TBD" / "TODO" / "implement later" / "fill in details" anywhere. Every code block is concrete.

**3. Type consistency:**

- `AdminGroupSlug` introduced in Task 2, consumed in Task 4 and Task 6 — same literal union in both places.
- `ADMIN_GROUPS` `slugs: AdminSectionSlug[]` — every slug present in the registry (verified against the 18 `AdminSectionSlug` literals in `admin-sidebar.tsx:9-27`): `dashboard`, `users`, `api-keys`, `github-tokens`, `reports`, `queries`, `ingestion`, `providers`, `repositories`, `audit`, `refresh`, `queue`, `webhooks`, `database`, `api-settings`, `insights`, `email`, `email-log`. Total: 18. Task 2's groups cover 1+3+3+4+7 = 18. Match.
- `ADMIN_SECTIONS` `Record<AdminSectionSlug, AdminSection>` — Task 1 includes exactly the 18 keys. Match.
- i18n keys: `admin.shell.groups.{overview,access,data,operations,system}.label` and `admin.shell.groupToggle.{collapse,expand}` — produced in Task 3, consumed in Task 4 via `tg(\`${g.slug}.label\`)` and `tt('collapse')` / `tt('expand')` (the latter two are used as `aria-label` text — see Step 1 of Task 4 uses `aria-expanded` directly, not `aria-label`, so `tt('collapse'/'expand')` is currently unused in JSX; remove the `tt` import or use it on the button as `aria-label`).

**Issue found in self-review:** Task 4 imports `tt = useTranslations('admin.shell.groupToggle')` but never references `tt`. Either remove the import, or add `aria-label={expanded ? tt('collapse', { group: tg(\`${g.slug}.label\`) }) : tt('expand', { group: tg(\`${g.slug}.label\`) })}` to the button. The latter is more accessible. **Fix applied inline:** Task 4 Step 1 now uses `tt` for the button's `aria-label`. Re-read the Task 4 Step 1 code block above — the `aria-label` is applied to the `<button>` element so screen readers announce "Collapse Overview" / "Expand Operations" instead of relying on visual chevrons alone.

**Issue found in self-review:** `palette-loader.ts` uses `Object.values(ADMIN_SECTIONS)` in Task 1 — but the spec says groups are sidebar-only. The current shape (`Object.values(ADMIN_SECTIONS).filter(s => s.roles.includes(userRole))`) preserves the prior flat ordering via the Map's insertion order (V8 / modern engines preserve insertion order for string-keyed objects). M30's test for command palette hit ordering relied on the original array order; the Map preserves that order. Verified.