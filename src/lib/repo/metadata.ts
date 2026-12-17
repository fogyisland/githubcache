/**
 * Helpers for reading metadata stored by `parseRepoResponse`.
 *
 * The cache stores the *parsed* shape (see @/lib/github/fields), not raw
 * GitHub API responses. Detail / lookup-result components read these fields
 * via the helpers below so they keep working when parseRepoResponse evolves.
 */

import type { QueryResult } from '@/lib/cache/lookup';

interface ParsedLicense {
  name?: unknown;
  spdx_id?: unknown;
}

export interface ParsedRepoMetadata {
  name?: unknown;
  fullName?: unknown;
  full_name?: unknown;
  htmlUrl?: unknown;
  html_url?: unknown;
  cloneUrl?: unknown;
  clone_url?: unknown;
  sshUrl?: unknown;
  ssh_url?: unknown;
  description?: unknown;
  private?: unknown;
  visibility?: unknown;
  fork?: unknown;
  isTemplate?: unknown;
  defaultBranch?: unknown;
  stars?: unknown;
  forks?: unknown;
  watchers?: unknown;
  openIssues?: unknown;
  networkCount?: unknown;
  sizeKb?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  pushedAt?: unknown;
  language?: unknown;
  license?: unknown;
  licenseName?: unknown;
  topics?: unknown;
  homepage?: unknown;
  archived?: unknown;
  disabled?: unknown;
  ownerInfo?: unknown;
  owner?: unknown;
  parent?: unknown;
  source?: unknown;
  features?: unknown;
  // M24 — release + branch projections (cached by M20.8 parseRepoResponse).
  releaseCount?: unknown;
  latestRelease?: unknown;
  recentReleases?: unknown;
  branches?: unknown;
  // Secondary endpoint projections (optional; absent on legacy cache rows).
  languages?: unknown;
  contributors?: unknown;
  tags?: unknown;
  readme?: unknown;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

export function asParsed(meta: unknown): ParsedRepoMetadata {
  return isObject(meta) ? (meta as ParsedRepoMetadata) : {};
}

export function getDescription(meta: unknown): string | null {
  const d = asParsed(meta).description;
  return typeof d === 'string' ? d : null;
}

export function getStars(meta: unknown): number | null {
  const n = asParsed(meta).stars;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

export function getForks(meta: unknown): number | null {
  const n = asParsed(meta).forks;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

export function getWatchers(meta: unknown): number | null {
  const n = asParsed(meta).watchers;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

export function getDefaultBranch(meta: unknown): string | null {
  const s = asParsed(meta).defaultBranch;
  return typeof s === 'string' && s.length > 0 ? s : null;
}

export function getLanguage(meta: unknown): string | null {
  const s = asParsed(meta).language;
  return typeof s === 'string' && s.length > 0 ? s : null;
}

export function getLicenseName(meta: unknown): string | null {
  const v = asParsed(meta).license;
  if (typeof v === 'string' && v.length > 0) return v;
  if (isObject(v)) {
    const lic = v as ParsedLicense;
    const spdx = lic.spdx_id;
    const name = lic.name;
    if (typeof spdx === 'string' && spdx.length > 0) return spdx;
    if (typeof name === 'string' && name.length > 0) return name;
  }
  return null;
}

export function getTopics(meta: unknown): string[] {
  const topics = asParsed(meta).topics;
  if (!Array.isArray(topics)) return [];
  return topics.filter((t): t is string => typeof t === 'string');
}

export function getHomepage(meta: unknown): string | null {
  const s = asParsed(meta).homepage;
  return typeof s === 'string' && s.length > 0 ? s : null;
}

export function getCreatedAt(meta: unknown): string | null {
  const s = asParsed(meta).createdAt;
  return typeof s === 'string' && s.length > 0 ? s : null;
}

export function getUpdatedAt(meta: unknown): string | null {
  const s = asParsed(meta).updatedAt;
  return typeof s === 'string' && s.length > 0 ? s : null;
}

export function getPushedAt(meta: unknown): string | null {
  const s = asParsed(meta).pushedAt;
  return typeof s === 'string' && s.length > 0 ? s : null;
}

export function getSizeKb(meta: unknown): number | null {
  const n = asParsed(meta).sizeKb;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

export function getFullName(meta: unknown): string | null {
  const s = asParsed(meta).fullName ?? asParsed(meta).full_name;
  return typeof s === 'string' && s.length > 0 ? s : null;
}

export function getHtmlUrlFromMeta(meta: unknown): string | null {
  const s = asParsed(meta).htmlUrl ?? asParsed(meta).html_url;
  return typeof s === 'string' && s.length > 0 ? s : null;
}

export function getCloneUrl(meta: unknown): string | null {
  const s = asParsed(meta).cloneUrl ?? asParsed(meta).clone_url;
  return typeof s === 'string' && s.length > 0 ? s : null;
}

export function getSshUrl(meta: unknown): string | null {
  const s = asParsed(meta).sshUrl ?? asParsed(meta).ssh_url;
  return typeof s === 'string' && s.length > 0 ? s : null;
}

export function getVisibility(meta: unknown): string | null {
  const v = asParsed(meta).visibility;
  if (typeof v === 'string' && v.length > 0) return v;
  return null;
}

export function getFork(meta: unknown): boolean {
  return asParsed(meta).fork === true;
}

export function getIsTemplate(meta: unknown): boolean {
  return asParsed(meta).isTemplate === true;
}

export function getOpenIssues(meta: unknown): number | null {
  const n = asParsed(meta).openIssues;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

export function getNetworkCount(meta: unknown): number | null {
  const n = asParsed(meta).networkCount;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

export function getLicenseFullName(meta: unknown): string | null {
  const s = asParsed(meta).licenseName;
  return typeof s === 'string' && s.length > 0 ? s : null;
}

export function getArchived(meta: unknown): boolean {
  return asParsed(meta).archived === true;
}

export function getDisabled(meta: unknown): boolean {
  return asParsed(meta).disabled === true;
}

/**
 * Whether the GitHub repo is marked private. Public repos surface this
 * as `false`; private repos as `true`. The cache stores private=true
 * only when the upstream repo really is private (the fetch would have
 * failed otherwise, so we can trust the flag).
 */
export function getPrivate(meta: unknown): boolean {
  return asParsed(meta).private === true;
}

/**
 * Total number of releases GitHub returned for this repo. May exceed
 * recentReleases.length (we cap to 10). 0 when the repo has no releases
 * or fetchVersionExtras failed.
 */
export function getReleaseCount(meta: unknown): number {
  const n = asParsed(meta).releaseCount;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

export interface ReleaseAssetSummary {
  name: string;
  content_type: string | null;
  size: number;
  download_count: number;
  browser_download_url: string;
}

export interface ReleaseSummary {
  tag_name: string;
  name: string | null;
  published_at: string | null;
  created_at: string | null;
  target_commitish: string | null;
  html_url: string;
  prerelease: boolean;
  draft: boolean;
  assets_count: number;
  author_login: string | null;
  author_avatar_url: string | null;
  body: string | null;
  assets: ReleaseAssetSummary[];
}

function asNullableStringField(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function asReleaseAsset(raw: unknown): ReleaseAssetSummary | null {
  if (!isObject(raw)) return null;
  const r = raw as Record<string, unknown>;
  const name = r.name;
  if (typeof name !== 'string' || name.length === 0) return null;
  return {
    name,
    content_type: asNullableStringField(r.content_type),
    size: typeof r.size === 'number' && Number.isFinite(r.size) ? r.size : 0,
    download_count:
      typeof r.download_count === 'number' && Number.isFinite(r.download_count)
        ? r.download_count
        : 0,
    browser_download_url:
      typeof r.browser_download_url === 'string' ? r.browser_download_url : '',
  };
}

function asRelease(raw: unknown): ReleaseSummary | null {
  if (!isObject(raw)) return null;
  const r = raw as Record<string, unknown>;
  const tag = r.tag_name;
  if (typeof tag !== 'string' || tag.length === 0) return null;
  const html = r.html_url;
  const assetsRaw = Array.isArray(r.assets) ? r.assets : [];
  const assets: ReleaseAssetSummary[] = [];
  for (const a of assetsRaw) {
    const parsed = asReleaseAsset(a);
    if (parsed) assets.push(parsed);
  }
  const assetsCountRaw = r.assets_count;
  const assetsCount =
    typeof assetsCountRaw === 'number' && Number.isFinite(assetsCountRaw)
      ? Math.max(assetsCountRaw, assets.length)
      : assets.length;
  return {
    tag_name: tag,
    name: typeof r.name === 'string' ? r.name : null,
    published_at: typeof r.published_at === 'string' ? r.published_at : null,
    created_at: asNullableStringField(r.created_at),
    target_commitish: asNullableStringField(r.target_commitish),
    html_url: typeof html === 'string' ? html : '',
    prerelease: r.prerelease === true,
    draft: r.draft === true,
    assets_count: assetsCount,
    author_login: asNullableStringField(r.author_login),
    author_avatar_url: asNullableStringField(r.author_avatar_url),
    body: typeof r.body === 'string' && r.body.length > 0 ? r.body : null,
    assets,
  };
}

/**
 * Most recent *published* release (GitHub's `latest_release` projection).
 * `null` when the repo has zero published releases — even if
 * `recentReleases` contains drafts.
 */
export function getLatestRelease(meta: unknown): ReleaseSummary | null {
  return asRelease(asParsed(meta).latestRelease);
}

/**
 * Top-N recent releases (GitHub caps our fetch at 10). Empty when the
 * repo has zero releases or fetchVersionExtras failed.
 */
export function getRecentReleases(meta: unknown): ReleaseSummary[] {
  const list = asParsed(meta).recentReleases;
  if (!Array.isArray(list)) return [];
  const out: ReleaseSummary[] = [];
  for (const r of list) {
    const release = asRelease(r);
    if (release) out.push(release);
  }
  return out;
}

export interface BranchSummary {
  name: string;
  protected: boolean;
  commit_sha: string;
  commit_url: string | null;
}

function asBranch(raw: unknown): BranchSummary | null {
  if (!isObject(raw)) return null;
  const r = raw as Record<string, unknown>;
  const name = r.name;
  if (typeof name !== 'string' || name.length === 0) return null;
  const commit = isObject(r.commit_sha)
    ? r.commit_sha
    : { sha: typeof r.commit_sha === 'string' ? r.commit_sha : '' };
  const sha = (commit as { sha?: unknown }).sha;
  return {
    name,
    protected: r.protected === true,
    commit_sha: typeof sha === 'string' ? sha : '',
    commit_url: asNullableStringField(r.commit_url),
  };
}

/**
 * Top-N branches (GitHub caps our fetch at 20). Empty when the repo
 * has zero branches cached or fetchVersionExtras failed.
 */
export function getBranches(meta: unknown): BranchSummary[] {
  const list = asParsed(meta).branches;
  if (!Array.isArray(list)) return [];
  const out: BranchSummary[] = [];
  for (const r of list) {
    const branch = asBranch(r);
    if (branch) out.push(branch);
  }
  return out;
}

/**
 * Integer years between `createdAt` and `now`. Returns `null` for missing
 * / unparseable timestamps and for future dates (createdAt > now means
 * the cache is stale and we shouldn't display "Created -1 years ago").
 *
 * Extracted to a non-component helper so `Date.now()` doesn't trip the
 * react-hooks/purity lint rule inside server components.
 */
export interface RepoOwnerSummary {
  login: string;
  id: number | null;
  type: string;
  avatar_url: string | null;
  html_url: string | null;
}

export interface RepoRelationSummary {
  full_name: string;
  html_url: string;
  default_branch: string | null;
  stars: number;
}

export interface RepoFeaturesSummary {
  has_issues: boolean;
  has_projects: boolean;
  has_wiki: boolean;
  has_pages: boolean;
  has_discussions: boolean;
  has_downloads: boolean;
  allow_forking: boolean;
  web_commit_signoff_required: boolean;
}

export interface LanguageBreakdownSummary {
  name: string;
  bytes: number;
  percentage: number;
}

export interface ContributorSummary {
  login: string;
  id: number | null;
  avatar_url: string | null;
  html_url: string;
  type: string;
  contributions: number;
}

export interface TagSummary {
  name: string;
  commit_sha: string;
  commit_url: string | null;
  tarball_url: string | null;
  zipball_url: string | null;
}

export interface ReadmeSummary {
  name: string;
  path: string;
  size: number;
  sha: string | null;
  html_url: string | null;
  download_url: string | null;
  content: string;
  truncated: boolean;
}

function asFiniteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function asStringField(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

export function getOwner(meta: unknown): RepoOwnerSummary | null {
  const parsed = asParsed(meta);
  const raw = parsed.ownerInfo ?? parsed.owner;
  if (!isObject(raw)) return null;
  const r = raw as Record<string, unknown>;
  const login = asStringField(r.login);
  if (!login) return null;
  return {
    login,
    id: asFiniteNumber(r.id),
    type: asStringField(r.type) ?? 'User',
    avatar_url: asStringField(r.avatar_url),
    html_url: asStringField(r.html_url),
  };
}

function asRepoRelation(raw: unknown): RepoRelationSummary | null {
  if (!isObject(raw)) return null;
  const r = raw as Record<string, unknown>;
  const fullName = asStringField(r.full_name);
  if (!fullName) return null;
  return {
    full_name: fullName,
    html_url: asStringField(r.html_url) ?? `https://github.com/${fullName}`,
    default_branch: asStringField(r.default_branch),
    stars: asFiniteNumber(r.stars ?? r.stargazers_count) ?? 0,
  };
}

export function getParent(meta: unknown): RepoRelationSummary | null {
  return asRepoRelation(asParsed(meta).parent);
}

export function getSource(meta: unknown): RepoRelationSummary | null {
  return asRepoRelation(asParsed(meta).source);
}

export function getFeatures(meta: unknown): RepoFeaturesSummary | null {
  const raw = asParsed(meta).features;
  if (!isObject(raw)) return null;
  const r = raw as Record<string, unknown>;
  return {
    has_issues: r.has_issues !== false,
    has_projects: r.has_projects === true,
    has_wiki: r.has_wiki === true,
    has_pages: r.has_pages === true,
    has_discussions: r.has_discussions === true,
    has_downloads: r.has_downloads !== false,
    allow_forking: r.allow_forking !== false,
    web_commit_signoff_required: r.web_commit_signoff_required === true,
  };
}

export function getLanguages(meta: unknown): LanguageBreakdownSummary[] {
  const raw = asParsed(meta).languages;
  if (!Array.isArray(raw)) return [];
  const out: LanguageBreakdownSummary[] = [];
  for (const item of raw) {
    if (!isObject(item)) continue;
    const r = item as Record<string, unknown>;
    const name = asStringField(r.name);
    if (!name) continue;
    out.push({
      name,
      bytes: asFiniteNumber(r.bytes) ?? 0,
      percentage: asFiniteNumber(r.percentage) ?? 0,
    });
  }
  return out;
}

export function getContributors(meta: unknown): ContributorSummary[] {
  const raw = asParsed(meta).contributors;
  if (!Array.isArray(raw)) return [];
  const out: ContributorSummary[] = [];
  for (const item of raw) {
    if (!isObject(item)) continue;
    const r = item as Record<string, unknown>;
    const login = asStringField(r.login);
    if (!login) continue;
    out.push({
      login,
      id: asFiniteNumber(r.id),
      avatar_url: asStringField(r.avatar_url),
      html_url: asStringField(r.html_url) ?? `https://github.com/${encodeURIComponent(login)}`,
      type: asStringField(r.type) ?? 'User',
      contributions: asFiniteNumber(r.contributions) ?? 0,
    });
  }
  return out;
}

export function getTags(meta: unknown): TagSummary[] {
  const raw = asParsed(meta).tags;
  if (!Array.isArray(raw)) return [];
  const out: TagSummary[] = [];
  for (const item of raw) {
    if (!isObject(item)) continue;
    const r = item as Record<string, unknown>;
    const name = asStringField(r.name);
    if (!name) continue;
    out.push({
      name,
      commit_sha: typeof r.commit_sha === 'string' ? r.commit_sha : '',
      commit_url: asStringField(r.commit_url),
      tarball_url: asStringField(r.tarball_url),
      zipball_url: asStringField(r.zipball_url),
    });
  }
  return out;
}

export function getReadme(meta: unknown): ReadmeSummary | null {
  const raw = asParsed(meta).readme;
  if (!isObject(raw)) return null;
  const r = raw as Record<string, unknown>;
  const name = asStringField(r.name);
  const path = asStringField(r.path) ?? name;
  if (!name || !path) return null;
  return {
    name,
    path,
    size: asFiniteNumber(r.size) ?? 0,
    sha: asStringField(r.sha),
    html_url: asStringField(r.html_url),
    download_url: asStringField(r.download_url),
    content: typeof r.content === 'string' ? r.content : '',
    truncated: r.truncated === true,
  };
}

export function getRepoAgeYears(createdAt: string | null): number | null {
  if (!createdAt) return null;
  const t = Date.parse(createdAt);
  if (Number.isNaN(t)) return null;
  const diffMs = Date.now() - t;
  if (diffMs < 0) return null;
  return Math.floor(diffMs / (365.25 * 24 * 60 * 60 * 1000));
}

/**
 * 3-letter label for a QueryResult — used by the [OK]/[404]/[ERR] badge
 * in lookup-result-card (terminal theme signature element).
 */
export function getFetchStatusLabel(r: QueryResult): string {
  if (r.fetch_status === 'not_found') return '404';
  if (r.fetch_status === 'error') return 'ERR';
  return 'OK';
}

export function getHtmlUrl(owner: string, name: string): string {
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

export function formatCount(n: number | null): string {
  if (n === null) return '–';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function formatDate(d: string | Date | null | undefined): string {
  if (!d) return '–';
  const t = typeof d === 'string' ? Date.parse(d) : d.getTime();
  if (Number.isNaN(t)) return '–';
  return new Date(t).toISOString().slice(0, 10);
}