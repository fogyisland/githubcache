import type { ReactElement } from 'react';

export default function AccountLoading(): ReactElement {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading">
      <div className="space-y-2">
        <div className="ghc-shimmer h-7 w-48" />
        <div className="ghc-shimmer h-4 w-72" />
      </div>
      <div className="ghc-shimmer h-36 w-full" />
      <div className="ghc-shimmer h-48 w-full" />
    </div>
  );
}
