import { describe, it, expect } from 'vitest';
import { pageRemoval } from '../ideCanvas.js';
it('removes generated content without adding a missing stylesheet at the project file limit',()=>{
  const files={'index.html':{text:'Header<!-- covex-canvas:start -->Test<!-- covex-canvas:end -->Footer'}};
  for(let i=0;i<255;i++) files[i+'.txt']={text:''};
  expect(pageRemoval(files)).toEqual([['index.html','HeaderFooter']]);
  expect(pageRemoval({...files, 'style.css':{text:'body { color: red }'}})).toEqual([['index.html','HeaderFooter']]);
  expect(pageRemoval({...files, 'style.css':{text:'/* covex-canvas:start */x/* covex-canvas:end */'}})).toEqual([['index.html','HeaderFooter'],['style.css','']]);
});
import { readCanvas, writeCanvas, emptyCanvas, newItem, libraryItem, align, distribute, snap, reorder, duplicate, duplicateOnBoard, group, ungroup, withGroups, canvasHtml, canvasCss, canvasSvg, putBlock, removeBlock, HTML_START, HTML_END, CSS_START, CSS_END } from '../ideCanvas.js';

const board = { ...emptyCanvas().boards.page };
const box = (id, x, y, w, h, extra = {}) => ({ ...newItem('rect', board), id, x, y, w, h, ...extra });

