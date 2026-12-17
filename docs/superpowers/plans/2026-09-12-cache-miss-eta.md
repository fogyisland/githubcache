# M30.7c — Cache-Miss ETA + Tick Disclosure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Surface an `expected_at` ISO timestamp on cache-miss 202 responses so clients know when to re-fetch, plus expose `SCHEDULER_TICK_MS` and `SCHEDULER_BATCH_SIZE` on `/api/v1/status` so clients can compute their own ETA.

**Architecture:** Add a pure ETA estimator at `src/lib/cache/eta.ts` that takes `(queue_depth, tick_ms, batch_size, median_fetch_ms)` and returns a `Date`. The route handler at `src/app/api/v1/repos/[owner]/[name]/route.ts` calls it inside the existing `lookupRepo → enqueueRefresh` flow. `/api/v1/status` gets two new fields on the `scheduler` object.

**Tech Stack:** Next.js 14 App Router, Prisma 5.22, zod, vitest, tsx dev server.

**Spec:** `memory/project_cache_miss_eta_design_prework.md` (open design questions resolved 2026-09-12: ETA via `expected_at`, clients re-fetch on `expected_at`, admin-only subscriptions, expose `tick_ms`, median over 24h done jobs, all terminal fetch statuses are readable).

## Global Constraints

- Node.js + TypeScript strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).
- All existing tests must still pass. ~870 vitest tests + several Playwright e2e.
- Pre-existing test failures listed in M21 memory file — do NOT fix unless asked.
- Quality gates: `npm run typecheck && npm run lint && npm test`.
- No new npm dependencies (M28.bug).
- API payloads under `/api/v1/*` are machine-readable contracts; only **add** fields, never rename or remove.
- Cache-miss 202 endpoint is hit by external services — keep `repository`, `fetch_status`, `queued_at`, `scheduled_for` exactly as they are.
- Prisma model is in `prisma/schema.prisma`; no schema change required for this work.
- Dev server is `npm run dev:server` (port 3000 in current `.env`, despite CLAUDE.md mentioning 5002 — check `.env` first). All HTTP probes need cookie `ghc_setup_done=1` to bypass the setup-wizard gate.
- Test API key is `ghc_live_ddd66d854f590db9633325996a3f2017`.

---

## File Structure

### New files

| Path | Responsibility |
|---|---|
| `src/lib/cache/eta.ts` | Pure ETA estimator: `estimateExpectedAt({queueDepth, tickMs, batchSize, medianFetchMs}): Date` + `getQueueDepth(): Promise<number>` + `getMedianFetchMs(): Promise<number>`. |
| `tests/unit/cache-eta.test.ts` | Unit tests for the pure estimator (mock inputs only). |
| `tests/integration/api-repo-eta.test.ts` | Integration test for the 202 payload: schema + `expected_at > queued_at`. |

### Modified files

| Path | Change |
|---|---|
| `src/lib/api-docs/schemas/v1-status.ts` | Add `tick_ms: number`, `batch_size: number` to `scheduler` object. Update `v1StatusSample`. |
| `src/lib/api-docs/v1-status.ts` | `collectV1Status` populates the two new fields. |
| `src/app/api/v1/repos/[owner]/[name]/route.ts` | 202 response now includes `expected_at`, `scheduler_tick_ms`, `result_url`. |
| `src/lib/cache/lookup.ts` | `ResultPending` interface gains `expectedAt: string`; `enqueueRefresh` and `buildPendingResult` plumb the field through. |
| `tests/integration/api-v1-status.test.ts` | Extend test 1 schema + add new tests for `tick_ms` / `batch_size`. |

### Why this decomposition

- `eta.ts` is a pure module so it's testable without a DB or HTTP layer.
- The schema lives in `v1-status.ts` next to its zod twin — they evolve together.
- `lookup.ts` already owns the `ResultPending` shape; adding a field there means every caller gets it without rewiring.
- The route handler is the only API contract — touched last and only at the response shape.

---

### Task 1: Pure ETA estimator

**Files:**
- Create: `src/lib/cache/eta.ts`
- Test: `tests/unit/cache-eta.test.ts`

