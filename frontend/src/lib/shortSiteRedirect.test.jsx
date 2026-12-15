import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { shortSiteTarget } from './shortSiteRedirect.js';

const state = { params: {}, loc: { search: '', hash: '' }, to: null, replace: null };
vi.mock('react-router-dom', () => ({
  Navigate: ({ to, replace }) => { state.to = to; state.replace = replace; return null; },
  useParams: () => state.params,
  useLocation: () => state.loc,
}));

const { default: ShortSiteRedirect } = await import('../sites/ShortSiteRedirect.jsx');
const ID = 'a'.repeat(64);

describe('shortSiteTarget', () => {
  it('keeps search and hash on a kind link', () => {
    expect(shortSiteTarget({ kind: 'raffle', search: '?tab=create', hash: '#tickets' })).toBe('/studio/c/raffle?tab=create#tickets');
  });
  it('keeps the hash on an instance link', () => {
    expect(shortSiteTarget({ kind: 'price_event', covenantId: ID, hash: '#details' })).toBe(`/studio/c/price_event/${ID}#details`);
  });
  it('works with no search and no hash', () => {
    expect(shortSiteTarget({ kind: 'dead_switch', covenantId: ID })).toBe(`/studio/c/dead_switch/${ID}`);
  });
  it('sends a bare /c to the front page and keeps its hash', () => {
    expect(shortSiteTarget({})).toBe('/');
    expect(shortSiteTarget({ hash: '#explorer-results' })).toBe('/#explorer-results');
  });
});

describe('ShortSiteRedirect', () => {
  beforeEach(() => { state.to = null; state.replace = null; });
  it('carries the hash and search from /c/<kind>/<id> to /studio/c/<kind>/<id>', () => {
    state.params = { kind: 'raffle', covenantId: ID };
    state.loc = { search: '?x=1', hash: '#tickets' };
    renderToStaticMarkup(<ShortSiteRedirect />);
    expect(state.to).toBe(`/studio/c/raffle/${ID}?x=1#tickets`);
    expect(state.replace).toBe(true);
  });
  it('carries the hash from /c/<kind>', () => {
    state.params = { kind: 'pool_event' };
    state.loc = { search: '', hash: '#details' };
    renderToStaticMarkup(<ShortSiteRedirect />);
    expect(state.to).toBe('/studio/c/pool_event#details');
  });
});
