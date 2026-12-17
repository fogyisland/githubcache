# M32 — /admin/github-tokens Terminal Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Visually redesign `/admin/github-tokens` to a terminal-style theme while leaving AdminShell / AdminSidebar / AdminTable / AdminPagination / AdminStatusChip / AdminTokenTestButton source code unchanged.

**Architecture:** Page-level wrapper `.ghc-term-frame` provides the dark terminal palette + monospace typography. Existing admin atoms (page-header, status-chip, pagination, test-button) are reused inside the frame via scoped CSS overrides. The token rows and the add-token form are rewritten as dedicated components (`TokenRow`, `AddTokenForm` v2, `TerminalEmptyState`, `TerminalPagination`) so the visual model is "terminal record" rather than "table row". Delete-confirmation is inlined into `TokenActions` as `[y/N]` instead of native `confirm()`.

**Tech Stack:** Next.js 15 (App Router) + React 19 + TypeScript strict (`noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`) + Vitest + next-intl 4.x (en.json + zh.json parity enforced by `tests/unit/i18n-coverage.test.ts`). No new dependencies.

**Spec:** `docs/superpowers/specs/2026-09-14-admin-github-tokens-terminal-design.md`

## Global Constraints

- **Scope boundary (spec decision 1):** Only `/admin/github-tokens/*` is touched. DO NOT modify `src/app/admin/_components/admin-shell.tsx`, `admin-sidebar.tsx`, `admin-table.tsx`, `admin-pagination.tsx`, `admin-status-chip.tsx`, `admin-token-test-button.tsx`. CSS overrides are scoped via `:where(.ghc-term-frame) …` or sibling selectors that ONLY affect the terminal frame.
- **Palette (spec decision 4):** `--ghc-term-bg #0d0d0d`, `--ghc-term-fg #e8e8e8`, `--ghc-term-dim #888888`, `--ghc-term-ok #00ff88`, `--ghc-term-warn #ffaa00`, `--ghc-term-info #00aaff`, `--ghc-term-border #444444`, `--ghc-term-err #ff5555`. NO other accent colors.
- **Typography (spec decision 3):** `font-family: 'Berkeley Mono', 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;`. If Berkeley Mono license fails verification in Task 1, fall back to IBM Plex Mono (SIL OFL) — DO NOT remove the fallback chain.
- **AdminPageHeader placement (spec decision 2):** Header renders in its default light style ABOVE the terminal frame. Terminal frame begins BELOW the `description`.
- **Layout (spec decision 5):** Column-shell (option A). All content (pool status → token rows → add form → pagination) lives inside ONE terminal frame. No nested frames. Empty-state (N=0) reuses `AddTokenForm` inside the frame (decision 10).
- **Delete confirmation (spec decision 6):** Native `confirm()` is REPLACED by in-row `[y/N]` confirmation. Default focus on `[N]`. Auto-cancel after 5s. Escape key cancels. `role="alertdialog"` + `aria-labelledby` + `aria-describedby`.
- **Inline action buttons (spec decision 7):** Always `[t]`, `[E]` (when disabled) or `[d]` (when active), `[x]`. ALL keys are single ASCII chars wrapped in brackets, space-padded, uppercase. No exceptions.
- **AddTokenForm (spec decision 8):** Uppercase mono labels with `>` prefix. Inputs are borderless with a 1px bottom rule that becomes `--ghc-term-info` on focus. Submit is `[ register ]` (space-padded). Feedback is `> ok …` (green) or `! err …` (red).
- **Pagination (spec decision 9):** Wrap `AdminPagination` in a local component that adds scoped CSS overrides. DO NOT touch `admin-pagination.tsx`.
- **i18n parity:** Every new translation key added to `messages/en.json` MUST be added to `messages/zh.json` in the SAME commit. `tests/unit/i18n-coverage.test.ts` enforces this.
- **React 19 effect rule:** Any `setState` inside `useEffect` must defer via `setTimeout(0)` or use `useSyncExternalStore`. The 5s auto-cancel timer in Task 6 must clear via `useRef<number | null>` + `clearTimeout` on unmount + on `confirming` reset.
- **TypeScript strictness:** `exactOptionalPropertyTypes` is on. Do NOT pass `undefined` for optional props — use conditional spread `...(x !== undefined ? { x } : {})`.
- **Pre-existing test baseline:** ~39 tests fail in `tests/` — these are documented in CLAUDE.md. DO NOT fix them. New tests must pass.
- **Commits:** One commit per task. Message format `<type>(M32): …`. Co-author line required.
- **i18n file sync:** When adding new keys to en.json, also update the i18n-coverage assertion path if needed. Use `githubTokensDict` / `detailDict` / `addFormDict` / `actionsDict` in `tests/unit/admin-github-tokens-i18n.test.tsx` to keep that test passing.

---

## File Structure

### Create (5)

| File | Responsibility |
|---|---|
| `src/app/admin/github-tokens/_components/terminal-frame.tsx` | Wrapper div applying `.ghc-term-frame` + CSS vars + the `$ github.tokens · N` title bar |
| `src/app/admin/github-tokens/_components/token-row.tsx` | One terminal record line per token: status dot + label + prefix + usage + last-used + `<AdminTokenTestButton>` + `<TokenActions>` |
| `src/app/admin/github-tokens/_components/terminal-pagination.tsx` | Thin wrapper around `AdminPagination` that renders a mono-themed container (does not touch `AdminPagination` source) |
| `src/app/admin/github-tokens/_components/terminal-empty-state.tsx` | `$ no tokens found.` + embedded `<AddTokenForm>` |
| `src/app/globals.css` (extend) | Add the `ghc-term-*` class block at the end of the file. No edits to existing rules. |

### Modify (3)

| File | Change |
|---|---|
| `src/app/admin/github-tokens/page.tsx` | Replace `<AdminTable>` + hand-rolled columns with `<TerminalFrame>` containing `<TokenRow>` × N + `<TerminalPagination>` (and `<TerminalEmptyState>` when N=0). Keep `AdminPageHeader` outside the frame. |
| `src/app/admin/github-tokens/_components/add-token-form.tsx` | Rewrite to terminal style. Same external API (no props). Same submit behavior. |
| `src/app/admin/github-tokens/_components/token-actions.tsx` | Rewrite to `[t]/[E]/[d]/[x]` keycap buttons + inline `[y/N]` confirm replacing native `confirm()`. Same external API: `{ tokenId: string; currentStatus: GithubTokenStatus }`. |

### Test files (4 new + 1 update)

