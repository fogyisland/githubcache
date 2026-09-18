import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

/**
 * M36 — /admin/api-settings 字段显示默认值 + modified 标识。
 * Each field should render "Default: 24 hours" (or appropriate unit)
 * and a "modified" badge when the current value differs from the
 * default.
 */

// Top-level mocks (hoisted by vitest before module imports).
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, vars?: Record<string, string | number>) => {
    if (key === 'default') return `Default: ${vars?.value ?? ''}`;
    if (key === 'modified') return 'modified';
    if (key === 'save') return 'Save changes';
    if (key === 'saving') return 'Saving...';
    return key;
  },
}));
vi.mock('../_actions/save-settings', () => ({
  saveApiSettings: async () => ({ status: 'idle' as const }),
}));

describe('ApiSettingsForm default-value display', () => {
  it('shows default value for each field', async () => {
    const { ApiSettingsForm } = await import('./api-settings-form');
    // All current values match defaults → no modified badge.
    const current = {
      SCHEDULER_TICK_MS: '60000',
      SCHEDULER_BATCH_SIZE: '10',
      NIGHTLY_SWEEP_INTERVAL_MS: '86400000',
      SCHEDULER_CORE_SWEEP_HOURS: '168',
      SCHEDULER_RELEASES_SWEEP_HOURS: '24',
      SCHEDULER_BRANCHES_SWEEP_HOURS: '24',
      TOKEN_AUTO_DISABLE_THRESHOLD: '3',
      GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS: '1800000',
    };
    const html = renderToStaticMarkup(
      createElement(ApiSettingsForm, { section: 'github', current }),
    );
    // Each default appears in the markup. SCHEDULER_BATCH_SIZE and
    // TOKEN_AUTO_DISABLE_THRESHOLD have no unit, so the rendered
    // string is "Default: 10" / "Default: 3" (no trailing space).
    expect(html).toContain('Default: 60000 ms');
    expect(html).toContain('Default: 10<');
    expect(html).toContain('Default: 86400000 ms');
    expect(html).toContain('Default: 168 hours');
    expect(html).toContain('Default: 24 hours');
    expect(html).toContain('Default: 3<');
    expect(html).toContain('Default: 1800000 ms');
    // Current values == defaults → no modified badge anywhere.
    expect(html).not.toContain('ghc-api-settings-modified');
  });

  it('flags modified fields', async () => {
    const { ApiSettingsForm } = await import('./api-settings-form');
    // Override SCHEDULER_TICK_MS (1000 vs 60000) and
    // SCHEDULER_RELEASES_SWEEP_HOURS (12 vs 24). Others stay default.
    const current = {
      SCHEDULER_TICK_MS: '1000',
      SCHEDULER_BATCH_SIZE: '10',
      NIGHTLY_SWEEP_INTERVAL_MS: '86400000',
      SCHEDULER_CORE_SWEEP_HOURS: '168',
      SCHEDULER_RELEASES_SWEEP_HOURS: '12',
      SCHEDULER_BRANCHES_SWEEP_HOURS: '24',
      TOKEN_AUTO_DISABLE_THRESHOLD: '3',
      GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS: '600000',
    };
    const html = renderToStaticMarkup(
      createElement(ApiSettingsForm, { section: 'github', current }),
    );
    // Count the BADGE class — each modified field emits one
    // <span class="ghc-api-settings-modified"> element. The literal
    // word "modified" appears twice per badge (className + body
    // text), so a plain /modified/g grep would over-count.
    const badgeCount = (html.match(/class="ghc-api-settings-modified"/g) ?? []).length;
    expect(badgeCount).toBe(3);
  });

  it('renders api section fields too', async () => {
    const { ApiSettingsForm } = await import('./api-settings-form');
    const current = {
      PUBLIC_LOOKUP_RATE_PER_MIN: '30',
      PUBLIC_REPO_RATE_PER_HOUR: '100000', // 已修改（默认 50000）
    };
    const html = renderToStaticMarkup(
      createElement(ApiSettingsForm, { section: 'api', current }),
    );
    expect(html).toContain('Default: 30 req/min');
    expect(html).toContain('Default: 50000 req/hour');
    expect(html.match(/class="ghc-api-settings-modified"/g)?.length).toBe(1);
  });

  it('treats missing current key as not-modified', async () => {
    const { ApiSettingsForm } = await import('./api-settings-form');
    // Empty current for all fields → no modified badges.
    const html = renderToStaticMarkup(
      createElement(ApiSettingsForm, { section: 'github', current: {} }),
    );
    expect(html).not.toContain('ghc-api-settings-modified');
    // All defaults still render:
    expect(html).toContain('Default: 60000 ms');
    expect(html).toContain('Default: 24 hours');
  });
});