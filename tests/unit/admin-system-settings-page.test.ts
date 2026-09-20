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

const systemSettingMock = {
  upsert: vi.fn(),
  findUnique: vi.fn(),
};

const clearCacheMock = vi.fn();

vi.mock('@/lib/config/system-settings-store', () => ({
  getSystemSetting: vi.fn(),
  setSystemSetting: vi.fn(),
  clearSystemSettingCache: clearCacheMock,
}));

vi.mock('@/app/admin/system-settings/_actions/save-system-settings', () => ({
  saveSystemSettings: vi.fn(),
}));

vi.mock('@prisma/client', () => ({
  PrismaClient: vi.fn(() => ({
    systemSetting: systemSettingMock,
    $disconnect: vi.fn(),
  })),
}));

beforeEach(() => {
  vi.resetModules();
  delete (globalThis as { __ghcSystemSettings?: unknown }).__ghcSystemSettings;
  systemSettingMock.upsert.mockReset();
  systemSettingMock.findUnique.mockReset();
  clearCacheMock.mockReset();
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
    expect(clearCacheMock).toHaveBeenCalled();
  });

  it('saveSystemSettings rejects invalid site_url with error state and does NOT upsert site_url', async () => {
    const { saveSystemSettings } = await import(
      '@/app/admin/system-settings/_actions/save-system-settings'
    );

    systemSettingMock.upsert.mockResolvedValue({});

    const fd = new FormData();
    fd.set('site_name', 'Acme Cache');
    fd.set('site_url', 'not-a-url');

    const result = await saveSystemSettings({ status: 'idle' }, fd);
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(typeof result.message).toBe('string');
      expect(result.message.length).toBeGreaterThan(0);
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
    expect(clearCacheMock).not.toHaveBeenCalled();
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
