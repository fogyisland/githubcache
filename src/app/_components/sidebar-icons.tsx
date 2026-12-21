import type { ReactElement, SVGProps } from 'react';

/**
 * M28 — admin sidebar SVG icons.
 *
 * Replaces the previous Unicode glyph menu (◉◐⌬⊕⊟⊰⊱⊡◰◭↻⊞⊜◬✉) with
 * Lucide-style 24×24 stroke icons. Web Interface Guidelines:
 * "No emojis as icons (use SVG: Heroicons/Lucide)". Unicode symbols are
 * marginally better than emoji but still render differently across
 * platforms / fonts and lack the visual hierarchy that a real icon
 * family gives.
 *
 * Icons are stroked, not filled, at 1.6px stroke width to match a
 * 16px rendered size. Color follows `currentColor` so the existing
 * sidebar active/hover rules work without per-icon overrides.
 *
 * If/when the project adds `@radix-ui/react-icons` or `lucide-react`
 * as a dependency, this file can be replaced with direct imports —
 * the public surface (icon name strings in ADMIN_SECTIONS) is the
 * stable contract.
 */

type IconProps = SVGProps<SVGSVGElement>;

function baseProps(extra?: IconProps): IconProps {
  return {
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    ...extra,
  };
}

const PATHS = {
  dashboard: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3v18M3 12h18" />
    </>
  ),
  access: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3a15 15 0 0 1 0 18a15 15 0 0 1 0-18" />
    </>
  ),
  users: (
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </>
  ),
  'api-keys': (
    <>
      <circle cx="7.5" cy="15.5" r="3.5" />
      <path d="m21 2-9.6 9.6" />
      <path d="m15.5 7.5 3 3L22 7l-3-3" />
    </>
  ),
  'github-tokens': (
    <>
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
    </>
  ),
  reports: (
    <>
      <path d="M3 3h18v18H3z" />
      <path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
    </>
  ),
  queries: (
    <>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </>
  ),
  ingestion: (
    <>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="M7 10l5 5 5-5" />
      <path d="M12 15V3" />
    </>
  ),
  providers: (
    <>
      <path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
      <rect x="3" y="3" width="18" height="18" rx="2" />
    </>
  ),
  repositories: (
    <>
      <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
    </>
  ),
  audit: (
    <>
      <path d="M3 3h18v18H3z" />
      <path d="m9 9 6 6M15 9l-6 6" />
    </>
  ),
  refresh: (
    <>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M3 21v-5h5" />
    </>
  ),
  queue: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </>
  ),
  webhooks: (
    <>
      <path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2" />
      <path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06" />
      <path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8" />
    </>
  ),
  database: (
    <>
      <ellipse cx="12" cy="5" rx="9" ry="3" />
      <path d="M3 5v14a9 3 0 0 0 18 0V5" />
      <path d="M3 12a9 3 0 0 0 18 0" />
    </>
  ),
  insights: (
    <>
      <path d="M3 3v18h18" />
      <path d="m19 9-5 5-4-4-3 3" />
    </>
  ),
  email: (
    <>
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="m22 6-10 7L2 6" />
    </>
  ),
  'email-log': (
    <>
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="m22 6-10 7L2 6" />
      <path d="M7 14h4M7 17h10" />
    </>
  ),
  // M32.7.7-b — down-arrow-into-tray (distinct from ingestion's
  // down-arrow-into-stack so the sidebar visually differentiates the
  // "import from another DB" route from the "ingest GitHub data" route).
  import: (
    <>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="M7 10l5 5 5-5" />
      <path d="M12 15V3" />
      <rect x="3" y="3" width="18" height="18" rx="2" />
    </>
  ),
  // About — info circle (matches the original About dialog trigger icon).
  about: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4M12 8h.01" />
    </>
  ),
} as const;

export type SidebarIconName = keyof typeof PATHS;

export function SidebarIcon({
  name,
  className,
}: {
  name: SidebarIconName;
  className?: string;
}): ReactElement {
  return (
    <svg
      className={className}
      {...baseProps()}
    >
      {PATHS[name]}
    </svg>
  );
}