import type { ReactElement } from 'react';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { FetchStatus, RefreshJobStatus } from '@prisma/client';
import { findRepoByCanonical } from '@/lib/db/repositories';
import { prisma } from '@/lib/db/client';
import { getActorEmails } from '@/lib/db/audit';
import { validateSession } from '@/lib/auth/session';
import { AdminPageHeader } from '@/app/admin/_components/admin-page-header';
import { AdminTable, type AdminColumn } from '@/app/admin/_components/admin-table';
import { AdminStatusChip, type AdminChipVariant } from '@/app/admin/_components/admin-status-chip';
import { formatDateTime } from '@/lib/format/datetime';
import { resolveRequestTimezone } from '@/lib/timezone/resolve';
import {
  bucketRepoNode,
  NodeBucketSection,
} from '@/lib/admin/repo-node-sections';
import {
  getCloneUrl,
  getContributors,
  getFork,
  getIsTemplate,
  getLanguages,
  getOpenIssues,
  getParent,
  getReadme,
  getSizeKb,
  getSshUrl,
  getTags,
  getVisibility,
} from '@/lib/repo/metadata';

interface PageProps {
  params: Promise<{ owner: string; name: string }>;
}

interface RefreshRow {
 id: bigint;
 scheduledFor: Date;
 updatedAt: Date;
 status: RefreshJobStatus;
 priority: number;
 attempts: number;
 lastError: string | null;
}

interface AuditRow {
 id: bigint;
 createdAt: Date;
 action: string;
 actorUserId: bigint | null;
 ip: string | null;
 metadata: unknown;
}

interface ReleaseRow {
 id: bigint;
 tag: string;
 name: string | null;
 publishedAt: Date;
 prerelease: boolean;
 draft: boolean;
}

interface BranchRow {
 id: bigint;
 name: string;
 protected: boolean;
 lastCommitSha: string | null;
}

const FETCH_STATUS_VARIANT: Record<FetchStatus, AdminChipVariant> = {
 ok: 'ok',
 not_found: 'warn',
 forbidden: 'warn',
 error: 'danger',
};

const REFRESH_STATUS_VARIANT: Record<RefreshJobStatus, AdminChipVariant> = {
 done: 'ok',
 failed: 'danger',
 pending: 'neutral',
 in_progress: 'warn',
};

const REFRESH_PAGE_SIZE = 25;
const AUDIT_PAGE_SIZE = 25;

/**
 * Server action stub for the manual re-fetch button. Wired through a
 * `<form>` so the markup can be progressively enhanced; the real API
 * endpoint (POST /api/admin/repositories/{owner}/{name}/refresh) is a
 * follow-up. For now we just revalidate the page so the user sees the
 * current state.
 */
async function enqueueRefreshAction(): Promise<void> {
 'use server';
 // Intentionally a no-op for the UI scaffold — the real endpoint
 // enqueueing a refresh_job is a separate follow-up. We revalidate the
 // current path so any pending state shows up.
 const { revalidatePath } = await import('next/cache');
 revalidatePath('/admin/repositories');
}

/**
 * Admin → Repository detail (M24 task 295).
 *
 * Operator-facing page reached by clicking a row in /admin/repositories.
 * Shows the cached row, recent refresh_jobs for this repo, and recent
 * audit_log entries targeted at this repo. A manual re-fetch button
 * posts to a stub server action (the API endpoint is a follow-up).
 *
 * Audit filter: includes both forms written by the existing code base —
 * - scheduler writes `targetId = owner/name` (refresh-one.ts)
 * - manual trigger writes `targetId = String(repoId)` (refresh/route.ts)
 * so we match either. See M24 deviation note.
 */
