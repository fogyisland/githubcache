import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';

/**
 * M42 — wire Next's WebSocket upgrade handler into the custom server.
 *
 * `src/server.ts` runs Next behind its own `http.createServer(...)`. In dev
 * mode Next's client bundle opens a WebSocket to `/_next/webpack-hmr` for hot
 * reload. Without the upgrade handler that socket is never accepted, and the
 * client-side HMR module throws
 *
 *   Error: Module is not available (weak dependency)
 *     at next/dist/client/dev/hot-reloader/app/use-websocket.js
 *
 * during the client bootstrap — which aborts the whole client bundle, so
 * **React never hydrates**. Every client component stays inert: the login
 * form falls back to a native form POST (and never reaches the JSON API),
 * the theme / language / timezone switches do nothing, and the admin tables
 * lose their filters.
 *
 * Production is unaffected (there is no HMR client there), which is why this
 * only ever showed up under `npm run dev:server` — the documented local dev
 * entry point.
 */

export type UpgradeHandler = (
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) => void | Promise<void>;

export interface UpgradeHandlerProvider {
  getUpgradeHandler?(): UpgradeHandler | undefined;
}

/**
 * Attach Next's upgrade handler to `server`.
 *
 * Returns true when the handler was attached, false when the Next instance
 * does not expose one (older Next versions) — the caller can then log a
 * warning instead of silently running a dev server without hot reload.
 */
export function attachNextUpgradeHandler(
  server: Server,
  app: UpgradeHandlerProvider,
): boolean {
  const upgrade = app.getUpgradeHandler?.();
  if (typeof upgrade !== 'function') return false;
  server.on('upgrade', (req, socket, head) => {
    void upgrade(req, socket, head);
  });
  return true;
}
