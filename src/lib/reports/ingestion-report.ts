import { prisma } from '@/lib/db/client';
import { loadGithubRequestVolume } from '@/lib/admin/github-request-volume';

export interface Window { from: Date; to: Date; }
export interface BucketWindow extends Window { bucketMs: number; }

export interface IngestionKpis {
  jobsDone: number; jobsFailed: number; queries5xx: number; github5xx: number;
  jobsDoneDelta: number; jobsFailedDelta: number; queries5xxDelta: number; github5xxDelta: number;
}

export interface SuccessFailureBucket { bucketStart: Date; succeeded: number; failed: number; }
export interface FailureCauseRow { errorKind: string; count: number; }
export interface GithubStatusBucket { bucketStart: Date; status2xx: number; status304: number; status4xx: number; status5xx: number; }
export interface FacetPullBucket { bucketStart: Date; core: number; releases: number; branches: number; }
export interface FailedJobRow {
  id: bigint; owner: string; name: string;
  lastError: string | null; attempts: number; updatedAt: Date;
}
export interface FailedJobsResult { rows: FailedJobRow[]; total: number; }

/**
 * M35 — counts succeeded vs failed refresh jobs in the window plus
 * 5xx counts from request_log (our surface) and github_request_events
 * (upstream). Returns deltas against the equal-length window preceding
 * `from` so the UI can render +/- indicators.
 */
export async function ingestionKpis(window: Window): Promise<IngestionKpis> {
  const spanMs = window.to.getTime() - window.from.getTime();
  const prevFrom = new Date(window.from.getTime() - spanMs);
  const prevTo = window.from;

  const [cur, prev, q5xxCur, q5xxPrev, g5xxCur, g5xxPrev] = await Promise.all([
    prisma.refreshJob.groupBy({
      by: ['status'],
      where: { updatedAt: { gte: window.from, lt: window.to } },
      _count: true,
    }),
    prisma.refreshJob.groupBy({
      by: ['status'],
      where: { updatedAt: { gte: prevFrom, lt: prevTo } },
      _count: true,
    }),
    prisma.requestLog.count({
      where: { createdAt: { gte: window.from, lt: window.to }, statusCode: { gte: 500, lt: 600 } },
    }),
    prisma.requestLog.count({
      where: { createdAt: { gte: prevFrom, lt: prevTo }, statusCode: { gte: 500, lt: 600 } },
    }),
    prisma.githubRequestEvent.count({
      where: { occurredAt: { gte: window.from, lt: window.to }, statusCode: { gte: 500, lt: 600 } },
    }),
    prisma.githubRequestEvent.count({
      where: { occurredAt: { gte: prevFrom, lt: prevTo }, statusCode: { gte: 500, lt: 600 } },
    }),
  ]);

  const curSucceeded = cur.find(r => r.status === 'done')?._count ?? 0;
  const curFailed = cur.find(r => r.status === 'failed')?._count ?? 0;
  const prevSucceeded = prev.find(r => r.status === 'done')?._count ?? 0;
  const prevFailed = prev.find(r => r.status === 'failed')?._count ?? 0;

  return {
    jobsDone: curSucceeded,
    jobsFailed: curFailed,
    queries5xx: q5xxCur,
    github5xx: g5xxCur,
    jobsDoneDelta: curSucceeded - prevSucceeded,
    jobsFailedDelta: curFailed - prevFailed,
    queries5xxDelta: q5xxCur - q5xxPrev,
    github5xxDelta: g5xxCur - g5xxPrev,
  };
}

/**
 * M35 — bucket refresh_job status updates into hourly / daily / etc.
 * The caller passes `bucketMs` (60_000_000 for hourly, 86_400_000 for daily).
 * Uses UNIX_TIMESTAMP math so we can parameterize the bucket size — DATE_FORMAT
 * is too rigid for daily buckets at week+ scale.
 */
export async function successFailureTrend(window: BucketWindow): Promise<SuccessFailureBucket[]> {
  const bucketSec = Math.floor(window.bucketMs / 1000);
  const rows = await prisma.$queryRaw<Array<{ bucket: Date; status: string; count: bigint }>>`
    SELECT
      FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(updated_at) / ${bucketSec}) * ${bucketSec}) AS bucket,
      status,
      COUNT(*) AS count
    FROM refresh_jobs
    WHERE updated_at >= ${window.from} AND updated_at < ${window.to}
    GROUP BY bucket, status
    ORDER BY bucket ASC
  `;
  const map = new Map<number, SuccessFailureBucket>();
  for (const r of rows) {
    const key = r.bucket.getTime();
    const entry = map.get(key) ?? { bucketStart: r.bucket, succeeded: 0, failed: 0 };
    if (r.status === 'done') entry.succeeded = Number(r.count);
    if (r.status === 'failed') entry.failed = Number(r.count);
    map.set(key, entry);
  }
  return Array.from(map.values()).sort((a, b) => a.bucketStart.getTime() - b.bucketStart.getTime());
}

/**
 * M35 — top-N failure kinds from request_log.error_kind in the window.
 * Returns rows ordered by count desc. Only includes non-null error_kind
 * rows (success rows have NULL there).
 */