export default async function AdminRepositoryDetailPage({
  params,
}: PageProps): Promise<ReactElement> {
 const p = await params;
 const owner = decodeURIComponent(p.owner);
 const name = decodeURIComponent(p.name);

 // Layout already validated the session; we don't gate again here.
 const cookieStore = await cookies();
 const cookieMap = Object.fromEntries(
 cookieStore.getAll().map((c) => [c.name, c.value]),
 );
 const session = await validateSession({
 headers: new Headers(),
 cookies: {
 get: (key: string) =>
 cookieMap[key] !== undefined ? { value: cookieMap[key]! } : undefined,
 },
 });
 const userTz = await resolveRequestTimezone({ dbValue: session?.timezone ?? null });

 const repo = await findRepoByCanonical(owner, name);
 if (!repo) notFound();

 const repoIdString = repo.id.toString();
 const canonicalId = `${owner}/${name}`;
 const visibility = getVisibility(repo.metadata);
 const isFork = getFork(repo.metadata);
 const isTemplate = getIsTemplate(repo.metadata);
 const openIssues = getOpenIssues(repo.metadata);
 const sizeKb = getSizeKb(repo.metadata);
 const parent = getParent(repo.metadata);
 const cloneUrl = getCloneUrl(repo.metadata);
 const sshUrl = getSshUrl(repo.metadata);
 const languages = getLanguages(repo.metadata);
 const contributors = getContributors(repo.metadata);
 const tags = getTags(repo.metadata);
 const readme = getReadme(repo.metadata);

 const [refreshJobs, auditRows, releases, branches, counts] = await Promise.all([
 prisma.refreshJob.findMany({
 where: { repositoryId: repo.id },
 orderBy: { updatedAt: 'desc' },
 take: REFRESH_PAGE_SIZE,
 }),
 // Match either form of targetId that existing writers emit — see the
 // file-level comment for context.
 prisma.auditLog.findMany({
 where: {
 targetType: 'repository',
 targetId: { in: [repoIdString, canonicalId] },
 },
 orderBy: { createdAt: 'desc' },
 take: AUDIT_PAGE_SIZE,
 }),
 // M32.7.8 closed the write-side gap: storeRepoMetadata mirrors
 // fetched releases into the `repo_releases` child table, but the
 // admin detail page never read from it. Show top 50 (most-recent
 // first) so operators can verify what GitHub returned on the last
 // refresh.
 prisma.repoRelease.findMany({
 where: { repositoryId: repo.id },
 orderBy: { publishedAt: 'desc' },
 take: 50,
 }),
 // Branches are unbounded in count in the wild (hundreds for
 // monorepos), so we cap at 100 and show "..." visually via count.
 // Order alphabetically so the default branch is findable.
 prisma.repoBranch.findMany({
 where: { repositoryId: repo.id },
 orderBy: { name: 'asc' },
 take: 100,
 }),
 // M34.x — exact counts for the status-card summary rows. The findMany
 // results above are capped at 50/100, so showing `releases.length` /
 // `branches.length` would lie for repos with more cached rows than
 // the take limit. `_count` is one query, cheap on indexed children.
 prisma.repository.findUnique({
 where: { id: repo.id },
 select: {
 _count: {
 select: { releases: true, branches: true },
 },
 },
 }),
 ]);

 const t = await getTranslations('admin.repositories.detail');

 const actorIds = [
 ...new Set(
 auditRows
 .map((r) => r.actorUserId)
 .filter((id): id is bigint => id !== null),
 ),
 ];
 const actorEmails = await getActorEmails(actorIds);

 const refreshColumns: AdminColumn<RefreshRow>[] = [
 {
 key: 'when',
 header: t('column.when'),
 render: (r) => formatDateTime(r.scheduledFor, userTz),
 },
 {
 key: 'status',
 header: t('column.status'),
 render: (r) => (
 <AdminStatusChip variant={REFRESH_STATUS_VARIANT[r.status]}>
 {r.status}
 </AdminStatusChip>
 ),
 },
 {
 key: 'priority',
 header: t('column.priority'),
 align: 'right',
 render: (r) => r.priority,
 },
 {
 key: 'attempts',
 header: t('column.attempts'),
 align: 'right',
 render: (r) => r.attempts,
 },
 {
 key: 'error',
 header: t('column.error'),
 render: (r) =>
 r.lastError ? (
 <span
 className="ghc-admin-error-cell"
 title={r.lastError}
 >
 {r.lastError.length > 80 ? `${r.lastError.slice(0, 80)}…` : r.lastError}
 </span>
 ) : (
 <span className="ghc-admin-muted">—</span>
 ),
 },
 ];

 const auditColumns: AdminColumn<AuditRow>[] = [
 {
 key: 'when',
 header: t('column.when'),
 render: (r) => formatDateTime(r.createdAt, userTz),
 },
 {
 key: 'action',
 header: t('column.action'),
 render: (r) => (
 <AdminStatusChip variant="neutral">{r.action}</AdminStatusChip>
 ),
 },
 {
 key: 'actor',
 header: t('column.actor'),
 render: (r) =>
 r.actorUserId
 ? (actorEmails.get(r.actorUserId) ?? `#${r.actorUserId.toString()}`)
 : '—',
 },
 {
 key: 'ip',
 header: t('column.ip'),
 render: (r) => r.ip ?? '—',
 },
 {
 key: 'metadata',
 header: 'metadata',
 render: (r) => (
 <code className="ghc-admin-mono">
 {JSON.stringify(r.metadata)}
 </code>
 ),
 },
 ];

 // M32.7.8 mirror child tables — the cache write path now persists
 // releases and branches here, but this detail page never read them.
 // Columns are kept minimal (operator-facing card view, no actions).
 const releaseColumns: AdminColumn<ReleaseRow>[] = [
 {
 key: 'tag',
 header: t('column.tag'),
 render: (r) => (
 <code className="ghc-admin-mono">{r.tag}</code>
 ),
 },
 {
 key: 'name',
 header: t('column.releaseName'),
 render: (r) => r.name ?? '—',
 },
 {
 key: 'publishedAt',
 header: t('column.publishedAt'),
 render: (r) => formatDateTime(r.publishedAt, userTz),
 },
 {
 key: 'flags',
 header: t('column.flags'),
 render: (r) => {
 if (!r.prerelease && !r.draft) return '—';
 const flags: string[] = [];
 if (r.prerelease) flags.push(t('flagPrerelease'));
 if (r.draft) flags.push(t('flagDraft'));
 return (
 <AdminStatusChip variant="warn">{flags.join(' · ')}</AdminStatusChip>
 );
 },
 },
 ];

 const branchColumns: AdminColumn<BranchRow>[] = [
 {
 key: 'name',
 header: t('column.branchName'),
 render: (b) => (
 <code className="ghc-admin-mono">{b.name}</code>
 ),
 },
 {
 key: 'protected',
 header: t('column.protected'),
 render: (b) =>
 b.protected ? (
 <AdminStatusChip variant="warn">{t('flagProtected')}</AdminStatusChip>
 ) : (
 '—'
 ),
 },
 {
 key: 'lastCommitSha',
 header: t('column.lastCommitSha'),
 render: (b) =>
 b.lastCommitSha ? (
 <code className="ghc-admin-mono">
 {b.lastCommitSha.slice(0, 12)}
 </code>
 ) : (
 '—'
 ),
 },
 ];

 return (
 <div className="ghc-admin-page">
 <AdminPageHeader
 breadcrumb={[
 { label: t('breadcrumbAdmin'), href: '/admin' },
 { label: t('breadcrumbRepositories'), href: '/admin/repositories' },
 { label: canonicalId },
 ]}
 title={t('title', { owner, name })}
 />

 <section className="ghc-admin-detail-card">
 <h2 className="ghc-admin-section-title">{t('statusHeading')}</h2>
 <dl className="ghc-admin-detail-dl">
 <div className="ghc-admin-detail-row">
 <dt>owner</dt>
 <dd>
 <code className="ghc-admin-mono">{repo.owner}</code>
 </dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>name</dt>
 <dd>
 <code className="ghc-admin-mono">{repo.name}</code>
 </dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('statusHeading')}</dt>
 <dd>
 <AdminStatusChip variant={FETCH_STATUS_VARIANT[repo.fetchStatus]}>
 {repo.fetchStatus}
 </AdminStatusChip>
 </dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('lastFetched')}</dt>
 <dd>
 {repo.lastFetchedAt
 ? formatDateTime(repo.lastFetchedAt, userTz)
 : '—'}
 </dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('createdAt')}</dt>
 <dd>{formatDateTime(repo.createdAt, userTz)}</dd>
 </div>
 {/* M34.x — release/branch summary rows. `latestRelease` reads from the
 already-loaded releases array (top-1 by publishedAt desc). Counts use
 the exact `_count` aggregation so we don't lie when a repo has more
 cached rows than the table's take limit (50/100). */}
 <div className="ghc-admin-detail-row">
 <dt>{t('latestRelease')}</dt>
 <dd>
 {releases[0] ? (
 <code className="ghc-admin-mono">{releases[0].tag}</code>
 ) : (
 <span className="ghc-admin-muted">—</span>
 )}
 </dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('defaultBranch')}</dt>
 <dd>
 <code className="ghc-admin-mono">{repo.defaultBranch ?? '—'}</code>
 </dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('releasesCount')}</dt>
 <dd>{counts?._count.releases ?? 0}</dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('branchesCount')}</dt>
 <dd>{counts?._count.branches ?? 0}</dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('visibility')}</dt>
 <dd>{visibility ?? (repo.private ? 'private' : 'public')}</dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('fork')}</dt>
 <dd>{isFork ? (parent ? parent.full_name : 'yes') : 'no'}</dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('template')}</dt>
 <dd>{isTemplate ? 'yes' : 'no'}</dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('openIssues')}</dt>
 <dd>{openIssues ?? '—'}</dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('size')}</dt>
 <dd>{sizeKb !== null ? `${sizeKb} KB` : '—'}</dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('languagesCount')}</dt>
 <dd>{languages.length}</dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('contributorsCount')}</dt>
 <dd>{contributors.length}</dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('tagsCount')}</dt>
 <dd>{tags.length}</dd>
 </div>
 <div className="ghc-admin-detail-row">
 <dt>{t('readme')}</dt>
 <dd>{readme ? readme.path : '—'}</dd>
 </div>
 {cloneUrl && (
 <div className="ghc-admin-detail-row">
 <dt>{t('cloneUrl')}</dt>
 <dd>
 <code className="ghc-admin-mono">{cloneUrl}</code>
 </dd>
 </div>
 )}
 {sshUrl && (
 <div className="ghc-admin-detail-row">
 <dt>{t('sshUrl')}</dt>
 <dd>
 <code className="ghc-admin-mono">{sshUrl}</code>
 </dd>
 </div>
 )}
 </dl>

 {/* Collapsible node JSON preview — bucketed by operator-meaningful
 sections (stats / license / owner / ...) so the ~50-field GitHub
 response doesn't read as one undifferentiated blob. The `stats`
 bucket opens by default; the rest collapse to avoid wall-of-JSON. */}
 <div className="ghc-api-shape mt-4" data-testid="ghc-admin-repo-node">
 <div className="ghc-api-shape-summary" data-testid="ghc-admin-repo-node-header">
 <span className="ghc-section-eyebrow">node</span>
 <span className="ghc-api-shape-hint">{canonicalId}</span>
 </div>
 <div className="ghc-admin-repo-node-sections">
 {bucketRepoNode(repo.node).map((b) => (
 <NodeBucketSection key={b.id} bucket={b} />
 ))}
 </div>
 </div>

 <form action={enqueueRefreshAction} className="mt-4">
 <button type="submit" className="ghc-btn-primary">
 {t('refreshNow')}
 </button>
 </form>
 </section>

 {(languages.length > 0 || contributors.length > 0 || tags.length > 0 || readme) && (
 <section className="ghc-admin-detail-card">
 <h2 className="ghc-admin-section-title">{t('extrasHeading')}</h2>
 {languages.length > 0 && (
 <div className="mb-3">
 <h3 className="ghc-section-eyebrow">{t('extrasLanguages')}</h3>
 <ul className="mt-1 space-y-1 text-sm">
 {languages.slice(0, 10).map((lang) => (
 <li key={lang.name} className="flex items-baseline justify-between gap-3">
 <span>{lang.name}</span>
 <span className="ghc-admin-mono">{lang.percentage.toFixed(1)}% · {lang.bytes} B</span>
 </li>
 ))}
 </ul>
 </div>
 )}
 {contributors.length > 0 && (
 <div className="mb-3">
 <h3 className="ghc-section-eyebrow">{t('extrasContributors')}</h3>
 <ul className="mt-1 space-y-1 text-sm">
 {contributors.slice(0, 10).map((c) => (
 <li key={c.login} className="flex items-baseline justify-between gap-3">
 <span className="ghc-admin-mono">{c.login}</span>
 <span className="ghc-admin-mono">{c.contributions}</span>
 </li>
 ))}
 </ul>
 </div>
 )}
 {tags.length > 0 && (
 <div className="mb-3">
 <h3 className="ghc-section-eyebrow">{t('extrasTags')}</h3>
 <div className="mt-1 flex flex-wrap gap-1">
 {tags.slice(0, 20).map((tag) => (
 <span key={tag.name} className="ghc-admin-chip ghc-admin-chip-neutral">
 <code className="ghc-admin-mono">{tag.name}</code>
 </span>
 ))}
 </div>
 </div>
 )}
 {readme && (
 <div>
 <h3 className="ghc-section-eyebrow">{t('extrasReadme')}</h3>
 <p className="mt-1 text-sm">
 <code className="ghc-admin-mono">{readme.path}</code> · {readme.size} B
 {readme.truncated ? ` · ${t('extrasTruncated')}` : ''}
 </p>
 </div>
 )}
 </section>
 )}

 <section>
 <h2 className="ghc-admin-section-title">
 {t('refreshHeading')}{' '}
 <span className="ghc-admin-section-count">
 ({refreshJobs.length})
 </span>
 </h2>
 <AdminTable<RefreshRow>
 columns={refreshColumns}
 rows={refreshJobs}
 emptyTitle={t('refreshEmpty')}
 ariaLabel={t('refreshHeading')}
 />
 </section>

 <section>
 <h2 className="ghc-admin-section-title">
 {t('auditHeading')}{' '}
 <span className="ghc-admin-section-count">({auditRows.length})</span>
 </h2>
 <AdminTable<AuditRow>
 columns={auditColumns}
 rows={auditRows}
 emptyTitle={t('auditEmpty')}
 ariaLabel={t('auditHeading')}
 />
 </section>

 <section>
 <h2 className="ghc-admin-section-title">
 {t('releasesHeading')}{' '}
 <span className="ghc-admin-section-count">({releases.length})</span>
 </h2>
 <AdminTable<ReleaseRow>
 columns={releaseColumns}
 rows={releases}
 emptyTitle={t('releasesEmpty')}
 ariaLabel={t('releasesHeading')}
 />
 </section>

 <section>
 <h2 className="ghc-admin-section-title">
 {t('branchesHeading')}{' '}
 <span className="ghc-admin-section-count">({branches.length})</span>
 </h2>
 <AdminTable<BranchRow>
 columns={branchColumns}
 rows={branches}
 emptyTitle={t('branchesEmpty')}
 ariaLabel={t('branchesHeading')}
 />
 </section>
 </div>
 );
}
