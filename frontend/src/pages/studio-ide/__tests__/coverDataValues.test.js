import { describe, it, expect } from 'vitest';
import { putCoverDataValue, dropCoverDataValue, keepCoverValues, coverValueList, coverValuesBlock } from '../designInspector.js';
import { parseCoverValues, fillCoverTokens, customCoverValues } from '../../../lib/platform/movingCover.js';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000" viewBox="0 0 1600 1000">\n</svg>\n';

describe('cover data values', () => {
  it('declares a data value and adds its text', () => {
    const r = putCoverDataValue(SVG, { name: 'price_usd', source: 'price', field: 'usd', format: 'number', decimals: '2', prefix: '$', suffix: '', fallback: 'Updating' });
    expect(r.problem).toBe('');
    const { defs, problem } = parseCoverValues(r.svg);
    expect(problem).toBeFalsy();
    expect(defs.price_usd).toMatchObject({ from: 'data:price.usd', format: 'number', decimals: 2, prefix: '$', fallback: 'Updating' });
    expect(r.svg).toContain('{{price_usd}}');
    const filled = fillCoverTokens(r.svg, customCoverValues(r.svg, { data: { price: { fields: { usd: 0.1234 }, stale: false } } }));
    expect(filled).toContain('$0.12');
  });
  it('replaces a value with the same name and keeps one text', () => {
    const a = putCoverDataValue(SVG, { name: 'p', source: 'price', field: 'usd', format: 'text' }).svg;
    const b = putCoverDataValue(a, { name: 'p', source: 'price', field: 'eur', format: 'text' }).svg;
    expect(coverValueList(b)).toHaveLength(1);
    expect(coverValueList(b)[0].from).toBe('data:price.eur');
    expect(b.match(/\{\{p\}\}/g)).toHaveLength(1);
  });
  it('refuses bad names and built in names', () => {
    expect(putCoverDataValue(SVG, { name: 'Pot', source: 'a', field: 'b' }).problem).toBeTruthy();
    expect(putCoverDataValue(SVG, { name: 'pot', source: 'a', field: 'b' }).problem).toMatch(/built in/);
    expect(putCoverDataValue(SVG, { name: 'ok', source: '', field: 'b' }).problem).toMatch(/source/);
  });
  it('keeps named values when the canvas writes the cover again', () => {
    const a = putCoverDataValue(SVG, { name: 'p', source: 'price', field: 'usd', format: 'text' }, { addText: false }).svg;
    const regenerated = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000"><!-- covex-canvas --><text>{{p}}</text></svg>';
    const kept = keepCoverValues(a, regenerated);
    expect(coverValuesBlock(kept)).toContain('data:price.usd');
    expect(keepCoverValues('<svg></svg>', regenerated)).toBe(regenerated);
  });
  it('removes a value and its text', () => {
    const a = putCoverDataValue(SVG, { name: 'p', source: 'price', field: 'usd', format: 'text' }).svg;
    const b = putCoverDataValue(a, { name: 'q', source: 'price', field: 'eur', format: 'text' }).svg;
    const c = dropCoverDataValue(b, 'p').svg;
    expect(c).not.toContain('{{p}}');
    expect(c).toContain('{{q}}');
    expect(coverValueList(c).map((d) => d.name)).toEqual(['q']);
    const d = dropCoverDataValue(c, 'q').svg;
    expect(d).not.toContain('covex_values');
  });
});
