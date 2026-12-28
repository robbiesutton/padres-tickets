'use client';

import { usePathname } from 'next/navigation';
import { ScoreTicker } from './score-ticker';

export function ConditionalTicker() {
  const pathname = usePathname();
  if (
    pathname === '/' ||
    pathname.startsWith('/share/') ||
    pathname.startsWith('/dashboard') ||
    pathname.startsWith('/packages') ||
    pathname.startsWith('/signup') ||
    pathname.startsWith('/login') ||
    pathname.startsWith('/landing-v2') ||
    // Legal/content pages: a scores band (often "No games today") above the
    // footer reads as a bug there.
    [
      '/terms',
      '/privacy',
      '/cookies',
      '/acceptable-use',
      '/community-guidelines',
      '/do-not-sell',
      '/faq',
      '/about',
      '/contact',
    ].includes(pathname)
  )
    return null;
  return (
    <div className="hidden md:block">
      <ScoreTicker />
    </div>
  );
}
