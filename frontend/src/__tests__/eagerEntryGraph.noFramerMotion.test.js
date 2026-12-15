import { describe, it, expect } from 'vitest';
import { eagerClosure, relFromSrc } from './helpers/eagerGraphWalker.js';

// Gate F: framer-motion stays out of the eager homepage graph.
//
// The homepage entry chunk deliberately excludes framer-motion: Explorer uses
// the dependency-free usePrefersReducedMotion hook and the animated grid lives
// behind React.lazy (MotionStaggerGrid). Two files DO import framer-motion
// statically and legitimately (AnimatedStaggerGrid behind the lazy boundary and
// SandboxGallery) - neither of them is in the eager closure, which
// is why this gate walks the EAGER CLOSURE's packageEdges and not all shipped
// sources. Dynamic import('framer-motion') is deliberately not an edge in the
// walker, so the lazy boundary keeps passing while any static import anywhere
// in the eager graph fails here.
describe('framer-motion stays out of the eager homepage graph', () => {
  it('no eager module statically imports framer-motion', () => {
    const { files, packageEdges } = eagerClosure();
    // non-vacuity first: the closure must really contain the homepage
    const names = [...files].map(relFromSrc);
    expect(names).toContain('pages/Explorer.jsx');
    expect(files.size).toBeGreaterThanOrEqual(20);

    const offenders = packageEdges
      .filter((e) => e.spec === 'framer-motion' || e.spec.startsWith('framer-motion/') ||
                     e.spec === 'motion' || e.spec.startsWith('motion/'))
      .map((e) => `${relFromSrc(e.file)} -> ${e.spec}`);
    expect(offenders, `framer-motion re-entered the eager graph: ${offenders.join(', ')}`).toEqual([]);
  });
});
