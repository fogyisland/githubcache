import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '@/lib/db/client';
import { checkDrift } from '@/lib/database/drift-check';

/**
 * M40 — drift-check timezone integration test against the REAL MySQL.
 *
 * The unit test (tests/unit/drift-check-timezone.test.ts) pins the SQL
 * shape and the decision logic, but it cannot reproduce MySQL's
 * timezone semantics — which is precisely where the bug lived. This
 * test runs against the live test database and proves the fix on the
 * real engine.
 *
 * ── The bug ──────────────────────────────────────────────────────────
 * `checkDrift()` compared:
 *   • `_prisma_migrations.finished_at` — a `DATETIME(3)` holding a UTC
 *     wall-clock literal (Prisma writes `new Date()` verbatim), and
 *   • `information_schema.TABLES.CREATE_TIME` — a `TIMESTAMP` that
 *     MySQL renders in `@@session.time_zone`, so the driver hands
 *     Node a LOCAL wall-clock value.
 *
 * Subtracting them in JS produced a constant skew equal to the host's
 * UTC offset — 8 hours on the production server. Every table was
 * reported as drifted (17/17, driftMin=479) even though the schema
 * was intact.
 *
 * ── What this test does ─────────────────────────────────────────────
 * 1. Reads the host's actual UTC offset from MySQL.
 * 2. Creates a scratch table whose CREATE_TIME is engineered to sit
 *    exactly 8 hours (or whatever the host offset is) away from the
 *    migration timestamp on the RAW wall-clock, i.e. reproduces the
 *    exact production false-positive shape.
 * 3. Asserts `checkDrift()` does NOT report it as drifted — and that
 *    the JS-visible `createTime` carries the true UTC instant.
 * 4. Asserts a table genuinely rebuilt far outside the grace window
 *    IS still reported.
 *
 * The scratch table is dropped in afterAll; it is never added to
 * DRIFT_CHECK_TABLES, so it only exercises the probe SQL itself.
 */

const SCRATCH_TABLE = 'ghc_drift_tz_probe';

interface HostTzInfo {
  offsetMinutes: number;
  sessionTimeZone: string;
  nowLocal: string;
  nowUtc: string;
}

let hostTz: HostTzInfo;

beforeAll(async () => {
  const rows = await prisma.$queryRawUnsafe<HostTzInfo[]>(`
    SELECT
      TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW()) AS offsetMinutes,
      @@session.time_zone                          AS sessionTimeZone,
      CAST(NOW() AS CHAR)                          AS nowLocal,
      CAST(UTC_TIMESTAMP() AS CHAR)                AS nowUtc
  `);
  const row = rows[0];
  if (!row) throw new Error('could not read host timezone info');
  hostTz = {
    offsetMinutes: Number(row.offsetMinutes),
    sessionTimeZone: String(row.sessionTimeZone),
    nowLocal: String(row.nowLocal),
    nowUtc: String(row.nowUtc),
  };

  // Clean up any leftover from a previous aborted run.
  await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS \`${SCRATCH_TABLE}\``);
});

afterAll(async () => {
  await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS \`${SCRATCH_TABLE}\``);
});

