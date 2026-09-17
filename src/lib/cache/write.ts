import { Prisma } from '@prisma/client';
import type { Repository } from '@prisma/client';
import type { FetchStatus } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { findRepoByCanonical, createRepo, updateRepo } from '@/lib/db/repositories';
import { classifyError, recordRequest } from '@/lib/db/request-log';
import { logger } from '@/lib/logger';
import type { ReleaseSummary, BranchSummary } from '@/lib/github/client';
import { withDeadlockRetry } from './retry';

// Schema is frozen (1.0 release, CLAUDE.md) — we cannot widen
// VARCHAR(100) on repo_branches.name or repo_releases.tag. GitHub has
// no length cap on branch or tag names (real-world: stale
// `dependabot/...` branches and `release/<date>/...` tags regularly
// exceed 100 chars), so MySQL would reject the whole createMany batch
// on the first overflowing row. Truncate defensively at the write site;
// the full original value remains in `metadata.branches` /
// `metadata.recentReleases` JSON for readers that need it.
const MAX_BRANCH_NAME_LEN = 100;
const MAX_RELEASE_TAG_LEN = 100;

function truncateForColumn(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

export async function storeRepoMetadata(args: {
  owner: string;
  name: string;
  node: unknown;
  metadata: unknown;
  etag?: string;
  /**
   * Top-N releases returned by GitHub (most recent first). When supplied
   * the per-facet `storeRepoReleases` writer is invoked AFTER the
   * repositories upsert so the child `repo_releases` table mirrors what
   * `metadata.recentReleases` already carries.
   *
   * Why both: legacy read paths consumed `metadata.recentReleases`
   * directly; the M27 read path joins `repo_releases`. Legacy mode
   * (M27_REFRESH_BY_KIND=false — current production default) goes
   * through `refreshCore` → `fetchRepoCore` which already pulled
   * `releases` via `fetchVersionExtras` but never wrote the child
   * table. This arg closes that gap so `/api/v1/repos` returns
   * release data even when only the core refresh path is active.
   */
  releases?: ReleaseSummary[];
  /** Same gap-closing rationale as `releases`, for `repo_branches`. */
  branches?: BranchSummary[];
  fetchStatus: FetchStatus;
  fetchError?: string;
}): Promise<Repository> {
  // M27.4 fix — `metadata` is the source of truth, but the schema also
  // carries indexed flat columns (`stars`, `forks`, `description`, …) so
  // /api/v1/repos reads and `?q=stars>…` filters can hit an index. The
  // per-facet rewrite dropped the field extraction; restore it here with
  // defensive defaults so callers passing partial metadata (e.g. tests
  // with `{ stars: 42 }`) still work.
  const md = (args.metadata ?? {}) as {
    defaultBranch?: string;
    description?: string | null;
    private?: boolean;
    stars?: number;
    forks?: number;
    watchers?: number;
    language?: string | null;
    license?: string | null;
    topics?: unknown;
    homepage?: string | null;
    archived?: boolean;
    createdAt?: string;
    updatedAt?: string;
    pushedAt?: string | null;
  };
  const toBool = (v: unknown): boolean => Boolean(v);
  const toInt = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const toStr = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const toDate = (v: unknown): Date | null => {
    if (typeof v !== 'string' || v === '') return null;
    const d = new Date(v);
    return Number.isFinite(d.getTime()) ? d : null;
  };
  // M31 — split create vs update. Pending refresh_jobs may not have a
  // backing repositories row (GitHub hasn't returned yet). When the first
  // fetch succeeds, we CREATE here; subsequent fetches UPDATE in place.
  let row: Repository;
  try {
    const existing = await findRepoByCanonical(args.owner, args.name);
    const baseData = {
      owner: args.owner,
      name: args.name,
      node: args.node as Prisma.InputJsonValue,
      metadata: args.metadata as Prisma.InputJsonValue,
      defaultBranch: md.defaultBranch ?? 'main',
      description: toStr(md.description),
      private: toBool(md.private),
      stars: toInt(md.stars),
      forks: toInt(md.forks),
      watchers: toInt(md.watchers),
      language: toStr(md.language),
      license: toStr(md.license),
      topics: (Array.isArray(md.topics) ? md.topics : []) as Prisma.InputJsonValue,
      homepage: toStr(md.homepage),
      archived: toBool(md.archived),
      repoCreatedAt: toDate(md.createdAt),
      repoUpdatedAt: toDate(md.updatedAt),
      repoPushedAt: toDate(md.pushedAt),
      etag: args.etag ?? null,
      lastFetchedAt: new Date(),
      fetchStatus: args.fetchStatus,
      fetchError: args.fetchError ?? null,
    };

    // M35 (B方案) — wrap createRepo/updateRepo in withDeadlockRetry so
    // the rare concurrent-worker P2034 deadlock auto-recovers (3 attempts,
    // 100/200/400ms backoff). The inner P2002 fallback stays as-is — it's
    // a different race (different row already written) not a lock conflict.
    row = existing
      ? await withDeadlockRetry(() =>
          updateRepo({
            id: existing.id,
            // Update branch: keep the same create-data fields but allow partial
            // — Prisma's UncheckedUpdateInput type accepts the same shape.
            data: baseData,
          }),
        )
      : await (async () => {
          // M31.1 — the findRepoByCanonical above and the createRepo here
          // are not atomic. If another worker (scheduler tick racing the
          // public-form path, or two scheduler workers after the M31
          // multi-worker upgrade) writes the same (owner, name) between
          // the SELECT and the INSERT, createRepo throws P2002 (unique
          // constraint @@unique([owner, name]) violation). Without this
          // catch the P2002 bubbles up to refresh-one.handleError and
          // escalates the refresh_job to terminal failure — but the row
          // the other worker wrote is already correct. Fall through to
          // updateRepo: re-read the canonical row and apply baseData on
          // top of it. Idempotent merge — both workers end up with the
          // same fields, only the slightly-later timestamp wins.
          try {
            return await withDeadlockRetry(() => createRepo(baseData));
          } catch (e: unknown) {
            if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
              const raced = await findRepoByCanonical(args.owner, args.name);
              if (raced) {
                return await withDeadlockRetry(() => updateRepo({ id: raced.id, data: baseData }));
              }
            }
            throw e;
          }
        })();
    logger.info(
      { owner: args.owner, name: args.name, fetchStatus: args.fetchStatus },
      'repo stored',
    );

    // Mirror releases + branches into the per-facet child tables so the
    // child-table read path stays consistent with the metadata JSON. Both
    // writers are no-ops if the matching array is undefined — the original
    // behavior (legacy callers passing neither) is preserved.
    //
    // Each writer does its own deleteMany + createMany + repositories
    // update, which means `metadata.recentReleases` / `metadata.branches`
    // get re-merged from the same arrays. Result is idempotent — same
    // values written, just twice (once by us, once by the per-facet writer).
    if (args.releases !== undefined) {
      await storeRepoReleases(args.owner, args.name, args.releases);
    }
    if (args.branches !== undefined) {
      await storeRepoBranches(args.owner, args.name, args.branches);
    }

    return row;
  } catch (e: unknown) {
    // M35 — instrument failures for /admin/ingestion-report. Fire-and-
    // forget (no await): instrumentation must not block the failure
    // path that refresh-one.handleError is waiting on. classifyError
    // maps Prisma error codes (P2034 → PRISMA_WRITE) and HTTP status
    // codes into a closed taxonomy the report groups by.
    void recordRequest({
      endpoint: 'cache.write',
      repoRequested: `${args.owner}/${args.name}`,
      cacheHit: false,
      durationMs: 0,
      statusCode: 500,
      errorKind: classifyError(e),
      lastError: e instanceof Error ? e.message : String(e),
    });
    throw e;
  }
}

