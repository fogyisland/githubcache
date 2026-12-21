/**
 * Detects Next.js / webpack chunk loading failures. After a deployment,
 * browsers can hold references to old content-hashed chunks that no
 * longer exist on the server (or whose disk cache entry is corrupted,
 * surfacing as `net::ERR_CACHE_READ_FAILURE`). The recovery is a single
 * hard reload, guarded by a short sessionStorage cooldown so a persistently
 * broken asset never causes a reload loop.
 */
const RELOAD_GUARD_KEY = 'ghc.chunkReload.at';
const RELOAD_COOLDOWN_MS = 30_000;

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const e = error as { name?: unknown; message?: unknown };
  const name = typeof e.name === 'string' ? e.name : '';
  const message = typeof e.message === 'string' ? e.message : '';
  if (name === 'ChunkLoadError') return true;
  if (/Loading chunk \d+ failed|Loading CSS chunk|Failed to fetch dynamically imported module/i.test(message)) {
    return true;
  }
  if (/ChunkLoadError/i.test(message)) return true;
  return false;
}

export function isChunkResourceUrl(url: string): boolean {
  return /\/_next\/static\/(chunks|css)\//.test(url) || /\/_next\/static\/[^/]+\/_buildManifest/.test(url);
}

/**
 * Attempt a one-time recovery reload when a chunk fails to load. Browser
 * only — returns false during SSR or when the cooldown guard is active.
 */
export function reloadOnceForChunkError(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const now = Date.now();
    const last = Number(window.sessionStorage.getItem(RELOAD_GUARD_KEY) ?? '0');
    if (Number.isFinite(last) && now - last < RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(now));
  } catch {
    // If storage is unavailable, still allow a single reload below.
  }
  window.location.reload();
  return true;
}
