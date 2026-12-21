import { describe, it, expect, vi } from 'vitest';
import type { PaletteData } from '@/app/admin/_components/command-palette';

// Mock DB so the test is hermetic — palette-loader calls `prisma.user.findMany`
// and `queryAuditLog`. We don't care about those for this assertion.
vi.mock('@/lib/db/client', () => ({
  prisma: {
    user: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock('@/lib/db/audit', () => ({
  queryAuditLog: vi.fn(async () => ({ rows: [], total: 0 })),
  getActorEmails: vi.fn(async () => new Map()),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(async () => {
    return (key: string) => key; // pass-through; titles aren't asserted
  }),
}));

import { loadPaletteData } from '@/lib/admin/palette-loader';

describe('palette-loader — sections (M30.9 F1, M32.7.7-b)', () => {
  it('admin sees all 24 sections (21 + M33 refresh-jobs + M35 ingestion-report + M38 system-settings + access)', async () => {
    const data: PaletteData = await loadPaletteData('admin');
    expect(data.sections).toHaveLength(24);
    const slugs = data.sections.map((s) => s.slug).sort();
    expect(slugs).toEqual([
      'about', 'access', 'api-keys', 'api-settings', 'audit', 'dashboard',
      'database', 'email', 'email-log', 'github-tokens',
      'import', 'ingestion', 'ingestion-report', 'insights', 'providers', 'queries',
      'queue', 'refresh', 'refresh-jobs', 'reports', 'repositories',
      'system-settings', 'users', 'webhooks',
    ]);
  });

  it('operator sees only operator-visible sections (8 total)', async () => {
    // palette-loader applies per-section `roles` only — `reports`,
    // `queries`, and `about` are inside admin-only sidebar groups but
    // their section-level `roles` include 'operator', so they appear
    // in the palette. This matches existing M30 design: sidebar is
    // group-gated, palette is section-level. `about` is operator-visible
    // because it's a read-only public-facing info page (M32.7.7-c).
    const data: PaletteData = await loadPaletteData('operator');
    const slugs = data.sections.map((s) => s.slug).sort();
    expect(slugs).toEqual([
      'about', 'access', 'api-keys', 'dashboard', 'github-tokens', 'queries', 'reports', 'repositories',
    ]);
  });

  it('every section has a non-empty title, icon, href', async () => {
    const data = await loadPaletteData('admin');
    for (const s of data.sections) {
      expect(s.slug).toBeTruthy();
      expect(s.title).toBeTruthy();
      expect(s.icon).toBeTruthy();
      expect(s.href).toMatch(/^\/admin/);
    }
  });
});
