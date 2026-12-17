// Load test: 80 real top-tier GitHub repos + 20 not_found (404)
// intentionally-missing owner/name pairs. Hits /api/v1/repos/[owner]/[name]
// just like the public v1 surface, then watches the scheduler drain.
//
//   node scripts/load-100-mixed.mjs
//
// Why this exists alongside load-100.mjs (all-real) and load-500.mjs
// (450-real + 100-fake): the /admin/repositories page needs both
// `fetch_status=ok` rows AND `refresh_jobs.status=failed` rows with
// lastError starting with `not_found: ` for the operator to see a
// realistic mix. This script pins the mix at 80/20 so the page can be
// eyeballed without scrolling past a 450-row wall.
//
// Per M32.7.9 (negative cache for 404/410): the not_found rows in
// refresh_jobs are written by `lookupRepo` when it sees a 404 from
// GitHub. They are not writeable from a client script directly. To
// create not_found rows end-to-end we DO call the public v1 API — that
// path triggers the negative-cache marker write inside the route.
//
// All 20 fake owner/name pairs use a `zzz-mixed-fake-` prefix so an
// operator can grep for them later if needed. We pick 6-char random
// suffixes from a hand-rolled alphabet to make accidental collisions
// with a real repo vanishingly unlikely.

import { setTimeout as wait } from 'node:timers/promises';
import { PrismaClient } from '@prisma/client';

const BASE = process.env.BASE ?? 'http://localhost:5002';
const KEY = process.env.API_KEY ?? '';
const COOKIE = process.env.COOKIE ?? 'ghc_setup_done=1';

if (!KEY) {
  console.error(
    'FATAL: API_KEY env var is required — pass a real `ghc_live_*` key, e.g.\n' +
      '  API_KEY=ghc_live_xxx node scripts/load-100-mixed.mjs',
  );
  process.exit(1);
}

// 80 top-tier real repos. Curated subset of the load-500.mjs mega-list.
// Hand-picked to cover the same code paths / repo sizes that production
// will see (small docs, medium libraries, large framework repos).
const REAL_REPOS = [
  // JS / TS frontend (10)
  'facebook/react', 'vuejs/vue', 'angular/angular', 'sveltejs/svelte',
  'vuejs/core', 'nuxt/nuxt', 'remix-run/remix', 'preactjs/preact',
  'solidjs/solid', 'lit/lit',
  // Build tools (8)
  'microsoft/TypeScript', 'babel/babel', 'swc-project/swc', 'evanw/esbuild',
  'vitejs/vite', 'webpack/webpack', 'parcel-bundler/parcel', 'rollup/rollup',
  // Editors (8)
  'microsoft/vscode', 'JetBrains/intellij-community', 'JetBrains/kotlin',
  'VSCodium/vscodium', 'sublimehq/sublime_text', 'neovim/neovim',
  'zed-industries/zed', 'helix-editor/helix',
  // Python (10)
  'python/cpython', 'django/django', 'pallets/flask', 'fastapi/fastapi',
  'tiangolo/sqlmodel', 'encode/uvicorn', 'pydantic/pydantic',
  'sqlalchemy/sqlalchemy', 'pandas-dev/pandas', 'numpy/numpy',
  // ML (8)
  'pytorch/pytorch', 'tensorflow/tensorflow', 'keras-team/keras',
  'google/jax', 'huggingface/transformers', 'mlflow/mlflow',
  'ray-project/ray', 'apache/spark',
  // Go (8)
  'golang/go', 'gin-gonic/gin', 'gofiber/fiber', 'gohugoio/hugo',
  'spf13/cobra', 'traefik/traefik', 'etcd-io/etcd', 'hashicorp/vault',
  // Rust (8)
  'rust-lang/rust', 'tokio-rs/tokio', 'actix/actix-web', 'gfx-rs/wgpu',
  'bevyengine/bevy', 'seanmonstar/warp', 'serde-rs/serde', 'sharkdp/ripgrep',
  // Devops / observability (10)
  'kubernetes/kubernetes', 'k3s-io/k3s', 'docker/compose', 'moby/moby',
  'containers/podman', 'hashicorp/terraform', 'pulumi/pulumi',
  'grafana/grafana', 'prometheus/prometheus', 'elastic/elasticsearch',
  // Databases (10)
  'mongodb/mongo', 'redis/redis', 'memcached/memcached', 'apache/kafka',
  'apache/pulsar', 'rabbitmq/rabbitmq-server', 'ClickHouse/ClickHouse',
  'duckdb/duckdb', 'timescale/timescaledb', 'supabase/supabase',
];

