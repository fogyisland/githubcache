import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { getCreateTableStatements } from '@/lib/db/init-schema';

/**
 * M38.x — keep the fresh-install schema in lockstep with schema.prisma.
 *
 * The `/init` wizard does NOT run `prisma migrate deploy` (the migrations
 * are incremental and have no baseline, so they cannot build an empty
 * database). It calls `ensureFreshSchema()`, which executes the hand-written
 * `CREATE TABLE IF NOT EXISTS` statements in `@/lib/db/init-schema`.
 *
 * That means every `@@map(...)` model in `prisma/schema.prisma` must also
 * have a matching statement there. When M38 added `system_settings` it did
 * not: a fresh deploy created 19 of the 20 tables and every site-chrome
 * read logged `The table 'system_settings' does not exist`.
 *
 * This test fails loudly on the next drift instead of letting a deploy
 * discover it at runtime.
 */
function modelTableNames(): string[] {
  const schemaPath = path.resolve(import.meta.dirname, '../../prisma/schema.prisma');
  const schema = readFileSync(schemaPath, 'utf8');
  const names = new Set<string>();
  for (const match of schema.matchAll(/@@map\("([a-z_]+)"\)/g)) {
    const name = match[1];
    if (name !== undefined) names.add(name);
  }
  return Array.from(names).sort();
}

function createdTableNames(): string[] {
  const names = new Set<string>();
  for (const stmt of getCreateTableStatements()) {
    const match = /CREATE TABLE IF NOT EXISTS `([a-z_]+)`/i.exec(stmt);
    if (match?.[1]) names.add(match[1]);
  }
  return Array.from(names).sort();
}

describe('init-schema table coverage (fresh-install wizard)', () => {
  it('creates every table declared in prisma/schema.prisma', () => {
    const expected = modelTableNames();
    const actual = createdTableNames();
    const missing = expected.filter((name) => !actual.includes(name));
    expect(missing, `tables missing from init-schema: ${missing.join(', ')}`).toEqual([]);
  });

  it('does not create tables that are absent from schema.prisma', () => {
    const expected = new Set(modelTableNames());
    const extra = createdTableNames().filter((name) => !expected.has(name));
    expect(extra, `tables in init-schema but not schema.prisma: ${extra.join(', ')}`).toEqual([]);
  });

  it('declares system_settings with key/value/updated_at (M38)', () => {
    const stmt = getCreateTableStatements().find((s) =>
      /CREATE TABLE IF NOT EXISTS `system_settings`/i.test(s),
    );
    expect(stmt).toBeDefined();
    expect(stmt).toMatch(/`key`\s+VARCHAR\(64\)\s+NOT NULL/i);
    expect(stmt).toMatch(/`value`\s+TEXT\s+NOT NULL/i);
    expect(stmt).toMatch(/`updated_at`\s+DATETIME\(3\)/i);
    expect(stmt).toMatch(/PRIMARY KEY \(`key`\)/i);
  });
});
