import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

describe('clientIpFromHeaders', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, originalEnv);
  });

  it('ignores X-Forwarded-For and X-Real-IP when TRUST_PROXY is false', async () => {
    process.env.TRUST_PROXY = 'false';
    const { clientIpFromHeaders } = await import('@/lib/http/client-ip');
    const headers = new Headers({
      'x-forwarded-for': '203.0.113.10, 10.0.0.1',
      'x-real-ip': '203.0.113.20',
    });
    expect(clientIpFromHeaders(headers)).toBe('unknown');
  });

  it('returns first X-Forwarded-For IP (capped at 45 chars) when TRUST_PROXY is true', async () => {
    process.env.TRUST_PROXY = 'true';
    const { clientIpFromHeaders } = await import('@/lib/http/client-ip');
    const headers = new Headers({
      'x-forwarded-for': '203.0.113.10, 10.0.0.1',
      'x-real-ip': '203.0.113.20',
    });
    expect(clientIpFromHeaders(headers)).toBe('203.0.113.10');

    const longHeaders = new Headers({
      'x-forwarded-for': 'a'.repeat(80),
    });
    expect(clientIpFromHeaders(longHeaders)).toHaveLength(45);
  });
});
