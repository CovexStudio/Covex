// Owner 2026-12-09: an event link with a ?page= value that is not one of the site's pages shows only
// the branded Covex "Page not found" page, with no event top strip, cover or frame around it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SRC = readFileSync(resolve(__dirname, '..', 'CreatorEventPage.jsx'), 'utf8');

describe('unknown event page', () => {
  it('renders the same branded NotFound page used for removed event ids', () => {
    expect(SRC).toContain("const NotFound = lazy(() => import('../pages/NotFound.jsx'))");
    expect(SRC).toContain('if (live && isUnknownSitePage(project, page)) return <Suspense fallback={null}><NotFound /></Suspense>;');
  });
  it('checks before the event strip, cover and frame are drawn', () => {
    const check = SRC.indexOf('isUnknownSitePage(project, page)) return');
    const main = SRC.indexOf('<main className="ps-page" data-event-id=');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(main);
  });
});
