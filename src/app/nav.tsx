'use client';
// Primary navigation with the current page marked. No prefetch: the remote gateway serves one dynamic request at a time,
// and background prefetches of /models and /status would take that slot and turn a real click into "Dashboard busy".
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const links = [{ href: '/', label: 'Live' }, { href: '/lab', label: 'Current forecaster' }, { href: '/opus', label: 'Opus v2 challenger' }, { href: '/standouts', label: 'Standouts' }, { href: '/parlays', label: 'Parlays' }, { href: '/models', label: 'Other models' }, { href: '/status', label: 'Status' }];

export function PrimaryNav() {
  const path = usePathname() ?? '/';
  return <nav aria-label="Primary navigation" className="primary-nav">
    {links.map(l => <Link key={l.href} href={l.href} prefetch={false} aria-current={(l.href === '/' ? path === '/' || path.startsWith('/live') : path.startsWith(l.href)) ? 'page' : undefined}>{l.label}</Link>)}
  </nav>;
}
