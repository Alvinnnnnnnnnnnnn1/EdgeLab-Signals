'use client';
// Primary navigation with the current page marked. Presentation only.
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const links = [{ href: '/', label: 'Strategy Lab' }, { href: '/models', label: 'Other models' }, { href: '/status', label: 'Status' }];

export function PrimaryNav() {
  const path = usePathname() ?? '/';
  return <nav aria-label="Primary navigation" className="primary-nav">
    {links.map(l => <Link key={l.href} href={l.href} aria-current={(l.href === '/' ? path === '/' : path.startsWith(l.href)) ? 'page' : undefined}>{l.label}</Link>)}
  </nav>;
}