export async function failureCausesByKind(args: Window & { topN: number }): Promise<FailureCauseRow[]> {
  const rows = await prisma.requestLog.groupBy({
    by: ['errorKind'],
    where: {
      createdAt: { gte: args.from, lt: args.to },
      errorKind: { not: null },
    },
    _count: true,
    orderBy: { _count: { errorKind: 'desc' } },
    take: args.topN,
  });
  return rows.map(r => ({ errorKind: r.errorKind ?? 'unknown', count: r._count }));
}

/**
 * M35 — bucket github_request_events by status code class. Same
 * UNIX_TIMESTAMP bucketing as successFailureTrend. Per-row fetch is
 * fine here — the table is bounded by the 7-day prune + per-fetch
 * write rate (peak ~1000/day).
 */
export async function githubStatusTrend(window: BucketWindow): Promise<GithubStatusBucket[]> {
  const events = await prisma.githubRequestEvent.findMany({
    where: { occurredAt: { gte: window.from, lt: window.to } },
    select: { occurredAt: true, statusCode: true },
  });
  const map = new Map<number, GithubStatusBucket>();
  for (const e of events) {
    const bucketKey = Math.floor(e.occurredAt.getTime() / window.bucketMs) * window.bucketMs;
    const entry = map.get(bucketKey) ?? {
      bucketStart: new Date(bucketKey),
      status2xx: 0, status304: 0, status4xx: 0, status5xx: 0,
    };
    if (e.statusCode === 304) entry.status304++;
    else if (e.statusCode >= 200 && e.statusCode < 300) entry.status2xx++;
    else if (e.statusCode >= 400 && e.statusCode < 500) entry.status4xx++;
    else if (e.statusCode >= 500 && e.statusCode < 600) entry.status5xx++;
    map.set(bucketKey, entry);
  }
  return Array.from(map.values()).sort((a, b) => a.bucketStart.getTime() - b.bucketStart.getTime());
}

/**
 * M35 — reuse loadGithubRequestVolume (already fills zero-buckets for
 * 24h/7d windows). For 30d window, do per-row JS bucketing with daily
 * buckets. The page is what decides the window — the aggregation
 * here just adapts the helper.
 */
export async function facetPullTrend(window: BucketWindow): Promise<FacetPullBucket[]> {
  // Choose a 24h vs 7d window for the existing helper based on
  // bucketMs: hourly buckets (<= 1h) → 24h window, daily buckets → 7d.
  // For 30d we slice the data manually.
  if (window.bucketMs <= 60 * 60_000) {
    const rows = await loadGithubRequestVolume('24h', window.to);
    return rows.map(r => ({
      bucketStart: r.hour,
      core: r.core,
      releases: r.releases,
      branches: r.branches,
    }));
  }
  // 7d or 30d: reuse the 7d path (returns 7 daily buckets). For 30d,
  // extend with zero-fill beyond 7 days.
  if (window.bucketMs === 24 * 60 * 60_000 && (window.to.getTime() - window.from.getTime()) <= 8 * 24 * 60 * 60_000) {
    const rows = await loadGithubRequestVolume('7d', window.to);
    return rows.map(r => ({
      bucketStart: r.hour,
      core: r.core,
      releases: r.releases,
      branches: r.branches,
    }));
  }
  // 30d fallback: per-row fetch + JS daily bucketing.
  const events = await prisma.githubRequestEvent.findMany({
    where: { occurredAt: { gte: window.from, lt: window.to } },
    select: { occurredAt: true, endpoint: true },
  });
  const map = new Map<number, FacetPullBucket>();
  for (const e of events) {
    const day = new Date(Date.UTC(
      e.occurredAt.getUTCFullYear(),
      e.occurredAt.getUTCMonth(),
      e.occurredAt.getUTCDate(),
    ));
    const key = day.getTime();
    const entry = map.get(key) ?? { bucketStart: day, core: 0, releases: 0, branches: 0 };
    if (e.endpoint === 'core') entry.core++;
    else if (e.endpoint === 'releases') entry.releases++;
    else if (e.endpoint === 'branches') entry.branches++;
    map.set(key, entry);
  }
  return Array.from(map.values()).sort((a, b) => a.bucketStart.getTime() - b.bucketStart.getTime());
}

/**
 * M35 — failed refresh jobs in the window with paging + optional search.
 * Searches owner/name/lastError for substring match.
 *
 * error_kind lives on request_log, not refresh_job, so we don't surface
 * it here (deferred to a future JOIN enhancement; for v1 the lastError
 * text is enough to find the offender).
 */
export async function failedJobsList(args: Window & {
  errorKind?: string; search?: string; skip: number; take: number;
}): Promise<FailedJobsResult> {
  const searchFilter = args.search
    ? [
        { owner: { contains: args.search } },
        { name: { contains: args.search } },
        { lastError: { contains: args.search } },
      ]
    : undefined;
  const where = {
    status: 'failed' as const,
    updatedAt: { gte: args.from, lt: args.to },
    ...(searchFilter ? { OR: searchFilter } : {}),
    ...(args.errorKind ? { lastError: { contains: args.errorKind } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.refreshJob.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      skip: args.skip,
      take: args.take,
      select: { id: true, owner: true, name: true, lastError: true, attempts: true, updatedAt: true },
    }),
    prisma.refreshJob.count({ where }),
  ]);
  return { rows, total };
}