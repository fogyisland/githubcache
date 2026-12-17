/**
 * Verify ingestion state from cloud MySQL.
 * Run on cloud after deploy:
 *   DATABASE_URL=... npx tsx scripts/verify-ingestion-state.ts
 */
import { prisma } from '../src/lib/db/client';

async function main() {
  const [
    totalRepos,
    reposByStatus,
    refreshJobsTotal,
    refreshJobsByStatus,
    latestRefreshJobs,
    latestRepos,
  ] = await Promise.all([
    prisma.repository.count(),
    prisma.repository.groupBy({ by: ['fetchStatus'], _count: true }),
    prisma.refreshJob.count(),
    prisma.refreshJob.groupBy({ by: ['status'], _count: true }),
    prisma.refreshJob.findMany({
      orderBy: { updatedAt: 'desc' },
      take: 10,
      select: { status: true, owner: true, name: true, attempts: true, lastError: true, updatedAt: true },
    }),
    prisma.repository.findMany({
      orderBy: { lastFetchedAt: 'desc' },
      take: 5,
      select: { owner: true, name: true, lastFetchedAt: true, fetchStatus: true },
    }),
  ]);

  console.log('=== repositories ===');
  console.log('total:', totalRepos);
  console.log('by fetchStatus:', reposByStatus);

  console.log('\n=== refresh_jobs ===');
  console.log('total:', refreshJobsTotal);
  console.log('by status:', refreshJobsByStatus);

  console.log('\n=== latest 10 refresh jobs ===');
  for (const j of latestRefreshJobs) {
    console.log(`  ${j.updatedAt.toISOString()} ${j.status.padEnd(10)} ${j.owner}/${j.name} attempts=${j.attempts} err=${(j.lastError ?? '').slice(0, 60)}`);
  }

  console.log('\n=== latest 5 repositories by lastFetchedAt ===');
  for (const r of latestRepos) {
    console.log(`  ${(r.lastFetchedAt ?? new Date(0)).toISOString()} ${r.fetchStatus} ${r.owner}/${r.name}`);
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