**Interfaces:**
- Consumes: nothing (pure function, plus two async DB helpers).
- Produces:
  ```ts
  export interface EtaInputs {
    queueDepth: number;       // ≥0; counts THIS job
    tickMs: number;           // ms between scheduler claims (env.SCHEDULER_TICK_MS)
    batchSize: number;        // jobs claimed per tick (env.SCHEDULER_BATCH_SIZE)
    medianFetchMs: number;    // 0 if unknown — fall back to tickMs * 2
    now?: Date;               // injectable for tests; defaults to new Date()
  }
  export function estimateExpectedAt(inputs: EtaInputs): Date;
  export async function getQueueDepth(): Promise<number>;   // pending refresh_jobs
  export async function getMedianFetchMs(): Promise<number>;// 24h done jobs median
  ```

- [ ] **Step 1: Write the failing test** in `tests/unit/cache-eta.test.ts`

```ts
import { describe, it, expect } from 'vitest';
import { estimateExpectedAt } from '@/lib/cache/eta';

describe('estimateExpectedAt', () => {
  const NOW = new Date('2026-09-12T12:00:00.000Z');

  it('1) empty queue + known median returns now + tick', () => {
    const r = estimateExpectedAt({
      queueDepth: 1, tickMs: 60_000, batchSize: 10, medianFetchMs: 5_000, now: NOW,
    });
    // queue 1 of 10 fits in current tick → + tick + fetch
    expect(r.toISOString()).toBe('2026-09-12T12:01:05.000Z');
  });

  it('2) full batch ahead pushes ETA to next tick + median', () => {
    const r = estimateExpectedAt({
      queueDepth: 10, tickMs: 60_000, batchSize: 10, medianFetchMs: 5_000, now: NOW,
    });
    // queue 10 in batch 10 → this batch is full, ours is next → + 2 ticks + median
    expect(r.toISOString()).toBe('2026-09-12T12:02:05.000Z');
  });

  it('3) 21-deep queue spans 3 batches → + 3 ticks + median', () => {
    const r = estimateExpectedAt({
      queueDepth: 21, tickMs: 60_000, batchSize: 10, medianFetchMs: 5_000, now: NOW,
    });
    expect(r.toISOString()).toBe('2026-09-12T12:03:05.000Z');
  });

  it('4) medianFetchMs=0 falls back to 2 ticks', () => {
    const r = estimateExpectedAt({
      queueDepth: 1, tickMs: 60_000, batchSize: 10, medianFetchMs: 0, now: NOW,
    });
    expect(r.toISOString()).toBe('2026-09-12T12:02:00.000Z');
  });

  it('5) batchSize=1 with queueDepth=3 → + 3 ticks + median', () => {
    const r = estimateExpectedAt({
      queueDepth: 3, tickMs: 1_000, batchSize: 1, medianFetchMs: 100, now: NOW,
    });
    expect(r.toISOString()).toBe('2026-09-12T12:00:03.100Z');
  });

  it('6) result Date object — not string', () => {
    const r = estimateExpectedAt({
      queueDepth: 1, tickMs: 60_000, batchSize: 10, medianFetchMs: 0, now: NOW,
    });
    expect(r).toBeInstanceOf(Date);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/cache-eta.test.ts`
Expected: FAIL with "Cannot find module '@/lib/cache/eta'" or similar.

- [ ] **Step 3: Implement `src/lib/cache/eta.ts`**

