import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { AdminPagination } from '@/app/admin/_components/admin-pagination';
import { formatDateTime } from '@/lib/format/datetime';
import type { TimezoneId } from '@/lib/timezone/registry';
import type { AccessLogRow } from '@/lib/reports/access';

interface Props {
  rows: AccessLogRow[];
  total: number;
  limit: number;
  offset: number;
  tz: TimezoneId;
  extraSearch?: Record<string, string>;
}

/**
 * Paginated access log with source IP / submitted repo / hit-miss /
 * endpoint / key / latency / status. Rendered at the bottom of
 * /admin/access.
 */
export async function AccessLogsTable({
  rows,
  total,
  limit,
  offset,
  tz,
  extraSearch = {},
}: Props): Promise<ReactElement> {
  const t = await getTranslations('admin.access.logs');
  const tPag = await getTranslations('admin.common.pagination');

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="mb-4 text-lg font-semibold">
        {t('heading')}{' '}
        <span className="text-sm font-normal text-gray-500">
          ({total.toLocaleString()})
        </span>
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-gray-500">{t('empty')}</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="border-b border-gray-200 text-gray-500">
            <tr>
              <th className="py-2">{t('column.when')}</th>
              <th className="py-2">{t('column.ip')}</th>
              <th className="py-2">{t('column.endpoint')}</th>
              <th className="py-2">{t('column.key')}</th>
              <th className="py-2">{t('column.repo')}</th>
              <th className="py-2 text-right">{t('column.cache')}</th>
              <th className="py-2 text-right">{t('column.latency')}</th>
              <th className="py-2 text-right">{t('column.status')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id.toString()} className="border-b border-gray-100">
                <td className="py-2 font-mono text-xs text-gray-600">
                  {formatDateTime(r.createdAt, tz)}
                </td>
                <td className="py-2 font-mono text-xs">{r.ip ?? t('dash')}</td>
                <td className="py-2 font-mono text-xs">{r.endpoint}</td>
                <td className="py-2">
                  {r.keyName !== null ? (
                    <a
                      href={`/admin/api-keys/${r.keyId?.toString() ?? ''}`}
                      className="text-blue-600 hover:underline"
                    >
                      {r.keyName}
                    </a>
                  ) : (
                    <span className="text-gray-500">{t('anonymous')}</span>
                  )}
                </td>
                <td className="py-2 font-mono text-xs">
                  {r.repoRequested ?? t('dash')}
                </td>
                <td className="py-2 text-right">
                  <span
                    className={
                      r.cacheHit ? 'text-emerald-600' : 'text-gray-500'
                    }
                  >
                    {r.cacheHit ? t('hit') : t('miss')}
                  </span>
                </td>
                <td className="py-2 text-right tabular-nums">{r.durationMs} ms</td>
                <td className="py-2 text-right">
                  <span
                    className={
                      r.statusCode >= 400
                        ? 'font-semibold text-red-600'
                        : 'text-gray-700'
                    }
                  >
                    {r.statusCode}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <AdminPagination
        basePath="/admin/access"
        offset={offset}
        limit={limit}
        total={total}
        rowsOnPage={rows.length}
        extraSearch={extraSearch}
        label={tPag('showing', {
          start: total === 0 ? 0 : offset + 1,
          end: offset + rows.length,
          total,
        })}
      />
    </div>
  );
}
