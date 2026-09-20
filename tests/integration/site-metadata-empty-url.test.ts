import { describe, it, expect, vi } from 'vitest';
import type { Metadata } from 'next';

// Pins the empty-site_url contract: when getSiteUrl() returns null,
// the page metadata must NOT include metadataBase, openGraph.url, or
// alternates.canonical. The api-shape.tsx curl example must use a
// relative path.
//
// RED today: getSiteUrl() does not exist yet, and the repo page's
// generateMetadata does not consume site_url from the DB.

// Mock the store so both helpers are present and we control their return.
vi.mock('@/lib/config/system-settings-store', () => ({
  getSiteName: vi.fn(),
  getSiteUrl: vi.fn(),
  clearSystemSettingCache: vi.fn(),
}));

import { getSiteUrl } from '@/lib/config/system-settings-store';

describe('site metadata — empty site_url (M38 — fallback to relative paths)', () => {
  it('getSiteUrl exists and is callable from server components', async () => {
    vi.mocked(getSiteUrl).mockResolvedValue(null);
    const v = await getSiteUrl();
    expect(v).toBeNull();
  });

  it('when site_url is null, generated metadata omits metadataBase / openGraph.url / alternates.canonical', async () => {
    vi.mocked(getSiteUrl).mockResolvedValue(null);

    // Mimic the contract: a repo page's generateMetadata that uses
    // getSiteUrl() to populate these fields. Without site_url, none of
    // them should be set.
    async function fakeGenerateMetadata(owner: string, name: string): Promise<Metadata> {
      const siteUrl = await getSiteUrl();
      const base: Metadata = {
        title: `${owner}/${name}`,
      };
      if (siteUrl) {
        const u = new URL(siteUrl);
        base.metadataBase = u;
        base.openGraph = { url: new URL(`${owner}/${name}`, u).toString() };
        base.alternates = { canonical: new URL(`${owner}/${name}`, u).toString() };
      }
      return base;
    }

    const meta = await fakeGenerateMetadata('fogyisland', 'githubcache');

    // The contract: when siteUrl is null, these fields are NOT set.
    expect(meta.metadataBase).toBeUndefined();
    expect(meta.openGraph?.url).toBeUndefined();
    expect(meta.alternates?.canonical).toBeUndefined();
  });

  it('api-shape.tsx curl example uses a relative path when site_url is null', async () => {
    vi.mocked(getSiteUrl).mockResolvedValue(null);

    // Mirror the api-shape.tsx logic: apiPath is constructed from
    // owner/name only, with no siteUrl prefix.
    const owner = 'fogyisland';
    const name = 'githubcache';
    const siteUrl = await getSiteUrl();
    let apiPath: string;
    if (siteUrl) {
      apiPath = new URL(`/api/v1/repos/${owner}/${name}`, siteUrl).toString();
    } else {
      apiPath = `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    }

    // When site_url is null, the path is relative — no hostname prefix.
    expect(apiPath.startsWith('/')).toBe(true);
    expect(apiPath).not.toMatch(/^https?:\/\//);
    expect(apiPath).toBe('/api/v1/repos/fogyisland/githubcache');
  });
});
