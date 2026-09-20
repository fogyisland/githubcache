import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { requireAdmin } from '@/lib/auth/require-admin';
import { AdminPageHeader } from '@/app/admin/_components/admin-page-header';
import { SystemSettingsForm } from './_components/system-settings-form';
import { getSystemSetting } from '@/lib/config/system-settings-store';

/**
 * Admin → System settings (M38 — site_name + site_url).
 *
 * Single place to set the public-facing site identity:
 *   - site_name: header / footer / og:title / page titles.
 *   - site_url: og:url / canonical links / curl examples in api-shape.
 *
 * Persistence model: writes to the system_settings table (DB, NOT .env).
 * Cache invalidation: clearSystemSettingCache() in the action, so the
 * next read picks up the new value. Restart NOT required (unlike
 * /admin/api-settings, which writes to .env and only takes effect on
 * the long-running scheduler after restart).
 *
 * Admin-only — misconfiguration affects the public site identity.
 */
export default async function AdminSystemSettingsPage(): Promise<ReactElement> {
  const t = await getTranslations('admin.systemSettings');

  await requireAdmin();

  // Read both rows up-front. site_url may legitimately be empty
  // (no row written yet, or operator cleared it); site_name should
  // always have a value thanks to the M38 migration seed + the
  // getSiteName fallback chain (DB → env → hardcoded).
  const [siteName, siteUrl] = await Promise.all([
    getSystemSetting('site_name'),
    getSystemSetting('site_url'),
  ]);

  return (
    <div className="ghc-admin-page">
      <AdminPageHeader
        breadcrumb={[
          { label: t('breadcrumb.admin'), href: '/admin' },
          { label: t('breadcrumb.systemSettings') },
        ]}
        title={t('title')}
        description={t('description')}
      />

      <section>
        <h2 className="ghc-admin-section-title">{t('identity.heading')}</h2>
        <p className="ghc-admin-section-desc">{t('identity.description')}</p>
        <div className="ghc-system-settings-card">
          <SystemSettingsForm
            initialSiteName={siteName ?? ''}
            initialSiteUrl={siteUrl ?? ''}
          />
        </div>
      </section>
    </div>
  );
}