import { prisma } from '@/lib/db/client';
import { hashPassword } from '@/lib/auth/password';
import { UserStatus } from '@/lib/db/users';

/**
 * First-admin bootstrap logic, lifted out of `scripts/create-admin.ts`
 * so it can be unit-tested.
 *
 * Background (2026-11-24 incident): the script wrapper was the only
 * thing deciding *which database* got the admin row, via
 * `--env-file=.env` plus an optional inline `DATABASE_URL=` override.
 * Nothing verified the row shape, the re-run behaviour, or the audit
 * attribution. This module owns all three.
 */

/** Raised when the CLI arguments fail validation. Carries a usage hint. */
export class BootstrapAdminArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BootstrapAdminArgsError';
  }
}

export interface BootstrapAdminArgs {
  email: string;
  password: string;
}

export interface BootstrapAdminResult {
  /** True when a new row was inserted; false when an existing row was updated. */
  created: boolean;
  user: {
    id: bigint;
    email: string;
    role: string;
    status: number;
    createdAt: Date;
  };
}

const DEFAULT_EMAIL = 'admin@example.com';
const DEFAULT_PASSWORD = 'admin-change-me-123';
const MIN_PASSWORD_LENGTH = 8;

/**
 * Parse positional CLI arguments (`<email> <password>`), applying the
 * documented defaults. Throws `BootstrapAdminArgsError` with a usage
 * hint for anything that fails validation.
 */
export function parseBootstrapArgs(args: readonly string[]): BootstrapAdminArgs {
  const email = args[0] ?? DEFAULT_EMAIL;
  const password = args[1] ?? DEFAULT_PASSWORD;

  if (!email.includes('@')) {
    throw new BootstrapAdminArgsError(
      `usage: create-admin <email> <password>\n  email must contain "@" (got: ${JSON.stringify(email)})`,
    );
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new BootstrapAdminArgsError(
      `usage: create-admin <email> <password>\n  password must be at least ${MIN_PASSWORD_LENGTH} characters (got ${password.length})`,
    );
  }

  return { email, password };
}

/**
 * Render the DATABASE_URL target as `scheme://host:port/database`, with the
 * credentials segment removed, so a bootstrap run can print which database
 * it is about to write to.
 *
 * This exists because the 2026-11-24 incident had no way to notice that
 * `--env-file=.env` was pointing at a different database than the app.
 * Printing the target makes a mistargeted run obvious before it happens.
 *
 * Never throws: an unparseable URL yields a placeholder rather than a crash
 * mid-bootstrap.
 */
export function describeTargetDatabase(databaseUrl: string | undefined): string {
  if (!databaseUrl) {
    return '<unset>';
  }
  try {
    const parsed = new URL(databaseUrl);
    const database = parsed.pathname.replace(/^\//, '') || '<none>';
    const port = parsed.port ? `:${parsed.port}` : '';
    return `${parsed.protocol.replace(':', '')}://${parsed.hostname}${port}/${database}`;
  } catch {
    return '<unparseable DATABASE_URL>';
  }
}

/**
 * Create-or-update an admin account.
 *
 * Behaviour (matches the original script, now pinned by tests):
 *  - Insert: role=admin, status left at the schema default, then flipped
 *    to Active through the trigger-friendly raw path.
 *  - Update: password hash replaced, role forced back to `admin`, status
 *    forced to Active.
 *
 * The status flip runs inside a transaction that first resets the
 * `@app_actor` / `@app_source` session variables. The `users` BEFORE
 * UPDATE trigger copies those into `user_status_changed_shadow`; resetting
 * them to `0` / `''` means an operator reading /admin/audit sees the row
 * but no human is falsely blamed for a machine action.
 *
 * Returns a projection that never includes `passwordHash`.
 */
export async function bootstrapAdmin(
  args: BootstrapAdminArgs,
): Promise<BootstrapAdminResult> {
  const passwordHash = await hashPassword(args.password);

  const existing = await prisma.user.findUnique({
    where: { email: args.email },
    select: { id: true },
  });
  const created = existing === null;

  const user = await prisma.user.upsert({
    where: { email: args.email },
    update: { passwordHash, role: 'admin' },
    create: { email: args.email, passwordHash, role: 'admin' },
    select: { id: true, email: true, role: true, status: true, createdAt: true },
  });

  await prisma.$transaction([
    prisma.$executeRawUnsafe("SET @app_source = ''"),
    prisma.$executeRawUnsafe('SET @app_actor = 0'),
    prisma.user.update({ where: { id: user.id }, data: { status: UserStatus.Active } }),
  ]);

  return {
    created,
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      status: UserStatus.Active,
      createdAt: user.createdAt,
    },
  };
}
