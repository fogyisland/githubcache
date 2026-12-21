/**
 * M42 — provision a test database from scratch.
 *
 * `prisma migrate deploy` CANNOT build this schema from zero: the 1.0
 * baseline tables were created with `prisma db push`, so the migration
 * history only contains incremental ALTERs (e.g. `ALTER TABLE api_keys ADD
 * COLUMN plaintext_key`). On an empty database the very first migration
 * fails with "Table 'api_keys' doesn't exist" (MySQL 1146) — which is
 * exactly what the CI integration job hit the first time it ran.
 *
 * A test database therefore needs three steps:
 *
 *   1. `prisma db push`            — the schema, straight from schema.prisma
 *   2. `prisma migrate resolve --applied <name>` for every migration
 *                                  — the migration bookkeeping, so the
 *                                    drift check has a baseline and the
 *                                    bookkeeping matches what a real
 *                                    deployment looks like
 *   3. `node scripts/install-status-trigger.mjs`
 *                                  — the `users_status_audit` trigger,
 *                                    which Prisma migrations cannot create
 *                                    (BEGIN...END bodies)
 *
 * Usage (DATABASE_URL must point at an EMPTY database):
 *   DATABASE_URL=mysql://user:pw@127.0.0.1:3306/ci_test node scripts/provision-test-db.mjs
 *
 * Idempotent: already-applied migrations are skipped (Prisma's
 * `migrate resolve --applied` exits with P3008 for those), and the trigger
 * script drops + recreates the trigger.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = join(ROOT, 'prisma', 'migrations');
const PRISMA_BIN = join(ROOT, 'node_modules', 'prisma', 'build', 'index.js');

function run(label, command, args) {
  console.log(`\n→ ${label}`);
  execFileSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
  });
}

/**
 * Run the local Prisma CLI through node directly.
 *
 * Spawning `npx.cmd` / `prisma.cmd` fails on Windows since Node 18.20
 * (child_process refuses to run .cmd files without a shell, and a shell
 * would mangle the arguments). Going through the CLI's JS entry point is
 * both cross-platform and shell-free.
 */
function prisma(args) {
  if (!existsSync(PRISMA_BIN)) {
    throw new Error(`Prisma CLI not found at ${PRISMA_BIN} — run npm ci first`);
  }
  run(`prisma ${args.join(' ')}`, process.execPath, [PRISMA_BIN, ...args]);
}

async function appliedMigrations(prismaClient) {
  const rows = await prismaClient.$queryRawUnsafe(
    'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL',
  );
  return new Set(rows.map((r) => String(r.migration_name)));
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('✗ DATABASE_URL is not set.');
    process.exit(1);
  }

  // 1. Schema.
  prisma(['db', 'push']);

  // 2. Migration bookkeeping (skip the ones already recorded).
  const client = new PrismaClient();
  let alreadyApplied = new Set();
  try {
    alreadyApplied = await appliedMigrations(client);
  } catch {
    // _prisma_migrations may not exist yet on a truly empty database.
    alreadyApplied = new Set();
  } finally {
    await client.$disconnect();
  }

  const migrations = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  console.log(`\n→ marking ${migrations.length} migration(s) as applied`);
  for (const name of migrations) {
    if (alreadyApplied.has(name)) {
      console.log(`   ${name} — already applied, skipping`);
      continue;
    }
    prisma(['migrate', 'resolve', '--applied', name]);
  }

  // 3. Audit trigger.
  run(
    'install users_status_audit trigger',
    process.execPath,
    [join(ROOT, 'scripts', 'install-status-trigger.mjs')],
  );

  console.log('\n✓ test database provisioned');
}

main().catch((e) => {
  console.error('✗ provisioning failed:', e instanceof Error ? e.message : String(e));
  process.exit(1);
});
