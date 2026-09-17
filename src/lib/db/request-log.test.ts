import { describe, it, expect } from 'vitest';
import { classifyError, ERROR_KIND } from './request-log';

describe('classifyError', () => {
  it('maps 404 to GITHUB_NOT_FOUND', () => {
    expect(classifyError(new Error('whatever'), 404)).toBe(ERROR_KIND.GITHUB_NOT_FOUND);
  });

  it('maps 403 to GITHUB_FORBIDDEN', () => {
    expect(classifyError(new Error('forbidden'), 403)).toBe(ERROR_KIND.GITHUB_FORBIDDEN);
  });

  it('maps 429 to GITHUB_RATE_LIMITED', () => {
    expect(classifyError(new Error('rate limited'), 429)).toBe(ERROR_KIND.GITHUB_RATE_LIMITED);
  });

  it('maps 5xx to GITHUB_SERVER_ERROR', () => {
    expect(classifyError(new Error('boom'), 500)).toBe(ERROR_KIND.GITHUB_SERVER_ERROR);
    expect(classifyError(new Error('boom'), 502)).toBe(ERROR_KIND.GITHUB_SERVER_ERROR);
    expect(classifyError(new Error('boom'), 503)).toBe(ERROR_KIND.GITHUB_SERVER_ERROR);
  });

  it('maps ETIMEDOUT / ECONNRESET / ENOTFOUND to GITHUB_TIMEOUT', () => {
    expect(classifyError(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }))).toBe(ERROR_KIND.GITHUB_TIMEOUT);
    expect(classifyError(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))).toBe(ERROR_KIND.GITHUB_TIMEOUT);
    expect(classifyError(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }))).toBe(ERROR_KIND.GITHUB_TIMEOUT);
  });

  it('maps Prisma P2002 (unique constraint) to PRISMA_UNIQUE', () => {
    const e = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    expect(classifyError(e)).toBe(ERROR_KIND.PRISMA_UNIQUE);
  });

  it('maps Prisma Transaction failed (P2034 or message-based) to PRISMA_WRITE', () => {
    const e = Object.assign(new Error('Transaction failed'), { code: 'P2034' });
    expect(classifyError(e)).toBe(ERROR_KIND.PRISMA_WRITE);
    expect(classifyError(new Error('Invalid prisma.repoBranch.createMany() invocation: Transaction failed because of a write conflict or a deadlock.'))).toBe(ERROR_KIND.PRISMA_WRITE);
  });

  it('maps Prisma "Data too long" to PRISMA_OVERFLOW', () => {
    expect(classifyError(new Error('Data too long for column \'name\' at row 1'))).toBe(ERROR_KIND.PRISMA_OVERFLOW);
  });

  it('maps 401 to TOKEN_INVALID', () => {
    expect(classifyError(new Error('bad token'), 401)).toBe(ERROR_KIND.TOKEN_INVALID);
  });

  it('falls back to UNKNOWN when no signal matches', () => {
    expect(classifyError(new Error('something else'))).toBe(ERROR_KIND.UNKNOWN);
    expect(classifyError(undefined, 418)).toBe(ERROR_KIND.UNKNOWN);
  });
});
