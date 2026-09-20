import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Pins idempotency: running the seed (both migration and wizard paths)
// must not overwrite a row the operator already set. If site_name
// already has a value, the wizard must skip the upsert (or upsert with
// the existing value — contract: never silently overwrite). The
// migration must use INSERT IGNORE or ON DUPLICATE KEY UPDATE value = value.

const systemSettingMock = {
  upsert: vi.fn(),
  findUnique: vi.fn(),
  create: vi.fn(),
};

vi.mock('@prisma/client', () => ({
  PrismaClient: vi.fn(() => ({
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
    $disconnect: vi.fn(),
  })),
}));

// --- Mock next/headers + node:fs for the wizard sub-case ---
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

// --- Migration SQL reader (same as file 2) ---
const MIGRATIONS_DIR = join(process.cwd(), 'prisma/migrations');

function loadMigrationSql(): string {
  const dirs = readdirSync(MIGRATIONS_DIR).filter((d) =>
    d.endsWith('_add_system_settings'),
  );
  if (dirs.length === 0) {
    throw new Error('add_system_settings migration not found');
  }
  const target = dirs.sort().at(-1);
  if (!target) {
    throw new Error('add_system_settings migration not found');
  }
  return readFileSync(join(MIGRATIONS_DIR, target, 'migration.sql'), 'utf8');
}

beforeEach(() => {
  vi.resetModules();
  cookieSets.length = 0;
  envContent.value =
    'DATABASE_URL=mysql://root:pw@127.0.0.1:3306/test\nPORT=5002\n';
  systemSettingMock.upsert.mockReset();
  systemSettingMock.create.mockReset();
  systemSettingMock.findUnique.mockReset();
});

afterEach(() => {
  delete process.env.GHC_SETUP_DONE;
});

describe('system-settings no-overwrite-existing (M38 — idempotency contract)', () => {
  it('wizard: if site_name already exists, lockSetupSubtask does not overwrite it', async () => {
    // Pre-condition: site_name is already present.
    systemSettingMock.findUnique.mockResolvedValue({
      key: 'site_name',
      value: 'Custom Operator Name',
    });
    // The mock upsert/create — if the wizard uses upsert, it must
    // upsert with the EXISTING value (not the seed "GitHub Metadata Cache").
    systemSettingMock.upsert.mockResolvedValue({
      key: 'site_name',
      value: 'Custom Operator Name',
    });

    const { lockSetupSubtask } = await import('@/app/init/_actions/finalize-setup');
    const r = await lockSetupSubtask();
    expect(r.ok).toBe(true);

    // Find any site_name upsert — its value must NOT be the seed default.
    const siteNameCalls = systemSettingMock.upsert.mock.calls.filter(
      (call) =>
        typeof call[0] === 'object' &&
        call[0] !== null &&
        'where' in call[0] &&
        (call[0] as { where: { key: string } }).where.key === 'site_name',
    );
    if (siteNameCalls.length > 0) {
      // If the wizard chose to upsert anyway, the value must match the existing row.
      for (const call of siteNameCalls) {
        const arg = call[0] as {
          where: { key: string };
          update: { value: string };
          create: { key: string; value: string };
        };
        expect(arg.update.value).toBe('Custom Operator Name');
        expect(arg.create.value).toBe('Custom Operator Name');
      }
    }
    // Either no upsert call (wizard skipped it entirely), or every upsert
    // carries the existing value — never the seed default.
  });

  it('migration SQL preserves existing rows — uses INSERT IGNORE or ON DUPLICATE KEY UPDATE value = value', () => {
    const sql = loadMigrationSql();
    const usesInsertIgnore = /INSERT\s+IGNORE\s+INTO\s+`?system_settings`?/i.test(sql);
    const usesOnDuplicateNoop = /ON\s+DUPLICATE\s+KEY\s+UPDATE\s+`?value`?\s*=\s*`?value`?/i.test(
      sql,
    );
    expect(
      usesInsertIgnore || usesOnDuplicateNoop,
      'Migration must use INSERT IGNORE or ON DUPLICATE KEY UPDATE value = value to preserve existing rows',
    ).toBe(true);
  });
});
