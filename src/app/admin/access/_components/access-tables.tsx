import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { formatDateTime } from '@/lib/format/datetime';
import type { TimezoneId } from '@/lib/timezone/registry';
import {
  UNKNOWN_SOURCE_LABEL,
  type AccessEndpointRow,
  type AccessIpRow,
  type AccessRepoRow,
} from '@/lib/reports/access';

interface IpProps {
  rows: AccessIpRow[];
  tz: TimezoneId;
}

export async function TopAccessIpsTable({ rows, tz }: IpProps): Promise<ReactElement> {
  const t = await getTranslations('admin.access.ips');
  const tRoot = await getTranslations('admin.access');
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="mb-4 text-lg font-semibold">{t('heading')}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-gray-500">{t('empty')}</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="border-b border-gray-200 text-gray-500">
            <tr>
              <th className="py-2">{t('column.source')}</th>
              <th className="py-2 text-right">{t('column.requests')}</th>
              <th className="py-2 text-right">{t('column.hitRate')}</th>
              <th className="py-2 text-right">{t('column.lastSeen')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.source} className="border-b border-gray-100">
                <td className="py-2 font-mono text-xs">
                  {r.source === UNKNOWN_SOURCE_LABEL ? tRoot('unknownSource') : r.source}
                </td>
                <td className="py-2 text-right tabular-nums">{r.requestCount.toLocaleString()}</td>
                <td className="py-2 text-right tabular-nums">{(r.hitRate * 100).toFixed(1)}%</td>
                <td className="py-2 text-right font-mono text-xs text-gray-500">
                  {formatDateTime(r.lastSeen, tz)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

interface EndpointProps {
  rows: AccessEndpointRow[];
}

export async function AccessEndpointsTable({ rows }: EndpointProps): Promise<ReactElement> {
  const t = await getTranslations('admin.access.endpoints');
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="mb-4 text-lg font-semibold">{t('heading')}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-gray-500">{t('empty')}</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="border-b border-gray-200 text-gray-500">
            <tr>
              <th className="py-2">{t('column.endpoint')}</th>
              <th className="py-2 text-right">{t('column.requests')}</th>
              <th className="py-2 text-right">{t('column.hitRate')}</th>
              <th className="py-2 text-right">{t('column.errors')}</th>
              <th className="py-2 text-right">{t('column.avgLatency')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.endpoint} className="border-b border-gray-100">
                <td className="py-2 font-mono text-xs">{r.endpoint}</td>
                <td className="py-2 text-right tabular-nums">{r.requestCount.toLocaleString()}</td>
                <td className="py-2 text-right tabular-nums">{(r.hitRate * 100).toFixed(1)}%</td>
                <td
                  className={`py-2 text-right tabular-nums ${
                    r.errors > 0 ? 'font-semibold text-red-600' : ''
                  }`}
                >
                  {r.errors.toLocaleString()}
                </td>
                <td className="py-2 text-right tabular-nums">{Math.round(r.avgDurationMs)} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

interface RepoProps {
  rows: AccessRepoRow[];
  tz: TimezoneId;
}

export async function TopAccessReposTable({ rows, tz }: RepoProps): Promise<ReactElement> {
  const t = await getTranslations('admin.access.repos');
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="mb-4 text-lg font-semibold">{t('heading')}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-gray-500">{t('empty')}</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="border-b border-gray-200 text-gray-500">
            <tr>
              <th className="py-2">{t('column.repo')}</th>
              <th className="py-2 text-right">{t('column.requests')}</th>
              <th className="py-2 text-right">{t('column.hitRate')}</th>
              <th className="py-2 text-right">{t('column.lastSeen')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.repo} className="border-b border-gray-100">
                <td className="py-2 font-mono text-xs">{r.repo}</td>
                <td className="py-2 text-right tabular-nums">{r.requestCount.toLocaleString()}</td>
                <td className="py-2 text-right tabular-nums">{(r.hitRate * 100).toFixed(1)}%</td>
                <td className="py-2 text-right font-mono text-xs text-gray-500">
                  {formatDateTime(r.lastSeen, tz)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
