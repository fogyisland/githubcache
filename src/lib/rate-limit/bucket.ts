import {
  incrementBucket,
  windowStartFor,
  retryAfterSeconds,
} from '@/lib/db/rate-limit';
import { prisma } from '@/lib/db/client';

const ONE_HOUR_MS = 60 * 60 * 1000;

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSeconds: number;
}

/**
 * Durable sliding-window rate limit check. Atomic via MySQL upsert.
 * Returns whether the request is allowed and metadata for the 429 response.
 *
 * Spec §10.4 + Plan M8.1: replaces the in-memory `tokenBucket` which broke
 * under multi-process deployment.
 *
 * `windowMs` defaults to 60_000 (one minute). Pass a larger window for
 * hourly limits — the bucket table is window-agnostic, so the same row
 * is reused for the full window duration.
 */
export async function checkRateLimit(
  apiKeyId: bigint,
  limit: number,
  windowMs: number = 60_000,
): Promise<RateLimitResult> {
  const now = new Date();
  const windowStart = windowStartFor(now, windowMs);
  const count = await incrementBucket(apiKeyId, windowStart, windowMs);
  const allowed = count <= limit;
  return {
    allowed,
    count,
    limit,
    retryAfterSeconds: allowed ? 0 : retryAfterSeconds(now, windowStart, windowMs),
  };
}

/**
 * Convenience wrapper for the M26.x `/api/v1/repos/[owner]/[name]`
 * endpoint: per-API-key 50_000/hour. Reuses the same durable bucket as
 * the per-minute limit (just with a longer window).
 */
export function checkApiKeyHourlyLimit(
  apiKeyId: bigint,
  perHour: number,
): Promise<RateLimitResult> {
  return checkRateLimit(apiKeyId, perHour, ONE_HOUR_MS);
}

/**
 * Per-API-key UTC daily quota check backed by `request_log`
 * (`@@index([apiKeyId, createdAt])`). Counts non-429 requests since
 * 00:00:00 UTC today; denies once `count >= dailyQuota`.
 */
export async function checkDailyQuota(
  apiKeyId: bigint,
  dailyQuota: number,
): Promise<RateLimitResult> {
  const now = new Date();
  const startOfDayMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const nextDayMs = startOfDayMs + 24 * 60 * 60 * 1000;
  const count = await prisma.requestLog.count({
    where: {
      apiKeyId,
      statusCode: { not: 429 },
      createdAt: { gte: new Date(startOfDayMs) },
    },
  });
  const allowed = count < dailyQuota;
  return {
    allowed,
    count,
    limit: dailyQuota,
    retryAfterSeconds: allowed
      ? 0
      : Math.max(1, Math.ceil((nextDayMs - now.getTime()) / 1000)),
  };
}
