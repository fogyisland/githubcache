import type { ReactElement } from 'react';

export default function StatusLoading(): ReactElement {
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-12" aria-busy="true" aria-label="Loading">
      <div className="space-y-2">
        <div className="ghc-shimmer h-4 w-24" />
        <div className="ghc-shimmer h-8 w-56" />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="ghc-shimmer h-24 w-full" />
        <div className="ghc-shimmer h-24 w-full" />
        <div className="ghc-shimmer h-24 w-full" />
        <div className="ghc-shimmer h-24 w-full" />
      </div>
      <div className="ghc-shimmer h-64 w-full" />
    </main>
  );
}
