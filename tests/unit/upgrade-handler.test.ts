import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { attachNextUpgradeHandler } from '@/lib/server/upgrade-handler';

/**
 * M42 — the custom server (`src/server.ts`) never wired Next's WebSocket
 * upgrade handler. In dev that left the HMR socket unaccepted, the client
 * bundle aborted with "Module is not available (weak dependency)" and
 * React never hydrated — every client component was inert (login form,
 * theme / language / timezone switches, admin table filters).
 */
describe('attachNextUpgradeHandler', () => {
  function fakeServer(): EventEmitter & { on: EventEmitter['on'] } {
    return new EventEmitter() as EventEmitter & { on: EventEmitter['on'] };
  }

  it('forwards upgrade events to the Next upgrade handler', () => {
    const server = fakeServer();
    const calls: Array<{ req: unknown; socket: unknown; head: unknown }> = [];

    const attached = attachNextUpgradeHandler(server as never, {
      getUpgradeHandler: () => (req, socket, head) => {
        calls.push({ req, socket, head });
      },
    });

    expect(attached).toBe(true);

    const req = { url: '/_next/webpack-hmr' };
    const socket = { fake: 'socket' };
    const head = Buffer.from('x');
    server.emit('upgrade', req, socket, head);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.req).toBe(req);
    expect(calls[0]?.socket).toBe(socket);
    expect(calls[0]?.head).toBe(head);
  });

  it('reports failure (instead of throwing) when Next exposes no handler', () => {
    const server = fakeServer();
    const attached = attachNextUpgradeHandler(server as never, {});
    expect(attached).toBe(false);
    // No listener is registered, so an upgrade event must not throw.
    expect(() => server.emit('upgrade', {}, {}, Buffer.alloc(0))).not.toThrow();
  });
});
