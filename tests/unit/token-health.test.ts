import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { PoolEntryForHealthCheck } from '@/lib/github/token-health';

type RateLimitGet = () => Promise<unknown>;

const mocks = vi.hoisted(() => ({
  poolEntries: [] as Array<PoolEntryForHealthCheck>,
  setTokenQuotaCalls: [] as Array<{ id: bigint; remaining: number; reset: number }>,
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/github/pool', () => ({
  setTokenQuota: vi.fn(async (id: bigint, remaining: number, reset: number) => {
    mocks.setTokenQuotaCalls.push({ id, remaining, reset });
  }),
}));

let runHealthCheck: typeof import('@/lib/github/token-health').runHealthCheck;

function mkEntry(id: bigint, get: RateLimitGet): PoolEntryForHealthCheck {
  return {
    id,
    octokit: { rateLimit: { get } },
  };
}

beforeEach(async () => {
  mocks.poolEntries = [];
  mocks.setTokenQuotaCalls = [];
  vi.resetModules();
  const mod = await import('@/lib/github/token-health');
  runHealthCheck = mod.runHealthCheck;
});

describe('runHealthCheck', () => {
  it('calls octokit.rateLimit.get() once for every pool entry', async () => {
    const get1 = vi.fn<RateLimitGet>(async () => ({
      data: { resources: { core: { remaining: 4500, reset: 1234567890 } } },
    }));
    const get2 = vi.fn<RateLimitGet>(async () => ({
      data: { resources: { core: { remaining: 4500, reset: 1234567890 } } },
    }));
    const get3 = vi.fn<RateLimitGet>(async () => ({
      data: { resources: { core: { remaining: 4500, reset: 1234567890 } } },
    }));
    const e1 = mkEntry(BigInt(1), get1);
    const e2 = mkEntry(BigInt(2), get2);
    const e3 = mkEntry(BigInt(3), get3);
    mocks.poolEntries = [e1, e2, e3];
    await runHealthCheck(mocks.poolEntries);
    expect(get1).toHaveBeenCalledTimes(1);
    expect(get2).toHaveBeenCalledTimes(1);
    expect(get3).toHaveBeenCalledTimes(1);
  });

  it('calls setTokenQuota(id, remaining, reset) for each successful response', async () => {
    mocks.poolEntries = [
      mkEntry(BigInt(1), vi.fn<RateLimitGet>(async () => ({
        data: { resources: { core: { remaining: 4500, reset: 1234567890 } } },
      }))),
      mkEntry(BigInt(2), vi.fn<RateLimitGet>(async () => ({
        data: { resources: { core: { remaining: 3000, reset: 1234567891 } } },
      }))),
      mkEntry(BigInt(3), vi.fn<RateLimitGet>(async () => ({
        data: { resources: { core: { remaining: 1500, reset: 1234567892 } } },
      }))),
    ];
    await runHealthCheck(mocks.poolEntries);
    expect(mocks.setTokenQuotaCalls).toEqual([
      { id: BigInt(1), remaining: 4500, reset: 1234567890 },
      { id: BigInt(2), remaining: 3000, reset: 1234567891 },
      { id: BigInt(3), remaining: 1500, reset: 1234567892 },
    ]);
  });

  it('returns { checked: N, updated: N, failed: 0 } when every call succeeds', async () => {
    mocks.poolEntries = [
      mkEntry(BigInt(1), vi.fn<RateLimitGet>(async () => ({
        data: { resources: { core: { remaining: 4500, reset: 1234567890 } } },
      }))),
      mkEntry(BigInt(2), vi.fn<RateLimitGet>(async () => ({
        data: { resources: { core: { remaining: 4500, reset: 1234567890 } } },
      }))),
    ];
    const result = await runHealthCheck(mocks.poolEntries);
    expect(result).toEqual({ checked: 2, updated: 2, failed: 0 });
  });

  it('skips setTokenQuota for failed calls (one rejects), still returns count with failed: 1', async () => {
    mocks.poolEntries = [
      mkEntry(BigInt(1), vi.fn<RateLimitGet>(async () => ({
        data: { resources: { core: { remaining: 4500, reset: 1234567890 } } },
      }))),
      mkEntry(BigInt(2), vi.fn<RateLimitGet>(async () => {
        throw new Error('network down');
      })),
    ];
    const result = await runHealthCheck(mocks.poolEntries);
    expect(mocks.setTokenQuotaCalls).toEqual([
      { id: BigInt(1), remaining: 4500, reset: 1234567890 },
    ]);
    expect(result).toEqual({ checked: 2, updated: 1, failed: 1 });
  });

  it('empty pool returns { checked: 0, updated: 0, failed: 0 }', async () => {
    const result = await runHealthCheck([]);
    expect(result).toEqual({ checked: 0, updated: 0, failed: 0 });
    expect(mocks.setTokenQuotaCalls).toEqual([]);
  });

  it('treats missing data.resources.core as failure (does NOT call setTokenQuota)', async () => {
    mocks.poolEntries = [
      mkEntry(BigInt(1), vi.fn<RateLimitGet>(async () => ({ data: {} }))),
    ];
    const result = await runHealthCheck(mocks.poolEntries);
    expect(result).toEqual({ checked: 1, updated: 0, failed: 1 });
    expect(mocks.setTokenQuotaCalls).toEqual([]);
  });
});
