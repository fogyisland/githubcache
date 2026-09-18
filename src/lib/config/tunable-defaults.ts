import type { TunableKey } from '@/lib/config/settings-store';

/**
 * Default values for each tunable, mirroring the Zod `.default(...)`
 * declarations in `@/lib/config/env`. The admin UI surfaces these so
 * operators can compare their current override against the default
 * (helps answer "did I change this?" and "what's the safe baseline?").
 *
 * Values are stored as STRINGS (matching what `.env` writes) even
 * though `env` parses them as numbers — keeps the UI simple, no
 * coercion at render time. Keep in sync with env.ts schema defaults.
 *
 * LIVES IN ITS OWN FILE (not settings-store.ts) because settings-store
 * pulls in `@/lib/setup` which uses `node:crypto` — that breaks webpack
 * client-bundle builds when a `'use client'` component imports the
 * runtime constant. This file is dependency-free so it can be safely
 * imported from any component (server or client).
 */
export const TUNABLE_DEFAULTS: Record<TunableKey, string> = {
  SCHEDULER_TICK_MS: '60000',
  SCHEDULER_BATCH_SIZE: '10',
  NIGHTLY_SWEEP_INTERVAL_MS: '86400000', // 24h in ms — matches env.ts
  SCHEDULER_CORE_SWEEP_HOURS: '168',
  SCHEDULER_RELEASES_SWEEP_HOURS: '24',
  SCHEDULER_BRANCHES_SWEEP_HOURS: '24',
  TOKEN_AUTO_DISABLE_THRESHOLD: '3',
  PUBLIC_LOOKUP_RATE_PER_MIN: '30',
  PUBLIC_REPO_RATE_PER_HOUR: '50000',
  GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS: '1800000',
};

/**
 * M37 — Pure helper extracted from `finalize-setup.ts:lockSetupSubtask`.
 *
 * Returns the .env-line defaults that the init wizard writes for every
 * tunable. Single source of truth: this function is called by the
 * wizard, and is tested independently.
 *
 * Defends against the M37 zero-placeholder bug: by writing every
 * tunable explicitly with a positive-int default, the post-wizard `.env`
 * has concrete values everywhere, so `/admin/api-settings` opens with
 * non-empty inputs and `Number('')===0` cannot fire on the user's
 * first submit.
 *
 * Note: keys the wizard wants to override (`GHC_SETUP_DONE`,
 * `SCHEDULER_TICK_MS`, `SCHEDULER_BATCH_SIZE`,
 * `GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS`) are NOT in this map — the
 * wizard merges in `initOnlyDefaults` after. `GHC_SETUP_DONE` is not a
 * tunable; the three scheduler keys have wizard-pinned "1 req/sec out
 * of the box" cadence overrides (M32.7 default) so a fresh install
 * drains pending repos quickly without operator intervention.
 *
 * Returns a fresh object on each call (via spread) so wizard callers
 * cannot mutate the shared `TUNABLE_DEFAULTS` constant by accident.
 */
export function buildInitEnvDefaults(): Record<TunableKey, string> {
  return { ...TUNABLE_DEFAULTS };
}