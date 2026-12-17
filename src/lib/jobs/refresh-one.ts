import type { RefreshJob, Repository } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { env } from '@/lib/config/env';
import {
  fetchRepoCore,
  fetchReleasesOnly,
  fetchBranchesOnly,
} from '@/lib/github/client';
import { parseRepoResponse } from '@/lib/github/fields';
import { storeRepoMetadata, storeRepoReleases, storeRepoBranches } from '@/lib/cache';
import { findRepoByCanonical } from '@/lib/db/repositories';
import { nextDelay } from '@/lib/scheduler/aging';
import { writeAudit } from '@/lib/audit/writer';
import {
  NotFoundError,
  GitHubError,
  GitHubUnavailable,
  AppError,
} from '@/lib/errors';
import { logger } from '@/lib/logger';
import { nextAvailableAt } from '@/lib/github/pool';
import { recordRequest, classifyError } from '@/lib/db/request-log';

/**
 * Result of a single refresh job attempt, returned to the scheduler (M5.5)
 * so it can decide what to log at the batch level.
 *
 * - `done`    — refresh completed (200 or 304) OR a non-terminal failure
 *               (404) was recorded and the next attempt is already scheduled.
 * - `pending` — transient failure (429/5xx/unavailable) OR non-terminal hard
 *               failure (attempts < 5). Lock released, next run scheduled.
 * - `failed`  — terminal (403 OR 5 consecutive failures). No automatic retry.
 */
export type RefreshJobResult =
  | { status: 'done' }
  | { status: 'pending' }
  | { status: 'failed'; error: string };

// Transient-error reschedule windows. Hard-coded per spec §6.5.
const TRANSIENT_RESCHEDULE_MS = 30_000; // 30s for GitHubUnavailable / 429
const FIVE_S_SERVER_ERROR_RESCHEDULE_MS = 5_000; // 5s for 5xx

/**
 * How long to wait when GitHub is unavailable (all tokens exhausted / none
 * usable). Instead of a blind fixed retry, wait until the earliest moment a
 * token becomes usable again (rate-limit reset, +1s buffer). Falls back to the
 * fixed transient window when no reset time is known (e.g. empty pool, where
 * the scheduler stays auto-paused until a token is added).
 */
function unavailableDelayMs(e: GitHubUnavailable): number {
  const at = e.retryAt ?? nextAvailableAt();
  if (at) return Math.max(1_000, at.getTime() - Date.now() + 1_000);
  return TRANSIENT_RESCHEDULE_MS;
}

// Failure-escalation audit log action (terminal refresh failure → admin review).
// Spec §10.4: 'refresh.failed_review' is emitted when a refresh goes terminal
// after retries (either 5 consecutive 404/410s or 5 consecutive unexpected
// errors). metadata.kind distinguishes the two escalation paths.
const ESCALATION_AUDIT_ACTION = 'refresh.failed_review';

/**
 * Process a single claimed refresh job: fetch from GitHub, upsert cache,
 * reschedule based on the aging policy, and return a status for the scheduler.
 *
 * M27.4 — branches on `job.kind` when M27_REFRESH_BY_KIND=true:
 *   - `core`     : full re-fetch (today's behavior, renamed `refreshCore`)
 *   - `releases` : just `/releases` (ETag-aware)
 *   - `branches` : just `/branches` (ETag-aware)
 *
 * The 304-handling, retry, error-mapping, and `nextDelay` reschedule
 * stay shared across all three paths.
 *
 * When M27_REFRESH_BY_KIND=false (default), the legacy single-path
 * behavior is preserved (always does a full re-fetch).
 *
 * Branching rules (spec §6.5):
 *   200 OK  → parse+upsert, status='done', schedule next via successDelay
 *   304     → skip parse/upsert, status='done', schedule next via successDelay
 *   404/410 → increment attempts, failureDelay (NO repository row update)
 *   403     → audit log, status='failed' (terminal, NO repository row update)
 *   429     → transient, no attempt increment, 30s reschedule
 *   5xx     → transient, no attempt increment, 5s reschedule
 *   Unavail → transient, no attempt increment, 30s reschedule
 *   Other   → increment attempts, failureDelay; if attempts >= 5 → failed + audit
 *
 * M31 — refresh_jobs rows may exist without a backing `repositories` row
 * (queue-on-miss no longer pre-creates a stub). `refreshOne` looks the row
 * up by `(owner, name)` on the 200/304 paths; on 404/410/403 the row is
 * NOT touched (failure is recorded only on the refresh_jobs row + audit
 * log).
 */
