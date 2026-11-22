import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { AdminJobActionButton } from './admin-job-action-button';
import { formatTime } from '@/lib/format/datetime';
import type { TimezoneId } from '@/lib/timezone/registry';

interface JobRow {
  id: bigint;
  // M31 — repositoryId may be null (queue-on-miss, no repositories row).
  // Carried in the type for downstream consumers; the card render doesn't
  // touch it directly.
  repositoryId: bigint | null;
  status: string;
  attempts: number;
  createdAt: Date;
  lastError: string | null;
  // M31 — owner/name live directly on the RefreshJob row (the relation
  // to `repositories` was dropped in Task 1).
  owner: string;
  name: string;
}

interface Props {
  job: JobRow;
  userTz: TimezoneId;
}

/**
 * Server component — one refresh-job card for the /admin/queue grid.
 *
 * The brief calls for cards instead of tables so each pending job can
 * show repository name, status, attempts, enqueued timestamp, and the
 * last error inline without forcing the admin to scroll a wide table
 * on a narrow viewport. The component stays a server component (the
 * page passes already-fetched data) and only the inline action buttons
 * are client islands.
 *
 * `createdAt` is the proxy for `enqueuedAt` — the model does not store
 * a separate enqueue timestamp; `scheduledFor` would have been the
 * other candidate but defaults to scheduledFor = createdAt for
 * immediate jobs and can be backdated by the scheduler.
 */
export async function AdminJobCard({ job, userTz }: Props): Promise<ReactElement> {
  const t = await getTranslations('admin.queue.card');
  const ageMs = Date.now() - job.createdAt.getTime();
  const ageMin = Math.round(ageMs / 60000);
  const repoFullName = `${job.owner}/${job.name}`;
  const jobIdStr = job.id.toString();

  // M40 — a `not_found:` lastError is the M32.7.9 negative cache: GitHub
  // answered 404/410, so the repo is gone (or private). Retrying it can
  // only produce the same 404, and the API refuses it with a 409. Hide
  // the Retry button so the operator isn't invited into a dead end, and
  // explain why instead of silently dropping the control.
  const isNegativeCached =
    typeof job.lastError === 'string' && job.lastError.startsWith('not_found:');
  const canRetry = !isNegativeCached;

  return (
    <article className="ghc-admin-job-card" data-status={job.status}>
      <header className="ghc-admin-job-card-head">
        <h3 className="ghc-admin-job-card-repo">
          <code className="ghc-admin-mono">{repoFullName}</code>
        </h3>
        <span className="ghc-admin-job-card-age">
          {ageMin <= 0 ? t('ageNow') : t('ageMin', { min: ageMin })}
        </span>
      </header>
      <dl className="ghc-admin-job-card-meta">
        <div>
          <dt>{t('status')}</dt>
          <dd>
            <span className={`ghc-admin-chip ghc-admin-chip-${job.status === 'pending' ? 'info' : job.status === 'in_progress' ? 'warn' : job.status === 'failed' ? 'danger' : 'neutral'}`}>
              {job.status}
            </span>
          </dd>
        </div>
        <div>
          <dt>{t('attempts')}</dt>
          <dd>{job.attempts}</dd>
        </div>
        <div>
          <dt>{t('enqueued')}</dt>
          <dd>{formatTime(job.createdAt, userTz)}</dd>
        </div>
      </dl>
      {job.lastError ? (
        <p className="ghc-admin-job-card-error">{job.lastError}</p>
      ) : null}
      {isNegativeCached ? (
        <p className="ghc-admin-job-card-note">{t('negativeCachedNote')}</p>
      ) : null}
      <footer className="ghc-admin-job-card-actions">
        {canRetry ? (
          <AdminJobActionButton jobId={jobIdStr} action="retry" />
        ) : null}
        <AdminJobActionButton jobId={jobIdStr} action="cancel" />
      </footer>
    </article>
  );
}
