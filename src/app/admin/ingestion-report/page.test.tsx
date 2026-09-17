import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

function flattenDict(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix === '' ? k : `${prefix}.${k}`;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flattenDict(v as Record<string, unknown>, path));
    } else {
      out[path] = String(v);
    }
  }
  return out;
}

const ingestionReportDict = flattenDict({
  title: 'Ingestion report',
  description: 'Scheduler health, GitHub upstream status, and failed jobs over time.',
  breadcrumb: { admin: 'Admin', page: 'Ingestion report' },
  window: { '24h': 'Last 24 hours', '7d': 'Last 7 days' },
  kpi: {
    jobsDone: 'Jobs completed',
    jobsFailed: 'Jobs failed',
    queries5xx: 'Our 5xx',
    github5xx: 'GitHub 5xx',
  },
  charts: {
    successFailure: 'Success vs failure trend',
    failureCauses: 'Top failure causes',
    githubStatus: 'GitHub upstream status',
    facetPull: 'Per-facet pull volume',
    empty: 'No data in this window.',
  },
  failedJobs: {
    heading: 'Failed jobs',
    empty: 'No failed jobs in this window.',
    table: {
      owner: 'Owner',
      name: 'Name',
      attempts: 'Attempts',
      lastError: 'Last error',
      updatedAt: 'Updated',
    },
  },
});

const adminShellDict = flattenDict({
  breadcrumbAria: 'Breadcrumb',
});

function lookup(ns: string, key: string): string {
  const dicts: Record<string, Record<string, string>> = {
    'admin.ingestion-report': ingestionReportDict,
    'admin.ingestion-report.kpi': ingestionReportDict,
    'admin.ingestion-report.charts': ingestionReportDict,
    'admin.ingestion-report.failedJobs.table': ingestionReportDict,
    'admin.shell': adminShellDict,
  };
  const v = dicts[ns]?.[key];
  if (v !== undefined) return v;
  return key;
}

vi.mock('next-intl/server', () => ({
  getTranslations: async (ns: string) => (key: string) => lookup(ns, key),
}));

vi.mock('next/headers', () => ({
  cookies: () => ({ getAll: () => [] }),
  headers: () => ({ get: () => null }),
}));

vi.mock('@/lib/auth/require-admin', () => ({
  requireAdmin: async () => ({
    user: {
      id: 1n,
      email: 'admin@test.com',
      role: 'admin',
      status: 0,
      timezone: 'UTC',
    },
    pathname: '/admin/ingestion-report',
  }),
}));

vi.mock('@/lib/timezone/resolve', () => ({
  resolveRequestTimezone: async () => 'UTC',
}));

vi.mock('@/lib/reports/ingestion-report', () => ({
  ingestionKpis: async () => ({
    jobsDone: 100,
    jobsFailed: 5,
    queries5xx: 0,
    github5xx: 0,
    jobsDoneDelta: 10,
    jobsFailedDelta: -1,
    queries5xxDelta: 0,
    github5xxDelta: 0,
  }),
  successFailureTrend: async () => [
    { bucketStart: new Date('2026-09-16T00:00:00Z'), succeeded: 50, failed: 2 },
    { bucketStart: new Date('2026-09-17T00:00:00Z'), succeeded: 50, failed: 3 },
  ],
  failureCausesByKind: async () => [
    { errorKind: 'prisma_write', count: 3 },
    { errorKind: 'github_timeout', count: 2 },
  ],
  githubStatusTrend: async () => [
    { bucketStart: new Date('2026-09-16T00:00:00Z'), status2xx: 80, status304: 5, status4xx: 2, status5xx: 0 },
    { bucketStart: new Date('2026-09-17T00:00:00Z'), status2xx: 90, status304: 7, status4xx: 1, status5xx: 0 },
  ],
  facetPullTrend: async () => [
    { bucketStart: new Date('2026-09-16T00:00:00Z'), core: 40, releases: 20, branches: 20 },
    { bucketStart: new Date('2026-09-17T00:00:00Z'), core: 50, releases: 25, branches: 25 },
  ],
  failedJobsList: async () => ({
    rows: [
      {
        id: 1n,
        owner: 'o',
        name: 'n',
        lastError: 'boom',
        attempts: 3,
        updatedAt: new Date('2026-09-17T12:00:00Z'),
      },
    ],
    total: 1,
  }),
}));

vi.mock('@/app/admin/_components/admin-page-header', () => ({
  AdminPageHeader: ({ title, description }: { title: string; description?: string }) =>
    createElement(
      'div',
      { 'data-testid': 'page-header-stub' },
      createElement('h1', null, title),
      description ? createElement('p', null, description) : null,
    ),
}));

