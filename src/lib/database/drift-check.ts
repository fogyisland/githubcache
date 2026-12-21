import { prisma } from '@/lib/db/client';

/**
 * M28.bug4b — DB schema-drift detection.
 *
 * Detects the silent "dev DB rebuilt without going through prisma migrate"
 * failure mode that we hit on 2026-09-07: users/refresh_jobs/repositories
 * had CREATE_TIME values later than the most recent applied migration,
 * meaning someone DROP+CREATE'd those tables outside Prisma's tracking.
 * No audit trail, no warning — the schema just stopped matching the
 * migration history and 3 admin accounts ended up disabled without any
 * audit row pointing at the cause.
 *
 * Compares:
 *   - The most recent `_prisma_migrations.finished_at` timestamp
 *   - The `CREATE_TIME` of every user-data table in information_schema
 *
 * If a table's CREATE_TIME is later than the most recent migration by
 * more than the grace window (default 5 minutes, configurable via
 * DRIFT_GRACE_MIN env), the result.drifted[] lists each offender. The
 * caller decides whether to fail-fast (CLI script), log warning
 * (server boot), or fail tests (CI).
 *
 * ── M40: timezone-correct comparison ─────────────────────────────────
 * The original implementation compared two timestamps that live on
 * DIFFERENT time bases, which made every table look drifted on any
 * host whose MySQL session timezone is not UTC:
 *
 *   • `_prisma_migrations.finished_at` is a `DATETIME(3)` column. It has
 *     no timezone, and Prisma writes `new Date()` into it verbatim, so
 *     the stored literal is a **UTC wall-clock** value.
 *   • `information_schema.TABLES.CREATE_TIME` is a `TIMESTAMP`. MySQL
 *     stores it as UTC but **renders it in `@@session.time_zone`**, so
 *     the driver hands Node a **local wall-clock** value.
 *
 * Subtracting those two in JS therefore produced a constant skew of
 * exactly the host's UTC offset — 8 hours on the production server
 * (Asia/Singapore, `@@session.time_zone = 'SYSTEM'`). With the default
 * 5-minute grace window EVERY table was reported as drifted
 * (observed: 17/17 tables, driftMin=479), and `/status` showed the
 * service as degraded for a schema that was perfectly intact.
 *
 * The fix performs the comparison **inside MySQL**, where both sides
 * are reduced to the same wall-clock basis before subtracting:
 *
 *   CREATE_TIME (local wall-clock)
 *     − (TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW()) minutes)   ← offset
 *     = CREATE_TIME expressed as a UTC wall-clock
 *
 * ...which is then directly comparable to the UTC-literal
 * `finished_at`. `TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW())` is
 * derived purely from the server clock, so it works on hosts whose
 * `@@session.time_zone` is `SYSTEM` or a fixed offset — no dependency
 * on the `mysql.time_zone_name` tables (which are empty on stock
 * MySQL 5.7 images, where `CONVERT_TZ(..., 'Asia/Singapore', ...)`
 * silently returns NULL).
 *
 * Limitation — DST: the correction uses the UTC offset in effect at
 * query time. On a server zone that observes daylight saving, a table
 * created in the opposite DST phase would be off by one hour, which the
 * default 5-minute grace window would report as drift. Production runs
 * Asia/Singapore (fixed +08:00, no DST), so the result is exact there.
 * Deployments in a DST zone should pin the MySQL session time zone to
 * UTC (`default-time-zone='+00:00'`) rather than rely on SYSTEM.
 *
 * We deliberately do NOT use `CONVERT_TZ` for this reason, and we do
 * not use `UNIX_TIMESTAMP()` on `finished_at` because it would
 * re-interpret that UTC literal as local time and reintroduce the same
 * 8-hour skew in the opposite direction.
 *
 * Coverage note: only catches rebuilds AFTER the most recent migration.
 * Rebuilds that pre-date newer migrations but happen to leave the schema
 * consistent won't trip this check. The audit_log / trigger path is the
 * primary defense against those historical gaps.
 *
 * The check is read-only — it only SELECTs from _prisma_migrations and
 * information_schema. No DDL.
 */

// Tables we care about — these were the 3 affected on 2026-09-07.
// Extend if a new table gets the silent-rebuild treatment.
//
// M42 — the list had drifted behind the schema: `request_log` (M35),
// `github_request_events` (M32.7.6) and `system_settings` (M38) were
// never added, so the boot drift check reported "17/17 healthy" on a
// database that was missing `system_settings` — every page render then
// logged a Prisma error. `tests/unit/drift-check-table-list.test.ts` now
// pins the list against every `@@map` in prisma/schema.prisma, so a new
// model cannot be added without being covered here.
export const DRIFT_CHECK_TABLES = [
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
  'request_log',
  'github_request_events',
  'system_settings',
] as const;

