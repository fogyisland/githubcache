// M38 — site chrome (layout.tsx, SiteHeader, SiteFooter, ApiShape) now
// reads the brand string from `@/lib/config/system-settings-store`
// via `await getSiteName()`. The fallback chain there is DB → env SITE_NAME
// → hardcoded default, so admin edits to /admin/system-settings take
// effect on next page render without a server restart.
//
// This `SITE_NAME` constant is DEPRECATED for new code but is still
// exported (synchronous env-var fallback) because the email-template
// helpers under `src/lib/email/templates/*` are sync functions called
// from already-resolved contexts and need a sync fallback. Migrating
// those callers is a follow-up — when that lands, remove this export
// and the search hits below will land on this deprecation comment.

export const SITE_NAME: string =
  process.env['SITE_NAME'] && process.env['SITE_NAME']!.length > 0
    ? process.env['SITE_NAME']!
    : 'GitHub Metadata Cache';
