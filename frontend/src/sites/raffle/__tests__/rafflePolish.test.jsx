// plain kicker, the draw time as DAA score plus UTC in one sentence,
// solid countdown tiles.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import RaffleArt from '../RaffleArt.jsx';

const SRC = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('raffle polish', () => {
  it('reads as plain words', () => {
    const s = SRC('RaffleSite.jsx');
    expect(s).toMatch(/Ticket records/);
    expect(s).toMatch(/New ticket sales closed|New purchases are closed|accepts no new purchases/);
    expect(s).not.toMatch(/wins the whole prize|admit one/i);
    expect(s).toContain('The payout includes the winning stub and deducts the network fee.');
    expect(s).not.toMatch(/paid everything/);
    expect(s).toMatch(/\{draw\.utc \? `, \$\{draw\.utc\}` : ''\}/);
  });
  it('keeps dates, prices and instructions out of the cover artwork', () => {
    for (const compact of [true,false]) {
      const art=renderToStaticMarkup(<RaffleArt compact={compact}/>);
      expect(art).toContain('aria-hidden="true"');
      expect(art).not.toMatch(/<text|KAS|admit one|2027|confetti|rf-burst/i);
    }
  });
  it('asks buyers to reconcile overlapping purchases before another decision', () => {
    const s = SRC('RaffleSite.jsx');
    expect(s).toContain('refresh the raffle and check your tickets and transaction history');
    expect(s).not.toMatch(/just try again|sign again to enter/i);
  });
  it('countdown tiles are solid dark and summary labels stay on one line', () => {
    const css = SRC('raffle.css');
    expect(css).toMatch(/\.rf-cd-cell \{ background: #0b0c16;/);
    expect(css).toMatch(/\.rf-sum dt \{ white-space: nowrap; \}/);
  });
});