const DEFAULT_GRACE_MIN = 5;

interface MigrationRow {
  finished_at: Date | null;
}

/**
 * Row shape returned by the drift probe.
 *
 * `createEpoch` is the TRUE UTC epoch of the table's CREATE_TIME
 * (seconds). `UNIX_TIMESTAMP()` on a TIMESTAMP column converts the
 * stored UTC instant correctly regardless of the session timezone, so
 * this value is unambiguous — unlike the raw CREATE_TIME the driver
 * would hand back, which is already re-interpreted into local time.
 *
 * `driftMin` is the drift distance in whole minutes, computed by MySQL
 * on a common UTC basis. `null` means the comparison could not be made
 * (e.g. a NULL finished_at).
 */
interface DriftProbeRow {
  TABLE_NAME: string;
  createEpoch: number | bigint | null;
  driftMin: number | bigint | null;
}

/**
 * The information_schema probe.
 *
 * `tzOffsetMin` is the host's current UTC offset in minutes, computed
 * from the server clock. Subtracting it from CREATE_TIME converts the
 * local wall-clock into the UTC wall-clock that `finished_at` uses.
 */
const DRIFT_PROBE_SQL = `
  SELECT
    t.TABLE_NAME                                              AS TABLE_NAME,
    UNIX_TIMESTAMP(t.CREATE_TIME)                             AS createEpoch,
    TIMESTAMPDIFF(
      MINUTE,
      m.last_finished,
      DATE_SUB(
        t.CREATE_TIME,
        INTERVAL (TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW())) MINUTE
      )
    )                                                        AS driftMin
  FROM information_schema.TABLES t
  CROSS JOIN (
    SELECT MAX(finished_at) AS last_finished FROM _prisma_migrations
  ) m
  WHERE t.TABLE_SCHEMA = DATABASE()
    AND t.TABLE_NAME IN (__TABLE_LIST__)
  ORDER BY t.TABLE_NAME
`;

export interface DriftedTable {
  name: string;
  createTime: Date;
  driftMin: number;
}

export interface DriftResult {
  ok: boolean;
  /** Set when _prisma_migrations has no finished rows (fresh DB / un-migrated). */
  noMigrations: boolean;
  /** Last applied migration's finished_at. null when noMigrations. */
  lastFinishedAt: Date | null;
  /** Effective grace window applied (minutes). */
  graceMin: number;
  /** DATABASE() the check ran against. Useful when connection string has
   *  a default schema different from what the operator expected. */
  database: string | null;
  /** Total rows information_schema returned. Useful to catch the
   *  "Prisma tagged template treated DATABASE() as a parameter" bug. */
  tablesScanned: number;
  /** Tables from DRIFT_CHECK_TABLES that the DB doesn't have at all
   *  (CREATE_TIME doesn't exist because the table doesn't exist). */
  missing: string[];
  drifted: DriftedTable[];
  healthy: string[];
  /** Error message when the check could not run at all (DB unreachable etc). */
  error: string | null;
}

/**
 * Build the probe SQL with the table list interpolated.
 *
 * `$queryRawUnsafe` is required because `DATABASE()` must be passed as
 * a raw SQL token. Prisma's `$queryRaw` tagged template treats
 * `DATABASE()` as a parameter binding, which yields zero rows — we hit
 * this exact bug on the first dev:server boot and the log showed
 * tablesScanned: 0 even though the DB clearly had 3+ tables.
 */
function buildProbeSql(): string {
  const list = DRIFT_CHECK_TABLES.map((t) => `'${t}'`).join(',');
  return DRIFT_PROBE_SQL.replace('__TABLE_LIST__', list);
}

/** Normalize a MySQL numeric (number | bigint | string) to a JS number. */
function toNumber(value: number | bigint | string | null): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'bigint' ? Number(value) : Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Run the schema-drift check against the current Prisma-connected database.
 *
 * Pure read: no side effects on the DB or the Prisma client. Safe to call
 * from CLI scripts, server startup, and tests. Does not disconnect — the
 * caller owns the Prisma client lifecycle.
 */
