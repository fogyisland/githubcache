'use client';

import type { ReactElement } from 'react';
import { AdminJobActionButton } from '@/app/admin/_components/admin-job-action-button';

interface Props {
  jobId: string;
  status: 'in_progress' | 'failed';
  lastError: string | null;
}

/**
 * Client island for the action cell on the /admin/queue status tables.
 *
 * Why here and not on the pending cards: `AdminJobCard`/`AdminJobCardGrid`
 * only ever render `status='pending'` rows, so a Retry button there always
 * hit the API's "pending is not retryable" 409, and a negative-cached row
 * can never be pending. The rows that actually need an action — stuck
 * `in_progress` jobs and terminal `failed` jobs — render in these tables,
 * which is where the buttons belong.
 *
 *   - `failed` + `not_found:` marker → "Clear & re-probe" (deletes the
 *     terminal row so the next lookup re-probes GitHub).
 *   - `failed` (any other error)      → "Retry" (transient failure).
 *   - `in_progress`                   → "Retry" (unsticks a dead worker).
 *
 * "done" rows call nothing — the table omits the action cell for them.
 */
export function QueueJobActions({ jobId, status, lastError }: Props): ReactElement {
  const isNegativeCached =
    status === 'failed' &&
    typeof lastError === 'string' &&
    lastError.startsWith('not_found:');

  if (isNegativeCached) {
    return <AdminJobActionButton jobId={jobId} action="clear-negative-cache" />;
  }
  return <AdminJobActionButton jobId={jobId} action="retry" />;
}
