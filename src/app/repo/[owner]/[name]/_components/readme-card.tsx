import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import type { ReadmeSummary } from '@/lib/repo/metadata';

interface ReadmeCardProps {
  owner: string;
  name: string;
  readme: ReadmeSummary | null;
}

/**
 * README preview card for the public repo page.
 *
 * Renders the cached, decoded README content as plain text (never as HTML).
 * Hidden when the repo has no cached README.
 */
export async function ReadmeCard({
  owner,
  name,
  readme,
}: ReadmeCardProps): Promise<ReactElement | null> {
  const t = await getTranslations('repo.readme');

  if (!readme) return null;

  const fallbackUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}#readme`;
  const href = readme.html_url ?? fallbackUrl;

  return (
    <div className="ghc-card p-5" data-testid="ghc-readme">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 ghc-eyebrow">
          {t('heading')}
          <span className="font-mono text-xs text-[color:var(--color-ink-muted)]">
            {readme.path}
          </span>
        </h2>
        <a
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className="ghc-link text-xs"
        >
          {t('viewOnGithub')} ↗
        </a>
      </div>
      {readme.content.length > 0 ? (
        <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words bg-[color:var(--color-surface)] p-3 font-mono text-xs">
          {readme.content}
        </pre>
      ) : (
        <p className="text-xs text-[color:var(--color-ink-muted)]">{t('empty')}</p>
      )}
      {readme.truncated && (
        <p className="mt-2 text-xs text-[color:var(--color-ink-muted)]">
          {t('truncated')}
        </p>
      )}
    </div>
  );
}
