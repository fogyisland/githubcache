'use client';

import { useState, useTransition, type ReactElement } from 'react';
import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import {
  saveSystemSettings,
  type SaveSystemSettingsState,
} from '../_actions/save-system-settings';

const INITIAL: SaveSystemSettingsState = { status: 'idle' };

/**
 * Client form for /admin/system-settings (M38).
 *
 * Two fields: site_name (text input, required) + site_url (url input,
 * optional). On submit, the action reads FormData and either returns
 * { status: 'ok', applied } or { status: 'error', message }.
 *
 * Renders the i18n toast inline next to the submit button so the operator
 * gets immediate feedback without a full page re-render. No `pending`
 * overlay or spinner — the inline "Saving…" label on the submit button
 * is enough for a 2-field form.
 */
export function SystemSettingsForm({
  initialSiteName,
  initialSiteUrl,
}: {
  initialSiteName: string;
  initialSiteUrl: string;
}): ReactElement {
  const t = useTranslations('admin.systemSettings');
  const [siteName, setSiteName] = useState(initialSiteName);
  const [siteUrl, setSiteUrl] = useState(initialSiteUrl);
  const [state, formAction] = useActionState(saveSystemSettings, INITIAL);
  const [pending, startTransition] = useTransition();

  return (
    <form
      action={(fd) => startTransition(() => formAction(fd))}
      className="ghc-system-settings-form"
    >
      <div className="ghc-system-settings-field">
        <label
          htmlFor="system-settings-site-name"
          className="ghc-system-settings-label"
        >
          {t('fields.siteName.label')}
        </label>
        <input
          id="system-settings-site-name"
          name="site_name"
          type="text"
          value={siteName}
          onChange={(e) => setSiteName(e.target.value)}
          className="ghc-system-settings-input"
          autoComplete="off"
          spellCheck={false}
          required
        />
        <p className="ghc-system-settings-hint">
          {t('fields.siteName.hint')}
        </p>
      </div>

      <div className="ghc-system-settings-field">
        <label
          htmlFor="system-settings-site-url"
          className="ghc-system-settings-label"
        >
          {t('fields.siteUrl.label')}
        </label>
        <input
          id="system-settings-site-url"
          name="site_url"
          type="url"
          value={siteUrl}
          onChange={(e) => setSiteUrl(e.target.value)}
          className="ghc-system-settings-input"
          autoComplete="off"
          spellCheck={false}
          placeholder={t('fields.siteUrl.placeholder')}
        />
        <p className="ghc-system-settings-hint">
          {t('fields.siteUrl.hint')}
        </p>
      </div>

      <div className="ghc-system-settings-actions">
        <button
          type="submit"
          className="ghc-btn-primary"
          disabled={pending}
        >
          {pending ? t('saving') : t('save')}
        </button>
        {state.status === 'ok' ? (
          <span className="ghc-system-settings-toast" role="status">
            {t('saved', { count: state.applied ?? 0 })}
          </span>
        ) : null}
        {state.status === 'error' ? (
          <span
            className="ghc-system-settings-toast ghc-system-settings-toast-error"
            role="alert"
          >
            {t('saveFailed', { error: state.message ?? '' })}
          </span>
        ) : null}
      </div>
    </form>
  );
}