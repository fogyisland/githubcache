import { prisma } from '@/lib/db/client';
import { env } from '@/lib/config/env';
import { logger } from '@/lib/logger';

export interface SweepResult {
  reposFound: number;
  jobsCreated: number;
}

/**
 * M27.5 — three per-facet sweeps, each with its own cadence. A sweep
 * only enqueues a job for a repo whose per-facet freshness timestamp
 * is older than the cadence. Repos with fetchStatus='not_found' /
 * 'forbidden' / 'error' are excluded — they have their own recovery
 * paths via failure escalation.
 *
 * Cadence defaults (env-tunable via `src/lib/config/env.ts`):
 *   - core:     168h (7d)  — the full /repos/{o}/{n} re-fetch
 *   - releases:  24h        — /releases only
 *   - branches:  24h        — /branches only
 *
 * Priority semantics: spec §6.5 uses `priority` with LOWER=more urgent.
 * claimBatch does `ORDER BY priority ASC`. The sweeps create jobs at
 * priority=99 so they are claimed AFTER higher-priority jobs (e.g.,
 * user-triggered refreshes).
 *
 * No dedup: calling a sweep twice creates duplicate jobs. Sweeps run
 * at most once per cadence period so duplicates are not a practical
 * concern.
 */
type Facet = 'core' | 'releases' | 'branches';

export async function coreSweep(): Promise<SweepResult> {
  return sweepFacet('core', env.SCHEDULER_CORE_SWEEP_HOURS);
}

export async function releasesSweep(): Promise<SweepResult> {
  return sweepFacet('releases', env.SCHEDULER_RELEASES_SWEEP_HOURS);
}

export async function branchesSweep(): Promise<SweepResult> {
  return sweepFacet('branches', env.SCHEDULER_BRANCHES_SWEEP_HOURS);
}

async function sweepFacet(facet: Facet, cadenceHours: number): Promise<SweepResult> {
  const cutoff = new Date(Date.now() - cadenceHours * 3_600_000);

  // M38.x — two-query negative-cache filter. The original M27.5.b
  // implementation passed `where.refreshJobs: { none: ... }` to
  // prisma.repository.findMany, but `RefreshJob.repositoryId` in
  // prisma/schema.prisma is a bare `BigInt?` with no `@relation`
  // declaration on either side. Prisma's generated client
  // therefore has no `Repository.refreshJobs` reverse relation, so
  // the `refreshJobs` where-filter throws
  // `PrismaClientValidationError: Unknown argument 'refreshJobs'`
  // at runtime — every sweep tick silently crashed with zero
  // jobs enqueued. Schema is frozen at 1.0 (no migration allowed),
  // and adding the relation would require a real FK ALTER TABLE,
  // so the fix is application-side: two queries.
  //
  // Step 1: find candidate repos by facet staleness only. No
  // relation filter — pure timestamp WHERE.
  const repoWhere: {
    fetchStatus: 'ok';
    lastFetchedAt?: { lt: Date };
    releasesFetchedAt?: { lt: Date };
    branchesFetchedAt?: { lt: Date };
  } = { fetchStatus: 'ok' };
  // core: lastFetchedAt is the master timestamp. releases/branches
  // have their own columns (NULL = never fetched, so always stale).
  if (facet === 'core') repoWhere.lastFetchedAt = { lt: cutoff };
  if (facet === 'releases') repoWhere.releasesFetchedAt = { lt: cutoff };
  if (facet === 'branches') repoWhere.branchesFetchedAt = { lt: cutoff };

  const repos = await prisma.repository.findMany({
    where: repoWhere,
    select: { id: true, owner: true, name: true },
  });

  if (repos.length === 0) {
    logger.info(
      { facet, reposFound: 0, jobsCreated: 0 },
      'sweep complete (no stale repos)',
    );
    return { reposFound: 0, jobsCreated: 0 };
  }

  // Step 2: load any refresh_job rows that mark this facet as
  // poison (facet previously returned 404). Scoped to the
  // candidate repoIds AND `kind=facet` so a /releases 404 doesn't
  // poison the /branches sweep and vice-versa. Same contract as
  // the original `refreshJobs: { none: ... }` clause.
  const blockingJobs = await prisma.refreshJob.findMany({
    where: {
      repositoryId: { in: repos.map((r) => r.id) },
      kind: facet,
      status: 'failed',
      lastError: { startsWith: 'not_found:' },
    },
    select: { repositoryId: true },
  });
  const blockedIds = new Set<bigint>(
    blockingJobs
      .map((j) => j.repositoryId)
      .filter((id): id is bigint => id !== null),
  );

  // Step 3: drop blocked repos from the candidate list.
  const eligibleRepos = blockedIds.size === 0
    ? repos
    : repos.filter((r) => !blockedIds.has(r.id));

  if (eligibleRepos.length === 0) {
    logger.info(
      { facet, reposFound: repos.length, jobsCreated: 0, blockedCount: blockedIds.size },
      'sweep complete (all candidates blocked by prior facet 404)',
    );
    return { reposFound: repos.length, jobsCreated: 0 };
  }

  const data = eligibleRepos.map((r) => ({
    repositoryId: r.id,
    owner: r.owner,
    name: r.name,
    kind: facet,
    priority: 99,
    scheduledFor: new Date(),
  }));

  const result = await prisma.refreshJob.createMany({ data });
  logger.info(
    {
      facet,
      cadenceHours,
      reposFound: repos.length,
      blockedCount: blockedIds.size,
      jobsCreated: result.count,
    },
    'sweep complete',
  );
  return { reposFound: repos.length, jobsCreated: result.count };
}

// -----------------------------------------------------------------------------
// Backwards-compat shim: existing callers / imports reference `nightlySweep`.
// Re-export under the new name so the legacy import still works while we
// transition. M27.6 cleanup removes this alias.
// -----------------------------------------------------------------------------
export const nightlySweep = coreSweep;
