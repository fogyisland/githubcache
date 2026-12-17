/**
 * One-off CLI to bootstrap the first admin user. Run:
 *
 *   npm run create:admin -- admin@example.com 'your-password-here'
 *
 * Defaults: email=admin@example.com, password=admin-change-me-123
 * (CHANGE THIS on first login — the script does not enforce strength.)
 *
 * Safe to re-run with the same email: existing user is updated (password
 * reset, role forced to admin, status forced to active).
 *
 * ⚠️ TARGET DATABASE: `npm run create:admin` resolves to
 *    `tsx --env-file=.env scripts/create-admin.ts`, so it writes to the
 *    database in `.env` — NOT to whatever you last pointed the app at.
 *    To target a different DB, prefix the call:
 *
 *      DATABASE_URL='mysql://user:pass@127.0.0.1:3306/other_db' \
 *        npx tsx scripts/create-admin.ts admin@example.com 'password'
 *
 *    (inline env wins over --env-file.) The script prints the target
 *    database so a mistargeted run is visible before it happens.
 *
 * NOTE: this script does NOT set the `ghc_setup_done=1` cookie — that's
 * only set by the /init wizard's lockSetupSubtask. For local dev
 * convenience, run the wizard once (3 steps, ~30s) OR set the cookie
 * manually in browser DevTools: `document.cookie = "ghc_setup_done=1;
 * path=/"` then refresh.
 *
 * Business logic lives in `@/lib/admin/bootstrap-admin` so it can be
 * tested — see `tests/integration/admin-bootstrap-create-admin.test.ts`.
 */
import { prisma } from '@/lib/db/client';
import { logger } from '@/lib/logger';
import {
  bootstrapAdmin,
  parseBootstrapArgs,
  describeTargetDatabase,
  BootstrapAdminArgsError,
} from '@/lib/admin/bootstrap-admin';
async function main(): Promise<void> {
  let args;
  try {
    args = parseBootstrapArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof BootstrapAdminArgsError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
  console.log(`target database: ${describeTargetDatabase(process.env.DATABASE_URL)}`);
  const { created, user } = await bootstrapAdmin(args);
  logger.info({ userId: user.id.toString(), email: user.email, created }, 'admin user upserted');
  console.log(`OK: ${user.email} (role=${user.role}, status=${user.status}, ${created ? 'created' : 'updated'})`);
  console.log('Set ghc_setup_done=1 in your browser cookie to skip the /init wizard:');
  console.log('  document.cookie = "ghc_setup_done=1; path=/"; location.reload();');
}
main()
  .catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