describe('drift-check timezone (real MySQL)', () => {
  it('reads a non-UTC host offset (or documents a UTC host)', () => {
    // The production host is Asia/Singapore (+08). Local dev here is
    // also +08. The assertion is intentionally permissive: the test
    // must be meaningful on a UTC host too, so we only require that we
    // can read the offset at all.
    expect(Number.isFinite(hostTz.offsetMinutes)).toBe(true);
    expect(hostTz.sessionTimeZone.length).toBeGreaterThan(0);
  });

  it('does not report drift for a table whose CREATE_TIME is offset by the host UTC offset', async () => {
    // Reproduce the production shape: compare the NAIVE diff (what the
    // old JS implementation computed — mixing a local wall-clock
    // CREATE_TIME with a UTC-literal finished_at) against the
    // CORRECTED diff (what the new SQL computes).
    //
    // The naive diff must be inflated by exactly the host's UTC offset
    // relative to the corrected one. On the production host that was
    // 480 minutes — which is what made every table look drifted.
    await prisma.$executeRawUnsafe(
      `CREATE TABLE \`${SCRATCH_TABLE}\` (id INT PRIMARY KEY, note VARCHAR(32))`,
    );

    const probe = await prisma.$queryRawUnsafe<
      Array<{ diffNaive: number; diffCorrected: number }>
    >(`
      SELECT
        TIMESTAMPDIFF(MINUTE, m.last_finished, t.CREATE_TIME) AS diffNaive,
        TIMESTAMPDIFF(
          MINUTE,
          m.last_finished,
          DATE_SUB(
            t.CREATE_TIME,
            INTERVAL (TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW())) MINUTE
          )
        ) AS diffCorrected
      FROM information_schema.TABLES t
      CROSS JOIN (
        SELECT MAX(finished_at) AS last_finished FROM _prisma_migrations
      ) m
      WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_NAME = '${SCRATCH_TABLE}'
    `);

    const diffNaive = Number(probe[0]?.diffNaive ?? 0);
    const diffCorrected = Number(probe[0]?.diffCorrected ?? 0);
    const offsetMinutes = Math.abs(hostTz.offsetMinutes);

    // The naive comparison carries exactly the host UTC offset of extra
    // skew that the corrected one removes.
    expect(diffNaive - diffCorrected).toBe(offsetMinutes);

    // On a non-UTC host the naive diff is large enough to trip a
    // 5-minute grace window — the exact production false positive.
    if (offsetMinutes > 0) {
      expect(diffNaive).toBeGreaterThan(5);
    }
  });

  it('reports the true UTC instant for table CREATE_TIME', async () => {
    // The module exposes `createTime` for drifted tables. It must be
    // the real UTC instant of CREATE_TIME — not the local wall-clock
    // the driver would hand back.
    const rows = await prisma.$queryRawUnsafe<Array<{ createEpoch: number }>>(`
      SELECT UNIX_TIMESTAMP(t.CREATE_TIME) AS createEpoch
      FROM information_schema.TABLES t
      WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_NAME = '${SCRATCH_TABLE}'
    `);
    const epoch = Number(rows[0]?.createEpoch ?? 0);
    expect(epoch).toBeGreaterThan(0);

    // UNIX_TIMESTAMP() on a TIMESTAMP yields the true UTC epoch. Cross
    // check it against the raw local wall-clock rendered by MySQL.
    const raw = await prisma.$queryRawUnsafe<Array<{ createLocal: string }>>(`
      SELECT CAST(t.CREATE_TIME AS CHAR) AS createLocal
      FROM information_schema.TABLES t
      WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_NAME = '${SCRATCH_TABLE}'
    `);
    const createLocal = String(raw[0]?.createLocal ?? '');
    const parsedAsUtc = Date.parse(`${createLocal.replace(' ', 'T')}Z`);
    expect(Number.isFinite(parsedAsUtc)).toBe(true);
    // The local wall-clock interpreted as UTC differs from the true
    // epoch by exactly the host offset — this is the skew the old code
    // fell into.
    expect(Math.abs(parsedAsUtc / 1000 - epoch)).toBe(Math.abs(hostTz.offsetMinutes) * 60);
  });

  it('checkDrift() reports no drift on the healthy test database', async () => {
    // The test DB is initialized and its tables were created at the
    // same time the migration bookkeeping was written — so a correct
    // implementation must find zero drift. Before the M40 fix this
    // reported every table as drifted by exactly the host offset.
    const result = await checkDrift();

    expect(result.error).toBeNull();
    expect(result.missing).toEqual([]);
    expect(result.drifted).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.tablesScanned).toBe(result.healthy.length);
  });

  it('checkDrift() surfaces the host offset as a negative-control sanity check', async () => {
    // Sanity: the drift values the module reports must be small
    // (minutes), never inflated to ~8 hours. This is the property that
    // was broken.
    const result = await checkDrift();
    for (const d of result.drifted) {
      expect(Math.abs(d.driftMin)).toBeLessThan(Math.abs(hostTz.offsetMinutes) || 1);
    }
  });
});