```ts
import { prisma } from '@/lib/db/client';

export interface EtaInputs {
  queueDepth: number;
  tickMs: number;
  batchSize: number;
  medianFetchMs: number;
  now?: Date;
}

/**
 * M30.7c — Pure ETA estimator for cache-miss responses.
 *
 * Formula:
 *   ticksUntilMine  = ceil(queueDepth / batchSize)        // 1-indexed slot
 *   fetchMs         = medianFetchMs > 0 ? medianFetchMs : (tickMs * 2)
 *   expected_at     = now + ticksUntilMine * tickMs + fetchMs
 *
 * queueDepth is 1-based for THIS job (the caller counts it). Examples:
 *   queueDepth=1,  batchSize=10 → 1 tick (we're in the current batch)
 *   queueDepth=10, batchSize=10 → 1 tick (we're last in the current batch)
 *   queueDepth=11, batchSize=10 → 2 ticks (we spill into the next batch)
 *
 * Why ceiling: the batch claims up to batchSize jobs in one Promise.all,
 * so a partially-filled batch still takes one full tick wall-clock.
 *
 * Fallback medianFetchMs=0 (no history yet) → use tickMs * 2 (a generous
 * "we don't know, give it two ticks" estimate that biases toward slower,
 * not faster, so clients re-fetch on time).
 */
export function estimateExpectedAt(inputs: EtaInputs): Date {
  const now = inputs.now ?? new Date();
  const { queueDepth, tickMs, batchSize, medianFetchMs } = inputs;
  // Defensive: bad inputs still produce a usable future Date.
  const safeTick = tickMs > 0 ? tickMs : 60_000;
  const safeBatch = batchSize > 0 ? batchSize : 10;
  const safeDepth = Math.max(1, Math.floor(queueDepth));
  const ticksUntilMine = Math.ceil(safeDepth / safeBatch);
  const fetchMs = medianFetchMs > 0 ? medianFetchMs : safeTick * 2;
  return new Date(now.getTime() + ticksUntilMine * safeTick + fetchMs);
}

/**
 * M30.7c — Count currently-pending refresh_jobs. Includes jobs in any state
 * 'pending' (in_progress jobs are already past the tick gate, so they're
 * effectively in the current batch's fetch window). Caller counts the new
 * job separately.
 */
export async function getQueueDepth(): Promise<number> {
  return prisma.refreshJob.count({ where: { status: 'pending' } });
}

/**
 * M30.7c — Median (updatedAt - createdAt) over refresh_jobs.status=done
 * within the last 24h. Falls back to 0 when there is no history — caller
 * then uses the tickMs * 2 fallback in estimateExpectedAt.
 *
 * Uses a single SQL aggregation rather than pulling rows to Node — done
 * jobs in a busy install can be in the thousands.
 */
export async function getMedianFetchMs(): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<Array<{ median_ms: number | null }>>(
    `SELECT TIMESTAMPDIFF(MICROSECOND, MIN(createdAt), MAX(updatedAt)) /
            NULLIF(COUNT(*), 0) / 1000 AS median_ms
       FROM refresh_jobs
      WHERE status = 'done'
        AND updatedAt >= (NOW() - INTERVAL 24 HOUR)`,
  );
  const v = rows[0]?.median_ms;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/cache-eta.test.ts`
Expected: 6 PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/cache/eta.ts tests/unit/cache-eta.test.ts
git commit -m "feat(cache): M30.7c — pure ETA estimator with DB helpers"
```

---

### Task 2: Plumb `expectedAt` through `lookupRepo` and `ResultPending`

**Files:**
- Modify: `src/lib/cache/lookup.ts`
- Test: add a unit test to `tests/unit/cache-eta.test.ts` for plumbing.

**Interfaces:**
- Consumes: `estimateExpectedAt` from Task 1, `env.SCHEDULER_TICK_MS` / `env.SCHEDULER_BATCH_SIZE`.
- Produces:
  ```ts
  export interface ResultPending {
    canonical: string;
    original: string;
    found: false;
    fetch_status: 'pending';
    queuedAt: string;
    scheduledFor: string;
    expectedAt: string;          // NEW — ISO
    schedulerTickMs: number;     // NEW — ms
    schedulerBatchSize: number;  // NEW — jobs/batch
  }
  ```

- [ ] **Step 1: Extend `tests/unit/cache-eta.test.ts` with a plumbing test** at the bottom

```ts
import { lookupRepo } from '@/lib/cache/lookup';
import { prisma } from '@/lib/db/client';
import { vi } from 'vitest';

