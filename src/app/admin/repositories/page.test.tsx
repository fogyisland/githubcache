import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

/**
 * M36.x — `/admin/repositories` page must show a "总节点数 / Total nodes"
 * summary KPI above the table, so operators can see the cache size at a
 * glance without paginating through rows. The KPI is fed by `total` from
 * `listRepositories({ skip, take })` — same number that drives the
 * pagination footer, so it's always consistent.
 *
 * The page is a server component. We mock the page's async sub-components
 * (AdminPageHeader, AdminTable, AdminPagination) so renderToStaticMarkup
 * sees a fully synchronous tree. Only the page itself + the KPI block
 * are rendered for real, because the KPI block is what we want to test.
 */

// -------- Stub children (server async components → sync JSX) --------

vi.mock('@/app/admin/_components/admin-page-header', () => ({
  AdminPageHeader: ({ title, description }: { title: string; description?: string }) =>
    createElement(
      'header',
      { 'data-testid': 'page-header-stub' },
      createElement('h1', null, title),
      description ? createElement('p', null, description) : null,
    ),
}));

vi.mock('@/app/admin/_components/admin-table', () => ({
  AdminTable: ({
    rows,
    columns,
  }: {
    rows: Array<Record<string, unknown>>;
    columns: Array<{ key: string; header: string; render?: (r: Record<string, unknown>) => React.ReactNode }>;
  }) =>
    createElement(
      'table',
      {
        'data-testid': 'table-stub',
        'data-row-count': String(rows.length),
        'data-column-headers': columns.map((c) => c.header).join('|'),
      },
      ...rows.flatMap((row, rowIdx) =>
        createElement(
          'tbody',
          { key: `tbody-${rowIdx}` },
          createElement(
            'tr',
            { key: `row-${rowIdx}`, 'data-row-index': String(rowIdx) },
            ...columns.map((col) =>
              createElement(
                'td',
                { key: `cell-${rowIdx}-${col.key}`, 'data-col': col.key },
                col.render ? col.render(row) : null,
              ),
            ),
          ),
        ),
      ),
    ),
}));

vi.mock('@/app/admin/_components/admin-pagination', () => ({
  AdminPagination: ({ total }: { total: number }) =>
    createElement(
      'nav',
      { 'data-testid': 'pagination-stub', 'data-total': String(total) },
      `pagination: ${total}`,
    ),
}));

vi.mock('@/app/admin/_components/admin-status-chip', () => ({
  AdminStatusChip: ({ children }: { children: React.ReactNode }) =>
    createElement('span', { 'data-testid': 'status-chip-stub' }, children),
}));

// -------- i18n stub --------

const dict = {
  'admin.shell.breadcrumbAria': 'Breadcrumb',
  'admin.repositories.title': 'Imported nodes',
  'admin.repositories.description': 'desc',
  'admin.repositories.auditNote': 'note',
  'admin.repositories.breadcrumbAdmin': 'Admin',
  'admin.repositories.breadcrumbRepositories': 'Imported nodes',
  'admin.repositories.summary.totalLabel': 'Total nodes',
  'admin.repositories.summary.totalHint':
    '{count, plural, =0 {No nodes cached yet} one {# total row in cache} other {# total rows in cache}}',
  'admin.repositories.summary.ingested24hLabel': 'Ingested (24h)',
  'admin.repositories.summary.ingested24hHint':
    '{count, plural, =0 {No new repos ingested in the last 24h} one {# new repo in the last 24h} other {# new repos in the last 24h}}',
  'admin.repositories.summary.updated24hLabel': 'Updated (24h)',
  'admin.repositories.summary.updated24hHint':
    '{count, plural, =0 {No successful refreshes in the last 24h} one {# successful refresh in the last 24h} other {# successful refreshes in the last 24h}}',
  'admin.repositories.summary.failed24hLabel': 'Failed (24h)',
  'admin.repositories.summary.failed24hHint':
    '{count, plural, =0 {No failed lookups in the last 24h} one {# failed lookup in the last 24h} other {# failed lookups in the last 24h}}',
  'admin.repositories.list.ariaLabel': 'aria',
  'admin.repositories.list.never': 'never',
  'admin.repositories.list.dash': '-',
  'admin.repositories.list.empty.title': 'empty',
  'admin.repositories.list.empty.description': 'empty desc',
  'admin.repositories.list.column.owner': 'Owner',
  'admin.repositories.list.column.name': 'Name',
  'admin.repositories.list.column.status': 'Status',
  'admin.repositories.list.column.lastFetched': 'Last fetched',
  'admin.repositories.list.column.nextRefresh': 'Next refresh',
  'admin.repositories.list.column.error': 'Error',
  'admin.repositories.status.ok': 'ok',
  'admin.common.pagination.showing': '{start}-{end} / {total}',
};

function lookup(ns: string, key: string): string {
  const full = `${ns}.${key}`;
  return dict[full as keyof typeof dict] ?? key;
}

vi.mock('next-intl/server', () => ({
  getTranslations: async (ns: string) => (key: string) => lookup(ns, key),
}));

vi.mock('@/lib/timezone/resolve', () => ({
  resolveRequestTimezone: async () => 'UTC',
}));

// -------- Data stub --------

let mockTotal = 445;

