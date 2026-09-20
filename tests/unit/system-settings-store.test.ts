import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Tests pin the contract for src/lib/config/system-settings-store.ts.
// Mirrors the globalThis pin + TTL pattern from
// tests/unit/binary-check.test.ts (uses vi.resetModules() + delete
// globalThis.__ghcSystemSettings to simulate Next.js split-chunks
// route-worker isolation).
//
// Contract summary:
//   - getSystemSetting(key) → string | null (NOT undefined) from DB
//   - setSystemSetting(key, value) → upsert into DB
//   - 30s TTL cache pinned to globalThis.__ghcSystemSettings
//   - clearSystemSettingCache() resets the pin and triggers re-read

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

beforeEach(() => {
  vi.resetModules();
  delete (globalThis as { __ghcSystemSettings?: unknown }).__ghcSystemSettings;
  systemSettingMock.upsert.mockReset();
  systemSettingMock.findUnique.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('system-settings-store (M38 — site_name + site_url DB cache)', () => {
  it('getSystemSetting reads from DB when row exists', async () => {
    systemSettingMock.findUnique.mockResolvedValue({
      key: 'site_name',
      value: 'Acme Cache',
    });
    const { getSystemSetting } = await import('@/lib/config/system-settings-store');
    const value = await getSystemSetting('site_name');
    expect(value).toBe('Acme Cache');
    expect(systemSettingMock.findUnique).toHaveBeenCalledWith({ where: { key: 'site_name' } });
  });

  it('getSystemSetting returns null when row missing', async () => {
    systemSettingMock.findUnique.mockResolvedValue(null);
    const { getSystemSetting } = await import('@/lib/config/system-settings-store');
    expect(await getSystemSetting('site_url')).toBeNull();
  });

  it('setSystemSetting upserts a row (second call overwrites)', async () => {
    systemSettingMock.upsert.mockResolvedValue({ key: 'site_name', value: 'New Name' });
    const { setSystemSetting } = await import('@/lib/config/system-settings-store');
    await setSystemSetting('site_name', 'First');
    await setSystemSetting('site_name', 'New Name');
    expect(systemSettingMock.upsert).toHaveBeenCalledTimes(2);
    expect(systemSettingMock.upsert).toHaveBeenLastCalledWith({
      where: { key: 'site_name' },
      update: { value: 'New Name' },
      create: { key: 'site_name', value: 'New Name' },
    });
  });

  it('cache state pinned to globalThis.__ghcSystemSettings (survives split-chunks isolation)', async () => {
    systemSettingMock.findUnique.mockResolvedValueOnce({
      key: 'site_name',
      value: 'Pinned Value',
    });

    const mod1 = await import('@/lib/config/system-settings-store');
    const v1 = await mod1.getSystemSetting('site_name');
    expect(v1).toBe('Pinned Value');
    expect(systemSettingMock.findUnique).toHaveBeenCalledTimes(1);

    // Simulate the Next.js route worker picking up a DIFFERENT module
    // instance (vi.resetModules() forces a fresh import). Without the
    // globalThis pin, the cache would miss and findUnique would be
    // called again — the assertion below proves the pin works.
    vi.resetModules();
    const mod2 = await import('@/lib/config/system-settings-store');
    const v2 = await mod2.getSystemSetting('site_name');
    expect(v2).toBe('Pinned Value');
    expect(systemSettingMock.findUnique).toHaveBeenCalledTimes(1); // still 1, not 2
  });

  it('clearSystemSettingCache resets the pin — next getSystemSetting re-reads the DB', async () => {
    systemSettingMock.findUnique.mockResolvedValueOnce({
      key: 'site_name',
      value: 'Old',
    });
    const mod1 = await import('@/lib/config/system-settings-store');
    await mod1.getSystemSetting('site_name');

    systemSettingMock.findUnique.mockResolvedValueOnce({
      key: 'site_name',
      value: 'New',
    });

    const { clearSystemSettingCache } = await import('@/lib/config/system-settings-store');
    clearSystemSettingCache();
    const mod2 = await import('@/lib/config/system-settings-store');
    const v = await mod2.getSystemSetting('site_name');
    expect(v).toBe('New');
    expect(systemSettingMock.findUnique).toHaveBeenCalledTimes(2);
  });

  it('30s TTL — row update not visible until cache expires', async () => {
    vi.useFakeTimers();
    const now = Date.now();
    vi.setSystemTime(now);

    systemSettingMock.findUnique.mockResolvedValueOnce({
      key: 'site_name',
      value: 'Initial',
    });
    const mod1 = await import('@/lib/config/system-settings-store');
    await mod1.getSystemSetting('site_name');

    // Simulate a DB update 5s later — cache should still serve old value.
    vi.setSystemTime(now + 5_000);
    systemSettingMock.findUnique.mockResolvedValueOnce({
      key: 'site_name',
      value: 'Updated',
    });
    const v1 = await mod1.getSystemSetting('site_name');
    expect(v1).toBe('Initial');
    expect(systemSettingMock.findUnique).toHaveBeenCalledTimes(1);

    // After 30s elapsed, cache expires and re-reads.
    vi.setSystemTime(now + 31_000);
    const v2 = await mod1.getSystemSetting('site_name');
    expect(v2).toBe('Updated');
    expect(systemSettingMock.findUnique).toHaveBeenCalledTimes(2);
  });
});
