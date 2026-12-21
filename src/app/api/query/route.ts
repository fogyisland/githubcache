import { NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { createHash } from 'crypto';
import { parseNodes } from '@/lib/cache/parser';
import { lookupRepo, type QueryResult } from '@/lib/cache/lookup';
import { findApiKeyByHash } from '@/lib/db/api-keys';
import { touchApiKeyLastUsedAt } from '@/lib/api-keys/last-used-throttle';
import { recordRequest, classifyError, ERROR_KIND } from '@/lib/db/request-log';
import { checkRateLimit, checkDailyQuota } from '@/lib/rate-limit/bucket';
import { apiError } from '@/lib/api/errors';
import { clientIpFromHeaders } from '@/lib/http/client-ip';

export async function POST(req: Request): Promise<Response> {
  const start = Date.now();
  const ip = clientIpFromHeaders(req.headers);
  const logFailure = (
    statusCode: number,
    errorKind: string,
    lastError: string,
    apiKeyId?: bigint,
    repoRequested?: string,
  ): void => {
    void recordRequest({
      endpoint: '/api/query',
      ...(apiKeyId !== undefined ? { apiKeyId } : {}),
      ...(repoRequested !== undefined ? { repoRequested } : {}),
      cacheHit: false,
      durationMs: Date.now() - start,
      statusCode,
      errorKind,
      lastError,
      ...(ip !== 'unknown' ? { ip } : {}),
    }).catch((e: unknown) => logger.error({ err: e }, 'request log failed'));
  };

  // 1. Extract and validate X-API-Key
  const plain = req.headers.get('x-api-key');
  if (!plain) {
    logFailure(401, ERROR_KIND.UNAUTHORIZED, 'missing api key');
    return apiError('unauthorized', 'missing api key', {}, req);
  }
  const hash = createHash('sha256').update(plain).digest('hex');
  const apiKey = await findApiKeyByHash(hash);
  if (!apiKey || apiKey.status !== 'active') {
    logFailure(403, ERROR_KIND.FORBIDDEN, 'invalid api key', apiKey?.id);
    return apiError('forbidden', 'invalid api key', {}, req);
  }

  // 2. Rate limit per key (durable bucket, M8.1; was in-memory tokenBucket pre-M8)
  const rl = await checkRateLimit(apiKey.id, apiKey.rateLimitPerMin);
  if (!rl.allowed) {
    logFailure(429, ERROR_KIND.RATE_LIMITED_API_KEY, 'rate limit exceeded', apiKey.id);
    return apiError(
      'rate_limited',
      'rate limit exceeded',
      {
        details: { retryAfter: rl.retryAfterSeconds },
        headers: {
          'Retry-After': String(rl.retryAfterSeconds),
          'X-RateLimit-Limit': String(rl.limit),
          'X-RateLimit-Remaining': String(Math.max(0, rl.limit - rl.count)),
        },
      },
      req,
    );
  }

  // 2b. Daily quota check per key
  const dq = await checkDailyQuota(apiKey.id, apiKey.dailyQuota);
  if (!dq.allowed) {
    logFailure(429, ERROR_KIND.RATE_LIMITED_DAILY, 'daily quota exceeded', apiKey.id);
    return apiError(
      'rate_limited',
      'daily quota exceeded',
      {
        details: { retryAfter: dq.retryAfterSeconds },
        headers: {
          'Retry-After': String(dq.retryAfterSeconds),
          'X-RateLimit-Limit': String(dq.limit),
          'X-RateLimit-Remaining': '0',
        },
      },
      req,
    );
  }

  // 3. Fire-and-forget lastUsedAt update — throttled to 1 write/min/key (M39 perf).
  touchApiKeyLastUsedAt(apiKey.id);

  // 4. Parse body
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    logFailure(400, ERROR_KIND.BAD_REQUEST, 'malformed json', apiKey.id);
    return apiError('bad_request', 'malformed json', {}, req);
  }
  const parsed = parseNodes(body);
  if (!parsed.ok) {
    logFailure(400, ERROR_KIND.BAD_REQUEST, parsed.error, apiKey.id);
    return apiError('bad_request', parsed.error, {}, req);
  }

  // 5. Existing route logic — delegated to lookupRepo (M9.3 extraction)
  const results = await Promise.all(
    parsed.nodes.map((n): Promise<QueryResult> => lookupRepo(n.owner, n.name)),
  );

  const summary = {
    hit: results.filter((r) => r.fetch_status === 'ok' && r.found).length,
    pending: results.filter((r) => r.fetch_status === 'pending').length,
    not_found: results.filter((r) => r.fetch_status === 'not_found').length,
    error: results.filter((r) => r.fetch_status === 'error').length,
    stale: results.filter((r) => 'stale' in r && r.stale === true).length,
  };
  const response = NextResponse.json({ results, summary });

  // 6. Fire-and-forget request log — one row per /api/query invocation.
  // For multi-node batches, repoRequested captures only the first node's
  // original input.
  const firstNode = parsed.nodes[0];
  void recordRequest({
    apiKeyId: apiKey.id,
    endpoint: '/api/query',
    ...(firstNode !== undefined ? { repoRequested: firstNode.original } : {}),
    cacheHit: summary.hit > 0 && summary.pending === 0 && summary.error === 0,
    durationMs: Date.now() - start,
    statusCode: 200,
    ...(summary.error > 0 && firstNode !== undefined
      ? {
          errorKind: classifyError(null, 503),
          lastError: 'query lookup error',
        }
      : {}),
    ...(ip !== 'unknown' ? { ip } : {}),
  }).catch((e: unknown) => logger.error({ err: e }, 'request log failed'));

  return response;
}
