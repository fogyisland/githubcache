import { logger } from '@/lib/logger';
import { env } from '@/lib/config/env';
import { runTick } from './tick';
import { recoverOrphanedInProgressJobs } from './lease';
import { coreSweep, releasesSweep, branchesSweep } from './sweep';
import { runWorkerTick } from '@/lib/webhooks/worker';
import { runDailyReportTick } from './cron-daily-report';
import { runWeeklyReportTick } from './cron-weekly-report';
import { runPruneGithubEventsTick } from './cron-prune-events';
import { runPruneRequestLogTick } from './cron-prune-request-log';
import { runPruneRefreshJobsTick } from './cron-prune-refresh-jobs';
import {
  pauseRefreshTick,
  resumeRefreshTick,
  setRefreshTickFn,
} from './refresh-tick';

// Re-export pause/resume state helpers. Defined in `./state` to avoid a
// circular import with `./tick` (which imports `isPaused`).
export { pause, resume, isPaused, getPausedAt } from './state';

// Re-export refresh-tick interval controls so existing call sites
// (`runTick` in `./tick` and admin pages) can import from `@/lib/scheduler`.
// Internally they live in `./refresh-tick` to break a circular dep.
export { pauseRefreshTick, resumeRefreshTick } from './refresh-tick';

interface SchedulerHandle {
  stop(): void;
}

let activeHandle: SchedulerHandle | null = null;

/**
 * Start the in-process scheduler. Sets up intervals:
 *  - tick: every SCHEDULER_TICK_MS (default 60s) — drain the refresh_jobs queue
 *  - M27.5: per-facet sweeps on their own cadences (or legacy single
 *    sweep if M27_REFRESH_BY_KIND=false)
 *  - webhook worker: every WEBHOOK_WORKER_TICK_MS (default 15s) — deliver due webhooks
 *
 * Returns a handle with `stop()` to halt all intervals. Production wiring
 * (SIGTERM/SIGINT → stop()) is in src/server.ts (M5.6).
 *
 * If SCHEDULER_ENABLED=false, this is a no-op and returns a noop handle.
 *
 * Singleton: calling startScheduler twice without stopping returns the same
 * handle (the second call is a no-op, logs a warning).
 *
 * Test setup: set SCHEDULER_ENABLED=false (and override tick interval to a
 * large value) to prevent the scheduler from actually starting during tests.
 * Use vi.stubEnv('SCHEDULER_ENABLED', 'false') in test setup.
 */
