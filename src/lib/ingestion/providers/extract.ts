/**
 * GitHub repository identifier & URL extractor.
 *
 * Given a string from an ingestion provider, API query batch, or smart-paste
 * input, returns the normalized `{ owner, name }` pair if it identifies a
 * GitHub repository; otherwise returns `null`.
 *
 * Supported forms (case-insensitive on host/scheme):
 *   - https://github.com/owner/name (with optional .git, trailing /, ?query, #hash)
 *   - https://www.github.com/owner/name
 *   - https://github.com/owner/name/tree/main/subdir
 *   - https://github.com/owner/name/blob/main/README.md
 *   - https://github.com/owner/name/releases/tag/v1.0.0 (and issues/pull/archive/raw/...)
 *   - github.com/owner/name (schemeless)
 *   - git@github.com:owner/name.git (SCP-style SSH)
 *   - ssh://git@github.com/owner/name.git & git+ssh://git@github.com/owner/name.git
 *   - git+https://github.com/owner/name.git & git://github.com/owner/name.git
 *   - https://raw.githubusercontent.com/owner/name/main/file.py
 *   - https://codeload.github.com/owner/name/zip/refs/heads/main
 *   - https://api.github.com/repos/owner/name(/...)
 *   - github:owner/name & gh:owner/name (npm / package.json shorthand, optional #ref)
 *   - owner/name (strict 2-segment shorthand, optional .git or #ref)
 */

export interface ExtractedGitHubRepo {
  owner: string;
  name: string;
}

/**
 * Top-level `github.com/<first>/...` paths that are site routes rather than
 * user or organization accounts. Prevents false positives like
 * `https://github.com/orgs/vercel` or `https://github.com/topics/react`.
 */
const RESERVED_GITHUB_ROOTS = new Set([
  'about',
  'account',
  'advisories',
  'apps',
  'blog',
  'codespaces',
  'collections',
  'contact',
  'customer-stories',
  'dashboard',
  'enterprise',
  'events',
  'explore',
  'features',
  'gist',
  'gists',
  'issues',
  'join',
  'login',
  'logout',
  'marketplace',
  'new',
  'notifications',
  'organizations',
  'orgs',
  'pricing',
  'pulls',
  'readme',
  'search',
  'security',
  'session',
  'sessions',
  'settings',
  'signup',
  'site',
  'sponsors',
  'stars',
  'team',
  'topics',
  'trending',
  'users',
  'watching',
]);

const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

