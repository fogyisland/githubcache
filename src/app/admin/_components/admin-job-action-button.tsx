'use client';

import { useState, type ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { adminFetch } from '@/lib/api/admin-fetch';

type JobAction = 'retry' | 'cancel' | 'clear-negative-cache';

interface Props {
  jobId: string;
  action: JobAction;
}

/**
 * The API path segment and the i18n key prefix differ for
 * `clear-negative-cache` (route is `clear-negative-cache`, copy lives
 * under `clear.*`), so map explicitly rather than string-munging.
 */
const ACTION_KEY: Record<JobAction, string> = {
  retry: 'retry',
  cancel: 'cancel',
  'clear-negative-cache': 'clear',
};

/**
 * Client atom — inline Retry / Cancel / Clear-negative-cache button for a
 * single refresh job card on /admin/queue. Calls
 * `POST /api/admin/refresh-jobs/[id]/[action]`, which mutates the row.
 * On success we trigger a soft refresh of the parent route
 * (router.refresh) so the card grid re-renders with the updated data.
 *
 * Errors are surfaced inline (role="alert") rather than only in the
 * `title` tooltip — a 409 from the server (e.g. "job changed under us")
 * used to vanish into a hover-only tooltip, leaving the operator unsure
 * whether the click did anything.
 */
export function AdminJobActionButton({ jobId, action }: Props): ReactElement {
  const t = useTranslations('admin.queue');
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(): Promise<void> {
    if (pending) return;
    // Clearing a negatively-cached job deletes the row — ask first. This
    // runs in a click handler (client-side only), so `window` is safe.
    if (action === 'clear-negative-cache' && !window.confirm(t('clear.confirm'))) {
      return;
    }
    setPending(true);
    setError(null);
    try {
      await adminFetch(`/api/admin/refresh-jobs/${jobId}/${action}`, {
        method: 'POST',
      });
      // Soft-revalidate: re-fetches the server component data without a
      // full page reload. Same UX as RefreshControls on /admin/refresh.
      router.refresh();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      setPending(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={run}
        disabled={pending}
        className={`ghc-btn-ghost ghc-btn-${action}`}
      >
        {t(`${ACTION_KEY[action]}.btn`)}
      </button>
      {error !== null ? (
        <p role="alert" className="ghc-admin-job-action-error">
          {error}
        </p>
      ) : null}
    </>
  );
}
