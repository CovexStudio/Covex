import { describe, expect, it } from 'vitest';
import { libraryItem } from '../ideCanvas.js';
import { layerRows, layerDestination } from '../ideLayerList.js';

const layers = [
  { id: 'a', type: 'text', name: 'Terms', text: 'Read the complete funding conditions', locked: true },
  { id: 'b', type: 'image', src: 'assets/Équipe.png', hidden: true },
  { id: 'c', type: 'rect', name: 'Funding panel' },
];

describe('Studio layer navigation', () => {
  it('finds named layers, full text, shapes and asset filenames without modifying the stack', () => {
    const original = structuredClone(layers);
    expect(layerRows(layers, '  FUNDing  ').map(i => i.id)).toEqual(['c', 'a']);
    expect(layerRows(layers, 'terms conditions')).toEqual([layers[0]]);
    expect(layerRows(layers, 'image E\u0301quipe')).toEqual([layers[1]]);
    expect(layerRows(layers, 'rectangle')).toEqual([layers[2]]);
    expect(layerRows(layers, 'not here')).toEqual([]);
    expect(layerRows(layers, ' ')).toEqual([...layers].reverse());
    expect(layers).toEqual(original);
  });

  it('uses the visible order and stops at both ends of a filtered list', () => {
    const rows = layerRows(layers, 'fund');
    expect(layerDestination(rows, 'c', 'ArrowDown')).toBe('a');
    expect(layerDestination(rows, 'a', 'ArrowDown')).toBe('a');
    expect(layerDestination(rows, 'c', 'ArrowUp')).toBe('c');
    expect(layerDestination(rows, 'a', 'Home')).toBe('c');
    expect(layerDestination(rows, 'c', 'End')).toBe('a');
    expect(layerDestination(rows, 'c', 'Delete')).toBeUndefined();
    expect(layerDestination([], 'c', 'Home')).toBeUndefined();
  });

  it('uses a free strip above a full-width bottom layer instead of stacking new text at the center', () => {
    const board = {w: 1000, h: 400, items: [{ x: 0, y: 120, w: 1000, h: 280 }]};
    const first = libraryItem('text', board);
    const second = libraryItem('text', { ...board, items: [...board.items, first] });
    for (const layer of [first, second]) {
      expect(layer.y).toBeGreaterThanOrEqual(0);
      expect(layer.y + layer.h).toBeLessThanOrEqual(120);
      expect(layer.x + layer.w).toBeLessThanOrEqual(board.w);
    }
    expect(second.x >= first.x + first.w || second.y >= first.y + first.h).toBe(true);
    expect(board.items).toHaveLength(1);
  });
});