export function startScheduler(): SchedulerHandle {
  if (activeHandle) {
    logger.warn('scheduler already started; returning existing handle');
    return activeHandle;
  }

  if (!env.SCHEDULER_ENABLED) {
    logger.info('scheduler disabled via SCHEDULER_ENABLED=false');
    activeHandle = { stop: () => { /* noop */ } };
    return activeHandle;
  }

  // M42 — recover jobs orphaned by a previous process. A deploy / crash
  // leaves the in-flight rows in `in_progress` with no live lease; without
  // this they would never be picked up again (the claim path used to
  // select `status = 'pending'` only). Fire-and-forget so a slow DB never
  // delays the scheduler start — the first tick re-checks anyway.
  recoverOrphanedInProgressJobs()
    .then((count) => {
      if (count > 0) {
        logger.warn(
          { count },
          'recovered orphaned in_progress refresh jobs from a previous process',
        );
      }
    })
    .catch((e: unknown) => {
      logger.error({ err: e }, 'failed to recover orphaned in_progress refresh jobs');
    });

  // M22.2 — the refresh-tick interval lives in `./refresh-tick` so it can be
  // fully clearInterval'd during rate-limit auto-pause. Inject the runTick
  // reference and start the interval.
  setRefreshTickFn(runTick);
  resumeRefreshTick();

  // M27.5 — per-facet sweeps. When M27_REFRESH_BY_KIND=true, three
  // timers run on their own cadences (defaults 24h/24h/7d). When false
  // (the production default today), the legacy single-sweep timer runs.
  const sweepIntervals: ReturnType<typeof setInterval>[] = [];
  if (env.M27_REFRESH_BY_KIND) {
    sweepIntervals.push(
      setInterval(() => {
        releasesSweep().catch((e: unknown) => {
          logger.error({ err: e, facet: 'releases' }, 'sweep failed');
        });
      }, env.SCHEDULER_RELEASES_SWEEP_HOURS * 3_600_000),
    );
    sweepIntervals.push(
      setInterval(() => {
        branchesSweep().catch((e: unknown) => {
          logger.error({ err: e, facet: 'branches' }, 'sweep failed');
        });
      }, env.SCHEDULER_BRANCHES_SWEEP_HOURS * 3_600_000),
    );
    sweepIntervals.push(
      setInterval(() => {
        coreSweep().catch((e: unknown) => {
          logger.error({ err: e, facet: 'core' }, 'sweep failed');
        });
      }, env.SCHEDULER_CORE_SWEEP_HOURS * 3_600_000),
    );
  } else {
    // Legacy single-sweep timer. Runs every NIGHTLY_SWEEP_INTERVAL_MS
    // (default 24h) and enqueues a `core` job for every ok repo.
    sweepIntervals.push(
      setInterval(() => {
        coreSweep().catch((e: unknown) => {
          logger.error({ err: e }, 'nightlySweep failed');
        });
      }, env.NIGHTLY_SWEEP_INTERVAL_MS),
    );
  }

  // M14.6 — webhook delivery worker. Runs alongside the refresh tick on
  // its own cadence (default 15s — faster than refresh because deliveries
  // can be queued at any moment via the audit-write hook). Processes up to
  // BATCH_SIZE due deliveries per tick serially.
  const webhookWorkerInterval = setInterval(() => {
    runWorkerTick(env.WEBHOOK_WORKER_BATCH_SIZE).catch((e: unknown) => {
      logger.error({ err: e }, 'webhook runWorkerTick failed');
    });
  }, env.WEBHOOK_WORKER_TICK_MS);

  // M25 — daily report cron. The default 5-minute cadence ensures the
  // 00:00–00:04 UTC window fires exactly once per day (in normal ops).
  const dailyReportInterval = setInterval(() => {
    runDailyReportTick().catch((e: unknown) => {
      logger.error({ err: e }, 'daily report tick failed');
    });
  }, env.EMAIL_DAILY_REPORT_INTERVAL_MS);
  dailyReportInterval.unref?.();

  // M25 — weekly report cron (Monday 00:10 UTC). The default 60-min
  // cadence still hits the 5-min window once per week.
  const weeklyReportInterval = setInterval(() => {
    runWeeklyReportTick().catch((e: unknown) => {
      logger.error({ err: e }, 'weekly report tick failed');
        });
  }, env.EMAIL_WEEKLY_REPORT_INTERVAL_MS);
  weeklyReportInterval.unref?.();

  // M32.7.6 — prune github_request_events older than 7 days. Fires at
  // 00:05..00:09 UTC; default cadence 5min = 1 hit/day in the window.
  const pruneEventsInterval = setInterval(() => {
    runPruneGithubEventsTick().catch((e: unknown) => {
      logger.error({ err: e }, 'prune github events tick failed');
    });
  }, env.PRUNE_GITHUB_REQUEST_EVENTS_INTERVAL_MS);
  pruneEventsInterval.unref?.();

  // M35 — prune request_log error rows older than 7 days. 00:15..00:19
  // UTC window (15min after github_request_events prune).
  const pruneRequestLogInterval = setInterval(() => {
    runPruneRequestLogTick().catch((e: unknown) => {
      logger.error({ err: e }, 'prune request_log tick failed');
    });
  }, env.PRUNE_REQUEST_LOG_INTERVAL_MS);
  pruneRequestLogInterval.unref?.();

  // M39 perf — prune refresh_jobs terminal rows (done >7d, failed >14d).
  // 00:25..00:29 UTC window (after the other prunes).
  const pruneRefreshJobsInterval = setInterval(() => {
    runPruneRefreshJobsTick().catch((e: unknown) => {
      logger.error({ err: e }, 'prune refresh_jobs tick failed');
    });
  }, env.PRUNE_REQUEST_LOG_INTERVAL_MS);
  pruneRefreshJobsInterval.unref?.();

  // Don't keep the process alive solely for these timers (in case Next.js exits)
  sweepIntervals.forEach((i) => i.unref?.());
  webhookWorkerInterval.unref?.();

  logger.info(
    {
      tickMs: env.SCHEDULER_TICK_MS,
      perFacet: env.M27_REFRESH_BY_KIND,
      releasesSweepHours: env.SCHEDULER_RELEASES_SWEEP_HOURS,
      branchesSweepHours: env.SCHEDULER_BRANCHES_SWEEP_HOURS,
      coreSweepHours: env.SCHEDULER_CORE_SWEEP_HOURS,
      webhookWorkerMs: env.WEBHOOK_WORKER_TICK_MS,
      webhookWorkerBatch: env.WEBHOOK_WORKER_BATCH_SIZE,
      dailyReportMs: env.EMAIL_DAILY_REPORT_INTERVAL_MS,
      weeklyReportMs: env.EMAIL_WEEKLY_REPORT_INTERVAL_MS,
    },
    'scheduler started',
  );

  activeHandle = {
    stop: () => {
      pauseRefreshTick();
      sweepIntervals.forEach((i) => clearInterval(i));
      clearInterval(webhookWorkerInterval);
      clearInterval(dailyReportInterval);
      clearInterval(weeklyReportInterval);
      clearInterval(pruneEventsInterval);
      clearInterval(pruneRequestLogInterval);
      clearInterval(pruneRefreshJobsInterval);
      activeHandle = null;
      logger.info('scheduler stopped');
    },
  };
  return activeHandle;
}

/** Test helper — stops the singleton if started. */
export function stopScheduler(): void {
  activeHandle?.stop();
}
