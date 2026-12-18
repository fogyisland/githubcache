import { Octokit } from '@octokit/rest';
import type { GithubToken } from '@prisma/client';
import { logger } from '@/lib/logger';
import { env } from '@/lib/config/env';
import {
  disableTokenById,
  listAllTokens,
  updateTokenQuota,
} from '@/lib/db/github-tokens';

interface PoolEntry {
  id: bigint;
  label: string;
  raw: string; // plaintext token — memory only, never logged, never persisted
  octokit: Octokit;
  requestsUsed: number;
  requestsLimit: number;
  resetAt: Date | null;
  lastUsedAt: Date | null;
  dirty: boolean;
}

// M32.7 — pin pool state on globalThis so it survives Next.js dev mode
// HMR and the webpack split-chunks that give different route workers
// their own module instances of this file. Production is unaffected
// (single process), but tests benefit too: state survives
// `vi.resetModules()`, so the test file's `beforeEach` clears the slot
// explicitly.
//
// Strategy: Maps are reference types — `const pool = poolGlobal().pool`
// aliases the same Map object across every module instance, so mutations
// (`pool.set(...)`, `pool.delete(...)`) are visible to every other
// instance. Primitives (numbers, the setInterval handle, the shuttingDown
// flag) must go through getter/setter helpers, because a `let` would
// create a local copy that is NOT shared across module instances.

const GHC_POOL_KEY = '__ghcPool' as const;

interface GhcPoolGlobal {
  pool: Map<bigint, PoolEntry>;
  persistCounter: number;
  lastPersistAt: number;
  persistTimer: ReturnType<typeof setInterval> | null;
  persistInFlight: Promise<void> | null;
  consecutive429s: number;
  consecutive429ByToken: Map<bigint, number>;
  shuttingDown: boolean;
}

function poolGlobal(): GhcPoolGlobal {
  const gt = globalThis as unknown as Record<string, GhcPoolGlobal | undefined>;
  if (gt[GHC_POOL_KEY] === undefined) {
    gt[GHC_POOL_KEY] = {
      pool: new Map(),
      persistCounter: 0,
      lastPersistAt: Date.now(),
      persistTimer: null,
      persistInFlight: null,
      consecutive429s: 0,
      consecutive429ByToken: new Map(),
      shuttingDown: false,
    };
  }
  return gt[GHC_POOL_KEY]!;
}

// Map aliases — every module instance points at the same object.
const pool: Map<bigint, PoolEntry> = poolGlobal().pool;
// M14.4 — per-token consecutive-429 counter for auto-disable. Reset on a
// successful call for that token. When a counter reaches
// env.TOKEN_AUTO_DISABLE_THRESHOLD the token is auto-disabled and dropped
// from the pool. In-memory only — process restart resets counters.
const consecutive429ByToken: Map<bigint, number> =
  poolGlobal().consecutive429ByToken;

// Primitive getters/setters — every read/write goes through poolGlobal()
// so all module instances see the same value.
function getPersistCounter(): number {
  return poolGlobal().persistCounter;
}
function setPersistCounter(v: number): void {
  poolGlobal().persistCounter = v;
}
function bumpPersistCounter(): number {
  const s = poolGlobal();
  s.persistCounter += 1;
  return s.persistCounter;
}

function getLastPersistAt(): number {
  return poolGlobal().lastPersistAt;
}
function setLastPersistAt(v: number): void {
  poolGlobal().lastPersistAt = v;
}

function getPersistTimer(): ReturnType<typeof setInterval> | null {
  return poolGlobal().persistTimer;
}
function setPersistTimer(t: ReturnType<typeof setInterval> | null): void {
  poolGlobal().persistTimer = t;
}

function setConsecutive429s(v: number): void {
  poolGlobal().consecutive429s = v;
}
function bumpConsecutive429s(): number {
  const s = poolGlobal();
  s.consecutive429s += 1;
  return s.consecutive429s;
}