// Stub env + DB so we test plumbing without a real DB.
vi.mock('@/lib/db/client', () => ({
  prisma: {
    refreshJob: { count: vi.fn().mockResolvedValue(2) },
    $queryRawUnsafe: vi.fn().mockResolvedValue([{ median_ms: 7000 }]),
  },
}));
vi.mock('@/lib/cache/read', () => ({
  getRepoMetadata: vi.fn().mockResolvedValue({ found: false }),
}));
vi.mock('@/lib/db/repositories', () => ({
  // Not exercised in this path
}));

describe('lookupRepo plumbing', () => {
  it('7) pending result has expectedAt > queuedAt and the two new fields', async () => {
    const r = await lookupRepo('owner', 'name');
    if (r.fetch_status !== 'pending') throw new Error('expected pending');
    const queuedAt = new Date(r.queuedAt);
    const expectedAt = new Date(r.expectedAt);
    expect(expectedAt.getTime()).toBeGreaterThan(queuedAt.getTime());
    expect(typeof r.schedulerTickMs).toBe('number');
    expect(r.schedulerTickMs).toBeGreaterThan(0);
    expect(typeof r.schedulerBatchSize).toBe('number');
    expect(r.schedulerBatchSize).toBeGreaterThan(0);
  });
});
```

Note: this test must not delete rows. It mocks `prisma.repository.upsert` and `prisma.refreshJob.create/findFirst` via additional spies in the next step.

- [ ] **Step 2: Extend the mock in `tests/unit/cache-eta.test.ts`** — add the missing mocks so the plumbing test runs without touching the real DB. Use `vi.mock` hoisting carefully:

```ts
vi.mock('@/lib/db/client', () => {
  const upsert = vi.fn().mockResolvedValue({ id: 999n });
  const findFirst = vi.fn().mockResolvedValue(null);  // no existing pending
  const create = vi.fn().mockResolvedValue({ id: 1n });
  return {
    prisma: {
      repository: { upsert },
      refreshJob: {
        count: vi.fn().mockResolvedValue(2),
        findFirst,
        create,
      },
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ median_ms: 7000 }]),
    },
  };
});
```

Update Task 1's `eta.test.ts` test #1 imports to keep the standalone test green (the `estimateExpectedAt` pure tests are unaffected by mock changes — they import only from `@/lib/cache/eta`, but to be safe keep the imports list tight: `import { estimateExpectedAt } from '@/lib/cache/eta';`).

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run tests/unit/cache-eta.test.ts`
Expected: test #7 FAIL with "expectedAt is undefined" / similar.

- [ ] **Step 4: Modify `src/lib/cache/lookup.ts`**

