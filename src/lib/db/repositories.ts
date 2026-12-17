import { prisma } from '@/lib/db/client';
import type { FetchStatus, Prisma, Repository } from '@prisma/client';

export const findRepoByCanonical = (owner: string, name: string): Promise<Repository | null> =>
  prisma.repository.findUnique({ where: { owner_name: { owner, name } } });

export const upsertRepo = (data: Prisma.RepositoryUncheckedCreateInput): Promise<Repository> => {
  // M27.4 fix — propagate the full set of fields on UPDATE, not just the
  // 5 the original code carried. The cache-miss → enqueue path creates a
  // stub row via `lookup.ts → enqueueRefresh`, then the scheduler fetch
  // calls `storeRepoMetadata → upsertRepo` which hits the UPDATE branch.
  // Without forwarding the flat columns (`stars`, `forks`, `description`,
  // `language`, `topics`, …), the post-fetch row stays at the stub's
  // defaults (all 0 / null) and the indexed-column reads in
  // `cache/read.ts` always return zeros.
  //
  // We forward every field that is present in `data`. The CREATE branch
  // uses `data` directly (it has every column set, including the
  // defaults from `storeRepoMetadata`'s defensive extraction).
  const update: Prisma.RepositoryUncheckedUpdateInput = data;
  return prisma.repository.upsert({
    where: { owner_name: { owner: data.owner, name: data.name } },
    create: data,
    update,
  });
};

/**
 * Create a new repository row. Returns the inserted row.
 * Caller MUST be sure the row does not already exist; this is enforced
 * by the @@unique([owner, name]) constraint. The M31 queue-on-miss path
 * no longer creates stub rows — so when refresh-one.ts gets a 200/304
 * from GitHub for the first time, it calls createRepo here.
 */
export const createRepo = (data: Prisma.RepositoryUncheckedCreateInput): Promise<Repository> =>
  prisma.repository.create({ data });

/**
 * Update an existing repository row by id. Same shape as createRepo.
 * Used by refresh-one.ts after the first fetch for in-place updates.
 */
export const updateRepo = (args: {
  id: bigint;
  data: Prisma.RepositoryUncheckedUpdateInput;
}): Promise<Repository> =>
  prisma.repository.update({ where: { id: args.id }, data: args.data });

export interface RecentLookupItem {
  id: bigint;
  owner: string;
  name: string;
  description: string | null;
  language: string | null;
  stars: number;
  lastFetchedAt: Date | null;
}

/**
 * Top N most-recently-fetched 'ok' repositories. Used by the homepage
 * recent-lookups list (M9.5). Skips not_found / forbidden / error rows
 * since those would be misleading as "recently browsed" entries.
 *
 * Uses a narrow `select` so we don't transfer large `node`/`metadata` JSON
 * blobs over the wire on every homepage render.
 */
export const recentLookups = (limit: number): Promise<RecentLookupItem[]> =>
  prisma.repository.findMany({
    where: { fetchStatus: 'ok', lastFetchedAt: { not: null } },
    orderBy: { lastFetchedAt: 'desc' },
    take: limit,
    select: {
      id: true,
      owner: true,
      name: true,
      description: true,
      language: true,
      stars: true,
      lastFetchedAt: true,
    },
  });

// -----------------------------------------------------------------------------
// M23.x — admin SPA: paginated list of imported nodes with optional status
// filter. Powers /admin/repositories (the "已入库节点" page). Newest-fetched
// first; rows with `lastFetchedAt IS NULL` (never successfully fetched) sort
// last via the { sort: 'desc', nulls: 'last' } ordering.
// -----------------------------------------------------------------------------

export interface NextRefreshInput {
  /** coreFetchedAt, releasesFetchedAt, branchesFetchedAt as ms epoch or null */
  coreFetchedAt?: Date | null;
  releasesFetchedAt?: Date | null;
  branchesFetchedAt?: Date | null;
}

export interface NextRefreshResult {
  /** Earliest scheduled refresh time (ms epoch). null = no facet has been
   *  fetched yet, so the cadence baseline is the epoch (1970). Callers
   *  may want to render this as "pending first fetch" instead of a date. */
  at: Date | null;
  /** Which facet will fire next. 'core' / 'releases' / 'branches'. null
   *  iff `at` is null. */
  facet: 'core' | 'releases' | 'branches' | null;
}

/**
 * M36.x — derive the next scheduled refresh time for one repository row.
 *
 * Per-facet cadence is fixed (core 168h, releases/branches 24h by
 * default, env-tunable). The next refresh for a facet is
 *   facetFetchedAt + cadenceHours
 *
 * The repo's overall "next refresh" is the minimum across the three
 * facets.
 *
 * NULL semantics: if a facet has never been fetched (e.g. legacy rows
 * created before the per-facet backfill, where `coreFetchedAt` is NULL
 * but releasesFetchedAt was set during the initial ingestion), that
 * facet is excluded from the comparison. We only know when a facet
 * was last touched when its timestamp exists; an unknown timestamp
 * doesn't mean "now" — it means "unknown, do not pretend otherwise".
 *
 * If ALL three facets are NULL, returns `{ at: null, facet: null }`
 * so the UI can render `—` instead of a misleading "now" date.
 *
 * Pure function — no DB calls — so the caller can compute it for every
 * page row in a single map step after `listRepositories` returns.
 */