// -----------------------------------------------------------------------------
// M27.4 — per-facet writers. `storeRepoReleases` and `storeRepoBranches`
// are called by the corresponding per-facet refresh jobs. They:
//   1. Replace the child-table rows wholesale (the API list is the
//      source of truth — no incremental diff).
//   2. Update the per-facet ETag + freshness timestamp on `repositories`.
//   3. Mirror the new data into the legacy `metadata` JSON on
//      `repositories` so the M27.3 off-flag read path keeps returning
//      the same shape (read-merge-write on the JSON blob).
// -----------------------------------------------------------------------------

export async function storeRepoReleases(
  owner: string,
  name: string,
  releases: ReleaseSummary[],
  etag?: string,
): Promise<void> {
  try {
    const repo = await prisma.repository.findUnique({
      where: { owner_name: { owner, name } },
      select: { id: true, metadata: true },
    });
    if (!repo) {
      logger.warn({ owner, name }, 'storeRepoReleases: repo not found');
      return;
    }

    // Read-merge-write the legacy metadata JSON so the off-flag read
    // path (M27.3) still returns releases. We keep the existing core
    // fields and only overwrite the releases-related keys.
    const existing = (repo.metadata ?? {}) as Record<string, unknown>;
    const merged = {
      ...existing,
      latestRelease: releases[0] ?? null,
      recentReleases: releases,
      releaseCount: releases.length,
    };

    // Truncate `tag` to fit VARCHAR(100). Dedupe by truncated value to
    // defend against the rare collision case (two long tags with the
    // same first 100 chars) — the @@unique([repositoryId, tag])
    // constraint would otherwise reject the whole createMany batch.
    const releaseRows: Prisma.RepoReleaseCreateManyInput[] = [];
    const seenTags = new Set<string>();
    let truncatedTagCount = 0;
    for (const r of releases) {
      const tag = truncateForColumn(r.tag_name, MAX_RELEASE_TAG_LEN);
      if (tag.length < r.tag_name.length) truncatedTagCount += 1;
      if (seenTags.has(tag)) continue;
      seenTags.add(tag);
      releaseRows.push({
        repositoryId: repo.id,
        tag,
        name: r.name,
        publishedAt: r.published_at ? new Date(r.published_at) : new Date(),
        prerelease: r.prerelease,
        draft: r.draft,
      });
    }

    await withDeadlockRetry(() =>
      prisma.$transaction([
        prisma.repoRelease.deleteMany({ where: { repositoryId: repo.id } }),
        ...(releaseRows.length > 0 ? [prisma.repoRelease.createMany({ data: releaseRows })] : []),
        prisma.repository.update({
          where: { id: repo.id },
          data: {
            releasesFetchedAt: new Date(),
            ...(etag !== undefined ? { releasesEtag: etag } : {}),
            metadata: merged as unknown as Prisma.InputJsonValue,
          },
        }),
      ]),
    );
    if (truncatedTagCount > 0) {
      logger.warn(
        { owner, name, truncatedTagCount, total: releases.length },
        'repo releases: some tags exceeded VARCHAR(100), truncated',
      );
    }
    logger.info({ owner, name, count: releaseRows.length }, 'repo releases stored');
  } catch (e: unknown) {
    // M35 — instrument failures for /admin/ingestion-report.
    void recordRequest({
      endpoint: 'cache.write',
      repoRequested: `${owner}/${name}`,
      cacheHit: false,
      durationMs: 0,
      statusCode: 500,
      errorKind: classifyError(e),
      lastError: e instanceof Error ? e.message : String(e),
    });
    throw e;
  }
}

