import type { ReactElement } from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { requireAdmin } from '@/lib/auth/require-admin';
import { AdminPageHeader } from '@/app/admin/_components/admin-page-header';
import { PROJECT_METADATA } from '@/lib/version';

/**
 * About page — read-only project metadata.
 *
 * Replaces the M32.7.7 dialog (which lived in the admin utility bar)
 * with a dedicated `/admin/about` route so the metadata is discoverable
 * from the sidebar and linkable from anywhere in the docs.
 *
 * Fields shown:
 *   - Project content (CLAUDE.md "What this is" excerpt)
 *   - Author (name + profile URL)
 *   - GitHub repository URL
 *   - Version (secondary, build-time metadata)
 *
 * Mirrors the static `package.json` reading used by the deleted dialog
 * — server component pulls `@/lib/version` once and renders the strings,
 * no JSON bundling, no client component.
 */
export default async function AboutPage(): Promise<ReactElement> {
  // Read-only metadata page; requireAdmin() is the cheapest gate and
  // also keeps parity with every other /admin/* sibling.
  await requireAdmin();
  const t = await getTranslations('admin.about');

  const repoDisplayUrl = PROJECT_METADATA.repoUrl.replace(/^https?:\/\//, '');
  const authorName = PROJECT_METADATA.authorName;
  const authorUrl = PROJECT_METADATA.authorUrl;

  return (
    <>
      <AdminPageHeader
        breadcrumb={[
          { label: t('breadcrumb.admin'), href: '/admin' },
          { label: t('breadcrumb.about') },
        ]}
        title={t('title')}
        description={t('description')}
      />

      <section className="ghc-admin-about-card" aria-labelledby="ghc-admin-about-project-heading">
        <h2 id="ghc-admin-about-project-heading" className="ghc-admin-about-heading">
          {t('projectContentLabel')}
        </h2>
        <p className="ghc-admin-about-prose">{t('projectContent')}</p>
      </section>

      <dl className="ghc-admin-about-fields">
        <div className="ghc-admin-about-field">
          <dt className="ghc-admin-about-label">{t('authorLabel')}</dt>
          <dd className="ghc-admin-about-value">
            <Link
              href={authorUrl}
              className="ghc-link ghc-admin-about-author-link"
              target="_blank"
              rel="noreferrer noopener"
            >
              {authorName}
            </Link>
          </dd>
        </div>

        <div className="ghc-admin-about-field">
          <dt className="ghc-admin-about-label">{t('repoLabel')}</dt>
          <dd className="ghc-admin-about-value">
            <Link
              href={PROJECT_METADATA.repoUrl}
              className="ghc-link ghc-admin-about-repo-link"
              target="_blank"
              rel="noreferrer noopener"
            >
              {repoDisplayUrl}
            </Link>
          </dd>
        </div>

        <div className="ghc-admin-about-field">
          <dt className="ghc-admin-about-label">{t('versionLabel')}</dt>
          <dd className="ghc-admin-about-value ghc-admin-about-version">
            v{PROJECT_METADATA.version}
          </dd>
        </div>
      </dl>
    </>
  );
}