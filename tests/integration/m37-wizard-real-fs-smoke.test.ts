/**
 * M37 wizard smoke — exercises lockSetupSubtask against a REAL scratch
 * .env file on disk (no cwd changes, no fs mocking) so we observe what
 * actually lands on the filesystem when an operator completes /init.
 *
 * Strategy:
 *   1. Read @/lib/setup to grab the unevaluated ENV_PATH expression — it
 *      captures cwd at module-load. Since cwd is whatever vitest picked,
 *      we re-derive it to point at our scratch file by setting the test
 *      cwd via process.chdir BEFORE importing the wizard module. The
 *      afterAll restores cwd so other tests are not affected.
 *   2. Call lockSetupSubtask, then read the real file, assert the same
 *      11 expected lines as the unit test — but on REAL fs this time.
 *
 * Vitest already serializes within a file, and we cleanup the scratch
 * dir in afterAll, so there's no cross-test contamination.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Mock next/headers so cookies() doesn't crash in Node.
vi.mock('next/headers', () => ({
  cookies: () => ({
    getAll: () => [],
    get: () => undefined,
    set: () => undefined,
    delete: () => undefined,
  }),
}));

const scratchDir = mkdtempSync(join(tmpdir(), 'm37-smoke-'));
const scratchEnv = join(scratchDir, '.env');
const originalCwd = process.cwd();

beforeAll(() => {
  process.chdir(scratchDir);
  writeFileSync(
    scratchEnv,
    'DATABASE_URL=mysql://root:secret@127.0.0.1:3306/test\n' +
      'SESSION_SECRET=abc123def456abc123def456abc123def456abc123de\n',
  );
});

afterAll(() => {
  process.chdir(originalCwd);
  rmSync(scratchDir, { recursive: true, force: true });
});

describe('M37 wizard smoke (real fs)', () => {
  it('writes every tunable + wizard override to a real .env on disk', async () => {
    const { lockSetupSubtask } = await import('@/app/init/_actions/finalize-setup');
    const r = await lockSetupSubtask();
    expect(r.ok).toBe(true);

    const written = readFileSync(scratchEnv, 'utf8');
    const expectedLines = [
      'GHC_SETUP_DONE=1',
      'DATABASE_URL=mysql://root:secret@127.0.0.1:3306/test',
      'SCHEDULER_TICK_MS=1000',
      'SCHEDULER_BATCH_SIZE=1',
      'GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS=1800000',
      'NIGHTLY_SWEEP_INTERVAL_MS=86400000',
      'SCHEDULER_CORE_SWEEP_HOURS=168',
      'SCHEDULER_RELEASES_SWEEP_HOURS=24',
      'SCHEDULER_BRANCHES_SWEEP_HOURS=24',
      'TOKEN_AUTO_DISABLE_THRESHOLD=3',
      'PUBLIC_LOOKUP_RATE_PER_MIN=30',
      'PUBLIC_REPO_RATE_PER_HOUR=50000',
    ];
    for (const line of expectedLines) {
      expect(written, `must contain ${line}\n---file contents---\n${written}`).toContain(line);
    }
    // Defensive: no zero placeholder anywhere.
    expect(written).not.toMatch(/^[A-Z_]+=0$/m);
  });
});