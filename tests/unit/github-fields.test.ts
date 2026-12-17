import { describe, it, expect } from 'vitest';
import { parseRepoResponse } from '@/lib/github/fields';

describe('parseRepoResponse', () => {
  it('normalizes core fields', () => {
    const out = parseRepoResponse({
      name: 'react',
      stargazers_count: 1,
      default_branch: 'main',
      license: { spdx_id: 'MIT' },
      topics: ['ui'],
    });
    expect(out.name).toBe('react');
    expect(out.stars).toBe(1);
    expect(out.defaultBranch).toBe('main');
    expect(out.license).toBe('MIT');
    expect(out.topics).toEqual(['ui']);
  });

  it('handles missing license and topics', () => {
    const out = parseRepoResponse({ name: 'r', default_branch: 'main' });
    expect(out.license).toBeNull();
    expect(out.topics).toEqual([]);
  });
});

describe('parseRepoResponse — M20.8 version + branches', () => {
  it('extracts latest_release when GitHub nests a published release', () => {
    const out = parseRepoResponse(
      {
        name: 'r',
        default_branch: 'main',
        latest_release: {
          tag_name: 'v1.2.3',
          name: 'Release 1.2.3',
          published_at: '2026-08-15T10:00:00Z',
          html_url: 'https://github.com/o/r/releases/tag/v1.2.3',
          prerelease: false,
          draft: false,
          tarball_url: 'https://api.github.com/o/r/tarball/v1.2.3',
          zipball_url: 'https://api.github.com/o/r/zipball/v1.2.3',
          assets: [
            { name: 'a.tar.gz', size: 100 },
            { name: 'b.zip', size: 200 },
          ],
        },
      },
      [],
      [],
    );
    expect(out.latestRelease).toEqual({
      tag_name: 'v1.2.3',
      name: 'Release 1.2.3',
      published_at: '2026-08-15T10:00:00Z',
      created_at: null,
      target_commitish: null,
      html_url: 'https://github.com/o/r/releases/tag/v1.2.3',
      prerelease: false,
      draft: false,
      tarball_url: 'https://api.github.com/o/r/tarball/v1.2.3',
      zipball_url: 'https://api.github.com/o/r/zipball/v1.2.3',
      author_login: null,
      author_avatar_url: null,
      body: null,
      assets_count: 2,
      assets: [
        {
          name: 'a.tar.gz',
          content_type: null,
          size: 100,
          download_count: 0,
          browser_download_url: '',
        },
        {
          name: 'b.zip',
          content_type: null,
          size: 200,
          download_count: 0,
          browser_download_url: '',
        },
      ],
    });
  });

  it('sets latestRelease=null when repo has zero releases', () => {
    const out = parseRepoResponse(
      { name: 'r', default_branch: 'main', latest_release: null },
      [],
      [],
    );
    expect(out.latestRelease).toBeNull();
    expect(out.recentReleases).toEqual([]);
    expect(out.releaseCount).toBe(0);
  });

  it('populates recentReleases + releaseCount from listReleases', () => {
    const releases = [
      {
        tag_name: 'v1.0.0',
        name: '1.0',
        published_at: '2026-01-01T00:00:00Z',
        html_url: 'https://github.com/o/r/releases/tag/v1.0.0',
        prerelease: false,
        draft: false,
        tarball_url: null,
        zipball_url: null,
        assets: [{ name: 'a' }],
      },
      {
        tag_name: 'v1.1.0-beta',
        name: '1.1 beta',
        published_at: '2026-02-01T00:00:00Z',
        html_url: 'https://github.com/o/r/releases/tag/v1.1.0-beta',
        prerelease: true,
        draft: false,
        tarball_url: null,
        zipball_url: null,
        assets: [],
      },
    ];
    const out = parseRepoResponse({ name: 'r', default_branch: 'main' }, releases, []);
    expect(out.recentReleases).toHaveLength(2);
    expect(out.recentReleases[0]!.tag_name).toBe('v1.0.0');
    expect(out.recentReleases[1]!.prerelease).toBe(true);
    expect(out.releaseCount).toBe(2);
    // latestRelease is null because rawRepo had no `latest_release` field
    expect(out.latestRelease).toBeNull();
  });

  it('keeps recentReleases empty when listReleases returns []', () => {
    const out = parseRepoResponse({ name: 'r', default_branch: 'main' }, [], []);
    expect(out.recentReleases).toEqual([]);
    expect(out.releaseCount).toBe(0);
  });

  it('populates branches with name + protected + commit_sha', () => {
    const branches = [
      { name: 'main', protected: true, commit: { sha: 'abc123' } },
      { name: 'develop', protected: false, commit: { sha: 'def456' } },
    ];
    const out = parseRepoResponse({ name: 'r', default_branch: 'main' }, [], branches);
    expect(out.branches).toEqual([
      { name: 'main', protected: true, commit_sha: 'abc123', commit_url: null },
      { name: 'develop', protected: false, commit_sha: 'def456', commit_url: null },
    ]);
  });

  it('defaults branches[] to empty when rawBranches is omitted', () => {
    const out = parseRepoResponse({ name: 'r', default_branch: 'main' });
    expect(out.branches).toEqual([]);
  });

  it('treats malformed release payload defensively (no thrown errors)', () => {
    const out = parseRepoResponse(
      { name: 'r', default_branch: 'main' },
      // Missing almost every field — should not throw
      [{ tag_name: 'broken' }],
      // Missing commit.sha — should default to empty string
      [{ name: 'no-sha', protected: false }],
    );
    expect(out.recentReleases[0]!.tag_name).toBe('broken');
    expect(out.recentReleases[0]!.name).toBeNull();
    expect(out.recentReleases[0]!.assets_count).toBe(0);
    expect(out.branches[0]!.commit_sha).toBe('');
  });
});

