import { Link } from 'react-router-dom';

// The guide has one primary action. Keep the other entry points beside it.
const PATHS = [
  {
    title: 'Claim a covenant',
    body: 'Verify a covenant you created outside Covex.',
    to: '/build#claim',
  },
  {
    title: 'Recover funds',
    body: 'Check supported spending paths.',
    to: '/recover',
  },
  {
    title: 'See live events',
    body: 'Browse public listings.',
    to: '/explore',
  },
];

export default function IntentPaths() {
  return (
    <nav aria-label="Start here" className="relative z-10 mt-6 flex w-full flex-wrap items-center gap-x-6 gap-y-2">
      <Link to="/build" className="covex-build-link"
        aria-description="Write spending rules and test them with sample data.">Build a covenant</Link>
      {PATHS.map(({title, body, to}) => (
        <Link key={to} to={to} aria-description={body}
          className="inline-flex min-h-11 items-center text-[15px] font-medium text-kaspa-green underline-offset-4 hover:underline light:text-teal-700">
          {title}
        </Link>
      ))}
    </nav>
  );
}