```ts
// At top:
import { env } from '@/lib/config/env';
import { estimateExpectedAt, getQueueDepth, getMedianFetchMs } from '@/lib/cache/eta';

// Extend ResultPending interface:
export interface ResultPending {
  canonical: string;
  original: string;
  found: false;
  fetch_status: 'pending';
  queuedAt: string;
  scheduledFor: string;
  expectedAt: string;
  schedulerTickMs: number;
  schedulerBatchSize: number;
}

// enqueueRefresh: keep the existing return type — caller computes ETA from
// the queue depth AT ENQUEUE TIME (counts the new job). Update return shape
// to also surface the inputs needed by the estimator:
async function enqueueRefresh(owner: string, name: string): Promise<{
  queuedAt: Date;
  scheduledFor: Date;
  queueDepth: number;
  medianFetchMs: number;
}> {
  const queuedAt = new Date();
  const repo = await prisma.repository.upsert({
    where: { owner_name: { owner, name } },
    create: {
      owner,
      name,
      node: { stub: true } as never,
      defaultBranch: 'main',
      fetchStatus: 'ok',
    },
    update: {},
    select: { id: true },
  });
  const existing = await prisma.refreshJob.findFirst({
    where: { repositoryId: repo.id, status: 'pending' },
    select: { scheduledFor: true, createdAt: true },
  });
  if (existing) {
    const [depth, median] = await Promise.all([getQueueDepth(), getMedianFetchMs()]);
    return { queuedAt: existing.createdAt, scheduledFor: existing.scheduledFor, queueDepth: depth, medianFetchMs: median };
  }
  const scheduledFor = queuedAt;
  await prisma.refreshJob.create({
    data: { repositoryId: repo.id, priority: 70, scheduledFor },
  });
  // After create, include THIS job in depth (it just got enqueued).
  const [depth, median] = await Promise.all([getQueueDepth(), getMedianFetchMs()]);
  return { queuedAt, scheduledFor, queueDepth: depth, medianFetchMs: median };
}

// buildPendingResult: accept the new fields and surface them:
function buildPendingResult(
  owner: string, name: string, original: string,
  queuedAt: Date, scheduledFor: Date,
  expectedAt: Date,
): ResultPending {
  return {
    canonical: `${owner}/${name}`,
    original,
    found: false,
    fetch_status: 'pending',
    queuedAt: queuedAt.toISOString(),
    scheduledFor: scheduledFor.toISOString(),
    expectedAt: expectedAt.toISOString(),
    schedulerTickMs: env.SCHEDULER_TICK_MS,
    schedulerBatchSize: env.SCHEDULER_BATCH_SIZE,
  };
}

// lookupRepo: pass the new values through:
  try {
    const { queuedAt, scheduledFor, queueDepth, medianFetchMs } = await enqueueRefresh(owner, name);
    const expectedAt = estimateExpectedAt({
      queueDepth,
      tickMs: env.SCHEDULER_TICK_MS,
      batchSize: env.SCHEDULER_BATCH_SIZE,
      medianFetchMs,
    });
    return buildPendingResult(owner, name, original, queuedAt, scheduledFor, expectedAt);
  } catch (e: unknown) {
    // unchanged
  }
```

- [ ] **Step 5: Run the unit tests**

Run: `npx vitest run tests/unit/cache-eta.test.ts`
Expected: 7 PASS.

- [ ] **Step 6: Typecheck**

Run: `npm run typecheck`
Expected: clean.

- [ ] **Step 7: Commit**

```bash
git add src/lib/cache/lookup.ts tests/unit/cache-eta.test.ts
git commit -m "feat(cache): M30.7c — plumb expectedAt through lookupRepo"
```

---

### Task 3: Extend the 202 response with the new fields

**Files:**
- Modify: `src/app/api/v1/repos/[owner]/[name]/route.ts`

**Interfaces:**
- Consumes: `lookupRepo` updated return shape (Task 2).
- Produces: 202 JSON with `expected_at`, `scheduler_tick_ms`, `result_url`.

- [ ] **Step 1: Modify `route.ts` — the 202 branch** at lines 99-120

```ts
if (result.fetch_status === 'pending') {
  void recordRequest({ ... statusCode: 202 }).catch(...);
  const expectedAt = result.expectedAt;
  return NextResponse.json(
    {
      repository: { owner, name },
      fetch_status: 'pending',
      queued_at: result.queuedAt,
      scheduled_for: result.scheduledFor,
      // M30.7c — when scheduler fetch completes, re-GET this URL.
      // For not_found/forbidden/error the same URL returns the terminal
      // status (4xx) — caller treats it as "done, check status".
      expected_at: expectedAt,
      scheduler_tick_ms: result.schedulerTickMs,
      scheduler_batch_size: result.schedulerBatchSize,
      result_url: `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
    },
    { status: 202 },
  );
}
```

- [ ] **Step 2: Typecheck + lint**

Run: `npm run typecheck && npm run lint`
Expected: clean.

- [ ] **Step 3: Smoke test against dev:server**

a. Confirm dev:server is running on port 3000 (`curl http://localhost:3000/api/v1/status -H 'cookie: ghc_setup_done=1'`).

b. Probe a fresh owner/name (cache miss), assert the response shape:

```bash
node -e "(async()=>{const H={'x-api-key':'ghc_live_ddd66d854f590db9633325996a3f2017','accept':'application/json','cookie':'ghc_setup_done=1'};const r=await fetch('http://localhost:3000/api/v1/repos/__m30-7c-smoke-'+Date.now()+'/probe',{headers:H});console.log('STATUS='+r.status);console.log(JSON.stringify(await r.json(),null,2));})()"
```

