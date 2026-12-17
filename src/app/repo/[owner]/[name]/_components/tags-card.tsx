import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import type { TagSummary } from '@/lib/repo/metadata';

interface TagsCardProps {
  owner: string;
  name: string;
  tags: TagSummary[];
}

/**
 * Git tags card for the public repo page.
 *
 * Renders the cached `tags` projection (from GET /repos/{o}/{n}/tags?per_page=20).
 * Hidden when no tags are cached.
 */
export async function TagsCard({
  owner,
  name,
  tags,
}: TagsCardProps): Promise<ReactElement | null> {
  const t = await getTranslations('repo.tags');

  if (tags.length === 0) return null;

  const repoUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

  return (
    <div className="ghc-card p-5" data-testid="ghc-tags">
      <h2 className="mb-3 flex items-center gap-2 ghc-eyebrow">{t('heading')}</h2>
      <ul className="divide-y divide-[color:var(--color-rule)]">
        {tags.map((tag) => {
          const commitHref =
            tag.commit_url ??
            (tag.commit_sha ? `${repoUrl}/commit/${tag.commit_sha}` : null);
          return (
            <li
              key={tag.name}
              className="flex flex-wrap items-baseline justify-between gap-3 py-2 text-sm"
            >
              <a
                href={`${repoUrl}/releases/tag/${encodeURIComponent(tag.name)}`}
                target="_blank"
                rel="noreferrer noopener"
                className="ghc-link font-mono text-sm font-semibold"
              >
                {tag.name}
              </a>
              {tag.commit_sha ? (
                commitHref ? (
                  <a
                    href={commitHref}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="ghc-link font-mono text-xs text-[color:var(--color-ink-muted)]"
                    title={tag.commit_sha}
                  >
                    {tag.commit_sha.slice(0, 7)}
                  </a>
                ) : (
                  <code
                    className="font-mono text-xs text-[color:var(--color-ink-muted)]"
                    title={tag.commit_sha}
                  >
                    {tag.commit_sha.slice(0, 7)}
                  </code>
                )
              ) : (
                <span className="font-mono text-xs text-[color:var(--color-ink-muted)]">
                  {t('noSha')}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