export async function refreshOne(job: RefreshJob): Promise<RefreshJobResult> {
  // M27.4 — feature-flagged dispatch by job kind.
  if (env.M27_REFRESH_BY_KIND) {
    switch (job.kind) {
      case 'releases':
        return refreshReleases(job);
      case 'branches':
        return refreshBranches(job);
      case 'core':
      default:
        return refreshCore(job);
    }
  }
  // Legacy path (flag off): always full re-fetch. Today the bulk of
  // production traffic runs through here.
  return refreshCore(job);
}

/**
 * Per-facet refresh: hits only the /releases endpoint. Updates the
 * repo_releases table + releasesFetchedAt + releasesEtag. Does NOT
 * touch core metadata or repo_branches.
 */
async function refreshReleases(job: RefreshJob): Promise<RefreshJobResult> {
  // M31 — repository is no longer joined onto the claimed job; look it up
  // by owner/name. Per-facet writers log a warning and bail if absent.
  const repo = await findRepoByCanonical(job.owner, job.name);
  try {
    const result = await fetchReleasesOnly(
      job.owner,
      job.name,
      repo?.releasesEtag ?? undefined,
    );
    if (!result.notModified) {
      await storeRepoReleases(job.owner, job.name, result.releases, result.etag);
    } else {
      // 304 — just bump the freshness timestamp; data unchanged.
      if (repo) {
        await prisma.repository.update({
          where: { id: repo.id },
          data: { releasesFetchedAt: new Date() },
        });
      } else {
        logger.warn(
          { jobId: job.id.toString(), owner: job.owner, name: job.name },
          'refresh.releases: 304 received but no repositories row exists; skipping freshness update',
        );
      }
    }
    return finishJob(job, 'refresh.releases.200', 'releases: 200 ok');
  } catch (e: unknown) {
    return handleReleasesError(e, job, repo);
  }
}

/**
 * Per-facet refresh: hits only the /branches endpoint. Updates
 * repo_branches + branchesFetchedAt + branchesEtag.
 */
async function refreshBranches(job: RefreshJob): Promise<RefreshJobResult> {
  // M31 — repository is no longer joined onto the claimed job; look it up
  // by owner/name. Per-facet writers log a warning and bail if absent.
  const repo = await findRepoByCanonical(job.owner, job.name);
  try {
    const result = await fetchBranchesOnly(
      job.owner,
      job.name,
      repo?.branchesEtag ?? undefined,
    );
    if (!result.notModified) {
      await storeRepoBranches(job.owner, job.name, result.branches, result.etag);
    } else {
      if (repo) {
        await prisma.repository.update({
          where: { id: repo.id },
          data: { branchesFetchedAt: new Date() },
        });
      } else {
        logger.warn(
          { jobId: job.id.toString(), owner: job.owner, name: job.name },
          'refresh.branches: 304 received but no repositories row exists; skipping freshness update',
        );
      }
    }
    return finishJob(job, 'refresh.branches.200', 'branches: 200 ok');
  } catch (e: unknown) {
    return handleBranchesError(e, job, repo);
  }
}

/**
 * Original full-refresh path, unchanged in spirit. Hits /repos/{o}/{n} +
 * /releases + /branches in one call chain.
 *
 * M31 — looks up the Repository row by owner/name at the top. May be null
 * (first-fetch cache-miss path).
 */
