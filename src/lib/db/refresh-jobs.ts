import type { Prisma, RefreshJob } from '@prisma/client';
import { prisma } from '@/lib/db/client';

const MANUAL_REFRESH_PRIORITY = 10; // outranks default 50 — high priority for admin triggers

/**
 * Enqueue a manual refresh job for a specific repository. Returns the new
 * job. Does NOT immediately run the job — the scheduler tick (next
 * interval) will claim and process it via `claimBatch`.
 *
 * Priority is 10 (outranks default 50). scheduledFor = now (immediate).
 * Status defaults to 'pending'; attempts starts at 0.
 *
 * Used by /api/admin/refresh (action=trigger).
 *
 * M31 — takes owner/name in addition to repositoryId. The scheduler now
 * claims jobs by (owner, name) without joining the `repositories` table,
 * so the columns MUST be populated at enqueue time. repositoryId is still
 * written when known (manual triggers come from /api/v1/repos which has
 * already resolved the id) but is nullable on the schema.
 */
export async function enqueueManualRefresh(args: {
  owner: string;
  name: string;
  repositoryId: bigint;
}): Promise<RefreshJob> {
  return prisma.refreshJob.create({
    data: {
      owner: args.owner,
      name: args.name,
      repositoryId: args.repositoryId,
      priority: MANUAL_REFRESH_PRIORITY,
      scheduledFor: new Date(),
      status: 'pending',
      attempts: 0,
      lockedUntil: null,
      lastError: null,
    },
  });
}

/**
 * List pending refresh jobs (not yet claimed), ordered by priority ASC then
 * scheduled_for ASC. Top N only.
 *
 * M31 — drops the `include: { repository: true }`; callers now read
 * `owner` / `name` directly off the `RefreshJob` row.
 *
 * Used by /admin/refresh to render the pending-jobs table (top 20).
 */
export async function listPendingJobs(limit: number): Promise<Array<RefreshJob>> {
  return prisma.refreshJob.findMany({
    where: { status: 'pending' },
    orderBy: [{ priority: 'asc' }, { scheduledFor: 'asc' }],
    take: limit,
  });
}

/**
 * List repositories for the repo picker dropdown. Top N ordered by id ASC.
 * Minimal projection (id, owner, name) to keep payload small.
 */
export async function listRepositoriesForPicker(
  limit: number,
): Promise<Array<{ id: bigint; owner: string; name: string }>> {
  return prisma.repository.findMany({
    orderBy: { id: 'asc' },
    take: limit,
    select: { id: true, owner: true, name: true },
  });
}

/**
 * List refresh jobs filtered by status, ordered by created_at DESC. Top N only.
 *
 * For `pending`: sorted by `priority ASC, scheduledFor ASC` instead — that's
 * the queue head the scheduler is about to drain.
 *
 * For `in_progress` / `done` / `failed`: sorted by `updatedAt DESC` so the
 * most-recently-active rows appear first.
 *
 * For done/failed, use `listJobsInRange` to bound by a time window instead
 * (terminal states accumulate forever).
 *
 * M31 — drops `include: { repository: true }`. UI surfaces owner/name from
 * the `RefreshJob` row directly.
 *
 * Used by /admin/queue (M20.7) to render the per-status sections.
 */
export async function listJobsByStatus(
  status: 'pending' | 'in_progress' | 'done' | 'failed',
  limit: number,
): Promise<Array<RefreshJob>> {
  const orderBy: Prisma.RefreshJobOrderByWithRelationInput | Prisma.RefreshJobOrderByWithRelationInput[] =
    status === 'pending'
      ? [{ priority: 'asc' }, { scheduledFor: 'asc' }]
      : { updatedAt: 'desc' };
  return prisma.refreshJob.findMany({
    where: { status },
    orderBy,
    take: limit,
  });
}

/**
 * List refresh jobs in a terminal status (`done` | `failed`) inside a time
 * window. Ordered by `updatedAt DESC` so the most-recently-completed row
 * comes first.
 *
 * M31 — drops `include: { repository: true }`. UI surfaces owner/name from
 * the `RefreshJob` row directly.
 *
 * Used by /admin/queue (M20.7) to render the done 24h / failed 24h sections.
 */
export async function listJobsInRange(
  status: 'done' | 'failed',
  from: Date,
  to: Date,
  limit: number,
): Promise<Array<RefreshJob>> {
  return prisma.refreshJob.findMany({
    where: { status, updatedAt: { gte: from, lt: to } },
    orderBy: { updatedAt: 'desc' },
    take: limit,
  });
}

/**
 * Get the scheduledFor of the oldest pending refresh job, or null if the
 * pending queue is empty.
 *
 * Used by /admin/queue (M20.7) to surface the "oldest pending age" KPI so
 * the admin can tell at a glance whether the queue is keeping up.
 */
