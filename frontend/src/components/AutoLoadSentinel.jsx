// Infinite scroll for long lists (owner t60u). A sentinel under the grid asks for the
// next page when it comes within about 800px of the viewport, and asks again after
// each page while it is still near, so rows the filters drop never strand the visitor
// on a short grid. One request at a time: the caller's `loading` guards it.
// Without IntersectionObserver the sentinel is a focusable "Show more" link.
// Stall stop: when the caller passes countVisible, three pages in a row that add no
// visible card pause the fetch. A quiet line and a Keep searching button resume it.
import { useEffect, useRef, useState } from 'react';
import Spinner from './ui/Spinner';

const MARGIN = 800;
export const STALL_PAGES = 3;
export const STALL_TEXT = 'No more covenants to show in this view';

function near(el) {
  if (!el || typeof window === 'undefined') return false;
  const r = el.getBoundingClientRect();
  return r.top < window.innerHeight + MARGIN && r.bottom > -MARGIN;
}

/** One finished page: before and after are visible card counts. */
export function stallStep(empty, before, after) {
  const next = after > before ? 0 : empty + 1;
  return { empty: next, paused: next >= STALL_PAGES };
}

export function StalledRow({ onResume }) {
  return (
    <p className="mt-6 flex flex-wrap items-center justify-center gap-x-3 text-center text-[12px] text-white/45" data-list-stalled="1">
      <span>{STALL_TEXT}</span>
      <button
        type="button"
        onClick={onResume}
        className="inline-flex min-h-11 items-center px-2 text-[12px] text-white/70 underline underline-offset-4 outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-[#49eacb]"
        data-keep-searching="1"
      >
        Keep searching
      </button>
    </p>
  );
}

export default function AutoLoadSentinel({ hasMore, loading, onLoad, countVisible, doneText = '', label = 'Loading more covenants', id }) {
  const ref = useRef(null);
  const load = useRef(onLoad);
  const count = useRef(countVisible);
  const before = useRef(0);
  const pending = useRef(false);
  const empty = useRef(0);
  const [paused, setPaused] = useState(false);
  useEffect(() => { load.current = onLoad; count.current = countVisible; }, [onLoad, countVisible]);
  const canObserve = typeof window !== 'undefined' && 'IntersectionObserver' in window;

  const fire = useRef(() => {});
  fire.current = () => {
    if (loading || pending.current) return;
    if (count.current) {
      before.current = count.current();
      pending.current = true;
    }
    load.current?.();
  };

  useEffect(() => {
    if (!canObserve || !hasMore || paused || !ref.current) return undefined;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) fire.current();
    }, { rootMargin: `${MARGIN}px 0px` });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [canObserve, hasMore, paused]);

  // A finished page that left the sentinel in view does not fire a new intersection.
  useEffect(() => {
    if (!canObserve || !hasMore || loading || paused) return undefined;
    if (pending.current && count.current) {
      pending.current = false;
      const step = stallStep(empty.current, before.current, count.current());
      empty.current = step.empty;
      if (step.paused) { setPaused(true); return undefined; }
    }
    const t = setTimeout(() => { if (near(ref.current)) fire.current(); }, 120);
    return () => clearTimeout(t);
  }, [canObserve, hasMore, loading, paused]);

  if (!hasMore) {
    return doneText ? <p className="mt-6 text-center text-[12px] text-white/45" data-list-end="1">{doneText}</p> : null;
  }
  if (paused) {
    return <StalledRow onResume={() => { empty.current = 0; pending.current = false; setPaused(false); fire.current(); }} />;
  }
  return (
    <div ref={ref} id={id} className="mt-6 flex min-h-16 items-center justify-center" data-auto-load="1" aria-busy={loading ? 'true' : 'false'}>
      {loading ? (
        <span className="inline-flex items-center gap-2 text-[13px] text-white/70"><Spinner size="sm" label={label} /></span>
      ) : canObserve ? null : (
        <a
          href="#more"
          role="button"
          className="inline-flex min-h-11 items-center rounded-xl border border-white/15 px-5 text-[14px] font-semibold text-[#f7f8fa] outline-none focus-visible:ring-2 focus-visible:ring-[#49eacb]"
          onClick={(e) => { e.preventDefault(); fire.current(); }}
          data-show-more="1"
        >
          Show more
        </a>
      )}
    </div>
  );
}