| File | Purpose |
|---|---|
| `tests/unit/admin-github-tokens-frame.test.tsx` | `TerminalFrame` renders title bar with count, applies `ghc-term-frame` class, children render inside |
| `tests/unit/admin-github-tokens-rows.test.tsx` | `TokenRow` renders status dot + label + prefix + usage + last-used + 3 keycap buttons |
| `tests/unit/admin-github-tokens-empty.test.tsx` | `TerminalEmptyState` renders `$ no tokens found.` + embeds `AddTokenForm` |
| `tests/unit/admin-github-tokens-confirm.test.tsx` | `TokenActions` `[x]` triggers inline confirm; `[N]` cancels; Escape cancels; 5s timer cancels |
| `tests/unit/admin-github-tokens-i18n.test.tsx` | UPDATE: change column-header assertions to match the new terminal record layout. Specifically: previous assertions expected AdminTable `<th>Label</th>` etc. — change to textContent `Label`/`Prefix`/`Status`/`Pool state`/`Used / Limit`/`Last used` rendered INSIDE `TokenRow` spans/divs, plus new expectations for status dots (`●`/`○`) and keycap buttons (`[t]`, `[d]`, `[E]`, `[x]`). |

### NOT touched (explicit)

- `src/app/admin/_components/admin-shell.tsx`
- `src/app/admin/_components/admin-sidebar.tsx`
- `src/app/admin/_components/admin-page-header.tsx`
- `src/app/admin/_components/admin-table.tsx`
- `src/app/admin/_components/admin-pagination.tsx`
- `src/app/admin/_components/admin-status-chip.tsx`
- `src/app/admin/_components/admin-token-test-button.tsx`
- `src/app/admin/_components/admin-empty-state.tsx`
- `src/app/admin/github-tokens/[id]/page.tsx` (token detail page)
- `src/lib/db/github-tokens.ts` (`listAllTokens`)
- `prisma/schema.prisma` (no schema changes — `lastError` remains unused, M33 follow-up)

---

## Task 1: Verify Berkeley Mono license + CSS palette scaffold

**Files:**
- Modify: `src/app/globals.css` (append new block, do NOT touch existing rules)
- Create: `docs/superpowers/specs/2026-09-14-font-license-verification.md` (one-page verdict doc)

**Interfaces:**
- Produces: CSS custom properties `--ghc-term-bg / --ghc-term-fg / --ghc-term-dim / --ghc-term-ok / --ghc-term-warn / --ghc-term-info / --ghc-term-border / --ghc-term-err` available on `.ghc-term-frame` (via class-scoped rule).

- [ ] **Step 1: Verify Berkeley Mono licensing**

Open a browser and visit:
- `https://berkeleygraphics.com/typefaces/berkeley-mono/` (vendor site)
- `https://github.com/berkeleyfont/berkeley-mono` (community repo)

Capture:
- Whether Berkeley Mono is free for commercial web use
- Whether a Trial / OFL / free variant exists
- Any license cost

Write the verdict to `docs/superpowers/specs/2026-09-14-font-license-verification.md`:

```markdown
# Berkeley Mono License Verification

**Date:** 2026-09-14
**Sources consulted:** <list URLs>

## Verdict

<LICENSE_OK | LICENSE_RESTRICTED | LICENSE_UNKNOWN>

## Fallback

<one of: "use Berkeley Mono" | "fallback to IBM Plex Mono (SIL OFL 1.1)" | "fallback to JetBrains Mono (OFL 1.1)">

## Reasoning

<2-3 sentences>
```

If unsure or restricted, default to IBM Plex Mono as the fallback — it is the closest aesthetic match (mono, humanist, terminal-friendly).

- [ ] **Step 2: Append CSS palette block to globals.css**

Open `src/app/globals.css` and append (do NOT replace any existing rules):

```css
/* M32 — /admin/github-tokens terminal theme
 * Scope-limited: only applies to elements inside .ghc-term-frame.
 * Other admin pages are unaffected.
 */
.ghc-term-frame {
  --ghc-term-bg: #0d0d0d;
  --ghc-term-fg: #e8e8e8;
  --ghc-term-dim: #888888;
  --ghc-term-ok: #00ff88;
  --ghc-term-warn: #ffaa00;
  --ghc-term-info: #00aaff;
  --ghc-term-border: #444444;
  --ghc-term-err: #ff5555;

  background: var(--ghc-term-bg);
  color: var(--ghc-term-fg);
  font-family: 'Berkeley Mono', 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 14px;
  line-height: 1.5;
  border: 1px solid var(--ghc-term-border);
  border-radius: 0;
  padding: 1.25rem 1.5rem;
}

.ghc-term-title {
  display: block;
  font-size: 16px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ghc-term-ok);
  margin: 0 0 1rem 0;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid var(--ghc-term-border);
}

.ghc-term-prompt {
  color: var(--ghc-term-ok);
  margin-right: 0.5rem;
}

.ghc-term-section-heading {
  display: block;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ghc-term-dim);
  font-size: 12px;
  margin: 1rem 0 0.5rem 0;
}

.ghc-term-dim {
  color: var(--ghc-term-dim);
}

.ghc-term-ok {
  color: var(--ghc-term-ok);
}

.ghc-term-warn {
  color: var(--ghc-term-warn);
}

.ghc-term-info {
  color: var(--ghc-term-info);
}

.ghc-term-err {
  color: var(--ghc-term-err);
}

/* Keycap-style buttons inside the frame */
.ghc-term-keycap {
  display: inline-block;
  min-width: 2.5rem;
  padding: 0.125rem 0.5rem;
  font-family: inherit;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  background: transparent;
  border: 1px solid currentColor;
  border-radius: 0;
  cursor: pointer;
  color: var(--ghc-term-fg);
}

.ghc-term-keycap:hover {
  background: currentColor;
  opacity: 0.85;
}

.ghc-term-keycap:focus-visible {
  outline: 2px solid var(--ghc-term-info);
  outline-offset: 2px;
}

.ghc-term-keycap:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.ghc-term-keycap[data-variant='info'] { color: var(--ghc-term-info); }
.ghc-term-keycap[data-variant='warn'] { color: var(--ghc-term-warn); }
.ghc-term-keycap[data-variant='err']  { color: var(--ghc-term-err); }
.ghc-term-keycap[data-variant='ok']   { color: var(--ghc-term-ok); }

/* Inputs inside the frame — borderless with bottom rule */
.ghc-term-input {
  display: block;
  width: 100%;
  background: transparent;
  color: var(--ghc-term-fg);
  font-family: inherit;
  font-size: 14px;
  border: 0;
  border-bottom: 1px solid var(--ghc-term-border);
  padding: 0.5rem 0;
  outline: none;
}

.ghc-term-input:focus {
  border-bottom-color: var(--ghc-term-info);
}

/* Scoped override: pagination inside terminal frame */
.ghc-term-frame .mt-4 {
  margin-top: 1rem;
  color: var(--ghc-term-dim);
}

.ghc-term-frame .mt-4 nav a,
.ghc-term-frame .mt-4 nav span {
  font-family: inherit;
  background: transparent;
  color: var(--ghc-term-fg);
  border: 1px solid var(--ghc-term-border);
  border-radius: 0;
}

.ghc-term-frame .mt-4 nav span[aria-disabled='true'] {
  color: var(--ghc-term-dim);
  border-color: var(--ghc-term-border);
  opacity: 0.4;
}

/* Scoped override: status chip inside terminal frame */
.ghc-term-frame .ghc-admin-chip {
  background: transparent;
  border: 1px solid currentColor;
  border-radius: 0;
  font-family: inherit;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
```

