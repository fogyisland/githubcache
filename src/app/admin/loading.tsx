import type { ReactElement } from 'react';

export default function AdminLoading(): ReactElement {
  return (
    <div className="ghc-admin-page space-y-6" aria-busy="true" aria-label="Loading">
      <div className="space-y-2">
        <div className="ghc-shimmer h-4 w-32" />
        <div className="ghc-shimmer h-8 w-64" />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="ghc-shimmer h-24 w-full" />
        <div className="ghc-shimmer h-24 w-full" />
        <div className="ghc-shimmer h-24 w-full" />
        <div className="ghc-shimmer h-24 w-full" />
      </div>
      <div className="ghc-shimmer h-64 w-full" />
    </div>
  );
}
