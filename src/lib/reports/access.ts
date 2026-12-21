import { prisma } from '@/lib/db/client';

/**
 * Access-overview aggregations over `request_log` for `/admin/access`.
 *
 * The existing request_log table already captures what an operator needs
 * for access auditing: source IP, endpoint/source channel, submitted
 * repository, cache hit/miss, status code, latency, API-key attribution,
 * and error context. This module is the read side for the overview page.
 */

export const UNKNOWN_SOURCE_LABEL = '__unknown__';
export const OTHER_SOURCE_LABEL = '__other__';

export interface AccessSummary {
  total: number;
  uniqueIps: number;
  hits: number;
  hitRate: number;
  authenticated: number;
  anonymous: number;
  errors: number;
  avgDurationMs: number;
}

export interface AccessSourceRow {
  label: string;
  count: number;
}

export interface AccessIpRow {
  source: string;
  requestCount: number;
  hitRate: number;
  lastSeen: Date;
}

export interface AccessEndpointRow {
  endpoint: string;
  requestCount: number;
  hitRate: number;
  errors: number;
  avgDurationMs: number;
}

export interface AccessRepoRow {
  repo: string;
  requestCount: number;
  hitRate: number;
  lastSeen: Date;
}

export interface AccessTrendBucket {
  bucketStart: Date;
  total: number;
  hits: number;
  misses: number;
}

export interface AccessLogRow {
  id: bigint;
  createdAt: Date;
  ip: string | null;
  endpoint: string;
  keyId: bigint | null;
  keyName: string | null;
  repoRequested: string | null;
  cacheHit: boolean;
  durationMs: number;
  statusCode: number;
  errorKind: string | null;
}

export interface SourceSlice {
  label: string;
  count: number;
}

function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'bigint') return Number(value);
  const n = Number(String(value));
  return Number.isFinite(n) ? n : 0;
}

function asDate(value: unknown): Date {
  if (value instanceof Date) return value;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? new Date(0) : d;
}

/**
 * Collapse the top rows into at most `limit` slices plus an aggregated
 * "other" slice. Keeps the pie chart readable even when traffic comes
 * from many addresses / endpoints.
 */
export function toSourceSlices(
  rows: AccessSourceRow[],
  total: number,
  limit = 7,
): SourceSlice[] {
  const top = rows
    .slice(0, Math.max(0, limit))
    .map((r) => ({ label: r.label, count: r.count }))
    .filter((r) => r.count > 0);
  const shown = top.reduce((sum, r) => sum + r.count, 0);
  const other = Math.max(0, total - shown);
  if (other > 0) {
    top.push({ label: OTHER_SOURCE_LABEL, count: other });
  }
  return top;
}

export async function accessSummary(from: Date, to: Date): Promise<AccessSummary> {
  const rows = await prisma.$queryRaw<
    Array<{
      total: bigint | number;
      unique_ips: bigint | number | null;
      hits: bigint | number | null;
      authenticated: bigint | number | null;
      errors: bigint | number | null;
      avg_duration: unknown;
    }>
  >`
    SELECT
      COUNT(*) AS total,
      COUNT(DISTINCT CASE
        WHEN ip IS NOT NULL AND TRIM(ip) <> '' AND TRIM(ip) <> 'unknown' THEN ip
        ELSE NULL
      END) AS unique_ips,
      SUM(CASE WHEN cache_hit = 1 THEN 1 ELSE 0 END) AS hits,
      SUM(CASE WHEN api_key_id IS NOT NULL THEN 1 ELSE 0 END) AS authenticated,
      SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) AS errors,
      AVG(duration_ms) AS avg_duration
    FROM request_log
    WHERE created_at >= ${from} AND created_at < ${to}
  `;
  const row = rows[0];
  const total = toNumber(row?.total);
  const hits = toNumber(row?.hits);
  const authenticated = toNumber(row?.authenticated);
  return {
    total,
    uniqueIps: toNumber(row?.unique_ips),
    hits,
    hitRate: total === 0 ? 0 : hits / total,
    authenticated,
    anonymous: Math.max(0, total - authenticated),
    errors: toNumber(row?.errors),
    avgDurationMs: toNumber(row?.avg_duration),
  };
}

export async function accessSourcesByIp(
  from: Date,
  to: Date,
  limit = 8,
): Promise<AccessSourceRow[]> {
  const rows = await prisma.$queryRaw<
    Array<{ label: string; count: bigint | number }>
  >`
    SELECT
      CASE
        WHEN ip IS NULL OR TRIM(ip) = '' OR TRIM(ip) = 'unknown' THEN ${UNKNOWN_SOURCE_LABEL}
        ELSE ip
      END AS label,
      COUNT(*) AS count
    FROM request_log
    WHERE created_at >= ${from} AND created_at < ${to}
    GROUP BY label
    ORDER BY count DESC
    LIMIT ${limit}
  `;
  return rows.map((r) => ({ label: r.label, count: toNumber(r.count) }));
}

export async function accessSourcesByChannel(
  from: Date,
  to: Date,
  limit = 8,
): Promise<AccessSourceRow[]> {
  const rows = await prisma.$queryRaw<
    Array<{ label: string; count: bigint | number }>
  >`
    SELECT endpoint AS label, COUNT(*) AS count
    FROM request_log
    WHERE created_at >= ${from} AND created_at < ${to}
    GROUP BY endpoint
    ORDER BY count DESC
    LIMIT ${limit}
  `;
  return rows.map((r) => ({ label: r.label, count: toNumber(r.count) }));
}

