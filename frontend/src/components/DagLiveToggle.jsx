import { useState } from 'react';
import { toggleDagPaused, useDagPaused } from '../lib/dagLive.js';

const LABEL_PLAYING = 'Pause';
const LABEL_PAUSED = 'Continue';

// 16-grid, filled, no stroke. Width, gap, and side margins are 4, 4, and 2.
// Top and bottom margins are 3, so the bars match the label instead of
// filling the icon. The second bar starts 8 units after the first, so both
// bars share a pixel phase at 1x, 1.25x, 1.5x, and 2x.
function PauseMark({ inherit = false }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" data-pause-mark="even" className={`block shrink-0 ${inherit ? '' : 'text-[#49EACB]'}`}>
      <rect x="2" y="3" width="4" height="10" rx="1" />
      <rect x="10" y="3" width="4" height="10" rx="1" />
    </svg>
  );
}

function PlayMark({ inherit = false }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" data-play-mark="even" className={`block shrink-0 ${inherit ? '' : 'text-[#49EACB]'}`}>
      <path d="M6 3 L14 8 L6 13 Z" />
    </svg>
  );
}

/**
 * One control for backdrop motion. Playing freezes on click. Paused starts it again.
 * The button is native, so Space and Enter activate it. Wallet, indexer, and chain
 * status are outside this component.
 */
export default function DagLiveToggle({ variant = 'label', labeled = false, className = '' }) {
  const paused = useDagPaused();
  const [note, setNote] = useState('');
  const pow = variant === 'pow';
  const header = variant === 'header';
  const display = variant === 'icon'
    ? 'hidden sm:inline-flex md:hidden mr-2'
    : 'inline-flex';
  const shell = variant === 'icon' ? 'p-3' : header ? 'h-11 w-11 min-h-11 min-w-11 p-0' : pow ? '' : 'px-4 py-2.5';
  const look = pow
    ? 'h-11 w-11 rounded-full border border-[#49eacb] bg-[#49eacb] text-white shadow-[0_6px_18px_rgba(73,234,203,0.28)] hover:brightness-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80'
    : header
      ? 'rounded-[12px] border border-white/15 bg-transparent text-[12px] font-semibold text-[#f7f8fa] hover:border-[#49eacb] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#49eacb] light:border-slate-300 light:bg-white light:text-slate-900'
      : 'min-h-10 min-w-10 rounded-xl border border-[#1f1f1f] bg-[#111111] text-sm font-medium leading-5 text-white hover:border-[#49EACB] hover:shadow-ambient focus:outline-none focus-visible:ring-2 focus-visible:ring-[#49EACB] light:border-slate-300 light:bg-white light:text-slate-900';

  return (
    <span className={`${display} relative shrink-0 ${className}`}>
      <button
        type="button"
        data-testid="dag-pause-toggle"
        data-dag-pause-variant={variant}
        data-dag-pause-tone={pow ? (paused ? 'go' : 'stop') : undefined}
        aria-pressed={paused}
        aria-label={paused ? 'Continue the live BlockDAG' : 'Pause the live BlockDAG'}
        title={paused ? 'Continue' : 'Pause'}
        onClick={() => setNote(toggleDagPaused())}
        className={`${pow ? 'transition-colors duration-150' : 'btn-transition'} inline-flex shrink-0 items-center justify-center gap-2 ${shell} ${look}`}
      >
        {paused ? <PlayMark inherit={pow} /> : <PauseMark inherit={pow} />}
        {(variant === 'label') && (
          <span data-dag-pause-words="1" className={`${header && !labeled ? 'hidden sm:inline-grid' : 'inline-grid'} items-center leading-5`}>
            <span
              data-dag-pause-label="playing"
              className={`col-start-1 row-start-1 whitespace-nowrap ${paused ? 'invisible' : ''}`}
              aria-hidden={paused ? 'true' : undefined}
            >
              {LABEL_PLAYING}
            </span>
            <span
              data-dag-pause-label="paused"
              className={`col-start-1 row-start-1 whitespace-nowrap ${paused ? '' : 'invisible'}`}
              aria-hidden={paused ? undefined : 'true'}
            >
              {LABEL_PAUSED}
            </span>
          </span>
        )}
      </button>
      <span className="sr-only" aria-live="polite" data-testid="dag-pause-status">{note}</span>
    </span>
  );
}
