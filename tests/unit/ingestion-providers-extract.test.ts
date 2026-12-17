import { describe, it, expect } from 'vitest';
import {
  extractGitHubReposFromText,
  parseGitHubUrl,
} from '@/lib/ingestion/providers/extract';

describe('parseGitHubUrl — valid forms', () => {
  it('parses https URL', () => {
    expect(parseGitHubUrl('https://github.com/vercel/next.js')).toEqual({
      owner: 'vercel',
      name: 'next.js',
    });
  });

  it('parses https URL with .git suffix', () => {
    expect(parseGitHubUrl('https://github.com/vercel/next.js.git')).toEqual({
      owner: 'vercel',
      name: 'next.js',
    });
  });

  it('parses http URL', () => {
    expect(parseGitHubUrl('http://github.com/o/n')).toEqual({ owner: 'o', name: 'n' });
  });

  it('parses URL without scheme', () => {
    expect(parseGitHubUrl('github.com/vercel/next.js')).toEqual({
      owner: 'vercel',
      name: 'next.js',
    });
  });

  it('parses SSH shorthand', () => {
    expect(parseGitHubUrl('git@github.com:vercel/next.js.git')).toEqual({
      owner: 'vercel',
      name: 'next.js',
    });
  });

  it('parses URL with trailing slash', () => {
    expect(parseGitHubUrl('https://github.com/o/n/')).toEqual({ owner: 'o', name: 'n' });
  });

  it('parses owner with dots and dashes', () => {
    expect(parseGitHubUrl('https://github.com/my.org/my-repo.js')).toEqual({
      owner: 'my.org',
      name: 'my-repo.js',
    });
  });

  it('is case-insensitive on host', () => {
    expect(parseGitHubUrl('https://GITHUB.COM/o/n')).toEqual({ owner: 'o', name: 'n' });
  });

  it('trims surrounding whitespace', () => {
    expect(parseGitHubUrl('  https://github.com/o/n  \n')).toEqual({
      owner: 'o',
      name: 'n',
    });
  });

  it('parses www and deep web URLs (tree/blob/releases)', () => {
    expect(parseGitHubUrl('https://www.github.com/o/n')).toEqual({ owner: 'o', name: 'n' });
    expect(parseGitHubUrl('https://github.com/vercel/next.js/tree/canary/packages')).toEqual({
      owner: 'vercel',
      name: 'next.js',
    });
    expect(parseGitHubUrl('https://github.com/o/n/blob/main/README.md')).toEqual({
      owner: 'o',
      name: 'n',
    });
    expect(parseGitHubUrl('https://github.com/o/n/releases/tag/v1.0.0?x=1#top')).toEqual({
      owner: 'o',
      name: 'n',
    });
  });

  it('parses git protocol variants', () => {
    expect(parseGitHubUrl('git+https://github.com/o/n.git')).toEqual({ owner: 'o', name: 'n' });
    expect(parseGitHubUrl('git://github.com/o/n.git')).toEqual({ owner: 'o', name: 'n' });
    expect(parseGitHubUrl('ssh://git@github.com/o/n.git')).toEqual({ owner: 'o', name: 'n' });
    expect(parseGitHubUrl('git+ssh://git@github.com/o/n.git')).toEqual({ owner: 'o', name: 'n' });
  });

  it('parses raw / codeload / api URLs', () => {
    expect(parseGitHubUrl('https://raw.githubusercontent.com/o/n/main/file.py')).toEqual({
      owner: 'o',
      name: 'n',
    });
    expect(parseGitHubUrl('https://codeload.github.com/o/n/zip/refs/heads/main')).toEqual({
      owner: 'o',
      name: 'n',
    });
    expect(parseGitHubUrl('https://api.github.com/repos/o/n')).toEqual({ owner: 'o', name: 'n' });
    expect(parseGitHubUrl('https://api.github.com/repos/o/n/releases/latest')).toEqual({
      owner: 'o',
      name: 'n',
    });
  });

  it('parses npm shorthand and bare owner/name', () => {
    expect(parseGitHubUrl('github:o/n')).toEqual({ owner: 'o', name: 'n' });
    expect(parseGitHubUrl('gh:o/n#main')).toEqual({ owner: 'o', name: 'n' });
    expect(parseGitHubUrl('o/n')).toEqual({ owner: 'o', name: 'n' });
    expect(parseGitHubUrl('o/n.git')).toEqual({ owner: 'o', name: 'n' });
    expect(parseGitHubUrl('o/n#branch')).toEqual({ owner: 'o', name: 'n' });
  });
});

