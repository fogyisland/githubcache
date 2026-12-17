import { GitHubError, GitHubUnavailable, NotFoundError } from '@/lib/errors';
import { logger } from '@/lib/logger';
import {
  pickToken,
  recordUsage,
  getBackoff,
  initPool,
  markTokenInvalid,
  nextAvailableAt,
} from '@/lib/github/pool';
import { recordGithubCall } from '@/lib/admin/github-request-volume';
import { env } from '@/lib/config/env';
import {
  parseBranch,
  parseContributors,
  parseLanguages,
  parseReadme,
  parseRelease,
  parseTags,
  type BranchProjection,
  type ContributorProjection,
  type LanguageBreakdownItem,
  type ReadmeProjection,
  type ReleaseProjection,
  type TagProjection,
} from '@/lib/github/fields';

let poolInitPromise: Promise<void> | null = null;

async function ensurePoolInitialized(): Promise<void> {
  if (!poolInitPromise) {
    poolInitPromise = initPool().catch((e: unknown) => {
      poolInitPromise = null; // allow retry on next call
      throw e;
    });
  }
  return poolInitPromise;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const MAX_ATTEMPTS = 3;

/** Build the "pool unavailable" error carrying the earliest retry time. */
function poolUnavailable(message: string): GitHubUnavailable {
  return new GitHubUnavailable(message, nextAvailableAt());
}

/**
 * Shared classification of an Octokit failure inside a fetch retry loop.
 *
 * Returns normally => the caller should `continue` (try the next token /
 * attempt). Throws => terminal for this call, no further retries:
 *   - 404 / 410  -> NotFoundError (repo gone; never retried)
 *   - 401        -> token is dead: dropped from pool + disabled, then rotate
 *   - 403 + remaining=0 -> token exhausted, rotate (quota wait handled by pool)
 *   - other 403  -> GitHubError 403 (terminal)
 *   - 429        -> backoff then retry
 *   - 5xx        -> short sleep then retry
 *   - anything else -> GitHubError (no blind retry)
 */
async function handleGithubFailure(
  e: unknown,
  picked: { id: bigint },
  attempt: number,
  owner: string,
  name: string,
): Promise<void> {
  const err = e as {
    status?: number;
    message?: string;
    response?: { headers?: Record<string, string | undefined> };
  };
  const status = err?.status;

  if (status === 404 || status === 410) {
    throw new NotFoundError(`Repo ${owner}/${name} not found`, status);
  }

  if (status === 401) {
    await markTokenInvalid(picked.id, err.message ?? 'bad credentials');
    return; // rotate to another token (if none left, pickToken() -> null)
  }

  if (status === 403) {
    const remainingRaw = err.response?.headers?.['x-ratelimit-remaining'];
    const remaining =
      remainingRaw !== undefined ? Number.parseInt(remainingRaw, 10) : NaN;
    if (remaining === 0) {
      const resetRaw = err.response?.headers?.['x-ratelimit-reset'];
      const reset = resetRaw !== undefined ? Number.parseInt(resetRaw, 10) : 0;
      if (Number.isFinite(reset) && reset > 0) {
        await recordUsage(picked.id, 0, reset);
      }
      logger.warn(
        { tokenId: picked.id.toString(), attempt, resetAt: reset },
        'github token exhausted, rotating',
      );
      return;
    }
    throw new GitHubError('GH_FORBIDDEN', 403, err.message ?? 'forbidden');
  }

  if (status === 429) {
    const backoffMs = getBackoff();
    logger.warn({ backoffMs, attempt }, 'github rate limited, backing off');
    await sleep(backoffMs);
    return;
  }

  if (status !== undefined && status >= 500) {
    await sleep(1000);
    return;
  }

  logger.error({ err, attempt }, 'unexpected github error');
  throw new GitHubError('GH_ERROR', status ?? 500, err?.message ?? 'unknown');
}

/**
 * Slim projection of a GitHub release — only the fields we store in metadata.
 * Kept as a named re-export of the shared `ReleaseProjection` so existing
 * imports (`@/lib/github/client`) keep working.
 */
export type ReleaseSummary = ReleaseProjection;

/**
 * Slim projection of a GitHub branch — only name + protection + head SHA.
 */
export type BranchSummary = BranchProjection;

const MAX_RELEASES = 10;
const MAX_BRANCHES = 20;
const MAX_CONTRIBUTORS = 10;
const MAX_TAGS = 20;

/**
 * Map a raw GitHub release object to the metadata projection.
 */
function toReleaseSummary(raw: unknown): ReleaseSummary {
  return parseRelease(raw);
}

/**
 * Map a raw GitHub branch object to the metadata projection.
 */
function toBranchSummary(raw: unknown): BranchSummary {
  return parseBranch(raw);
}

type SecondaryEndpoint =
  | 'releases'
  | 'branches'
  | 'languages'
  | 'contributors'
  | 'tags'
  | 'readme';

type SettledValue<T> = { ok: true; value: T } | { ok: false };

/**
 * Run one secondary GitHub call + log it to `github_request_events`.
 * Never throws: failures are logged as warnings (404 => debug, since e.g. a
 * repo without a README is routine) and surface as `{ ok: false }`.
 */
async function settleSecondary<T>(
  endpoint: SecondaryEndpoint,
  owner: string,
  name: string,
  call: () => Promise<T>,
): Promise<SettledValue<T>> {
  try {
    const value = await call();
    await recordGithubCall(endpoint, null, 200).catch((e: unknown) =>
      logger.warn({ err: e }, `github_request_events insert failed (${endpoint})`),
    );
    return { ok: true, value };
  } catch (reason: unknown) {
    const status = (reason as { status?: number })?.status;
    if (status === 404) {
      logger.debug(
        { owner, name, endpoint },
        `github ${endpoint} returned 404; storing empty`,
      );
    } else {
      logger.warn(
        { err: reason, owner, name, endpoint },
        `github ${endpoint} failed; storing empty`,
      );
    }
    return { ok: false };
  }
}

export interface VersionExtras {
  releases: ReleaseSummary[];
  branches: BranchSummary[];
  languages: LanguageBreakdownItem[];
  contributors: ContributorProjection[];
  tags: TagProjection[];
  readme: ReadmeProjection | null;
}

/**
 * Fetch releases, branches, and the optional secondary endpoints
 * (languages / contributors / tags / README) concurrently via the same token
 * that just did the main GET. Every call is non-fatal: failures are caught,
 * logged, and surfaced as empty arrays / null so a flaky secondary call
 * doesn't poison the whole refresh.
 *
 * The optional endpoints are individually controlled by `GITHUB_FETCH_*`
 * environment switches (all default ON).
 */
async function fetchVersionExtras(
  octokit: import('@octokit/rest').Octokit,
  owner: string,
  name: string,
): Promise<VersionExtras> {
  const fetchLanguages = env.GITHUB_FETCH_LANGUAGES;
  const fetchContributors = env.GITHUB_FETCH_CONTRIBUTORS;
  const fetchTags = env.GITHUB_FETCH_TAGS;
  const fetchReadme = env.GITHUB_FETCH_README;

  const [releasesRes, branchesRes, languagesRes, contributorsRes, tagsRes, readmeRes] =
    await Promise.all([
      settleSecondary<unknown[]>('releases', owner, name, async () => {
        const res = await octokit.repos.listReleases({
          owner,
          repo: name,
          per_page: MAX_RELEASES,
        });
        return res.data as unknown[];
      }),
      settleSecondary<unknown[]>('branches', owner, name, async () => {
        const res = await octokit.repos.listBranches({
          owner,
          repo: name,
          per_page: MAX_BRANCHES,
        });
        return res.data as unknown[];
      }),
      fetchLanguages
        ? settleSecondary<unknown>('languages', owner, name, async () => {
            const res = await octokit.repos.listLanguages({ owner, repo: name });
            return res.data as unknown;
          })
        : Promise.resolve<SettledValue<unknown>>({ ok: false }),
      fetchContributors
        ? settleSecondary<unknown>('contributors', owner, name, async () => {
            const res = await octokit.repos.listContributors({
              owner,
              repo: name,
              per_page: MAX_CONTRIBUTORS,
            });
            return res.data as unknown;
          })
        : Promise.resolve<SettledValue<unknown>>({ ok: false }),
      fetchTags
        ? settleSecondary<unknown>('tags', owner, name, async () => {
            const res = await octokit.repos.listTags({
              owner,
              repo: name,
              per_page: MAX_TAGS,
            });
            return res.data as unknown;
          })
        : Promise.resolve<SettledValue<unknown>>({ ok: false }),
      fetchReadme
        ? settleSecondary<unknown>('readme', owner, name, async () => {
            const res = await octokit.repos.getReadme({ owner, repo: name });
            return res.data as unknown;
          })
        : Promise.resolve<SettledValue<unknown>>({ ok: false }),
    ]);

  const releases = releasesRes.ok
    ? (Array.isArray(releasesRes.value) ? releasesRes.value : []).map(toReleaseSummary)
    : [];
  const branches = branchesRes.ok
    ? (Array.isArray(branchesRes.value) ? branchesRes.value : []).map(toBranchSummary)
    : [];
  const languages = languagesRes.ok ? parseLanguages(languagesRes.value) : [];
  const contributors =
    contributorsRes.ok && Array.isArray(contributorsRes.value)
      ? parseContributors(contributorsRes.value)
      : [];
  const tags =
    tagsRes.ok && Array.isArray(tagsRes.value) ? parseTags(tagsRes.value) : [];
  const readme = readmeRes.ok
    ? parseReadme(readmeRes.value, env.GITHUB_README_MAX_CHARS)
    : null;

  return { releases, branches, languages, contributors, tags, readme };
}

// -----------------------------------------------------------------------------
// M27.4 — per-facet fetchers. `fetchReleasesOnly` and `fetchBranchesOnly`
// hit a single list endpoint each, with the same token-pick + retry +
// rate-limit-record logic as `fetchRepoCore`. The /repos/{o}/{n} core
// fetch is NOT done; callers asking for releases-only get releases.
// -----------------------------------------------------------------------------

export interface FetchReleasesResult {
  releases: ReleaseSummary[];
  etag?: string;
  notModified?: boolean;
}

export interface FetchBranchesResult {
  branches: BranchSummary[];
  etag?: string;
  notModified?: boolean;
}

export async function fetchReleasesOnly(
  owner: string,
  name: string,
  etag?: string,
): Promise<FetchReleasesResult> {
  await ensurePoolInitialized();
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const picked = pickToken();
    if (!picked) {
      throw poolUnavailable(
        'no github tokens available (all exhausted or pool not initialized)',
      );
    }
    try {
      const res = await picked.octokit.repos.listReleases({
        owner,
        repo: name,
        per_page: MAX_RELEASES,
        ...(etag !== undefined ? { headers: { 'If-None-Match': etag } } : {}),
      });
      const responseEtag = res.headers.etag;
      const remainingRaw = res.headers['x-ratelimit-remaining'];
      const resetRaw = res.headers['x-ratelimit-reset'];
      if (remainingRaw !== undefined && resetRaw !== undefined) {
        const remaining = Number.parseInt(remainingRaw, 10);
        const reset = Number.parseInt(resetRaw, 10);
        if (Number.isFinite(remaining) && Number.isFinite(reset) && reset > 0) {
          await recordUsage(picked.id, remaining, reset);
        }
      }

      // M32.7.6 — log upstream call for the /admin chart.
      await recordGithubCall('releases', picked.id, 200).catch((e: unknown) =>
        logger.warn({ err: e, fn: 'fetchReleasesOnly' }, 'github_request_events insert failed'),
      );

      // Octokit returns 200 typed-narrow; the underlying axios call
      // can still be 304 when the If-None-Match header is honored.
      const status = (res as { status?: number }).status;
      if (status === 304) {
        return {
          releases: [],
          ...(responseEtag ? { etag: responseEtag } : {}),
          notModified: true,
        };
      }
      const releases = (res.data as unknown[]).map(toReleaseSummary);
      return {
        releases,
        ...(responseEtag ? { etag: responseEtag } : {}),
      };
    } catch (e: unknown) {
      lastError = e;
      if ((e as { status?: number })?.status === 304) {
        return { releases: [], ...(etag ? { etag } : {}), notModified: true };
      }
      await handleGithubFailure(e, picked, attempt, owner, name);
    }
  }
  throw poolUnavailable(
    `fetchReleasesOnly: exhausted retries: ${(lastError as Error)?.message ?? 'unknown'}`,
  );
}

