import type { ReactElement } from 'react';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { collectV1Status } from '@/lib/api-docs/v1-status';
import { countRecentActionableFailures } from '@/lib/db/refresh-jobs';
import { formatDateTime } from '@/lib/format/datetime';

/**
 * /status — public service health dashboard.
 *
 * Built on top of `collectV1Status()` (same data the JSON API exposes),
 * but rendered as a rich UI: large overall-state banner + 4 colored
 * cards (Database, Tokens, Queue, Repositories) + version strip. Each
 * field is a deep link to the raw /api/v1/status JSON for users who
 * want to inspect the wire format.
 *
 * The DB-down path renders a degraded card instead of failing the page,
 * so an outage still gives operators + visitors a clear "the service is
 * down" signal rather than a 500.
 */
export const dynamic = 'force-dynamic';

/**
 * A service is "degraded" when any one of these fails. The failed-job
 * signal is a 24h window that excludes negatively cached `not_found:`
 * rows (`countRecentActionableFailures`); the raw lifetime `queue.failed`
 * counter is still displayed on the queue card, clearly labelled as
 * cumulative, but it does not drive the verdict — otherwise one old
 * outage would keep the banner degraded forever.
 */
const FAILED_JOBS_THRESHOLD = 5;
const FAILED_JOBS_WINDOW_MS = 24 * 60 * 60_000;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('status.meta');
  return { title: t('title'), description: t('description') };
}

