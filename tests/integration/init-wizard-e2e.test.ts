/**
 * End-to-end INIT wizard test.
 *
 * Drives the three server actions the browser wizard calls, in order:
 *
 *   /init/db      -> submitDbConfig    : probe MySQL + write DATABASE_URL to .env
 *   /init/admin   -> submitAdminConfig : bcrypt hash + stash in HttpOnly cookie
 *   /init/execute -> finalizeSetup     : migrate + create admin + lock setup
 *
 * Why an integration test rather than a script: this repo has already hit
 * the "background shell silently killed" failure mode (see
 * feedback_verify_test_output_not_silence), and `next/headers` needs the
 * `vi.mock` shape used by tests/integration/timezone-persistence.test.ts.
 *
 * ⚠️ SIDE EFFECTS — this test WRITES `.env`:
 *   - step 1 rewrites the `DATABASE_URL=` line
 *   - step 3 rewrites `GHC_SETUP_DONE=1` and the tunable defaults
 *   The caller must set `INIT_E2E_DATABASE` to a throwaway database and is
 *   responsible for restoring `.env` afterwards. When `INIT_E2E_DATABASE`
 *   is unset the whole suite is skipped, so a normal `npm test` is unaffected.
 *
 * Run:
 *   INIT_E2E_DATABASE=m32_init_e2e \
 *   INIT_E2E_ADMIN_EMAIL=init-e2e@example.test \
 *   INIT_E2E_ADMIN_PASSWORD=InitE2ePass123 \
 *   INIT_E2E_DB_PASSWORD=<mysql root password> \
 *     npx vitest run tests/integration/init-wizard-e2e.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { readFileSync, copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

const DATABASE = process.env.INIT_E2E_DATABASE;
const ADMIN_EMAIL = process.env.INIT_E2E_ADMIN_EMAIL ?? 'init-e2e@example.test';
const ADMIN_PASSWORD = process.env.INIT_E2E_ADMIN_PASSWORD ?? 'InitE2ePass123';
const DB_USER = process.env.INIT_E2E_DB_USER ?? 'root';
const DB_PASSWORD = process.env.INIT_E2E_DB_PASSWORD ?? '';

const ENV_PATH = path.resolve(process.cwd(), '.env');
const ENV_BACKUP = path.resolve(process.cwd(), '.env.init-e2e.bak');

// ---------------------------------------------------------------------------
// next/headers mock: an in-memory cookie jar so step 2's admin stash survives
// into step 3 exactly like a browser's jar would.
// ---------------------------------------------------------------------------
vi.mock('next/headers', () => {
  const store = new Map<string, string>();
  return {
    cookies: async () => ({
      get: (name: string) => (store.has(name) ? { name, value: store.get(name) } : undefined),
      getAll: () => Array.from(store.entries()).map(([name, value]) => ({ name, value })),
      set: (nameOrOpts: string | { name: string; value: string }, maybeValue?: string) => {
        if (typeof nameOrOpts === 'string') {
          store.set(nameOrOpts, maybeValue ?? '');
        } else {
          store.set(nameOrOpts.name, nameOrOpts.value);
        }
      },
      delete: (name: string) => {
        store.delete(name);
      },
      has: (name: string) => store.has(name),
    }),
  };
});

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

describe.skipIf(!DATABASE)('INIT wizard end-to-end', () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    if (existsSync(ENV_PATH)) {
      copyFileSync(ENV_PATH, ENV_BACKUP);
    }
    prisma = new PrismaClient({
      datasources: {
        db: { url: `mysql://${DB_USER}:${DB_PASSWORD}@127.0.0.1:3306/${DATABASE}` },
      },
    });

    // Drop every table so `ensureFreshSchema` sees a genuinely empty
    // database and takes the create path. Without this, a re-run against a
    // database that still holds tables from a previous run reports
    // alreadyInitialized=true and skips creation — which is exactly the
    // state a stale run left behind on 2026-11-25.
    await prisma.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 0');
    const tables = await prisma.$queryRawUnsafe<Array<{ t: string }>>(
      'SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE()',
    );
    for (const { t } of tables) {
      await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS \`${t}\``);
    }
    await prisma.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 1');
  });

  afterAll(async () => {
    await prisma.$disconnect();
    if (existsSync(ENV_BACKUP)) {
      copyFileSync(ENV_BACKUP, ENV_PATH);
    }
  });

  it('starts from an empty database', async () => {
    const tables = await prisma.$queryRawUnsafe<Array<{ t: string }>>(
      'SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE()',
    );
    expect(tables).toHaveLength(0);
  });

  it('step 1 — submitDbConfig writes DATABASE_URL to .env', async () => {
    const { submitDbConfig } = await import('@/app/init/_actions/submit-db-config');

    const result = await submitDbConfig({
      host: '127.0.0.1',
      port: 3306,
      user: DB_USER,
      password: DB_PASSWORD,
      database: DATABASE,
    });

    expect(result.ok).toBe(true);
    const env = readFileSync(ENV_PATH, 'utf8');
    expect(env).toMatch(new RegExp(`^DATABASE_URL=.*${DATABASE}$`, 'm'));
  });

  it('step 1 — rejects a database name with illegal characters', async () => {
    const { submitDbConfig } = await import('@/app/init/_actions/submit-db-config');

    const result = await submitDbConfig({
      host: '127.0.0.1',
      port: 3306,
      user: DB_USER,
      password: DB_PASSWORD,
      database: 'bad; DROP DATABASE x',
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/数据库名/);
  });

  it('step 2 — submitAdminConfig rejects a short password', async () => {
    const { submitAdminConfig } = await import('@/app/init/_actions/submit-admin-config');
    const result = await submitAdminConfig({ email: ADMIN_EMAIL, password: 'short' });
    expect(result.ok).toBe(false);
  });

  it('step 2 — submitAdminConfig stashes the admin', async () => {
    const { submitAdminConfig } = await import('@/app/init/_actions/submit-admin-config');
    const result = await submitAdminConfig({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    expect(result.ok).toBe(true);
  });

  it('step 3 — finalizeSetup migrates, creates the admin, and locks setup', async () => {
    const { finalizeSetup } = await import('@/app/init/_actions/finalize-setup');
    // Creating ~20 tables plus two bcrypt hashes outruns the 5s default.
    const result = await finalizeSetup();
    expect(result.ok).toBe(true);
  }, 120_000);

  it('step 3 — the admin row exists with role=admin and status=Active', async () => {
    const admin = await prisma.user.findUnique({
      where: { email: ADMIN_EMAIL },
      select: { id: true, role: true, status: true },
    });
    expect(admin).not.toBeNull();
    expect(admin?.role).toBe('admin');
    expect(admin?.status).toBe(0);
  });

  it('step 3 — setup tunables were persisted to .env', async () => {
    const env = readFileSync(ENV_PATH, 'utf8');
    expect(env).toMatch(/^GHC_SETUP_DONE=1$/m);
    expect(env).toMatch(/^SCHEDULER_TICK_MS=\d+$/m);
    expect(env).toMatch(/^SCHEDULER_BATCH_SIZE=\d+$/m);
  });

  it('step 3 — system_settings received the wizard defaults', async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ key: string }>>(
      'SELECT `key` FROM system_settings ORDER BY `key`',
    );
    expect(rows.length).toBeGreaterThan(0);
  });

  it('step 3 — the admin can authenticate with the wizard password', async () => {
    const { verifyPassword } = await import('@/lib/auth/password');
    const row = await prisma.user.findUniqueOrThrow({ where: { email: ADMIN_EMAIL } });
    await expect(verifyPassword(ADMIN_PASSWORD, row.passwordHash as string)).resolves.toBe(true);
  });
});

// A trivially-true companion so the file always reports at least one test
// even when INIT_E2E_DATABASE is unset (describe.skipIf would otherwise
// surface as "no tests" in some reporters).
describe('INIT wizard e2e (gated)', () => {
  it('is skipped unless INIT_E2E_DATABASE is set', () => {
    if (!DATABASE) {
      expect(DATABASE).toBeUndefined();
    } else {
      expect(DATABASE).toBeTruthy();
    }
  });
});
