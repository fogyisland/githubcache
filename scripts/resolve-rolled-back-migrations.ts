/**
 * M42 — `npm run db:resolve-rolled-back` recovery tool.
 *
 * The npm script existed but the file it pointed at did not, so every
 * invocation failed with a module-not-found error instead of doing the
 * one job it was named for.
 *
 * What it does
 * ------------
 * `prisma migrate deploy` refuses to run when `_prisma_migrations` holds a
 * row that started but never finished (a failed migration). The documented
 * recovery is `prisma migrate resolve --rolled-back <migration>`, which
 * marks that row as rolled back so `migrate deploy` can re-apply it.
 *
 * This wrapper adds the three things a bare CLI call lacks:
 *   1. it SHOWS the failed rows first (read-only mode), so the operator
 *      does not have to query `_prisma_migrations` by hand;
 *   2. it VALIDATES the migration name (format + directory on disk +
 *      actual DB state) before touching anything;
 *   3. it fails loudly (non-zero exit) when a resolve does not succeed.
 *
 * Usage
 * -----
 *   npm run db:resolve-rolled-back                 # list failed migrations (read-only)
 *   npm run db:resolve-rolled-back -- --all        # roll back every failed migration
 *   npm run db:resolve-rolled-back -- <name> [...] # roll back the named ones
 *
 * `<name>` is the migration DIRECTORY name, e.g.
 * `20260917121200_add_request_log_error`.
 *
 * Safety
 * ------
 * - Read-only unless a name (or `--all`) is given.
 * - Never resolves a migration that is not actually in the failed state.
 * - Never touches `finished_at IS NOT NULL` (already applied) rows.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = join(ROOT, 'prisma', 'migrations');

/**
 * Prisma migration directory names: `<14-digit timestamp>_<snake_case_name>`.
 * The timestamp width matches Prisma's own migration-name validation — a
 * shorter prefix would produce a name Prisma refuses to resolve.
 */
const MIGRATION_NAME_RE = /^\d{14}_[a-z0-9]+(?:_[a-z0-9]+)*$/;

export interface ParsedArgs {
  /** `--all` → resolve every currently-failed migration. */
  all: boolean;
  /** Explicitly named migrations to resolve. */
  names: string[];
  /** True when the operator asked for something we do not understand. */
  invalid: string[];
}

export interface FailedMigrationRow {
  migration_name: string;
  started_at: Date;
  finished_at: Date | null;
  rolled_back_at: Date | null;
  logs: string | null;
}

/**
 * Pure argument parser — exported so the rules can be unit-tested without
 * touching the DB or spawning the Prisma CLI.
 */
export function parseResolveArgs(argv: string[]): ParsedArgs {
  const all = argv.includes('--all');
  const names: string[] = [];
  const invalid: string[] = [];
  for (const arg of argv) {
    if (arg === '--all') continue;
    if (arg.startsWith('-')) {
      invalid.push(arg);
      continue;
    }
    if (!isMigrationName(arg)) {
      invalid.push(arg);
      continue;
    }
    names.push(arg);
  }
  return { all, names, invalid };
}

/** True when `name` looks like a Prisma migration directory name. */
export function isMigrationName(name: string): boolean {
  return MIGRATION_NAME_RE.test(name);
}

/**
 * Failed migrations = started but neither finished nor rolled back.
 * This is exactly the set that blocks `prisma migrate deploy`.
 */
export async function listFailedMigrations(
  query: (sql: string) => Promise<FailedMigrationRow[]>,
): Promise<FailedMigrationRow[]> {
  const rows = await query(
    'SELECT migration_name, started_at, finished_at, rolled_back_at, logs ' +
      'FROM _prisma_migrations ' +
      'WHERE started_at IS NOT NULL ' +
      'AND finished_at IS NULL ' +
      'AND rolled_back_at IS NULL ' +
      'ORDER BY started_at ASC',
  );
  return rows;
}

function formatRow(row: FailedMigrationRow): string {
  const started = row.started_at instanceof Date ? row.started_at.toISOString() : String(row.started_at);
  return `  - ${row.migration_name}  (started ${started})`;
}

/** Runs `prisma migrate resolve --rolled-back <name>` in the repo root. */
function resolveRolledBack(name: string): void {
  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['prisma', 'migrate', 'resolve', '--rolled-back', name],
    { cwd: ROOT, stdio: 'inherit' },
  );
}

async function main(): Promise<void> {
  const args = parseResolveArgs(process.argv.slice(2));

  if (args.invalid.length > 0) {
    console.error('✗ unrecognised argument(s): ' + args.invalid.join(', '));
    console.error('Usage: npm run db:resolve-rolled-back -- [--all | <migration-name> ...]');
    process.exit(1);
  }

  if (!process.env.DATABASE_URL) {
    console.error('✗ DATABASE_URL is not set.');
    console.error('  Run this from the deployment directory (where .env lives), or export DATABASE_URL.');
    process.exit(1);
  }

  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient({ log: ['error', 'warn'] });

  try {
    const failed = await listFailedMigrations(async (sql: string) => {
      return prisma.$queryRawUnsafe<FailedMigrationRow[]>(sql);
    });

    if (failed.length === 0) {
      console.log('✓ no failed migrations — `prisma migrate deploy` can run.');
      return;
    }

    console.log(`✗ ${failed.length} failed migration(s) block \`prisma migrate deploy\`:`);
    for (const row of failed) console.log(formatRow(row));

    if (!args.all && args.names.length === 0) {
      console.log('');
      console.log('Read-only mode. To recover, re-run with one of:');
      console.log('  npm run db:resolve-rolled-back -- --all');
      console.log('  npm run db:resolve-rolled-back -- <migration-name>');
      return;
    }

    const targets = args.all
      ? failed.map((r) => r.migration_name)
      : args.names;
    const failedNames = new Set(failed.map((r) => r.migration_name));

    let resolved = 0;
    const problems: string[] = [];

    for (const name of targets) {
      if (!isMigrationName(name)) {
        problems.push(`${name}: not a valid migration name`);
        continue;
      }
      if (!existsSync(join(MIGRATIONS_DIR, name))) {
        problems.push(`${name}: no such directory under prisma/migrations/`);
        continue;
      }
      if (!failedNames.has(name)) {
        problems.push(`${name}: not in the failed state — refusing to touch it`);
        continue;
      }
      try {
        console.log(`→ resolving ${name} …`);
        resolveRolledBack(name);
        resolved += 1;
      } catch (e: unknown) {
        problems.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    console.log('');
    if (problems.length > 0) {
      console.error(`✗ ${problems.length} migration(s) could not be resolved:`);
      for (const p of problems) console.error(`  - ${p}`);
      process.exit(1);
    }

    console.log(`✓ rolled back ${resolved} migration(s).`);
    console.log('  Next: npx prisma migrate deploy');
  } finally {
    await prisma.$disconnect();
  }
}

// Only run when executed directly — unit tests import the pure helpers.
const invokedPath = process.argv[1];
if (invokedPath !== undefined && resolve(invokedPath) === fileURLToPath(import.meta.url)) {
  void main()
    .then(() => {
      process.exit(0);
    })
    .catch((e: unknown) => {
      console.error('db:resolve-rolled-back failed:', e);
      process.exit(1);
    });
}
