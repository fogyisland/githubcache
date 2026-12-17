'use client';

import { useEffect, useState, type ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

interface Props {
  expectedAt: string;
}

const POLL_INTERVAL_MS = 2_500;
const MAX_POLLS = 24;

/**
 * Auto-refreshes a pending `/repo/[owner]/[name]` page while the tab is
 * visible so the user sees the fetched metadata automatically once the
 * background scheduler completes the job.
 */
export function PendingAutoRefresh({ expectedAt }: Props): ReactElement {
  const t = useTranslations('repo.pending');
  const router = useRouter();
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [polls, setPolls] = useState(0);

  useEffect(() => {
    const compute = (): number =>
      Math.max(0, Math.ceil((new Date(expectedAt).getTime() - Date.now()) / 1000));
    const initTimer = window.setTimeout(() => setSecondsLeft(compute()), 0);
    const countdownId = window.setInterval(() => {
      setSecondsLeft(compute());
    }, 1000);
    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(countdownId);
    };
  }, [expectedAt]);

  useEffect(() => {
    if (polls >= MAX_POLLS) return;
    const pollId = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      setPolls((n) => n + 1);
      router.refresh();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(pollId);
  }, [polls, router]);

  return (
    <p className="mt-2 text-xs text-[color:var(--color-ink-muted)]" aria-live="polite">
      {polls >= MAX_POLLS
        ? t('stillQueued')
        : secondsLeft !== null && secondsLeft > 0
          ? t('checkingEta', { seconds: secondsLeft })
          : t('checking')}
    </p>
  );
}