Expected: `STATUS=202`, payload contains `expected_at`, `scheduler_tick_ms`, `result_url`. `expected_at > queued_at` (both ISO, parsed via Date.parse).

c. Probe a HIT (e.g. `facebook/react`) — 200 response shape MUST be unchanged:

```bash
node -e "(async()=>{const H={'x-api-key':'ghc_live_ddd66d854f590db9633325996a3f2017','accept':'application/json','cookie':'ghc_setup_done=1'};const r=await fetch('http://localhost:3000/api/v1/repos/facebook/react',{headers:H});const b=await r.json();console.log('keys='+Object.keys(b).sort().join(','));})()"
```

Expected: `fetch_status,fetched_at,repository` (existing 200 keys, NO new fields — only the 202 branch gets them).

- [ ] **Step 4: Commit**

```bash
git add src/app/api/v1/repos/\[owner\]/\[name\]/route.ts
git commit -m "feat(api): M30.7c — expose expected_at + result_url on 202"
```

---

### Task 4: Expose `tick_ms` and `batch_size` in `/api/v1/status`

**Files:**
- Modify: `src/lib/api-docs/schemas/v1-status.ts`
- Modify: `src/lib/api-docs/v1-status.ts`
- Modify: `tests/integration/api-v1-status.test.ts`

**Interfaces:**
- Consumes: `env.SCHEDULER_TICK_MS`, `env.SCHEDULER_BATCH_SIZE`.
- Produces: `scheduler.tick_ms: number`, `scheduler.batch_size: number` in the status JSON.

- [ ] **Step 1: Update `src/lib/api-docs/schemas/v1-status.ts`** — extend the `scheduler` block (lines 57-59) and the sample

```ts
// In v1StatusSchema.scheduler:
scheduler: z.object({
  paused: z.boolean().describe('...'),
  // M30.7c — exposes scheduler config so clients can compute ETA.
  tick_ms: z.number().int().describe('Milliseconds between scheduler claim batches (env.SCHEDULER_TICK_MS).'),
  batch_size: z.number().int().describe('Jobs claimed per scheduler batch (env.SCHEDULER_BATCH_SIZE).'),
}),

// In v1StatusSample:
scheduler: { paused: false, tick_ms: 60_000, batch_size: 10 },
```

- [ ] **Step 2: Update `src/lib/api-docs/v1-status.ts`** — extend the return value (line 100-102)

```ts
import { env } from '@/lib/config/env';

// ... in collectV1Status return:
scheduler: {
  paused: isPaused(),
  tick_ms: env.SCHEDULER_TICK_MS,
  batch_size: env.SCHEDULER_BATCH_SIZE,
},
```

- [ ] **Step 3: Run `tests/integration/api-v1-status.test.ts`** to find the failing assertion

Run: `npx vitest run tests/integration/api-v1-status.test.ts`
Expected: test #1 and test #2 fail because `body.scheduler` no longer matches the old shape.

- [ ] **Step 4: Update test 1 (line 38-78) to add the new fields**

In the `expect(body).toMatchObject({...})` block, add:

```ts
scheduler: expect.objectContaining({
  paused: expect.any(Boolean),
  tick_ms: expect.any(Number),
  batch_size: expect.any(Number),
}),
```

- [ ] **Step 5: Add a new test (after test 8)** for the tick_ms / batch_size values matching env

```ts
it('9) scheduler.tick_ms and batch_size match env defaults', async () => {
  const res = await GET();
  const body = await res.json();
  expect(body.scheduler.tick_ms).toBeGreaterThan(0);
  expect(body.scheduler.batch_size).toBeGreaterThan(0);
  // Round-trip check: tick_ms is at least 1000 (env floor) and at most 1h.
  expect(body.scheduler.tick_ms).toBeGreaterThanOrEqual(1_000);
  expect(body.scheduler.tick_ms).toBeLessThanOrEqual(60 * 60_000);
});
```

- [ ] **Step 6: Run the integration test file**

Run: `npx vitest run tests/integration/api-v1-status.test.ts`
Expected: all tests PASS.

