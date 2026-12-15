import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import GridStateView from '../../components/GridStateView.jsx';
import ContractGroupPanel from '../../components/ContractGroupPanel.jsx';
import { gridFromHex } from '../gridState.js';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const BANNED = /\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|gate|winner takes|open a prediction)\b|[\u2013\u2014]/i;
const text = (html) => html.replace(/<[^>]+>/g, ' ');

describe('Studio group views (groundwork, no route)', () => {
  it('draws a grid with one named button per cell and marks picks', () => {
    const grid = gridFromHex('00'.repeat(63) + '06', { rows: 8, cols: 8, colNames: 'abcdefgh', symbols: { 6: 'K' } });
    const html = renderToStaticMarkup(<GridStateView grid={grid} picks={[grid.cells[63]]} label="Board" />);
    expect(html.match(/role="gridcell"/g)).toHaveLength(64);
    expect(html).toContain('data-cell="h8"');
    expect(html).toContain('aria-label="Cell h8, K, pick 1"');
    expect(html).toContain('repeat(8, minmax(0, 1fr))');
    expect(html.indexOf('data-cell="a8"')).toBeLessThan(html.indexOf('data-cell="a1"'));
    expect(text(html)).not.toMatch(BANNED);
    const bad = renderToStaticMarkup(<GridStateView grid={gridFromHex('00', { rows: 2, cols: 2 })} />);
    expect(bad).toContain('data-grid-state="unread"');
  });

  it('lists every contract with its entry buttons, disabled with the reason', () => {
    const group = {
      start: 'a',
      members: [
        { role: 'a', label: 'First', prefixHex: '51', suffixHex: '75', entries: [{ name: 'join', inputs_count: 2, next: ['b'] }] },
        { role: 'b', label: 'Second', prefixHex: '52', suffixHex: '76', entries: [{ name: 'payout', outputs_count: 2 }] },
      ],
    };
    const html = renderToStaticMarkup(<ContractGroupPanel group={group} activeRole="b" />);
    expect(html).toContain('data-entry="a.join"');
    expect(html).toContain('data-entry="b.payout"');
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).toContain('Holds the coin now');
    expect(html).toContain('B5, B6');
    expect(text(html)).not.toMatch(BANNED);
  });

  it('is not mounted on any route and not imported by live code yet', () => {
    const app = read('../../App.jsx');
    for (const name of ['GridStateView', 'ContractGroupPanel', 'contractGroup', 'gridState', 'daaClock', 'gameTable']) expect(app).not.toContain(name);
  });
});