async function refreshCore(job: RefreshJob): Promise<RefreshJobResult> {
  // M31 — repository is no longer joined onto the claimed job; look it up
  // by owner/name. `repo` may be null — this is normal for the first-fetch
  // case (GitHub hasn't returned yet, but a job was claimed from the queue).
  const repo = await findRepoByCanonical(job.owner, job.name);

  // Count prior successful refreshes for the aging policy. Done before the
  // fetch so the scheduling decision is based on the count BEFORE this run.
  // M31 — key on owner/name (works whether or not the Repository row exists).
  // M39 perf — the aging policy only distinguishes 0 / 1 / >=2 (aging.ts
  // successDelay), so a COUNT over the whole table is overkill. Reading
  // the last 2 done rows (covered by idx_refresh_jobs_owner_name_status)
  // gives the same tier with a bounded, indexed query.
  const recentDoneRows = await prisma.refreshJob.findMany({
    where: { owner: job.owner, name: job.name, status: 'done' },
    orderBy: { scheduledFor: 'desc' },
    take: 2,
    select: { id: true },
  });
  const refreshCount = recentDoneRows.length;

  // M39 perf — hot-bump override replaces the 24h request_log COUNT
  // (previously a full-table scan per fetch) with a bounded probe: did
  // this repo receive more than HOT_BUMP_PROBE queries in the last
  // 24h? Indexed by idx_request_log_repo_requested, take 11 + 1 so we
  // only ever read 11 rows regardless of real popularity.
  const HOT_BUMP_PROBE = 11;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const recentQueries = await prisma.requestLog.findMany({
    where: { repoRequested: `${job.owner}/${job.name}`, createdAt: { gte: since } },
    select: { id: true },
    take: HOT_BUMP_PROBE,
  });
  const recentQueryCount24h = recentQueries.length >= HOT_BUMP_PROBE ? 11 : recentQueries.length;

  try {
    const result = await fetchRepoCore(job.owner, job.name, repo?.etag ?? undefined);

    if (result.notModified) {
      // 304 — content unchanged. Still counts as a successful refresh.
      // Spec §6.4: update last_fetched_at even on 304 (proves the cache is
      // still fresh; no other fields touched). M31 — only update if the
      // row exists (304-without-row is unusual but possible if the row
      // was deleted between job enqueue and fetch).
      if (repo) {
        await prisma.repository.update({
          where: { id: repo.id },
          data: { lastFetchedAt: new Date() },
        });
      } else {
        logger.warn(
          { jobId: job.id.toString(), owner: job.owner, name: job.name },
          'refresh: 304 received but no repositories row exists; skipping lastFetchedAt update',
        );
      }
      const delay = nextDelay(refreshCount, recentQueryCount24h);
      await prisma.refreshJob.update({
        where: { id: job.id },
        data: {
          status: 'done',
          lockedUntil: null,
          scheduledFor: new Date(Date.now() + delay.ms),
          lastError: null,
        },
      });
      logger.info(
        { jobId: job.id.toString(), owner: job.owner, name: job.name },
        'refresh: 304 not modified',
      );
      return { status: 'done' };
    }

    if (result.data === undefined) {
      // Defensive: fetchRepoCore contract guarantees either data or notModified.
      throw new Error('fetchRepoCore returned neither data nor notModified');
    }

    const metadata = parseRepoResponse(
      result.data,
      result.releases ?? [],
      result.branches ?? [],
      {
        languages: result.languages,
        contributors: result.contributors,
        tags: result.tags,
        readme: result.readme,
        readmeMaxChars: env.GITHUB_README_MAX_CHARS,
      },
    );
    // M31 — storeRepoMetadata handles both create (no row yet) and update
    // (row already exists) internally via findRepoByCanonical → createRepo /
    // updateRepo split.
    //
    // M32.7.8 — pass `releases` + `branches` through so the child
    // `repo_releases` / `repo_branches` tables mirror the metadata JSON.
    // Without this, legacy-path (M27_REFRESH_BY_KIND=false) refreshes
    // only wrote metadata, leaving the child tables empty and breaking
    // the read path that joins them.
    await storeRepoMetadata({
      owner: job.owner,
      name: job.name,
      node: result.data,
      metadata,
      ...(result.releases !== undefined ? { releases: result.releases } : {}),
      ...(result.branches !== undefined ? { branches: result.branches } : {}),
      ...(result.etag !== undefined ? { etag: result.etag } : {}),
      fetchStatus: 'ok',
    });

    const delay = nextDelay(refreshCount, recentQueryCount24h);
    await prisma.refreshJob.update({
      where: { id: job.id },
      data: {
        status: 'done',
        lockedUntil: null,
        scheduledFor: new Date(Date.now() + delay.ms),
        lastError: null,
      },
    });
    logger.info(
      { jobId: job.id.toString(), owner: job.owner, name: job.name },
      'refresh: 200 ok',
    );
    return { status: 'done' };
  } catch (e: unknown) {
    void recordRequest({
      endpoint: 'refresh',
      repoRequested: `${job.owner}/${job.name}`,
      cacheHit: false,
      durationMs: 0,
      statusCode: 502, // upstream abstraction; the actual code lives in handleError
      errorKind: classifyError(e),
      lastError: e instanceof Error ? e.message : String(e),
    }).catch((err: unknown) => logger.error({ err }, 'refresh-one: request log failed'));
    return handleError(e, job);
  }
}

