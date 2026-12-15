// gb3covers (owner t263u): vector covers are drawn inline, not through a bitmap image.
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import VectorCover, { fitSvg } from '../VectorCover.jsx';
import { renderCoverSvg } from '../movingCover.js';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" width="1600" height="1000"><text x="1" y="2">{{pot}}</text></svg>';
describe('vector cover', () => {
  it('fills tokens as text and keeps the SVG', () => {
    expect(renderCoverSvg(SVG, { pot: '0.5 KAS' })).toContain('>0.5 KAS<');
    expect(renderCoverSvg(SVG, { pot: '1 KAS' }, { reduced: true })).toContain('animation:none');
  });
  it('sets whole or filling shape', () => {
    expect(fitSvg(SVG)).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(fitSvg(SVG, true)).toContain('xMidYMid slice');
    expect(fitSvg('<svg viewBox="0 0 1 1" preserveAspectRatio="none"></svg>')).not.toContain('none');
  });
  it('is a span, never a bitmap image', () => {
    const html = renderToStaticMarkup(<VectorCover svg={renderCoverSvg(SVG, { pot: '0.5 KAS' })} />);
    expect(html).toContain('data-vector-cover="1"');
    expect(html).not.toContain('<img');
  });
});
