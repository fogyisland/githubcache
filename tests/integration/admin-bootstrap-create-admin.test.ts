/**
 * Tests for the first-admin bootstrap path (`scripts/create-admin.ts`).
 *
 * Why this exists: during the 2026-11-24 incident we ran
 *
 *   DATABASE_URL=<tmp_db> npx tsx scripts/create-admin.ts admin@example.com 'Admin@123456'
 *
 * and discovered the script had NO tests at all. The only reason the row
 * landed in the right database was the inline `DATABASE_URL=` prefix
 * overriding `--env-file=.env`. Had we forgotten it, the admin would have
 * been written into the production database with no warning, and every
 * later login attempt against the temp DB would have failed with a
 * confusing "invalid credentials" error.
 *
 * These tests pin down:
 *   1. validation (email shape, password length) — refuses before touching DB
 *   2. upsert-create path: new admin is role=admin, status=Active
 *   3. upsert-update path: re-running resets password + forces admin role
 *   4. the status flip goes through the audit-trigger-friendly raw path
 *      (@app_actor=0, @app_source='') so /admin/audit never blames a human
 *   5. the returned shape never leaks passwordHash
 */
import { describe, it, expect, afterAll } from 'vitest';
import {
  bootstrapAdmin,
  parseBootstrapArgs,
  describeTargetDatabase,
  BootstrapAdminArgsError,
} from '@/lib/admin/bootstrap-admin';
import { prisma } from '@/lib/db/client';
import { UserStatus } from '@/lib/db/users';
import { verifyPassword } from '@/lib/auth/password';

const PREFIX = `bootstrap-admin-${Date.now()}`;
const created: string[] = [];

function email(suffix: string): string {
  const addr = `${PREFIX}-${suffix}@example.test`;
  created.push(addr);
  return addr;
}

afterAll(async () => {
  if (created.length > 0) {
    await prisma.user.deleteMany({ where: { email: { in: created } } });
  }
});

describe('describeTargetDatabase', () => {
  it('renders scheme://host:port/database and drops credentials', () => {
    const rendered = describeTargetDatabase(
      'mysql://root:Admin909217@127.0.0.1:3306/m32_tmp',
    );
    expect(rendered).toBe('mysql://127.0.0.1:3306/m32_tmp');
    expect(rendered).not.toContain('Admin909217');
  });

  it('omits the port segment when the URL has none', () => {
    expect(describeTargetDatabase('mysql://root:pw@db.local/app')).toBe('mysql://db.local/app');
  });

  it('returns "<unset>" for an undefined URL', () => {
    expect(describeTargetDatabase(undefined)).toBe('<unset>');
  });

  it('returns a placeholder instead of throwing on garbage input', () => {
    expect(describeTargetDatabase('not a url')).toBe('<unparseable DATABASE_URL>');
  });

  it('reports "<none>" when the URL carries no database path', () => {
    expect(describeTargetDatabase('mysql://root:pw@127.0.0.1:3306')).toBe(
      'mysql://127.0.0.1:3306/<none>',
    );
  });
});

describe('parseBootstrapArgs', () => {
  it('defaults to admin@example.com / admin-change-me-123 when no args given', () => {
    const parsed = parseBootstrapArgs([]);
    expect(parsed).toEqual({
      email: 'admin@example.com',
      password: 'admin-change-me-123',
    });
  });

  it('takes email and password positionally', () => {
    const parsed = parseBootstrapArgs(['ops@example.test', 'super-secret-1']);
    expect(parsed).toEqual({ email: 'ops@example.test', password: 'super-secret-1' });
  });

  it('rejects an email without "@"', () => {
    expect(() => parseBootstrapArgs(['not-an-email', 'longenough'])).toThrow(
      BootstrapAdminArgsError,
    );
  });

  it('rejects a password shorter than 8 characters', () => {
    expect(() => parseBootstrapArgs(['a@b.test', 'short'])).toThrow(BootstrapAdminArgsError);
  });

  it('accepts a password of exactly 8 characters', () => {
    expect(() => parseBootstrapArgs(['a@b.test', '12345678'])).not.toThrow();
  });

  it('includes a usage hint in the error message', () => {
    try {
      parseBootstrapArgs(['bad', 'short']);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(BootstrapAdminArgsError);
      expect((err as Error).message).toMatch(/usage/i);
    }
  });
});

