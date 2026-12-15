import { describe, expect, it } from 'vitest';
import { bytesToHex, encodeState } from './codec.js';
import { computeCoverValue, coverValuesProblem, customCoverValues, parseCoverValues, sampleCoverValues, coverDataUrl, coverTokenValues, fillCoverTokens, isSvgCover, renderCover, stillCover, svgCoverProblem, svgViewBox } from './movingCover.js';

const good = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1200 630"><defs><linearGradient id="g"><stop offset="0" stop-color="#49eacb"/></linearGradient></defs><style><![CDATA[.a{fill:url(#g);animation:p 2s infinite}@keyframes p{50%{opacity:.4}}]]></style><rect class="a" width="1200" height="630"/><circle r="5"><animate attributeName="r" values="5;9;5" dur="2s" repeatCount="indefinite"/></circle><use href="#g"/><!-- a <note> --><text x="20" y="40">{{pot}} in {{open}} open</text></svg>`;

describe('moving card image (owner t36u)', () => {
  it('passes a self contained animated SVG and reads its viewBox', () => {
    expect(svgCoverProblem(good)).toBe('');
    expect(svgViewBox(good)).toEqual({ width: 1200, height: 630 });
    expect(isSvgCover({ type: 'image/svg+xml' })).toBe(true);
    expect(isSvgCover({ type: 'image/png' })).toBe(false);
  });
  it.each([
    ['script', '<svg viewBox="0 0 1200 630"><script>alert(1)</script></svg>'],
    ['foreignObject', '<svg viewBox="0 0 1200 630"><foreignObject/></svg>'],
    ['handler', '<svg viewBox="0 0 1200 630" onload="x()"/>'],
    ['external image', '<svg viewBox="0 0 1200 630"><image href="https://e.x/a.png"/></svg>'],
    ['external use', '<svg viewBox="0 0 1200 630"><use href="/a.svg#x"/></svg>'],
    ['data url', '<svg viewBox="0 0 1200 630"><rect style="fill:url(data:x)"/></svg>'],
    ['entity', '<!DOCTYPE svg [<!ENTITY a "b">]><svg viewBox="0 0 1200 630"/>'],
    ['import', '<svg viewBox="0 0 1200 630"><style>@import "x.css";</style></svg>'],
    ['taller', '<svg viewBox="0 0 600 900"/>'],
    ['too wide', '<svg viewBox="0 0 4000 900"/>'],
    ['no viewBox', '<svg width="1200" height="630"/>'],
    ['not svg', '<html><svg viewBox="0 0 1200 630"/></html>'],
    ['link', '<svg viewBox="0 0 1200 630"><a href="#x"><rect/></a></svg>'],
  ])('refuses %s', (_, svg) => {
    expect(svgCoverProblem(svg)).not.toBe('');
  });
  it('fills only the known tokens and escapes them', () => {
    expect(fillCoverTokens('<text>{{pot}}|{{ open }}|{{evil}}</text>', { pot: '<b>&', open: '2' })).toBe('<text>&lt;b&gt;&amp;|2|</text>');
  });
  it('holds still for reduced motion', () => {
    const s = stillCover(good);
    expect(s).not.toMatch(/<animate\b/);
    expect(s).toMatch(/<svg[^>]*><style>\*\{animation:none!important;transition:none!important\}<\/style>/);
    expect(renderCover(good, {}, { reduced: true })).toBe(coverDataUrl(stillCover(fillCoverTokens(good, {}))));
  });
  it('reads the live values of an Explore row', () => {
    const v = coverTokenValues({ sompi: 1250000000, counts: { open: 2, live: 1, done: 7 }, instances: [{ unspent: true }, { unspent: false }, {}] });
    expect(v).toEqual({ pot: '12.5 KAS', open: '2', live: '1', done: '7', coins: '2' });
    expect(renderCover('<svg viewBox="0 0 2 1"><text>{{pot}}</text></svg>', v)).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg viewBox="0 0 2 1"><text>12.5 KAS</text></svg>')}`);
  });
});

