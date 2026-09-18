import { describe, it, expect } from 'vitest';
import { computeNextRefreshAt } from '@/lib/db/repositories';

/**
 * M36.x — `computeNextRefreshAt` is a pure helper. It picks the earliest
 * scheduled refresh across core/releases/branches for one repository row.
 *
 * Cadence defaults match `src/lib/config/env.ts` so a caller that forgets
 * to pass `cadences` still gets the production values.
 */

const HOUR = 3_600_000;

const DEFAULT_CADENCES = { core: 168, releases: 24, branches: 24 };

describe('computeNextRefreshAt', () => {
  it('returns null when ALL facets have never been fetched', () => {
    const result = computeNextRefreshAt(
      {
        coreFetchedAt: null,
        releasesFetchedAt: null,
        branchesFetchedAt: null,
      },
      DEFAULT_CADENCES,
    );
    expect(result.at).toBeNull();
    expect(result.facet).toBeNull();
  });

  it('picks the earliest facet across all three cadences', () => {
    // core fetched 1h ago → next core in 167h
    // releases fetched 23h ago → next releases in 1h  ← earliest
    // branches fetched 12h ago → next branches in 12h
    const now = new Date('2026-09-17T12:00:00Z');
    const result = computeNextRefreshAt(
      {
        coreFetchedAt: new Date(now.getTime() - 1 * HOUR),
        releasesFetchedAt: new Date(now.getTime() - 23 * HOUR),
        branchesFetchedAt: new Date(now.getTime() - 12 * HOUR),
      },
      DEFAULT_CADENCES,
      now,
    );
    expect(result.facet).toBe('releases');
    expect(result.at!.toISOString()).toBe('2026-09-17T13:00:00.000Z');
  });

  it('skips facets with NULL timestamp — uses whichever facet has a baseline', () => {
    const now = new Date('2026-09-17T12:00:00Z');
    // core fetched 5h ago → next core in 163h
    // releases/branches NULL → not part of the candidate set.
    const result = computeNextRefreshAt(
      {
        coreFetchedAt: new Date(now.getTime() - 5 * HOUR),
        releasesFetchedAt: null,
        branchesFetchedAt: null,
      },
      DEFAULT_CADENCES,
      now,
    );
    expect(result.facet).toBe('core');
    expect(result.at!.toISOString()).toBe('2026-09-24T07:00:00.000Z');
  });

  it('handles a row that has exceeded its core cadence (overdue refresh)', () => {
    const now = new Date('2026-09-17T12:00:00Z');
    // core fetched 200h ago — past the 168h cadence → core's next refresh
    // is at -32h (i.e. 32h overdue). That timestamp is in the past; the
    // earliest facet is still core because releases/branches are NULL.
    const result = computeNextRefreshAt(
      {
        coreFetchedAt: new Date(now.getTime() - 200 * HOUR),
        releasesFetchedAt: null,
        branchesFetchedAt: null,
      },
      DEFAULT_CADENCES,
      now,
    );
    expect(result.facet).toBe('core');
    // 200h - 168h = 32h overdue, so at = now - 32h.
    expect(result.at!.toISOString()).toBe('2026-09-16T04:00:00.000Z');
  });

  it('uses caller-supplied cadences (env-tunable case)', () => {
    const now = new Date('2026-09-17T12:00:00Z');
    // With core cadence 1h, this row's next core fires in 0.5h — earlier
    // than releases at 1h.
    const result = computeNextRefreshAt(
      {
        coreFetchedAt: new Date(now.getTime() - 0.5 * HOUR),
        releasesFetchedAt: new Date(now.getTime() - 23 * HOUR),
        branchesFetchedAt: new Date(now.getTime() - 23 * HOUR),
      },
      { core: 1, releases: 24, branches: 24 },
      now,
    );
    expect(result.facet).toBe('core');
    expect(result.at!.toISOString()).toBe('2026-09-17T12:30:00.000Z');
  });
});
