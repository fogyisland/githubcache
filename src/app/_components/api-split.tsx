import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { ApiSplitTabs } from './api-split-tabs';

/**
 * Side-by-side API preview: interactive curl/fetch/Python request on left,
 * trimmed JSON response on right.
 */
export async function ApiSplit(): Promise<ReactElement> {
  const t = await getTranslations('home.apiPreview');
  const baseUrl = process.env['SITE_URL'] || 'https://api.githubcache.dev';

  const responseJson = `{
  "owner": "facebook",
  "name": "react",
  "stars": 234567,
  "forks": 49000,
  "language": "JavaScript",
  "license": "MIT",
  "topics": ["frontend", "ui"],
  "cached_at": "2026-09-10T12:00:00Z"
}`;

  return (
    <section className="ghc-api-split" data-testid="ghc-api-split">
      <div className="ghc-section-eyebrow">{t('eyebrow')}</div>
      <h2 className="ghc-section-heading">{t('heading')}</h2>
      <ApiSplitTabs
        baseUrl={baseUrl}
        requestLabel={t('request')}
        responseLabel={t('response')}
        responseJson={responseJson}
      />
    </section>
  );
}