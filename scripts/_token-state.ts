import { prisma } from '../src/lib/db/client';
const tokens = await prisma.githubToken.findMany({ orderBy: { id: 'asc' } });
for (const t of tokens) {
  console.log(JSON.stringify({
    id: String(t.id),
    label: t.label,
    status: t.status,
    hasPlaintextToken: t.token !== null && t.token.length > 0,
    tokenLen: t.token?.length ?? 0,
  }, null, 2));
}
await prisma.$disconnect();