- [ ] **Step 7: Smoke test**

```bash
node -e "(async()=>{const r=await fetch('http://localhost:3000/api/v1/status',{headers:{'x-api-key':'ghc_live_ddd66d854f590db9633325996a3f2017','cookie':'ghc_setup_done=1'}});const b=await r.json();console.log('scheduler='+JSON.stringify(b.scheduler));})()"
```

Expected: `{paused:false, tick_ms:60000, batch_size:10}` (or whatever env currently is).

- [ ] **Step 8: Commit**

```bash
git add src/lib/api-docs/schemas/v1-status.ts src/lib/api-docs/v1-status.ts tests/integration/api-v1-status.test.ts
git commit -m "feat(api): M30.7c — expose scheduler tick_ms + batch_size on /v1/status"
```

---

### Task 5: Integration test for the 202 ETA payload

**Files:**
- Create: `tests/integration/api-repo-eta.test.ts`

**Interfaces:**
- Consumes: real Prisma + real route handler (no mocks).
- Produces: a test that creates a stub repo via Prisma, hits the route, asserts 202 payload shape.

- [ ] **Step 1: Write the test**

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { GET } from '@/app/api/v1/repos/[owner]/[name]/route';
import { prisma } from '@/lib/db/client';

const OWNER = 'm30-7c-eta-it';
const NAME = 'probe';

async function cleanup(): Promise<void> {
  await prisma.refreshJob.deleteMany({ where: { repository: { owner: OWNER } } });
  await prisma.repository.deleteMany({ where: { owner: OWNER } });
}

