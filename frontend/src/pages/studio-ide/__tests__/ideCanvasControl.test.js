import { describe, it, expect } from 'vitest';
import { emptyCanvas, newItem, readCanvas, writeCanvas, duplicate, withGroups } from '../ideCanvas.js';
import { parseLayerColor, copyDesignValue } from '../ideCanvasColor.js';
import { resizeLayer, rotationFromDrag, sizePatch, resizedBoard } from '../ideCanvasGeometry.js';
import { emptyHistory, recordEdit, replayEdit } from '../ideCanvasHistory.js';

const box = { ...newItem('rect', emptyCanvas().boards.page), id: 'a1', x: 10, y: 20, w: 100, h: 50 };
const page = (item) => {
  const d = emptyCanvas();
  d.boards.page.items = item ? [item] : [];
  return d;
};

describe('Studio layer sizing', () => {
  it('uses the rotated axes and holds the opposite edge fixed', () => {
    const next = resizeLayer({ ...box, r: 90 }, 'e', 0, 20);
    expect(next).toMatchObject({ x: 0, y: 30, w: 120, h: 50, r: 90 });
    expect(next.y + next.h / 2 - next.w / 2).toBe(box.y + box.h / 2 - box.w / 2);
    expect(resizeLayer({ ...box, r: 90 }, 'e', 20, 0, { turned: false }).w).toBe(120);
  });
  it('anchors corners, rounds to grid, and cannot invert a box', () => {
    expect(resizeLayer(box, 'nw', -14, 8, { grid: 10 })).toMatchObject({ x: 0, y: 30, w: 110, h: 40 });
    expect(resizeLayer(box, 'nw', 200, 200)).toMatchObject({ x: 109, y: 69, w: 1, h: 1 });
    expect(resizeLayer(box, 'se', -20, 0, { proportional: true })).toMatchObject({ w: 80, h: 40 });
    expect(resizeLayer({ ...box, locked: true }, 'sw', 30, 30)).toEqual({ ...box, locked: true });
  });
  it('persists linked dimensions and retains the ratio across small edits', () => {
    let item = readCanvas(writeCanvas(page({ ...box, ratio: 2 }))).doc.boards.page.items[0];
    for (let k = 0; k < 7; k++) item = { ...item, ...sizePatch(item, 'w', item.w + 1) };
    expect(item).toMatchObject({ w: 107, h: 53.5, ratio: 2 });
    expect(resizeLayer(item, 'w', 7, 0)).toMatchObject({ x: 17, w: 100, h: 50 });
    expect(sizePatch(item, 'h', 1)).toEqual({ w: 2, h: 1 });
    expect(sizePatch(item, 'w', Infinity)).toEqual({});
    expect(readCanvas(writeCanvas(page({ ...box, ratio: -42 }))).doc.boards.page.items[0].ratio).toBeUndefined();
  });
  it('respects grab angle when the rotation handle appears below the item', () => {
    const bottom = { x: 60, y: 100 };
    expect(rotationFromDrag(box, bottom, bottom, false)).toBe(0);
    expect(rotationFromDrag(box, bottom, { x: 5, y: 45 }, true)).toBe(90);
  });
  it('centers a scaled layout while retaining locked items and the untouched original', () => {
    const art = page({ ...box, size: 60, angle: 90, r: 45 }).boards.page;
    art.items.push({ ...box, id: 'b2', locked: true });
    const resized = resizedBoard(art, 720, 800, true);
    expect(resized.items[0]).toMatchObject({ w: 50, h: 25, x: 5, y: 185, size: 30, angle: 90, r: 45 });
    expect(resized.items[1]).toBe(art.items[1]);
    expect(art.items[0].size).toBe(60);
    expect(resizedBoard(art, 10, 9000, false)).toMatchObject({ w: 100, h: 8000, items: art.items });
  });
  it('allows duplicated groups to be edited independently from their originals', () => {
    const items = [{ ...box, group: 'g1' }, { ...box, id: 'b2', group: 'g1' }];
    const copied = duplicate(items, ['a1', 'b2']);
    expect(withGroups(copied.items, [copied.ids[0]])).toEqual(copied.ids);
    expect(withGroups(copied.items, ['b2'])).toEqual(['a1','b2']);
  });
});

describe('Studio undo and redo', () => {
  it('returns to the correct board and selection and preserves the other board', () => {
    const doc = page(box), edited = page({ ...box, x: 55 });
    const history = recordEdit(emptyHistory(), doc, edited, 'page', ['a1']);
    const undo = replayEdit(history, edited, 'cover', []);
    expect(undo).toMatchObject({ doc, boardKey: 'page', selected: ['a1'] });
    expect(undo.doc.boards.cover).toBe(edited.boards.cover);
    expect(replayEdit(undo.history, undo.doc, 'page', ['a1'], true).doc).toEqual(edited);
  });
  it('keeps redo on no-op, clears redo after a new edit, bounds memory and drops stale selection', () => {
    let history = emptyHistory();
    for (let n = 0; n < 135; n++) history = recordEdit(history, page(box), page(), 'page', ['x1']);
    expect(history.past.length).toBe(100);
    const undo = replayEdit(history, page(), 'page', []);
    expect(undo.selected).toEqual([]);
    expect(recordEdit(undo.history, page(box), page(box), 'page', [])).toBe(undo.history);
    expect(recordEdit(undo.history, page(box), page(), 'page', []).future).toEqual([]);
    expect(replayEdit(emptyHistory(), page(), 'page', [])).toBe(null);
  });
});

describe('Studio color and clipboard controls', () => {
  it('accepts short or full hex colors and rejects partial, malformed and non-color input', () => {
    expect(parseLayerColor(' #Fa3 ')).toBe('#ffaa33');
    expect(parseLayerColor('A0A1A2')).toBe('#a0a1a2');
    for (const invalid of ['#12', '#77889900', 'blue', 'ff0000;', '']) expect(parseLayerColor(invalid)).toBe('');
  });
  it('reports a refused clipboard write and only acknowledges success after resolution', async () => {
    const notes = [];
    const notify = (message) => notes.push(message);
    const failed = await copyDesignValue('#aa00aa', notify, { writeText: async () => { throw Error('denied'); } });
    expect(failed).toBe(false);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/unavailable/);
    let resolve;
    const task = copyDesignValue('text', notify, { writeText: () => new Promise((ok) => { resolve = ok; }) });
    expect(notes).toHaveLength(1);
    resolve();
    expect(await task).toBe(true);
    expect(notes[1]).toBe('Copied.');
  });
});
