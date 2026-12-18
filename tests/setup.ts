import { config } from 'dotenv';

config({ path: '.env' });

// Integration tests exercise per-IP throttling by injecting X-Forwarded-For
// headers, which `clientIpFromHeaders()` only trusts when TRUST_PROXY is on
// (default is false in production to prevent spoofing). Simulate the reverse
// proxy tier in tests unless a test explicitly overrides it.
process.env.TRUST_PROXY ??= 'true';

export {};