function setShuttingDown(v: boolean): void {
  poolGlobal().shuttingDown = v;
}

const FLUSH_INTERVAL_CALLS = 25;
const FLUSH_INTERVAL_MS = 60_000;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_CAP_MS = 60_000;

export interface PooledToken {
  id: bigint;
  octokit: Octokit;
}

export async function initPool(): Promise<void> {
  setShuttingDown(false);
  const dbRows = (await listAllTokens({ skip: 0, take: 1000 })).rows;
  pool.clear();

  for (const row of dbRows) {
    if (row.token === null) {
      logger.warn(
        { id: row.id.toString(), label: row.label },
        'github token row has NULL token — skipping (re-add via admin UI)',
      );
      continue;
    }
    if (row.status === 'disabled') continue;
    pool.set(row.id, {
      id: row.id,
      label: row.label,
      raw: row.token,
      octokit: new Octokit({ auth: row.token }),
      requestsUsed: row.requestsUsed,
      requestsLimit: row.requestsLimit,
      resetAt: row.resetAt,
      lastUsedAt: row.lastUsedAt,
      dirty: false,
    });
  }

  if (getPersistTimer()) clearInterval(getPersistTimer()!);
  setPersistTimer(
    setInterval(() => {
      if (Date.now() - getLastPersistAt() >= FLUSH_INTERVAL_MS) {
        void persistQuota().catch((e) => logger.error({ err: e }, 'periodic persist failed'));
      }
    }, FLUSH_INTERVAL_MS),
  );

  logger.info({ poolSize: pool.size }, 'pool initialized');
}

export function pickToken(): PooledToken | null {
  if (pool.size === 0) return null;
  const now = Date.now();
  const candidates: PoolEntry[] = [];
  for (const entry of pool.values()) {
    if (isExhausted(entry, now)) continue;
    candidates.push(entry);
  }
  if (candidates.length === 0) return null;
  // Sort by requestsUsed ascending — most remaining quota first
  candidates.sort((a, b) => a.requestsUsed - b.requestsUsed);
  const picked = candidates[0]!; // safe: length checked above
  return { id: picked.id, octokit: picked.octokit };
}

function isExhausted(entry: PoolEntry, now: number): boolean {
  // A token is exhausted if we've used our full quota AND the reset window hasn't passed.
  if (entry.resetAt !== null && now < entry.resetAt.getTime()) {
    return entry.requestsUsed >= entry.requestsLimit;
  }
  return false; // no reset window set, or reset has passed — treat as fresh
}

export async function recordUsage(
  tokenId: bigint,
  remaining: number,
  resetAtUnix: number,
): Promise<void> {
  const entry = pool.get(tokenId);
  if (!entry) return; // unknown token (race with shutdown) — ignore
  entry.requestsUsed = Math.max(0, entry.requestsLimit - remaining);
  entry.resetAt = new Date(resetAtUnix * 1000);
  entry.lastUsedAt = new Date();
  entry.dirty = true;
  bumpPersistCounter();
  // Distinguish 429 from success by `remaining === 0`. A resetAt in the
  // future is the actual 429 signal — a past resetAt with remaining=0 is
  // just "fully used and ready to reset", not an over-limit hit.
  const resetAtMs = resetAtUnix * 1000;
  const isOverLimit = remaining === 0 && resetAtMs > Date.now();
  if (isOverLimit) {
    bumpConsecutive429s(); // global backoff counter (used by getBackoff)
    const threshold = env.TOKEN_AUTO_DISABLE_THRESHOLD;
    if (threshold > 0) {
      const next = (consecutive429ByToken.get(tokenId) ?? 0) + 1;
      consecutive429ByToken.set(tokenId, next);
      if (next >= threshold) {
        await autoDisableToken(tokenId, entry.label, next);
      }
    }
  } else {
    setConsecutive429s(0); // global backoff counter — reset on any success
    consecutive429ByToken.delete(tokenId); // per-token counter — reset on this token's success
  }
  if (getPersistCounter() >= FLUSH_INTERVAL_CALLS) {
    await persistQuota();
  }
}