/**
 * Shared post-success bookkeeping. Reschedules the job using the
 * standard aging policy and marks it done. Used by the per-facet paths
 * which don't compute the refreshCount / hot-bump on their own
 * (those are core-only heuristics).
 */
async function finishJob(
  job: RefreshJob,
  auditAction: string,
  logMsg: string,
): Promise<RefreshJobResult> {
  await prisma.refreshJob.update({
    where: { id: job.id },
    data: {
      status: 'done',
      lockedUntil: null,
      scheduledFor: new Date(Date.now() + 60_000), // per-facet jobs reschedule at 1m baseline
      lastError: null,
    },
  });
  void writeAudit({
    action: auditAction,
    targetType: 'refresh_job',
    targetId: job.id.toString(),
    metadata: {
      kind: job.kind,
      // M31 — repositoryId may be null (queue-on-miss, first fetch). Audit
      // captures whatever's set; consumers should rely on owner/name for
      // stable identification.
      ...(job.repositoryId !== null ? { repositoryId: job.repositoryId.toString() } : {}),
      owner: job.owner,
      name: job.name,
    },
  });
  logger.info(
    { jobId: job.id.toString(), owner: job.owner, name: job.name, kind: job.kind },
    logMsg,
  );
  return { status: 'done' };
}

/**
 * Per-facet error path. Most logic mirrors handleError but the
 * terminal-failure semantics are deliberately different: a 404 on
 * /releases (e.g. GitHub changed the API) just disables the per-facet
 * job (we keep core running) rather than poisoning the whole repo.
 */
async function handleReleasesError(
  e: unknown,
  job: RefreshJob,
  repo: Repository | null,
): Promise<RefreshJobResult> {
  return handlePerFacetError(e, job, repo, 'releases');
}

async function handleBranchesError(
  e: unknown,
  job: RefreshJob,
  repo: Repository | null,
): Promise<RefreshJobResult> {
  return handlePerFacetError(e, job, repo, 'branches');
}