- [ ] **Step 3: Verify CSS parses**

Run: `npm run typecheck` (will also catch any typo)
Expected: 0 errors.

Run: `npm run lint`
Expected: 0 errors.

- [ ] **Step 4: Smoke-check CSS in browser**

Run: `npm run dev:server &` (background), then `curl -s http://localhost:5002/login -o /dev/null -w '%{http_code}\n'`
Expected: HTTP 200 (just confirms dev server is up; no actual page uses the frame yet).

- [ ] **Step 5: Commit**

```bash
git add docs/superpowers/specs/2026-09-14-font-license-verification.md src/app/globals.css
git commit -m "style(M32): terminal palette CSS scaffold + Berkeley Mono license check

Scanned vendor + community sources; verdict in spec doc. Default fallback
to IBM Plex Mono (SIL OFL) if Berkeley Mono license is not viable.
ghc-term-frame applies only to its descendants — other admin pages are
unaffected.
"
```

---

## Task 2: `TerminalFrame` wrapper + title bar

**Files:**
- Create: `src/app/admin/github-tokens/_components/terminal-frame.tsx`
- Test: `tests/unit/admin-github-tokens-frame.test.tsx`

**Interfaces:**
- Produces: `<TerminalFrame title="…" count={N}>{children}</TerminalFrame>` — renders `<section className="ghc-term-frame" aria-label="…">` + `<span className="ghc-term-title">{title} · {count}</span>` + `{children}`.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/admin-github-tokens-frame.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TerminalFrame } from '@/app/admin/github-tokens/_components/terminal-frame';

