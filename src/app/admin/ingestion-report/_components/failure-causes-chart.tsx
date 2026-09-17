'use client';

import type { ReactElement } from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { useTranslations } from 'next-intl';
import type { FailureCauseRow } from '@/lib/reports/ingestion-report';

interface Props {
  data: FailureCauseRow[];
}

/**
 * M35 — horizontal bar chart of the top-N failure kinds from
 * request_log.error_kind. The category axis (errorKind) gets extra
 * width to fit long identifiers like `prisma_write`.
 */
export function FailureCausesChart({ data }: Props): ReactElement {
  const t = useTranslations('admin.ingestion-report.charts');
  const isEmpty = data.length === 0;
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="mb-4 text-lg font-semibold">{t('failureCauses')}</h2>
      {isEmpty ? (
        <p className="text-sm text-gray-500">{t('empty')}</p>
      ) : (
        <ResponsiveContainer width="100%" height={300}>
          <BarChart data={data} layout="vertical" margin={{ left: 80 }}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis type="number" allowDecimals={false} />
            <YAxis type="category" dataKey="errorKind" width={160} />
            <Tooltip />
            <Bar dataKey="count" fill="#ef4444" />
          </BarChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
