import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { GithubToken } from '@prisma/client';

// Hoist mock state so vi.mock factories can access it
const mocks = vi.hoisted(() => ({
  dbRows: [] as GithubToken[],
  dbRowIdSeq: 1 as number,
}));

vi.mock('@/lib/config/env', () => ({
  get env() { return { TOKEN_AUTO_DISABLE_THRESHOLD: 3 }; },
}));

vi.mock('@/lib/db/github-tokens', () => ({
  findTokenByHash: vi.fn(),
  listAllTokens: vi.fn(() => Promise.resolve({ rows: mocks.dbRows, total: mocks.dbRows.length })),
  insertToken: vi.fn(),
  updateTokenQuota: vi.fn(),
  disableTokenById: vi.fn(),
}));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

let initPool: typeof import('@/lib/github/pool').initPool;
let shutdownPool: typeof import('@/lib/github/pool').shutdownPool;
let poolSize: typeof import('@/lib/github/pool').poolSize;
let poolHasId: typeof import('@/lib/github/pool').poolHasId;
let startPoolWatcher: typeof import('@/lib/github/pool-watcher').startPoolWatcher;
let stopPoolWatcher: typeof import('@/lib/github/pool-watcher').stopPoolWatcher;
let tickPoolWatcher: typeof import('@/lib/github/pool-watcher').tickPoolWatcher;

function mkRow(overrides: Partial<GithubToken> = {}): GithubToken {
  return {
    id: BigInt(mocks.dbRowIdSeq++),
    label: 'test',
    tokenFirst4: 'ghp_',
    tokenLast4: 'aaaa',
    tokenHash: 'x',
    token: 'ghp_test',
    status: 'active',
    requestsUsed: 0,
    requestsLimit: 5000,
    resetAt: null,
    lastUsedAt: null,
    createdAt: new Date(),
    ...overrides,
  } as unknown as GithubToken;
}

beforeEach(async () => {
  vi.resetModules();
  delete (globalThis as { __ghcPool?: unknown }).__ghcPool;
  delete (globalThis as { __ghcPoolWatcher?: unknown }).__ghcPoolWatcher;
  mocks.dbRows = [];
  mocks.dbRowIdSeq = 1;
  vi.useFakeTimers();
  const poolMod = await import('@/lib/github/pool');
  initPool = poolMod.initPool;
  shutdownPool = poolMod.shutdownPool;
  poolSize = poolMod.poolSize;
  poolHasId = poolMod.poolHasId;
  const watcherMod = await import('@/lib/github/pool-watcher');
  startPoolWatcher = watcherMod.startPoolWatcher;
  stopPoolWatcher = watcherMod.stopPoolWatcher;
  tickPoolWatcher = watcherMod.tickPoolWatcher;
});

afterEach(async () => {
  stopPoolWatcher();
  await shutdownPool();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('pool-watcher', () => {
  it('picks up a DB-direct insert via tickPoolWatcher', async () => {
    await initPool(); // empty
    expect(poolSize()).toBe(0);

    // Operator inserts a row directly in MySQL — bypasses the API
    mocks.dbRows.push(mkRow({ id: BigInt(42), label: 'cli-added', token: 'ghp_cli' }));

    await tickPoolWatcher();
    expect(poolSize()).toBe(1);
    expect(poolHasId(BigInt(42))).toBe(true);
  });

  it('drops an entry when the row is removed from the DB', async () => {
    mocks.dbRows = [mkRow({ id: BigInt(1), token: 'ghp_a' })];
    await initPool();
    expect(poolHasId(BigInt(1))).toBe(true);

    // Operator DELETE FROM github_tokens
    mocks.dbRows = [];

    await tickPoolWatcher();
    expect(poolSize()).toBe(0);
    expect(poolHasId(BigInt(1))).toBe(false);
  });

  it('startPoolWatcher fires on the configured interval', async () => {
    await initPool();
    expect(poolSize()).toBe(0);

    startPoolWatcher(1000); // 1s interval for the test
    // DB row appears mid-interval (simulating db-direct insert)
    mocks.dbRows.push(mkRow({ id: BigInt(7), token: 'ghp_x' }));

    await vi.advanceTimersByTimeAsync(1000);
    expect(poolSize()).toBe(1);
    expect(poolHasId(BigInt(7))).toBe(true);
  });

  it('startPoolWatcher is idempotent — second call is a no-op', async () => {
    await initPool();
    startPoolWatcher(1000);
    startPoolWatcher(1000); // should not double-register
    startPoolWatcher(1000);

    mocks.dbRows.push(mkRow({ id: BigInt(1), token: 'ghp_a' }));
    await vi.advanceTimersByTimeAsync(1000);
    // One poll, one entry — not three entries from three timers.
    expect(poolSize()).toBe(1);
  });

  it('stopPoolWatcher halts further polls', async () => {
    await initPool();
    startPoolWatcher(1000);
    mocks.dbRows.push(mkRow({ id: BigInt(1), token: 'ghp_a' }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(poolSize()).toBe(1);

    stopPoolWatcher();

    // Insert a second row, advance past the interval — watcher must NOT
    // pick it up because it has been stopped.
    mocks.dbRows.push(mkRow({ id: BigInt(2), token: 'ghp_b' }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(poolSize()).toBe(1); // still just the first
    expect(poolHasId(BigInt(2))).toBe(false);
  });

  it('survives a poll that throws — next tick still runs', async () => {
    await initPool(); // empty — no rows in mocks.dbRows

    // First watcher tick: listAllTokens throws. Second tick: succeeds.
    const listAllTokens = (await import('@/lib/db/github-tokens')).listAllTokens as unknown as ReturnType<typeof vi.fn>;
    listAllTokens.mockImplementationOnce(() => Promise.reject(new Error('DB transient')));
    listAllTokens.mockImplementationOnce(() =>
      Promise.resolve({ rows: [mkRow({ id: BigInt(99), token: 'ghp_recovered' })], total: 1 }),
    );

    startPoolWatcher(1000);

    await vi.advanceTimersByTimeAsync(1000); // tick 1: throws, caught, logged
    expect(poolSize()).toBe(0);

    await vi.advanceTimersByTimeAsync(1000); // tick 2: succeeds
    expect(poolSize()).toBe(1);
    expect(poolHasId(BigInt(99))).toBe(true);
  });
});