export async function fetchBranchesOnly(
  owner: string,
  name: string,
  etag?: string,
): Promise<FetchBranchesResult> {
  await ensurePoolInitialized();
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const picked = pickToken();
    if (!picked) {
      throw poolUnavailable(
        'no github tokens available (all exhausted or pool not initialized)',
      );
    }
    try {
      const res = await picked.octokit.repos.listBranches({
        owner,
        repo: name,
        per_page: MAX_BRANCHES,
        ...(etag !== undefined ? { headers: { 'If-None-Match': etag } } : {}),
      });
      const responseEtag = res.headers.etag;
      const remainingRaw = res.headers['x-ratelimit-remaining'];
      const resetRaw = res.headers['x-ratelimit-reset'];
      if (remainingRaw !== undefined && resetRaw !== undefined) {
        const remaining = Number.parseInt(remainingRaw, 10);
        const reset = Number.parseInt(resetRaw, 10);
        if (Number.isFinite(remaining) && Number.isFinite(reset) && reset > 0) {
          await recordUsage(picked.id, remaining, reset);
        }
      }

      // M32.7.6 — log upstream call for the /admin chart.
      await recordGithubCall('branches', picked.id, 200).catch((e: unknown) =>
        logger.warn({ err: e, fn: 'fetchBranchesOnly' }, 'github_request_events insert failed'),
      );

      const status = (res as { status?: number }).status;
      if (status === 304) {
        return {
          branches: [],
          ...(responseEtag ? { etag: responseEtag } : {}),
          notModified: true,
        };
      }
      const branches = (res.data as unknown[]).map(toBranchSummary);
      return {
        branches,
        ...(responseEtag ? { etag: responseEtag } : {}),
      };
    } catch (e: unknown) {
      lastError = e;
      if ((e as { status?: number })?.status === 304) {
        return { branches: [], ...(etag ? { etag } : {}), notModified: true };
      }
      await handleGithubFailure(e, picked, attempt, owner, name);
    }
  }
  throw poolUnavailable(
    `fetchBranchesOnly: exhausted retries: ${(lastError as Error)?.message ?? 'unknown'}`,
  );
}

