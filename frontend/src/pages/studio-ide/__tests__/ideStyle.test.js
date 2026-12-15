import { describe, it, expect } from 'vitest';
import { colorCss, gradientCss, paletteCss, fontFaceCss, typeCss, shapePoints, clipPathCss, svgPath, boxCss, animationCss, isFontFile } from '../ideStyle.js';

describe('Studio style writers', () => {
  it('writes colors in hex, rgb and hsl with alpha', () => {
    expect(colorCss('#49eacb')).toBe('#49eacb');
    expect(colorCss('#49eacb', 0.5)).toBe('#49eacb80');
    expect(colorCss('#ff0000', 0.25, 'rgb')).toBe('rgb(255 0 0 / 0.25)');
    expect(colorCss('#ff0000', 1, 'hsl')).toBe('hsl(0 100% 50%)');
  });
  it('writes linear, radial and conic gradients from the stops given', () => {
    const stops = [{ color: '#000000', at: 0 }, { color: '#ffffff', alpha: 0.5, at: 80 }];
    expect(gradientCss({ kind: 'linear', angle: 90, stops })).toBe('linear-gradient(90deg, #000000 0%, rgb(255 255 255 / 0.5) 80%)');
    expect(gradientCss({ kind: 'radial', stops, x: 20, y: 30 })).toMatch(/^radial-gradient\(circle at 20% 30%,/);
    expect(gradientCss({ kind: 'conic', angle: 45, repeat: true, stops })).toMatch(/^repeating-conic-gradient\(from 45deg/);
  });
  it('writes a named palette and skips bad names', () => {
    expect(paletteCss([{ name: 'ink', color: '#111111' }, { name: '9bad', color: '#fff' }])).toBe(':root {\n  --ink: #111111;\n}\n');
  });
  it('writes @font-face relative to the CSS file', () => {
    expect(isFontFile('assets/a.ttf')).toBe(true);
    expect(fontFaceCss({ family: 'Mine', file: 'assets/fonts/m.ttf', cssPath: 'css/site.css' })).toContain('src: url("../assets/fonts/m.ttf") format("truetype");');
  });
  it('writes type settings including fluid size, shadow and outline', () => {
    const t = typeCss({ weight: 800, size: 32, fluidMax: 96, tracking: -0.02, shadow: { x: 0, y: 2, blur: 12, color: '#000000', alpha: 0.6 }, stroke: { width: 1, color: '#ffffff' } });
    expect(t).toContain('font-size: clamp(32px,');
    expect(t).toContain('text-shadow: 0px 2px 12px rgb(0 0 0 / 0.6);');
    expect(t).toContain('-webkit-text-stroke: 1px rgb(255 255 255);');
  });
  it('makes polygons, stars, clip paths and SVG paths', () => {
    expect(shapePoints({ sides: 4 })).toHaveLength(4);
    expect(shapePoints({ sides: 5, star: true })).toHaveLength(10);
    expect(shapePoints({ sides: 4 })[0]).toEqual([50, 0]);
    expect(clipPathCss({ kind: 'polygon', sides: 3 })).toMatch(/^clip-path: polygon\(50% 0%, /);
    expect(clipPathCss({ kind: 'circle', r: 40 })).toBe('clip-path: circle(40% at 50% 50%);');
    expect(svgPath({ sides: 3 })).toMatch(/^<svg viewBox="0 0 100 100".*<path d="M50 0 L/);
  });
  it('writes box effects only for what is set', () => {
    const b = boxCss({ radius: { tl: 8, tr: 8, br: 8, bl: 8 }, shadows: [{ x: 0, y: 8, blur: 24, spread: 0, color: '#000000', alpha: 0.4 }], transform: { rotate: 3, scale: 1.05 }, blend: 'screen', filter: { blur: 4, backdrop: true }, opacity: 0.9 });
    expect(b).toBe('border-radius: 8px;\nbox-shadow: 0px 8px 24px 0px rgb(0 0 0 / 0.4);\ntransform: rotate(3deg) scale(1.05);\nbackdrop-filter: blur(4px);\nmix-blend-mode: screen;\nopacity: 0.9;');
    expect(boxCss({})).toBe('');
  });
  it('writes keyframes and the animation line', () => {
    const a = animationCss({ name: 'rise', duration: 2, from: { y: 20, opacity: 0 }, to: {} });
    expect(a).toContain('@keyframes rise {');
    expect(a).toContain('from { transform: translate(0px, 20px); opacity: 0; }');
    expect(a).toContain('animation: rise 2s ease-in-out 0s infinite alternate;');
  });
});
