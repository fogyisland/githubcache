import { describe, it, expect, vi, beforeEach } from 'vitest';

// M38.x regression guard — system-settings-store.ts must NOT instantiate
// a new PrismaClient itself. The prior `(PrismaClient as unknown as ...)
// ()()` hack worked with vi.fn test mocks but crashed on the real ES
// class in production (TypeError: Class constructor PrismaClient cannot
// be invoked without 'new'). The fix is to import the shared `prisma`
// proxy from @/lib/db/client.
//
// This test imports the source as a string and asserts it does NOT
// contain `new PrismaClient(` or `(PrismaClient`. It also asserts the
// module loads + reads from the mocked shared prisma correctly.

describe('system-settings-store — no direct PrismaClient instantiation (M38.x)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('does not import PrismaClient directly from @prisma/client', async () => {
    const source = await import('node:fs').then((fs) =>
      fs.readFileSync('src/lib/config/system-settings-store.ts', 'utf8'),
    );
    expect(source).not.toMatch(/from\s+['"]@prisma\/client['"]/);
    expect(source).not.toMatch(/new\s+PrismaClient\s*\(/);
    expect(source).not.toMatch(/\(PrismaClient/);
  });

  it('does import the shared prisma proxy from @/lib/db/client', async () => {
    const source = await import('node:fs').then((fs) =>
      fs.readFileSync('src/lib/config/system-settings-store.ts', 'utf8'),
    );
    expect(source).toMatch(/from\s+['"]@\/lib\/db\/client['"]/);
    expect(source).toMatch(/\bprisma\b/);
  });

  it('getSystemSetting reads through the shared prisma proxy', async () => {
    const systemSettingMock = {
      upsert: vi.fn(),
      findUnique: vi.fn().mockResolvedValue({ key: 'site_name', value: 'Acme' }),
    };

    vi.doMock('@/lib/db/client', () => ({
      prisma: { systemSetting: systemSettingMock },
    }));

    const mod = await import('@/lib/config/system-settings-store');
    const value = await mod.getSystemSetting('site_name');
    expect(value).toBe('Acme');
    expect(systemSettingMock.findUnique).toHaveBeenCalledWith({
      where: { key: 'site_name' },
    });
  });
});