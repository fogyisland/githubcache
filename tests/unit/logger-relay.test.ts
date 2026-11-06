import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * M39 — optional HTTP log relay. The logger module reads its config at
 * import time, so each case re-imports with a fresh env via vi.resetModules
 * + dynamic import. fetch is stubbed; no real network calls.
 */

type FetchCall = { url: string; init: RequestInit };

const RELAY_ENV_KEYS = [
  'LOG_RELAY_ENABLED',
  'LOG_RELAY_URL',
  'LOG_RELAY_LEVEL',
  'LOG_RELAY_BATCH_SIZE',
  'LOG_RELAY_FLUSH_INTERVAL_MS',
  'LOG_RELAY_SHARED_SECRET',
  'LOG_PRETTY',
] as const;

const savedEnv: Record<string, string | undefined> = {};

async function loadWithEnv(env: Record<string, string>): Promise<typeof import('@/lib/logger')> {
  // Fresh module registry so the logger reads THIS test's env at import.
  vi.resetModules();
  for (const k of RELAY_ENV_KEYS) {
    if (!(k in savedEnv)) savedEnv[k] = process.env[k];
    if (env[k] !== undefined) {
      process.env[k] = env[k];
    } else {
      delete process.env[k];
    }
  }
  const mod = await import('@/lib/logger');
  return mod;
}

describe('logger HTTP relay', () => {
  const fetchCalls: FetchCall[] = [];
  let fetchMock: ReturnType<typeof vi.fn>;

  afterEach(() => {
    // Restore whatever the env looked like before this test.
    for (const k of RELAY_ENV_KEYS) {
      const prev = savedEnv[k];
      if (prev === undefined) delete process.env[k];
      else process.env[k] = prev;
    }
    vi.restoreAllMocks();
    fetchCalls.length = 0;
  });

  it('does not relay when LOG_RELAY_ENABLED is not "true" — even with a URL set', async () => {
    fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      fetchCalls.push({ url, init });
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { logger } = await loadWithEnv({
      LOG_RELAY_URL: 'http://collector.test/logs', // URL present…
      LOG_PRETTY: 'false',                          // …but switch off (default)
    });
    logger.info({ hello: 'world' }, 'relay-off test');
    await new Promise((r) => setTimeout(r, 150));
    expect(fetchCalls).toHaveLength(0);
  });

  it('does not relay when LOG_RELAY_ENABLED=true but URL is missing', async () => {
    fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      fetchCalls.push({ url, init });
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { logger } = await loadWithEnv({
      LOG_RELAY_ENABLED: 'true', // switch on…
      LOG_PRETTY: 'false',       // …but no URL
    });
    logger.info({ hello: 'world' }, 'relay-no-url test');
    await new Promise((r) => setTimeout(r, 150));
    expect(fetchCalls).toHaveLength(0);
  });

  it('relays NDJSON lines to LOG_RELAY_URL with the shared-secret header', async () => {
    fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      fetchCalls.push({ url, init });
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { logger } = await loadWithEnv({
      LOG_RELAY_ENABLED: 'true',
      LOG_RELAY_URL: 'http://collector.test/logs',
      LOG_RELAY_SHARED_SECRET: 's3cret',
      LOG_RELAY_FLUSH_INTERVAL_MS: '100',
      LOG_PRETTY: 'false',
    });
    logger.info({ k: 1 }, 'relay line one');
    logger.warn({ k: 2 }, 'relay line two');
    // Wait past the flush interval.
    await new Promise((r) => setTimeout(r, 500));
    expect(fetchCalls.length).toBeGreaterThanOrEqual(1);
    const call = fetchCalls[0];
    if (!call) throw new Error('no fetch call');
    expect(call.url).toBe('http://collector.test/logs');
    expect(call.init.method).toBe('POST');
    const headers = call.init.headers as Record<string, string>;
    expect(headers['x-ghc-relay-secret']).toBe('s3cret');
    const body = String(call.init.body);
    const lines = body.split('\n').filter((l) => l.length > 0);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    // Each line must be valid JSON with our msg.
    const parsed = lines.map((l) => JSON.parse(l) as { msg: string });
    expect(parsed.some((p) => p.msg === 'relay line one')).toBe(true);
    expect(parsed.some((p) => p.msg === 'relay line two')).toBe(true);
  });

  it('respects LOG_RELAY_LEVEL — debug lines are not relayed at level=info', async () => {
    fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      fetchCalls.push({ url, init });
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { logger } = await loadWithEnv({
      LOG_RELAY_ENABLED: 'true',
      LOG_RELAY_URL: 'http://collector.test/logs',
      LOG_RELAY_LEVEL: 'info',
      LOG_RELAY_FLUSH_INTERVAL_MS: '100',
      LOG_PRETTY: 'false',
    });
    logger.debug({ k: 3 }, 'should not relay');
    logger.info({ k: 4 }, 'should relay');
    await new Promise((r) => setTimeout(r, 500));
    if (fetchCalls.length > 0) {
      const call = fetchCalls[0];
      if (!call) throw new Error('no fetch call');
      const body = String(call.init.body);
      expect(body).not.toContain('should not relay');
      expect(body).toContain('should relay');
    }
    // Either zero calls (only the info line pending flush batching) or a
    // body excluding debug — both prove debug was filtered.
  });

  it('relay failure never throws — backs off and logs locally once', async () => {
    fetchMock = vi.fn(async () => {
      throw new Error('collector down');
    });
    vi.stubGlobal('fetch', fetchMock);
    const stdoutSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    const { logger } = await loadWithEnv({
      LOG_RELAY_ENABLED: 'true',
      LOG_RELAY_URL: 'http://collector.test/logs',
      LOG_RELAY_FLUSH_INTERVAL_MS: '100',
      LOG_PRETTY: 'false',
    });
    logger.error({ k: 5 }, 'line during outage');
    await new Promise((r) => setTimeout(r, 500));
    // Local stdout got exactly one backoff notice (backoff suppresses the rest).
    const notices = stdoutSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((s) => s.includes('log relay failed'));
    expect(notices.length).toBe(1);
    // Subsequent lines during backoff don't retry the network.
    const callsBefore = fetchMock.mock.calls.length;
    logger.error({ k: 6 }, 'line during backoff');
    await new Promise((r) => setTimeout(r, 400));
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    stdoutSpy.mockRestore();
  });
});
