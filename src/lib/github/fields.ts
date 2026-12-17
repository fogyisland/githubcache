/**
 * Typed projections for GitHub repository metadata cached in `repositories.metadata`.
 *
 * Covers:
 *   1. Rich core fields from `GET /repos/{owner}/{name}` (stats, clone URLs,
 *      visibility, owner, fork parent/source, enabled repository features)
 *   2. Enriched Release (author, body notes, target_commitish, asset details)
 *      and Branch (commit SHA + commit API URL) projections
 *   3. Secondary endpoint projections:
 *      - Languages breakdown (`GET /repos/{owner}/{name}/languages`)
 *      - Top contributors (`GET /repos/{owner}/{name}/contributors`)
 *      - Git tags (`GET /repos/{owner}/{name}/tags`)
 *      - Decoded README (`GET /repos/{owner}/{name}/readme`)
 *
 * Every parser is idempotent (accepts both raw GitHub REST payloads and
 * already-projected objects) and defensive against missing/malformed fields.
 */

const MAX_RELEASE_ASSETS = 20;
const MAX_RELEASE_BODY_CHARS = 4_000;
const DEFAULT_README_MAX_CHARS = 8_192;

export interface ReleaseAssetProjection {
  name: string;
  content_type: string | null;
  size: number;
  download_count: number;
  browser_download_url: string;
}

export interface ReleaseProjection {
  tag_name: string;
  name: string | null;
  published_at: string | null;
  html_url: string;
  prerelease: boolean;
  draft: boolean;
  tarball_url: string | null;
  zipball_url: string | null;
  assets_count: number;
  // Enriched fields (optional so legacy hand-built fixtures stay assignable).
  created_at?: string | null;
  target_commitish?: string | null;
  author_login?: string | null;
  author_avatar_url?: string | null;
  body?: string | null;
  assets?: ReleaseAssetProjection[];
}

export interface BranchProjection {
  name: string;
  protected: boolean;
  commit_sha: string;
  commit_url?: string | null;
}

export interface RepoOwnerProjection {
  login: string;
  id: number | null;
  type: string;
  avatar_url: string | null;
  html_url: string | null;
}

export interface RepoParentProjection {
  full_name: string;
  html_url: string;
  default_branch: string | null;
  stars: number;
}

export interface RepoFeaturesProjection {
  has_issues: boolean;
  has_projects: boolean;
  has_wiki: boolean;
  has_pages: boolean;
  has_discussions: boolean;
  has_downloads: boolean;
  allow_forking: boolean;
  web_commit_signoff_required: boolean;
}

export interface LanguageBreakdownItem {
  name: string;
  bytes: number;
  percentage: number;
}

export interface ContributorProjection {
  login: string;
  id: number | null;
  avatar_url: string | null;
  html_url: string;
  type: string;
  contributions: number;
}

export interface TagProjection {
  name: string;
  commit_sha: string;
  commit_url: string | null;
  tarball_url: string | null;
  zipball_url: string | null;
}

export interface ReadmeProjection {
  name: string;
  path: string;
  size: number;
  sha: string | null;
  html_url: string | null;
  download_url: string | null;
  content: string;
  truncated: boolean;
}

export interface RepoCoreData {
  name: string;
  fullName: string;
  htmlUrl: string;
  cloneUrl: string | null;
  sshUrl: string | null;
  description: string | null;
  private: boolean;
  visibility: string;
  fork: boolean;
  isTemplate: boolean;
  defaultBranch: string;
  stars: number;
  forks: number;
  watchers: number;
  openIssues: number;
  networkCount: number;
  sizeKb: number;
  createdAt: string;
  updatedAt: string;
  pushedAt: string | null;
  language: string | null;
  license: string | null;
  licenseName: string | null;
  topics: string[];
  homepage: string | null;
  archived: boolean;
  disabled: boolean;
  // Named `ownerInfo` (not `owner`) so the public RepoCoreData contract keeps
  // the invariant "no top-level `owner` — owner lives in the URL path".
  ownerInfo: RepoOwnerProjection | null;
  parent: RepoParentProjection | null;
  source: RepoParentProjection | null;
  features: RepoFeaturesProjection;
  latestRelease: ReleaseProjection | null;
  recentReleases: ReleaseProjection[];
  releaseCount: number;
  branches: BranchProjection[];
  languages: LanguageBreakdownItem[];
  contributors: ContributorProjection[];
  tags: TagProjection[];
  readme: ReadmeProjection | null;
}

