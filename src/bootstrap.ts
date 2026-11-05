/**
 * M28.bug17 — pre-import env defaults for npm run start:server.
 *
 * ES module imports are hoisted to the top of the file — they execute
 * BEFORE any other top-level code. That means `process.env.NODE_ENV ??=
 * 'production'` written after `import next from 'next'` runs TOO LATE:
 * Next.js reads NODE_ENV at module-load time and ships
 * `react.development.js` to the browser if it sees 'development' (or
 * undefined → defaults to 'development'). The dev React bundle then
 * crashes on every admin page render with:
 *
 *   TypeError: Cannot read properties of undefined (reading 'startTime')
 *     at et.reportAllChanges
 *
 * Fix: this file sets the defaults FIRST, then dynamic-imports
 * src/server.ts and invokes `bootServer()` directly. We can't rely on
 * server.ts's `isMainModule` check because `process.argv[1]` still
 * points to bootstrap.ts when the dynamic import runs.
 *
 * Only loaded by `npm run start:server`. dev:server uses tsx directly
 * on server.ts, so dev mode is unaffected (dev mode wants NODE_ENV
 * undefined or 'development' anyway).
 */

export {};

import { DEFAULT_DEV_PORT } from './lib/config/dev-port';
// M32.7.4 — last-line-of-defense against NODE_ENV misconfiguration.
// See src/lib/bootstrap-node-env.ts for rationale. Runs BEFORE the
// dynamic import('./server.js') below because Next.js reads NODE_ENV
// at module-load time and ships react.development.js if it sees
// 'development'.
import { enforceProductionNodeEnv } from './lib/bootstrap-node-env.js';
// npm run start:5002 → tsx src/bootstrap.ts --port 5002. The helper
// lifts `--port <n>` / `-p <n>` / `--port=<n>` into process.env.PORT
// BEFORE zod reads it, so a non-default port from argv wins over
// .env / DEFAULT_DEV_PORT. Pure — see src/lib/bootstrap-argv-port.ts.
import { applyPortFromArgv } from './lib/bootstrap-argv-port.js';
// M35.diag — dotenv loads .env into process.env BEFORE any module reads
// env.X. Without this, env.ts falls back to schema defaults (TICK=60s,
// BATCH=10) regardless of what's in .env. The Next CLI does this
// implicitly when invoked as `next start`, but `tsx src/bootstrap.ts`
// bypasses Next's bootstrap, so we must do it here.
import 'dotenv/config';

const env = process.env as Record<string, string | undefined>;
applyPortFromArgv(process.argv, env);
enforceProductionNodeEnv(env);
if (!env.PORT) env.PORT = String(DEFAULT_DEV_PORT);

const { bootServer } = await import('./server.js');

const handle = await bootServer();
console.log('[bootstrap] server up on port', env.PORT);

// M39 — self-restart support. When the admin restart button is pressed,
// the route sets __GHC_SELF_RESTART__ before signalling SIGTERM; here we
// spawn an identical replacement BEFORE shutting down, then exit. Plain
// manager-initiated stops never set the flag and exit normally.
const { isSelfRestartRequested, spawnReplacement } = await import(
  './lib/self-restart.js'
);

const shutdown = async (signal: string): Promise<void> => {
  console.log('[bootstrap] received', signal);
  const isSelfRestart = isSelfRestartRequested();
  if (isSelfRestart) {
    console.log('[bootstrap] self-restart requested — spawning replacement before exit');
    spawnReplacement();
  }
  try {
    await handle.shutdown();
  } catch (e) {
    console.error('[bootstrap] shutdown error:', e);
  }
  process.exit(0);
};

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});