const WEB_GITHUB_RE =
  /^(?:(?:git\+)?https?:\/\/|git:\/\/)?(?:www\.)?github\.com\/([^/?#\s]+)\/([^/?#\s]+)(?:[/?#].*)?$/i;

const RAW_OR_CODELOAD_RE =
  /^(?:https?:\/\/)?(?:raw\.githubusercontent\.com|codeload\.github\.com)\/([^/?#\s]+)\/([^/?#\s]+)(?:[/?#].*)?$/i;

const API_GITHUB_RE =
  /^(?:https?:\/\/)?api\.github\.com\/repos\/([^/?#\s]+)\/([^/?#\s]+)(?:[/?#].*)?$/i;

const SSH_GITHUB_RE =
  /^(?:(?:git\+)?ssh:\/\/)?git@github\.com[:/]([^/?#\s]+)\/([^/?#\s]+?)(?:\/)?(?:#.*)?$/i;

const NPM_SHORTHAND_RE =
  /^(?:github|gh):([^/?#\s]+)\/([^/?#\s]+?)(?:#.*)?$/i;

const BARE_SHORTHAND_RE =
  /^([A-Za-z0-9][A-Za-z0-9._-]{0,99})\/([A-Za-z0-9._-]{1,200}?)(?:#[^\s]*)?$/;

function normalizePair(
  rawOwner: string,
  rawName: string,
  checkReservedOwner: boolean,
): ExtractedGitHubRepo | null {
  const owner = rawOwner.trim();
  const strippedName = rawName.trim().replace(/\.git$/i, '');

  if (owner.length === 0 || owner.length > 100) return null;
  if (strippedName.length === 0 || strippedName.length > 200) return null;
  if (owner === '.' || owner === '..' || strippedName === '.' || strippedName === '..') {
    return null;
  }
  if (owner.startsWith('.') || owner.startsWith('-')) return null;
  if (!SEGMENT_RE.test(owner) || !SEGMENT_RE.test(strippedName)) return null;
  if (checkReservedOwner && RESERVED_GITHUB_ROOTS.has(owner.toLowerCase())) {
    return null;
  }
  return { owner, name: strippedName };
}

export function parseGitHubUrl(input: unknown): ExtractedGitHubRepo | null {
  if (typeof input !== 'string' || input.length === 0) return null;
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;

  // 1. SCP / SSH URLs (git@github.com:o/n.git, ssh://git@github.com/o/n.git)
  const sshMatch = SSH_GITHUB_RE.exec(trimmed);
  if (sshMatch) {
    const owner = sshMatch[1];
    const name = sshMatch[2];
    if (owner && name) return normalizePair(owner, name, true);
  }

  // 2. npm / package.json shorthand (github:owner/name, gh:owner/name#branch)
  const npmMatch = NPM_SHORTHAND_RE.exec(trimmed);
  if (npmMatch) {
    const owner = npmMatch[1];
    const name = npmMatch[2];
    if (owner && name) return normalizePair(owner, name, true);
  }

  // 3. api.github.com/repos/owner/name(/...)
  const apiMatch = API_GITHUB_RE.exec(trimmed);
  if (apiMatch) {
    const owner = apiMatch[1];
    const name = apiMatch[2];
    if (owner && name) return normalizePair(owner, name, false);
  }

  // 4. raw.githubusercontent.com / codeload.github.com
  const rawMatch = RAW_OR_CODELOAD_RE.exec(trimmed);
  if (rawMatch) {
    const owner = rawMatch[1];
    const name = rawMatch[2];
    if (owner && name) return normalizePair(owner, name, false);
  }

  // 5. Standard & deep github.com URLs (with or without scheme/www/git+)
  const webMatch = WEB_GITHUB_RE.exec(trimmed);
  if (webMatch) {
    const owner = webMatch[1];
    const name = webMatch[2];
    if (owner && name) return normalizePair(owner, name, true);
  }

  // Reject any remaining URL with a scheme or host-like colon/dot-slash prefix
  // (e.g. https://gitlab.com/foo/bar, gitlab.com/foo/bar).
  if (trimmed.includes('://') || trimmed.includes('@')) {
    return null;
  }

  // 6. Strict 2-segment shorthand `owner/name` (rejects `gitlab.com/foo` when
  //    owner looks like a third-party domain TLD such as `.com`/`.org`/`.io`
  //    ONLY if it is a known git host, while keeping valid dotted GitHub orgs
  //    like `my.org/my-repo` working when passed explicitly or as 2-segment).
  const lowerOwnerPart = trimmed.split('/')[0]?.toLowerCase() ?? '';
  if (
    lowerOwnerPart === 'gitlab.com' ||
    lowerOwnerPart === 'bitbucket.org' ||
    lowerOwnerPart === 'gitee.com' ||
    lowerOwnerPart === 'codeberg.org' ||
    lowerOwnerPart === 'huggingface.co'
  ) {
    return null;
  }

  const bareMatch = BARE_SHORTHAND_RE.exec(trimmed);
  if (bareMatch) {
    return normalizePair(bareMatch[1]!, bareMatch[2]!, true);
  }

  return null;
}

/**
 * Scan arbitrary freeform text (Markdown README, awesome-list, JSON dump, etc.)
 * and extract all unique `{ owner, name }` GitHub repository references in
 * order of first appearance (case-insensitive deduplication on `owner/name`).
 */
const TEXT_SCAN_RE =
  /(?:(?:git\+)?https?:\/\/(?:www\.)?github\.com\/[^\s)"'<>[\]]+|https?:\/\/(?:raw\.githubusercontent\.com|codeload\.github\.com)\/[^\s)"'<>[\]]+|https?:\/\/api\.github\.com\/repos\/[^\s)"'<>[\]]+|(?:(?:git\+)?ssh:\/\/)?git@github\.com[:/][^\s)"'<>[\]]+|(?:github|gh):[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?:#[^\s)"'<>[\]]+)?)/gi;

export function extractGitHubReposFromText(text: string): ExtractedGitHubRepo[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const seen = new Set<string>();
  const results: ExtractedGitHubRepo[] = [];
  for (const match of text.matchAll(TEXT_SCAN_RE)) {
    const candidate = match[0].replace(/[.,;:!?]+$/, '');
    const parsed = parseGitHubUrl(candidate);
    if (!parsed) continue;
    const key = `${parsed.owner.toLowerCase()}/${parsed.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(parsed);
  }
  return results;
}
