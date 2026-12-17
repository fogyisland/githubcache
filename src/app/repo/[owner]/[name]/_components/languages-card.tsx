import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { formatCount, type LanguageBreakdownSummary } from '@/lib/repo/metadata';

interface LanguagesCardProps {
  languages: LanguageBreakdownSummary[];
}

/**
 * Language breakdown card for the public repo page.
 *
 * Renders the cached `languages` projection (from GET /repos/{o}/{n}/languages)
 * as percentage bars sorted descending by bytes. Hidden when the cache has no
 * language data (legacy rows or fetch failed).
 */
export async function LanguagesCard({
  languages,
}: LanguagesCardProps): Promise<ReactElement | null> {
  const t = await getTranslations('repo.languages');

  if (languages.length === 0) return null;

  return (
    <div className="ghc-card p-5" data-testid="ghc-languages">
      <h2 className="mb-3 flex items-center gap-2 ghc-eyebrow">{t('heading')}</h2>
      <ul className="space-y-2.5">
        {languages.map((lang) => {
          const pct = Math.max(0, Math.min(100, lang.percentage));
          return (
            <li key={lang.name}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="font-medium">{lang.name}</span>
                <span className="font-mono text-xs text-[color:var(--color-ink-muted)]">
                  {lang.percentage.toFixed(1)}% · {formatCount(lang.bytes)}
                </span>
              </div>
              <div className="mt-1 h-1.5 w-full bg-[color:var(--color-rule)]">
                <div
                  className="h-full bg-[color:var(--color-accent)]"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
