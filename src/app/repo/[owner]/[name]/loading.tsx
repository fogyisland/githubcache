import type { ReactElement } from 'react';

export default function RepoDetailLoading(): ReactElement {
  return (
    <main className="mx-auto max-w-4xl space-y-6 px-4 py-12" aria-busy="true" aria-label="Loading">
      <div className="ghc-shimmer h-4 w-28" />
      <div className="ghc-shimmer h-10 w-72" />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="ghc-shimmer h-20 w-full" />
        <div className="ghc-shimmer h-20 w-full" />
        <div className="ghc-shimmer h-20 w-full" />
        <div className="ghc-shimmer h-20 w-full" />
        <div className="ghc-shimmer h-20 w-full" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="ghc-shimmer h-56 w-full" />
        <div className="ghc-shimmer h-56 w-full" />
      </div>
    </main>
  );
}