export async function storeRepoBranches(
  owner: string,
  name: string,
  branches: BranchSummary[],
  etag?: string,
): Promise<void> {
  try {
    const repo = await prisma.repository.findUnique({
      where: { owner_name: { owner, name } },
      select: { id: true, metadata: true },
    });
    if (!repo) {
      logger.warn({ owner, name }, 'storeRepoBranches: repo not found');
      return;
    }

    const existing = (repo.metadata ?? {}) as Record<string, unknown>;
    const merged = { ...existing, branches };

    // Truncate `name` to fit VARCHAR(100). Dedupe by truncated value to
    // defend against the rare collision case (two long branch names
    // with the same first 100 chars) — the @@unique([repositoryId,
    // name]) constraint would otherwise reject the whole createMany
    // batch. Real-world examples that overflow:
    //   - grafana/grafana: stale `dependabot/npm_and_yarn/...` branches
    //     where the package+version path exceeds 100 chars
    //   - microsoft/* repos: similar dependabot cruft
    const branchRows: Prisma.RepoBranchCreateManyInput[] = [];
    const seenNames = new Set<string>();
    let truncatedNameCount = 0;
    for (const b of branches) {
      const nm = truncateForColumn(b.name, MAX_BRANCH_NAME_LEN);
      if (nm.length < b.name.length) truncatedNameCount += 1;
      if (seenNames.has(nm)) continue;
      seenNames.add(nm);
      branchRows.push({
        repositoryId: repo.id,
        name: nm,
        protected: b.protected,
        lastCommitSha: b.commit_sha,
      });
    }

    await withDeadlockRetry(() =>
      prisma.$transaction([
        prisma.repoBranch.deleteMany({ where: { repositoryId: repo.id } }),
        ...(branchRows.length > 0 ? [prisma.repoBranch.createMany({ data: branchRows })] : []),
        prisma.repository.update({
          where: { id: repo.id },
          data: {
            branchesFetchedAt: new Date(),
            ...(etag !== undefined ? { branchesEtag: etag } : {}),
            metadata: merged as unknown as Prisma.InputJsonValue,
          },
        }),
      ]),
    );
    if (truncatedNameCount > 0) {
      logger.warn(
        { owner, name, truncatedNameCount, total: branches.length },
        'repo branches: some names exceeded VARCHAR(100), truncated',
      );
    }
    logger.info({ owner, name, count: branchRows.length }, 'repo branches stored');
  } catch (e: unknown) {
    // M35 — instrument failures for /admin/ingestion-report.
    void recordRequest({
      endpoint: 'cache.write',
      repoRequested: `${owner}/${name}`,
      cacheHit: false,
      durationMs: 0,
      statusCode: 500,
      errorKind: classifyError(e),
      lastError: e instanceof Error ? e.message : String(e),
    });
    throw e;
  }
}
