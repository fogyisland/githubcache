import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Pins the upgrade-path seed behaviour: a fresh `migrate deploy`
// against an existing database must create the system_settings table,
// insert a site_name row with value 'GitHub Metadata Cache', and MUST
// NOT insert any site_url row (site_url is operator-configured via the
// admin page, not seeded by migration).
//
// The migration lives at
//   prisma/migrations/YYYYMMDDHHMMSS_add_system_settings/migration.sql
// We locate it by suffix match so the test doesn't hardcode a timestamp.

const MIGRATIONS_DIR = join(process.cwd(), 'prisma/migrations');

function loadMigrationSql(): string {
  const dirs = readdirSync(MIGRATIONS_DIR).filter((d) =>
    d.endsWith('_add_system_settings'),
  );
  if (dirs.length === 0) {
    throw new Error('add_system_settings migration not found');
  }
  // Latest by lexicographic order (timestamps sort naturally).
  const target = dirs.sort().at(-1);
  if (!target) {
    throw new Error('add_system_settings migration not found');
  }
  return readFileSync(join(MIGRATIONS_DIR, target, 'migration.sql'), 'utf8');
}

describe('migration: system_settings defaults (M38 — upgrade-path seed)', () => {
  it('migration file exists at prisma/migrations/<timestamp>_add_system_settings/migration.sql', () => {
    const sql = loadMigrationSql();
    expect(sql).toBeTruthy();
  });

  it('migration SQL creates system_settings table with VARCHAR(64) PRIMARY KEY key + TEXT value + DATETIME(3) updated_at', () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(/CREATE\s+TABLE\s+`?system_settings`?/i);
    expect(sql).toMatch(/`?key`?\s+VARCHAR\(\s*64\s*\)\s+PRIMARY\s+KEY/i);
    expect(sql).toMatch(/`?value`?\s+TEXT/i);
    expect(sql).toMatch(
      /`?updated_at`?\s+DATETIME\(\s*3\s*\)\s+DEFAULT\s+CURRENT_TIMESTAMP\(\s*3\s*\)\s+ON\s+UPDATE\s+CURRENT_TIMESTAMP\(\s*3\s*\)/i,
    );
  });

  it('migration SQL seeds site_name with value "GitHub Metadata Cache"', () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(/INSERT\s+INTO\s+`?system_settings`?\s*\(\s*`?key`?\s*,\s*`?value`?\s*\)/i);
    expect(sql).toMatch(/'site_name'/);
    expect(sql).toMatch(/'GitHub Metadata Cache'/);
  });

  it('migration SQL does NOT seed site_url (operator-configured via /admin/system-settings)', () => {
    const sql = loadMigrationSql();
    expect(sql).not.toMatch(/INSERT\s+INTO\s+`?system_settings`?[^;]*'site_url'/i);
    expect(sql).not.toContain("'site_url'");
  });
});