// Sanity: 80 unique
const seenReal = new Set();
const realUnique = REAL_REPOS.filter((r) => {
  if (seenReal.has(r)) return false;
  seenReal.add(r);
  return true;
});
if (realUnique.length !== 80) {
  console.error(`FATAL: REAL_REPOS must have exactly 80 unique entries, got ${realUnique.length}`);
  process.exit(1);
}

// 20 fake-but-deterministic not_found pairs.
// Same prefix on both halves so they're easy to grep in
// /admin/refresh-jobs: `lastError LIKE '%not_found: zzz-mixed-fake-%'`
const FAKE_REPOS = [
  'zzz-mixed-fake-a1b2c3/zzz-mixed-fake-a1b2c3',
  'zzz-mixed-fake-d4e5f6/zzz-mixed-fake-d4e5f6',
  'zzz-mixed-fake-g7h8i9/zzz-mixed-fake-g7h8i9',
  'zzz-mixed-fake-j0k1l2/zzz-mixed-fake-j0k1l2',
  'zzz-mixed-fake-m3n4o5/zzz-mixed-fake-m3n4o5',
  'zzz-mixed-fake-p6q7r8/zzz-mixed-fake-p6q7r8',
  'zzz-mixed-fake-s9t0u1/zzz-mixed-fake-s9t0u1',
  'zzz-mixed-fake-v2w3x4/zzz-mixed-fake-v2w3x4',
  'zzz-mixed-fake-y5z6a7/zzz-mixed-fake-y5z6a7',
  'zzz-mixed-fake-b8c9d0/zzz-mixed-fake-b8c9d0',
  'zzz-mixed-fake-e2f3g4/zzz-mixed-fake-e2f3g4',
  'zzz-mixed-fake-h5i6j7/zzz-mixed-fake-h5i6j7',
  'zzz-mixed-fake-k8l9m0/zzz-mixed-fake-k8l9m0',
  'zzz-mixed-fake-n1o2q3/zzz-mixed-fake-n1o2q3',
  'zzz-mixed-fake-r4s5t6/zzz-mixed-fake-r4s5t6',
  'zzz-mixed-fake-u7v8w9/zzz-mixed-fake-u7v8w9',
  'zzz-mixed-fake-x0y1z2/zzz-mixed-fake-x0y1z2',
  'zzz-mixed-fake-a3b4c5/zzz-mixed-fake-a3b4c5',
  'zzz-mixed-fake-d6e7f8/zzz-mixed-fake-d6e7f8',
  'zzz-mixed-fake-g9h0i1/zzz-mixed-fake-g9h0i1',
];
if (FAKE_REPOS.length !== 20) {
  console.error(`FATAL: FAKE_REPOS must have exactly 20 entries, got ${FAKE_REPOS.length}`);
  process.exit(1);
}

const prisma = new PrismaClient();

async function getStats(label) {
  const [repos, jobsByStatus, reqLogs] = await Promise.all([
    prisma.repository.count(),
    prisma.refreshJob.groupBy({ by: ['status'], _count: true }),
    prisma.requestLog.count(),
  ]);
  const totalJobs = jobsByStatus.reduce((s, g) => s + g._count, 0);
  const failedJobs = jobsByStatus.find((g) => g.status === 'failed')?._count ?? 0;
  const notFoundJobs = await prisma.refreshJob.count({
    where: { lastError: { startsWith: 'not_found: 404' } },
  });
  console.log(
    `[${label}] repos=${repos} jobs=${totalJobs} failed=${failedJobs} not_found_jobs=${notFoundJobs} reqLogs=${reqLogs} (${jobsByStatus.map((g) => g.status + '=' + g._count).join(',')})`,
  );
}