describe('parseGitHubUrl — invalid forms', () => {
  it('returns null for empty string', () => {
    expect(parseGitHubUrl('')).toBeNull();
  });

  it('returns null for whitespace-only string', () => {
    expect(parseGitHubUrl('   ')).toBeNull();
  });

  it('returns null for GitLab URL', () => {
    expect(parseGitHubUrl('https://gitlab.com/foo/bar')).toBeNull();
  });

  it('returns null for Bitbucket URL', () => {
    expect(parseGitHubUrl('https://bitbucket.org/foo/bar')).toBeNull();
  });

  it('returns null for malformed GitHub URL (no owner/name)', () => {
    expect(parseGitHubUrl('https://github.com/')).toBeNull();
  });

  it('returns null for arbitrary text', () => {
    expect(parseGitHubUrl('this is not a url')).toBeNull();
  });

  it('returns null for non-string input', () => {
    expect(parseGitHubUrl(null)).toBeNull();
    expect(parseGitHubUrl(undefined)).toBeNull();
    expect(parseGitHubUrl(42)).toBeNull();
    expect(parseGitHubUrl({})).toBeNull();
  });

  it('returns null for reserved GitHub site routes', () => {
    expect(parseGitHubUrl('https://github.com/topics/react')).toBeNull();
    expect(parseGitHubUrl('https://github.com/orgs/vercel')).toBeNull();
    expect(parseGitHubUrl('https://github.com/login')).toBeNull();
    expect(parseGitHubUrl('https://github.com/marketplace/actions')).toBeNull();
  });

  it('returns null for other known git hosts in shorthand form', () => {
    expect(parseGitHubUrl('gitlab.com/foo/bar')).toBeNull();
    expect(parseGitHubUrl('gitee.com/foo/bar')).toBeNull();
    expect(parseGitHubUrl('codeberg.org/foo/bar')).toBeNull();
  });

  it('returns null for malformed owner/name segments', () => {
    expect(parseGitHubUrl('https://github.com/../n')).toBeNull();
    expect(parseGitHubUrl('https://github.com/o/..')).toBeNull();
    expect(parseGitHubUrl('https://github.com/-bad/n')).toBeNull();
  });
});

describe('extractGitHubReposFromText', () => {
  it('extracts unique repos in order of first appearance', () => {
    const text = [
      'See https://github.com/vercel/next.js for details.',
      'Also <a href="https://github.com/facebook/react">react</a>',
      'Dup: https://github.com/Vercel/Next.js.',
      'Raw: https://raw.githubusercontent.com/o/n/main/README.md',
      'Shorthand: github:foo/bar',
    ].join('\n');
    expect(extractGitHubReposFromText(text)).toEqual([
      { owner: 'vercel', name: 'next.js' },
      { owner: 'facebook', name: 'react' },
      { owner: 'o', name: 'n' },
      { owner: 'foo', name: 'bar' },
    ]);
  });

  it('ignores reserved routes and returns [] for empty/non-matching text', () => {
    expect(extractGitHubReposFromText('')).toEqual([]);
    expect(extractGitHubReposFromText('nothing to see here')).toEqual([]);
    expect(
      extractGitHubReposFromText('https://github.com/topics/react https://gitlab.com/a/b'),
    ).toEqual([]);
  });
});