import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

// Capture cookies.set() calls so we can assert ghc_setup_done is set.
type CookieSetOpts = {
  name: string;
  value: string;
  httpOnly?: boolean;
  sameSite?: string;
  secure?: boolean;
  path?: string;
  maxAge?: number;
};
const cookieSets: CookieSetOpts[] = [];

vi.mock('next/headers', () => ({
  cookies: () => ({
    getAll: () => [],
    get: () => undefined,
    set: (opts: CookieSetOpts) => {
      cookieSets.push(opts);
    },
    delete: () => undefined,
  }),
}));

// In-memory fs so lockSetupSubtask's .env write doesn't touch the real .env.
// We track the "current .env content" as a string; the mock implementation
// reads/writes that string via the same functions real node:fs exposes.
const envContent: { value: string } = { value: 'DATABASE_URL=mysql://root:pw@127.0.0.1:3306/test\n' };
vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  return {
    ...actual,
    readFileSync: (path: string, _enc: string) => {
      if (typeof path === 'string' && path.endsWith('.env')) return envContent.value;
      return actual.readFileSync(path, _enc as never);
    },
    writeFileSync: (path: string, data: string) => {
      if (typeof path === 'string' && path.endsWith('.env')) {
        envContent.value = String(data);
        return;
      }
      return actual.writeFileSync(path, data);
    },
    existsSync: (path: string) => {
      if (typeof path === 'string' && path.endsWith('.env')) return true;
      return actual.existsSync(path);
    },
  };
});

import { lockSetupSubtask } from '@/app/init/_actions/finalize-setup';
import { TUNABLE_DEFAULTS } from '@/lib/config/tunable-defaults';
import type { TunableKey } from '@/lib/config/settings-store';

