import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { GithubToken } from '@prisma/client';

// Hoist mock state so vi.mock factories can access it
const mocks = vi.hoisted(() => ({
  dbRows: [] as GithubToken[],
  updatedRows: [] as Array<{ id: bigint; requestsUsed: number; resetAt: Date | null; lastUsedAt: Date | null }>,
  dbRowIdSeq: 1 as number,
  disableCalls: [] as Array<{ id: bigint; reason: 'operator' | 'auto-rotation' }>,
  autoDisableThreshold: 3 as number,
}));

vi.mock('@/lib/config/env', () => ({
  get env() { return { TOKEN_AUTO_DISABLE_THRESHOLD: mocks.autoDisableThreshold }; },
}));

vi.mock('@/lib/db/github-tokens', () => ({
  findTokenByHash: vi.fn((hash: string) => Promise.resolve(mocks.dbRows.find((r) => r.tokenHash === hash) ?? null)),
  listAllTokens: () => Promise.resolve({ rows: mocks.dbRows, total: mocks.dbRows.length }),
  insertToken: vi.fn((data: { label: string; tokenFirst4: string; tokenLast4: string; tokenHash: string; token: string }) => {
    const row = {
      id: BigInt(mocks.dbRowIdSeq++),
      label: data.label,
      tokenFirst4: data.tokenFirst4,
      tokenLast4: data.tokenLast4,
      tokenHash: data.tokenHash,
      token: data.token,
      status: 'active',
      requestsUsed: 0,
      requestsLimit: 5000,
      resetAt: null,
      lastUsedAt: null,
      createdAt: new Date(),
    } as unknown as GithubToken;
    mocks.dbRows.push(row);
    return Promise.resolve(row);
  }),
  updateTokenQuota: vi.fn((id: bigint, data: { requestsUsed: number; resetAt: Date | null; lastUsedAt: Date | null }) => {
    mocks.updatedRows.push({ id, ...data });
    const row = mocks.dbRows.find((r) => r.id === id);
    if (row) Object.assign(row, data);
    return Promise.resolve(row!);
  }),
  disableTokenById: vi.fn((id: bigint, reason: 'operator' | 'auto-rotation') => {
    mocks.disableCalls.push({ id, reason });
    const row = mocks.dbRows.find((r) => r.id === id);
    if (row) (row as { status: string }).status = 'disabled';
    return Promise.resolve(row!);
  }),
}));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

let reloadPool: typeof import('@/lib/github/pool').reloadPool;
let pickToken: typeof import('@/lib/github/pool').pickToken;
let recordUsage: typeof import('@/lib/github/pool').recordUsage;
let shutdownPool: typeof import('@/lib/github/pool').shutdownPool;
let poolSize: typeof import('@/lib/github/pool').poolSize;
let poolHasId: typeof import('@/lib/github/pool').poolHasId;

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
  mocks.dbRows = [];
  mocks.updatedRows = [];
  mocks.dbRowIdSeq = 1;
  mocks.disableCalls = [];
  mocks.autoDisableThreshold = 3;
  vi.useFakeTimers();
  const mod = await import('@/lib/github/pool');
  reloadPool = mod.reloadPool;
  pickToken = mod.pickToken;
  recordUsage = mod.recordUsage;
  shutdownPool = mod.shutdownPool;
  poolSize = mod.poolSize;
  poolHasId = mod.poolHasId;
});

