'use client';

import type { ReactElement } from 'react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { useTranslations } from 'next-intl';
import { formatTime, formatDate } from '@/lib/format/datetime';
import type { TimezoneId } from '@/lib/timezone/registry';
import type { GithubStatusBucket } from '@/lib/reports/ingestion-report';

interface Props {
  data: GithubStatusBucket[];
  tz: TimezoneId;
  bucketMs: number;
}

/**
 * M35 — stacked area chart of upstream GitHub status code classes
 * over the window. Lets operators spot upstream outages (a 5xx-only
 * stack band) without inspecting request_log.
 */
export function GithubStatusChart({ data, tz, bucketMs }: Props): ReactElement {
  const t = useTranslations('admin.ingestion-report.charts');
  const formatter = bucketMs <= 60 * 60_000 ? formatTime : formatDate;
  const formatted = data.map((b) => ({
    label: formatter(b.bucketStart, tz),
    status2xx: b.status2xx,
    status304: b.status304,
    status4xx: b.status4xx,
    status5xx: b.status5xx,
  }));
  const isEmpty = formatted.every(
    (b) => b.status2xx + b.status304 + b.status4xx + b.status5xx === 0,
  );
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="mb-4 text-lg font-semibold">{t('githubStatus')}</h2>
      {isEmpty ? (
        <p className="text-sm text-gray-500">{t('empty')}</p>
      ) : (
        <ResponsiveContainer width="100%" height={300}>
          <AreaChart data={formatted}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="label" />
            <YAxis allowDecimals={false} />
            <Tooltip />
            <Legend />
            <Area type="monotone" dataKey="status2xx" name="2xx" stackId="1" stroke="#10b981" fill="#10b981" fillOpacity={0.6} />
            <Area type="monotone" dataKey="status304" name="304" stackId="1" stroke="#6366f1" fill="#6366f1" fillOpacity={0.6} />
            <Area type="monotone" dataKey="status4xx" name="4xx" stackId="1" stroke="#f59e0b" fill="#f59e0b" fillOpacity={0.6} />
            <Area type="monotone" dataKey="status5xx" name="5xx" stackId="1" stroke="#ef4444" fill="#ef4444" fillOpacity={0.6} />
          </AreaChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
