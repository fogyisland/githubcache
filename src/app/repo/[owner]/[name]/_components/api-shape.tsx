import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { getSiteUrl } from '@/lib/config/system-settings-store';

interface ApiShapeProps {
  owner: string;
  name: string;
  metadata: unknown;
}

/**
 * Collapsible JSON dump of the full repo metadata the cache holds.
 * Surfaces the raw /api/v1/repos/{owner}/{name} shape so engineers can
 * see exactly what fields the cache preserves, and link to the live
 * public API endpoint to fetch the same shape programmatically.
 */
export async function ApiShape({ owner, name, metadata }: ApiShapeProps): Promise<ReactElement> {
  const t = await getTranslations('repo.apiShape');
  // M38 — site_url is a runtime DB-backed setting. If the store isn't
  // available (test environment without Prisma, transient DB outage), fall
  // back to the relative path so the public page never crashes on a config
  // lookup. The /admin/system-settings page is the canonical editor; this
  // is a render-time convenience only.
  let siteUrl: string | null = null;
  try {
    siteUrl = await getSiteUrl();
  } catch {
    siteUrl = null;
  }
  const apiPath = siteUrl
    ? new URL(`/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, siteUrl).toString()
    : `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const docsHref = siteUrl
    ? new URL('/docs/api/v1-repos', siteUrl).toString()
    : '/docs/api/v1-repos';
  const json = JSON.stringify(metadata, null, 2);
  return (
    <section className="ghc-api-shape" data-testid="ghc-api-shape">
      <details className="ghc-api-shape-details">
        <summary className="ghc-api-shape-summary">
          <span className="ghc-section-eyebrow">{t('eyebrow')}</span>
          {/* Composed from 3 i18n fragments instead of t.rich: next-intl 4's
              SSR path stringifies no-arg callbacks instead of invoking them,
              which would render literal "function transformed" text. The
              dynamic parts (apiPath + docs URL) are inline JSX; only the
              connector words translate. See memory: feedback_next_intl_rich_callbacks. */}
          <a className="ghc-api-shape-hint" href={docsHref}>
            {t('hintPrefix')}
            <code>{apiPath}</code>
            {t('hintMiddle')}
            <span className="ghc-api-shape-link">{docsHref}</span>
            {t('hintSuffix')}
          </a>
        </summary>
        <pre className="ghc-code-block ghc-api-shape-pre">
          <code>{json}</code>
        </pre>
      </details>
    </section>
  );
}
