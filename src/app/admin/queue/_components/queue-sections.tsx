import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { formatDateTime } from '@/lib/format/datetime';
import type { TimezoneId } from '@/lib/timezone/registry';
import { QueueJobActions } from './queue-job-actions';
import { QueueBulkButton } from './queue-bulk-button';

export interface QueueJobRow {
  id: string;
  // M31 — repositoryId may be null (queue-on-miss, no repositories row).
  repositoryId: string | null;
  // M31 — owner/name live directly on the RefreshJob row.
  owner: string;
  name: string;
  priority: number;
  scheduledFor: string;
  attempts: number;
  updatedAt: string;
  lastError: string | null;
}

interface Props {
  inProgress: QueueJobRow[];
  done24h: QueueJobRow[];
  failed24h: QueueJobRow[];
  /**
   * True totals from `getQueueCounts()`. The row arrays are capped at 50
   * by the caller, so rendering `rows.length` in a section header
   * under-reports once a status exceeds the cap (the same bug the KPI
   * strip had: 770 stuck jobs displayed as "50").
   */
  totals: { inProgress: number; done: number; failed: number };
  tz: TimezoneId;
}

const STATUS_LABEL_KEY: Record<'inProgress' | 'done' | 'failed', string> = {
  inProgress: 'inProgressHeading',
  done: 'doneHeading',
  failed: 'failedHeading',
};

/**
 * Three status sections stacked vertically for /admin/queue (M20.7,
 * M30 task 4). Pending jobs now render as a card grid above via
 * `AdminJobCardGrid` — this component handles the in_progress / done /
 * failed tables. Each capped at 50 rows by the caller. Each row shows:
 *   job id · owner/name · priority · scheduled/updated · attempts · last error
 */
export async function QueueSections({
  inProgress,
  done24h,
  failed24h,
  totals,
  tz,
}: Props): Promise<ReactElement> {
  const t = await getTranslations('admin.queue.sections');

  const sections: Array<{
    key: 'inProgress' | 'done' | 'failed';
    status: 'in_progress' | 'done' | 'failed';
    rows: QueueJobRow[];
    total: number;
    when: 'updated';
  }> = [
    { key: 'inProgress', status: 'in_progress', rows: inProgress, total: totals.inProgress, when: 'updated' },
    { key: 'done', status: 'done', rows: done24h, total: totals.done, when: 'updated' },
    { key: 'failed', status: 'failed', rows: failed24h, total: totals.failed, when: 'updated' },
  ];

  return (
    <div className="space-y-4">
      {sections.map((s) => (
        <QueueSection
          key={s.key}
          title={t(STATUS_LABEL_KEY[s.key])}
          status={s.status}
          rows={s.rows}
          total={s.total}
          when={s.when}
          tz={tz}
          t={t}
        />
      ))}
    </div>
  );
}

interface SectionProps {
  title: string;
  status: 'in_progress' | 'done' | 'failed';
  rows: QueueJobRow[];
  total: number;
  when: 'scheduled' | 'updated';
  tz: TimezoneId;
  t: Awaited<ReturnType<typeof getTranslations<'admin.queue.sections'>>>;
}

async function QueueSection({
  title,
  status,
  rows,
  total,
  when,
  tz,
  t,
}: SectionProps): Promise<ReactElement> {
  const truncate = (s: string | null, n: number): string =>
    s === null
      ? t('dash')
      : s.length > n
        ? `${s.slice(0, n)}…`
        : s;
  const fmtTs = (iso: string): string => formatDateTime(iso, tz);

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold">
        <span>
          {title}{' '}
          <span className="text-sm font-normal text-gray-500">
            ({total.toLocaleString()})
          </span>
        </span>
        {status === 'in_progress' && total > 0 ? (
          <QueueBulkButton action="retry-in-progress" />
        ) : null}
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-gray-500">{t('empty')}</p>
      ) : (
        <div className="overflow-x-auto">
          {total > rows.length ? (
            <p className="mb-2 text-xs text-gray-500">
              {t('showingCapped', { shown: rows.length, total })}
            </p>
          ) : null}
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 text-gray-500">
              <tr>
                <th className="py-2">{t('column.id')}</th>
                <th className="py-2">{t('column.repo')}</th>
                <th className="py-2 text-right">{t('column.priority')}</th>
                <th className="py-2 text-right">
                  {when === 'scheduled' ? t('column.scheduled') : t('column.updated')}
                </th>
                <th className="py-2 text-right">{t('column.attempts')}</th>
                <th className="py-2">{t('column.error')}</th>
                <th className="py-2">{t('column.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-gray-100">
                  <td className="py-2 font-mono text-xs">#{r.id}</td>
                  <td className="py-2 font-mono text-xs">
                    {r.owner}/{r.name}
                  </td>
                  <td className="py-2 text-right">{r.priority}</td>
                  <td className="py-2 text-right font-mono text-xs">
                    {fmtTs(when === 'scheduled' ? r.scheduledFor : r.updatedAt)}
                  </td>
                  <td className="py-2 text-right">{r.attempts}</td>
                  <td className="py-2 font-mono text-xs text-gray-600">
                    {truncate(r.lastError, 80)}
                  </td>
                  <td className="py-2 align-top">
                    {status === 'done' ? (
                      <span className="text-xs text-gray-400">{t('dash')}</span>
                    ) : (
                      <QueueJobActions
                        jobId={r.id}
                        status={status}
                        lastError={r.lastError}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}