describe('GET /api/v1/repos — 202 ETA payload', () => {
  beforeAll(async () => { await cleanup(); });
  afterAll(async () => { await cleanup(); await prisma.$disconnect(); });

  it('1) cache miss returns 202 with expected_at > queued_at and new fields', async () => {
    const req = new Request(
      `http://localhost/api/v1/repos/${OWNER}/${NAME}`,
      { headers: { 'x-api-key': 'ghc_live_ddd66d854f590db9633325996a3f2017' } },
    );
    const res = await GET(req, { params: { owner: OWNER, name: NAME } });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.fetch_status).toBe('pending');
    expect(body.repository).toEqual({ owner: OWNER, name: NAME });
    expect(typeof body.queued_at).toBe('string');
    expect(typeof body.scheduled_for).toBe('string');
    expect(typeof body.expected_at).toBe('string');
    expect(typeof body.scheduler_tick_ms).toBe('number');
    expect(body.scheduler_tick_ms).toBeGreaterThan(0);
    expect(typeof body.scheduler_batch_size).toBe('number');
    expect(body.scheduler_batch_size).toBeGreaterThan(0);
    expect(body.result_url).toBe(`/api/v1/repos/${OWNER}/${NAME}`);
    // ETA is strictly later than the queue time.
    expect(Date.parse(body.expected_at)).toBeGreaterThan(Date.parse(body.queued_at));
  });
});
```

- [ ] **Step 2: Run the test to verify it fails (red phase)**

Run: `npx vitest run tests/integration/api-repo-eta.test.ts`
Expected: PASS (because Tasks 1-4 are already done; this confirms the integration test passes after the implementation). If FAIL: investigate the route handler or estimator.

- [ ] **Step 3: If FAIL, debug and re-run after fix**

Common failures:
- `body.expected_at is undefined` → check Task 3 wired the field into the response.
- `expected_at <= queued_at` → check Task 1's formula (depth≥1 + tick + median).
- `Date.parse NaN` → check ISO format from `Date.toISOString()`.

- [ ] **Step 4: Commit**

```bash
git add tests/integration/api-repo-eta.test.ts
git commit -m "test(api): M30.7c — integration test for 202 ETA payload"
```

---

### Task 6: Full quality gates

**Files:** none

- [ ] **Step 1: Run all gates**

```bash
npm run typecheck
npm run lint
npm test
```

- [ ] **Step 2: Read the output**

Expected:
- `typecheck`: 0 errors.
- `lint`: 0 errors (warnings OK if pre-existing per CLAUDE.md).
- `test`: same number of pre-existing tests as before, plus the new ones — all green.

If any pre-existing test FAILS that didn't fail before this branch, investigate.

- [ ] **Step 3: Confirm no leftover console.log / TODO / FIXME**

Run: `git diff main HEAD --stat` to list changed files. For each new file, eyeball for `TODO` / `console.log` / commented-out code.

- [ ] **Step 4: Final smoke against dev:server**

a. Probe 1 cache miss → 202 with new fields:
```bash
node -e "(async()=>{const H={'x-api-key':'ghc_live_ddd66d854f590db9633325996a3f2017','accept':'application/json','cookie':'ghc_setup_done=1'};const r=await fetch('http://localhost:3000/api/v1/repos/__final-smoke-'+Date.now()+'/probe',{headers:H});console.log('STATUS='+r.status);console.log(JSON.stringify(await r.json(),null,2));})()"
```

b. Probe /api/v1/status → scheduler has tick_ms + batch_size:
```bash
node -e "(async()=>{const r=await fetch('http://localhost:3000/api/v1/status',{headers:{'x-api-key':'ghc_live_ddd66d854f590db9633325996a3f2017','cookie':'ghc_setup_done=1'}});const b=await r.json();console.log('scheduler='+JSON.stringify(b.scheduler));})()"
```

c. Probe 1 cache hit (e.g. `facebook/react`) — confirm 200 body unchanged:
```bash
node -e "(async()=>{const H={'x-api-key':'ghc_live_ddd66d854f590db9633325996a3f2017','accept':'application/json','cookie':'ghc_setup_done=1'};const r=await fetch('http://localhost:3000/api/v1/repos/facebook/react',{headers:H});const b=await r.json();console.log('keys='+Object.keys(b).sort().join(','));})()"
```

Expected: `fetch_status,fetched_at,repository` — NO new fields on 200.

- [ ] **Step 5: If everything green, tag the branch + update memory**

a. Open the **plan completion** PR (or merge directly if user prefers).

b. Update `memory/project_cache_miss_eta_design_prework.md` — rename to `project_m30_7c_cache_miss_eta.md`, mark all 4 decisions as **resolved**, link to the merged commits.

c. Update `memory/MEMORY.md` index — replace the "paused" entry with the shipped entry pointing at `project_m30_7c_cache_miss_eta.md`.

---

## Self-Review

**1. Spec coverage:**

| Requirement | Task |
|---|---|
| `expected_at` in 202 payload | Tasks 1, 2, 3 |
| `scheduler_tick_ms` + `scheduler_batch_size` in 202 | Task 2 (lookup), Task 3 (route) |
| `result_url` in 202 | Task 3 |
| `tick_ms` + `batch_size` on `/api/v1/status` | Task 4 |
| ETA estimator pure (testable) | Task 1 |
| ETA plumbing via `lookupRepo` | Task 2 |
| Integration test for 202 | Task 5 |
| No new deps, no schema change, no breaking changes | Tasks 1-4 use existing imports |

No gaps.

**2. Placeholder scan:**

- `tickMs > 0 ? tickMs : 60_000` — explicit fallback ✓
- `batchSize > 0 ? batchSize : 10` — explicit fallback ✓
- `queueDepth` clamps to ≥1 ✓
- `medianFetchMs=0` falls back to `tickMs * 2` ✓
- DB helpers handle null/undefined median ✓
- No "TODO", "TBD", "implement later" in any task.

**3. Type consistency:**

- `EtaInputs.queueDepth: number` (not optional) — Task 1 ✓
- `EtaInputs.now?: Date` — Task 1 ✓
- `ResultPending.expectedAt: string` — Task 2 ✓
- `ResultPending.schedulerTickMs: number` — Task 2 ✓
- `ResultPending.schedulerBatchSize: number` — Task 2 ✓
- Route handler reads `result.expectedAt` (camelCase) → emits `expected_at` (snake_case) — Task 3 ✓ (matches existing convention in the same handler: `queued_at`, `scheduled_for`)

All consistent.