export async function getOldestPending(): Promise<Date | null> {
  const row = await prisma.refreshJob.findFirst({
    where: { status: 'pending' },
    orderBy: { scheduledFor: 'asc' },
    select: { scheduledFor: true },
  });
  return row?.scheduledFor ?? null;
}

/**
 * Accurate per-status counts for the `/admin/queue` KPI strip.
 *
 * `listJobsByStatus` / `listJobsInRange` cap their result set at the
 * section limit (50 rows in the page). Using `rows.length` for the KPIs
 * therefore under-reports badly once a status holds more than the limit
 * — production once showed "50 in progress" while 770 jobs were actually
 * stuck. The KPI strip needs true totals, so it counts independently.
 *
 * `pending` / `in_progress` are unbounded lifetime counts (both states
 * are transient by design — they can't accumulate unless something is
 * broken, which is exactly the signal we want to surface). `done` /
 * `failed` use the same 24h window the page's section tables use.
 */
export async function getQueueCounts(args: {
  from: Date;
  to: Date;
}): Promise<{
  pending: number;
  in_progress: number;
  done24h: number;
  failed24h: number;
}> {
  const window = { gte: args.from, lt: args.to };
  const [pending, in_progress, done24h, failed24h] = await Promise.all([
    prisma.refreshJob.count({ where: { status: 'pending' } }),
    prisma.refreshJob.count({ where: { status: 'in_progress' } }),
    prisma.refreshJob.count({ where: { status: 'done', updatedAt: window } }),
    prisma.refreshJob.count({ where: { status: 'failed', updatedAt: window } }),
  ]);
  return { pending, in_progress, done24h, failed24h };
}

/**
 * Count failed refresh jobs in a recent window that are worth surfacing to
 * a public health page.
 *
 * Why this exists separately from `getQueueCounts().failed24h`:
 *   - `/api/v1/status` exposes `queue.failed` as a LIFETIME counter. A
 *     service that ran fine for months accumulates failures, so rendering
 *     "degraded" off that number makes the banner sticky forever.
 *   - M32.7.9 writes `lastError = 'not_found: ...'` for repos that GitHub
 *     says do not exist (404/410). Those are terminal, expected, and
 *     already negative-cached — they are NOT a service-health signal.
 *
 * The status page uses this count for its verdict while the queue card
 * keeps showing the raw lifetime number (relabelled), so neither value
 * misrepresents the other.
 *
 * `lastError` is nullable; Prisma `NOT` over a nullable column drops NULL
 * rows (SQL three-valued logic), so the NULL branch is spelled out.
 */
export async function countRecentActionableFailures(since: Date): Promise<number> {
  return prisma.refreshJob.count({
    where: {
      status: 'failed',
      updatedAt: { gte: since },
      OR: [
        { lastError: null },
        { lastError: { not: { startsWith: 'not_found:' } } },
      ],
    },
  });
}

/**
 * Paginated list of refresh jobs for the `/admin/refresh-jobs` page.
 *
 * Returns `{ rows, total }` so the page renders `AdminPagination` without
 * a second round-trip (mirrors `listApiKeys` shape).
 *
 * Filters compose: status / kind / owner substring / name substring /
 * updatedAt window. `owner` and `name` use Prisma `contains` (default
 * case-sensitive on MySQL — page trims before calling).
 *
 * Order rule (mirrors `listJobsByStatus`):
 *   - status === 'pending' → priority ASC, scheduledFor ASC
 *     (queue head the scheduler is about to drain)
 *   - anything else        → updatedAt DESC
 *     (most-recently-active rows first)
 */
export async function listRefreshJobs(opts: {
  status?: 'pending' | 'in_progress' | 'done' | 'failed';
  kind?: 'core' | 'releases' | 'branches';
  owner?: string;
  name?: string;
  from?: Date;
  to?: Date;
  skip: number;
  take: number;
}): Promise<{ rows: RefreshJob[]; total: number }> {
  const where: Prisma.RefreshJobWhereInput = {};
  if (opts.status) where.status = opts.status;
  if (opts.kind) where.kind = opts.kind;
  if (opts.owner) where.owner = { contains: opts.owner };
  if (opts.name) where.name = { contains: opts.name };
  if (opts.from || opts.to) {
    where.updatedAt = {
      ...(opts.from ? { gte: opts.from } : {}),
      ...(opts.to ? { lt: opts.to } : {}),
    };
  }
  const orderBy:
    | Prisma.RefreshJobOrderByWithRelationInput
    | Prisma.RefreshJobOrderByWithRelationInput[] =
    opts.status === 'pending'
      ? [{ priority: 'asc' }, { scheduledFor: 'asc' }]
      : { updatedAt: 'desc' };
  const [rows, total] = await Promise.all([
    prisma.refreshJob.findMany({ where, orderBy, skip: opts.skip, take: opts.take }),
    prisma.refreshJob.count({ where }),
  ]);
  return { rows, total };
}