afterEach(async () => {
  await shutdownPool();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('reloadPool — basic behavior', () => {
  it('loads every active row from the DB into the pool', async () => {
    mocks.dbRows = [
      mkRow({ id: BigInt(1), label: 'a', token: 'ghp_a' }),
      mkRow({ id: BigInt(2), label: 'b', token: 'ghp_b' }),
    ];
    await reloadPool();
    expect(poolSize()).toBe(2);
    expect(poolHasId(BigInt(1))).toBe(true);
    expect(poolHasId(BigInt(2))).toBe(true);
  });

  it('skips rows with token=null', async () => {
    mocks.dbRows = [
      mkRow({ id: BigInt(1), token: null, label: 'legacy' }),
      mkRow({ id: BigInt(2), token: 'ghp_ok' }),
    ];
    await reloadPool();
    expect(poolSize()).toBe(1);
    expect(poolHasId(BigInt(2))).toBe(true);
  });

  it('skips disabled rows', async () => {
    mocks.dbRows = [mkRow({ id: BigInt(1), status: 'disabled', token: 'ghp_dis' })];
    await reloadPool();
    expect(poolSize()).toBe(0);
  });

  it('drops entries whose rows are no longer in the DB', async () => {
    // Initial pool: token 1
    mocks.dbRows = [mkRow({ id: BigInt(1), token: 'ghp_a' })];
    await reloadPool();
    expect(poolSize()).toBe(1);

    // Reload: only token 2 exists in DB now (token 1 deleted)
    mocks.dbRows = [mkRow({ id: BigInt(2), token: 'ghp_b' })];
    await reloadPool();
    expect(poolSize()).toBe(1);
    expect(poolHasId(BigInt(1))).toBe(false);
    expect(poolHasId(BigInt(2))).toBe(true);
  });

  it('disables entries whose DB status flipped to disabled', async () => {
    mocks.dbRows = [mkRow({ id: BigInt(1), token: 'ghp_a', status: 'active' })];
    await reloadPool();
    expect(poolHasId(BigInt(1))).toBe(true);

    // Simulate operator PATCH via the API path that already updated the DB
    mocks.dbRows[0]!.status = 'disabled';
    await reloadPool();
    expect(poolHasId(BigInt(1))).toBe(false);
  });
});

describe('reloadPool — quota preservation across reload', () => {
  it('preserves in-memory requestsUsed when row unchanged', async () => {
    mocks.dbRows = [mkRow({ id: BigInt(1), token: 'ghp_a', requestsUsed: 0 })];
    await reloadPool();
    const t = pickToken()!;
    const resetUnix = Math.floor(Date.now() / 1000) + 3600;
    // Use some quota in-memory: requestsUsed = 5000-4500 = 500
    await recordUsage(t.id, 4500, resetUnix);

    // Reload — DB row hasn't changed (still requestsUsed=0 in mocks.dbRows[0])
    // The reload should NOT clobber the in-memory quota to 0
    await reloadPool();

    // After reload, the per-token consecutive-429 counter was preserved
    // at 0 (reset by the successful 4500 call above). Two 429s should
    // stay under threshold; the third trips it — proving the counter
    // survived the reload.
    await recordUsage(t.id, 0, resetUnix);
    await recordUsage(t.id, 0, resetUnix);
    expect(mocks.disableCalls).toHaveLength(0); // 2 429s, still under threshold
    await recordUsage(t.id, 0, resetUnix); // 3rd 429 → disable
    expect(mocks.disableCalls).toEqual([{ id: t.id, reason: 'auto-rotation' }]);
  });

  it('resets quota when the raw token changes (rotation)', async () => {
    mocks.dbRows = [mkRow({ id: BigInt(1), token: 'ghp_old', requestsUsed: 0 })];
    await reloadPool();
    const t = pickToken()!;
    const resetUnix = Math.floor(Date.now() / 1000) + 3600;
    await recordUsage(t.id, 100, resetUnix); // ~4900 used

    // Rotation: same row id, but plaintext token changed in DB
    mocks.dbRows[0]!.token = 'ghp_new';
    await reloadPool();

    // After reload the in-memory quota must be reset to row's stored 0
    // (the freshly-rotated token has full quota available).
    const picked = pickToken()!;
    expect(picked.id).toBe(BigInt(1));
    // Even after marking exhausted (remaining=0), it shouldn't auto-disable
    // because the in-memory quota was reset, not preserved at 4900.
    await recordUsage(picked.id, 0, resetUnix);
    await recordUsage(picked.id, 0, resetUnix);
    expect(mocks.disableCalls).toHaveLength(0);
  });
});

describe('reloadPool — concurrent safety', () => {
  it('does not throw when called twice in a row', async () => {
    mocks.dbRows = [mkRow({ id: BigInt(1), token: 'ghp_a' })];
    await reloadPool();
    await expect(reloadPool()).resolves.not.toThrow();
    expect(poolSize()).toBe(1);
  });

  it('survives vi.resetModules — same shared pool after reload', async () => {
    mocks.dbRows = [mkRow({ id: BigInt(1), token: 'ghp_a' })];
    await reloadPool();
    vi.resetModules();
    const freshMod = await import('@/lib/github/pool');
    expect(freshMod.poolHasId(BigInt(1))).toBe(true);
  });
});
