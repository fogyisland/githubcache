import { describe, it, expect } from 'vitest';
import {
  buildInitEnvDefaults,
  TUNABLE_DEFAULTS,
} from '@/lib/config/tunable-defaults';
import { TUNABLE_KEYS } from '@/lib/config/settings-store';

/**
 * M37 — Wizard writes every tunable default to .env.
 *
 * Background: prior to M37, `lockSetupSubtask` only wrote 4 hardcoded
 * keys (`GHC_SETUP_DONE`, `SCHEDULER_TICK_MS`, `SCHEDULER_BATCH_SIZE`,
 * `GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS`). The other tunables (sweep
 * hours, nightly interval, rate limits, token auto-disable threshold)
 * were absent from .env after init, so `/admin/api-settings` rendered
 * empty inputs for them. Submitting with an empty input coerced
 * `Number('')===0` and persisted `KEY=0` to .env — the next boot
 * crashed on Zod `.positive()` rejection.
 *
 * Fix: a single source-of-truth helper, `buildInitEnvDefaults()`,
 * returns every tunable mapped to its default. The wizard now merges
 * this with its wizard-only overrides (`GHC_SETUP_DONE`, plus the
 * conservative 1 req/sec cadence for fresh installs).
 *
 * The seam mirrors the established `getCreateTableStatements()` pattern
 * in `@/lib/db/init-schema.ts:400-402`.
 */
describe('buildInitEnvDefaults (M37 — wizard writes every tunable default)', () => {
  it('returns a record that contains every TUNABLE_KEY', () => {
    const defaults = buildInitEnvDefaults();
    for (const key of TUNABLE_KEYS) {
      expect(defaults[key], `missing key ${key}`).toBeDefined();
      expect(defaults[key], `empty value for ${key}`).not.toBe('');
    }
  });

  it('every default parses as a positive integer', () => {
    const defaults = buildInitEnvDefaults();
    for (const [key, value] of Object.entries(defaults)) {
      const n = Number(value);
      expect(Number.isInteger(n), `${key}=${value} is not an integer`).toBe(true);
      expect(n, `${key}=${value} must be > 0`).toBeGreaterThan(0);
    }
  });

  it('matches TUNABLE_DEFAULTS exactly (single source of truth)', () => {
    expect(buildInitEnvDefaults()).toEqual(TUNABLE_DEFAULTS);
  });

  it('does not leak the GHC_SETUP_DONE gate signal (not a tunable)', () => {
    // GHC_SETUP_DONE is the wizard's own /init middleware gate — not a
    // server tunable, so it must not appear in the defaults map.
    // The three scheduler keys ARE tunables and DO appear in the map;
    // the wizard just overrides their values via the initOnlyDefaults
    // merge (M32.7 "1 req/sec out of the box" cadence).
    const defaults = buildInitEnvDefaults();
    expect(defaults).not.toHaveProperty('GHC_SETUP_DONE');
  });

  it('returns a fresh object on every call (no shared mutation)', () => {
    const a = buildInitEnvDefaults();
    const b = buildInitEnvDefaults();
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});