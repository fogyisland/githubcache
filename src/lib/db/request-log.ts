import { prisma } from '@/lib/db/client';
import { logger } from '@/lib/logger';
import type { RequestLog } from '@prisma/client';

/**
 * M35 — closed taxonomy of error categories for the
 * /admin/ingestion-report "failure causes" chart. Writers across the
 * stack pick one of these via classifyError(); readers GROUP BY it.
 *
 * Adding a new kind requires:
 *   1. Adding a value here
 *   2. Adding a classifyError() branch
 *   3. Adding a UI label in messages/{en,zh}.json under
 *      admin.ingestionReport.errorKinds.<value>
 */
export const ERROR_KIND = {
  GITHUB_NOT_FOUND:        'github_not_found',
  GITHUB_FORBIDDEN:        'github_forbidden',
  GITHUB_RATE_LIMITED:     'github_rate_limited',
  GITHUB_SERVER_ERROR:     'github_server_error',
  GITHUB_TIMEOUT:          'github_timeout',
  NO_TOKENS:               'no_tokens',
  TOKEN_INVALID:           'token_invalid',
  PRISMA_WRITE:            'prisma_write',
  PRISMA_UNIQUE:           'prisma_unique',
  PRISMA_OVERFLOW:         'prisma_overflow',
  RATE_LIMITED_API_KEY:    'rate_limited_api_key',
  RATE_LIMITED_DAILY:      'rate_limited_daily',
  RATE_LIMITED_IP:         'rate_limited_ip',
  UNAUTHORIZED:            'unauthorized',
  FORBIDDEN:               'forbidden',
  BAD_REQUEST:             'bad_request',
  UNKNOWN:                 'unknown',
} as const;

export type ErrorKind = (typeof ERROR_KIND)[keyof typeof ERROR_KIND];

/**
 * Map a thrown error + (optional) HTTP status code to an ERROR_KIND
 * value. Pure — no I/O. Callers (cache/write.ts, jobs/refresh-one.ts,
 * the API route) decide WHAT to do with the kind (record, log, alert);
 * this function decides WHICH kind.
 *
 * Order matters: more-specific checks (Prisma error codes, Node.js
 * error codes) come BEFORE the status-code fallback so a 500 from
 * Prisma maps to PRISMA_WRITE rather than GITHUB_SERVER_ERROR.
 */
export function classifyError(error: unknown, statusCode?: number): ErrorKind {
  if (error && typeof error === 'object') {
    const e = error as { code?: string; message?: string };

    // Node.js socket errors (no HTTP status associated)
    if (e.code === 'ETIMEDOUT' || e.code === 'ECONNRESET' || e.code === 'ENOTFOUND') {
      return ERROR_KIND.GITHUB_TIMEOUT;
    }

    // Prisma error codes — order matters; P2002 is most common
    if (e.code === 'P2002') return ERROR_KIND.PRISMA_UNIQUE;
    if (e.code === 'P2034') return ERROR_KIND.PRISMA_WRITE;
    // Older Prisma versions don't set code=P2034; match by message
    if (typeof e.message === 'string' && e.message.includes('Transaction failed')) {
      return ERROR_KIND.PRISMA_WRITE;
    }
    if (typeof e.message === 'string' && e.message.includes('Data too long')) {
      return ERROR_KIND.PRISMA_OVERFLOW;
    }
  }

  // HTTP status fallback (after Prisma so a Prisma 500 maps to PRISMA_WRITE)
  if (statusCode === 404) return ERROR_KIND.GITHUB_NOT_FOUND;
  if (statusCode === 403) return ERROR_KIND.GITHUB_FORBIDDEN;
  if (statusCode === 429) return ERROR_KIND.GITHUB_RATE_LIMITED;
  if (statusCode === 401) return ERROR_KIND.TOKEN_INVALID;
  if (statusCode === 400) return ERROR_KIND.BAD_REQUEST;
  if (statusCode !== undefined && statusCode >= 500 && statusCode < 600) {
    return ERROR_KIND.GITHUB_SERVER_ERROR;
  }

  return ERROR_KIND.UNKNOWN;
}

export interface RecordRequestArgs {
  apiKeyId?: bigint;
  endpoint: string;
  repoRequested?: string;
  cacheHit: boolean;
  durationMs: number;
  statusCode: number;
  ip?: string;
  errorKind?: string;   // NEW (M35)
  lastError?: string;   // NEW (M35)
}

