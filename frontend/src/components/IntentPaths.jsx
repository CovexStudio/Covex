import { Link } from 'react-router-dom';

// Four doors. Text and a border only: no icons, no fifth card.
// See live events is a plain link because it leaves this page for the funded list on Explore.
const PATHS = [
  {
    title: 'Build a covenant',
    body: 'Write, compile and test it.',
    to: '/sandbox',
  },
  {
    title: 'Claim a covenant',
    body: 'Made elsewhere? Bring it in.',
    to: '/sandbox#claim',
  },
  {
    title: 'Outlive Covex',
    body: 'Spend your coin without Covex.',
    to: '/recover',
  },
  {
    title: 'See live events',
    body: 'Everything on Explore.',
    href: '/#explorer-results',
  },
];

export default function IntentPaths() {
  const cardCls = 'cvx-sheet intent-card isolate relative z-10 block min-h-11 px-4 py-3 text-left';
  return (
    <nav aria-label="Start here" className="relative z-10 w-full">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {PATHS.map((path) => {
          const inner = (
            <>
              <div className="text-[13px] font-semibold text-[#f7f8fa]">{path.title}</div>
              <p className="mt-0.5 text-[12px] leading-snug text-white/92">{path.body}</p>
            </>
          );
          if (path.href) {
            return <a key={path.href} href={path.href} className={cardCls}>{inner}</a>;
          }
          return <Link key={path.to} to={path.to} className={cardCls}>{inner}</Link>;
        })}
      </div>
    </nav>
  );
}
