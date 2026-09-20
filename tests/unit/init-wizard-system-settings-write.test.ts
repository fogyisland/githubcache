import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

// Pins the fresh-install seed behaviour: lockSetupSubtask must upsert
// a site_name row AND must NOT upsert a site_url row. Mirrors the
// existing tests/unit/lock-setup-subtask.test.ts pattern — mock
// next/headers, mock node:fs for in-memory .env, add a Prisma mock.

const { systemSettingMock } = vi.hoisted(() => ({
  systemSettingMock: {
    upsert: vi.fn().mockResolvedValue({
      key: 'site_name',
      value: 'GitHub Metadata Cache',
    }),
    findUnique: vi.fn(),
  },
}));

type CookieSetOpts = {
  name: string;
  value: string;
  httpOnly?: boolean;
  sameSite?: string;
  secure?: boolean;
  path?: string;
  maxAge?: number;
};
const cookieSets: CookieSetOpts[] = [];

vi.mock('next/headers', () => ({
  cookies: () => ({
    getAll: () => [],
    get: () => undefined,
    set: (opts: CookieSetOpts) => {
      cookieSets.push(opts);
    },
    delete: () => undefined,
  }),
}));

const envContent: { value: string } = {
  value: 'DATABASE_URL=mysql://root:pw@127.0.0.1:3306/test\n',
};
vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  return {
    ...actual,
    readFileSync: (path: string, _enc: string) => {
      if (typeof path === 'string' && path.endsWith('.env')) return envContent.value;
      return actual.readFileSync(path, _enc as never);
    },
    writeFileSync: (path: string, data: string) => {
      if (typeof path === 'string' && path.endsWith('.env')) {
        envContent.value = String(data);
        return;
      }
      return actual.writeFileSync(path, data);
    },
    existsSync: (path: string) => {
      if (typeof path === 'string' && path.endsWith('.env')) return true;
      return actual.existsSync(path);
    },
  };
});

vi.mock('@/lib/db/client', () => ({
  prisma: {
    systemSetting: systemSettingMock,
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $transaction: vi.fn().mockImplementation(async (ops: Promise<unknown>[]) =>
      Promise.all(ops),
    ),
  },
}));

import { lockSetupSubtask } from '@/app/init/_actions/finalize-setup';

describe('lockSetupSubtask (M38 — fresh-install seed: system_settings upsert)', () => {
  beforeEach(() => {
    cookieSets.length = 0;
    envContent.value =
      'DATABASE_URL=mysql://root:pw@127.0.0.1:3306/test\nPORT=5002\n';
    delete process.env.GHC_SETUP_DONE;
    systemSettingMock.upsert.mockClear();
  });

  afterEach(() => {
    delete process.env.GHC_SETUP_DONE;
  });

  it('upserts a site_name row with value "GitHub Metadata Cache"', async () => {
    const r = await lockSetupSubtask();
    expect(r.ok).toBe(true);

    const siteNameCall = systemSettingMock.upsert.mock.calls.find(
      (call) =>
        typeof call[0] === 'object' &&
        call[0] !== null &&
        'where' in call[0] &&
        (call[0] as { where: { key: string } }).where.key === 'site_name',
    );
    expect(siteNameCall, 'systemSetting.upsert must be called with key="site_name"').toBeDefined();
    const arg = siteNameCall![0] as {
      where: { key: string };
      update: { value: string };
      create: { key: string; value: string };
    };
    expect(arg.update.value).toBe('GitHub Metadata Cache');
    expect(arg.create.value).toBe('GitHub Metadata Cache');
  });

  it('does NOT upsert a site_url row (operator-configured only)', async () => {
    const r = await lockSetupSubtask();
    expect(r.ok).toBe(true);

    const siteUrlCall = systemSettingMock.upsert.mock.calls.find(
      (call) =>
        typeof call[0] === 'object' &&
        call[0] !== null &&
        'where' in call[0] &&
        (call[0] as { where: { key: string } }).where.key === 'site_url',
    );
    expect(siteUrlCall, 'systemSetting.upsert must NOT be called with key="site_url"').toBeUndefined();
  });

  it('still writes the GHC_SETUP_DONE=1 .env line (existing M32.6.5 contract preserved)', async () => {
    const r = await lockSetupSubtask();
    expect(r.ok).toBe(true);
    expect(envContent.value).toContain('GHC_SETUP_DONE=1');
  });
});
