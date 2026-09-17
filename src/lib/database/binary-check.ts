import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface BinaryCheckResult {
  available: boolean;
  version?: string;
  error?: string;
}

/**
 * M17 — Detect whether `mysqldump` and `gzip` binaries are on PATH.
 *
 * Called once at bootServer() (see src/lib/database/startup.ts) and the
 * result is cached for the lifetime of the process. The /admin/database
 * page reads the cached state via getBinaryStatus() to decide whether to
 * disable backup/restore buttons.
 *
 * We deliberately do NOT fail to boot when the binaries are missing —
 * the rest of the app (queries, ingestion, scheduler) doesn't need them.
 * The page surfaces a yellow warning banner instead, with install hints.
 */
let cachedState: { mysqldump: BinaryCheckResult; gzip: BinaryCheckResult } | null = null;

// M34.x — pin the cache to globalThis so it survives Next.js's
// webpack split-chunks route-worker isolation. Same pattern as
// src/lib/github/pool.ts (M32.7) and CLAUDE.md "Things that will trip
// you up" #4. Without this pin, boot writes the cache in one module
// instance (loaded by src/server.ts via startupDatabaseChecks), and the
// Next.js route worker for /admin/database reads from a different
// instance in the same process — `cachedState` is null there, so
// getBinaryStatus() returns "not checked yet" and BinaryWarning shows
// the yellow banner even though mysqldump/gzip are on PATH.
//
// The boot-time probe DID succeed (visible in `database backup
// binaries available` log line) — the page just couldn't see it.
// Tests mirror the split-chunks isolation with vi.resetModules(); see
// tests/unit/binary-check.test.ts.
interface GHCBinaryCheckGlobal {
  __ghcBinaryCheck?: { mysqldump: BinaryCheckResult; gzip: BinaryCheckResult } | null;
}
const globalSlot = globalThis as GHCBinaryCheckGlobal;

async function probe(bin: string): Promise<BinaryCheckResult> {
  try {
    // `--version` is the universal "are you there?" probe; both mysqldump
    // and gzip print it to stdout and exit 0.
    const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 5000 });
    return { available: true, version: stdout.trim().split('\n')[0] ?? '' };
  } catch (e: unknown) {
    const err = e instanceof Error ? e.message : String(e);
    return { available: false, error: err };
  }
}

export async function checkBinaries(): Promise<{
  mysqldump: BinaryCheckResult;
  gzip: BinaryCheckResult;
}> {
  const [mysqldump, gzip] = await Promise.all([probe('mysqldump'), probe('gzip')]);
  cachedState = { mysqldump, gzip };
  globalSlot.__ghcBinaryCheck = cachedState;
  return cachedState;
}

export function getBinaryStatus(): { mysqldump: BinaryCheckResult; gzip: BinaryCheckResult } {
  // Read from the globalThis slot first — the pinned copy survives
  // split-chunks. The module-local cachedState is kept for symmetry
  // and to make future in-place mutation obvious to readers.
  const state = globalSlot.__ghcBinaryCheck ?? cachedState;
  if (!state) {
    return {
      mysqldump: { available: false, error: 'not checked yet' },
      gzip: { available: false, error: 'not checked yet' },
    };
  }
  return state;
}

export function binariesReady(): boolean {
  const state = globalSlot.__ghcBinaryCheck ?? cachedState;
  if (!state) return false;
  return state.mysqldump.available && state.gzip.available;
}
