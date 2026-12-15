import { useEffect, useRef, useState } from 'react';

/**
 * Mint handwritten hook over the live BlockDAG. Homepage only.
 * The arrow hangs under the letters with a gap so the stroke never
 * kisses the glyphs. Pause and Continue live in the header.
 * Desktop only: hidden below 1024px and on coarse touch pointers,
 * same idea as kaspa-eater.
 */
const COVER_SEL = '#explorer-results, footer, .pricing-tier-card, .covex-studio, aside[role="dialog"], [aria-modal="true"], #build-editor, #add-a-rule, [data-welcome-notice]';

function rectsOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function cueHitsUi(cueEl, cue) {
  const samples = [
    [cue.right - 10, cue.top + 14],
    [cue.left + 18, cue.top + 18],
    [cue.left + cue.width * 0.35, cue.bottom - 8],
    [cue.right - 28, cue.top + cue.height * 0.55],
  ];
  for (const [x, y] of samples) {
    const hit = document.elementFromPoint(x, y);
    if (!hit || cueEl.contains(hit)) continue;
    if (hit.closest('.dag-background, [data-testid="dag-pow-cue"]')) continue;
    if (hit.closest('button, a, input, textarea, select, aside, [role="dialog"], [data-event-face], .cvx-block, [data-puck], .covex-studio, #build-editor, #add-a-rule')) {
      return true;
    }
  }
  return false;
}

function cueIsCovered(cueEl) {
  const cue = cueEl.getBoundingClientRect();
  if (cue.width === 0 || cue.height === 0) return false;
  const box = {
    top: cue.top - 8,
    bottom: cue.bottom + 8,
    left: cue.left - 8,
    right: cue.right + 8,
  };
  const nodes = document.querySelectorAll(COVER_SEL);
  for (const node of nodes) {
    const r = node.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (rectsOverlap(box, r)) return true;
  }
  return cueHitsUi(cueEl, cue);
}

function placeCue(cueEl) {
  const header = document.querySelector('nav.site-header');
  const notice = document.querySelector('[data-welcome-notice]');
  const bottoms = [header, notice]
    .filter(Boolean)
    .map((node) => node.getBoundingClientRect().bottom)
    .filter((bottom) => bottom > 0);
  const top = (bottoms.length ? Math.max(...bottoms) : 64) + 12;
  cueEl.style.top = `${top}px`;
}

export default function DagPowCue() {
  const ref = useRef(null);
  const [covered, setCovered] = useState(false);

  useEffect(() => {
    const cueEl = ref.current;
    if (!cueEl) return undefined;
    let frame = 0;
    const update = () => {
      frame = 0;
      placeCue(cueEl);
      setCovered(cueIsCovered(cueEl));
    };
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    const observer = typeof MutationObserver === 'function'
      ? new MutationObserver(onScroll)
      : null;
    observer?.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'] });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      observer?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div
      ref={ref}
      data-testid="dag-pow-cue"
      data-pow-covered={covered ? 'true' : 'false'}
      aria-hidden={covered ? 'true' : undefined}
      className={`pointer-events-none fixed right-3 z-[35] hidden items-start gap-3 sm:right-6 lg:flex ${
        covered ? 'invisible opacity-0' : ''
      }`}
    >
      <div className="dag-pow-mark">
        <p className="dag-pow-hand">Fastest proof of work</p>
        <svg
          className="dag-pow-arrow"
          viewBox="0 0 160 90"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M 148 10 C 96 42, 46 64, 16 72"
            stroke="#49eacb"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <path
            d="M 30 62 L 16 72 L 32 80"
            stroke="#49eacb"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    </div>
  );
}