export async function recordRequest(args: RecordRequestArgs): Promise<RequestLog> {
  // M39 perf — buffer instead of per-call INSERT. The returned RequestLog
  // is a synthetic stub (callers only fire-and-forget; none read it back).
  const st = state();
  st.rows.push({
    endpoint: args.endpoint,
    cacheHit: args.cacheHit,
    durationMs: args.durationMs,
    statusCode: args.statusCode,
    ...(args.apiKeyId !== undefined ? { apiKeyId: args.apiKeyId } : {}),
    ...(args.repoRequested !== undefined ? { repoRequested: args.repoRequested } : {}),
    ...(args.ip !== undefined ? { ip: args.ip } : {}),
    lastError: args.lastError ?? null,
    errorKind: args.errorKind ?? null,
  });
  if (st.rows.length >= FLUSH_SIZE) {
    void flushNow().catch(() => undefined); // logged inside flushNow
  } else if (!st.timer) {
    st.timer = setTimeout(() => {
      st.timer = null;
      void flushNow().catch(() => undefined);
    }, FLUSH_INTERVAL_MS);
    st.timer.unref?.(); // never keep the process alive for analytics
  }
  return {} as RequestLog;
}

// ─── M39 perf: batched write buffer ────────────────────────────────────
// recordRequest fires 1-6 times per API request; each was an individual
// INSERT. Buffer rows in memory and flush on N rows or T ms via one
// createMany. Fire-and-forget callers keep their contract: the promise
// resolves when the row is BUFFERED, not durably written — acceptable
// for analytics (a crash loses <2s of rows; the /admin/ingestion-report
// aggregations tolerate it).

const FLUSH_SIZE = 25;
const FLUSH_INTERVAL_MS = 2_000;

interface BufferedRow {
  endpoint: string;
  cacheHit: boolean;
  durationMs: number;
  statusCode: number;
  apiKeyId?: bigint;
  repoRequested?: string;
  ip?: string;
  lastError: string | null;
  errorKind: string | null;
}

// Pinned to globalThis (same pattern as __ghcPool, M32.7) so Next.js dev
// HMR / webpack split-chunks isolation doesn't fork the buffer across
// module instances.
interface BufferState {
  rows: BufferedRow[];
  timer: NodeJS.Timeout | null;
}
const globalState = globalThis as { __ghcRequestLogBuffer?: BufferState };
function state(): BufferState {
  if (!globalState.__ghcRequestLogBuffer) {
    globalState.__ghcRequestLogBuffer = { rows: [], timer: null };
  }
  return globalState.__ghcRequestLogBuffer;
}

async function flushNow(): Promise<void> {
  const st = state();
  if (st.timer) {
    clearTimeout(st.timer);
    st.timer = null;
  }
  const rows = st.rows;
  st.rows = [];
  if (rows.length === 0) return;
  try {
    await prisma.requestLog.createMany({
      data: rows.map((r) => ({
        endpoint: r.endpoint,
        cacheHit: r.cacheHit,
        durationMs: r.durationMs,
        statusCode: r.statusCode,
        ...(r.apiKeyId !== undefined ? { apiKeyId: r.apiKeyId } : {}),
        ...(r.repoRequested !== undefined ? { repoRequested: r.repoRequested } : {}),
        ...(r.ip !== undefined ? { ip: r.ip } : {}),
        lastError: r.lastError,
        errorKind: r.errorKind,
      })),
    });
  } catch (e) {
    // Analytics rows are best-effort — never crash the request path,
    // but never swallow silently either.
    logger.error(
      { err: (e as Error).message, dropped: rows.length },
      'request_log: batched flush failed — rows dropped',
    );
  }
}

/** Test hook — flush pending rows immediately and return the count written. */
export async function __flushRequestLogForTests(): Promise<number> {
  const before = state().rows.length;
  await flushNow();
  return before;
}

/** Test hook — reset buffer state (prevents cross-test timer leaks). */
export function __resetRequestLogBufferForTests(): void {
  const st = state();
  if (st.timer) clearTimeout(st.timer);
  globalState.__ghcRequestLogBuffer = { rows: [], timer: null };
}
