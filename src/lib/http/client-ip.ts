import { env } from '@/lib/config/env';

/**
 * Extract the client IP from request headers. Used for per-IP rate-limit
 * + audit logging.
 *
 * When TRUST_PROXY=true and X-Forwarded-For / X-Real-IP is set, the
 * left-most address in the chain is returned (truncated to 45 chars to
 * match DB VARCHAR(45) columns). When TRUST_PROXY=false, proxy headers
 * are untrusted and ignored, returning 'unknown'.
 */
export function clientIpFromHeaders(headers: Headers): string {
  if (env.TRUST_PROXY) {
    const fwd = headers.get('x-forwarded-for');
    if (fwd) {
      const first = fwd.split(',')[0]?.trim();
      if (first) return first.slice(0, 45);
    }
    const real = headers.get('x-real-ip');
    if (real) {
      const trimmed = real.trim();
      if (trimmed) return trimmed.slice(0, 45);
    }
  }
  return 'unknown';
}