export async function checkDrift(
  graceMin: number = Number(process.env['DRIFT_GRACE_MIN'] ?? DEFAULT_GRACE_MIN),
): Promise<DriftResult> {
  try {
    const lastMigration = await prisma.$queryRaw<MigrationRow[]>`
      SELECT finished_at FROM _prisma_migrations
      WHERE finished_at IS NOT NULL
      ORDER BY finished_at DESC LIMIT 1
    `;
    const lastFinishedAt = lastMigration[0]?.finished_at ?? null;

    if (lastFinishedAt === null) {
      // 1.0 schema freeze (2026-09-13): empty _prisma_migrations no longer
      // means "un-migrated DB". Two cases share the empty-table state:
      //   (a) genuinely fresh DB that hasn't run init yet — drift tables
      //       will be missing too, treat as before (ok: false)
      //   (b) post-init DB where `npm run init` ran CREATE TABLE via
      //       init-schema.ts and then wiped _prisma_migrations to keep
      //       it mirroring the (empty) prisma/migrations/ dir — all
      //       expected tables are present, that's a clean state, not drift.
      // Distinguish by re-running the information_schema probe: if every
      // table we care about exists, the DB is initialized — ok: true.
      const tables = await runProbe();
      const foundNames = new Set(tables.map((t) => t.TABLE_NAME));
      const missing: string[] = [];
      for (const expected of DRIFT_CHECK_TABLES) {
        if (!foundNames.has(expected)) missing.push(expected);
      }
      if (missing.length > 0) {
        return {
          ok: false,
          noMigrations: true,
          lastFinishedAt: null,
          graceMin,
          database: await currentDatabase(),
          tablesScanned: tables.length,
          missing,
          drifted: [],
          healthy: [],
          error: 'no migrations recorded in _prisma_migrations',
        };
      }
      return {
        ok: true,
        noMigrations: true,
        lastFinishedAt: null,
        graceMin,
        database: await currentDatabase(),
        tablesScanned: tables.length,
        missing: [],
        drifted: [],
        healthy: DRIFT_CHECK_TABLES.filter((t) => foundNames.has(t)),
        error: null,
      };
    }

    const tables = await runProbe();

    const graceMs = graceMin * 60 * 1000;
    const drifted: DriftedTable[] = [];
    const healthy: string[] = [];
    const missing: string[] = [];

    // Detect expected tables that did not show up in information_schema
    // — those count as "missing", not "healthy", so we surface them
    // loudly instead of silently skipping.
    const foundNames = new Set(tables.map((t) => t.TABLE_NAME));
    for (const expected of DRIFT_CHECK_TABLES) {
      if (!foundNames.has(expected)) {
        missing.push(expected);
      }
    }

    for (const t of tables) {
      // MySQL already computed the drift on a common UTC basis, so the
      // comparison here is a plain integer comparison — no timezone
      // arithmetic in JS.
      const driftMin = toNumber(t.driftMin);
      if (driftMin === null) {
        // The comparison could not be made (e.g. NULL finished_at on the
        // MAX() side). Treat as healthy rather than falsely drifting.
        healthy.push(t.TABLE_NAME);
        continue;
      }
      if (driftMin * 60_000 > graceMs) {
        drifted.push({
          name: t.TABLE_NAME,
          createTime: epochToDate(t.createEpoch),
          driftMin,
        });
      } else {
        healthy.push(t.TABLE_NAME);
      }
    }

    return {
      ok: drifted.length === 0 && missing.length === 0,
      noMigrations: false,
      lastFinishedAt,
      graceMin,
      database: await currentDatabase(),
      tablesScanned: tables.length,
      missing,
      drifted,
      healthy,
      error: null,
    };
  } catch (e: unknown) {
    return {
      ok: false,
      noMigrations: false,
      lastFinishedAt: null,
      graceMin,
      database: null,
      tablesScanned: 0,
      missing: [],
      drifted: [],
      healthy: [],
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Execute the information_schema probe.
 *
 * Kept separate so both the "no migrations" branch and the normal
 * branch share exactly one SQL definition (and therefore one timezone
 * convention).
 */
async function runProbe(): Promise<DriftProbeRow[]> {
  const rows = (await prisma.$queryRawUnsafe(
    buildProbeSql(),
  )) as DriftProbeRow[];
  return rows;
}

/** Build a Date from a MySQL epoch-seconds value. */
function epochToDate(epoch: number | bigint | null): Date {
  const n = toNumber(epoch);
  if (n === null) return new Date(0);
  return new Date(n * 1000);
}

/** Returns the schema name of the current connection (DATABASE()). */
async function currentDatabase(): Promise<string | null> {
  try {
    const rows = (await prisma.$queryRawUnsafe(
      'SELECT DATABASE() AS db',
    )) as { db: string }[];
    return rows[0]?.db ?? null;
  } catch {
    return null;
  }
}
