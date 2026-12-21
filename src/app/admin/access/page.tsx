import type { ReactElement } from 'react';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { validateSession } from '@/lib/auth/session';
import { isAdminPanelAllowed } from '@/lib/auth/require-admin';
import { resolveRequestTimezone } from '@/lib/timezone/resolve';
import { AdminPageHeader } from '@/app/admin/_components/admin-page-header';
import {
  accessSummary,
  accessSourcesByIp,
  accessSourcesByChannel,
  topAccessIps,
  accessEndpointBreakdown,
  topAccessRepos,
  accessTrend,
  recentAccessLogs,
  toSourceSlices,
} from '@/lib/reports/access';
import { AccessKpis } from './_components/access-kpis';
import { AccessSourcePieChart } from './_components/access-source-pie';
import { AccessTrendChart } from './_components/access-trend-chart';
import { AccessWindowSwitcher } from './_components/access-window-switcher';
import {
  TopAccessIpsTable,
  AccessEndpointsTable,
  TopAccessReposTable,
} from './_components/access-tables';
import { AccessLogsTable } from './_components/access-logs-table';

const PAGE_SIZE_DEFAULT = 50;
const PAGE_SIZE_MAX = 200;

type WindowId = '24h' | '7d' | '30d';

function parseWindow(raw: string | undefined): WindowId {
  return raw === '7d' || raw === '30d' ? raw : '24h';
}

function windowRange(w: WindowId, now: Date): { from: Date; to: Date; bucketMs: number } {
  if (w === '30d') {
    return {
      from: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
      to: now,
      bucketMs: 24 * 60 * 60 * 1000,
    };
  }
  if (w === '7d') {
    return {
      from: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
      to: now,
      bucketMs: 6 * 60 * 60 * 1000,
    };
  }
  return {
    from: new Date(now.getTime() - 24 * 60 * 60 * 1000),
    to: now,
    bucketMs: 60 * 60 * 1000,
  };
}

/**
 * Admin → Access overview.
 *
 * Surfaces per-source-IP access share (pie), per-endpoint source share
 * (pie), hit/miss distribution and trend, plus top source IPs, endpoints,
 * submitted repositories and a paginated access log.
 */
export default async function AdminAccessPage({
  searchParams,
}: {
  searchParams: Promise<{ window?: string; limit?: string; offset?: string }>;
}): Promise<ReactElement> {
  const sp = await searchParams;
  const t = await getTranslations('admin.access');

  const cookieStore = await cookies();
  const cookieMap = Object.fromEntries(cookieStore.getAll().map((c) => [c.name, c.value]));
  const user = await validateSession({
    headers: new Headers(),
    cookies: {
      get: (name: string) => {
        const value = cookieMap[name];
        return value !== undefined ? { value } : undefined;
      },
    },
  });
  if (!user) {
    redirect('/login');
  }
  if (!isAdminPanelAllowed(user)) {
    redirect('/account');
  }
  const tz = await resolveRequestTimezone({ dbValue: user.timezone });

  const windowId = parseWindow(sp.window);
  const now = new Date();
  const { from, to, bucketMs } = windowRange(windowId, now);

  // `?limit=abc` / `?offset=abc` parse to NaN, and Prisma rejects NaN
  // skip/take with PrismaClientValidationError (HTTP 500). Fall back to the
  // defaults instead of crashing the page.
  const rawLimit = Number(sp.limit ?? PAGE_SIZE_DEFAULT);
  const rawOffset = Number(sp.offset ?? 0);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(PAGE_SIZE_MAX, Math.max(1, rawLimit))
    : PAGE_SIZE_DEFAULT;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;

  const [
    summary,
    ipSources,
    channelSources,
    topIps,
    endpoints,
    repos,
    trend,
    logs,
  ] = await Promise.all([
    accessSummary(from, to),
    accessSourcesByIp(from, to, 8),
    accessSourcesByChannel(from, to, 8),
    topAccessIps(from, to, 10),
    accessEndpointBreakdown(from, to),
    topAccessRepos(from, to, 10),
    accessTrend(from, to, bucketMs),
    recentAccessLogs({ skip: offset, take: limit }, { from, to }),
  ]);

  const ipSlices = toSourceSlices(ipSources, summary.total, 7);
  const channelSlices = toSourceSlices(channelSources, summary.total, 7);
  const hitMissSlices: Array<{ label: string; count: number }> = [
    { label: t('charts.hits'), count: summary.hits },
    { label: t('charts.misses'), count: summary.total - summary.hits },
  ].filter((s) => s.count > 0);

  return (
    <div className="ghc-admin-page">
      <AdminPageHeader
        breadcrumb={[
          { label: t('breadcrumb.admin'), href: '/admin' },
          { label: t('breadcrumb.access') },
        ]}
        title={t('title')}
        description={t('description')}
      />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <AccessWindowSwitcher current={windowId} />
      </div>

      <AccessKpis summary={summary} />

      <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <AccessSourcePieChart
          title={t('charts.sourceIp')}
          data={ipSlices}
          emptyText={t('charts.empty')}
        />
        <AccessSourcePieChart
          title={t('charts.sourceChannel')}
          data={channelSlices}
          emptyText={t('charts.empty')}
        />
        <AccessSourcePieChart
          title={t('charts.hitMiss')}
          data={hitMissSlices}
          emptyText={t('charts.empty')}
        />
      </div>

      <div className="mt-6">
        <AccessTrendChart data={trend} tz={tz} bucketMs={bucketMs} />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <TopAccessIpsTable rows={topIps} tz={tz} />
        <AccessEndpointsTable rows={endpoints} />
        <TopAccessReposTable rows={repos} tz={tz} />
      </div>

      <div className="mt-6">
        <AccessLogsTable
          rows={logs.rows}
          total={logs.total}
          limit={limit}
          offset={offset}
          tz={tz}
          extraSearch={{ window: windowId }}
        />
      </div>
    </div>
  );
}
