import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/healthz
 *
 * Lightweight liveness probe for process managers (pm2 / systemd / k8s).
 * Intentionally avoids touching the database or external services so a brief
 * DB hiccup does not trigger unnecessary process restarts.
 */
export function GET(): Response {
  return NextResponse.json(
    {
      ok: true,
      uptimeSec: Math.floor(process.uptime()),
      nodeVersion: process.version,
    },
    { status: 200 },
  );
}
