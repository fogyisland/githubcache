import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Hoist mock state so vi.mock factories can access it
const mocks = vi.hoisted(() => ({
  poolEntries: [] as Array<{ id: bigint; octokit: unknown }>,
  healthCheckResults: [] as Array<{ checked: number; updated: number; failed: number }>,
}));

vi.mock('@/lib/config/env', () => ({
  get env() { return { TOKEN_AUTO_DISABLE_THRESHOLD: 3 }; },
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/github/pool', () => ({
  initPool: vi.fn(async () => {}),
  shutdownPool: vi.fn(async () => {}),
  poolSize: vi.fn(() => mocks.poolEntries.length),
  forEachPoolEntry: vi.fn((cb: (e: { id: bigint; octokit: unknown }) => void) => {
    mocks.poolEntries.forEach(cb);
  }),
}));

vi.mock('@/lib/github/token-health', () => ({
  runHealthCheck: vi.fn(async () => {
    return mocks.healthCheckResults.shift() ?? { checked: 0, updated: 0, failed: 0 };
  }),
}));

let shutdownPool: typeof import('@/lib/github/pool').shutdownPool;
let startTokenHealthWatcher: typeof import('@/lib/github/token-health-watcher').startTokenHealthWatcher;
let stopTokenHealthWatcher: typeof import('@/lib/github/token-health-watcher').stopTokenHealthWatcher;
let tickTokenHealthWatcher: typeof import('@/lib/github/token-health-watcher').tickTokenHealthWatcher;
let runHealthCheck: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  vi.resetModules();
  delete (globalThis as { __ghcTokenHealthWatcher?: unknown }).__ghcTokenHealthWatcher;
  delete (globalThis as { __ghcPool?: unknown }).__ghcPool;
  mocks.poolEntries = [];
  mocks.healthCheckResults = [];
  vi.useFakeTimers();
  const poolMod = await import('@/lib/github/pool');
  shutdownPool = poolMod.shutdownPool;
  const watcherMod = await import('@/lib/github/token-health-watcher');
  startTokenHealthWatcher = watcherMod.startTokenHealthWatcher;
  stopTokenHealthWatcher = watcherMod.stopTokenHealthWatcher;
  tickTokenHealthWatcher = watcherMod.tickTokenHealthWatcher;
  const healthMod = await import('@/lib/github/token-health');
  runHealthCheck = healthMod.runHealthCheck as unknown as ReturnType<typeof vi.fn>;
  runHealthCheck.mockClear();
});

afterEach(async () => {
  stopTokenHealthWatcher();
  await shutdownPool();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('token-health-watcher', () => {
  it('tickTokenHealthWatcher calls runHealthCheck once with the current pool entries', async () => {
    mocks.poolEntries.push(
      { id: BigInt(1), octokit: { rateLimit: { get: vi.fn() } } },
      { id: BigInt(2), octokit: { rateLimit: { get: vi.fn() } } },
    );
    mocks.healthCheckResults = [{ checked: 2, updated: 2, failed: 0 }];

    const result = await tickTokenHealthWatcher();

    expect(runHealthCheck).toHaveBeenCalledTimes(1);
    expect(runHealthCheck).toHaveBeenCalledWith([
      { id: BigInt(1), octokit: mocks.poolEntries[0]!.octokit },
      { id: BigInt(2), octokit: mocks.poolEntries[1]!.octokit },
    ]);
    expect(result).toEqual({ checked: 2, updated: 2, failed: 0 });
  });

  it('startTokenHealthWatcher fires on the configured interval', async () => {
    mocks.poolEntries.push({ id: BigInt(1), octokit: { rateLimit: { get: vi.fn() } } });
    mocks.healthCheckResults = [
      { checked: 1, updated: 1, failed: 0 },
      { checked: 1, updated: 1, failed: 0 },
    ];

    startTokenHealthWatcher(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);

    expect(runHealthCheck).toHaveBeenCalledTimes(2);
  });

  it('startTokenHealthWatcher is idempotent — second call is a no-op', async () => {
    mocks.poolEntries.push({ id: BigInt(1), octokit: { rateLimit: { get: vi.fn() } } });
    mocks.healthCheckResults = [{ checked: 1, updated: 1, failed: 0 }];

    startTokenHealthWatcher(1000);
    startTokenHealthWatcher(1000);
    startTokenHealthWatcher(1000);

    await vi.advanceTimersByTimeAsync(1000);

    // One poll, one entry — not three from three timers.
    expect(runHealthCheck).toHaveBeenCalledTimes(1);
  });

  it('stopTokenHealthWatcher halts further polls', async () => {
    mocks.poolEntries.push({ id: BigInt(1), octokit: { rateLimit: { get: vi.fn() } } });
    mocks.healthCheckResults = [{ checked: 1, updated: 1, failed: 0 }];

    startTokenHealthWatcher(1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(runHealthCheck).toHaveBeenCalledTimes(1);

    stopTokenHealthWatcher();

    // Queue 2 more results; advance 5 intervals — watcher must NOT pick them up.
    mocks.healthCheckResults = [
      { checked: 1, updated: 1, failed: 0 },
      { checked: 1, updated: 1, failed: 0 },
    ];
    await vi.advanceTimersByTimeAsync(5000);

    expect(runHealthCheck).toHaveBeenCalledTimes(1);
  });

  it('survives a poll that throws — next tick still runs', async () => {
    mocks.poolEntries.push({ id: BigInt(1), octokit: { rateLimit: { get: vi.fn() } } });

    // First watcher tick: runHealthCheck rejects. Second tick: resolves.
    runHealthCheck.mockImplementationOnce(() =>
      Promise.reject(new Error('transient probe failure')),
    );
    runHealthCheck.mockImplementationOnce(() =>
      Promise.resolve({ checked: 1, updated: 1, failed: 0 }),
    );

    startTokenHealthWatcher(1000);

    await vi.advanceTimersByTimeAsync(1000); // tick 1: throws, caught, logged
    expect(runHealthCheck).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000); // tick 2: succeeds
    expect(runHealthCheck).toHaveBeenCalledTimes(2);
  });

  it('reentrancy guard — running flag is true during a tick and false after', async () => {
    mocks.poolEntries.push({ id: BigInt(1), octokit: { rateLimit: { get: vi.fn() } } });

    // Set up a deferred so we can inspect the running flag mid-flight.
    let resolveTick!: (v: { checked: number; updated: number; failed: number }) => void;
    const tickPromise = new Promise<{ checked: number; updated: number; failed: number }>(
      (resolve) => { resolveTick = resolve; },
    );
    runHealthCheck.mockImplementationOnce(() => tickPromise);

    // Fire one tick without awaiting so it remains in flight.
    const inflight = tickTokenHealthWatcher();

    // While the tick is in flight, the globalThis slot should show running=true.
    const g = (globalThis as { __ghcTokenHealthWatcher?: { running: boolean; timer: ReturnType<typeof setInterval> | null } }).__ghcTokenHealthWatcher;
    expect(g?.running).toBe(true);

    // Now resolve the deferred so the tick completes.
    resolveTick({ checked: 1, updated: 1, failed: 0 });
    await inflight;

    // After await, running must be back to false.
    expect(g?.running).toBe(false);
  });
});
