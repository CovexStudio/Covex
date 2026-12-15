import { Link } from 'react-router-dom';
import { buildChecklist } from '../lib/buildSteps.js';

// Colours go in style, not in class names: the site theme repaints any element whose
// class names the mint hex, which would put mint text on a mint mark.
const MINT = 'rgb(73,234,203)';
const AMBER = '#e8af34';
const INK = '#04120e';

const STATE_WORD = { done: 'done', next: 'next', attention: 'needs attention', todo: 'not yet' };

/**
 * The Build order in one line of five: write or pick, compile, review size and
 * entries, fund, publish a site. Each item says where it stands and opens the
 * step that does it. The plate is the same black as the page, so the DAG
 * cannot smear through the small type.
 */
export default function BuildChecklist({ source, compiled, onStep }) {
  const items = buildChecklist({ source, compiled });
  const nextIndex = items.findIndex((item) => item.state === 'next' || item.state === 'attention');
  return (
    <ol aria-label="Build checklist" data-testid="build-checklist" className="relative z-10 mb-3 mt-1 grid grid-cols-1 gap-x-3 gap-y-1 rounded-2xl px-2 py-1.5 sm:grid-cols-2 lg:grid-cols-5" style={{ background: "#07080c" }}>
      {items.map((item, index) => {
        const current = index === nextIndex;
        const done = item.state === 'done';
        const attention = item.state === 'attention';
        const markStyle = done
          ? { background: MINT, color: INK }
          : attention
            ? { boxShadow: `inset 0 0 0 1px ${AMBER}`, color: AMBER }
            : current
              ? { boxShadow: `inset 0 0 0 1px ${MINT}`, color: MINT }
              : { boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.25)', color: '#f7f8fa' };
        // covexbot 2026-11-23 (owner t8u): no radio-style ring. A small check shows
        // only when the item is done; otherwise there is no mark at all.
        const mark = done ? (
          <span aria-hidden="true" className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold" style={markStyle}>
            {'\u2713'}
          </span>
        ) : null;
        const text = (
          <span className="min-w-0">
            <span className={`block text-[13px] font-semibold ${current || done ? 'text-white' : 'text-[#f7f8fa]'}`}>
              {item.label}
              <span className="sr-only">{`, ${STATE_WORD[item.state] || item.state}`}</span>
            </span>
            <span className={`${current ? 'block' : 'hidden sm:block'} text-[12px] leading-5`} style={{ color: attention ? AMBER : 'rgba(247,248,250,0.8)' }}>{item.detail}</span>
          </span>
        );
        const cls = 'flex min-h-11 w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white/60';
        const frame = current ? { boxShadow: 'inset 0 0 0 1px rgba(73,234,203,0.35)' } : undefined;
        return (
          <li key={item.id} data-state={item.state} className={`min-w-0 ${current || (nextIndex < 0 && index === 0) ? '' : 'max-sm:hidden'}`}>
            {item.step === 'studio' ? (
              <Link to="/studio" className={cls} style={frame} data-testid={`build-check-${item.id}`} aria-current={current ? 'step' : undefined}>
                {mark}
                {text}
              </Link>
            ) : (
              <button type="button" className={cls} style={frame} data-testid={`build-check-${item.id}`} aria-current={current ? 'step' : undefined} onClick={() => onStep?.(item.step, item.id)}>
                {mark}
                {text}
              </button>
            )}
          </li>
        );
      })}
    </ol>
  );
}
