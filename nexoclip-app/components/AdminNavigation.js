import Link from 'next/link';

export const adminLinks = [
  ['/admin', 'Command Center'],
  ['/admin/accounts', 'Accounts & Credits'],
  ['/admin/affiliates', 'Affiliates & Payouts'],
  ['/admin/billing', 'Billing & Orders'],
  ['/admin/economics', 'Unit Economics'],
  ['/admin/jobs', 'Jobs Monitor'],
  ['/admin/mailing', 'Mailing'],
];

const groups = [
  { label: 'Command Center', paths: ['/admin'] },
  { label: 'Growth & Users', paths: ['/admin/accounts', '/admin/affiliates', '/admin/mailing'] },
  { label: 'Finance & Ops', paths: ['/admin/billing', '/admin/economics', '/admin/jobs'] },
];

const icons = {
  '/admin': 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  '/admin/accounts': 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75 M13 7a4 4 0 1 1-8 0a4 4 0 0 1 8 0',
  '/admin/affiliates': 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2 M9 7a4 4 0 1 0 0-8a4 4 0 0 0 0 8 M23 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75',
  '/admin/billing': 'M6 3h12v18l-3-2-3 2-3-2-3 2z M9 7h6 M9 11h6 M9 15h3',
  '/admin/economics': 'M3 3v18h18 M7 15l4-5 4 3 5-8',
  '/admin/jobs': 'M9 3h6v4H9z M7 5H4v16h16V5h-3 M8 11h8 M8 15h5',
  '/admin/mailing': 'M3 5h18v14H3z M3 7l9 6 9-6',
};

export default function AdminNavigation({ active, onNavigate, mobile = false }) {
  return (
    <nav aria-label={mobile ? 'Admin navigation mobile' : 'Admin navigation'} className="space-y-6 text-sm">
      {groups.map((group) => (
        <section key={group.label}>
          <h2 className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[.14em] text-white/35">
            {group.label}
          </h2>
          <div className="space-y-1">
            {adminLinks
              .filter(([href]) => group.paths.includes(href))
              .map(([href, label]) => (
                <Link
                  key={href}
                  href={href}
                  onClick={onNavigate}
                  aria-current={active === href ? 'page' : undefined}
                  className={`flex min-h-10 items-center gap-3 rounded-lg border px-3 py-2 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 ${
                    active === href
                      ? 'border-cyan-300/20 bg-cyan-300/10 text-cyan-200'
                      : 'border-transparent text-white/60 hover:bg-white/5 hover:text-white'
                  }`}
                >
                  <svg
                    aria-hidden="true"
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d={icons[href]} />
                  </svg>
                  <span>{label}</span>
                </Link>
              ))}
          </div>
        </section>
      ))}
    </nav>
  );
}