describe('lockSetupSubtask (M32.6.5 — durable .env signal so fresh dev:server does not 307 back to /init)', () => {
  beforeEach(() => {
    cookieSets.length = 0;
    envContent.value = 'DATABASE_URL=mysql://root:pw@127.0.0.1:3306/test\nPORT=5002\n';
    delete process.env.GHC_SETUP_DONE;
  });

  afterEach(() => {
    delete process.env.GHC_SETUP_DONE;
  });

  it('sets ghc_setup_done=1 cookie so the Edge middleware stops redirecting to /init', async () => {
    const r = await lockSetupSubtask();
    expect(r.ok).toBe(true);

    const setCookie = cookieSets.find((c) => c.name === 'ghc_setup_done');
    expect(setCookie, 'ghc_setup_done cookie should be set').toBeDefined();
    expect(setCookie?.value).toBe('1');
    expect(setCookie?.path).toBe('/');
    expect(setCookie?.maxAge).toBeGreaterThanOrEqual(60 * 60 * 24 * 365 * 9);
    expect(setCookie?.sameSite).toBe('lax');
  });

  it('persists GHC_SETUP_DONE=1 to .env so a fresh dev:server boot picks it up via process.env', async () => {
    const before = envContent.value;
    expect(before).not.toContain('GHC_SETUP_DONE'); // sanity

    const r = await lockSetupSubtask();
    expect(r.ok).toBe(true);

    expect(envContent.value).toContain('GHC_SETUP_DONE=1');
    expect(process.env.GHC_SETUP_DONE).toBe('1');

    // Existing keys are preserved (we must not blow away DATABASE_URL)
    expect(envContent.value).toContain('DATABASE_URL=mysql://root:pw@127.0.0.1:3306/test');
    expect(envContent.value).toContain('PORT=5002');
  });

  it('is idempotent — running twice does not throw and does not duplicate the .env line', async () => {
    const a = await lockSetupSubtask();
    const b = await lockSetupSubtask();
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);

    const ghcSets = cookieSets.filter((c) => c.name === 'ghc_setup_done');
    expect(ghcSets.length).toBe(2);

    // upsertEnvLine replaces, does not append — exactly one GHC_SETUP_DONE line
    const matches = envContent.value.match(/^GHC_SETUP_DONE=/gm) ?? [];
    expect(matches.length).toBe(1);
  });

  it('persists scheduler defaults (SCHEDULER_TICK_MS=1000, SCHEDULER_BATCH_SIZE=1) so a fresh dev:server boot drains at ~1 repo/sec instead of the 60s/10-job defaults', async () => {
    const r = await lockSetupSubtask();
    expect(r.ok).toBe(true);

    // New keys are written
    expect(envContent.value).toContain('SCHEDULER_TICK_MS=1000');
    expect(envContent.value).toContain('SCHEDULER_BATCH_SIZE=1');

    // Pre-existing keys are preserved (we must not blow away DATABASE_URL
    // or PORT, and the existing GHC_SETUP_DONE write still happens)
    expect(envContent.value).toContain('DATABASE_URL=mysql://root:pw@127.0.0.1:3306/test');
    expect(envContent.value).toContain('PORT=5002');
    expect(envContent.value).toContain('GHC_SETUP_DONE=1');
  });

  it('is idempotent for scheduler defaults — running lockSetupSubtask twice yields exactly one SCHEDULER_TICK_MS line and exactly one SCHEDULER_BATCH_SIZE line', async () => {
    const a = await lockSetupSubtask();
    const b = await lockSetupSubtask();
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);

    const tickMatches = envContent.value.match(/^SCHEDULER_TICK_MS=/gm) ?? [];
    expect(tickMatches.length).toBe(1);

    const batchMatches = envContent.value.match(/^SCHEDULER_BATCH_SIZE=/gm) ?? [];
    expect(batchMatches.length).toBe(1);

    // And the values are still the right ones after the second pass
    expect(envContent.value).toContain('SCHEDULER_TICK_MS=1000');
    expect(envContent.value).toContain('SCHEDULER_BATCH_SIZE=1');
  });

  // M36 — same pattern as the scheduler defaults: a fresh deploy's .env
  // must have the health-check interval so /admin/api-settings reflects
  // the Zod default and the 30-min background tick actually starts on
  // the first dev:server boot. Without this, operators have to know to
  // add the key by hand after init.
  it('persists GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS=1800000 (M36 default) to .env so the 30-min health check starts on the first boot', async () => {
    const r = await lockSetupSubtask();
    expect(r.ok).toBe(true);

    expect(envContent.value).toContain('GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS=1800000');
  });

  it('is idempotent for the health-check interval — running lockSetupSubtask twice yields exactly one GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS line', async () => {
    const a = await lockSetupSubtask();
    const b = await lockSetupSubtask();
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);

    const matches = envContent.value.match(/^GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS=/gm) ?? [];
    expect(matches.length).toBe(1);
    expect(envContent.value).toContain('GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS=1800000');
  });

  // M37 — the post-wizard .env must be COMPLETE: every tunable key must
  // show up with a positive integer value. For keys the wizard doesn't
  // override, that's the TUNABLE_DEFAULTS baseline verbatim; for keys
  // the wizard pins (SCHEDULER_TICK_MS=1000, SCHEDULER_BATCH_SIZE=1,
  // GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS=1800000) it's the override.
  // The contract we pin here is "every tunable key has a positive-int
  // line in the resulting .env" — without this, /admin/api-settings
  // renders empty inputs, and submitting the form coerces
  // Number('')===0 → KEY=0 → next boot crashes on Zod .positive().
  it('writes every TUNABLE_KEY with a positive integer value into .env (M37 — full tunable coverage)', async () => {
    const r = await lockSetupSubtask();
    expect(r.ok).toBe(true);

    const tunableKeys = Object.keys(TUNABLE_DEFAULTS) as TunableKey[];
    for (const key of tunableKeys) {
      const re = new RegExp(`^${key}=([0-9]+)$`, 'm');
      const match = re.exec(envContent.value);
      expect(match, `${key} must appear as KEY=N in post-wizard .env, got:\n${envContent.value}`).not.toBeNull();
      const n = Number(match![1]);
      expect(Number.isInteger(n) && n > 0, `${key}=${match![1]} must be a positive integer`).toBe(true);
    }
  });

  // M37 — wizard-pinned overrides (1 req/sec out of the box cadence
  // + the GHC_SETUP_DONE gate signal + the M36 30-min healthcheck) must
  // still be written verbatim. The merge in lockSetupSubtask overlays
  // these on top of buildInitEnvDefaults(); they win over the
  // TUNABLE_DEFAULTS baseline for the four wizard-pinned keys.
  it('still writes wizard-pinned overrides (GHC_SETUP_DONE, SCHEDULER_TICK_MS=1000, SCHEDULER_BATCH_SIZE=1, GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS=1800000) on top of the tunable defaults (M37)', async () => {
    const r = await lockSetupSubtask();
    expect(r.ok).toBe(true);

    // GHC_SETUP_DONE is not a tunable — it's the wizard's /init gate.
    expect(envContent.value).toContain('GHC_SETUP_DONE=1');

    // The three wizard-pinned scheduler/interval overrides win over the
    // TUNABLE_DEFAULTS baseline values.
    expect(envContent.value).toContain('SCHEDULER_TICK_MS=1000');
    expect(envContent.value).toContain('SCHEDULER_BATCH_SIZE=1');
    expect(envContent.value).toContain('GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS=1800000');

    // And the wizard override must NOT silently regress to the baseline.
    expect(envContent.value).not.toMatch(/^SCHEDULER_TICK_MS=60000/m);
    expect(envContent.value).not.toMatch(/^SCHEDULER_BATCH_SIZE=10/m);
  });

  // M37 — the post-wizard .env must NOT contain any zero-placeholder
  // tunable value. This is the bug signature: an operator opening
  // /admin/api-settings sees an empty input, submits, Number('')===0
  // coerces to KEY=0, the next boot crashes on Zod .positive().
  it('writes no zero-placeholder tunable (M37 — the bug signature)', async () => {
    const r = await lockSetupSubtask();
    expect(r.ok).toBe(true);

    const tunableKeys = Object.keys(TUNABLE_DEFAULTS) as TunableKey[];
    for (const key of tunableKeys) {
      expect(
        envContent.value,
        `${key}=0 would mean Number('')=0 → Zod crash on next boot`,
      ).not.toMatch(new RegExp(`^${key}=0$`, 'm'));
    }
  });
});