import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { exploreEventIds, exploreEventListed } from '../exploreEvents.js';

const A = '092e63d24b0823859d9abadeb3ff7a03f064b0c3d848ae7df8e98caff6215fbf';
const B = '27e3f6e4608125e798726322052a49ccbbc1d84d140ff3ef266269ae9b1ffec0';

describe('Explore v4 reads GET /api/explore/events', () => {
  it('collects bare tx ids from the server allowlist', () => {
    const ids = exploreEventIds({ success: true, events: [{ tx_id: `${A}:0` }, { tx_id: B.toUpperCase() }, { tx_id: 'nope' }] });
    expect([...ids].sort()).toEqual([A, B].sort());
    expect(exploreEventListed(ids, A)).toBe(true);
    expect(exploreEventListed(ids, `${B}:0`)).toBe(true);
    expect(exploreEventListed(ids, 'f'.repeat(64))).toBe(false);
  });
  it('lists nothing when the endpoint did not answer', () => {
    expect(exploreEventIds(null)).toBe(null);
    expect(exploreEventIds({ success: false })).toBe(null);
    expect(exploreEventListed(null, A)).toBe(false);
  });
  it('asks for a fresh answer and keeps no browser copy', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'exploreEvents.js'), 'utf8');
    expect(src).toContain("apiUrl('/explore/events')");
    expect(src).toContain("cache: 'no-store'");
    expect(src).not.toMatch(/localStorage\.|sessionStorage\./);
  });
  it('Explore gates covenant cards on the list and waits for every read', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'pages', 'Explorer.jsx'), 'utf8');
    expect(src).toContain('useExploreEvents()');
    expect(src).toContain('exploreEventListed(exploreEvents.ids, item.covenant?.tx_id)');
    expect(src).toMatch(/cardsAnswered = [^;]*!templatesLoading[^;]*!exploreEvents\.loading/);
  });
});