/**
 * M14.4 — auto-disable a token after TOKEN_AUTO_DISABLE_THRESHOLD
 * consecutive 429s. Drops it from the in-memory pool, marks the DB row
 * disabled, and writes an audit log entry.
 */
async function autoDisableToken(
  tokenId: bigint,
  label: string,
  consecutiveCount: number,
): Promise<void> {
  pool.delete(tokenId);
  consecutive429ByToken.delete(tokenId);
  try {
    await disableTokenById(tokenId, 'auto-rotation');
    logger.warn(
      { tokenId: tokenId.toString(), label, consecutiveCount, threshold: env.TOKEN_AUTO_DISABLE_THRESHOLD },
      'auto-disabled github token after consecutive 429s',
    );
  } catch (e) {
    logger.error({ err: e, tokenId: tokenId.toString() }, 'auto-disable failed; token dropped from pool anyway');
  }
}

/**
 * A token that GitHub rejected with 401 (expired / revoked / bad credentials)
 * can never succeed again. Drop it from the pool immediately and disable the
 * DB row so it is not reloaded by the pool watcher. Retrying with it would
 * only burn attempts.
 */
export async function markTokenInvalid(tokenId: bigint, reason: string): Promise<void> {
  const entry = pool.get(tokenId);
  const label = entry?.label ?? '';
  pool.delete(tokenId);
  consecutive429ByToken.delete(tokenId);
  logger.warn(
    { tokenId: tokenId.toString(), label, reason },
    'github token invalid (401); removed from pool and disabled',
  );
  try {
    await disableTokenById(tokenId, 'invalid-credentials');
  } catch (e) {
    logger.error(
      { err: e, tokenId: tokenId.toString() },
      'disable invalid token failed; token dropped from pool anyway',
    );
  }
}

/**
 * Earliest moment a call to GitHub can succeed again, or null when a token
 * is usable right now OR the pool has no tokens at all (nothing to wait for
 * except an operator adding one).
 */
export function nextAvailableAt(): Date | null {
  const s = poolStatus();
  if (s.active > 0) return null;
  return s.earliestReset;
}

export function persistQuota(): Promise<void> {
  const g = poolGlobal();
  if (g.persistInFlight) return g.persistInFlight;

  g.persistInFlight = (async () => {
    const dirty: PoolEntry[] = [];
    for (const entry of pool.values()) {
      if (entry.dirty) dirty.push(entry);
    }
    if (dirty.length === 0) {
      setPersistCounter(0);
      setLastPersistAt(Date.now());
      return;
    }
    for (const entry of dirty) {
      try {
        await updateTokenQuota(entry.id, {
          requestsUsed: entry.requestsUsed,
          resetAt: entry.resetAt,
          lastUsedAt: entry.lastUsedAt,
        });
        entry.dirty = false;
      } catch (e) {
        logger.error({ err: e, tokenId: entry.id.toString() }, 'persist quota failed for token');
        // Leave dirty=true so next persist retries
      }
    }
    setPersistCounter(0);
    setLastPersistAt(Date.now());
  })().finally(() => {
    g.persistInFlight = null;
  });

  return g.persistInFlight;
}

export function getBackoff(): number {
  // Exponential: 1s, 2s, 4s, 8s, ..., capped at 60s. Resets on success via recordUsage.
  const next = bumpConsecutive429s();
  const ms = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** (next - 1));
  return ms;
}

export async function shutdownPool(): Promise<void> {
  setShuttingDown(true);
  if (getPersistTimer()) {
    clearInterval(getPersistTimer()!);
    setPersistTimer(null);
  }
  await persistQuota(); // final flush
}

export function poolSize(): number {
  return pool.size;
}

/**
 * M36 — Iteration helper for background watchers.
 * Iterates the in-memory pool without exposing the Map itself
 * (so external callers can't mutate it directly).
 */
