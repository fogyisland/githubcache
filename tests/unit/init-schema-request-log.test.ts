import { describe, it, expect } from 'vitest';
import {
  getCreateTableStatements,
} from '@/lib/db/init-schema';

/**
 * M36.5.1 — regression test for the init-schema ↔ M35 migration drift.
 *
 * Background: M35 added `last_error TEXT` and `error_kind VARCHAR(64)`
 * + an index on (error_kind, created_at) to the `request_log` table
 * (migration `20260917121200_add_request_log_error`). M35's ingestion
 * report + 7-day retention cron rely on those columns existing.
 *
 * `prisma migrate deploy` brings existing deploys up to speed, but a
 * brand-new deploy that only runs `/init` wizard never executes migrations
 * — it creates the schema via the in-line `CREATE TABLE IF NOT EXISTS`
 * statements in `@/lib/db/init-schema`. If those statements drift from
 * the post-migration schema, a fresh /init deploy silently ships a
 * broken database: M35 code paths then crash on `Unknown column
 * 'request_log.error_kind'`.
 *
 * This test pins the contract: `getCreateTableStatements()` MUST include
 * a `request_log` statement that declares both M35 columns + the index.
 *
 * If you remove / rename one of the columns in schema.prisma, this test
 * fails loudly so you remember to mirror the change here.
 */
describe('init-schema request_log CREATE TABLE (M36.5.1 — keep M35 columns in sync)', () => {
  it('exports a list of CREATE TABLE statements', () => {
    const stmts = getCreateTableStatements();
    expect(Array.isArray(stmts)).toBe(true);
    expect(stmts.length).toBeGreaterThan(0);
  });

  it('includes a CREATE TABLE statement for request_log', () => {
    const stmts = getCreateTableStatements();
    const requestLog = stmts.find((s) => /CREATE TABLE IF NOT EXISTS `request_log`/i.test(s));
    expect(requestLog, 'request_log CREATE TABLE must exist').toBeDefined();
  });

  it('request_log schema declares M35 last_error column', () => {
    const stmts = getCreateTableStatements();
    const requestLog = stmts.find((s) => /CREATE TABLE IF NOT EXISTS `request_log`/i.test(s));
    expect(requestLog).toBeDefined();
    // The M35 migration adds `last_error TEXT NULL`. The init-schema
    // must mirror it so a fresh /init deploy has the column from day 1.
    expect(requestLog).toMatch(/`last_error`\s+TEXT\s+NULL/i);
  });

  it('request_log schema declares M35 error_kind column', () => {
    const stmts = getCreateTableStatements();
    const requestLog = stmts.find((s) => /CREATE TABLE IF NOT EXISTS `request_log`/i.test(s));
    expect(requestLog).toBeDefined();
    // The M35 migration adds `error_kind VARCHAR(64) NULL`.
    expect(requestLog).toMatch(/`error_kind`\s+VARCHAR\(64\)\s+NULL/i);
  });

  it('request_log schema declares M35 idx_request_log_error_kind index', () => {
    const stmts = getCreateTableStatements();
    const requestLog = stmts.find((s) => /CREATE TABLE IF NOT EXISTS `request_log`/i.test(s));
    expect(requestLog).toBeDefined();
    // The M35 retention cron uses
    //   DELETE FROM request_log WHERE error_kind IS NOT NULL AND created_at < ?
    // which needs an index on (error_kind, created_at) to avoid a
    // table-scan when the table grows. The CREATE TABLE statement must
    // declare the index inline (or the wizard will create the table
    // without it).
    expect(requestLog).toMatch(
      /INDEX\s+`?idx_request_log_error_kind`?\s*\(\s*`?error_kind`?\s*,\s*`?created_at`?\s*\)/i,
    );
  });

  it('does not regress: request_log still has the pre-M35 columns too', () => {
    // Defensive — protects against a sloppy "rewrite" that drops the
    // original request_log columns when adding M35's.
    const stmts = getCreateTableStatements();
    const requestLog = stmts.find((s) => /CREATE TABLE IF NOT EXISTS `request_log`/i.test(s));
    expect(requestLog).toBeDefined();
    expect(requestLog).toMatch(/`endpoint`\s+VARCHAR\(100\)/i);
    expect(requestLog).toMatch(/`status_code`\s+INT/i);
    expect(requestLog).toMatch(/`cache_hit`\s+BOOLEAN/i);
    expect(requestLog).toMatch(/`created_at`\s+DATETIME\(3\)/i);
  });
});