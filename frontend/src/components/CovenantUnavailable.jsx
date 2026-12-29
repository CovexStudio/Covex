import { Link } from 'react-router-dom';
import { RefreshCw } from '../lib/routeIcons.js';
import GreenWord from './GreenWord.jsx';

export function CovenantUnavailable({ reason, onRetry, studio = false }) {
  const missing = reason === 'missing';
  const invalid = reason === 'invalid';
  const canRetry = !invalid && onRetry && (!missing || studio);
  const guidance = invalid
    ? 'Check the covenant ID in the link. It must contain 64 hexadecimal characters. Use digits 0 to 9 and letters a to f.'
    : missing
    ? 'The index has no record for this ID. Check the link or allow time for a recent deployment to appear.'
    : studio
      ? 'Studio couldn’t read the covenant or its page settings. Try again in a moment.'
      : 'Covex couldn’t read this covenant from the index. Try again in a moment.';

  return (
    <section className="mx-auto w-full max-w-3xl px-5 py-16 text-center sm:px-8 sm:py-24">
      <div role="status" aria-live="polite" aria-atomic="true">
        <h1 className="text-balance text-3xl font-extrabold leading-tight tracking-tight text-white light:text-slate-900 sm:text-5xl">
          <GreenWord text={invalid ? 'Invalid covenant link' : missing ? 'Covenant not found' : 'Covenant could not be loaded'} />
        </h1>
        <p className="mx-auto mt-4 max-w-md text-pretty text-base leading-relaxed text-slate-200 light:text-slate-700">
          {guidance}
        </p>
      </div>
      {(canRetry || studio) && (
        <div className="mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
          {canRetry && (
            <button type="button" onClick={onRetry}
              className="btn-shimmer inline-flex min-h-11 items-center gap-2 rounded-xl border border-kaspa-green/40 px-5 py-2 text-sm font-bold text-kaspa-green transition-colors hover:bg-kaspa-green/10 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-current light:text-teal-700">
              <RefreshCw size={16} aria-hidden="true" /> Try again
            </button>
          )}
          {studio && (
            <Link to={invalid ? '/studio' : '/'} className="inline-flex min-h-11 items-center rounded text-sm font-semibold text-kaspa-green underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-current light:text-teal-700">
              {invalid ? 'Open Studio' : 'Back to Explorer'}
            </Link>
          )}
        </div>
      )}
    </section>
  );
}