export function computeNextRefreshAt(
  row: NextRefreshInput,
  cadences: { core: number; releases: number; branches: number },
  now: Date = new Date(),
): NextRefreshResult {
  const candidates: Array<{
    facet: 'core' | 'releases' | 'branches';
    at: Date;
  }> = [];
  if (row.coreFetchedAt) {
    candidates.push({
      facet: 'core',
      at: new Date(row.coreFetchedAt.getTime() + cadences.core * 3_600_000),
    });
  }
  if (row.releasesFetchedAt) {
    candidates.push({
      facet: 'releases',
      at: new Date(row.releasesFetchedAt.getTime() + cadences.releases * 3_600_000),
    });
  }
  if (row.branchesFetchedAt) {
    candidates.push({
      facet: 'branches',
      at: new Date(row.branchesFetchedAt.getTime() + cadences.branches * 3_600_000),
    });
  }
  if (candidates.length === 0) {
    return { at: null, facet: null };
  }
  // Sort by time ascending; ties broken by facet-name ordering via
  // Array.sort stability (push order was core → releases → branches).
  candidates.sort((a, b) => a.at.getTime() - b.at.getTime());
  const earliest = candidates[0]!;
  // `now` parameter is kept for future use (e.g. overdue computation);
  // intentionally unused in the current branch to avoid drift.
  void now;
  return { at: earliest.at, facet: earliest.facet };
}

export interface RepositoryListItem {
  id: bigint;
  owner: string;
  name: string;
  fetchStatus: FetchStatus;
  fetchError: string | null;
  lastFetchedAt: Date | null;
  coreFetchedAt: Date | null;
  releasesFetchedAt: Date | null;
  branchesFetchedAt: Date | null;
  createdAt: Date;
  stars: number;
  forks: number;
  language: string | null;
}

export async function listRepositories(opts: {
  fetchStatus?: FetchStatus;
  skip: number;
  take: number;
}): Promise<{ rows: RepositoryListItem[]; total: number }> {
  const where: Prisma.RepositoryWhereInput = {};
  if (opts.fetchStatus) where.fetchStatus = opts.fetchStatus;
  const [rows, total] = await Promise.all([
    prisma.repository.findMany({
      where,
      orderBy: { lastFetchedAt: { sort: 'desc', nulls: 'last' } },
      skip: opts.skip,
      take: opts.take,
      select: {
        id: true,
        owner: true,
        name: true,
        fetchStatus: true,
        fetchError: true,
        lastFetchedAt: true,
        coreFetchedAt: true,
        releasesFetchedAt: true,
        branchesFetchedAt: true,
        createdAt: true,
        stars: true,
        forks: true,
        language: true,
      },
    }),
    prisma.repository.count({ where }),
  ]);
  return { rows, total };
}

/**
 * M36.x — summary KPIs for the /admin/repositories page header.
 *
 * All four counters share a single `now` so the "since 24h ago" math is
 * consistent across them — otherwise KPI A might use `Date.now()` taken at
 * T0 and KPI B at T0+5ms and the math could drift visibly at second-rollover.
 *
 * - `total`            — rows currently in `repositories` table.
 * - `ingestedLast24h`  — rows where `createdAt >= since` (new repos the
 *                        cache learned about in the last 24 hours).
 * - `updatedLast24h`   — rows where `lastFetchedAt >= since` (repos that
 *                        had a successful GitHub refresh in the last 24h).
 *                        A row may have been created >24h ago but updated
 *                        within the window — those count.
 * - `failedLast24h`    — `refresh_jobs` rows that ended in 'failed' in
 *                        the last 24h. These are the lookups that produced
 *                        a 404/403/timeout and were negative-cached.
 *
 * All four queries run in parallel via `Promise.all`.
 */
export interface RepositoriesSummary {
  total: number;
  ingestedLast24h: number;
  updatedLast24h: number;
  failedLast24h: number;
  windowHours: number;
}

export async function getRepositoriesSummary(
  windowHours = 24,
): Promise<RepositoriesSummary> {
  const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);
  const [total, ingestedLast24h, updatedLast24h, failedLast24h] = await Promise.all([
    prisma.repository.count(),
    prisma.repository.count({ where: { createdAt: { gte: since } } }),
    prisma.repository.count({ where: { lastFetchedAt: { gte: since } } }),
    prisma.refreshJob.count({
      where: { status: 'failed', updatedAt: { gte: since } },
    }),
  ]);
  return { total, ingestedLast24h, updatedLast24h, failedLast24h, windowHours };
}

