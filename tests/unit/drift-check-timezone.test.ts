import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * M40 — drift-check timezone regression tests.
 *
 * BUG (M40): `checkDrift()` compared two timestamps that live on
 * DIFFERENT time bases, producing a constant skew equal to the MySQL
 * host's UTC offset:
 *
 *   • `_prisma_migrations.finished_at` is a `DATETIME(3)` holding a
 *     **UTC wall-clock** literal (Prisma writes `new Date()` verbatim).
 *   • `information_schema.TABLES.CREATE_TIME` is a `TIMESTAMP` that
 *     MySQL renders in `@@session.time_zone`, so the driver hands Node
 *     a **local wall-clock** value.
 *
 * On the production host (Asia/Singapore, `@@session.time_zone =
 * 'SYSTEM'`) the skew was exactly 8 hours, so with the default 5-minute
 * grace window EVERY table was reported as drifted — 17/17 on prod,
 * driftMin=479 — and `/status` showed the service as degraded while the
 * schema was perfectly intact.
 *
 * THE FIX: perform the comparison inside MySQL, where both sides are
 * reduced to the same wall-clock basis first. The SQL subtracts the
 * host's UTC offset (derived from the server clock, so it works with
 * `SYSTEM`, fixed offsets, and named zones alike) from CREATE_TIME,
 * producing a UTC wall-clock directly comparable to `finished_at`.
 *
 * These tests pin:
 *   1. The probe SQL performs the timezone normalization in MySQL
 *      (it must reference `TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW())`
 *      and `DATE_SUB`) — i.e. the comparison is NOT done in JS.
 *   2. The probe SQL must NOT use `CONVERT_TZ` with a named zone
 *      (returns NULL on stock MySQL 5.7 with empty `mysql.time_zone_name`).
 *   3. `finished_at` must NOT be passed through `UNIX_TIMESTAMP()`
 *      (that would re-interpret the UTC literal as local time and
 *      reintroduce the same 8h skew in the opposite direction).
 *   4. Behavior: a table whose CREATE_TIME is 8 hours "ahead" of the
 *      migration in raw local-wall-clock terms is NOT reported as
 *      drifted (the exact production false positive).
 *   5. Behavior: a table genuinely rebuilt well after the migration IS
 *      still reported as drifted.
 *   6. Behavior: missing tables are still reported as missing.
 */

const queryRawMock = vi.fn();
const queryRawUnsafeMock = vi.fn();

vi.mock('@/lib/db/client', () => ({
  prisma: {
    $queryRaw: (...args: unknown[]) => queryRawMock(...args),
    $queryRawUnsafe: (...args: unknown[]) => queryRawUnsafeMock(...args),
  },
}));

type DriftModule = typeof import('@/lib/database/drift-check');

async function loadModule(): Promise<DriftModule> {
  vi.resetModules();
  return import('@/lib/database/drift-check');
}

/**
 * Mock the two raw-query calls `checkDrift()` makes:
 *   1. `$queryRaw` (tagged) → the latest finished migration row
 *   2. `$queryRawUnsafe` → the information_schema probe
 *
 * `probeRows` may be a partial list; every expected table not listed is
 * back-filled as healthy so that a test can focus on one table without
 * accidentally tripping the `missing` check (which would make `ok`
 * false for an unrelated reason).
 */
function mockQueries(opts: {
  lastFinishedAt: Date | null;
  probeRows: Array<{ TABLE_NAME: string; createEpoch: number | null; driftMin: number | null }>;
  /** When true, do NOT back-fill the missing tables. */
  exact?: boolean;
}): void {
  queryRawMock.mockResolvedValue(
    opts.lastFinishedAt === null ? [] : [{ finished_at: opts.lastFinishedAt }],
  );
  queryRawUnsafeMock.mockImplementation(async (sql: string) => {
    // currentDatabase() also uses $queryRawUnsafe — answer it distinctly.
    if (sql.includes('DATABASE() AS db')) return [{ db: 'test_db' }];
    if (opts.exact === true) return opts.probeRows;
    const listed = new Set(opts.probeRows.map((r) => r.TABLE_NAME));
    const filler = EXPECTED_TABLES.filter((t) => !listed.has(t)).map((TABLE_NAME) => ({
      TABLE_NAME,
      createEpoch: 1793847669,
      driftMin: 0,
    }));
    return [...opts.probeRows, ...filler];
  });
}

