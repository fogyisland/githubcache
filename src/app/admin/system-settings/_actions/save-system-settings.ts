'use server';

import { revalidatePath } from 'next/cache';
import { logger } from '@/lib/logger';
import {
  setSystemSetting,
  clearSystemSettingCache,
} from '@/lib/config/system-settings-store';

export interface SaveSystemSettingsState {
  status: 'idle' | 'ok' | 'error';
  message?: string;
  applied?: number;
}

/**
 * Server action — persist site_name + site_url to system_settings.
 *
 * Validation:
 *   - site_name: trimmed non-empty (defends against accidentally clearing
 *     the site identity).
 *   - site_url: empty allowed (operator intent: "use relative paths"); if
 *     non-empty, must parse via `new URL()`. Invalid URLs reject and NOTHING
 *     is written — neither site_name nor site_url.
 *
 * Cache invalidation: clearSystemSettingCache() after all writes succeed.
 * If any write fails or validation rejects, cache is NOT cleared.
 *
 * Applied count:
 *   - 1 → only site_name written (site_url was empty or invalid-and-rolled-back)
 *   - 2 → both written (site_url valid + parsed)
 *
 * NOTE on File 5 contract (tests/unit/admin-system-settings-page.test.ts):
 *   - empty site_url → applied === 1, site_url NOT touched at all
 *   - invalid site_url → status === 'error', NOTHING written, cache NOT cleared
 *   - valid site_url → applied === 2, both written, cache cleared
 */
export async function saveSystemSettings(
  _prev: SaveSystemSettingsState,
  formData: FormData,
): Promise<SaveSystemSettingsState> {
  const rawSiteName = String(formData.get('site_name') ?? '');
  const rawSiteUrl = String(formData.get('site_url') ?? '');

  const trimmedSiteName = rawSiteName.trim();
  if (trimmedSiteName.length === 0) {
    return { status: 'error', message: 'site_name is required' };
  }

  // Normalize site_url: empty string is allowed (operator clears the row by
  // leaving the field blank — we honor that by NOT touching the site_url row
  // at all, per File 5 contract applied=1). Non-empty must parse via new URL().
  let normalizedSiteUrl: string | null = null;
  const trimmedSiteUrl = rawSiteUrl.trim();
  if (trimmedSiteUrl.length > 0) {
    try {
      normalizedSiteUrl = new URL(trimmedSiteUrl).toString();
    } catch {
      // Invalid URL: reject the whole submission. Nothing written yet,
      // cache untouched.
      return {
        status: 'error',
        message: `site_url is not a valid URL: ${rawSiteUrl}`,
      };
    }
  }

  // Both validations passed — perform writes. site_name always goes first.
  await setSystemSetting('site_name', trimmedSiteName);

  let applied = 1;
  if (normalizedSiteUrl !== null) {
    await setSystemSetting('site_url', normalizedSiteUrl);
    applied = 2;
  }
  // else: site_url was empty — no upsert per File 5 contract (applied stays 1).

  // Invalidate the globalThis cache so the next read picks up the new values
  // without waiting for the 30s TTL to expire.
  clearSystemSettingCache();
  logger.info(
    { applied, siteUrl: normalizedSiteUrl },
    'admin: system settings saved',
  );
  revalidatePath('/admin/system-settings');
  return { status: 'ok', applied };
}