async function handlePerFacetError(
  e: unknown,
  job: RefreshJob,
  repo: Repository | null,
  facet: 'releases' | 'branches',
): Promise<RefreshJobResult> {
  // Transient 5xx / 429 / pool exhausted — retry on the standard
  // 30s window without incrementing attempts (we don't want a
  // transient GitHub outage to count toward the 5-strike terminal
  // threshold for releases/branches).
  if (e instanceof GitHubError && e.httpStatus === 429) {
    await prisma.refreshJob.update({
      where: { id: job.id },
      data: {
        status: 'pending',
        lockedUntil: null,
        scheduledFor: new Date(Date.now() + TRANSIENT_RESCHEDULE_MS),
        lastError: e.message,
      },
    });
    return { status: 'pending' };
  }
  if (e instanceof GitHubError && e.httpStatus >= 500) {
    await prisma.refreshJob.update({
      where: { id: job.id },
      data: {
        status: 'pending',
        lockedUntil: null,
        scheduledFor: new Date(Date.now() + FIVE_S_SERVER_ERROR_RESCHEDULE_MS),
        lastError: e.message,
      },
    });
    return { status: 'pending' };
  }
  if (e instanceof GitHubUnavailable) {
    await prisma.refreshJob.update({
      where: { id: job.id },
      data: {
        status: 'pending',
        lockedUntil: null,
        scheduledFor: new Date(Date.now() + unavailableDelayMs(e)),
        lastError: e.message,
      },
    });
    return { status: 'pending' };
  }
  // 404 on /releases or /branches — likely a deprecated API path.
  // Mark the job failed but DON'T poison the repo (other facets keep
  // working). Operator sees a `refresh.{facet}_404` audit row.
  //
  // M27.5.b — write `lastError: 'not_found: <status> <message>'` so
  // the per-facet sweep's `refreshJobs.none` clause (sweep.ts) can
  // detect this row and skip re-enqueueing the same facet job on
  // the next cadence window. Mirrors the M32.7.9 negative-cache
  // contract used by the core path below; without the prefix the
  // sweep has no marker to filter on and re-enqueues the same
  // facet forever, burning pool quota against a 404 every 24h.
  if (e instanceof NotFoundError || (e instanceof GitHubError && e.httpStatus === 404)) {
    const httpStatus = e instanceof AppError ? e.httpStatus : 404;
    const negativeCacheError = `not_found: ${httpStatus} ${e.message}`;
    await prisma.refreshJob.update({
      where: { id: job.id },
      data: {
        status: 'failed',
        lockedUntil: null,
        lastError: negativeCacheError,
      },
    });
    void writeAudit({
      action: `refresh.${facet}.404`,
      targetType: 'refresh_job',
      targetId: job.id.toString(),
      metadata: { facet, owner: job.owner, name: job.name, message: e.message },
    });
    return { status: 'failed', error: negativeCacheError };
  }
  // Anything else — bounded retry. Increment attempts and go terminal after
  // 5 consecutive unexpected failures (never retry forever).
  const message = e instanceof AppError ? e.message : e instanceof Error ? e.message : String(e);
  const attempts = job.attempts + 1;
  const terminal = attempts >= 5;
  await prisma.refreshJob.update({
    where: { id: job.id },
    data: {
      status: terminal ? 'failed' : 'pending',
      lockedUntil: null,
      scheduledFor: new Date(Date.now() + nextDelay(attempts, -1).ms),
      lastError: message,
      attempts,
    },
  });
  if (terminal) {
    logger.warn(
      { jobId: job.id.toString(), facet, attempts, err: message },
      `refresh.${facet}: unexpected error escalation, status=failed`,
    );
    return { status: 'failed', error: message };
  }
  logger.warn(
    { jobId: job.id.toString(), facet, attempts, err: message },
    `refresh.${facet}: unexpected error, will retry`,
  );
  return { status: 'pending' };
}

/**
 * Core error path. M31 — the `repo` parameter is dropped: failure paths
 * (404 / 410 / 403) no longer touch the `repositories` row, and the
 * refresh_job's owner/name are the only stable identifiers we need.
 */