describe('creator named live values (covex_values)', () => {
  const meta = (o) => `<metadata>${JSON.stringify(o)}</metadata>`;
  const total = { covex_values: { total: { from: 'field:units', contract: 'Counter', op: 'sum', scale: '100000000', format: 'kas' } } };
  const svg = (m, body = '<text>{{total}}</text>') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000">${m}${body}</svg>`;
  const project = { compiled: { Counter: { state_fields: [{ name: 'units', type: 'int' }] } } };
  const row = (n, extra = []) => ({ project: { ...project }, instances: [{ contract: 'Counter', unspent: true, value: '150000000', state_hex: 'x', _t: n }, ...extra], counts: {}, sompi: 150000000 });

  it('parses valid definitions and reports bad ones in plain words', () => {
    expect(parseCoverValues(svg(meta(total))).defs.total).toMatchObject({ from: 'field:units', op: 'sum', format: 'kas', scale: '100000000' });
    expect(parseCoverValues(svg('')).defs).toEqual({});
    expect(coverValuesProblem(svg('<metadata>{"covex_values": nope}</metadata>'))).toMatch(/not valid JSON/);
    expect(coverValuesProblem(svg(meta({ covex_values: { pot: { from: 'value' } } })))).toMatch(/built in/);
    expect(coverValuesProblem(svg(meta({ covex_values: { Bad: { from: 'value' } } })))).toMatch(/lowercase/);
    expect(coverValuesProblem(svg(meta({ covex_values: { a: { from: 'units' } } })))).toMatch(/from must be/);
    expect(coverValuesProblem(svg(meta({ covex_values: { a: { from: 'value', op: 'avg' } } })))).toMatch(/op must be/);
    expect(coverValuesProblem(svg(meta({ covex_values: { a: { from: 'value', scale: '1.5' } } })))).toMatch(/whole number/);
    expect(coverValuesProblem(svg(meta({ game: 'board', cells: [1, 2] })))).toBe('');
    expect(svgCoverProblem(svg(meta(total)))).toBe('');
    expect(svgCoverProblem(svg(meta({ covex_values: { x: { from: 'bad' } } })))).toMatch(/from must be/);
  });

  it('reads value and state fields from unspent coins only', () => {
    const d = { from: 'value', op: 'sum', format: 'kas', scale: '1', offset: '-50000000', contract: '' };
    expect(computeCoverValue(d, project, [{ contract: 'Counter', value: '150000000' }, { contract: 'Counter', value: '1', unspent: false }])).toBe('1 KAS');
    expect(computeCoverValue({ ...d, op: 'count', offset: '0', format: 'int' }, project, [{ value: '1' }, { value: '2' }, { value: '3', unspent: false }])).toBe('2');
    expect(computeCoverValue({ ...d, offset: '-9000000000' }, project, [{ value: '100' }])).toBe('0 KAS');
    expect(computeCoverValue({ ...d, contract: 'Other' }, project, [{ contract: 'Counter', value: '5' }])).toBe('0 KAS');
  });

  it('reads a number out of the coin state and turns it into the total', () => {
    const fields = [{ name: 'phase', type: { kind: 'int' } }, { name: 'units', type: { kind: 'int' } }];
    const proj = { compiled: { Counter: { state_fields: fields } } };
    const coin = (t) => ({ contract: 'Counter', unspent: true, value: String(50000000 + t * 100000000), state_hex: bytesToHex(encodeState(fields, { phase: 0, units: t })) });
    const r = { project: proj, instances: [coin(7)], counts: {}, sompi: 750000000 };
    expect(coverTokenValues(r, svg(meta(total))).total).toBe('7 KAS');
    expect(coverTokenValues(r).pot).toBe('7.5 KAS');
    expect(coverTokenValues({ ...r, instances: [coin(0)] }, svg(meta(total))).total).toBe('0 KAS');
  });

  it('fills a creator name, keeps built in names first and drops unknown names', () => {
    expect(fillCoverTokens('<t>{{total}}|{{pot}}|{{nope}}</t>', { total: '3 KAS', pot: '5 KAS' })).toBe('<t>3 KAS|5 KAS|</t>');
    expect(fillCoverTokens('{{ total_2 }}', { total_2: '<b>' })).toBe('&lt;b&gt;');
    expect(fillCoverTokens('{{constructor}}|{{__proto__}}', {})).toBe('|');
    expect(coverTokenValues({ project, instances: [], counts: {}, sompi: 0 }, svg(meta(total))).total).toBe('0 KAS');
    expect(coverTokenValues({ project, instances: [], counts: {}, sompi: 0 }).total).toBeUndefined();
    expect(sampleCoverValues(svg(meta(total)))).toEqual({ total: '12.5 KAS' });
    expect(customCoverValues(svg(''), row(1))).toEqual({});
  });
});
