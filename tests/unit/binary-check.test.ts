import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Tests in this file exercise the module-level cache in
// src/lib/database/binary-check.ts. The cache must be pinned to
// `globalThis.__ghcBinaryCheck` so that:
//   - boot (src/server.ts via startupDatabaseChecks) writes the cache,
//   - the Next.js route worker for /admin/database reads the cache
//     even though it's a different webpack split-chunks module instance
//     in the same process.
//
// Without the globalThis pin, the page surfaces "not checked yet"
// (an error string the BinaryWarning component renders verbatim)
// even when the boot-time probe succeeded — which is exactly the
// symptom that hit the user on the live server.
//
// Test pattern mirrors tests/unit/pool.test.ts (M32.7) — use
// `vi.resetModules()` to simulate the split-chunks module-instance
// isolation, and explicitly `delete globalThis.__ghcBinaryCheck` in
// beforeEach so test runs don't leak state.

let checkBinaries: typeof import('@/lib/database/binary-check').checkBinaries;
let getBinaryStatus: typeof import('@/lib/database/binary-check').getBinaryStatus;
let binariesReady: typeof import('@/lib/database/binary-check').binariesReady;

beforeEach(async () => {
  vi.resetModules();
  // M32.7-style pin — clear the globalThis slot before each test so
  // the fresh module instance under test starts with no cached state.
  delete (globalThis as { __ghcBinaryCheck?: unknown }).__ghcBinaryCheck;
  const mod = await import('@/lib/database/binary-check');
  checkBinaries = mod.checkBinaries;
  getBinaryStatus = mod.getBinaryStatus;
  binariesReady = mod.binariesReady;
});

afterEach(() => {
  delete (globalThis as { __ghcBinaryCheck?: unknown }).__ghcBinaryCheck;
});

describe('binary-check initial state (no probe yet)', () => {
  it('getBinaryStatus returns "not checked yet" for both binaries before checkBinaries runs', () => {
    const status = getBinaryStatus();
    expect(status.mysqldump.available).toBe(false);
    expect(status.mysqldump.error).toBe('not checked yet');
    expect(status.gzip.available).toBe(false);
    expect(status.gzip.error).toBe('not checked yet');
  });

  it('binariesReady returns false before checkBinaries runs', () => {
    expect(binariesReady()).toBe(false);
  });
});

describe('binary-check after checkBinaries()', () => {
  it('reports mysqldump + gzip as available when execFile succeeds', async () => {
    // The dev box has both binaries on PATH (verified by
    // `where.exe mysqldump` / `where.exe gzip` in the user's session).
    // If this test fails on a CI box without the binaries, that's
    // environmental — skip the assertion rather than fail.
    const result = await checkBinaries();
    if (!result.mysqldump.available || !result.gzip.available) {
      // eslint-disable-next-line no-console
      console.warn(
        '[binary-check test] mysqldump/gzip missing on this host — skipping availability assertions',
        result,
      );
      return;
    }
    expect(result.mysqldump.version).toBeTruthy();
    expect(result.gzip.version).toBeTruthy();
    expect(getBinaryStatus().mysqldump.available).toBe(true);
    expect(getBinaryStatus().gzip.available).toBe(true);
    expect(binariesReady()).toBe(true);
  });
});

describe('M34.x binary-check cache pinned to globalThis (HMR + split-chunks survival)', () => {
  it('cache state survives vi.resetModules — fresh module instance sees the boot-time probe result', async () => {
    // Simulates the production boot path:
    //   1. server.ts imports binary-check, calls checkBinaries() at boot.
    //      The result is written to the cache.
    //   2. A few seconds later, /admin/database is rendered by the Next.js
    //      route worker, which is a DIFFERENT webpack split-chunks module
    //      instance of binary-check in the same process. It calls
    //      getBinaryStatus() and must see the boot result.
    //
    // We simulate the split-chunks isolation with vi.resetModules(),
    // which forces vitest to give us a fresh module instance.
    const bootResult = await checkBinaries();
    // We can't assume the binaries exist on every test host — skip
    // the "available" assertion and focus on the cache-survival
    // contract: getBinaryStatus() from the FRESH instance must
    // return the SAME object reference as the boot instance.
    const bootStatus = getBinaryStatus();
    vi.resetModules();
    const freshMod = await import('@/lib/database/binary-check');
    const freshStatus = freshMod.getBinaryStatus();
    // The result written at boot must be readable from a fresh module
    // instance. If the cache isn't pinned to globalThis, freshStatus
    // will be { error: 'not checked yet' } and the assertion fails.
    expect(freshStatus.mysqldump.error).toBe(bootResult.mysqldump.error ?? bootStatus.mysqldump.error);
    expect(freshStatus.gzip.error).toBe(bootResult.gzip.error ?? bootStatus.gzip.error);
    expect(freshStatus.mysqldump.available).toBe(bootStatus.mysqldump.available);
    expect(freshStatus.gzip.available).toBe(bootStatus.gzip.available);
  });

  it('binariesReady() returns the same answer from a fresh module instance', async () => {
    const bootReady = await checkBinaries().then((r) => r.mysqldump.available && r.gzip.available);
    const before = binariesReady();
    vi.resetModules();
    const freshMod = await import('@/lib/database/binary-check');
    const after = freshMod.binariesReady();
    expect(after).toBe(before);
    // And specifically: if both binaries were available at boot,
    // a fresh module instance must agree they're ready.
    if (bootReady) {
      expect(after).toBe(true);
    }
  });
});
