'use client';

import { useState, type ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { adminFetch } from '@/lib/api/admin-fetch';

type BulkAction = 'cancel-not-found' | 'retry-in-progress';

interface Props {
  action: BulkAction;
}

/**
 * Section-header bulk action for /admin/queue:
 *  - pending     → "cancel-not-found" (cancel jobs for non-existent repos)
 *  - in-progress → "retry-in-progress" (retry all, sequentially, server-side)
 */
export function QueueBulkButton({ action }: Props): ReactElement {
  const t = useTranslations('admin.queue.sections');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const label = action === 'cancel-not-found' ? t('bulkCancelNotFound') : t('bulkRetryAll');
  const confirmText =
    action === 'cancel-not-found' ? t('bulkCancelNotFoundConfirm') : t('bulkRetryAllConfirm');

  async function run(): Promise<void> {
    if (busy || !window.confirm(confirmText)) return;
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const r = await adminFetch<{ ok: true; count: number; skipped: number }>(
        '/api/admin/refresh-jobs/bulk',
        { method: 'POST', body: { action } },
      );
      setMsg(
        action === 'cancel-not-found'
          ? t('bulkCancelNotFoundDone', { count: r.count })
          : t('bulkRetryAllDone', { count: r.count, skipped: r.skipped }),
      );
      router.refresh();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="ml-auto flex items-center gap-2">
      {msg !== null ? <span className="text-xs text-gray-500">{msg}</span> : null}
      {error !== null ? (
        <span role="alert" className="text-xs text-red-600">
          {error}
        </span>
      ) : null}
      <button
        type="button"
        onClick={() => void run()}
        disabled={busy}
        className="ghc-btn-ghost text-sm"
      >
        {busy ? t('bulkWorking') : label}
      </button>
    </span>
  );
}
