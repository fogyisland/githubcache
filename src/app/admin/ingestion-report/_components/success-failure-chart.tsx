'use client';

import type { ReactElement } from 'react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { useTranslations } from 'next-intl';
import { formatTime, formatDate } from '@/lib/format/datetime';
import type { TimezoneId } from '@/lib/timezone/registry';
import type { SuccessFailureBucket } from '@/lib/reports/ingestion-report';

interface Props {
  data: SuccessFailureBucket[];
  tz: TimezoneId;
  bucketMs: number;
}

/**
 * M35 — two-line chart of refresh-job outcomes over the window.
 * Succeeded (green) vs Failed (red), bucketed by bucketMs.
 * Falls back to "no data" message when every bucket is empty.
 */
export function SuccessFailureChart({ data, tz, bucketMs }: Props): ReactElement {
  const t = useTranslations('admin.ingestion-report.charts');
  const formatter = bucketMs <= 60 * 60_000 ? formatTime : formatDate;
  const formatted = data.map((b) => ({
    label: formatter(b.bucketStart, tz),
    succeeded: b.succeeded,
    failed: b.failed,
  }));
  const isEmpty = formatted.every((b) => b.succeeded === 0 && b.failed === 0);
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="mb-4 text-lg font-semibold">{t('successFailure')}</h2>
      {isEmpty ? (
        <p className="text-sm text-gray-500">{t('empty')}</p>
      ) : (
        <ResponsiveContainer width="100%" height={300}>
          <LineChart data={formatted}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="label" />
            <YAxis allowDecimals={false} />
            <Tooltip />
            <Legend />
            <Line type="monotone" dataKey="succeeded" name="Succeeded" stroke="#10b981" strokeWidth={2} />
            <Line type="monotone" dataKey="failed" name="Failed" stroke="#ef4444" strokeWidth={2} />
          </LineChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
