import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { prisma } from '@/lib/db/client';
import { pruneRequestLog } from './prune-request-log';

describe('pruneRequestLog (M35)', () => {
  beforeEach(async () => {
    await prisma.requestLog.deleteMany({});
  });

  afterEach(async () => {
    await prisma.requestLog.deleteMany({});
  });

  it('deletes error rows older than retention window, keeps recent error rows', async () => {
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000);
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60_000);

    await prisma.requestLog.createMany({
      data: [
        { endpoint: 'r', cacheHit: false, durationMs: 0, statusCode: 500, createdAt: eightDaysAgo, errorKind: 'prisma_write', lastError: 'old error' },
        { endpoint: 'r', cacheHit: false, durationMs: 0, statusCode: 500, createdAt: threeDaysAgo, errorKind: 'prisma_write', lastError: 'recent error' },
      ],
    });

    const result = await pruneRequestLog(7);
    expect(result.deletedCount).toBe(1);

    const remaining = await prisma.requestLog.findMany({});
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.lastError).toBe('recent error');
  });

  it('does NOT delete success rows (error_kind IS NULL) regardless of age', async () => {
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000);
    await prisma.requestLog.create({
      data: { endpoint: 'r', cacheHit: true, durationMs: 0, statusCode: 200, createdAt: eightDaysAgo },
    });

    const result = await pruneRequestLog(7);
    expect(result.deletedCount).toBe(0);

    const remaining = await prisma.requestLog.findMany({});
    expect(remaining).toHaveLength(1);
  });

  it('handles empty table gracefully', async () => {
    const result = await pruneRequestLog(7);
    expect(result.deletedCount).toBe(0);
  });
});