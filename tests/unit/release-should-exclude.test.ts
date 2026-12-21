/**
 * M40.1 — behavioral tests for `shouldExclude()` in scripts/release.ts.
 *
 * The earlier release-exclusion tests only grepped the source text, which
 * could not catch the cross-platform bug this file pins: the dev-script
 * carve-out was written as `absPath.includes('\\scripts\\')`, a check that
 * only ever fires when the absolute path uses Windows separators. On
 * Linux/macOS (where release artifacts are commonly built) every
 * `SCRIPT_EXCLUDE` entry — including `audit-admin.mjs`, which hardcodes a
 * seed credential — silently shipped to the recipient.
 *
 * Importing `scripts/release.ts` is safe: `main()` is guarded by an
 * "invoked directly" check, so this import does not trigger a build.
 */
import { describe, it, expect } from 'vitest';
import { shouldExclude } from '../../scripts/release';

describe('release.ts shouldExclude() — cross-platform script carve-out', () => {
  it('excludes SCRIPT_EXCLUDE members under a POSIX `scripts` prefix', () => {
    // The regression: this returned `false` on POSIX because the old
    // check looked for the literal Windows segment `\scripts\`.
    expect(shouldExclude('audit-admin.mjs', 'scripts')).toBe(true);
    expect(shouldExclude('seed-100-repos.cjs', 'scripts')).toBe(true);
    expect(shouldExclude('one-shot-enable-raymond.cjs', 'scripts')).toBe(true);
    expect(shouldExclude('reset-admin-password.mjs', 'scripts')).toBe(true);
  });

  it('excludes SCRIPT_EXCLUDE members under a Windows-style prefix', () => {
    // `walk()` builds the prefix with `node:path.join`, so on Windows it
    // arrives with backslashes. Both separator styles must work.
    expect(shouldExclude('audit-admin.mjs', 'scripts\\migrations')).toBe(true);
    expect(shouldExclude('load-500.mjs', 'scripts')).toBe(true);
  });

  it('keeps deploy-time scripts, which are not in SCRIPT_EXCLUDE', () => {
    // These files are referenced by `npm run` scripts and are needed on
    // the recipient's box — a default-deny inversion here would break
    // their first deploy.
    expect(shouldExclude('init.ts', 'scripts')).toBe(false);
    expect(shouldExclude('create-admin.ts', 'scripts')).toBe(false);
    expect(shouldExclude('db-drift-check.ts', 'scripts')).toBe(false);
    expect(shouldExclude('mint-local-api-key.ts', 'scripts')).toBe(false);
  });

  it('does not match a nested `scripts/` dir outside the repo root', () => {
    // `parts[0] === 'scripts'` is anchored at the root. A code folder
    // that happens to be named `scripts` deeper in the tree must ship.
    expect(shouldExclude('audit-admin.mjs', 'src/app/scripts')).toBe(false);
    expect(shouldExclude('audit-admin.mjs', 'src/lib/scripts')).toBe(false);
  });
});

describe('release.ts shouldExclude() — root-only dirs', () => {
  it('excludes the root-level staging dir `UP` but not a hypothetical route', () => {
    expect(shouldExclude('UP', '')).toBe(true);
    expect(shouldExclude('UP', 'src/app')).toBe(false);
  });

  it('excludes root `test/` but keeps Next.js route folders named `test`', () => {
    expect(shouldExclude('test', '')).toBe(true);
    // M32.7.5 regression: the "test this token" admin endpoint lives at
    // `src/app/api/admin/github-tokens/[id]/test/` and must ship.
    expect(shouldExclude('test', 'src/app/api/admin/github-tokens/[id]')).toBe(false);
  });

  it('excludes root `docs/` but keeps the public /docs site', () => {
    expect(shouldExclude('docs', '')).toBe(true);
    expect(shouldExclude('docs', 'src/app')).toBe(false);
  });

  it('excludes `scripts/migrations/` but keeps `prisma/migrations/`', () => {
    expect(shouldExclude('migrations', 'prisma')).toBe(false);
    expect(shouldExclude('migrations', 'scripts')).toBe(true);
  });

  it('excludes root scratch `reports/` but keeps `src/lib/reports/`', () => {
    expect(shouldExclude('reports', '')).toBe(true);
    expect(shouldExclude('reports', 'src/lib')).toBe(false);
  });
});

describe('release.ts shouldExclude() — secret + backup files', () => {
  it('never ships any .env variant at any depth', () => {
    expect(shouldExclude('.env', '')).toBe(true);
    expect(shouldExclude('.env.production', '')).toBe(true);
    expect(shouldExclude('.env.local', 'src')).toBe(true);
  });

  it('excludes the root `verify.ts` but ships a same-named production module', () => {
    // M42 regression: `verify.ts` used to sit in EXCLUDE_FILES, which is
    // matched by NAME at any depth — that silently stripped
    // `src/lib/api-keys/verify.ts` from the artifact (same shape as the
    // M32.7.5 `test/` and M30.9 `reports/` incidents).
    expect(shouldExclude('verify.ts', '')).toBe(true);
    expect(shouldExclude('verify.ts', 'src/lib/api-keys')).toBe(false);
    expect(shouldExclude('verify.ts', 'src/lib')).toBe(false);
  });

  it('excludes the root `.gitignore` / `CLAUDE.md` but not nested copies', () => {
    expect(shouldExclude('.gitignore', '')).toBe(true);
    expect(shouldExclude('CLAUDE.md', '')).toBe(true);
    expect(shouldExclude('CLAUDE.md', 'docs')).toBe(false);
  });

  it('excludes `.bak` and `.bak.<suffix>` backups', () => {
    expect(shouldExclude('package.json.bak', '')).toBe(true);
    expect(shouldExclude('package.json.bak.up-init', '')).toBe(true);
    expect(shouldExclude('schema.prisma.bak.2026', 'prisma')).toBe(true);
  });

  it('does not over-match ordinary files', () => {
    expect(shouldExclude('package.json', '')).toBe(false);
    expect(shouldExclude('schema.prisma', 'prisma')).toBe(false);
    expect(shouldExclude('backup-utils.ts', 'src/lib')).toBe(false);
  });
});