describe('ideCanvas', () => {
  it('starts empty and reads its own file back', () => {
    const d = emptyCanvas();
    expect(d.boards.page.items).toEqual([]);
    expect(readCanvas(writeCanvas(d)).doc).toEqual(d);
    expect(readCanvas('{bad').problem).toMatch(/not valid JSON/);
    expect(readCanvas('').doc.boards.cover.w).toBe(1600);
  });
  it('inserts a text layer below a funded project title without moving it', () => {
    const title = box('title', 64, 130, 872, 204);
    const page = { ...board, w:1000, h:400, items:[title] };
    const text = libraryItem('text', page);
    expect(text.y).toBeGreaterThan(title.y + title.h);
    expect(text.y + text.h).toBeLessThanOrEqual(page.h);
    expect(title.y).toBe(130);
  });
  it('cleans what it reads: no script in values, sources only from assets', () => {
    const d = readCanvas(JSON.stringify({ boards: { page: { items: [{ id: 'a1', type: 'text', text: '<b>hi</b>', font: 'x;}body{', fill: 'red;' }, { id: 'b2', type: 'image', src: 'https://evil/x.png' }] } } })).doc;
    expect(d.boards.page.items[0].font).toBe('xbody');
    expect(d.boards.page.items[0].fill).toBe('');
    expect(d.boards.page.items[1].src).toBe('');
    expect(canvasHtml(d.boards.page)).toContain('&lt;b&gt;hi&lt;/b&gt;');
  });
  it('aligns to the board for one item and to the selection for many', () => {
    const items = [box('a1', 10, 10, 100, 50), box('b2', 300, 200, 50, 50)];
    expect(align(items, ['a1'], 'hcenter', board)[0].x).toBe(670);
    const r = align(items, ['a1', 'b2'], 'right', board);
    expect(r.map((i) => i.x + i.w)).toEqual([350, 350]);
    expect(align(items, ['a1', 'b2'], 'bottom', board).map((i) => i.y + i.h)).toEqual([250, 250]);
  });
  it('distributes even gaps and skips locked items', () => {
    const items = [box('a1', 0, 0, 10, 10), box('b2', 15, 0, 10, 10), box('c3', 100, 0, 10, 10)];
    expect(distribute(items, ['a1', 'b2', 'c3'], 'x').map((i) => i.x)).toEqual([0, 50, 100]);
    expect(distribute(items, ['a1', 'b2'], 'x')).toBe(items);
  });
  it('snaps to the board center and to other items', () => {
    const s = snap({ x: 668, y: 10, w: 100, h: 50 }, [], board, 6);
    expect(s.x).toBe(670); expect(s.guides.x).toBe(720);
    const t = snap({ x: 203, y: 0, w: 20, h: 20 }, [box('o1', 100, 300, 100, 100)], board, 6);
    expect(t.x).toBe(200); expect(t.guides.x).toBe(200);
    expect(snap({ x: 400, y: 400, w: 20, h: 20 }, [], board, 6).guides).toEqual({ x: null, y: null });
  });
  it('orders, duplicates and groups', () => {
    const items = [box('a1', 0, 0, 1, 1), box('b2', 0, 0, 1, 1), box('c3', 0, 0, 1, 1)];
    expect(reorder(items, ['a1'], 'top').map((i) => i.id)).toEqual(['b2', 'c3', 'a1']);
    expect(reorder(items, ['c3'], 'down').map((i) => i.id)).toEqual(['a1', 'c3', 'b2']);
    expect(reorder(items, ['a1'], 'down').map((i) => i.id)).toEqual(['a1', 'b2', 'c3']);
    const d = duplicate(items, ['b2']);
    expect(d.items.length).toBe(4); expect(d.items[3]).toMatchObject({ x: 24, y: 24 }); expect(d.ids[0]).not.toBe('b2');
    const g = group(items, ['a1', 'c3']);
    expect(withGroups(g, ['a1']).sort()).toEqual(['a1', 'c3']);
    expect(withGroups(ungroup(g, ['a1', 'c3']), ['a1'])).toEqual(['a1']);
  });
  it('writes plain responsive HTML and CSS that scale with the board', () => {
    const b = { ...board, items: [box('a1', 144, 90, 720, 450, { fill: '#112233', radius: 14.4 }), { ...newItem('text', board), id: 't1', text: 'Hi\nthere', size: 72, x: 0, y: 0, w: 1440, h: 100 }, { ...box('h1', 0, 0, 10, 10), hidden: true }] };
    const html = canvasHtml(b);
    expect(html.startsWith(HTML_START) && html.endsWith(HTML_END)).toBe(true);
    expect(html).toContain('Hi<br>there');
    expect(html).not.toContain('cvx-c-h1');
    const css = canvasCss(b, [{ family: 'Brand', path: 'assets/brand.woff2' }]);
    expect(css).toContain('aspect-ratio: 1440 / 900');
    expect(css).toContain('container-type: inline-size');
    expect(css).toContain('.cvx-canvas .cvx-c-a1 { left: 10%; top: 10%; width: 50%; height: 50%; z-index: 1');
    expect(css).toContain('border-radius: 1cqw');
    expect(css).toContain('font-size: 5cqw');
    expect(css).toContain('@font-face { font-family: "Brand"; src: url("assets/brand.woff2")');
    expect(css).not.toMatch(/[\u2013\u2014]/);
  });
  it('draws the cover board as SVG and leaves video out', () => {
    const b = { ...emptyCanvas().boards.cover, bg: { color: '#000000', color2: '#ffffff', angle: 90, image: '', fit: 'cover' }, items: [box('e1', 0, 0, 100, 50, { type: 'ellipse' }), { ...newItem('video', board), id: 'v1', src: 'assets/a.mp4' }] };
    const svg = canvasSvg(b);
    expect(svg).toContain('viewBox="0 0 1600 1000"');
    expect(svg).toContain('<ellipse cx="50" cy="25" rx="50" ry="25"');
    expect(svg).toContain('url(#cvx-bg)');
    expect(svg).not.toContain('a.mp4');
  });
  it('puts a block between its markers once and can take it out', () => {
    const page = '<html><body class="x">\n<main></main>\n</body></html>';
    const one = putBlock(page, HTML_START, HTML_END, HTML_START + 'A' + HTML_END, 'body');
    expect(one).toBe('<html><body class="x">\n' + HTML_START + 'A' + HTML_END + '\n<main></main>\n</body></html>');
    const two = putBlock(one, HTML_START, HTML_END, HTML_START + 'B' + HTML_END, 'body');
    expect(two.split(HTML_START).length).toBe(2); expect(two).toContain('B');
    expect(removeBlock(two, HTML_START, HTML_END)).toBe(page);
    expect(putBlock('body {}', CSS_START, CSS_END, CSS_START + CSS_END, 'end')).toBe('body {}\n\n' + CSS_START + CSS_END + '\n');
  });
});

it('keeps duplicates within the board and groups intact without changing originals', () => {
  const items = [box('title',80,345,180,48),box('detail',270,345,180,48)];
  const before = JSON.stringify(items);
  const next = duplicateOnBoard({w:1000,h:400,items},['title','detail']);
  const [a,b] = next.items.slice(2);
  expect(a.x).toBeGreaterThan(450);
  expect(b.x-a.x).toBe(190);
  expect(b.x+b.w).toBeLessThanOrEqual(1000);
  expect(b.y+b.h).toBeLessThanOrEqual(400);
  expect(JSON.stringify(items)).toBe(before);
});
