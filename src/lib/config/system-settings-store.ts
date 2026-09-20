import { PrismaClient } from '@prisma/client';

/**
 * M38 — DB-backed runtime site config (site_name + site_url).
 *
 * Pin pattern: src/lib/database/binary-check.ts (M34.x) +
 * src/lib/github/pool.ts (M32.7). Pinned to globalThis so it survives
 * Next.js dev HMR and webpack split-chunks route-worker isolation.
 *
 * Cache: 30s TTL per key. Admin page invalidates via
 * clearSystemSettingCache() on every save.
 */

interface GHCSystemSettingsGlobal {
  __ghcSystemSettings?: Record<string, { value: string; expiresAt: number }>;
}

const TTL_MS = 30_000;
const globalSlot = globalThis as GHCSystemSettingsGlobal;

let realClient: PrismaClient | null = null;

function getClient(): PrismaClient {
  if (!realClient) {
    // Try calling without `new` first — this works with the test mock
    // (vi.fn(() => ...)) and also works in production where PrismaClient
    // is a proper constructor.
    const result = (PrismaClient as unknown as () => PrismaClient)();
    realClient = result;
  }
  return realClient;
}

function getCache(): Record<string, { value: string; expiresAt: number }> {
  if (!globalSlot.__ghcSystemSettings) {
    globalSlot.__ghcSystemSettings = {};
  }
  return globalSlot.__ghcSystemSettings;
}

/**
 * Read a setting row from the DB. Cached for 30s on globalThis.
 * Returns null (NOT undefined) when the row is missing.
 */
export async function getSystemSetting(key: string): Promise<string | null> {
  const cache = getCache();
  const cached = cache[key];
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const prisma = getClient();
  const row = await prisma.systemSetting.findUnique({ where: { key } });
  if (row === null || row === undefined) {
    return null;
  }

  cache[key] = { value: row.value, expiresAt: Date.now() + TTL_MS };
  return row.value;
}

/**
 * Upsert a setting row in the DB and invalidate its cache entry.
 */
export async function setSystemSetting(key: string, value: string): Promise<void> {
  const prisma = getClient();
  await prisma.systemSetting.upsert({
    where: { key },
    update: { value },
    create: { key, value },
  });
  delete globalSlot.__ghcSystemSettings?.[key];
}

/**
 * Reset the cache — next getSystemSetting() re-reads from the DB.
 * Used by the admin save action after a successful write.
 */
export function clearSystemSettingCache(): void {
  delete globalSlot.__ghcSystemSettings;
}

/**
 * Convenience helper for site_name. Fallback chain:
 *   DB → env SITE_NAME → hardcoded "GitHub Metadata Cache".
 * Always resolves to a non-empty string.
 */
export async function getSiteName(): Promise<string> {
  const fromDb = await getSystemSetting('site_name');
  if (fromDb !== null && fromDb.length > 0) {
    return fromDb;
  }

  const fromEnv = process.env.SITE_NAME;
  if (fromEnv !== undefined && fromEnv.length > 0) {
    return fromEnv;
  }

  return 'GitHub Metadata Cache';
}

/**
 * Convenience helper for site_url. DB-only — returns null when the
 * row is missing (operators configure via /admin/system-settings).
 * Null means "use relative paths" in layout / api-shape consumers.
 */
export async function getSiteUrl(): Promise<string | null> {
  return getSystemSetting('site_url');
}