'use client';

import { useEffect } from 'react';
import {
  isChunkLoadError,
  isChunkResourceUrl,
  reloadOnceForChunkError,
} from '@/lib/errors/chunk-load';

/**
 * Global recovery for stale chunk references after a deploy.
 *
 * - Catches window error events whose message matches ChunkLoadError (or
 *   dynamic-import failures) and performs a guarded one-time reload.
 * - Catches resource load errors for `/_next/static/chunks/*` files (for
 *   example `net::ERR_CACHE_READ_FAILURE`) which don't carry a message on
 *   the ErrorEvent itself.
 *
 * The reload cooldown lives in sessionStorage so a genuinely broken asset
 * surfaces the normal error boundary instead of reloading forever.
 */
export function ChunkLoadRecovery(): null {
  useEffect(() => {
    function onError(event: ErrorEvent): void {
      if (event.error && isChunkLoadError(event.error)) {
        reloadOnceForChunkError();
        return;
      }
      if (isChunkLoadError({ message: event.message })) {
        reloadOnceForChunkError();
        return;
      }
      const target = event.target as HTMLElement | null;
      if (!target) return;
      const tag = target.tagName;
      if (tag !== 'SCRIPT' && tag !== 'LINK') return;
      const url =
        (target as HTMLScriptElement).src ?? (target as HTMLLinkElement).href ?? '';
      if (url && isChunkResourceUrl(url)) {
        reloadOnceForChunkError();
      }
    }

    function onUnhandledRejection(event: PromiseRejectionEvent): void {
      if (isChunkLoadError(event.reason)) {
        reloadOnceForChunkError();
      }
    }

    window.addEventListener('error', onError, { capture: true });
    window.addEventListener('unhandledrejection', onUnhandledRejection, { capture: true });
    return () => {
      window.removeEventListener('error', onError, { capture: true } as EventListenerOptions);
      window.removeEventListener('unhandledrejection', onUnhandledRejection, {
        capture: true,
      } as EventListenerOptions);
    };
  }, []);
  return null;
}