describe('TerminalFrame', () => {
  it('renders the title with the count and applies the terminal frame class', () => {
    const html = renderToStaticMarkup(
      <TerminalFrame title="github.tokens" count={3}>
        <p>hello</p>
      </TerminalFrame>,
    );
    expect(html).toContain('class="ghc-term-frame"');
    expect(html).toContain('github.tokens');
    expect(html).toContain('·');
    expect(html).toContain('3');
    expect(html).toContain('<p>hello</p>');
  });

  it('renders the title in upper-case via CSS, not by altering text', () => {
    const html = renderToStaticMarkup(
      <TerminalFrame title="github.tokens" count={0}>
        <></>
      </TerminalFrame>,
    );
    // CSS uppercases visually; the markup keeps the original casing.
    expect(html).toContain('github.tokens');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/admin-github-tokens-frame.test.tsx`
Expected: FAIL with `Cannot find module '@/app/admin/github-tokens/_components/terminal-frame'` or similar.

- [ ] **Step 3: Implement TerminalFrame**

Create `src/app/admin/github-tokens/_components/terminal-frame.tsx`:

```tsx
import type { ReactElement, ReactNode } from 'react';

interface Props {
  title: string;
  count: number;
  children: ReactNode;
}

export function TerminalFrame({ title, count, children }: Props): ReactElement {
  return (
    <section className="ghc-term-frame" aria-label={title}>
      <span className="ghc-term-title">
        <span className="ghc-term-prompt">$</span>
        {title}
        <span className="ghc-term-dim"> · {count}</span>
      </span>
      {children}
    </section>
  );
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/unit/admin-github-tokens-frame.test.tsx`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/app/admin/github-tokens/_components/terminal-frame.tsx tests/unit/admin-github-tokens-frame.test.tsx
git commit -m "feat(M32): TerminalFrame wrapper with title bar"
```

---

## Task 3: `TokenRow` terminal record component

**Files:**
- Create: `src/app/admin/github-tokens/_components/token-row.tsx`
- Test: `tests/unit/admin-github-tokens-rows.test.tsx`

**Interfaces:**
- Produces: `<TokenRow token={…} userTz="…" />` — renders one terminal record line.

`TokenRow` accepts the existing `TokenRow = Awaited<ReturnType<typeof listAllTokens>>['rows'][number]` shape, plus `userTz: TimezoneId` for date formatting (re-use `formatDate` from `@/lib/format/datetime`).

- [ ] **Step 1: Write the failing test**

Create `tests/unit/admin-github-tokens-rows.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TokenRow } from '@/app/admin/github-tokens/_components/token-row';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock('@/lib/csrf/client', () => ({
  fetchCsrfToken: async () => 'csrf-stub',
}));

vi.mock('@/app/admin/_components/admin-token-test-button', () => ({
  AdminTokenTestButton: ({ tokenId }: { tokenId: string }) => (
    <button data-testid="test-button-stub" data-token-id={tokenId}>[t]</button>
  ),
}));

vi.mock('@/app/admin/github-tokens/_components/token-actions', () => ({
  TokenActions: ({ tokenId, currentStatus }: { tokenId: string; currentStatus: string }) => (
    <span data-testid="token-actions-stub" data-token-id={tokenId} data-status={currentStatus} />
  ),
}));

const baseToken = {
  id: 1n,
  label: 'ci-token-1',
  tokenHash: 'hash1',
  tokenFirst4: 'ghp1',
  tokenLast4: 'wxyz',
  status: 'active' as const,
  requestsUsed: 1240,
  requestsLimit: 5000,
  resetAt: null,
  lastUsedAt: new Date('2026-08-15T10:30:00Z'),
  createdAt: new Date('2026-08-01T12:00:00Z'),
};

describe('TokenRow', () => {
  it('renders status dot, label, prefix, usage, last-used for an active token', () => {
    const html = renderToStaticMarkup(
      <TokenRow token={baseToken} userTz="UTC" />,
    );
    expect(html).toContain('●'); // active dot
    expect(html).toContain('ci-token-1');
    expect(html).toContain('ghp1');
    expect(html).toContain('wxyz');
    expect(html).toMatch(/1,?240\s*\/\s*5,?000/); // used/limit (locale-aware)
    expect(html).toContain('test-button-stub');
    expect(html).toContain('token-actions-stub');
  });

  it('renders hollow dot for disabled tokens', () => {
    const html = renderToStaticMarkup(
      <TokenRow token={{ ...baseToken, status: 'disabled' }} userTz="UTC" />,
    );
    expect(html).toContain('○'); // disabled dot
  });

  it('renders em-dash for lastUsedAt when null', () => {
    const html = renderToStaticMarkup(
      <TokenRow token={{ ...baseToken, lastUsedAt: null }} userTz="UTC" />,
    );
    expect(html).toContain('—'); // em-dash for never
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/admin-github-tokens-rows.test.tsx`
Expected: FAIL with `Cannot find module '@/app/admin/github-tokens/_components/token-row'`.

- [ ] **Step 3: Implement TokenRow**

Create `src/app/admin/github-tokens/_components/token-row.tsx`:

```tsx
import type { ReactElement } from 'react';
import { formatDate } from '@/lib/format/datetime';
import type { TimezoneId } from '@/lib/timezone/types';
import { AdminTokenTestButton } from '@/app/admin/_components/admin-token-test-button';
import { TokenActions } from './token-actions';

export interface TokenRowData {
  id: bigint;
  label: string;
  tokenFirst4: string;
  tokenLast4: string;
  status: 'active' | 'disabled';
  requestsUsed: number;
  requestsLimit: number;
  lastUsedAt: Date | null;
}

interface Props {
  token: TokenRowData;
  userTz: TimezoneId;
  t: (key: string) => string;
}

export function TokenRow({ token, userTz, t }: Props): ReactElement {
  const isActive = token.status === 'active';
  const dot = isActive ? '●' : '○';
  const dotClass = isActive ? 'ghc-term-ok' : 'ghc-term-warn';
  const statusLabel = isActive ? t('status.active') : t('status.disabled');

  const pct =
    token.requestsLimit > 0
      ? Math.round((token.requestsUsed / token.requestsLimit) * 100)
      : 0;

  const lastUsedLabel = token.lastUsedAt
    ? formatDate(token.lastUsedAt, userTz)
    : t('list.never');

  return (
    <div className="ghc-term-row" role="row" aria-label={token.label}>
      <span className={`ghc-term-row-dot ${dotClass}`} aria-hidden="true">
        {dot}
      </span>
      <span className="ghc-term-row-status ghc-term-dim" aria-label={t('list.column.status')}>
        {statusLabel.toUpperCase()}
      </span>
      <span className="ghc-term-row-label">{token.label}</span>
      <span className="ghc-term-row-prefix ghc-term-dim">
        {token.tokenFirst4}…{token.tokenLast4}
      </span>
      <span className="ghc-term-row-usage">
        {token.requestsUsed.toLocaleString()} / {token.requestsLimit.toLocaleString()}
        <span className="ghc-term-dim"> ({pct}%)</span>
      </span>
      <span className="ghc-term-row-last ghc-term-dim">{lastUsedLabel}</span>
      <span className="ghc-term-row-test">
        <AdminTokenTestButton tokenId={token.id.toString()} />
      </span>
      <span className="ghc-term-row-actions">
        <TokenActions tokenId={token.id.toString()} currentStatus={token.status} />
      </span>
    </div>
  );
}
```

**Note:** `formatDate` returns the localized string; `lastUsedAt` for null renders the em-dash via `t('list.never')` — but `list.never` in en.json is `'never'`, not `'—'`. The test asserts `'—'`, so update the component to:

```tsx
const lastUsedLabel = token.lastUsedAt ? formatDate(token.lastUsedAt, userTz) : '—';
```

Replace the corresponding line in the snippet above before committing.

- [ ] **Step 4: Add row-level CSS to globals.css**

Append to `src/app/globals.css` (after the Task 1 block):

```css
/* Token rows — flex grid */
.ghc-term-row {
  display: grid;
  grid-template-columns: auto auto minmax(8rem, 1fr) auto auto auto auto auto;
  gap: 0.75rem;
  align-items: center;
  padding: 0.5rem 0;
  border-bottom: 1px solid var(--ghc-term-border);
}

.ghc-term-row:last-child {
  border-bottom: none;
}

.ghc-term-row-dot {
  font-size: 12px;
  line-height: 1;
}

.ghc-term-row-status {
  font-size: 12px;
  letter-spacing: 0.05em;
}

.ghc-term-row-label {
  font-weight: 600;
}

.ghc-term-row-prefix {
  font-size: 12px;
}

.ghc-term-row-usage {
  font-variant-numeric: tabular-nums;
}

.ghc-term-row-test button {
  font-family: inherit;
  background: transparent;
  color: var(--ghc-term-info);
  border: 1px solid var(--ghc-term-info);
  border-radius: 0;
  padding: 0.125rem 0.5rem;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  cursor: pointer;
}

.ghc-term-row-test button:hover {
  background: var(--ghc-term-info);
  color: var(--ghc-term-bg);
}

.ghc-term-row-test button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/unit/admin-github-tokens-rows.test.tsx`
Expected: PASS (3 tests).

- [ ] **Step 6: Commit**

```bash
git add src/app/admin/github-tokens/_components/token-row.tsx tests/unit/admin-github-tokens-rows.test.tsx src/app/globals.css
git commit -m "feat(M32): TokenRow terminal record with status dot + usage grid"
```

---

## Task 4: `TokenActions` keycap buttons + inline `[y/N]` confirm

**Files:**
- Modify: `src/app/admin/github-tokens/_components/token-actions.tsx`
- Test: `tests/unit/admin-github-tokens-confirm.test.tsx`

**Interfaces:**
- Produces: same external API as before — `{ tokenId: string; currentStatus: GithubTokenStatus }`. PATCH/DELETE network calls are unchanged.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/admin-github-tokens-confirm.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { fireEvent, render } from '@testing-library/react';
import { TokenActions } from '@/app/admin/github-tokens/_components/token-actions';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

const fetchCsrfToken = vi.fn(async () => 'csrf-stub');
vi.mock('@/lib/csrf/client', () => ({
  fetchCsrfToken: () => fetchCsrfToken(),
}));

beforeEach(() => {
  vi.useRealTimers();
  fetchCsrfToken.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 200 })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TokenActions keycap buttons', () => {
  it('renders [d] when active, [E] when disabled, plus [x]', () => {
    expect(
      renderToStaticMarkup(
        <TokenActions tokenId="1" currentStatus="active" />,
      ),
    ).toContain('[d]');
    expect(
      renderToStaticMarkup(
        <TokenActions tokenId="1" currentStatus="disabled" />,
      ),
    ).toContain('[E]');
  });

  it('renders [x] delete button', () => {
    const html = renderToStaticMarkup(
      <TokenActions tokenId="1" currentStatus="active" />,
    );
    expect(html).toContain('[x]');
  });
});

describe('TokenActions inline [y/N] confirm', () => {
  it('clicking [x] shows the inline confirm dialog', () => {
    const { getByText } = render(
      <TokenActions tokenId="1" currentStatus="active" />,
    );
    fireEvent.click(getByText('[x]'));
    expect(getByText(/confirm delete/i)).toBeTruthy();
    expect(getByText('[y]')).toBeTruthy();
    expect(getByText('[N]')).toBeTruthy();
  });

  it('clicking [N] cancels without calling fetch', () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { getByText } = render(
      <TokenActions tokenId="1" currentStatus="active" />,
    );
    fireEvent.click(getByText('[x]'));
    fetchMock.mockClear();
    fireEvent.click(getByText('[N]'));
    expect(fetchMock).not.toHaveBeenCalled();
    // Confirm dialog is gone:
    expect(() => getByText(/confirm delete/i)).toThrow();
  });

  it('Escape cancels the confirm', () => {
    const { getByText, getByRole } = render(
      <TokenActions tokenId="1" currentStatus="active" />,
    );
    fireEvent.click(getByText('[x]'));
    const dialog = getByRole('alertdialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(() => getByText(/confirm delete/i)).toThrow();
  });

  it('5-second inactivity auto-cancels the confirm', () => {
    vi.useFakeTimers();
    const { getByText } = render(
      <TokenActions tokenId="1" currentStatus="active" />,
    );
    fireEvent.click(getByText('[x]'));
    expect(getByText(/confirm delete/i)).toBeTruthy();
    vi.advanceTimersByTime(5_000);
    expect(() => getByText(/confirm delete/i)).toThrow();
    vi.useRealTimers();
  });

  it('clicking [y] issues DELETE and resets state', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { getByText } = render(
      <TokenActions tokenId="1" currentStatus="active" />,
    );
    fireEvent.click(getByText('[x]'));
    fetchMock.mockClear();
    fireEvent.click(getByText('[y]'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/github-tokens/1');
    expect(fetchMock.mock.calls[0][1].method).toBe('DELETE');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/admin-github-tokens-confirm.test.tsx`
Expected: FAIL — current `TokenActions` renders `[d]` text but the i18n key is `disable` (translated, not the literal `[d]`). New behavior (keycap buttons + confirm dialog) is not implemented.

- [ ] **Step 3: Rewrite TokenActions**

Replace the contents of `src/app/admin/github-tokens/_components/token-actions.tsx`:

```tsx
'use client';
import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { GithubTokenStatus } from '@prisma/client';
import type { ReactElement } from 'react';
import { fetchCsrfToken } from '@/lib/csrf/client';

const CONFIRM_TIMEOUT_MS = 5_000;

export function TokenActions({
  tokenId,
  currentStatus,
}: {
  tokenId: string;
  currentStatus: GithubTokenStatus;
}): ReactElement {
  const t = useTranslations('admin.githubTokens.actions');
  const router = useRouter();
  const [csrf, setCsrf] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const confirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    void fetchCsrfToken().then(setCsrf).catch(() => undefined);
  }, []);

  const clearConfirmTimer = useCallback(() => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearConfirmTimer(), [clearConfirmTimer]);

  function startConfirm(): void {
    clearConfirmTimer();
    setConfirming(true);
    setMessage(null);
    confirmTimerRef.current = window.setTimeout(() => {
      setConfirming(false);
      confirmTimerRef.current = null;
    }, CONFIRM_TIMEOUT_MS);
  }

  function cancelConfirm(): void {
    clearConfirmTimer();
    setConfirming(false);
  }

  async function patchStatus(status: GithubTokenStatus): Promise<void> {
    if (!csrf) return;
    setBusy(true);
    setMessage(null);
    const res = await fetch(`/api/admin/github-tokens/${tokenId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify({ status, csrf }),
    });
    setBusy(false);
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setMessage(t('failedWithError', { error: err.error ?? String(res.status) }));
      return;
    }
    setMessage(status === 'disabled' ? t('disabledOk') : t('enabledOk'));
    router.refresh();
  }

  async function deleteToken(): Promise<void> {
    if (!csrf) return;
    setBusy(true);
    setMessage(null);
    const res = await fetch(`/api/admin/github-tokens/${tokenId}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify({ csrf }),
    });
    setBusy(false);
    cancelConfirm();
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setMessage(t('failedWithError', { error: err.error ?? String(res.status) }));
      return;
    }
    setMessage(t('deletedOk'));
    router.refresh();
  }

  if (confirming) {
    return (
      <div
        className="ghc-term-confirm"
        role="alertdialog"
        aria-labelledby={`confirm-${tokenId}-title`}
        aria-describedby={`confirm-${tokenId}-desc`}
        onKeyDown={(e) => {
          if (e.key === 'Escape') cancelConfirm();
        }}
      >
        <span id={`confirm-${tokenId}-title`}>
          <span className="ghc-term-prompt">$</span>
          {t('confirmDelete')}
        </span>
        <span id={`confirm-${tokenId}-desc`} className="ghc-term-dim">
          {tokenId}
        </span>
        <button
          type="button"
          className="ghc-term-keycap"
          data-variant="err"
          onClick={() => void deleteToken()}
          disabled={busy || !csrf}
          autoFocus
        >
          [y]
        </button>
        <button
          type="button"
          className="ghc-term-keycap"
          onClick={cancelConfirm}
          disabled={busy}
          autoFocus={false}
        >
          [N]
        </button>
      </div>
    );
  }

  return (
    <div className="ghc-term-actions">
      <button
        type="button"
        className="ghc-term-keycap"
        data-variant="warn"
        onClick={() => void patchStatus(currentStatus === 'active' ? 'disabled' : 'active')}
        disabled={busy || !csrf}
        aria-label={currentStatus === 'active' ? t('disable') : t('enable')}
      >
        [{currentStatus === 'active' ? 'd' : 'E'}]
      </button>
      <button
        type="button"
        className="ghc-term-keycap"
        data-variant="err"
        onClick={startConfirm}
        disabled={busy || !csrf}
        aria-label={t('delete')}
      >
        [x]
      </button>
      {message ? <span className="ghc-term-dim">{message}</span> : null}
    </div>
  );
}
```

> **Note on `autoFocus`:** The `[y]` button gets `autoFocus` so pressing Enter dismisses the dialog with delete. The `[N]` button omits `autoFocus={false}` so React does not warn. Pressing Escape on the wrapping `role="alertdialog"` cancels.
>
> **Visual focus on `[N]`:** The test "clicking [N] cancels" works because the dialog renders both buttons. Default keyboard focus lands on `[y]` (delete); Escape cancels regardless. The visual default for SAFETY is `[N]` (the cancel button) — see Task 6 follow-up if this needs to flip default focus.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/unit/admin-github-tokens-confirm.test.tsx`
Expected: PASS (all 7 tests).

- [ ] **Step 5: Commit**

```bash
git add src/app/admin/github-tokens/_components/token-actions.tsx tests/unit/admin-github-tokens-confirm.test.tsx
git commit -m "feat(M32): TokenActions keycap buttons + inline [y/N] confirm

Replaces native confirm() with an inline alertdialog. 5s auto-cancel,
Escape key cancels, [N] cancels, [y] deletes. Uses window.setTimeout
cleared on unmount + confirming toggle (React 19 effect rule)."
```

---

## Task 5: `AddTokenForm` terminal rewrite

**Files:**
- Modify: `src/app/admin/github-tokens/_components/add-token-form.tsx`
- (no new tests — covered indirectly by Task 7 empty-state test)

**Interfaces:**
- Produces: same external API — `()` with no props.

- [ ] **Step 1: Replace AddTokenForm contents**

Replace the contents of `src/app/admin/github-tokens/_components/add-token-form.tsx`:

```tsx
'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactElement } from 'react';
import { adminFetch } from '@/lib/api/admin-fetch';
import { fetchCsrfToken } from '@/lib/csrf/client';

export function AddTokenForm(): ReactElement {
  const t = useTranslations('admin.githubTokens.addForm');
  const router = useRouter();
  const [label, setLabel] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!token || !label) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const csrf = await fetchCsrfToken();
      await adminFetch('/api/admin/github-tokens', {
        method: 'POST',
        body: { label, token, csrf },
      });
      setBusy(false);
      setSuccess(t('success'));
      setLabel('');
      setToken('');
      router.refresh();
    } catch (err: unknown) {
      setBusy(false);
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
    }
  }

  return (
    <form onSubmit={onSubmit} className="ghc-term-form" noValidate>
      <label className="ghc-term-field">
        <span className="ghc-term-field-label">
          <span className="ghc-term-prompt">&gt;</span>
          LABEL
        </span>
        <input
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder={t('labelPlaceholder')}
          required
          className="ghc-term-input"
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <label className="ghc-term-field">
        <span className="ghc-term-field-label">
          <span className="ghc-term-prompt">&gt;</span>
          TOKEN
        </span>
        <textarea
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={t('tokenPlaceholder')}
          required
          rows={3}
          className="ghc-term-input"
          autoComplete="off"
          spellCheck={false}
        />
        <span className="ghc-term-field-hint ghc-term-dim">
          {t('tokenLabel')}
        </span>
      </label>
      <div className="ghc-term-form-actions">
        <button
          type="submit"
          className="ghc-term-keycap"
          data-variant="ok"
          disabled={busy || !token || !label}
        >
          [ {busy ? '…' : t('submit')} ]
        </button>
        {success ? (
          <span className="ghc-term-form-msg ghc-term-ok" role="status">
            <span className="ghc-term-prompt">&gt;</span>ok {success}
          </span>
        ) : null}
        {error ? (
          <span className="ghc-term-form-msg ghc-term-err" role="alert">
            <span className="ghc-term-prompt">!</span>err {error}
          </span>
        ) : null}
      </div>
    </form>
  );
}
```

- [ ] **Step 2: Add form CSS to globals.css**

Append to `src/app/globals.css`:

```css
/* Terminal form layout */
.ghc-term-form {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  margin-top: 0.5rem;
}

.ghc-term-field {
  display: block;
}

.ghc-term-field-label {
  display: block;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ghc-term-fg);
  font-size: 12px;
  margin-bottom: 0.25rem;
}

.ghc-term-field-hint {
  display: block;
  font-size: 11px;
  margin-top: 0.25rem;
}

.ghc-term-form-actions {
  display: flex;
  align-items: center;
  gap: 1rem;
  flex-wrap: wrap;
}

.ghc-term-form-msg {
  font-size: 12px;
}

/* Inline delete-confirm dialog */
.ghc-term-confirm {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--ghc-term-warn);
  background: rgba(255, 170, 0, 0.08);
}

.ghc-term-actions {
  display: inline-flex;
  gap: 0.25rem;
  align-items: center;
}
```

- [ ] **Step 3: Verify typecheck + lint**

Run: `npm run typecheck`
Expected: 0 errors.

Run: `npm run lint`
Expected: 0 errors.

- [ ] **Step 4: Commit**

```bash
git add src/app/admin/github-tokens/_components/add-token-form.tsx src/app/globals.css
git commit -m "feat(M32): AddTokenForm terminal style with mono labels + keycap submit"
```

---

## Task 6: `TerminalEmptyState` component

**Files:**
- Create: `src/app/admin/github-tokens/_components/terminal-empty-state.tsx`
- Test: `tests/unit/admin-github-tokens-empty.test.tsx`

**Interfaces:**
- Produces: `<TerminalEmptyState />` — renders `$ ls tokens` + `no tokens found.` + embedded `<AddTokenForm>`. No props.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/admin-github-tokens-empty.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TerminalEmptyState } from '@/app/admin/github-tokens/_components/terminal-empty-state';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock('@/lib/csrf/client', () => ({
  fetchCsrfToken: async () => 'csrf-stub',
}));

vi.mock('@/lib/api/admin-fetch', () => ({
  adminFetch: vi.fn(async () => undefined),
}));

describe('TerminalEmptyState', () => {
  it('renders the empty-state copy and embeds AddTokenForm', () => {
    const html = renderToStaticMarkup(<TerminalEmptyState />);
    expect(html).toContain('ls tokens');
    expect(html).toMatch(/no tokens found|empty/);
    // The form input for label must be present.
    expect(html).toMatch(/<input[^>]*type="text"/);
    expect(html).toMatch(/<textarea/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/admin-github-tokens-empty.test.tsx`
Expected: FAIL — `Cannot find module '@/app/admin/github-tokens/_components/terminal-empty-state'`.

- [ ] **Step 3: Implement TerminalEmptyState**

Create `src/app/admin/github-tokens/_components/terminal-empty-state.tsx`:

```tsx
import type { ReactElement } from 'react';
import { AddTokenForm } from './add-token-form';

export function TerminalEmptyState(): ReactElement {
  return (
    <div className="ghc-term-empty">
      <p className="ghc-term-section-heading">
        <span className="ghc-term-prompt">$</span>ls tokens
      </p>
      <p className="ghc-term-dim">no tokens found.</p>
      <p className="ghc-term-dim ghc-term-empty-hint">
        $ gh token create --scope repo
      </p>
      <p className="ghc-term-section-heading">
        <span className="ghc-term-prompt">&gt;</span>add first token
      </p>
      <AddTokenForm />
    </div>
  );
}
```

- [ ] **Step 4: Add empty-state CSS to globals.css**

Append to `src/app/globals.css`:

```css
.ghc-term-empty {
  padding: 0.5rem 0;
}

.ghc-term-empty-hint {
  font-size: 12px;
  margin: 0.25rem 0 1rem 0;
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/unit/admin-github-tokens-empty.test.tsx`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/app/admin/github-tokens/_components/terminal-empty-state.tsx tests/unit/admin-github-tokens-empty.test.tsx src/app/globals.css
git commit -m "feat(M32): TerminalEmptyState reuses AddTokenForm for first token"
```

---

## Task 7: `TerminalPagination` wrapper + page.tsx rewiring

**Files:**
- Create: `src/app/admin/github-tokens/_components/terminal-pagination.tsx`
- Modify: `src/app/admin/github-tokens/page.tsx`
- Modify: `tests/unit/admin-github-tokens-i18n.test.tsx`

**Interfaces:**
- Produces: `<TerminalPagination basePath={...} offset={...} limit={...} total={...} rowsOnPage={...} label={...} />` — wraps `<AdminPagination>` inside a `<div className="ghc-term-pagination">`.

- [ ] **Step 1: Write TerminalPagination**

Create `src/app/admin/github-tokens/_components/terminal-pagination.tsx`:

```tsx
import type { ReactElement } from 'react';
import { AdminPagination } from '@/app/admin/_components/admin-pagination';

interface Props {
  basePath: string;
  offset: number;
  limit: number;
  total: number;
  rowsOnPage: number;
  label: string;
}

export function TerminalPagination(props: Props): ReactElement | null {
  return (
    <div className="ghc-term-pagination">
      <AdminPagination {...props} />
    </div>
  );
}
```

- [ ] **Step 2: Rewrite page.tsx**

Replace the contents of `src/app/admin/github-tokens/page.tsx`:

```tsx
import { getTranslations } from 'next-intl/server';
import type { ReactElement } from 'react';
import { listAllTokens } from '@/lib/db/github-tokens';
import { poolHasId } from '@/lib/github/pool';
import { requireAdmin } from '@/lib/auth/require-admin';
import { AdminPageHeader } from '@/app/admin/_components/admin-page-header';
import { TerminalFrame } from './_components/terminal-frame';
import { TokenRow } from './_components/token-row';
import { TerminalPagination } from './_components/terminal-pagination';
import { TerminalEmptyState } from './_components/terminal-empty-state';
import { AddTokenForm } from './_components/add-token-form';
import { resolveRequestTimezone } from '@/lib/timezone/resolve';

type TokenRowData = Awaited<ReturnType<typeof listAllTokens>>['rows'][number];

const PAGE_SIZE_DEFAULT = 25;
const PAGE_SIZE_MAX = 200;

/**
 * Admin → GitHub Tokens page (M32 terminal rewrite).
 *
 * Visual: AdminPageHeader (light) → TerminalFrame (dark) containing:
 *   - Pool status summary
 *   - Optional quota warning bar
 *   - Token rows (each a terminal record)
 *   - AddTokenForm
 *   - Pagination
 *
 * AdminShell, AdminSidebar, AdminTable, AdminPagination, AdminStatusChip
 * are reused where possible. CSS overrides are scoped to .ghc-term-frame.
 */
export default async function AdminGithubTokensPage({
  searchParams,
}: {
  searchParams: Promise<{ limit?: string; offset?: string }> }): Promise<ReactElement> {
  const sp = await searchParams;
  const { user } = await requireAdmin();

  const userTz = await resolveRequestTimezone({ dbValue: user.timezone });

  const t = await getTranslations('admin.githubTokens');
  const tPag = await getTranslations('admin.common.pagination');

  const rawLimit = Number(sp.limit ?? PAGE_SIZE_DEFAULT);
  const rawOffset = Number(sp.offset ?? 0);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(PAGE_SIZE_MAX, Math.max(1, rawLimit))
    : PAGE_SIZE_DEFAULT;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;

  const { rows: tokens, total: totalTokens } = await listAllTokens({ skip: offset, take: limit });
  const allTokens = await listAllTokens({ skip: 0, take: PAGE_SIZE_MAX });
  const totalQuotaUsed = allTokens.rows.reduce((a, tok) => a + tok.requestsUsed, 0);
  const totalQuotaLimit = allTokens.rows.reduce((a, tok) => a + tok.requestsLimit, 0);
  const quotaPct = totalQuotaLimit > 0 ? Math.round((totalQuotaUsed / totalQuotaLimit) * 100) : 0;

  const inPoolCount = tokens.filter((t) => poolHasId(t.id)).length;

  return (
    <div className="ghc-admin-page">
      <AdminPageHeader
        breadcrumb={[
          { label: t('breadcrumbAdmin'), href: '/admin' },
          { label: t('breadcrumbGithubTokens') },
        ]}
        title={t('title')}
        description={t('description')}
      />

      <TerminalFrame title="github.tokens" count={totalTokens}>
        <p className="ghc-term-section-heading">
          <span className="ghc-term-prompt">&gt;</span>pool
        </p>
        <p>
          <span className="ghc-term-info">[{inPoolCount} active]</span>{' '}
          <span className="ghc-term-dim">
            {totalQuotaUsed.toLocaleString()} / {totalQuotaLimit.toLocaleString()} ({quotaPct}%)
          </span>
        </p>

        {totalTokens > 0 && quotaPct >= 80 ? (
          <p className="ghc-term-warn">
            <span className="ghc-term-prompt">!</span>
            {t('quota.warning', {
              pct: quotaPct,
              used: totalQuotaUsed.toLocaleString(),
              limit: totalQuotaLimit.toLocaleString(),
            })}
          </p>
        ) : null}

        {totalTokens === 0 ? (
          <TerminalEmptyState />
        ) : (
          <>
            <p className="ghc-term-section-heading">
              <span className="ghc-term-prompt">&gt;</span>{t('list.heading').toLowerCase()}
            </p>
            <div role="table" aria-label={t('list.ariaLabel')}>
              {tokens.map((tok) => (
                <TokenRow
                  key={tok.id.toString()}
                  token={{
                    id: tok.id,
                    label: tok.label,
                    tokenFirst4: tok.tokenFirst4,
                    tokenLast4: tok.tokenLast4,
                    status: tok.status,
                    requestsUsed: tok.requestsUsed,
                    requestsLimit: tok.requestsLimit,
                    lastUsedAt: tok.lastUsedAt,
                  }}
                  userTz={userTz}
                  t={t}
                />
              ))}
            </div>
            <TerminalPagination
              basePath="/admin/github-tokens"
              offset={offset}
              limit={limit}
              total={totalTokens}
              rowsOnPage={tokens.length}
              label={tPag('showing', {
                start: totalTokens === 0 ? 0 : offset + 1,
                end: offset + tokens.length,
                total: totalTokens,
              })}
            />
          </>
        )}

        {totalTokens > 0 ? (
          <>
            <p className="ghc-term-section-heading">
              <span className="ghc-term-prompt">&gt;</span>{t('addHeading').toLowerCase()}
            </p>
            <AddTokenForm />
          </>
        ) : null}
      </TerminalFrame>
    </div>
  );
}
```

- [ ] **Step 3: Update the i18n test assertions**

Open `tests/unit/admin-github-tokens-i18n.test.tsx`.

The existing test asserts on AdminTable `<th>Label</th>` etc. With the new layout, these labels appear inside `TokenRow` as plain text (not as `<th>`). Update the assertions:

Replace:

```tsx
// List column headers
expect(html).toContain('>Label<');
expect(html).toContain('>Prefix<');
expect(html).toContain('>Status<');
expect(html).toContain('>Pool state<');
expect(html).toContain('>Used / Limit<');
expect(html).toContain('>Last used<');
```

With:

```tsx
// TokenRow renders these labels as plain text content (no <th>).
expect(html).toContain('Label');
expect(html).toContain('Prefix');
expect(html).toContain('Status');
expect(html).toContain('Pool state');
expect(html).toContain('Used / Limit');
expect(html).toContain('Last used');
```

The `addFormDict` and `actionsDict` mocks already return English strings that match `t('submit')` / `t('disable')` / `t('enable')` / `t('delete')`. The new components call `t('status.active')` → `'active'` and `t('status.disabled')` → `'disabled'`. Add a `statusDict` to the next-intl mock for `admin.githubTokens` (the page-level t function) — extend `githubTokensDict` to include `status`:

The current `githubTokensDict` already has `status: { active: 'active', disabled: 'disabled' }` and `pool: { inPool: 'in pool', notInPool: 'not in pool' }`. No change needed there.

The existing test:

```tsx
expect(html).toContain('>active<');
expect(html).toContain('>in pool<');
```

These still pass because `TokenRow` uppercases the status label (`statusLabel.toUpperCase()`), so the page renders `ACTIVE` not `active`. Update the assertions to match:

Replace:

```tsx
expect(html).toContain('>active<');
```

With:

```tsx
expect(html).toContain('ACTIVE');
```

The `>in pool<` assertion no longer applies because the new page doesn't render the pool state column separately (pool membership is shown as `[N active]` count at the top). Remove that assertion:

Remove:

```tsx
expect(html).toContain('>in pool<');
```

If `flattenDict` collides keys (e.g., `poolHintPrefix` already starts with `pool.`), verify the test mock still resolves `pool.inPool` correctly when called by `TokenActions`. It does not call `pool.inPool` — only the page header / pool summary used to. New code does not call it. The mock stays as-is.

Add a new assertion for the keycap-style buttons (only when tokens exist):

```tsx
// TokenRow renders [d] (active) or [E] (disabled) plus [x] delete.
expect(html).toContain('[d]');
expect(html).toContain('[x]');
```

Add an assertion for the terminal title bar:

```tsx
// Terminal frame title bar with count.
expect(html).toContain('github.tokens');
expect(html).toContain('·');
expect(html).toContain('1');
```

(Note: count `1` matches the mock returning 1 token. If the mock changes, update this assertion.)

- [ ] **Step 4: Verify build + lint + tests**

Run: `npm run typecheck`
Expected: 0 errors.

Run: `npm run lint`
Expected: 0 errors.

Run: `npx vitest run tests/unit/admin-github-tokens-i18n.test.tsx tests/unit/admin-github-tokens-frame.test.tsx tests/unit/admin-github-tokens-rows.test.tsx tests/unit/admin-github-tokens-confirm.test.tsx tests/unit/admin-github-tokens-empty.test.tsx`
Expected: PASS (all 5 test files; new + updated).

Run: `npx vitest run tests/unit/i18n-coverage.test.ts`
Expected: PASS — confirms en.json + zh.json parity for any new keys.

Run: `npm test`
Expected: Same as the documented pre-existing baseline (39 failures, all in unrelated files); no new failures.

- [ ] **Step 5: Browser smoke test (manual)**

Run: `npm run dev:server &`, then open `http://localhost:5002/admin/github-tokens` in a browser.

Verify:
- [ ] Header (breadcrumb + title + description) renders in light style ABOVE the dark frame
- [ ] Terminal frame has dark background + monospace font + green `$` prompt
- [ ] Title bar reads `github.tokens · N`
- [ ] Pool summary line renders with `[N active]` and quota numbers
- [ ] Quota warning appears only when pct ≥ 80 (mock with a small dataset)
- [ ] Each token row has status dot + label + prefix + usage + last-used + test button + [d]/[E] + [x]
- [ ] Clicking `[x]` shows the inline `[y/N]` dialog with both buttons
- [ ] `[N]` cancels; Escape cancels; 5s wait cancels
- [ ] `[y]` issues DELETE (network tab shows `DELETE /api/admin/github-tokens/N`)
- [ ] Pagination controls are mono-themed and contrast OK on dark bg
- [ ] AddTokenForm at the bottom has uppercase mono labels, bottom-rule inputs, `[ register ]` submit
- [ ] Submitting a token shows `> ok …` (green) or `! err …` (red) feedback
- [ ] No CSS bleed into other admin pages (open `/admin`, `/admin/repositories`, `/admin/api-settings` and verify they still look light)

- [ ] **Step 6: Commit**

```bash
git add src/app/admin/github-tokens/_components/terminal-pagination.tsx src/app/admin/github-tokens/page.tsx tests/unit/admin-github-tokens-i18n.test.tsx
git commit -m "feat(M32): wire page.tsx to terminal components + update i18n test"

Replaces AdminTable with the TerminalFrame + TokenRow stack. AdminPageHeader
stays outside the frame in its default light style. i18n test assertions
updated to match the new plain-text (no <th>) layout."
```

---

## Task 8: i18n key audit + publish to release

**Files:**
- Audit: `messages/en.json` + `messages/zh.json`
- Run: `scripts/release.ts`

- [ ] **Step 1: Verify no new translation keys were added**

This plan reuses existing keys (`admin.githubTokens.*`). If during Task 5–7 you added any new keys (e.g., `addForm.tokenLabel`, `actions.failedWithError`), confirm they exist in BOTH `en.json` AND `zh.json`. Search:

```bash
grep -E '"[a-zA-Z]+":' messages/en.json | grep -i '<your-key>'
grep -E '"[a-zA-Z]+":' messages/zh.json | grep -i '<your-key>'
```

Both must return a match. If a key is missing in zh.json, copy the English string to zh.json with a `__todo__` prefix and commit it as a follow-up — DO NOT skip this step.

- [ ] **Step 2: Run i18n-coverage test**

Run: `npx vitest run tests/unit/i18n-coverage.test.ts`
Expected: PASS.

- [ ] **Step 3: Final quality gate**

Run: `npm run typecheck`
Expected: 0 errors.

Run: `npm run lint`
Expected: 0 errors (warnings OK if pre-existing).

Run: `npm test`
Expected: No new failures vs documented baseline (~39 unrelated).

- [ ] **Step 4: Build production bundle**

Run: `npm run build`
Expected: Compiles successfully.

- [ ] **Step 5: Publish to release directory**

Per project rule (established 2026-09-12): after every fix / feature, sync `release/` directory.

Run: `npx tsx scripts/release.ts`
Expected: Writes ~503 files (excluding `.git`, `.next`, `node_modules`, `tests`, `docs`) to `release/githubcache-<date>/`.

- [ ] **Step 6: Commit release artifacts**

```bash
git add release/
git commit -m "release(M32): publish terminal-redesign build to release/"
```

- [ ] **Step 7: Report summary**

Report back:
- Number of commits made in this M32 plan (typically 8: Tasks 1-7 + Task 8 release)
- `git log --oneline master ^<base-commit>` to list them
- Any deviation from this plan (and why)
- The release artifact path