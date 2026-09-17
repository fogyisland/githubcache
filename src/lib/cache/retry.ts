/**
 * Retry a transaction if Prisma reports a deadlock (P2034 / "Transaction failed").
 * Backoff: 100ms → 200ms → 400ms (3 attempts total).
 * Other errors propagate immediately.
 *
 * M35 (ingestion report) — closes the B方案 half of the user-approved B+A
 * fix for the cloud scheduler deadlock: A=`.env BATCH_SIZE=1` already in
 * place (止血), B=`withDeadlockRetry` 治本. Production symptom was Prisma
 * error P2034 ("Transaction failed due to a write conflict or a
 * deadlock") surfacing from concurrent $transaction calls on the same
 * `repositories` / `repo_branches` / `repo_releases` rows. A short retry
 * with exponential backoff lets the conflicting worker finish its commit
 * and unlocks the next attempt without escalating the refresh_job to a
 * terminal failure.
 *
 * Why exponential: back-to-back retries immediately would just hit the
 * same lock again. 100ms is the smallest sensible slot on a 60s scheduler
 * tick; 200/400ms grow quickly enough that we don't busy-loop.
 *
 * Why 3 attempts: enough to win the race in practice (the cloud prod
 * incident took 2 retries to clear); small enough that a genuinely
 * stuck row is surfaced within 700ms total rather than hiding behind
 * minutes of retries.
 */
export async function withDeadlockRetry<T>(fn: () => Promise<T>): Promise<T> {
  const delays = [100, 200, 400];
  let lastErr: unknown;
  for (let i = 0; i <= delays.length; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      const code = (e as { code?: string }).code;
      const msg = e instanceof Error ? e.message : '';
      const isDeadlock =
        code === 'P2034' ||
        msg.includes('Transaction failed due to a write conflict or a deadlock');
      if (!isDeadlock || i === delays.length) throw e;
      const delay = delays[i] ?? 100;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  // Unreachable: the loop either returns or throws. The line below exists
  // solely to satisfy the noUncheckedIndexedAccess-aware type checker that
  // `lastErr` is never used without being assigned.
  throw lastErr;
}