export interface FetchRepoCoreResult {
  data?: unknown;
  etag?: string;
  notModified?: boolean;
  /**
   * Top-N releases (most recent first). Set on 200 only — omitted on 304 to
   * avoid 2 extra API calls per cache hit.
   */
  releases?: ReleaseSummary[];
  /**
   * Top-N branches (alphabetical / default order from GitHub). Set on 200 only.
   */
  branches?: BranchSummary[];
  /** Language byte breakdown. Set on 200 only. */
  languages?: LanguageBreakdownItem[];
  /** Top-N contributors. Set on 200 only. */
  contributors?: ContributorProjection[];
  /** Top-N git tags. Set on 200 only. */
  tags?: TagProjection[];
  /** Decoded README (truncated). Set on 200 only; null when absent. */
  readme?: ReadmeProjection | null;
}

export async function fetchRepoCore(
  owner: string,
  name: string,
  etag?: string,
): Promise<FetchRepoCoreResult> {
  await ensurePoolInitialized();

  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const picked = pickToken();
    if (!picked) {
      throw poolUnavailable(
        'no github tokens available (all exhausted or pool not initialized)',
      );
    }

    try {
      const res = await picked.octokit.repos.get({
        owner,
        repo: name,
        ...(etag !== undefined ? { headers: { 'If-None-Match': etag } } : {}),
      });
      const responseEtag = res.headers.etag ?? undefined;

      // Record rate-limit usage on success
      const remainingRaw = res.headers['x-ratelimit-remaining'];
      const resetRaw = res.headers['x-ratelimit-reset'];
      if (remainingRaw !== undefined && resetRaw !== undefined) {
        const remaining = Number.parseInt(remainingRaw, 10);
        const reset = Number.parseInt(resetRaw, 10);
        if (Number.isFinite(remaining) && Number.isFinite(reset) && reset > 0) {
          await recordUsage(picked.id, remaining, reset);
        }
      }

      // M32.7.6 — log upstream call for the /admin chart. .catch() so a
      // DB hiccup never breaks the GitHub call; cumulative
      // requests_used on github_tokens is unaffected.
      await recordGithubCall('core', picked.id, 200).catch((e: unknown) =>
        logger.warn({ err: e, fn: 'fetchRepoCore' }, 'github_request_events insert failed'),
      );

      // M20.8: also fetch releases, branches, and the optional secondary
      // endpoints (languages / contributors / tags / README) for a richer
      // metadata projection. Non-fatal: a flaky secondary call does NOT
      // poison the whole refresh — we just store empty values.
      const { releases, branches, languages, contributors, tags, readme } =
        await fetchVersionExtras(picked.octokit, owner, name);

      if (responseEtag) {
        return {
          data: res.data,
          etag: responseEtag,
          releases,
          branches,
          languages,
          contributors,
          tags,
          readme,
        };
      }
      return {
        data: res.data,
        releases,
        branches,
        languages,
        contributors,
        tags,
        readme,
      };
    } catch (e: unknown) {
      lastError = e;
      const status = (e as { status?: number })?.status;

      // 304 Not Modified — Octokit throws on 3xx by default. Return notModified
      // so the caller can skip parse+upsert (no extras fetched; saves 2 calls).
      if (status === 304) {
        return etag !== undefined
          ? { notModified: true, etag }
          : { notModified: true };
      }

      // 404/410 -> NotFoundError (immediate), 401 -> drop token + rotate,
      // 403/429/5xx handled in the shared classifier.
      await handleGithubFailure(e, picked, attempt, owner, name);
    }
  }

  throw poolUnavailable(
    `github unreachable after ${MAX_ATTEMPTS} attempts: ${(lastError as Error)?.message ?? 'unknown'}`,
  );
}
