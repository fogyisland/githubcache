'use client';

import { useEffect, type ReactElement } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

interface Props {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function GlobalError({ error, reset }: Props): ReactElement {
  const t = useTranslations('errors.boundary');

  useEffect(() => {
    console.error('Unhandled route error:', error);
  }, [error]);

  return (
    <main className="mx-auto flex min-h-[60vh] max-w-xl flex-col items-start justify-center px-4 py-12">
      <div className="ghc-card w-full p-6">
        <p className="ghc-eyebrow text-[color:var(--color-danger)]">{t('eyebrow')}</p>
        <h1 className="mt-2 text-xl font-semibold">{t('title')}</h1>
        <p className="mt-2 text-sm text-[color:var(--color-ink-muted)]">
          {error.message || t('description')}
        </p>
        {error.digest ? (
          <p className="mt-2 font-mono text-xs text-[color:var(--color-ink-muted)]">
            {t('digest', { digest: error.digest })}
          </p>
        ) : null}
        <div className="mt-5 flex flex-wrap gap-3">
          <button type="button" onClick={reset} className="ghc-btn-primary">
            {t('retry')}
          </button>
          <Link href="/" className="ghc-btn-secondary">
            {t('backHome')}
          </Link>
        </div>
      </div>
    </main>
  );
}
