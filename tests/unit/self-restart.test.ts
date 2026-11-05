import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * M39 — self-restart helper tests. The real spawn must never fire in
 * tests; every case runs against a mock installed via
 * __setSpawnForTests and reset in afterEach.
 */

describe('self-restart', () => {
  let spawnCalls: Array<{
    command: string;
    args: readonly string[];
    options: { detached: boolean; stdio: string; cwd: string; env: NodeJS.ProcessEnv };
  }>;
  let unrefSpy: ReturnType<typeof vi.fn>;
  let selfRestart: typeof import('@/lib/self-restart');
  type FakeChild = { unref: () => void; pid: number };
  const makeFakeChild = (): FakeChild => ({ unref: unrefSpy as unknown as () => void, pid: 42_321 });

  beforeEach(async () => {
    vi.resetModules();
    selfRestart = await import('@/lib/self-restart');
    spawnCalls = [];
    unrefSpy = vi.fn();
  });

  afterEach(() => {
    // Restore: clear override + flag + re-entrancy guard.
    const {
      __setSpawnForTests,
      clearSelfRestartFlag,
      __resetSelfRestartForTests,
    } = selfRestart;
    __setSpawnForTests(null);
    clearSelfRestartFlag();
    __resetSelfRestartForTests();
    vi.restoreAllMocks();
  });

  async function load(): Promise<typeof import('@/lib/self-restart')> {
    return selfRestart;
  }

  it('isSelfRestartRequested returns false when flag not set', async () => {
    const mod = await load();
    expect(mod.isSelfRestartRequested()).toBe(false);
  });

  it('isSelfRestartRequested returns true when flag is "1"', async () => {
    const mod = await load();
    (globalThis as Record<string, unknown>).__GHC_SELF_RESTART__ = '1';
    expect(mod.isSelfRestartRequested()).toBe(true);
  });

  it('spawnReplacement spawns detached child with same interpreter, loader flags, script and env', async () => {
    const mod = await load();
    mod.__setSpawnForTests((command, args, options) => {
      spawnCalls.push({ command, args, options });
      return makeFakeChild();
    });
    const didSpawn = mod.spawnReplacement();
    expect(didSpawn).toBe(true);
    expect(spawnCalls).toHaveLength(1);
    const call = spawnCalls[0];
    if (!call) throw new Error('spawn call missing');
    expect(call.command).toBe(process.execPath);
    // execArgv + argv[1..]: same loader flags and same script.
    expect(call.args[0]).toBe(process.execArgv[0]);
    expect(call.args).toContain(process.argv[1]);
    expect(call.options.detached).toBe(true);
    expect(call.options.stdio).toBe('inherit');
    expect(call.options.cwd).toBe(process.cwd());
    expect(call.options.env).toBe(process.env);
    expect(unrefSpy).toHaveBeenCalledTimes(1);
  });

  it('spawnReplacement is re-entrancy guarded — second call is a no-op', async () => {
    const mod = await load();
    mod.__setSpawnForTests(() => makeFakeChild());
    expect(mod.spawnReplacement()).toBe(true);
    expect(mod.spawnReplacement()).toBe(false);
    expect(unrefSpy).toHaveBeenCalledTimes(1);
  });

  it('spawnReplacement swallows spawn errors and returns false', async () => {
    const mod = await load();
    mod.__setSpawnForTests(() => {
      throw new Error('EACCES: permission denied');
    });
    // The module logs the failure via pino logger.error (visible in test
    // output as a level-50 JSON line); the observable contract here is
    // "returns false, never throws, and the re-entrancy guard resets so
    // a later signal can retry".
    expect(() => mod.spawnReplacement()).not.toThrow();
    expect(mod.spawnReplacement()).toBe(false);
    // Guard must be reset so a later signal can retry.
    mod.__setSpawnForTests(() => makeFakeChild());
    expect(mod.spawnReplacement()).toBe(true);
    expect(unrefSpy).toHaveBeenCalledTimes(1);
  });

  it('clearSelfRestartFlag removes the global flag', async () => {
    const mod = await load();
    (globalThis as Record<string, unknown>).__GHC_SELF_RESTART__ = '1';
    mod.clearSelfRestartFlag();
    expect(mod.isSelfRestartRequested()).toBe(false);
  });
});
