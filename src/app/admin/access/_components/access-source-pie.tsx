'use client';

import type { ReactElement } from 'react';
import {
  PieChart,
  Pie,
  Cell,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from 'recharts';
import { useTranslations } from 'next-intl';
import {
  OTHER_SOURCE_LABEL,
  UNKNOWN_SOURCE_LABEL,
  type SourceSlice,
} from '@/lib/reports/access';

interface Props {
  title: string;
  data: SourceSlice[];
  emptyText: string;
}

const COLORS = [
  '#4A90E2',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#06b6d4',
  '#ec4899',
  '#64748b',
];

function displayLabel(
  label: string,
  unknown: string,
  other: string,
): string {
  if (label === UNKNOWN_SOURCE_LABEL) return unknown;
  if (label === OTHER_SOURCE_LABEL) return other;
  return label;
}

/**
 * Reusable pie chart for access-overview source breakdowns. All source
 * labels (IP / endpoint) are collapsed by the server into the top-N +
 * "other" slices before this component renders.
 */
export function AccessSourcePieChart({ title, data, emptyText }: Props): ReactElement {
  const t = useTranslations('admin.access');
  const total = data.reduce((sum, d) => sum + d.count, 0);
  const rendered = data.map((d) => ({
    label: displayLabel(d.label, t('unknownSource'), t('otherSource')),
    count: d.count,
  }));

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="mb-4 text-lg font-semibold">{title}</h2>
      {rendered.length === 0 || total === 0 ? (
        <p className="text-sm text-gray-500">{emptyText}</p>
      ) : (
        <ResponsiveContainer width="100%" height={300}>
          <PieChart>
            <Pie
              data={rendered}
              dataKey="count"
              nameKey="label"
              cx="50%"
              cy="50%"
              outerRadius={95}
              innerRadius={45}
              paddingAngle={2}
            >
              {rendered.map((entry, idx) => (
                <Cell
                  key={`${entry.label}-${idx}`}
                  fill={COLORS[idx % COLORS.length] ?? '#4A90E2'}
                />
              ))}
            </Pie>
            <Tooltip
              formatter={(value) => {
                const n = typeof value === 'number' ? value : Number(value ?? 0);
                return [
                  `${n.toLocaleString()} (${total === 0 ? 0 : ((n / total) * 100).toFixed(1)}%)`,
                  '',
                ];
              }}
            />
            <Legend />
          </PieChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
