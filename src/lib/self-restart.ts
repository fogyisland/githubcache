import { spawn } from 'node:child_process';
import { logger } from '@/lib/logger';

/**
 * M39 — in-process self-restart ("spawn replacement before exit").
 *
 * Deployed context: the 宝塔 Node project manager's restart button stops
 * and starts the project, but its start step does not reliably re-launch
 * the process after our graceful exit (observed: "shutdown complete" in
 * the logs with no new boot). PM2 is not available on that host, so the
 * only code-side fix is for the dying process to launch its own
 * replacement BEFORE exiting.
 *
 * IMPORTANT — this must NOT run for ordinary SIGTERM (宝塔 stop, systemd
 * stop, Ctrl+C): a replacement spawned on a plain stop would defeat the
 * manager's ability to stop the app. The admin restart route therefore
 * sets globalThis.__GHC_SELF_RESTART__ = '1' right before signalling
 * itself, and the signal handlers in bootstrap.ts / server.ts check the
 * flag before calling spawnReplacement(). Manager-initiated stops never
 * set the flag, so they shut down cleanly as before.
 *
 * Process replay: the replacement is spawned with the SAME interpreter
 * (process.execPath), the SAME loader flags (process.execArgv — carries
 * `--import tsx` when started via `node --import tsx src/bootstrap.ts`),
 * the SAME script + args (process.argv.slice(1)) and the SAME cwd/env
 * (so dotenv finds .env and the port keeps coming from PORT/argv).
 *
 * stdio is 'inherit' so boot logs keep flowing to the same console/pm2
 * file the operator is already watching. detached + unref lets the child
 * outlive the parent once it exits.
 */

const SELF_RESTART_FLAG = '__GHC_SELF_RESTART__' as const;

/** True when the admin restart route requested a self-restart. */
export function isSelfRestartRequested(): boolean {
  const flag = (globalThis as Record<string, unknown>)[SELF_RESTART_FLAG];
  return flag === '1' || flag === 1;
}

/** Test hook — clears the request flag. */
export function clearSelfRestartFlag(): void {
  delete (globalThis as Record<string, unknown>)[SELF_RESTART_FLAG];
}

interface SpawnFunction {
  (command: string, args: readonly string[], options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    detached: boolean;
    stdio: 'inherit';
  }): { unref(): void; pid?: number };
}

const spawnRef = spawn as unknown as SpawnFunction;

let spawnOverride: SpawnFunction | null = null;

// Re-entrancy guard: signal handlers can fire more than once during a
// shutdown sequence; never spawn two replacements.
let hasSpawned = false;

/** Test hook — allows spawn to be mocked and the guard reset. */
export function __resetSelfRestartForTests(): void {
  hasSpawned = false;
}

/** Test hook — swap the spawn implementation. */
export function __setSpawnForTests(fn: SpawnFunction | null): void {
  spawnOverride = fn;
}

function doSpawn(
  command: string,
  args: readonly string[],
  options: Parameters<SpawnFunction>[2],
): { unref(): void; pid?: number } {
  if (spawnOverride) return spawnOverride(command, args, options);
  return spawnRef(command, args, options);
}

/**
 * Spawn a replacement process with identical interpreter/loader/args/env.
 * Returns true when a replacement was launched, false when skipped
 * (already spawned once, or spawn threw — logged, never throws).
 */
export function spawnReplacement(): boolean {
  if (hasSpawned) {
    logger.warn('self-restart: replacement already spawned — skipping');
    return false;
  }
  hasSpawned = true;
  const scriptArgs = [...process.execArgv, ...process.argv.slice(1)];
  try {
    const child = doSpawn(process.execPath, scriptArgs, {
      cwd: process.cwd(),
      env: process.env,
      detached: true,
      stdio: 'inherit',
    });
    child.unref();
    logger.info(
      { pid: child.pid, cmd: process.execPath, args: scriptArgs },
      'self-restart: replacement process spawned — old process will exit after shutdown',
    );
    return true;
  } catch (e) {
    // Spawn failed — do NOT block shutdown. The manager may still pick the
    // process up; the operator sees this error in the logs either way.
    hasSpawned = false;
    logger.error(
      { err: (e as Error).message, cmd: process.execPath, args: scriptArgs },
      'self-restart: failed to spawn replacement — falling back to plain exit',
    );
    return false;
  }
}
