import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { AdminKpiCard, type AdminKpiTone } from '@/app/admin/_components/admin-kpi-card';
import type { IngestionKpis } from '@/lib/reports/ingestion-report';

interface Props {
  kpis: IngestionKpis;
}

/**
 * M35 — four KPI cards for the ingestion report page.
 *
 * Each card surfaces an absolute count plus a hint that captures the
 * delta vs the equal-length window preceding the current one. Tone
 * follows the "good direction" for each metric:
 *   - jobsDone: up is positive
 *   - jobsFailed / queries5xx / github5xx: down is positive
 */
export async function KpiCards({ kpis }: Props): Promise<ReactElement> {
  const t = await getTranslations('admin.ingestion-report.kpi');
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <AdminKpiCard
        label={t('jobsDone')}
        value={kpis.jobsDone}
        hint={formatDelta(kpis.jobsDoneDelta, 'done')}
        tone={deltaTone(kpis.jobsDoneDelta, 'up-good')}
      />
      <AdminKpiCard
        label={t('jobsFailed')}
        value={kpis.jobsFailed}
        hint={formatDelta(kpis.jobsFailedDelta, 'failed')}
        tone={deltaTone(kpis.jobsFailedDelta, 'down-good')}
      />
      <AdminKpiCard
        label={t('queries5xx')}
        value={kpis.queries5xx}
        hint={formatDelta(kpis.queries5xxDelta, '5xx')}
        tone={deltaTone(kpis.queries5xxDelta, 'down-good')}
      />
      <AdminKpiCard
        label={t('github5xx')}
        value={kpis.github5xx}
        hint={formatDelta(kpis.github5xxDelta, '5xx')}
        tone={deltaTone(kpis.github5xxDelta, 'down-good')}
      />
    </div>
  );
}

// Helpers kept in-file (not exported) — they format the +/- delta as
// "+3 since prev window" style hints. deltaTone returns 'positive' for
// "good direction" deltas (jobsDone up, jobsFailed/5xx down) and
// 'negative' for the opposite.
function formatDelta(delta: number, noun: string): string {
  if (delta === 0) return `no change in prev window`;
  const sign = delta > 0 ? '+' : '';
  return `${sign}${delta} ${noun} vs prev window`;
}

function deltaTone(delta: number, direction: 'up-good' | 'down-good'): AdminKpiTone {
  if (delta === 0) return 'default';
  const isUp = delta > 0;
  if (direction === 'up-good') return isUp ? 'positive' : 'negative';
  return isUp ? 'negative' : 'positive';
}