// Mock async server sub-components — renderToStaticMarkup can't handle real async components.
vi.mock('@/app/admin/ingestion-report/_components/kpi-cards', () => ({
  KpiCards: ({ kpis }: {
    kpis: {
      jobsDone: number; jobsFailed: number; queries5xx: number; github5xx: number;
      jobsDoneDelta: number; jobsFailedDelta: number; queries5xxDelta: number; github5xxDelta: number;
    };
  }) =>
    createElement(
      'div',
      { 'data-testid': 'kpi-cards-stub' },
      createElement('span', { 'data-field': 'jobsDone' }, String(kpis.jobsDone)),
      createElement('span', { 'data-field': 'jobsFailed' }, String(kpis.jobsFailed)),
      createElement('span', { 'data-field': 'queries5xx' }, String(kpis.queries5xx)),
      createElement('span', { 'data-field': 'github5xx' }, String(kpis.github5xx)),
    ),
}));

vi.mock('@/app/admin/ingestion-report/_components/success-failure-chart', () => ({
  SuccessFailureChart: ({ data }: { data: Array<{ succeeded: number; failed: number }> }) =>
    createElement(
      'div',
      { 'data-testid': 'success-failure-stub', 'data-bucket-count': String(data.length) },
    ),
}));

vi.mock('@/app/admin/ingestion-report/_components/failure-causes-chart', () => ({
  FailureCausesChart: ({ data }: { data: Array<{ errorKind: string; count: number }> }) =>
    createElement(
      'div',
      { 'data-testid': 'failure-causes-stub' },
      ...data.map((d) =>
        createElement(
          'span',
          { key: d.errorKind, 'data-kind': d.errorKind },
          String(d.count),
        ),
      ),
    ),
}));

vi.mock('@/app/admin/ingestion-report/_components/github-status-chart', () => ({
  GithubStatusChart: ({ data }: { data: Array<{ status2xx: number; status5xx: number }> }) =>
    createElement(
      'div',
      { 'data-testid': 'github-status-stub', 'data-bucket-count': String(data.length) },
    ),
}));

vi.mock('@/app/admin/ingestion-report/_components/facet-pull-chart', () => ({
  FacetPullChart: ({ data }: { data: Array<{ core: number }> }) =>
    createElement(
      'div',
      { 'data-testid': 'facet-pull-stub', 'data-bucket-count': String(data.length) },
    ),
}));

vi.mock('@/app/admin/ingestion-report/_components/failed-jobs-table', () => ({
  FailedJobsTable: ({ rows, total }: { rows: Array<{ owner: string; name: string }>; total: number }) =>
    createElement(
      'div',
      { 'data-testid': 'failed-jobs-stub', 'data-total': String(total) },
      ...rows.map((r) =>
        createElement(
          'span',
          { key: `${r.owner}/${r.name}`, 'data-row': `${r.owner}/${r.name}` },
          `${r.owner}/${r.name}`,
        ),
      ),
    ),
}));

import AdminIngestionReportPage from '@/app/admin/ingestion-report/page';

describe('AdminIngestionReportPage', () => {
  it('renders translated title and description on the page header', async () => {
    const html = renderToStaticMarkup(await AdminIngestionReportPage());
    expect(html).toContain('Ingestion report');
    expect(html).toContain(
      'Scheduler health, GitHub upstream status, and failed jobs over time.',
    );
  });

  it('passes real KPI values from the aggregation stub', async () => {
    const html = renderToStaticMarkup(await AdminIngestionReportPage());
    expect(html).toContain('data-field="jobsDone"');
    expect(html).toContain('data-field="jobsFailed"');
    expect(html).toContain('>100<');
    expect(html).toContain('>5<');
    expect(html).toContain('>0<');
  });

  it('renders 4 chart stubs and the failed-jobs table together', async () => {
    const html = renderToStaticMarkup(await AdminIngestionReportPage());
    expect(html).toContain('data-testid="success-failure-stub"');
    expect(html).toContain('data-testid="failure-causes-stub"');
    expect(html).toContain('data-testid="github-status-stub"');
    expect(html).toContain('data-testid="facet-pull-stub"');
    expect(html).toContain('data-testid="failed-jobs-stub"');
  });

  it('surfaces failure-cause rows in the bar-chart stub', async () => {
    const html = renderToStaticMarkup(await AdminIngestionReportPage());
    expect(html).toContain('data-kind="prisma_write"');
    expect(html).toContain('data-kind="github_timeout"');
    expect(html).toContain('>3<');
    expect(html).toContain('>2<');
  });

  it('surfaces failed-job rows in the table stub', async () => {
    const html = renderToStaticMarkup(await AdminIngestionReportPage());
    expect(html).toContain('data-row="o/n"');
    expect(html).toContain('data-total="1"');
  });
});
