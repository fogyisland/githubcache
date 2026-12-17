import { z } from 'zod';

/**
 * Schema for GET /api/v1/repos/{owner}/{name} response payload.
 *
 * Mirrors the actual wire format produced by
 * src/app/api/v1/repos/[owner]/[name]/route.ts (M12.1). The route wraps
 * lookupRepo's output into three discriminated variants; the 'ok' branch
 * embeds the full RepoCoreData (from src/lib/github/fields.ts) while the
 * 'not_found' / 'error' branches embed only { owner, name } (from the URL
 * path).
 *
 * No `canonical` field is emitted over the wire (it's an internal
 * QueryResult field dropped by the route handler). The error variants
 * use `error` (not the plan's `reason` / `code` / `message`).
 */

const releaseAssetSchema = z.object({
  name: z.string(),
  content_type: z.string().nullable(),
  size: z.number().int(),
  download_count: z.number().int(),
  browser_download_url: z.string(),
});

const releaseSchema = z.object({
  tag_name: z.string(),
  name: z.string().nullable(),
  published_at: z.string().nullable(),
  created_at: z.string().nullable().optional(),
  target_commitish: z.string().nullable().optional(),
  html_url: z.string(),
  prerelease: z.boolean(),
  draft: z.boolean(),
  tarball_url: z.string().nullable().optional(),
  zipball_url: z.string().nullable().optional(),
  assets_count: z.number().int(),
  author_login: z.string().nullable().optional(),
  author_avatar_url: z.string().nullable().optional(),
  body: z.string().nullable().optional().describe('Release notes (markdown), truncated to 4000 chars.'),
  assets: z.array(releaseAssetSchema).optional(),
});

const branchSchema = z.object({
  name: z.string(),
  protected: z.boolean(),
  commit_sha: z.string(),
  commit_url: z.string().nullable().optional(),
});

// Mirrors src/lib/github/fields.ts:RepoCoreData. Newer fields are optional so
// legacy cached rows (written before the enriched projection) still validate.
export const repoMetadataSchema = z.object({
  name: z.string(),
  fullName: z.string().optional(),
  htmlUrl: z.string().optional(),
  cloneUrl: z.string().nullable().optional(),
  sshUrl: z.string().nullable().optional(),
  description: z.string().nullable(),
  private: z.boolean().describe('True if the repo is private on GitHub.'),
  visibility: z.string().optional().describe('GitHub visibility: public | private | internal.'),
  fork: z.boolean().optional(),
  isTemplate: z.boolean().optional(),
  defaultBranch: z.string().describe("GitHub's default_branch for this repo."),
  stars: z.number().int(),
  forks: z.number().int(),
  watchers: z.number().int().describe('GitHub subscribers_count (watchers).'),
  openIssues: z.number().int().optional(),
  networkCount: z.number().int().optional(),
  sizeKb: z.number().int().optional().describe('Repository size in kilobytes.'),
  createdAt: z.string().describe('ISO 8601 timestamp from GitHub.'),
  updatedAt: z.string().describe('ISO 8601 timestamp from GitHub.'),
  pushedAt: z.string().nullable().describe('ISO 8601 timestamp; null if the repo has no pushes.'),
  language: z.string().nullable(),
  license: z.string().nullable().describe('SPDX license id, e.g. "MIT".'),
  licenseName: z.string().nullable().optional().describe('Full license name, e.g. "MIT License".'),
  topics: z.array(z.string()),
  homepage: z.string().nullable(),
  archived: z.boolean(),
  disabled: z.boolean(),
  ownerInfo: z
    .object({
      login: z.string(),
      id: z.number().int().nullable(),
      type: z.string(),
      avatar_url: z.string().nullable(),
      html_url: z.string().nullable(),
    })
    .nullable()
    .optional(),
  parent: z
    .object({
      full_name: z.string(),
      html_url: z.string(),
      default_branch: z.string().nullable(),
      stars: z.number().int(),
    })
    .nullable()
    .optional()
    .describe('Fork parent repository (null when not a fork).'),
  source: z
    .object({
      full_name: z.string(),
      html_url: z.string(),
      default_branch: z.string().nullable(),
      stars: z.number().int(),
    })
    .nullable()
    .optional(),
  features: z
    .object({
      has_issues: z.boolean(),
      has_projects: z.boolean(),
      has_wiki: z.boolean(),
      has_pages: z.boolean(),
      has_discussions: z.boolean(),
      has_downloads: z.boolean(),
      allow_forking: z.boolean(),
      web_commit_signoff_required: z.boolean(),
    })
    .optional(),
  latestRelease: releaseSchema.nullable().optional(),
  recentReleases: z.array(releaseSchema).optional(),
  releaseCount: z.number().int().optional(),
  branches: z.array(branchSchema).optional(),
  languages: z
    .array(
      z.object({
        name: z.string(),
        bytes: z.number().int(),
        percentage: z.number(),
      }),
    )
    .optional()
    .describe('Language byte breakdown from GET /repos/{owner}/{repo}/languages.'),
  contributors: z
    .array(
      z.object({
        login: z.string(),
        id: z.number().int().nullable(),
        avatar_url: z.string().nullable(),
        html_url: z.string(),
        type: z.string(),
        contributions: z.number().int(),
      }),
    )
    .optional()
    .describe('Top contributors from GET /repos/{owner}/{repo}/contributors.'),
  tags: z
    .array(
      z.object({
        name: z.string(),
        commit_sha: z.string(),
        commit_url: z.string().nullable(),
        tarball_url: z.string().nullable(),
        zipball_url: z.string().nullable(),
      }),
    )
    .optional()
    .describe('Git tags from GET /repos/{owner}/{repo}/tags.'),
  readme: z
    .object({
      name: z.string(),
      path: z.string(),
      size: z.number().int(),
      sha: z.string().nullable(),
      html_url: z.string().nullable(),
      download_url: z.string().nullable(),
      content: z.string().describe('Decoded README content, truncated to GITHUB_README_MAX_CHARS.'),
      truncated: z.boolean(),
    })
    .nullable()
    .optional()
    .describe('Decoded README from GET /repos/{owner}/{repo}/readme.'),
}).describe('Repository metadata, mirroring RepoCoreData from src/lib/github/fields.ts.');

