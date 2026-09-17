'use client';

import type { ReactElement } from 'react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { useTranslations } from 'next-intl';
import { formatTime, formatDate } from '@/lib/format/datetime';
import type { TimezoneId } from '@/lib/timezone/registry';
import type { FacetPullBucket } from '@/lib/reports/ingestion-report';

interface Props {
  data: FacetPullBucket[];
  tz: TimezoneId;
  bucketMs: number;
}

/**
 * M35 — three-line chart of upstream GitHub API call volume broken
 * down by facet (core / releases / branches). Mirrors
 * /admin/_components/github-request-volume-chart but bound to the
 * ingestion-report page's bucketing.
 */
export function FacetPullChart({ data, tz, bucketMs }: Props): ReactElement {
  const t = useTranslations('admin.ingestion-report.charts');
  const formatter = bucketMs <= 60 * 60_000 ? formatTime : formatDate;
  const formatted = data.map((b) => ({
    label: formatter(b.bucketStart, tz),
    core: b.core,
    releases: b.releases,
    branches: b.branches,
  }));
  const isEmpty = formatted.every(
    (b) => b.core === 0 && b.releases === 0 && b.branches === 0,
  );
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="mb-4 text-lg font-semibold">{t('facetPull')}</h2>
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
            <Line type="monotone" dataKey="core" name="Core" stroke="#6366f1" strokeWidth={2} />
            <Line type="monotone" dataKey="releases" name="Releases" stroke="#10b981" strokeWidth={2} />
            <Line type="monotone" dataKey="branches" name="Branches" stroke="#f59e0b" strokeWidth={2} />
          </LineChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