describe('bootstrapAdmin — create path', () => {
  it('creates a user with role=admin and status=Active', async () => {
    const addr = email('create');
    const result = await bootstrapAdmin({ email: addr, password: 'create-pass-1' });

    expect(result.created).toBe(true);
    expect(result.user.email).toBe(addr);
    expect(result.user.role).toBe('admin');
    expect(result.user.status).toBe(UserStatus.Active);
  });

  it('stores a bcrypt hash, not the plaintext password', async () => {
    const addr = email('hash');
    const plain = 'hash-me-please-1';
    await bootstrapAdmin({ email: addr, password: plain });

    const row = await prisma.user.findUniqueOrThrow({ where: { email: addr } });
    expect(row.passwordHash).toBeTruthy();
    expect(row.passwordHash).not.toBe(plain);
    expect(row.passwordHash).toMatch(/^\$2[aby]\$/);
    await expect(verifyPassword(plain, row.passwordHash as string)).resolves.toBe(true);
    await expect(verifyPassword('wrong-password', row.passwordHash as string)).resolves.toBe(false);
  });

  it('never returns passwordHash in the result object', async () => {
    const addr = email('nohash');
    const result = await bootstrapAdmin({ email: addr, password: 'nohash-pass-1' });
    expect(Object.keys(result.user)).not.toContain('passwordHash');
    // Walk every string value rather than JSON.stringify: the projection
    // carries a BigInt id, which JSON.stringify cannot serialise. That is
    // itself worth knowing — callers must not hand the raw result to JSON.
    const values = Object.values(result.user);
    for (const value of values) {
      if (typeof value === 'string') {
        expect(value).not.toMatch(/\$2[aby]\$/);
      }
    }
  });
});

describe('bootstrapAdmin — upsert path (re-run safety)', () => {
  it('updates the password on re-run and reports created=false', async () => {
    const addr = email('rerun');
    await bootstrapAdmin({ email: addr, password: 'first-password-1' });
    const second = await bootstrapAdmin({ email: addr, password: 'second-password-2' });

    expect(second.created).toBe(false);
    const row = await prisma.user.findUniqueOrThrow({ where: { email: addr } });
    await expect(verifyPassword('second-password-2', row.passwordHash as string)).resolves.toBe(
      true,
    );
    await expect(verifyPassword('first-password-1', row.passwordHash as string)).resolves.toBe(
      false,
    );
  });

  it('forces role back to admin if the existing row was demoted', async () => {
    const addr = email('demoted');
    const first = await bootstrapAdmin({ email: addr, password: 'demote-pass-1' });
    await prisma.user.update({ where: { id: first.user.id }, data: { role: 'operator' } });

    const second = await bootstrapAdmin({ email: addr, password: 'demote-pass-1' });
    expect(second.user.role).toBe('admin');
  });

  it('re-activates an existing disabled account', async () => {
    const addr = email('disabled');
    const first = await bootstrapAdmin({ email: addr, password: 'reactivate-1' });
    await prisma.user.update({
      where: { id: first.user.id },
      data: { status: UserStatus.Disabled },
    });

    const second = await bootstrapAdmin({ email: addr, password: 'reactivate-1' });
    expect(second.user.status).toBe(UserStatus.Active);
  });

  it('does not create a duplicate row on re-run', async () => {
    const addr = email('nodup');
    await bootstrapAdmin({ email: addr, password: 'nodup-pass-1' });
    await bootstrapAdmin({ email: addr, password: 'nodup-pass-1' });
    const count = await prisma.user.count({ where: { email: addr } });
    expect(count).toBe(1);
  });
});

describe('bootstrapAdmin — audit trail', () => {
  it('records actor 0 when re-running against a disabled account', async () => {
    const addr = email('audit-reactivate');
    const first = await bootstrapAdmin({ email: addr, password: 'audit-re-1' });
    await prisma.user.update({
      where: { id: first.user.id },
      data: { status: UserStatus.Disabled },
    });

    // Simulate a leaky previous SESSION: stale @app_actor / @app_source
    // values on the connection pool. The bootstrap path must reset both
    // so the audit row is not falsely attributed to a human operator.
    await prisma.$executeRawUnsafe('SET @app_actor = 999');
    await prisma.$executeRawUnsafe("SET @app_source = 'leaky'");

    await bootstrapAdmin({ email: addr, password: 'audit-re-1' });

    // The `users_status_audit` BEFORE UPDATE trigger writes into
    // `audit_log` with action='user_status_changed_shadow' and
    // target_id = users.id when `user_status` actually changes.
    const rows = await prisma.$queryRawUnsafe<Array<{ actor_user_id: bigint | null }>>(
      `SELECT actor_user_id FROM audit_log
        WHERE action = 'user_status_changed_shadow' AND target_id = ?
        ORDER BY id DESC LIMIT 1`,
      String(first.user.id),
    );
    expect(rows.length).toBe(1);
    expect(rows[0]?.actor_user_id).toBe(0n);
  });
});