describe('parseRepoResponse — enriched core fields', () => {
  it('projects owner, parent/source, features and additional core fields', () => {
    const out = parseRepoResponse({
      name: 'r',
      full_name: 'o/r',
      html_url: 'https://github.com/o/r',
      clone_url: 'https://github.com/o/r.git',
      ssh_url: 'git@github.com:o/r.git',
      private: true,
      visibility: 'private',
      fork: true,
      is_template: true,
      default_branch: 'main',
      stargazers_count: 10,
      forks_count: 3,
      subscribers_count: 2,
      open_issues_count: 7,
      network_count: 4,
      size: 512,
      license: { spdx_id: 'MIT', name: 'MIT License' },
      has_issues: true,
      has_projects: false,
      has_wiki: true,
      has_pages: true,
      has_discussions: true,
      has_downloads: false,
      allow_forking: false,
      web_commit_signoff_required: true,
      owner: {
        login: 'o',
        id: 1,
        type: 'Organization',
        avatar_url: 'https://avatars.example/o',
        html_url: 'https://github.com/o',
      },
      parent: {
        full_name: 'up/r',
        html_url: 'https://github.com/up/r',
        default_branch: 'trunk',
        stargazers_count: 99,
      },
    });
    expect(out.fullName).toBe('o/r');
    expect(out.htmlUrl).toBe('https://github.com/o/r');
    expect(out.cloneUrl).toBe('https://github.com/o/r.git');
    expect(out.sshUrl).toBe('git@github.com:o/r.git');
    expect(out.visibility).toBe('private');
    expect(out.fork).toBe(true);
    expect(out.isTemplate).toBe(true);
    expect(out.openIssues).toBe(7);
    expect(out.networkCount).toBe(4);
    expect(out.sizeKb).toBe(512);
    expect(out.license).toBe('MIT');
    expect(out.licenseName).toBe('MIT License');
    expect(out.ownerInfo).toEqual({
      login: 'o',
      id: 1,
      type: 'Organization',
      avatar_url: 'https://avatars.example/o',
      html_url: 'https://github.com/o',
    });
    expect(out.parent).toEqual({
      full_name: 'up/r',
      html_url: 'https://github.com/up/r',
      default_branch: 'trunk',
      stars: 99,
    });
    expect(out.features).toEqual({
      has_issues: true,
      has_projects: false,
      has_wiki: true,
      has_pages: true,
      has_discussions: true,
      has_downloads: false,
      allow_forking: false,
      web_commit_signoff_required: true,
    });
  });

  it('derives visibility from private when missing and defaults features', () => {
    const out = parseRepoResponse({ name: 'r', default_branch: 'main', private: false });
    expect(out.visibility).toBe('public');
    expect(out.features.has_issues).toBe(true);
    expect(out.features.has_downloads).toBe(true);
    expect(out.features.allow_forking).toBe(true);
    expect(out.features.has_wiki).toBe(false);
    expect(out.ownerInfo).toBeNull();
    expect(out.parent).toBeNull();
    expect(out.source).toBeNull();
  });
});

