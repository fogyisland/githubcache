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

let initPool: typeof import('@/lib/github/pool').initPool;
let reloadPool: typeof import('@/lib/github/pool').reloadPool;
let setTokenQuota: typeof import('@/lib/github/pool').setTokenQuota;
let recordUsage: typeof import('@/lib/github/pool').recordUsage;
let persistQuota: typeof import('@/lib/github/pool').persistQuota;
let shutdownPool: typeof import('@/lib/github/pool').shutdownPool;
let poolSize: typeof import('@/lib/github/pool').poolSize;
let poolHasId: typeof import('@/lib/github/pool').poolHasId;
let pickToken: typeof import('@/lib/github/pool').pickToken;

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
  initPool = mod.initPool;
  reloadPool = mod.reloadPool;
  setTokenQuota = mod.setTokenQuota;
  recordUsage = mod.recordUsage;
  persistQuota = mod.persistQuota;
  shutdownPool = mod.shutdownPool;
  poolSize = mod.poolSize;
  poolHasId = mod.poolHasId;
  pickToken = mod.pickToken;
});

afterEach(async () => {
  await shutdownPool();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('setTokenQuota — basic behavior', () => {
  it('updates requestsUsed to limit - remaining and sets resetAt to the unix timestamp', async () => {
    mocks.dbRows = [mkRow({ id: BigInt(1), token: 'ghp_a' })];
    await reloadPool();
    const t = pickToken()!;
    const futureReset = Math.floor(Date.now() / 1000) + 3600;

    // Pre-condition: token's in-memory baseline is 0 used.
    await setTokenQuota(t.id, 4500, futureReset);

    // After setTokenQuota, the next recordUsage should see requestsUsed=500
    // (5000 - 4500) as the baseline. A successful remaining=4499 call adds
    // 1 used → 501.
    await recordUsage(t.id, 4499, futureReset);
    // The next persistQuota should write 501.
    mocks.updatedRows = [];
    await persistQuota();
    expect(mocks.updatedRows).toHaveLength(1);
    expect(mocks.updatedRows[0]!.requestsUsed).toBe(501);
  });

  it('does NOT call disableTokenById even when remaining === 0 and resetAtUnix > now', async () => {
    mocks.dbRows = [mkRow({ id: BigInt(1), token: 'ghp_a' })];
    await reloadPool();
    const t = pickToken()!;
    const futureReset = Math.floor(Date.now() / 1000) + 3600;

    await setTokenQuota(t.id, 0, futureReset);

    expect(mocks.disableCalls).toHaveLength(0);
  });

  it('does NOT bump consecutive429ByToken — a subsequent successful recordUsage resets the counter', async () => {
    mocks.dbRows = [
      mkRow({ id: BigInt(1), token: 'ghp_a' }),
      mkRow({ id: BigInt(2), token: 'ghp_b' }),
    ];
    await reloadPool();
    const futureReset = Math.floor(Date.now() / 1000) + 3600;

    // Bump per-token counter for t1 to 1 via a 429.
    await recordUsage(BigInt(1), 0, futureReset);

    // setTokenQuota with a non-zero remaining does NOT itself reset the
    // counter, but the subsequent successful recordUsage WILL reset it.
    await setTokenQuota(BigInt(1), 100, futureReset);
    await recordUsage(BigInt(1), 100, futureReset); // success — counter → 0

    // Now: one more 429 on t1. With counter reset to 0, after this call
    // it would be 1 — still under threshold 3, so no disable.
    await recordUsage(BigInt(1), 0, futureReset);
    expect(mocks.disableCalls).toHaveLength(0);
  });

  it('returns silently for an unknown token id', async () => {
    // Pool is empty.
    await expect(setTokenQuota(BigInt(999), 100, Math.floor(Date.now() / 1000) + 3600)).resolves.toBeUndefined();
  });

  it('marks the entry dirty — the next persistQuota() writes via updateTokenQuota', async () => {
    mocks.dbRows = [mkRow({ id: BigInt(1), token: 'ghp_a' })];
    await reloadPool();
    const t = pickToken()!;
    const futureReset = Math.floor(Date.now() / 1000) + 3600;

    // Clear any writes that initPool/reloadPool may have produced.
    mocks.updatedRows = [];

    await setTokenQuota(t.id, 4500, futureReset);
    await persistQuota();

    expect(mocks.updatedRows).toHaveLength(1);
    expect(mocks.updatedRows[0]!.id).toBe(t.id);
    expect(mocks.updatedRows[0]!.requestsUsed).toBe(500); // 5000 - 4500
  });
});
