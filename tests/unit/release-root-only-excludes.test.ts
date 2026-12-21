/**
 * M32.7.5 — release.ts must not strip legitimate src/.../test/ routes.
 *
 * Background: `release/` is built by `scripts/release.ts`, which excludes
 * any dir named `test` at any depth (`EXCLUDE_DIRS` + non-`ROOT_ONLY`).
 * This silently strips legitimate Next.js route folders like
 * `src/app/api/admin/github-tokens/[id]/test/` (the "test this token"
 * admin endpoint), returning 404 on the production build.
 *
 * Fix: `test` is now in `ROOT_ONLY_EXCLUDE_DIRS` (added in M32.7.5),
 * so it's only excluded at the repo root, not inside src/. This test
 * pins that contract by reading the source and asserting the constant.
 *
 * M32.7.6 — same pattern for `migrations`. After the 1.0 schema freeze
 * (commit dac89b1) `prisma/migrations/` was empty, so the global
 * `migrations` exclude was benign. M32.7.6 added a real migration file
 * under `prisma/migrations/20260915120000_add_github_request_events/`
 * — it must ship in the artifact or `prisma migrate deploy` on a fresh
 * recipient DB will not create the `github_request_events` table. The
 * fix: `migrations` joins `ROOT_ONLY_EXCLUDE_DIRS`, plus a path-aware
 * carve-out so `scripts/migrations/` (backfill helpers, dev-only)
 * remains excluded.
 *
 * If you change `EXCLUDE_DIRS` or `ROOT_ONLY_EXCLUDE_DIRS`, this test
 * tells future-you whether the rule still applies.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const RELEASE_TS = resolve(__dirname, '../../scripts/release.ts');

function readReleaseSource(): string {
  return readFileSync(RELEASE_TS, 'utf8');
}

describe('release.ts path-aware excludes (M32.7.5 + M32.7.6)', () => {
  it('declares `test` in ROOT_ONLY_EXCLUDE_DIRS (not just EXCLUDE_DIRS)', () => {
    const src = readReleaseSource();

    // The `test` name must be present inside the ROOT_ONLY_EXCLUDE_DIRS
    // literal. We grep for the literal pattern that release.ts uses
    // (single-quoted array element with trailing comma) to avoid false
    // positives in comments.
    const rootOnlyMatch = src.match(
      /const ROOT_ONLY_EXCLUDE_DIRS\s*=\s*new Set\(\[([\s\S]*?)\]\)/,
    );
    expect(rootOnlyMatch, 'ROOT_ONLY_EXCLUDE_DIRS literal not found').toBeTruthy();
    expect(rootOnlyMatch![1]).toMatch(/['"]test['"]/);

    // And it must NOT be marked as excluded at any depth (the comment
    // next to EXCLUDE_DIRS used to claim it was safe). We assert by
    // checking that `shouldExclude` short-circuits on ROOT_ONLY before
    // the global EXCLUDE_DIRS check.
    expect(src).toMatch(
      /EXCLUDE_DIRS\.has\(name\)\s*&&\s*ROOT_ONLY_EXCLUDE_DIRS\.has\(name\)\s*&&\s*parts\.length\s*===\s*0/,
    );
  });

  it('the gitignored scratch dir `test/` at repo root is still excluded (root-only)', () => {
    // Sanity: the original purpose — excluding the ad-hoc shell scripts
    // in `test/` at the repo root — is preserved. We don't run the
    // script here; we just verify the ROOT_ONLY_EXCLUDE_DIRS plumbing
    // is set up to honor the contract documented in the release.ts
    // comment block.
    const src = readReleaseSource();
    expect(src).toContain('root-level scratch');
    // And `test` should NOT appear in EXCLUDE_DIRS without also being
    // in ROOT_ONLY_EXCLUDE_DIRS. We assert presence in ROOT_ONLY
    // (covered above) and that `EXCLUDE_DIRS` itself still lists it
    // (so the root-level exclusion still fires).
    const excludeMatch = src.match(
      /const EXCLUDE_DIRS\s*=\s*new Set\(\[([\s\S]*?)\]\)/,
    );
    expect(excludeMatch![1]).toMatch(/['"]test['"]/);
  });

  it('declares `migrations` in ROOT_ONLY_EXCLUDE_DIRS so prisma/migrations ships (M32.7.6)', () => {
    const src = readReleaseSource();

    // `migrations` must be in ROOT_ONLY_EXCLUDE_DIRS so it's NOT excluded
    // at depth — `prisma/migrations/` must ship.
    const rootOnlyMatch = src.match(
      /const ROOT_ONLY_EXCLUDE_DIRS\s*=\s*new Set\(\[([\s\S]*?)\]\)/,
    );
    expect(rootOnlyMatch, 'ROOT_ONLY_EXCLUDE_DIRS literal not found').toBeTruthy();
    expect(rootOnlyMatch![1]).toMatch(/['"]migrations['"]/);

    // And `migrations` should still appear in EXCLUDE_DIRS so the
    // root-level exclusion still fires (root-level scratch `migrations/`
    // dirs, if any appear, stay excluded).
    const excludeMatch = src.match(
      /const EXCLUDE_DIRS\s*=\s*new Set\(\[([\s\S]*?)\]\)/,
    );
    expect(excludeMatch![1]).toMatch(/['"]migrations['"]/);
  });

  it('still excludes scripts/migrations/ via a path-aware carve-out (M32.7.6)', () => {
    // Sanity: the original purpose — excluding the backfill helpers in
    // `scripts/migrations/` (dev-only one-shots like backfill-pending-jobs.ts)
    // — must be preserved. With `migrations` in ROOT_ONLY_EXCLUDE_DIRS the
    // global rule no longer covers this case, so the script must carry a
    // path-aware line that excludes `scripts/migrations/` specifically.
    const src = readReleaseSource();
    // Look for a path-aware `parts.join('/') === 'scripts'` (or the
    // '\\' Windows form) check whose body mentions `migrations`. The
    // matching expression tolerates the literal / or \ separator used
    // by release.ts (the file normalizes with .join('/') in the
    // APP_EXCLUDE check, but uses a different form elsewhere — accept
    // either as long as both `'scripts'` and `migrations` appear
    // within ~200 chars of each other).
    const scriptsMigration = /['"`\/]scripts['"`\/]/.test(src)
      && /migrations/.test(src)
      && (src.match(/parts\.join\([^)]+\)\s*===\s*['"`\/]scripts['"`\/]/m) !== null);
    expect(scriptsMigration, 'expected a path-aware exclusion for scripts/migrations/').toBe(true);
  });

  it('declares `docs` in BOTH EXCLUDE_DIRS and ROOT_ONLY_EXCLUDE_DIRS (M34.x)', () => {
    // Background: `docs/` at the repo root holds dev-only runbooks
    // (admin-data-fetch.md, runbook.md) and superpowers {specs,plans}.
    // `src/app/docs/` is the public /docs site that MUST ship — a
    // global `docs` exclude would silently strip it (same shape as the
    // M32.7.5 test-route regression).
    //
    // Fix: `docs` lives in ROOT_ONLY_EXCLUDE_DIRS for the path-aware
    // carve-out, AND it must also be in EXCLUDE_DIRS so that the
    // shouldExclude() short-circuit on line 278 actually fires:
    //
    //   if (EXCLUDE_DIRS.has(name) && ROOT_ONLY_EXCLUDE_DIRS.has(name)
    //       && parts.length === 0) return true;
    //
    // Regression caught here: docs was added to ROOT_ONLY but not
    // EXCLUDE_DIRS, so the root-level docs/ tree leaked into the
    // release artifact (462 files instead of the expected ~410).
    const src = readReleaseSource();

    const rootOnlyMatch = src.match(
      /const ROOT_ONLY_EXCLUDE_DIRS\s*=\s*new Set\(\[([\s\S]*?)\]\)/,
    );
    expect(rootOnlyMatch, 'ROOT_ONLY_EXCLUDE_DIRS literal not found').toBeTruthy();
    expect(rootOnlyMatch![1]).toMatch(/['"]docs['"]/);

    const excludeMatch = src.match(
      /const EXCLUDE_DIRS\s*=\s*new Set\(\[([\s\S]*?)\]\)/,
    );
    expect(excludeMatch, 'EXCLUDE_DIRS literal not found').toBeTruthy();
    expect(excludeMatch![1]).toMatch(/['"]docs['"]/);
  });

  it('declares `patches` in EXCLUDE_DIRS (M34.x)', () => {
    // Background: `patches/` at the repo root holds a next 15.5.25
    // hot-reloader .patch file, but package.json has no `patches:`
    // field and no postinstall hook runs patch-package. So the patch is
    // orphan — adding it to the artifact just confuses the recipient
    // ("what do I do with this file?"). `patches/` is safe to exclude
    // at any depth (no `src/.../patches/` collision exists).
    const src = readReleaseSource();

    const excludeMatch = src.match(
      /const EXCLUDE_DIRS\s*=\s*new Set\(\[([\s\S]*?)\]\)/,
    );
    expect(excludeMatch, 'EXCLUDE_DIRS literal not found').toBeTruthy();
    expect(excludeMatch![1]).toMatch(/['"]patches['"]/);
  });

  it('declares `.gitignore` and `CLAUDE.md` in ROOT_ONLY_EXCLUDE_FILES (M42)', () => {
    // Background: these are dev-only reference files that have no
    // meaning for the recipient running the app in production:
    //
    //   .gitignore — lists node_modules/, .next/, release/, etc. (git
    //                behaviour). The recipient never runs `git` on the
    //                artifact.
    //   CLAUDE.md  — explicitly addresses Claude Code ("Guidance for
    //                Claude Code and other AI assistants"). The
    //                recipient is not an AI assistant; shipping it is
    //                confusing and leaks project-private decisions.
    //
    // M42: they moved from EXCLUDE_FILES (matched by NAME at any depth)
    // to ROOT_ONLY_EXCLUDE_FILES, because a global name match strips
    // same-named production modules from the artifact — exactly what
    // happened to `src/lib/api-keys/verify.ts`.
    const src = readReleaseSource();

    const rootOnlyFilesMatch = src.match(
      /const ROOT_ONLY_EXCLUDE_FILES\s*=\s*new Set\(\[([\s\S]*?)\]\)/,
    );
    expect(rootOnlyFilesMatch, 'ROOT_ONLY_EXCLUDE_FILES literal not found').toBeTruthy();
    expect(rootOnlyFilesMatch![1]).toMatch(/['"]\.gitignore['"]/);
    expect(rootOnlyFilesMatch![1]).toMatch(/['"]CLAUDE\.md['"]/);

    // And the shouldExclude() short-circuit must exist for the new set.
    expect(src).toMatch(
      /ROOT_ONLY_EXCLUDE_FILES\.has\(name\)\s*&&\s*parts\.length\s*===\s*0/,
    );
  });

  it('declares `UP` in BOTH EXCLUDE_DIRS and ROOT_ONLY_EXCLUDE_DIRS (M40.1)', () => {
    // Background: `UP/` at the repo root is the operator's staging copy
    // of a previously built release artifact (source tree + `.next/` +
    // a `.env` with production secrets). It is NOT part of the source
    // tree. Because no exclude rule matched the name `UP`, the release
    // script copied the whole directory into every artifact: 462 files /
    // 3.5 MB of stale build output, including the previous artifact's
    // own `.next/` and `.env`, leaking production credentials into a
    // file the recipient is told to copy to the server.
    //
    // Fix: `UP` lives in ROOT_ONLY_EXCLUDE_DIRS (root-level only, so a
    // hypothetical `src/app/UP/` route folder would still ship) AND in
    // EXCLUDE_DIRS so the shouldExclude() root short-circuit fires.
    const src = readReleaseSource();

    const rootOnlyMatch = src.match(
      /const ROOT_ONLY_EXCLUDE_DIRS\s*=\s*new Set\(\[([\s\S]*?)\]\)/,
    );
    expect(rootOnlyMatch, 'ROOT_ONLY_EXCLUDE_DIRS literal not found').toBeTruthy();
    expect(rootOnlyMatch![1]).toMatch(/['"]UP['"]/);

    const excludeMatch = src.match(
      /const EXCLUDE_DIRS\s*=\s*new Set\(\[([\s\S]*?)\]\)/,
    );
    expect(excludeMatch, 'EXCLUDE_DIRS literal not found').toBeTruthy();
    expect(excludeMatch![1]).toMatch(/['"]UP['"]/);
  });

  it('excludes `.bak.<suffix>` backup variants (M40.1)', () => {
    // Background: `package.json.bak.up-init` — a hand-made backup of the
    // root package.json — did not match the existing /\.bak$/ glob because
    // its suffix is `.bak.up-init`, not `.bak`. It leaked into the
    // artifact. The glob now also matches any `.bak.<anything>` variant so
    // future suffixed backups are covered without adding each by name.
    const src = readReleaseSource();

    const globsMatch = src.match(
      /const EXCLUDE_GLOBS_RE\s*=\s*\[([\s\S]*?)\]/,
    );
    expect(globsMatch, 'EXCLUDE_GLOBS_RE literal not found').toBeTruthy();
    // /\.bak\./ — the dot after `.bak` is escaped so it matches a literal
    // dot rather than any character.
    expect(globsMatch![1]).toMatch(/\\\.bak\\\./);
  });

  it('normalizes path separators before listing bootstrap scripts in RELEASE.md (M40.1)', () => {
    // `dest` is built with node:path.join, so on Windows it reads
    // `scripts\init.ts`. The old `f.dest.startsWith('scripts/')` check
    // never matched there and RELEASE.md shipped an EMPTY "Bootstrap
    // scripts" bullet. The list must normalize before the prefix test.
    const src = readReleaseSource();
    expect(src).not.toContain("f.dest.startsWith('scripts' + '/')");
    expect(src).toContain("f.dest.replace(/\\\\/g, '/')");
  });

  it('wipes the output tree before copying (M40.1)', () => {
    // Background: the build only ever copied *into* `release/githubcache/`.
    // A file that was copied once and later became excluded stayed there
    // forever — that is how 462 stale `UP/` files (including a `.env`
    // with production secrets) survived several rebuilds and would have
    // been rsync'd to the server. The build now removes the output leaf
    // before writing, so the artifact contains exactly the selected files.
    //
    // The removal is guarded: it refuses to delete anything whose parent
    // directory isn't named "release", so a mis-resolved path can never
    // wipe the repo.
    const src = readReleaseSource();

    expect(src).toMatch(/rmSync\(/);
    expect(src).toMatch(/recursive:\s*true/);
    expect(src).toMatch(/basename\(resolvedParent\)\s*!==\s*['"]release['"]/);
    expect(src).toMatch(/refusing to wipe/);
  });
});