// Lightweight { owner, name } wrapper used in non-ok branches where we have
// no metadata to return.
const repoRefSchema = z.object({
  owner: z.string().describe('Echoed from the URL path.'),
  name: z.string().describe('Echoed from the URL path.'),
});

export const v1ReposOkSchema = z.object({
  fetch_status: z.literal('ok'),
  repository: repoMetadataSchema,
  fetched_at: z.string().nullable().describe('ISO 8601 timestamp of the last successful GitHub fetch; null if never fetched.'),
  stale: z.boolean().optional().describe('True if the cached row is past its refresh TTL.'),
  warning: z.string().optional().describe('Set to STALE_WARNING constant when stale=true.'),
});

export const v1ReposNotFoundSchema = z.object({
  fetch_status: z.literal('not_found'),
  repository: repoRefSchema,
  error: z.string().describe('Human-readable reason, e.g. "Repository not found or private".'),
});

export const v1ReposErrorSchema = z.object({
  fetch_status: z.literal('error'),
  repository: repoRefSchema,
  error: z.string().describe('Error message from the upstream fetch attempt.'),
});

export const v1ReposResponseSchema = z.union([
  v1ReposOkSchema,
  v1ReposNotFoundSchema,
  v1ReposErrorSchema,
]);

export const v1ReposOkSample: z.infer<typeof v1ReposOkSchema> = {
  fetch_status: 'ok',
  repository: {
    name: 'Hello-World',
    fullName: 'octocat/Hello-World',
    htmlUrl: 'https://github.com/octocat/Hello-World',
    cloneUrl: 'https://github.com/octocat/Hello-World.git',
    sshUrl: 'git@github.com:octocat/Hello-World.git',
    description: 'My first repo on GitHub!',
    private: false,
    visibility: 'public',
    fork: false,
    isTemplate: false,
    defaultBranch: 'master',
    stars: 2000,
    forks: 900,
    watchers: 80,
    openIssues: 12,
    networkCount: 900,
    sizeKb: 128,
    createdAt: '2011-01-26T19:01:12Z',
    updatedAt: '2026-08-15T10:00:00Z',
    pushedAt: '2026-08-15T09:55:00Z',
    language: 'C',
    license: 'MIT',
    licenseName: 'MIT License',
    topics: ['demo'],
    homepage: null,
    archived: false,
    disabled: false,
    languages: [{ name: 'C', bytes: 4096, percentage: 100 }],
    contributors: [
      {
        login: 'octocat',
        id: 583231,
        avatar_url: 'https://avatars.githubusercontent.com/u/583231',
        html_url: 'https://github.com/octocat',
        type: 'User',
        contributions: 42,
      },
    ],
    tags: [],
    readme: {
      name: 'README.md',
      path: 'README.md',
      size: 1024,
      sha: 'abc123',
      html_url: 'https://github.com/octocat/Hello-World/blob/master/README.md',
      download_url: null,
      content: '# Hello-World',
      truncated: false,
    },
  },
  fetched_at: '2026-08-27T12:00:00.000Z',
};