async function handleError(
  e: unknown,
  job: RefreshJob,
): Promise<RefreshJobResult> {
  // 404 / 410 — repo missing or gone. M32.7.9 contract change:
  // DELETE the `repositories` row (releases / branches child tables
  // cascade onDelete) so the cache stays clean of phantom data, and
  // write a terminal `refresh_jobs` row with status='failed' +
  // lastError='not_found: <code> ...' as the negative cache. The
  // scheduler's claimBatch only picks up status='pending', so a
  // failed row is never re-claimed automatically — admin must
  // enqueueManualRefresh to retry.
  //
  // Subsequent lookupRepo calls see the negative cache via
  // `findNotFoundJob` (src/lib/cache/lookup.ts) and return
  // fetch_status='not_found' directly without re-enqueueing — fixes
  // the "fresh public-form submit for a deleted repo re-fetches
  // forever" loop.
  if (
    e instanceof NotFoundError ||
    (e instanceof GitHubError && (e.httpStatus === 404 || e.httpStatus === 410))
  ) {
    const attempts = job.attempts + 1;
    const httpStatus = e instanceof AppError ? e.httpStatus : 404;
    const message = e.message;
    const negativeCacheError = `not_found: ${httpStatus} ${message}`;
    // scheduledFor pushed +1y as belt-and-suspenders. claimBatch's
    // `WHERE status='pending'` already excludes failed rows, but a
    // far-future timestamp guarantees safety even if the scheduler
    // filter is ever loosened.
    const farFuture = new Date(Date.now() + 365 * 24 * 60 * 60_000);
    try {
      await prisma.$transaction(async (tx) => {
        // The 1.0 schema declares refresh_jobs.repository_id ->
        // repositories.id as ON DELETE RESTRICT. Clear the pointer on
        // EVERY refresh_job referencing this repository (this job plus
        // sibling core/facet jobs), otherwise delete() fails with an FK
        // violation and this catch block below bounces the job back to
        // `pending` forever — the "non-existent repo stays in the queue"
        // loop.
        const repoRow = await tx.repository.findUnique({
          where: { owner_name: { owner: job.owner, name: job.name } },
          select: { id: true },
        });
        if (repoRow) {
          await tx.refreshJob.updateMany({
            where: { repositoryId: repoRow.id },
            data: { repositoryId: null },
          });
          // DELETE the repositories row (releases / branches cascade).
          await tx.repository.delete({ where: { id: repoRow.id } });
        }
        // Mark this job terminal + negative-cached. Runs last so the
        // sibling updateMany above cannot overwrite the terminal state.
        await tx.refreshJob.update({
          where: { id: job.id },
          data: {
            repositoryId: null,
            status: 'failed',
            lockedUntil: null,
            scheduledFor: farFuture,
            lastError: negativeCacheError,
            attempts,
          },
        });
        // Once GitHub says the repo does not exist, take any duplicate
        // queued jobs for the same owner/name out of the queue too —
        // they would only re-hit the same 404. They keep the
        // `not_found:` marker so findNotFoundJob() keeps short-circuiting.
        await tx.refreshJob.updateMany({
          where: {
            owner: job.owner,
            name: job.name,
            id: { not: job.id },
            status: { in: ['pending', 'in_progress'] },
          },
          data: {
            repositoryId: null,
            status: 'failed',
            lockedUntil: null,
            scheduledFor: farFuture,
            lastError: negativeCacheError,
          },
        });
      });
    } catch (storeErr: unknown) {
      // If the terminal write fails (DB hiccup), fall through to the
      // legacy retry loop so we get another shot — better than losing
      // the 404 evidence entirely.
      logger.error(
        { err: storeErr, owner: job.owner, name: job.name },
        'failed to persist not_found negative cache; will retry',
      );
      const delay = nextDelay(attempts, -1); // failure mode
      await prisma.refreshJob.update({
        where: { id: job.id },
        data: {
          status: 'pending',
          lockedUntil: null,
          scheduledFor: new Date(Date.now() + delay.ms),
          lastError: message,
          attempts,
        },
      });
      return { status: 'pending' };
    }
    await writeAudit({
      action: 'repo_not_found',
      targetType: 'repository',
      targetId: `${job.owner}/${job.name}`,
      metadata: { attempts, message, kind: 'not_found', httpStatus },
    });
    logger.warn(
      { jobId: job.id.toString(), owner: job.owner, name: job.name, attempts, httpStatus },
      'refresh: 404/410 terminal, repositories row deleted, refresh_job negative-cached',
    );
    return { status: 'done' };
  }

  // 403 — terminal. Admin must intervene.
  // M31 — DO NOT call storeRepoMetadata here. Failure is recorded on the
  // refresh_jobs row + audit log only.
  if (e instanceof GitHubError && e.httpStatus === 403) {
    await writeAudit({
      action: 'repo_forbidden',
      targetType: 'repository',
      targetId: `${job.owner}/${job.name}`,
      metadata: { status: 403, message: e.message },
    });
    await prisma.refreshJob.update({
      where: { id: job.id },
      data: {
        status: 'failed',
        lockedUntil: null,
        lastError: e.message,
      },
    });
    logger.warn(
      { jobId: job.id.toString(), owner: job.owner, name: job.name },
      'refresh: 403 forbidden, terminal',
    );
    return { status: 'failed', error: e.message };
  }

  // 429 — rate limited. Transient, no attempt increment.
  if (e instanceof GitHubError && e.httpStatus === 429) {
    await prisma.refreshJob.update({
      where: { id: job.id },
      data: {
        status: 'pending',
        lockedUntil: null,
        scheduledFor: new Date(Date.now() + TRANSIENT_RESCHEDULE_MS),
        lastError: e.message,
      },
    });
    logger.info(
      { jobId: job.id.toString(), owner: job.owner, name: job.name },
      'refresh: 429 rate limited, will retry in 30s',
    );
    return { status: 'pending' };
  }

  // 5xx — server error. Transient, no attempt increment.
  if (e instanceof GitHubError && e.httpStatus >= 500) {
    await prisma.refreshJob.update({
      where: { id: job.id },
      data: {
        status: 'pending',
        lockedUntil: null,
        scheduledFor: new Date(Date.now() + FIVE_S_SERVER_ERROR_RESCHEDULE_MS),
        lastError: e.message,
      },
    });
    logger.info(
      { jobId: job.id.toString(), owner: job.owner, name: job.name, status: e.httpStatus },
      'refresh: 5xx, will retry in 5s',
    );
    return { status: 'pending' };
  }

  // Pool exhausted or network down. Transient.
  if (e instanceof GitHubUnavailable) {
    await prisma.refreshJob.update({
      where: { id: job.id },
      data: {
        status: 'pending',
        lockedUntil: null,
        scheduledFor: new Date(Date.now() + unavailableDelayMs(e)),
        lastError: e.message,
      },
    });
    logger.info(
      { jobId: job.id.toString(), owner: job.owner, name: job.name, waitMs: unavailableDelayMs(e) },
      'refresh: github unavailable, waiting until a token is available',
    );
    return { status: 'pending' };
  }

  // Anything else — hard error. Increment attempts, run failure ladder.
  const attempts = job.attempts + 1;
  const message = e instanceof AppError ? e.message : e instanceof Error ? e.message : String(e);
  const delay = nextDelay(attempts, -1);
  const terminal = attempts >= 5;
  await prisma.refreshJob.update({
    where: { id: job.id },
    data: {
      status: terminal ? 'failed' : 'pending',
      lockedUntil: null,
      scheduledFor: new Date(Date.now() + delay.ms),
      lastError: message,
      attempts,
    },
  });
  if (terminal) {
    // 5 consecutive unexpected errors — also escalate. Spec doesn't say what
    // action string to use, so reuse the 404 escalation symbol.
    await writeAudit({
      action: ESCALATION_AUDIT_ACTION,
      targetType: 'repository',
      targetId: `${job.owner}/${job.name}`,
      metadata: { attempts, message, kind: 'unexpected' },
    });
    logger.warn(
      { jobId: job.id.toString(), owner: job.owner, name: job.name, attempts },
      'refresh: unexpected error escalation, status=failed',
    );
    return { status: 'failed', error: message };
  }
  logger.info(
    { jobId: job.id.toString(), owner: job.owner, name: job.name, attempts },
    'refresh: unexpected error, will retry',
  );
  return { status: 'pending' };
}
