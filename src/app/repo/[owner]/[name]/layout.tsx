import { Fraunces } from 'next/font/google';
import type { ReactElement, ReactNode } from 'react';

const fraunces = Fraunces({
  subsets: ['latin'],
  variable: '--font-serif',
  display: 'swap',
});

/**
 * Route-scoped font wrapper so Fraunces (used only on the repo detail
 * hero) is not downloaded on the homepage or admin pages.
 */
export default function RepoDetailLayout({
  children,
}: {
  children: ReactNode;
}): ReactElement {
  return <div className={fraunces.variable}>{children}</div>;
}
