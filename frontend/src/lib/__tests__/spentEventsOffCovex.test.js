// Owner t277u: "Dont show covers and events for spent covenants." Gate on the source of the
// front page list, the event rows and the route gates.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { eventHoldsKas } from '../platform/creatorEvents.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('spent events are off Covex (owner t277u)', () => {
  it('lists a Studio event only when a coin of it is unspent, and keeps it when the read failed', () => {
    expect(eventHoldsKas([{ unspent: false }, { unspent: false }])).toBe(false);
    expect(eventHoldsKas([])).toBe(true);
    expect(eventHoldsKas([{ unspent: false }, { unspent: true }])).toBe(true);
    expect(eventHoldsKas([{ }])).toBe(true);
    expect(eventHoldsKas(null)).toBe(true);
  });

  it('the event rows drop spent Studio events', () => {
    const hook = read('../platform/useCreatorEvents.js');
    expect(hook).toContain('const rows = read.filter((r) => !isRemovedPage(removed, [r.project?.id]));');
  });

  it('the front page has no Spent tab and no History of spent covenants', () => {
    const ex = read('../../pages/Explorer.jsx');
    expect(ex).not.toContain('aria-label="Funding"');
    expect(ex).not.toContain("['spent', 'Spent'");
    expect(ex).not.toContain('data-history-section');
    expect(ex).not.toContain('data-spent-events');
    expect(ex).not.toContain('The used-up covenants are in the section below');
    expect(ex).toContain("if (item.kind === 'creator_event') return item.spent !== true;");
  });

  it('event and coin routes pass the server removed list through the not found gate', () => {
    const app = read('../../App.jsx');
    for (const path of ['/covenant/:id"', '/covenant/:id/studio"', '/embed/covenant/:id"', '/studio/games/chess/:hash/:gtx"', '/studio/c/raffle/:covenantId"', '/studio/c/:kind"', '/studio/c/:kind/:covenantId"']) {
      const line = app.split('\n').find((l) => l.includes(`path="${path}`));
      expect(line, path).toBeTruthy();
      expect(line, path).toContain('<RemovedPageGate');
    }
    expect(read('../../components/RemovedPageGate.jsx')).toContain("import('../pages/NotFound.jsx')");
  });
});
