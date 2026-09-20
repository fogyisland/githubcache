import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Pins the admin page contract:
//   - src/app/admin/system-settings/page.tsx exports a default async
//     server component.
//   - The page imports saveSystemSettings action + SystemSettingsForm.
//   - saveSystemSettings(prev, formData) upserts site_name and (when
//     valid) site_url, clears the cache, returns { status, applied } or
//     { status: 'error', message }.
//
// RED today: the page module and action don't exist yet.

// M38 R1 (round 2) — DO NOT mock the store module either. The previous
// R1 fix removed the action mock; the store mock was still swallowing
// `setSystemSetting` calls (a bare `vi.fn()` with no implementation
// never reaches Prisma). Mocking the store defeats the point of these
// tests, which pin the real action's behavior end-to-end. Same pattern
// as `system-settings-store.test.ts` (mock only `@prisma/client`, let
// the real store import the mocked Prisma instance).

const systemSettingMock = {
  upsert: vi.fn(),
  findUnique: vi.fn(),
};

vi.mock('@prisma/client', () => ({
  PrismaClient: vi.fn(() => ({
    systemSetting: systemSettingMock,
    $disconnect: vi.fn(),
  })),
}));

// revalidatePath requires a Next.js request context that vitest does
// not provide; calling it throws "static generation store missing".
// Stub it as a no-op so the action's success path can run end-to-end
// against the real store + mocked Prisma.
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

beforeEach(() => {
  vi.resetModules();
  // The real store pins its cache state to globalThis (M32.7 / M34.x
  // pattern); clear it so each test starts with an empty cache. Without
  // this, a cached value from an earlier test would short-circuit the
  // mocked Prisma and `findUnique.mockResolvedValueOnce(...)` would
  // never fire.
  delete (globalThis as { __ghcSystemSettings?: unknown }).__ghcSystemSettings;
  systemSettingMock.upsert.mockReset();
  systemSettingMock.findUnique.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('admin /admin/system-settings page (M38 — page + action contract)', () => {
  it('page module exists and exports a default async server component', async () => {
    // The import must resolve without throwing a module-not-found error.
    const mod = await import('@/app/admin/system-settings/page');
    expect(typeof mod.default).toBe('function');
  });

  it('saveSystemSettings action upserts site_name and site_url (when valid) and clears the cache', async () => {
    const { saveSystemSettings } = await import(
      '@/app/admin/system-settings/_actions/save-system-settings'
    );
    const storeModule = await import(
      '@/lib/config/system-settings-store'
    );
    const clearSpy = vi.spyOn(storeModule, 'clearSystemSettingCache');

    systemSettingMock.upsert.mockResolvedValue({});

    // Build a minimal FormData carrying both site_name and a valid site_url.
    const fd = new FormData();
    fd.set('site_name', 'Acme Cache');
    fd.set('site_url', 'https://acme.example.com');

    const result = await saveSystemSettings({ status: 'idle' }, fd);
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.applied).toBe(2);
    }

    // Both upserts fired.
    const upsertKeys = systemSettingMock.upsert.mock.calls.map(
      (call) =>
        (
          call[0] as { where: { key: string } }
        ).where.key,
    );
    expect(upsertKeys).toContain('site_name');
    expect(upsertKeys).toContain('site_url');

    // Cache was cleared so the next read picks up the new values.
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
  });

  it('saveSystemSettings rejects invalid site_url with error state and does NOT upsert site_url', async () => {
    const { saveSystemSettings } = await import(
      '@/app/admin/system-settings/_actions/save-system-settings'
    );
    const storeModule = await import(
      '@/lib/config/system-settings-store'
    );
    const clearSpy = vi.spyOn(storeModule, 'clearSystemSettingCache');

    systemSettingMock.upsert.mockResolvedValue({});

    const fd = new FormData();
    fd.set('site_name', 'Acme Cache');
    fd.set('site_url', 'not-a-url');

    const result = await saveSystemSettings({ status: 'idle' }, fd);
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      const message: string = result.message as string;
      expect(typeof message).toBe('string');
      expect(message.length).toBeGreaterThan(0);
    }

    // site_url must NOT have been upserted.
    const siteUrlUpserts = systemSettingMock.upsert.mock.calls.filter(
      (call) =>
        (
          call[0] as { where: { key: string } }
        ).where.key === 'site_url',
    );
    expect(siteUrlUpserts.length).toBe(0);

    // Cache is NOT cleared when the action fails (nothing changed).
    expect(clearSpy).not.toHaveBeenCalled();
    clearSpy.mockRestore();
  });

  it('saveSystemSettings accepts an empty site_url (clears the row) without erroring', async () => {
    const { saveSystemSettings } = await import(
      '@/app/admin/system-settings/_actions/save-system-settings'
    );

    systemSettingMock.upsert.mockResolvedValue({});

    const fd = new FormData();
    fd.set('site_name', 'Acme Cache');
    fd.set('site_url', '');

    const result = await saveSystemSettings({ status: 'idle' }, fd);
    // Empty string is a valid "operator chose to unset site_url" — applied=1 (site_name only).
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.applied).toBe(1);
    }
  });
});