describe('parseRepoResponse — enriched release + branch', () => {
  it('projects release author, body, assets and target_commitish', () => {
    const releases = [
      {
        tag_name: 'v2',
        name: 'Two',
        published_at: '2026-02-01T00:00:00Z',
        created_at: '2026-01-31T00:00:00Z',
        target_commitish: 'main',
        html_url: 'https://github.com/o/r/releases/tag/v2',
        prerelease: false,
        draft: false,
        tarball_url: null,
        zipball_url: null,
        author: { login: 'alice', avatar_url: 'https://avatars.example/alice' },
        body: 'Notes for v2',
        assets: [
          {
            name: 'app.zip',
            content_type: 'application/zip',
            size: 1234,
            download_count: 5,
            browser_download_url: 'https://example.com/app.zip',
          },
        ],
      },
    ];
    const out = parseRepoResponse({ name: 'r', default_branch: 'main' }, releases, []);
    const rel = out.recentReleases[0]!;
    expect(rel.created_at).toBe('2026-01-31T00:00:00Z');
    expect(rel.target_commitish).toBe('main');
    expect(rel.author_login).toBe('alice');
    expect(rel.author_avatar_url).toBe('https://avatars.example/alice');
    expect(rel.body).toBe('Notes for v2');
    expect(rel.assets_count).toBe(1);
    expect(rel.assets).toEqual([
      {
        name: 'app.zip',
        content_type: 'application/zip',
        size: 1234,
        download_count: 5,
        browser_download_url: 'https://example.com/app.zip',
      },
    ]);
  });

  it('truncates long release body and caps assets at 20', () => {
    const body = 'x'.repeat(5000);
    const assets = Array.from({ length: 25 }, (_, i) => ({ name: `a${i}` }));
    const out = parseRepoResponse(
      { name: 'r', default_branch: 'main' },
      [{ tag_name: 'v', body, assets }],
      [],
    );
    expect(out.recentReleases[0]!.body!.length).toBe(4000);
    expect(out.recentReleases[0]!.assets).toHaveLength(20);
    expect(out.recentReleases[0]!.assets_count).toBe(25);
  });

  it('projects branch commit_url from commit.url', () => {
    const out = parseRepoResponse({ name: 'r', default_branch: 'main' }, [], [
      {
        name: 'main',
        protected: true,
        commit: { sha: 'abc', url: 'https://api.github.com/repos/o/r/commits/abc' },
      },
    ]);
    expect(out.branches[0]).toEqual({
      name: 'main',
      protected: true,
      commit_sha: 'abc',
      commit_url: 'https://api.github.com/repos/o/r/commits/abc',
    });
  });
});

describe('parseRepoResponse — secondary endpoints', () => {
  it('parses languages map into sorted breakdown with percentages', () => {
    const out = parseRepoResponse({ name: 'r', default_branch: 'main' }, [], [], {
      languages: { TypeScript: 750, JavaScript: 250 },
    });
    expect(out.languages).toEqual([
      { name: 'TypeScript', bytes: 750, percentage: 75 },
      { name: 'JavaScript', bytes: 250, percentage: 25 },
    ]);
  });

  it('returns empty languages for malformed input', () => {
    const out = parseRepoResponse({ name: 'r', default_branch: 'main' }, [], [], {
      languages: 'nope',
    });
    expect(out.languages).toEqual([]);
  });

  it('parses contributors, tags and readme (base64 + truncation)', () => {
    const readmeText = Buffer.from('# Hello\n\nWorld', 'utf8').toString('base64');
    const out = parseRepoResponse({ name: 'r', default_branch: 'main' }, [], [], {
      contributors: [
        {
          login: 'bob',
          id: 2,
          avatar_url: 'https://avatars.example/bob',
          html_url: 'https://github.com/bob',
          type: 'User',
          contributions: 12,
        },
      ],
      tags: [
        {
          name: 'v1.0.0',
          commit: { sha: 'abc', url: 'https://api.github.com/repos/o/r/commits/abc' },
          tarball_url: 'https://api.github.com/o/r/tarball/v1.0.0',
          zipball_url: null,
        },
      ],
      readme: {
        name: 'README.md',
        path: 'README.md',
        size: 13,
        sha: 'sha1',
        html_url: 'https://github.com/o/r/blob/main/README.md',
        content: readmeText,
        encoding: 'base64',
      },
      readmeMaxChars: 5,
    });
    expect(out.contributors).toEqual([
      {
        login: 'bob',
        id: 2,
        avatar_url: 'https://avatars.example/bob',
        html_url: 'https://github.com/bob',
        type: 'User',
        contributions: 12,
      },
    ]);
    expect(out.tags).toEqual([
      {
        name: 'v1.0.0',
        commit_sha: 'abc',
        commit_url: 'https://api.github.com/repos/o/r/commits/abc',
        tarball_url: 'https://api.github.com/o/r/tarball/v1.0.0',
        zipball_url: null,
      },
    ]);
    expect(out.readme).not.toBeNull();
    expect(out.readme!.content).toBe('# Hel');
    expect(out.readme!.truncated).toBe(true);
    expect(out.readme!.name).toBe('README.md');
  });

  it('sets readme=null when no readme supplied', () => {
    const out = parseRepoResponse({ name: 'r', default_branch: 'main' });
    expect(out.readme).toBeNull();
    expect(out.languages).toEqual([]);
    expect(out.contributors).toEqual([]);
    expect(out.tags).toEqual([]);
  });
});