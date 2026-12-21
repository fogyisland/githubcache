import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DRIFT_CHECK_TABLES } from '@/lib/database/drift-check';

/**
 * M42 — the drift-check table list had fallen behind the schema.
 *
 * `DRIFT_CHECK_TABLES` is what the boot-time drift check (and
 * `/api/v1/status`) uses to decide whether the database matches the
 * expected shape. Three tables were missing from it — `request_log`
 * (M35), `github_request_events` (M32.7.6) and `system_settings` (M38)
 * — so a database that was missing `system_settings` still reported
 * "17/17 tables healthy" at boot while every page render logged
 * `The table 'system_settings' does not exist`.
 *
 * This test derives the expected set from `prisma/schema.prisma` (every
 * `@@map("...")`) so a future model cannot be added without also being
 * covered by the drift check.
 */
const SCHEMA_PATH = resolve(__dirname, '../../prisma/schema.prisma');

function mappedTables(): string[] {
  const src = readFileSync(SCHEMA_PATH, 'utf8');
  const names = [...src.matchAll(/@@map\("([^"]+)"\)/g)]
    .map((m) => m[1])
    .filter((n): n is string => n !== undefined);
  return [...new Set(names)].sort();
}

describe('DRIFT_CHECK_TABLES covers the whole schema', () => {
  it('includes every table mapped in prisma/schema.prisma', () => {
    const expected = mappedTables();
    const actual = new Set<string>(DRIFT_CHECK_TABLES);
    const missing = expected.filter((t) => !actual.has(t));
    expect(missing, `tables missing from DRIFT_CHECK_TABLES: ${missing.join(', ')}`).toEqual([]);
  });

  it('does not list tables that no longer exist in the schema', () => {
    const expected = new Set(mappedTables());
    const stale = DRIFT_CHECK_TABLES.filter((t) => !expected.has(t));
    expect(stale, `stale entries in DRIFT_CHECK_TABLES: ${stale.join(', ')}`).toEqual([]);
  });

  it('has no duplicates', () => {
    expect(new Set(DRIFT_CHECK_TABLES).size).toBe(DRIFT_CHECK_TABLES.length);
  });
});