export function forEachPoolEntry(
  cb: (entry: PoolEntry) => void,
): void {
  for (const entry of pool.values()) cb(entry);
}

export interface PoolStatus {
  /** Entries that are not exhausted right now (safe to call GitHub). */
  active: number;
  /** Entries that have hit the GitHub rate-limit window (resetAt > now && requestsUsed >= requestsLimit). */
  exhausted: number;
  /** Soonest resetAt across all exhausted entries; null when no exhausted entries exist. */
  earliestReset: Date | null;
}

/**
 * Snapshot of pool state used by the scheduler to decide whether to claim jobs.
 *
 * Distinct from `poolSize()` (which only counts total entries) and
 * `pickToken()` (which returns one Octokit). The scheduler needs aggregate
 * counts to decide "should I bother running a tick right now" without
 * touching the DB.
 *
 * M22 — the auto-pause-on-exhaustion feature (vs. ticking blindly) is the
 * reason this exists; without it the tick logs 1 line/sec forever when all
 * tokens are rate-limited.
 */
export function poolStatus(): PoolStatus {
  const now = Date.now();
  let active = 0;
  let exhausted = 0;
  let earliestResetMs: number | null = null;
  for (const entry of pool.values()) {
    const isExhausted =
      entry.resetAt !== null &&
      entry.resetAt.getTime() > now &&
      entry.requestsUsed >= entry.requestsLimit;
    if (isExhausted) {
      exhausted += 1;
      const ms = entry.resetAt!.getTime();
      if (earliestResetMs === null || ms < earliestResetMs) earliestResetMs = ms;
    } else {
      active += 1;
    }
  }
  return {
    active,
    exhausted,
    earliestReset: earliestResetMs === null ? null : new Date(earliestResetMs),
  };
}

/**
 * O(1) lookup — true when the in-memory pool contains an entry for this DB id.
 * Used by admin UI to display the "in pool" / "not in pool" chip.
 */
export function poolHasId(id: bigint): boolean {
  return pool.has(id);
}

/**
 * Adds a token to the in-memory pool from a DB row. Called by:
 *   - initPool() at boot for every non-null active row
 *   - POST /api/admin/github-tokens after inserting a new row
 *   - PATCH /api/admin/github-tokens/[id] when re-enabling a disabled row
 *
 * `token === null` rows are silently skipped (legacy M4 rows — operator
 * must re-add via the admin UI). Non-active rows are removed from the
 * pool if present.
 */
function wakeSchedulerIfNeeded(): void {
  if (pool.size === 0 || process.env['NODE_ENV'] === 'test') return;
  void import('@/lib/scheduler/tick')
    .then((m) => m.notifyTokensAvailable())
    .catch(() => undefined);
}

export function addTokenToPool(row: GithubToken): void {
  if (row.token === null) return;
  if (row.status !== 'active') {
    pool.delete(row.id);
    return;
  }
  pool.set(row.id, {
    id: row.id,
    label: row.label,
    raw: row.token,
    octokit: new Octokit({ auth: row.token }),
    requestsUsed: row.requestsUsed,
    requestsLimit: row.requestsLimit,
    resetAt: row.resetAt,
    lastUsedAt: row.lastUsedAt,
    dirty: false,
  });
  logger.info({ id: row.id.toString(), label: row.label }, 'token added to pool');
  wakeSchedulerIfNeeded();
}

/**
 * Removes a token from the in-memory pool. Called by:
 *   - DELETE /api/admin/github-tokens/[id] after the DB row is gone
 *   - PATCH /api/admin/github-tokens/[id] when disabling a row
 *   - autoDisableToken (M14.4) when 429 threshold trips
 *
 * No-op if the token isn't currently in the pool.
 */
export function removeTokenFromPool(id: bigint): void {
  if (pool.delete(id)) {
    logger.info({ tokenId: id.toString() }, 'token removed from pool');
  }
}

