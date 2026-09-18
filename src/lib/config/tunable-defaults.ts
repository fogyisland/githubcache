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