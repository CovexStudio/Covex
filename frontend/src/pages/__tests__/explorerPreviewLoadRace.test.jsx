import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// THE CARD THAT SAID "Loading the published site..." AND NEVER STOPPED.
//
// Reported from production with a screenshot. Two separate defects produced it, and both are
// worth writing down because the second only became visible after fixing the first.
//
// DEFECT ONE, an effect that cancelled its own request. The effect declared `state` in its
// dependency array; the observer fired and called setState('loading'); that changed a
// dependency, so React tore the effect down and ran its cleanup; the cleanup set
// `cancelled = true`; the fetch then resolved into a closure whose first line is
// `if (cancelled) return;`. The request answered and its answer was discarded, leaving no
// terminal state and no error.
//
// DEFECT TWO, found while verifying the fix against the live site: the component waited on an
// IntersectionObserver, and an observer is a thing that can silently never fire. A check on
// covex.studio created a fresh observer on the preview element while it was plainly in view
// (top 264, viewport 720) and it did not fire, so the card sat on its loading line with no
// request in flight and nothing to retry. On top of that, the 'idle' state rendered the SAME
// "Loading..." text as 'loading', so a card that had not started was indistinguishable from
// one that was stuck.
//
// THE FIX FOR BOTH IS THE SAME SIMPLIFICATION: fetch on mount. Only cards the list already
// flagged render this at all, a handful in a page of sixty, so waiting for visibility saved
// one or two requests while costing a whole failure mode. The expensive part was never the
// request; it is the block catalog, and that is still imported dynamically.
//
// The request itself now lives in lib/creatorSitePreview.js (loadCreatorSitePreview). The
// card still must start that load on mount and must not wait on an observer.

const explorer = readFileSync(new URL('../Explorer.jsx', import.meta.url), 'utf8');
const loader = readFileSync(new URL('../../lib/creatorSitePreview.js', import.meta.url), 'utf8');

const preview = (() => {
  const start = explorer.indexOf('function CreatorSitePreview');
  const end = explorer.indexOf('export function CovenantCard');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return explorer.slice(start, end);
})();

describe('the request does not depend on anything that can silently not happen', () => {
  it('does not wait for an IntersectionObserver', () => {
    expect(preview).not.toMatch(/new IntersectionObserver/);
    expect(preview).not.toMatch(/isIntersecting/);
    expect(preview).not.toMatch(/rootMargin/);
  });

  it('the load is not inside any observer callback', () => {
    const effectStart = preview.indexOf('loadCreatorSitePreview(');
    expect(effectStart).toBeGreaterThan(-1);
    const between = preview.slice(preview.lastIndexOf('useEffect', effectStart), effectStart);
    expect(between).not.toMatch(/addEventListener|IntersectionObserver/);
  });

  it('loads the published interface on mount', () => {
    expect(preview).toMatch(/loadCreatorSitePreview\(covenantId/);
  });
});

describe('the effect cannot cancel its own request', () => {
  it('depends only on the identity of the preview, never on the state it sets', () => {
    expect(preview).not.toMatch(/\}, \[covenantId, state\]\);/);
    expect(preview).toMatch(/\}, \[covenantId, previewHtml\]\);/);
  });
});

describe('no state claims to be loading unless it is', () => {
  it('has no idle state at all', () => {
    expect(preview).not.toMatch(/useState\('idle'\)/);
    expect(preview).not.toMatch(/state === 'idle'/);
    expect(preview).not.toMatch(/setState\('idle'\)/);
    expect(preview).toMatch(/current\?\.state \|\| 'loading'/);
  });

  it('every terminal state renders a different, readable sentence', () => {
    expect(preview).toMatch(/Loading the published interface/);
    expect(preview).toMatch(/Open this covenant for the full record/);
    expect(preview).toMatch(/could not be loaded here/);
  });

  it('reaches a terminal state on success, on nothing published, and on failure', () => {
    expect(preview).toContain("state: 'failed'");
    expect(loader).toContain("state: 'ready'");
    expect(loader).toContain("state: 'empty'");
  });

  it('a rejected load ends in failed rather than leaving the card waiting', () => {
    expect(preview).toMatch(/state: 'failed'/);
  });

  it('a missing covenant id ends immediately instead of hanging', () => {
    expect(loader).toMatch(/if \(!covenantId\) return \{ state: 'empty'/);
  });
});

describe('the catalog is still loaded lazily', () => {
  it('imports the block renderer on demand, which is the cost that actually mattered', () => {
    expect(loader).toContain("import('@measured/puck')");
    expect(loader).toContain("import('./puckConfig.jsx')");
  });
});

describe('Studio Puck pages render as Puck, not as HTML', () => {
  it('parses preview HTML that is a Puck document', () => {
    expect(loader).toMatch(/previewHtml\.trim\(\)\.charAt\(0\) === '\{'/);
    expect(loader).toContain("kind: 'puck'");
    expect(loader).toContain('JSON.parse(previewHtml)');
  });
});
