import { describe, expect, it } from 'vitest';
import {
  formatCount,
  formatDate,
  getArchived,
  getCloneUrl,
  getContributors,
  getCreatedAt,
  getDefaultBranch,
  getDescription,
  getDisabled,
  getFeatures,
  getFork,
  getForks,
  getFullName,
  getHomepage,
  getHtmlUrl,
  getIsTemplate,
  getLanguage,
  getLanguages,
  getLicenseFullName,
  getLicenseName,
  getOpenIssues,
  getOwner,
  getParent,
  getPushedAt,
  getReadme,
  getSizeKb,
  getSshUrl,
  getStars,
  getTags,
  getTopics,
  getUpdatedAt,
  getVisibility,
  getWatchers,
} from '@/lib/repo/metadata';

describe('repo metadata helpers', () => {
  describe('getDescription', () => {
    it('returns string for valid description', () => {
      expect(getDescription({ description: 'Hello' })).toBe('Hello');
    });
    it('returns null for null description', () => {
      expect(getDescription({ description: null })).toBeNull();
    });
    it('returns null for missing key', () => {
      expect(getDescription({})).toBeNull();
    });
    it('returns null for non-string description', () => {
      expect(getDescription({ description: 42 })).toBeNull();
    });
    it('returns null for null meta', () => {
      expect(getDescription(null)).toBeNull();
    });
  });

  describe('getStars/Forks/Watchers', () => {
    it('returns number when present', () => {
      expect(getStars({ stars: 1234 })).toBe(1234);
      expect(getForks({ forks: 56 })).toBe(56);
      expect(getWatchers({ watchers: 7 })).toBe(7);
    });
    it('returns null for non-numbers', () => {
      expect(getStars({ stars: 'oops' })).toBeNull();
      expect(getStars({})).toBeNull();
    });
  });

  describe('getDefaultBranch / getLanguage / getHomepage', () => {
    it('returns string or null', () => {
      expect(getDefaultBranch({ defaultBranch: 'main' })).toBe('main');
      expect(getDefaultBranch({ defaultBranch: '' })).toBeNull();
      expect(getLanguage({ language: 'TypeScript' })).toBe('TypeScript');
      expect(getLanguage({ language: null })).toBeNull();
      expect(getHomepage({ homepage: 'https://example.com' })).toBe('https://example.com');
      expect(getHomepage({ homepage: '' })).toBeNull();
    });
  });

  describe('getLicenseName', () => {
    it('reads spdx_id from object', () => {
      expect(getLicenseName({ license: { spdx_id: 'MIT' } })).toBe('MIT');
    });
    it('falls back to name when spdx missing', () => {
      expect(getLicenseName({ license: { name: 'Apache License 2.0' } })).toBe(
        'Apache License 2.0',
      );
    });
    it('reads plain string', () => {
      expect(getLicenseName({ license: 'GPL-3.0' })).toBe('GPL-3.0');
    });
    it('returns null for missing', () => {
      expect(getLicenseName({})).toBeNull();
      expect(getLicenseName({ license: null })).toBeNull();
    });
  });

  describe('getTopics', () => {
    it('filters to strings', () => {
      expect(getTopics({ topics: ['cli', 'github', 1, null] })).toEqual(['cli', 'github']);
    });
    it('returns [] for missing', () => {
      expect(getTopics({})).toEqual([]);
    });
  });

  describe('date helpers', () => {
    it('parses ISO strings', () => {
      expect(getCreatedAt({ createdAt: '2026-08-16T03:44:08.210Z' })).toBe(
        '2026-08-16T03:44:08.210Z',
      );
      expect(getUpdatedAt({ updatedAt: '2026-08-16T03:44:08.210Z' })).toBe(
        '2026-08-16T03:44:08.210Z',
      );
      expect(getPushedAt({ pushedAt: '2026-08-16T03:44:08.210Z' })).toBe(
        '2026-08-16T03:44:08.210Z',
      );
    });
    it('returns null for missing', () => {
      expect(getCreatedAt({})).toBeNull();
    });
  });

  describe('getArchived / getDisabled', () => {
    it('returns true only when boolean true', () => {
      expect(getArchived({ archived: true })).toBe(true);
      expect(getArchived({ archived: false })).toBe(false);
      expect(getArchived({ archived: 'true' })).toBe(false);
    });
    it('returns false for missing', () => {
      expect(getDisabled({})).toBe(false);
    });
  });

  describe('getHtmlUrl', () => {
    it('constructs the canonical github URL', () => {
      expect(getHtmlUrl('vercel', 'next.js')).toBe('https://github.com/vercel/next.js');
    });
    it('encodes owner/name', () => {
      expect(getHtmlUrl('a b', 'c d')).toBe('https://github.com/a%20b/c%20d');
    });
  });

  describe('formatCount', () => {
    it('returns – for null', () => {
      expect(formatCount(null)).toBe('–');
    });
    it('keeps small numbers', () => {
      expect(formatCount(0)).toBe('0');
      expect(formatCount(999)).toBe('999');
    });
    it('formats thousands', () => {
      expect(formatCount(1500)).toBe('1.5k');
      expect(formatCount(243_000)).toBe('243.0k');
    });
    it('formats millions', () => {
      expect(formatCount(1_500_000)).toBe('1.5M');
    });
  });

  describe('formatDate', () => {
    it('returns – for null/undefined', () => {
      expect(formatDate(null)).toBe('–');
      expect(formatDate(undefined)).toBe('–');
    });
    it('formats ISO string', () => {
      expect(formatDate('2026-08-16T03:44:08.210Z')).toBe('2026-08-16');
    });
    it('formats Date object', () => {
      expect(formatDate(new Date('2026-01-02T12:00:00Z'))).toBe('2026-01-02');
    });
    it('returns – for invalid string', () => {
      expect(formatDate('not-a-date')).toBe('–');
    });
  });

  describe('enriched core field getters', () => {
    it('reads clone/ssh/fullName/htmlUrl and tolerates snake_case keys', () => {
      expect(getSizeKb({ sizeKb: 128 })).toBe(128);
      expect(getSizeKb({})).toBeNull();
      expect(getVisibility({ visibility: 'internal' })).toBe('internal');
      expect(getVisibility({})).toBeNull();
      expect(getFork({ fork: true })).toBe(true);
      expect(getFork({})).toBe(false);
      expect(getIsTemplate({ isTemplate: true })).toBe(true);
      expect(getIsTemplate({})).toBe(false);
      expect(getOpenIssues({ openIssues: 4 })).toBe(4);
      expect(getOpenIssues({})).toBeNull();
      expect(getLicenseFullName({ licenseName: 'MIT License' })).toBe('MIT License');
      expect(getLicenseFullName({})).toBeNull();

      const snake = {
        full_name: 'o/r',
        html_url: 'https://github.com/o/r',
        clone_url: 'https://github.com/o/r.git',
        ssh_url: 'git@github.com:o/r.git',
      };
      expect(getFullName(snake)).toBe('o/r');
      expect(getCloneUrl(snake)).toBe('https://github.com/o/r.git');
      expect(getSshUrl(snake)).toBe('git@github.com:o/r.git');
    });

    it('parses owner / parent projections defensively', () => {
      const meta = {
        owner: {
          login: 'octocat',
          id: 1,
          type: 'User',
          avatar_url: 'https://avatars.example/octocat',
          html_url: 'https://github.com/octocat',
        },
        parent: {
          full_name: 'up/r',
          html_url: 'https://github.com/up/r',
          default_branch: 'main',
          stars: 5,
        },
      };
      expect(getOwner(meta)).toEqual({
        login: 'octocat',
        id: 1,
        type: 'User',
        avatar_url: 'https://avatars.example/octocat',
        html_url: 'https://github.com/octocat',
      });
      expect(getParent(meta)).toEqual({
        full_name: 'up/r',
        html_url: 'https://github.com/up/r',
        default_branch: 'main',
        stars: 5,
      });
      expect(getOwner({})).toBeNull();
      expect(getOwner({ owner: { login: '' } })).toBeNull();
      expect(getParent({})).toBeNull();
      expect(getParent({ parent: { full_name: 'x/y' } })).toEqual({
        full_name: 'x/y',
        html_url: 'https://github.com/x/y',
        default_branch: null,
        stars: 0,
      });
    });

    it('parses feature flags with safe defaults', () => {
      expect(getFeatures({})).toBeNull();
      const f = getFeatures({ features: { has_wiki: true } });
      expect(f).toEqual({
        has_issues: true,
        has_projects: false,
        has_wiki: true,
        has_pages: false,
        has_discussions: false,
        has_downloads: true,
        allow_forking: true,
        web_commit_signoff_required: false,
      });
    });

    it('parses languages / contributors / tags and drops malformed entries', () => {
      expect(getLanguages({})).toEqual([]);
      expect(
        getLanguages({
          languages: [
            { name: 'TS', bytes: 100, percentage: 100 },
            { bytes: 5 },
            'bad',
          ],
        }),
      ).toEqual([{ name: 'TS', bytes: 100, percentage: 100 }]);

      expect(getContributors({})).toEqual([]);
      expect(
        getContributors({
          contributors: [
            { login: 'bob', id: 2, avatar_url: null, html_url: 'https://github.com/bob', type: 'User', contributions: 9 },
            { contributions: 1 },
          ],
        }),
      ).toEqual([
        { login: 'bob', id: 2, avatar_url: null, html_url: 'https://github.com/bob', type: 'User', contributions: 9 },
      ]);

      expect(getTags({})).toEqual([]);
      expect(
        getTags({
          tags: [
            {
              name: 'v1',
              commit_sha: 'abc',
              commit_url: 'https://api.github.com/repos/o/r/commits/abc',
              tarball_url: null,
              zipball_url: null,
            },
            { commit_sha: 'x' },
          ],
        }),
      ).toEqual([
        {
          name: 'v1',
          commit_sha: 'abc',
          commit_url: 'https://api.github.com/repos/o/r/commits/abc',
          tarball_url: null,
          zipball_url: null,
        },
      ]);
    });

    it('parses readme summary and returns null for missing/malformed', () => {
      expect(getReadme({})).toBeNull();
      expect(getReadme({ readme: 'nope' })).toBeNull();
      const readme = {
        name: 'README.md',
        path: 'README.md',
        size: 12,
        sha: 'abc',
        html_url: 'https://github.com/o/r/blob/main/README.md',
        download_url: null,
        content: '# hi',
        truncated: false,
      };
      expect(getReadme({ readme })).toEqual(readme);
    });
  });
});