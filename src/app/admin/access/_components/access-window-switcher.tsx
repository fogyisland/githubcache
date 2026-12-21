'use client';

import Link from 'next/link';
import type { ReactElement } from 'react';

interface Props {
  current: '24h' | '7d' | '30d';
  preserved?: Record<string, string | undefined>;
}

const WINDOWS: Array<{ id: '24h' | '7d' | '30d'; label: string }> = [
  { id: '24h', label: '24h' },
  { id: '7d', label: '7d' },
  { id: '30d', label: '30d' },
];

/** URL-driven window switcher for /admin/access (server-rendered links). */
export function AccessWindowSwitcher({ current, preserved = {} }: Props): ReactElement {
  function hrefFor(w: '24h' | '7d' | '30d'): string {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(preserved)) {
      if (v !== undefined && k !== 'window' && k !== 'offset') params.set(k, v);
    }
    params.set('window', w);
    return `/admin/access?${params.toString()}`;
  }

  return (
    <div className="inline-flex rounded-md border border-gray-200 bg-white p-0.5">
      {WINDOWS.map((w) => (
        <Link
          key={w.id}
          href={hrefFor(w.id)}
          aria-current={current === w.id ? 'page' : undefined}
          className={`px-3 py-1 text-sm rounded ${
            current === w.id
              ? 'bg-indigo-50 text-indigo-700'
              : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          {w.label}
        </Link>
      ))}
    </div>
  );
}
