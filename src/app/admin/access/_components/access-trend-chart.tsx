'use client';

import type { ReactElement } from 'react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from 'recharts';
import { useTranslations } from 'next-intl';
import { formatDate, formatTime } from '@/lib/format/datetime';
import type { TimezoneId } from '@/lib/timezone/registry';
import type { AccessTrendBucket } from '@/lib/reports/access';

interface Props {
  data: AccessTrendBucket[];
  tz: TimezoneId;
  bucketMs: number;
}

/** Access volume trend (total / hits / misses) over the selected window. */
export function AccessTrendChart({ data, tz, bucketMs }: Props): ReactElement {
  const t = useTranslations('admin.access.charts');
  const formatter = bucketMs <= 60 * 60_000 ? formatTime : formatDate;
  const formatted = data.map((b) => ({
    label: formatter(b.bucketStart, tz),
    hits: b.hits,
    misses: b.misses,
  }));
  const isEmpty = formatted.every((b) => b.hits === 0 && b.misses === 0);

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="mb-4 text-lg font-semibold">{t('trend')}</h2>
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
            <Line type="monotone" dataKey="hits" name={t('hits')} stroke="#10b981" strokeWidth={2} />
            <Line type="monotone" dataKey="misses" name={t('misses')} stroke="#ef4444" strokeWidth={2} />
          </LineChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