export default async function StatusPage(): Promise<ReactElement> {
  const t = await getTranslations('status');
  const status = await collectV1Status();

  if (status === null) {
    return (
      <main className="mx-auto max-w-5xl px-4 py-10 ghc-fade-up">
        <header className="mb-8">
          <p className="ghc-eyebrow">{t('eyebrow')}</p>
          <h1 className="mt-2 text-3xl font-semibold">{t('headingDegraded')}</h1>
          <p className="mt-2 ghc-text-muted">{t('subtitle')}</p>
        </header>
        <DegradedBanner tDegraded={t('degraded')} />
      </main>
    );
  }

  // Recent failures are the health signal (see FAILED_JOBS_THRESHOLD).
  // The query is best-effort: if the DB just went away between
  // collectV1Status() and here, `null` simply omits this reason rather
  // than crashing a page whose whole job is surviving outages.
  const recentFailures = await countRecentActionableFailures(
    new Date(Date.now() - FAILED_JOBS_WINDOW_MS),
  ).catch(() => null);

  const driftBad = status.drift !== null && !status.drift.ok;
  const failuresExceeded =
    recentFailures !== null && recentFailures >= FAILED_JOBS_THRESHOLD;
  const allOk =
    status.db === 'up' &&
    !status.scheduler.paused &&
    status.tokens.active > 0 &&
    !failuresExceeded &&
    !driftBad;
  const degraded = !allOk;

  // Collect the specific conditions that made the service degraded so the
  // banner can say WHY instead of just "degraded" — an operator staring at
  // "已降级" with no reason has to guess (the original complaint that
  // started this investigation). Evaluated from the same fields as
  // `allOk`, so the list can never disagree with the banner.
  const degradedReasons: { key: string; values?: Record<string, string | number> }[] = [];
  if (status.db !== 'up') degradedReasons.push({ key: 'dbDown' });
  if (status.scheduler.paused) degradedReasons.push({ key: 'schedulerPaused' });
  if (status.tokens.active === 0) degradedReasons.push({ key: 'noTokens' });
  if (driftBad) degradedReasons.push({ key: 'drift' });
  if (failuresExceeded && recentFailures !== null) {
    degradedReasons.push({
      key: 'failedJobs',
      values: { count: recentFailures, threshold: FAILED_JOBS_THRESHOLD },
    });
  }
  const repoErrorPct =
    status.repositories.total > 0
      ? Math.round((status.repositories.error / status.repositories.total) * 100)
      : 0;

  return (
    <main className="mx-auto max-w-5xl px-4 py-10 ghc-fade-up">
      <header className="mb-8 flex items-end justify-between gap-4 flex-wrap">
        <div>
          <p className="ghc-eyebrow">{t('eyebrow')}</p>
          <h1 className="mt-2 text-3xl font-semibold">
            {degraded ? t('headingDegraded') : t('heading')}
          </h1>
          <p className="mt-2 ghc-text-muted">{t('subtitle')}</p>
        </div>
        <a href="/api/v1/status" className="ghc-btn-secondary ghc-btn-sm">
          {t('rawJson')} →
        </a>
      </header>

      {/* Overall state banner */}
      <section
        aria-label={t('overallAria')}
        className={`ghc-status-banner ${degraded ? 'ghc-status-banner-degraded' : 'ghc-status-banner-ok'}`}
      >
        <span
          className="ghc-status-dot"
          data-variant={degraded ? 'warn' : 'ok'}
          aria-hidden="true"
        />
        <div>
          <p className="ghc-status-banner-label">
            {degraded ? t('overallDegraded') : t('overallOk')}
          </p>
          <p className="ghc-status-banner-meta">
            {t('checkedAt', {
              time: `${formatDateTime(status.timestamp, 'UTC')} UTC`,
            })}
          </p>
          {degraded && degradedReasons.length > 0 ? (
            <ul className="ghc-status-banner-reasons">
              {degradedReasons.map((reason) => (
                <li key={reason.key}>
                  {reason.values
                    ? t(`reasons.${reason.key}`, reason.values)
                    : t(`reasons.${reason.key}`)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </section>

      {/* 4 status cards in a responsive grid */}
      <section
        aria-label={t('cardsAria')}
        className="mt-6 grid gap-4 sm:grid-cols-2"
      >
        <DatabaseCard t={t} status={status} />
        <SchedulerCard t={t} status={status} />
        <TokensCard t={t} status={status} />
        <QueueCard t={t} status={status} />
      </section>

      {/* Repositories card spans full width — more data + a small inline bar */}
      <section className="mt-4 ghc-card p-5" aria-label={t('reposAria')}>
        <header className="flex items-baseline justify-between">
          <h2 className="text-lg font-semibold">{t('repos.heading')}</h2>
          <span className="text-sm ghc-text-muted">
            {t('repos.total', { count: status.repositories.total })}
          </span>
        </header>
        <div className="mt-4 flex h-3 w-full overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--color-ink)_8%,transparent)]">
          <RepoBarSegment
            variant="ok"
            count={status.repositories.ok}
            total={status.repositories.total}
          />
          <RepoBarSegment
            variant="not_found"
            count={status.repositories.not_found}
            total={status.repositories.total}
          />
          <RepoBarSegment
            variant="forbidden"
            count={status.repositories.forbidden}
            total={status.repositories.total}
          />
          <RepoBarSegment
            variant="error"
            count={status.repositories.error}
            total={status.repositories.total}
          />
        </div>
        <ul className="mt-4 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <RepoLegend
            variant="ok"
            label={t('repos.ok')}
            count={status.repositories.ok}
          />
          <RepoLegend
            variant="not_found"
            label={t('repos.notFound')}
            count={status.repositories.not_found}
          />
          <RepoLegend
            variant="forbidden"
            label={t('repos.forbidden')}
            count={status.repositories.forbidden}
          />
          <RepoLegend
            variant="error"
            label={t('repos.error', { pct: repoErrorPct })}
            count={status.repositories.error}
          />
        </ul>
      </section>

      {/* Current-state card. This used to render a 90-day bar chart that
          was synthesized from the current snapshot (all 90 cells shared
          today's verdict) — visually convincing but not real history.
          No daily-uptime table is persisted, so the card states the
          current state explicitly instead of fabricating a trend. */}
      <section className="mt-4 ghc-card p-5" aria-label={t('uptime.heading')}>
        <header className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{t('uptime.heading')}</h2>
          <span
            className="ghc-chip-status"
            data-variant={degraded ? 'warn' : 'ok'}
          >
            {degraded ? t('uptime.fail') : t('uptime.ok')}
          </span>
        </header>
        <p className="mt-2 text-sm ghc-text-muted">{t('uptime.note')}</p>
      </section>

      {/* Footer with version + tip */}
      <footer className="mt-8 grid gap-3 sm:grid-cols-2 text-sm ghc-text-muted">
        <p>
          {t('version.commit', { commit: status.version.commit })}
          <br />
          {t('version.startedAt', {
            time: `${formatDateTime(status.version.startedAt, 'UTC')} UTC`,
          })}
        </p>
        <p>
          {t('version.node', { node: status.version.nodeVersion })}
          <br />
          {t('version.refresh')}
        </p>
      </footer>
    </main>
  );
}

function DegradedBanner({ tDegraded }: { tDegraded: string }): ReactElement {
  return (
    <div className="ghc-alert-danger" role="alert">
      <p className="font-semibold">{tDegraded}</p>
    </div>
  );
}

function DatabaseCard({
  t,
  status,
}: {
  t: Awaited<ReturnType<typeof getTranslations>>;
  status: NonNullable<Awaited<ReturnType<typeof collectV1Status>>>;
}): ReactElement {
  const up = status.db === 'up';
  return (
    <article className="ghc-card p-5">
      <header className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">{t('db.heading')}</h2>
        <span className="ghc-chip-status" data-variant={up ? 'ok' : 'danger'}>
          {up ? t('db.up') : t('db.down')}
        </span>
      </header>
      <p className="mt-2 text-sm ghc-text-muted">{t('db.body')}</p>
    </article>
  );
}

function SchedulerCard({
  t,
  status,
}: {
  t: Awaited<ReturnType<typeof getTranslations>>;
  status: NonNullable<Awaited<ReturnType<typeof collectV1Status>>>;
}): ReactElement {
  const paused = status.scheduler.paused;
  return (
    <article className="ghc-card p-5">
      <header className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">{t('scheduler.heading')}</h2>
        <span className="ghc-chip-status" data-variant={paused ? 'warn' : 'ok'}>
          {paused ? t('scheduler.paused') : t('scheduler.running')}
        </span>
      </header>
      <p className="mt-2 text-sm ghc-text-muted">
        {paused ? t('scheduler.pausedBody') : t('scheduler.runningBody')}
      </p>
    </article>
  );
}

function TokensCard({
  t,
  status,
}: {
  t: Awaited<ReturnType<typeof getTranslations>>;
  status: NonNullable<Awaited<ReturnType<typeof collectV1Status>>>;
}): ReactElement {
  const noTokens = status.tokens.active === 0;
  return (
    <article className="ghc-card p-5">
      <header className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">{t('tokens.heading')}</h2>
        <span
          className="ghc-chip-status"
          data-variant={noTokens ? 'danger' : status.tokens.exhausted > 0 ? 'warn' : 'ok'}
        >
          {t('tokens.active', { count: status.tokens.active })}
        </span>
      </header>
      <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
        <Stat label={t('tokens.exhausted')} value={String(status.tokens.exhausted)} />
        <Stat label={t('tokens.total')} value={String(status.tokens.total)} />
      </dl>
      <p className="mt-3 text-xs ghc-text-muted">{t('tokens.source')}</p>
    </article>
  );
}

function QueueCard({
  t,
  status,
}: {
  t: Awaited<ReturnType<typeof getTranslations>>;
  status: NonNullable<Awaited<ReturnType<typeof collectV1Status>>>;
}): ReactElement {
  const stuck = status.queue.pending > 0 && status.queue.in_progress === 0 && !status.scheduler.paused;
  return (
    <article className="ghc-card p-5">
      <header className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">{t('queue.heading')}</h2>
        <span
          className="ghc-chip-status"
          data-variant={stuck ? 'warn' : 'ok'}
        >
          {t('queue.pending', { count: status.queue.pending })}
        </span>
      </header>
      <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
        <Stat label={t('queue.inProgress')} value={String(status.queue.in_progress)} />
        <Stat label={t('queue.failed')} value={String(status.queue.failed)} />
        <Stat label={t('queue.done24h')} value={String(status.queue.done)} />
        <Stat label={t('queue.empty')} value={status.queue.pending === 0 ? '✓' : '—'} />
      </dl>
    </article>
  );
}

function Stat({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide ghc-text-muted">{label}</dt>
      <dd className="text-lg font-semibold">{value}</dd>
    </div>
  );
}

function RepoBarSegment({
  variant,
  count,
  total,
}: {
  variant: 'ok' | 'not_found' | 'forbidden' | 'error';
  count: number;
  total: number;
}): ReactElement | null {
  if (count === 0 || total === 0) return null;
  const pct = (count / total) * 100;
  return (
    <div
      className="h-full"
      style={{
        width: `${pct}%`,
        background: `var(--color-${variant === 'not_found' ? 'ink-muted' : variant === 'forbidden' ? 'warn' : variant}, color-mix(in srgb, var(--color-${variant === 'not_found' ? 'ink-muted' : variant === 'forbidden' ? 'warn' : variant}) ${variant === 'ok' ? '70' : '40'}%, transparent)`,
      }}
      title={`${variant}: ${count}`}
    />
  );
}

function RepoLegend({
  variant,
  label,
  count,
}: {
  variant: 'ok' | 'not_found' | 'forbidden' | 'error';
  label: string;
  count: number;
}): ReactElement {
  return (
    <li className="flex items-center gap-2">
      <span
        className="ghc-chip-status"
        data-variant={
          variant === 'ok'
            ? 'ok'
            : variant === 'forbidden'
            ? 'warn'
            : variant === 'error'
            ? 'danger'
            : 'neutral'
        }
      >
        {count}
      </span>
      <span>{label}</span>
    </li>
  );
}