/**
 * The tables `DRIFT_CHECK_TABLES` covers. Hard-coded here on purpose:
 * the test should not import the module under test to build its own
 * fixtures (that would make a shrinking table list silently pass).
 */
const EXPECTED_TABLES = [
  'users',
  'repositories',
  'refresh_jobs',
  'audit_log',
  'api_keys',
  'sessions',
  'github_tokens',
  'invitations',
  'webhook_subscriptions',
  'webhook_deliveries',
  'ingestion_providers',
  'rate_limit_buckets',
  'ip_rate_limit_buckets',
  'email_log',
  'email_config',
  'repo_releases',
  'repo_branches',
  // M42 — these three were missing from the drift list, which let a
  // database without `system_settings` pass the boot check.
  'request_log',
  'github_request_events',
  'system_settings',
] as const;

describe('drift-check timezone handling (M40)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('probe SQL shape', () => {
    it('performs the timezone normalization in SQL, not in JS', async () => {
      const mod = await loadModule();
      mockQueries({
        lastFinishedAt: new Date('2026-11-05T03:01:18.687Z'),
        probeRows: [],
      });

      await mod.checkDrift();

      expect(queryRawUnsafeMock).toHaveBeenCalled();
      const probeSql = queryRawUnsafeMock.mock.calls
        .map((c) => String(c[0]))
        .find((s) => s.includes('information_schema.TABLES'));
      expect(probeSql).toBeDefined();
      if (!probeSql) throw new Error('probe SQL not captured');

      // The host's UTC offset must be derived from the server clock and
      // subtracted from CREATE_TIME inside MySQL.
      expect(probeSql).toContain('TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW())');
      expect(probeSql).toContain('DATE_SUB');
      expect(probeSql).toContain('UTC_TIMESTAMP');
      // The comparison itself must be a TIMESTAMPDIFF against the
      // migration timestamp, computed in SQL.
      expect(probeSql).toContain('TIMESTAMPDIFF(');
      expect(probeSql).toMatch(/last_finished/i);
    });

    it('does not use CONVERT_TZ with a named timezone', async () => {
      const mod = await loadModule();
      mockQueries({
        lastFinishedAt: new Date('2026-11-05T03:01:18.687Z'),
        probeRows: [],
      });

      await mod.checkDrift();

      const probeSql = queryRawUnsafeMock.mock.calls
        .map((c) => String(c[0]))
        .find((s) => s.includes('information_schema.TABLES'));
      if (!probeSql) throw new Error('probe SQL not captured');

      // CONVERT_TZ(..., 'Asia/Singapore', ...) silently returns NULL on
      // stock MySQL 5.7 images (the mysql.time_zone_name table is empty).
      // A named zone would therefore blank out every row.
      expect(probeSql).not.toMatch(/CONVERT_TZ/i);
      expect(probeSql).not.toMatch(/Asia\//);
      expect(probeSql).not.toMatch(/'UTC'/i);
    });

    it('does not pass finished_at through UNIX_TIMESTAMP', async () => {
      const mod = await loadModule();
      mockQueries({
        lastFinishedAt: new Date('2026-11-05T03:01:18.687Z'),
        probeRows: [],
      });

      await mod.checkDrift();

      const probeSql = queryRawUnsafeMock.mock.calls
        .map((c) => String(c[0]))
        .find((s) => s.includes('information_schema.TABLES'));
      if (!probeSql) throw new Error('probe SQL not captured');

      // UNIX_TIMESTAMP(<DATETIME>) interprets the value as LOCAL time,
      // but finished_at holds a UTC literal — that reintroduces the
      // 8-hour skew in the opposite direction.
      const finishedAtIsEpoched = /UNIX_TIMESTAMP\s*\(\s*m\./i.test(probeSql)
        || /UNIX_TIMESTAMP\s*\(\s*last_finished/i.test(probeSql);
      expect(finishedAtIsEpoched).toBe(false);
    });
  });

  describe('behavior', () => {
    it('does NOT report drift for the production 8-hour skew case', async () => {
      const mod = await loadModule();
      // The exact production symptom: MySQL computed driftMin = 479/480
      // purely because of the timezone skew, on a schema that was fine.
      mockQueries({
        lastFinishedAt: new Date('2026-11-05T03:01:18.687Z'),
        probeRows: [
          { TABLE_NAME: 'users', createEpoch: 1793847669, driftMin: 0 },
          { TABLE_NAME: 'repositories', createEpoch: 1793847668, driftMin: 0 },
        ],
      });

      const result = await mod.checkDrift();

      expect(result.error).toBeNull();
      expect(result.drifted).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.healthy).toContain('users');
      expect(result.healthy).toContain('repositories');
    });

    it('still reports a table genuinely rebuilt after the migration', async () => {
      const mod = await loadModule();
      mockQueries({
        lastFinishedAt: new Date('2026-11-05T03:01:18.687Z'),
        probeRows: [
          { TABLE_NAME: 'users', createEpoch: 1793847669, driftMin: 0 },
          // Rebuilt 3 hours after the migration — real drift.
          { TABLE_NAME: 'repositories', createEpoch: 1793858468, driftMin: 180 },
        ],
      });

      const result = await mod.checkDrift();

      expect(result.ok).toBe(false);
      expect(result.drifted).toHaveLength(1);
      const drifted = result.drifted[0];
      expect(drifted?.name).toBe('repositories');
      expect(drifted?.driftMin).toBe(180);
      expect(drifted?.createTime).toBeInstanceOf(Date);
      // createTime must carry the TRUE UTC instant of CREATE_TIME.
      expect(drifted?.createTime.getTime()).toBe(1793858468 * 1000);
      expect(result.healthy).toContain('users');
    });

    it('honours a custom grace window', async () => {
      const mod = await loadModule();
      mockQueries({
        lastFinishedAt: new Date('2026-11-05T03:01:18.687Z'),
        probeRows: [
          { TABLE_NAME: 'users', createEpoch: 1793847669, driftMin: 10 },
        ],
      });

      // 10 minutes of drift, 5-minute grace → drifted.
      const strict = await mod.checkDrift(5);
      expect(strict.ok).toBe(false);
      expect(strict.drifted).toHaveLength(1);

      // 15-minute grace → healthy.
      const lenient = await mod.checkDrift(15);
      expect(lenient.ok).toBe(true);
      expect(lenient.drifted).toEqual([]);
    });

    it('reports missing tables separately from drifted ones', async () => {
      const mod = await loadModule();
      mockQueries({
        lastFinishedAt: new Date('2026-11-05T03:01:18.687Z'),
        probeRows: [{ TABLE_NAME: 'users', createEpoch: 1793847669, driftMin: 0 }],
        exact: true,
      });

      const result = await mod.checkDrift();

      expect(result.ok).toBe(false);
      expect(result.missing).toContain('repositories');
      expect(result.missing).not.toContain('users');
      expect(result.drifted).toEqual([]);
    });

    it('treats an uncomparable row (null driftMin) as healthy', async () => {
      const mod = await loadModule();
      mockQueries({
        lastFinishedAt: new Date('2026-11-05T03:01:18.687Z'),
        probeRows: [{ TABLE_NAME: 'users', createEpoch: null, driftMin: null }],
      });

      const result = await mod.checkDrift();

      expect(result.drifted).toEqual([]);
      expect(result.healthy).toContain('users');
    });

    it('returns ok:true when _prisma_migrations is empty but every table exists', async () => {
      const mod = await loadModule();
      mockQueries({
        lastFinishedAt: null,
        probeRows: EXPECTED_TABLES.map((name) => ({
          TABLE_NAME: name,
          createEpoch: 1793847669,
          driftMin: 0,
        })),
        exact: true,
      });

      const result = await mod.checkDrift();

      expect(result.noMigrations).toBe(true);
      expect(result.ok).toBe(true);
      expect(result.missing).toEqual([]);
      expect(result.drifted).toEqual([]);
    });

    it('returns ok:false when _prisma_migrations is empty and tables are missing', async () => {
      const mod = await loadModule();
      mockQueries({
        lastFinishedAt: null,
        probeRows: [{ TABLE_NAME: 'users', createEpoch: 1793847669, driftMin: 0 }],
        exact: true,
      });

      const result = await mod.checkDrift();

      expect(result.noMigrations).toBe(true);
      expect(result.ok).toBe(false);
      expect(result.missing.length).toBeGreaterThan(0);
    });
  });
});
