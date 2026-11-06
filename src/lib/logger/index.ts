import { pino } from 'pino';
import pinoNs from 'pino';
import { Writable } from 'node:stream';

// Read directly from process.env (NOT via the @/lib/config/env Proxy) so
// logger module-load doesn't trigger env validation. The wizard needs to
// import logger on /init/* before .env exists; accessing env.DATABASE_URL
// at module top would throw ZodError and break setup.
//
// Defaults match env.ts's schema defaults. If you add a new logger knob,
// mirror it in env.ts and keep these defaults in sync.
const level = process.env.LOG_LEVEL ?? 'info';
const isDev = (process.env.NODE_ENV ?? 'development') === 'development';
// LOG_PRETTY=false forces raw JSON output even in dev — the pino-pretty
// worker thread crashes under Next.js dev HMR (worker chunk gets evicted
// from .next/server/vendor-chunks but the worker handle is still alive).
// Operators set this in .env to silence the noise; see the project
// memory file `project_dev_pino_pretty_worker_quirk.md`.
const prettyEnv = process.env.LOG_PRETTY;
const usePretty = prettyEnv === undefined ? isDev : prettyEnv !== 'false';

// ─── M39 — optional HTTP log relay ─────────────────────────────────────
// Explicit switch: LOG_RELAY_ENABLED=true turns the relay ON. When on,
// every log line is ALSO POSTed to LOG_RELAY_URL as a newline-delimited
// JSON batch (pino NDJSON, one JSON object per line). Default is OFF —
// a URL alone does nothing, so a stale URL in .env never leaks logs.
// Designed for a simple collector endpoint (self-hosted HTTP syslog,
// n8n/钉钉/Telegram gateway, another Node process writing to a file).
// Delivery is fire-and-forget: relay failures never block or crash the
// app — they back off 30s and are reported once per backoff window on
// the local stream only (no recursion into the relay itself).
//
// Config (all optional, .env):
//   LOG_RELAY_ENABLED           — "true" = relay on; anything else = off (default)
//   LOG_RELAY_URL               — POST target (required when enabled)
//   LOG_RELAY_LEVEL             — min level to relay (default = LOG_LEVEL)
//   LOG_RELAY_BATCH_SIZE        — lines per POST, default 25
//   LOG_RELAY_FLUSH_INTERVAL_MS — max delay before a partial batch flushes, default 2000
//   LOG_RELAY_SHARED_SECRET     — if set, sent as X-GHC-Relay-Secret header
//                                 so the collector can authenticate the source

const RELAY_ENABLED = (process.env.LOG_RELAY_ENABLED ?? '').toLowerCase() === 'true';
const RELAY_URL = process.env.LOG_RELAY_URL;
const RELAY_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const;
type RelayLevel = (typeof RELAY_LEVELS)[number];

const RELAY_BACKOFF_MS = 30_000;

function buildRelayStream(): Writable | null {
  // M39 — explicit double opt-in: the switch must be "true" AND a URL
  // must be present. Editing just one of them can't silently start or
  // stop forwarding.
  if (!RELAY_ENABLED || !RELAY_URL) return null;
  const batchSize = Math.max(1, Number(process.env.LOG_RELAY_BATCH_SIZE ?? 25) || 25);
  const flushMs = Math.max(
    100,
    Number(process.env.LOG_RELAY_FLUSH_INTERVAL_MS ?? 2_000) || 2_000,
  );
  const secret = process.env.LOG_RELAY_SHARED_SECRET;

  let batch: string[] = [];
  let timer: NodeJS.Timeout | null = null;
  let coolingUntil = 0;

  const flush = async (): Promise<void> => {
    timer = null;
    const lines = batch;
    batch = [];
    if (lines.length === 0) return;
    if (Date.now() < coolingUntil) {
      // Backoff window — drop the batch rather than queue unbounded.
      return;
    }
    try {
      const res = await fetch(RELAY_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-ndjson',
          ...(secret !== undefined ? { 'x-ghc-relay-secret': secret } : {}),
        },
        body: lines.join('\n'),
      });
      if (!res.ok) throw new Error(`relay responded ${res.status}`);
    } catch (e) {
      // Never let relay trouble echo back into logging (recursion) —
      // write directly to stdout once per backoff window.
      coolingUntil = Date.now() + RELAY_BACKOFF_MS;
      const msg = JSON.stringify({
        level: 50,
        msg: 'log relay failed — backing off 30s',
        err: (e as Error).message,
      });
      process.stdout.write(msg + '\n');
    }
  };

  return new Writable({
    write(chunk: Buffer, _enc: string, cb: (err?: Error | null) => void): void {
      const line = chunk.toString().trim();
      if (line.length > 0) batch.push(line);
      if (batch.length >= batchSize) {
        void flush();
      } else if (!timer) {
        timer = setTimeout(() => {
          void flush();
        }, flushMs);
        timer.unref?.();
      }
      cb();
    },
    final(cb: (err?: Error | null) => void): void {
      void flush();
      cb();
    },
  });
}

function minRelayLevel(): RelayLevel {
  const raw = (process.env.LOG_RELAY_LEVEL ?? process.env.LOG_LEVEL ?? 'info') as RelayLevel;
  return RELAY_LEVELS.includes(raw) ? raw : 'info';
}

function buildLogger(): pinoNs.Logger {
  const relay = buildRelayStream();
  if (!relay) return pino({ level });
  // Multistream: default stream (pretty worker or raw stdout) + relay.
  const defaultStream: pinoNs.DestinationStream = usePretty
    ? (pinoNs.transport({
        target: 'pino-pretty',
        options: { colorize: true, translateTime: 'SYS:HH:MM:ss.l' },
      }) as unknown as pinoNs.DestinationStream)
    : process.stdout;
  return pino(
    { level },
    pinoNs.multistream([
      { stream: defaultStream, level },
      { stream: relay, level: minRelayLevel() },
    ]),
  );
}

export const logger = buildLogger();
