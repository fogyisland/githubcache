import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import type { ContributorSummary } from '@/lib/repo/metadata';

interface ContributorsCardProps {
  contributors: ContributorSummary[];
}

/**
 * Top contributors card for the public repo page.
 *
 * Renders the cached `contributors` projection (from
 * GET /repos/{o}/{n}/contributors?per_page=10). Hidden when the repo has no
 * cached contributor data.
 */
export async function ContributorsCard({
  contributors,
}: ContributorsCardProps): Promise<ReactElement | null> {
  const t = await getTranslations('repo.contributors');

  if (contributors.length === 0) return null;

  return (
    <div className="ghc-card p-5" data-testid="ghc-contributors">
      <h2 className="mb-3 flex items-center gap-2 ghc-eyebrow">{t('heading')}</h2>
      <ul className="divide-y divide-[color:var(--color-rule)]">
        {contributors.map((c) => (
          <li
            key={c.login}
            className="flex items-center justify-between gap-3 py-2 text-sm"
          >
            <a
              href={c.html_url}
              target="_blank"
              rel="noreferrer noopener"
              className="ghc-link flex items-center gap-2"
            >
              {c.avatar_url && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={c.avatar_url}
                  alt=""
                  width={20}
                  height={20}
                  className="h-5 w-5 rounded-full"
                />
              )}
              <span className="font-mono text-sm">{c.login}</span>
            </a>
            <span className="font-mono text-xs text-[color:var(--color-ink-muted)]">
              {t('contributions', { count: c.contributions })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
