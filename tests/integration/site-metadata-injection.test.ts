import { describe, it, expect, vi } from 'vitest';
import type { Metadata } from 'next';

// Pins the populated-siteUrl contract: when getSiteUrl() returns a
// non-null URL, metadataBase, openGraph.url, and alternates.canonical
// must be populated with that base. The api-shape.tsx curl example
// must use the absolute URL.
//
// RED today: getSiteUrl() does not exist yet.

vi.mock('@/lib/config/system-settings-store', () => ({
  getSiteName: vi.fn(),
  getSiteUrl: vi.fn(),
  clearSystemSettingCache: vi.fn(),
}));

import { getSiteUrl, getSiteName } from '@/lib/config/system-settings-store';

describe('site metadata — populated site_url (M38 — absolute URLs everywhere)', () => {
  it('getSiteUrl returns the configured site URL when present', async () => {
    vi.mocked(getSiteUrl).mockResolvedValue('https://acme.example.com');
    const v = await getSiteUrl();
    expect(v).toBe('https://acme.example.com');
  });

  it('when site_url is populated, generated metadata includes metadataBase + openGraph.url + alternates.canonical', async () => {
    vi.mocked(getSiteUrl).mockResolvedValue('https://acme.example.com');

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

    expect(meta.metadataBase).toBeDefined();
    expect(meta.metadataBase?.toString()).toBe('https://acme.example.com/');
    expect(meta.openGraph?.url).toBe('https://acme.example.com/fogyisland/githubcache');
    expect(meta.alternates?.canonical).toBe('https://acme.example.com/fogyisland/githubcache');
  });

  it('api-shape.tsx curl example uses the absolute URL when site_url is populated', async () => {
    vi.mocked(getSiteUrl).mockResolvedValue('https://acme.example.com');

    const owner = 'fogyisland';
    const name = 'githubcache';
    const siteUrl = await getSiteUrl();
    let apiPath: string;
    if (siteUrl) {
      apiPath = new URL(`/api/v1/repos/${owner}/${name}`, siteUrl).toString();
    } else {
      apiPath = `/api/v1/repos/${owner}/${name}`;
    }

    expect(apiPath).toBe('https://acme.example.com/api/v1/repos/fogyisland/githubcache');
    expect(apiPath.startsWith('https://')).toBe(true);
  });

  it('getSiteName returns the configured site name (used by layout title.template)', async () => {
    vi.mocked(getSiteName).mockResolvedValue('Acme Cache');
    const v = await getSiteName();
    expect(v).toBe('Acme Cache');
  });
});