export async function topAccessIps(
  from: Date,
  to: Date,
  limit = 10,
): Promise<AccessIpRow[]> {
  const rows = await prisma.$queryRaw<
    Array<{
      source: string;
      total: bigint | number;
      hits: bigint | number | null;
      last_seen: Date | string;
    }>
  >`
    SELECT
      CASE
        WHEN ip IS NULL OR TRIM(ip) = '' OR TRIM(ip) = 'unknown' THEN ${UNKNOWN_SOURCE_LABEL}
        ELSE ip
      END AS source,
      COUNT(*) AS total,
      SUM(CASE WHEN cache_hit = 1 THEN 1 ELSE 0 END) AS hits,
      MAX(created_at) AS last_seen
    FROM request_log
    WHERE created_at >= ${from} AND created_at < ${to}
    GROUP BY source
    ORDER BY total DESC
    LIMIT ${limit}
  `;
  return rows.map((r) => {
    const total = toNumber(r.total);
    const hits = toNumber(r.hits);
    return {
      source: r.source,
      requestCount: total,
      hitRate: total === 0 ? 0 : hits / total,
      lastSeen: asDate(r.last_seen),
    };
  });
}

export async function accessEndpointBreakdown(
  from: Date,
  to: Date,
): Promise<AccessEndpointRow[]> {
  const rows = await prisma.$queryRaw<
    Array<{
      endpoint: string;
      total: bigint | number;
      hits: bigint | number | null;
      errors: bigint | number | null;
      avg_duration: unknown;
    }>
  >`
    SELECT
      endpoint,
      COUNT(*) AS total,
      SUM(CASE WHEN cache_hit = 1 THEN 1 ELSE 0 END) AS hits,
      SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) AS errors,
      AVG(duration_ms) AS avg_duration
    FROM request_log
    WHERE created_at >= ${from} AND created_at < ${to}
    GROUP BY endpoint
    ORDER BY total DESC
  `;
  return rows.map((r) => {
    const total = toNumber(r.total);
    const hits = toNumber(r.hits);
    return {
      endpoint: r.endpoint,
      requestCount: total,
      hitRate: total === 0 ? 0 : hits / total,
      errors: toNumber(r.errors),
      avgDurationMs: toNumber(r.avg_duration),
    };
  });
}

export async function topAccessRepos(
  from: Date,
  to: Date,
  limit = 10,
): Promise<AccessRepoRow[]> {
  const rows = await prisma.$queryRaw<
    Array<{
      repo: string;
      total: bigint | number;
      hits: bigint | number | null;
      last_seen: Date | string;
    }>
  >`
    SELECT
      repo_requested AS repo,
      COUNT(*) AS total,
      SUM(CASE WHEN cache_hit = 1 THEN 1 ELSE 0 END) AS hits,
      MAX(created_at) AS last_seen
    FROM request_log
    WHERE created_at >= ${from} AND created_at < ${to}
      AND repo_requested IS NOT NULL
      AND repo_requested <> ''
    GROUP BY repo_requested
    ORDER BY total DESC
    LIMIT ${limit}
  `;
  return rows.map((r) => {
    const total = toNumber(r.total);
    const hits = toNumber(r.hits);
    return {
      repo: r.repo,
      requestCount: total,
      hitRate: total === 0 ? 0 : hits / total,
      lastSeen: asDate(r.last_seen),
    };
  });
}

export async function accessTrend(
  from: Date,
  to: Date,
  bucketMs: number,
): Promise<AccessTrendBucket[]> {
  const bucketSec = Math.max(1, Math.floor(bucketMs / 1000));
  const rows = await prisma.$queryRaw<
    Array<{
      bucket: Date | string;
      total: bigint | number;
      hits: bigint | number | null;
    }>
  >`
    SELECT
      FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(created_at) / ${bucketSec}) * ${bucketSec}) AS bucket,
      COUNT(*) AS total,
      SUM(CASE WHEN cache_hit = 1 THEN 1 ELSE 0 END) AS hits
    FROM request_log
    WHERE created_at >= ${from} AND created_at < ${to}
    GROUP BY bucket
    ORDER BY bucket ASC
  `;
  return rows.map((r) => {
    const total = toNumber(r.total);
    const hits = toNumber(r.hits);
    return {
      bucketStart: asDate(r.bucket),
      total,
      hits,
      misses: Math.max(0, total - hits),
    };
  });
}

export async function recentAccessLogs(
  args: { skip: number; take: number },
  filters: { from: Date; to: Date },
): Promise<{ rows: AccessLogRow[]; total: number }> {
  const where = {
    createdAt: { gte: filters.from, lt: filters.to },
  };
  const [rows, total] = await Promise.all([
    prisma.requestLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: args.skip,
      take: args.take,
      select: {
        id: true,
        createdAt: true,
        ip: true,
        endpoint: true,
        apiKeyId: true,
        repoRequested: true,
        cacheHit: true,
        durationMs: true,
        statusCode: true,
        errorKind: true,
      },
    }),
    prisma.requestLog.count({ where }),
  ]);
  const keyIds = [
    ...new Set(rows.map((r) => r.apiKeyId).filter((id): id is bigint => id !== null)),
  ];
  const keyMap = new Map<string, string>();
  if (keyIds.length > 0) {
    const keys = await prisma.apiKey.findMany({
      where: { id: { in: keyIds } },
      select: { id: true, name: true },
    });
    for (const k of keys) keyMap.set(k.id.toString(), k.name);
  }
  return {
    total,
    rows: rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      ip: r.ip,
      endpoint: r.endpoint,
      keyId: r.apiKeyId,
      keyName:
        r.apiKeyId !== null
          ? (keyMap.get(r.apiKeyId.toString()) ?? '(deleted)')
          : null,
      repoRequested: r.repoRequested,
      cacheHit: r.cacheHit,
      durationMs: r.durationMs,
      statusCode: r.statusCode,
      errorKind: r.errorKind,
    })),
  };
}