/**
 * M36 — In-place quota writer for the health check.
 *
 * Updates the pool entry's quota state from a freshly-fetched
 * /rate_limit response. Unlike recordUsage(), it does NOT trigger
 * 429 auto-disable logic: a legitimate "remaining=0, reset in
 * future" means the token has hit its hourly quota, not that it's
 * being rate-limited by GitHub for abuse. Auto-disable should only
 * fire when an actual API CALL returns 429, which is what
 * recordUsage() observes.
 *
 * Marks the entry dirty so the periodic persistQuota() picks it up.
 * No-op if the token isn't in the pool.
 */
export async function setTokenQuota(
  tokenId: bigint,
  remaining: number,
  resetAtUnix: number,
): Promise<void> {
  const entry = pool.get(tokenId);
  if (!entry) return;
  entry.requestsUsed = Math.max(0, entry.requestsLimit - remaining);
  entry.resetAt = new Date(resetAtUnix * 1000);
  entry.lastUsedAt = new Date();
  entry.dirty = true;
  bumpPersistCounter();
}

/**
 * Hot-reload the pool from the live DB state. Called by:
 *   - POST/PATCH/DELETE /api/admin/github-tokens (immediate reload after
 *     any DB mutation so the operator sees the change without a restart)
 *   - pool-watcher background poll (catches DB-direct inserts that
 *     bypass the API)
 *
 * Semantics:
 *   - For each row whose id is already in the pool with the SAME raw
 *     token: preserve the in-memory quota (requestsUsed, resetAt,
 *     lastUsedAt). This avoids resetting counters to the DB row's
 *     possibly-stale value and avoids reissuing Octokit clients for
 *     unchanged tokens.
 *   - For each row whose id is already in the pool but the raw token
 *     has CHANGED (operator rotation, same id, new plaintext): reset
 *     the quota to the row's DB value and reissue the Octokit.
 *   - For each row NOT in the pool: insert as a fresh entry.
 *   - For each pool entry whose id no longer exists in the DB or whose
 *     status is 'disabled' or token is NULL: drop it.
 *
 * Concurrent-safety: idempotent. Calling reloadPool twice with no DB
 * changes between calls is a no-op the second time (no Octokit churn,
 * no quota reset).
 */
export async function reloadPool(): Promise<void> {
  const dbRows = (await listAllTokens({ skip: 0, take: 1000 })).rows;
  const incomingIds = new Set<bigint>();

  for (const row of dbRows) {
    if (row.token === null) continue;
    if (row.status === 'disabled') continue;
    incomingIds.add(row.id);

    const existing = pool.get(row.id);
    if (existing && existing.raw === row.token) {
      // Same token — preserve in-memory quota (requestsUsed / resetAt /
      // lastUsedAt may be ahead of the DB value due to the persist
      // interval). The dirty flag stays untouched so the next flush
      // still writes the latest state.
      continue;
    }
    // New row, OR same row id with a different plaintext token (rotation).
    // Either way: install a fresh entry with the row's DB state.
    pool.set(row.id, {
      id: row.id,
      label: row.label,
      raw: row.token,
      octokit: new Octokit({ auth: row.token }),
      requestsUsed: row.requestsUsed,
      requestsLimit: row.requestsLimit,
      resetAt: row.resetAt,
      lastUsedAt: row.lastUsedAt,
      dirty: false,
    });
    consecutive429ByToken.delete(row.id); // fresh quota — reset per-token 429 counter
    if (existing) {
      logger.info({ id: row.id.toString(), label: row.label }, 'token rotated — quota reset');
    } else {
      logger.info({ id: row.id.toString(), label: row.label }, 'token added via reload');
    }
  }

  // Drop pool entries whose DB row is gone or no longer eligible.
  for (const id of Array.from(pool.keys())) {
    if (incomingIds.has(id)) continue;
    pool.delete(id);
    consecutive429ByToken.delete(id);
    logger.info({ tokenId: id.toString() }, 'token dropped via reload');
  }
  wakeSchedulerIfNeeded();
}