async function probeOne(owner, name) {
  const url = `${BASE}/api/v1/repos/${owner}/${name}`;
  const t0 = Date.now();
  try {
    const r = await fetch(url, {
      headers: {
        'x-api-key': KEY,
        cookie: COOKIE,
        accept: 'application/json',
      },
    });
    const body = await r.text();
    let parsed = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      /* not json */
    }
    return {
      repo: `${owner}/${name}`,
      status: r.status,
      fetchStatus: parsed?.fetch_status ?? null,
      error: parsed?.error ?? null,
      ms: Date.now() - t0,
    };
  } catch (err) {
    return { repo: `${owner}/${name}`, status: 0, error: err.message, ms: Date.now() - t0 };
  }
}

async function main() {
  const T_OVERALL_START = Date.now();
  const allRepos = [...realUnique, ...FAKE_REPOS];
  console.log(
    `#total repos: ${allRepos.length} (real=${realUnique.length} fake=${FAKE_REPOS.length})`,
  );
  await getStats('BEFORE');

  console.log(`\n=== Phase 1: hammer ${allRepos.length} endpoints in parallel ===`);
  // Concurrency=4 to keep scheduler tick pressure sane — the dev server
  // ticks at SCHEDULER_TICK_MS=1000 (M32.7 default) and we want most
  // of the 100 to go through `lookupRepo` rather than the 429 path.
  const concurrency = 4;
  const results = [];
  const phaseStart = Date.now();
  for (let i = 0; i < allRepos.length; i += concurrency) {
    const batch = allRepos.slice(i, i + concurrency);
    const batchResults = await Promise.all(batch.map((r) => probeOne(...r.split('/'))));
    results.push(...batchResults);
    const last = batchResults.at(-1);
    console.log(
      `  batch ${Math.floor(i / concurrency) + 1}/${Math.ceil(allRepos.length / concurrency)} done — last: ${last?.status}/${last?.fetchStatus ?? last?.error ?? '?'}`,
    );
    await wait(150);
  }
  const phaseEnd = Date.now();

  // Phase 1 tally — split real vs fake so we can verify the 80/20 split.
  const byStatus = {};
  const byFetch = {};
  let realImmediate200 = 0;
  let realPending202 = 0;
  let fakeNotFound404 = 0;
  let fakeOther = 0;
  for (const r of results) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    if (r.fetchStatus) byFetch[r.fetchStatus] = (byFetch[r.fetchStatus] ?? 0) + 1;
    const isFake = r.repo.startsWith('zzz-mixed-fake-');
    if (isFake) {
      if (r.status === 404) fakeNotFound404++;
      else fakeOther++;
    } else {
      if (r.status === 200) realImmediate200++;
      if (r.status === 202) realPending202++;
    }
  }
  console.log('\n=== Phase 1 results ===');
  console.log('HTTP statuses:', byStatus);
  console.log('fetch_status:', byFetch);
  console.log(
    `real: ${realImmediate200} immediate-200 + ${realPending202} 202-pending = ${realImmediate200 + realPending202}/80 (expected 80 total)`,
  );
  console.log(
    `fake: ${fakeNotFound404} 404 + ${fakeOther} other = ${fakeNotFound404 + fakeOther}/20 (expected 20 total, all 404)`,
  );
  const totalMs = results.reduce((s, r) => s + (r.ms ?? 0), 0);
  console.log(
    `latency: total ${totalMs}ms, avg ${(totalMs / results.length).toFixed(1)}ms, max ${Math.max(...results.map((r) => r.ms ?? 0))}ms`,
  );
  console.log(
    `phase 1 wall-clock: ${((phaseEnd - phaseStart) / 1000).toFixed(1)}s`,
  );

  await getStats('AFTER PHASE 1');

  // Phase 2 — wait for scheduler to drain the pending 202s.
  // Real repos that hit cache (200) are already done. Real repos that
  // missed cache (202) need a scheduler tick each. Fake repos should
  // already be 404 by now (lookupRepo handled the negative cache in
  // Phase 1's response).
  console.log(`\n=== Phase 2: wait for scheduler drain (max 6 min) ===`);
  const pollStart = Date.now();
  let prevPending = -1;
  let lastReportSec = 0;
  for (let sec = 0; sec < 360; sec += 5) {
    await wait(5_000);
    const [pending, inProgress, done, failed, reposOk, notFound] = await Promise.all([
      prisma.refreshJob.count({ where: { status: 'pending' } }),
      prisma.refreshJob.count({ where: { status: 'in_progress' } }),
      prisma.refreshJob.count({ where: { status: 'done' } }),
      prisma.refreshJob.count({ where: { status: 'failed' } }),
      prisma.repository.count({ where: { fetchStatus: 'ok' } }),
      prisma.refreshJob.count({
        where: { lastError: { startsWith: 'not_found: 404' } },
      }),
    ]);
    if (
      sec === 0 ||
      pending !== prevPending ||
      sec - lastReportSec >= 30
    ) {
      const elapsed = ((Date.now() - pollStart) / 1000).toFixed(0);
      console.log(
        `  +${elapsed}s: pending=${pending} in_progress=${inProgress} done=${done} failed=${failed} repos_ok=${reposOk} not_found_jobs=${notFound}`,
      );
      prevPending = pending;
      lastReportSec = sec;
    }
    if (pending === 0 && inProgress === 0) {
      console.log('  queue drained — stopping wait early');
      break;
    }
  }

  // Phase 3 — verify the 80/20 split landed in the right tables.
  console.log(`\n=== Phase 3: verify 80/20 split in DB ===`);
  const [reposTotal, notFoundJobs, fakeJobs] = await Promise.all([
    prisma.repository.count(),
    prisma.refreshJob.count({ where: { lastError: { startsWith: 'not_found: 404' } } }),
    prisma.refreshJob.count({ where: { lastError: { contains: 'zzz-mixed-fake-' } } }),
  ]);
  console.log(`repositories (real only): ${reposTotal}`);
  console.log(`refresh_jobs with not_found: ${notFoundJobs}`);
  console.log(`refresh_jobs with not_found zzz-mixed-fake-*: ${fakeJobs}`);

  await getStats('FINAL');

  // Phase 4 — show 5 sample rows from each side so an operator can
  // sanity-check via /admin/repositories and /admin/refresh-jobs.
  console.log(`\n=== Phase 4: sample rows ===`);
  const sampleRepos = await prisma.repository.findMany({
    orderBy: { lastFetchedAt: 'desc' },
    take: 5,
    select: {
      owner: true,
      name: true,
      fetchStatus: true,
      stars: true,
      createdAt: true,
      lastFetchedAt: true,
    },
  });
  for (const r of sampleRepos) {
    const age = ((r.lastFetchedAt?.getTime() ?? 0) - r.createdAt.getTime()) / 1000;
    console.log(
      `  repo ${r.owner}/${r.name} fetchStatus=${r.fetchStatus} stars=${r.stars} created→fetched=${age.toFixed(1)}s`,
    );
  }
  const sampleFailed = await prisma.refreshJob.findMany({
    where: { lastError: { contains: 'zzz-mixed-fake-' } },
    orderBy: { updatedAt: 'desc' },
    take: 5,
    select: {
      owner: true,
      name: true,
      status: true,
      lastError: true,
      updatedAt: true,
    },
  });
  for (const j of sampleFailed) {
    console.log(
      `  failed ${j.owner}/${j.name} status=${j.status} lastError=${j.lastError?.slice(0, 80)}`,
    );
  }

  console.log(
    `\nTOTAL wall-clock: ${((Date.now() - T_OVERALL_START) / 1000).toFixed(1)}s`,
  );
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});