vi.mock('@/lib/db/repositories', async () => {
  // Use importOriginal so `computeNextRefreshAt` keeps running real
  // (pure-function logic) — the only DB-touching exports we override.
  const actual = await vi.importActual<typeof import('@/lib/db/repositories')>(
    '@/lib/db/repositories'
  );
  return {
    ...actual,
    listRepositories: vi.fn(async () => ({
      rows: [
        {
          id: 1n,
          owner: 'facebook',
          name: 'react',
          fetchStatus: 'ok' as const,
          fetchError: null,
          lastFetchedAt: new Date('2026-09-17T12:00:00Z'),
          coreFetchedAt: new Date('2026-09-17T12:00:00Z'),
          releasesFetchedAt: new Date('2026-09-17T12:00:00Z'),
          branchesFetchedAt: new Date('2026-09-17T12:00:00Z'),
          createdAt: new Date('2026-09-17T12:00:00Z'),
          updatedAt: new Date('2026-09-17T12:00:00Z'),
          stars: 230000,
          forks: 47000,
          language: 'JavaScript',
        },
      ],
      get total() {
        return mockTotal;
      },
    })),
    getRepositoriesSummary: vi.fn(async () => ({
      total: mockTotal,
      ingestedLast24h: 12,
      updatedLast24h: 445,
      failedLast24h: 23,
      windowHours: 24,
    })),
  };
});

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) =>
    createElement('a', { href, ...rest }, children),
}));

import AdminRepositoriesPage from '@/app/admin/repositories/page';
import { AdminKpiCard } from '@/app/admin/_components/admin-kpi-card';

describe('admin /admin/repositories page summary KPI', () => {
  it('renders a Total nodes summary block above the table', async () => {
    mockTotal = 445;
    const searchParams = Promise.resolve({});
    const html = renderToStaticMarkup(
      await AdminRepositoriesPage({ searchParams })
    );

    // 1. The summary KPI block exists.
    expect(html).toContain('data-testid="repositories-summary"');

    // 2. The label is rendered.
    expect(html).toContain('Total nodes');

    // 3. The total count (445) is rendered as a formatted number.
    // toLocaleString(445) on a Node server-side render defaults to en-US → "445".
    expect(html).toContain('445');

    // 4. The summary block is positioned ABOVE the table.
    const summaryIdx = html.indexOf('repositories-summary');
    const tableIdx = html.indexOf('table-stub');
    expect(summaryIdx).toBeGreaterThan(-1);
    expect(tableIdx).toBeGreaterThan(summaryIdx);
  });

  it('formats the total using locale grouping (commas) for >999 counts', async () => {
    mockTotal = 12345;
    const searchParams = Promise.resolve({});
    const html = renderToStaticMarkup(
      await AdminRepositoriesPage({ searchParams })
    );

    expect(html).toContain('12,345');
  });

  it('renders zero cleanly when no repos cached', async () => {
    mockTotal = 0;
    const searchParams = Promise.resolve({});
    const html = renderToStaticMarkup(
      await AdminRepositoriesPage({ searchParams })
    );

    // "Total nodes" label is always shown — only the count changes.
    expect(html).toContain('Total nodes');
    // toLocaleString(0) → "0"
    expect(html).toMatch(/<div[^>]*tone-default[^>]*>0<\/div>/);
  });

  it('AdminKpiCard unit: formats numbers with locale grouping', () => {
    const html = renderToStaticMarkup(
      createElement(AdminKpiCard, { label: 'X', value: 9999 })
    );
    expect(html).toContain('9,999');
  });

  it('table headers include the Next refresh column', async () => {
    mockTotal = 1;
    const searchParams = Promise.resolve({});
    const html = renderToStaticMarkup(
      await AdminRepositoriesPage({ searchParams })
    );
    expect(html).toContain('Next refresh');
  });

  it('renders timestamps with date+time (not date only) for last fetched and next refresh', async () => {
    mockTotal = 1;
    const searchParams = Promise.resolve({});
    const html = renderToStaticMarkup(
      await AdminRepositoriesPage({ searchParams })
    );
    // The seeded row's lastFetchedAt is 2026-09-17T12:00:00Z.
    // formatDateTime renders 'YYYY-MM-DD HH:MM:SS' so we should see '2026-09-17 12:00:00'.
    // nextRefreshAt for the same row with default cadences =
    // 2026-09-17T12:00:00Z + 24h (releases) = 2026-09-18T12:00:00Z → 2026-09-18 12:00:00.
    expect(html).toContain('2026-09-17 12:00:00');
    expect(html).toContain('2026-09-18 12:00:00');
  });

  it('renders all 4 KPIs (total / 24h ingested / 24h updated / 24h failed)', async () => {
    mockTotal = 445;
    const searchParams = Promise.resolve({});
    const html = renderToStaticMarkup(
      await AdminRepositoriesPage({ searchParams })
    );

    // All four KPI labels from the dict must appear in the summary block.
    const summaryIdx = html.indexOf('repositories-summary');
    const tableIdx = html.indexOf('table-stub');
    expect(summaryIdx).toBeGreaterThan(-1);
    expect(tableIdx).toBeGreaterThan(summaryIdx);

    // Pull only the slice BEFORE the table so a future change that
    // renders "Failed" inside the table doesn't accidentally satisfy
    // the assertion.
    const summarySlice = html.slice(summaryIdx, tableIdx);

    expect(summarySlice).toContain('Total nodes');
    expect(summarySlice).toContain('Ingested (24h)');
    expect(summarySlice).toContain('Updated (24h)');
    expect(summarySlice).toContain('Failed (24h)');

    // Mock summary: total=445, ingestedLast24h=12, updatedLast24h=445, failedLast24h=23
    expect(summarySlice).toContain('445');
    expect(summarySlice).toContain('12');
    expect(summarySlice).toContain('23');

    // failedLast24h=23 > 0 → must render with tone-negative class.
    expect(summarySlice).toMatch(/tone-negative[^>]*>23</);
  });
});