export interface ParseRepoExtrasInput {
  languages?: unknown;
  contributors?: unknown;
  tags?: unknown;
  readme?: unknown;
  readmeMaxChars?: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asNullableString(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function asFiniteInt(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function sanitizeText(text: string, maxChars: number): { value: string; truncated: boolean } {
  const clean = text.replace(/\0/g, '');
  if (clean.length <= maxChars) {
    return { value: clean, truncated: false };
  }
  return { value: clean.slice(0, maxChars), truncated: true };
}

function parseReleaseAsset(raw: unknown): ReleaseAssetProjection | null {
  if (!isRecord(raw)) return null;
  const name = typeof raw.name === 'string' ? raw.name : '';
  if (!name) return null;
  return {
    name,
    content_type: asNullableString(raw.content_type),
    size: Math.max(0, asFiniteInt(raw.size, 0)),
    download_count: Math.max(0, asFiniteInt(raw.download_count, 0)),
    browser_download_url: typeof raw.browser_download_url === 'string' ? raw.browser_download_url : '',
  };
}

export function parseRelease(raw: unknown): ReleaseProjection {
  const r = isRecord(raw) ? raw : {};
  const rawAssets = Array.isArray(r.assets) ? r.assets : [];
  const parsedAssets: ReleaseAssetProjection[] = [];
  for (const item of rawAssets.slice(0, MAX_RELEASE_ASSETS)) {
    const asset = parseReleaseAsset(item);
    if (asset) parsedAssets.push(asset);
  }
  const explicitCount =
    typeof r.assets_count === 'number' && Number.isFinite(r.assets_count)
      ? Math.max(0, Math.trunc(r.assets_count))
      : 0;
  const author = isRecord(r.author) ? r.author : null;
  const rawBody = typeof r.body === 'string' && r.body.trim().length > 0 ? r.body : null;
  const body = rawBody ? sanitizeText(rawBody, MAX_RELEASE_BODY_CHARS).value : null;

  return {
    tag_name: String(r.tag_name ?? ''),
    name: typeof r.name === 'string' ? r.name : null,
    published_at: asNullableString(r.published_at),
    created_at: asNullableString(r.created_at),
    target_commitish: asNullableString(r.target_commitish),
    html_url: String(r.html_url ?? ''),
    prerelease: Boolean(r.prerelease),
    draft: Boolean(r.draft),
    tarball_url: asNullableString(r.tarball_url),
    zipball_url: asNullableString(r.zipball_url),
    author_login: asNullableString(r.author_login) ?? asNullableString(author?.login),
    author_avatar_url:
      asNullableString(r.author_avatar_url) ?? asNullableString(author?.avatar_url),
    body,
    assets_count: Math.max(explicitCount, rawAssets.length),
    assets: parsedAssets,
  };
}

export function parseBranch(raw: unknown): BranchProjection {
  const r = isRecord(raw) ? raw : {};
  const commit = isRecord(r.commit) ? r.commit : null;
  const sha =
    typeof r.commit_sha === 'string'
      ? r.commit_sha
      : typeof commit?.sha === 'string'
        ? commit.sha
        : '';
  const url = asNullableString(r.commit_url) ?? asNullableString(commit?.url);
  return {
    name: String(r.name ?? ''),
    protected: Boolean(r.protected),
    commit_sha: sha,
    commit_url: url,
  };
}

function parseOwner(raw: unknown): RepoOwnerProjection | null {
  if (!isRecord(raw)) return null;
  const login = asNullableString(raw.login);
  if (!login) return null;
  return {
    login,
    id: typeof raw.id === 'number' && Number.isFinite(raw.id) ? Math.trunc(raw.id) : null,
    type: typeof raw.type === 'string' && raw.type.length > 0 ? raw.type : 'User',
    avatar_url: asNullableString(raw.avatar_url),
    html_url: asNullableString(raw.html_url),
  };
}

function parseParentRepo(raw: unknown): RepoParentProjection | null {
  if (!isRecord(raw)) return null;
  const fullName = asNullableString(raw.full_name);
  if (!fullName) return null;
  return {
    full_name: fullName,
    html_url: typeof raw.html_url === 'string' ? raw.html_url : `https://github.com/${fullName}`,
    default_branch: asNullableString(raw.default_branch),
    stars: Math.max(0, asFiniteInt(raw.stargazers_count ?? raw.stars, 0)),
  };
}

function parseFeatures(r: Record<string, unknown>): RepoFeaturesProjection {
  return {
    has_issues: r.has_issues !== undefined ? Boolean(r.has_issues) : true,
    has_projects: Boolean(r.has_projects),
    has_wiki: Boolean(r.has_wiki),
    has_pages: Boolean(r.has_pages),
    has_discussions: Boolean(r.has_discussions),
    has_downloads: r.has_downloads !== undefined ? Boolean(r.has_downloads) : true,
    allow_forking: r.allow_forking !== undefined ? Boolean(r.allow_forking) : true,
    web_commit_signoff_required: Boolean(r.web_commit_signoff_required),
  };
}

export function parseLanguages(raw: unknown): LanguageBreakdownItem[] {
  if (Array.isArray(raw)) {
    return raw
      .filter(isRecord)
      .filter((i) => typeof i.name === 'string' && i.name.length > 0)
      .map((i) => ({
        name: String(i.name),
        bytes: Math.max(0, asFiniteInt(i.bytes, 0)),
        percentage:
          typeof i.percentage === 'number' && Number.isFinite(i.percentage)
            ? Math.round(i.percentage * 10) / 10
            : 0,
      }));
  }
  if (!isRecord(raw)) return [];
  const entries: Array<{ name: string; bytes: number }> = [];
  let totalBytes = 0;
  for (const [lang, val] of Object.entries(raw)) {
    if (!lang || typeof val !== 'number' || !Number.isFinite(val) || val <= 0) continue;
    const bytes = Math.trunc(val);
    entries.push({ name: lang, bytes });
    totalBytes += bytes;
  }
  if (totalBytes <= 0) return [];
  entries.sort((a, b) => b.bytes - a.bytes);
  return entries.map((e) => ({
    name: e.name,
    bytes: e.bytes,
    percentage: Math.round((e.bytes / totalBytes) * 1000) / 10,
  }));
}

export function parseContributors(raw: unknown): ContributorProjection[] {
  if (!Array.isArray(raw)) return [];
  const out: ContributorProjection[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const login = asNullableString(item.login);
    if (!login) continue;
    out.push({
      login,
      id: typeof item.id === 'number' && Number.isFinite(item.id) ? Math.trunc(item.id) : null,
      avatar_url: asNullableString(item.avatar_url),
      html_url:
        typeof item.html_url === 'string' && item.html_url.length > 0
          ? item.html_url
          : `https://github.com/${encodeURIComponent(login)}`,
      type: typeof item.type === 'string' && item.type.length > 0 ? item.type : 'User',
      contributions: Math.max(0, asFiniteInt(item.contributions, 0)),
    });
  }
  return out;
}

export function parseTags(raw: unknown): TagProjection[] {
  if (!Array.isArray(raw)) return [];
  const out: TagProjection[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const name = asNullableString(item.name);
    if (!name) continue;
    const commit = isRecord(item.commit) ? item.commit : null;
    const sha =
      typeof item.commit_sha === 'string'
        ? item.commit_sha
        : typeof commit?.sha === 'string'
          ? commit.sha
          : '';
    out.push({
      name,
      commit_sha: sha,
      commit_url: asNullableString(item.commit_url) ?? asNullableString(commit?.url),
      tarball_url: asNullableString(item.tarball_url),
      zipball_url: asNullableString(item.zipball_url),
    });
  }
  return out;
}

export function parseReadme(
  raw: unknown,
  maxChars: number = DEFAULT_README_MAX_CHARS,
): ReadmeProjection | null {
  if (!isRecord(raw)) return null;
  const name = asNullableString(raw.name);
  const path = asNullableString(raw.path) ?? name;
  if (!name || !path) return null;

  let decodedText = '';
  let preTruncated = Boolean(raw.truncated);
  if (typeof raw.content === 'string') {
    if (raw.encoding === 'base64') {
      const compact = raw.content.replace(/\s+/g, '');
      decodedText = Buffer.from(compact, 'base64').toString('utf8');
    } else {
      decodedText = raw.content;
    }
  }
  const cap = maxChars > 0 ? maxChars : DEFAULT_README_MAX_CHARS;
  const { value, truncated } = sanitizeText(decodedText, cap);
  preTruncated = preTruncated || truncated;

  return {
    name,
    path,
    size: Math.max(0, asFiniteInt(raw.size, Buffer.byteLength(value, 'utf8'))),
    sha: asNullableString(raw.sha),
    html_url: asNullableString(raw.html_url),
    download_url: asNullableString(raw.download_url),
    content: value,
    truncated: preTruncated,
  };
}

export function parseRepoResponse(
  rawRepo: unknown,
  rawReleases: unknown[] = [],
  rawBranches: unknown[] = [],
  extras: ParseRepoExtrasInput = {},
): RepoCoreData {
  const r = isRecord(rawRepo) ? rawRepo : {};
  const isPriv = Boolean(r.private);
  const forks = asFiniteInt(r.forks_count ?? r.forks, 0);
  const licObj = isRecord(r.license) ? r.license : null;
  const licenseSpdx =
    licObj?.spdx_id != null && licObj.spdx_id !== 'NOASSERTION'
      ? String(licObj.spdx_id)
      : licObj?.spdx_id != null
        ? String(licObj.spdx_id)
        : null;
  const licenseFullName = licObj?.name != null ? String(licObj.name) : null;

  return {
    name: String(r.name ?? ''),
    fullName: typeof r.full_name === 'string' ? r.full_name : '',
    htmlUrl: typeof r.html_url === 'string' ? r.html_url : '',
    cloneUrl: asNullableString(r.clone_url),
    sshUrl: asNullableString(r.ssh_url),
    description: typeof r.description === 'string' ? r.description : null,
    private: isPriv,
    visibility:
      typeof r.visibility === 'string' && r.visibility.length > 0
        ? r.visibility
        : isPriv
          ? 'private'
          : 'public',
    fork: Boolean(r.fork),
    isTemplate: Boolean(r.is_template),
    defaultBranch:
      typeof r.default_branch === 'string' && r.default_branch.length > 0
        ? r.default_branch
        : 'main',
    stars: asFiniteInt(r.stargazers_count ?? r.stars, 0),
    forks,
    watchers: asFiniteInt(r.subscribers_count ?? r.watchers, 0),
    openIssues: asFiniteInt(r.open_issues_count ?? r.open_issues, 0),
    networkCount: asFiniteInt(r.network_count, forks),
    sizeKb: Math.max(0, asFiniteInt(r.size, 0)),
    createdAt: String(r.created_at ?? ''),
    updatedAt: String(r.updated_at ?? ''),
    pushedAt: asNullableString(r.pushed_at),
    language: asNullableString(r.language),
    license: licenseSpdx,
    licenseName: licenseFullName,
    topics: Array.isArray(r.topics) ? (r.topics as unknown[]).map(String) : [],
    homepage: typeof r.homepage === 'string' ? r.homepage : null,
    archived: Boolean(r.archived),
    disabled: Boolean(r.disabled),
    ownerInfo: parseOwner(r.owner ?? r.ownerInfo),
    parent: parseParentRepo(r.parent),
    source: parseParentRepo(r.source),
    features: parseFeatures(r),
    latestRelease:
      r.latest_release !== undefined && r.latest_release !== null
        ? parseRelease(r.latest_release)
        : null,
    recentReleases: rawReleases.map(parseRelease),
    releaseCount: rawReleases.length,
    branches: rawBranches.map(parseBranch),
    languages: parseLanguages(extras.languages),
    contributors: parseContributors(extras.contributors),
    tags: parseTags(extras.tags),
    readme: parseReadme(extras.readme, extras.readmeMaxChars),
  };
}
