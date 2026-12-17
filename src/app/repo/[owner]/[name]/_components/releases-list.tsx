import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { formatDate } from '@/lib/repo/metadata';
import type { ReleaseSummary } from '@/lib/repo/metadata';

interface ReleasesListProps {
  owner: string;
  name: string;
  releases: ReleaseSummary[];
  latestTag: string | null;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/**
 * "Versions / 版本发布" section for the public repo page.
 *
 * Lists the cached `recentReleases` projection (top 10 published, plus
 * pre-releases and drafts). The "Latest" chip is bound to the
 * `latestRelease.tag_name` we have in the cache — it matches the
 * first row if the latest release is in the top-10, else it's pinned
 * to the first row anyway because recentReleases is sorted by
 * published_at desc by the GitHub fetcher.
 *
 * Enriched fields (author, release notes, assets) render inline when
 * present; legacy cached rows without them render exactly as before.
 *
 * Hidden when the repo has no releases at all (avoids an empty card
 * showing for repos like octocat/Hello-World).
 */
export async function ReleasesList({
  owner,
  name,
  releases,
  latestTag,
}: ReleasesListProps): Promise<ReactElement | null> {
  const t = await getTranslations('repo.releases');

  if (releases.length === 0) {
    // Skip the section entirely when the repo has zero releases. The
    // /releases section is empty for repos like octocat/Hello-World and
    // would just add noise.
    return null;
  }

  return (
    <div className="ghc-card p-5" data-testid="ghc-releases">
      <h2 className="mb-3 flex items-center gap-2 ghc-eyebrow">
        {t('heading')}
      </h2>
      <ul className="divide-y divide-[color:var(--color-rule)]">
        {releases.map((rel) => {
          const isLatest = latestTag !== null && rel.tag_name === latestTag;
          const badges: Array<{ key: string; cls: string }> = [];
          if (rel.prerelease) badges.push({ key: 'prerelease', cls: 'ghc-admin-chip-warn' });
          if (rel.draft) badges.push({ key: 'draft', cls: 'ghc-admin-chip-neutral' });
          const hasBody = typeof rel.body === 'string' && rel.body.trim().length > 0;
          const hasAssets = Array.isArray(rel.assets) && rel.assets.length > 0;
          return (
            <li key={rel.tag_name} className="py-2 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <span className="flex items-center gap-2">
                  <a
                    href={rel.html_url || `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases/tag/${encodeURIComponent(rel.tag_name)}`}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="ghc-link font-mono text-sm font-semibold"
                  >
                    {rel.tag_name}
                  </a>
                  {isLatest && (
                    <span className="ghc-admin-chip ghc-admin-chip-info">
                      {t('latestBadge')}
                    </span>
                  )}
                  {badges.map((b) => (
                    <span key={b.key} className={`ghc-admin-chip ${b.cls}`}>
                      {t(`badge.${b.key}` as 'badge.prerelease')}
                    </span>
                  ))}
                </span>
                <span className="text-[color:var(--color-ink)]">
                  {rel.name ?? t('noName')}
                </span>
                <span className="font-mono text-xs text-[color:var(--color-ink-muted)]">
                  {rel.published_at ? formatDate(rel.published_at) : '—'}
                </span>
                {rel.assets_count > 0 && (
                  <span className="font-mono text-xs text-[color:var(--color-ink-muted)]">
                    {rel.assets_count} asset{rel.assets_count === 1 ? '' : 's'}
                  </span>
                )}
              </div>
              {rel.author_login && (
                <div className="mt-1 text-xs text-[color:var(--color-ink-muted)]">
                  {t('by', { author: rel.author_login })}
                </div>
              )}
              {(hasBody || hasAssets) && (
                <details className="mt-1 text-xs">
                  <summary className="cursor-pointer text-[color:var(--color-ink-muted)]">
                    {hasBody ? t('notes') : t('assetsHeading')}
                  </summary>
                  {hasBody && (
                    <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words border border-[color:var(--color-rule)] p-2 font-mono text-xs">
                      {rel.body}
                    </pre>
                  )}
                  {hasAssets && rel.assets && (
                    <ul className="mt-2 space-y-1">
                      {rel.assets.map((asset) => (
                        <li
                          key={asset.name}
                          className="flex flex-wrap items-baseline justify-between gap-2"
                        >
                          <a
                            href={asset.browser_download_url}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="ghc-link font-mono"
                          >
                            {asset.name}
                          </a>
                          <span className="font-mono text-[color:var(--color-ink-muted)]">
                            {formatBytes(asset.size)} ·{' '}
                            {t('downloads', { count: asset.download_count })}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </details>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
