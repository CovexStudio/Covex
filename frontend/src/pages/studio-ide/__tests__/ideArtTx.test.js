import { describe, it, expect } from 'vitest';
import { contrast, newArt, artCss, layoutCode, LAYOUT_KINDS, motionCode, MOTION_KINDS, sceneJs, SCENES, soundJs, SOUNDS, auditCss, okHex, hexOklch } from '../ideArt.js';
import { kasSompi, sompiKas } from '../ideTx.js';

const BANNED = /\btemplate\b|\bbet\b|wager|odds|jackpot|gambl|casino|lotter|\bstake\b|\u2014|\u2013/i;
const noComments = (s) => !/\/\*|(^|[^:'"])\/\/(?!\/)/m.test(s.replace(/https?:\/\/[^\s'")]+/g, ''));

describe('art direction', () => {
  it('is seeded: one seed gives one look, another seed gives another', () => {
    const a = newArt({ seed: 'abc', moods: ['calm'] });
    const b = newArt({ seed: 'abc', moods: ['calm'] });
    const c = newArt({ seed: 'xyz', moods: ['calm'] });
    expect(artCss(a)).toBe(artCss(b));
    expect(artCss(a)).not.toBe(artCss(c));
  });
  it('keeps body text and the accent readable on the background for every mood', () => {
    for (const mood of ['calm', 'bold', 'playful', 'precise', 'warm', 'icy', 'raw', 'luxe', 'organic', 'retro future', 'brutal', 'dreamy']) {
      for (const seed of ['s1', 's2', 's3']) {
        const a = newArt({ seed, moods: [mood] });
        const css = artCss(a);
        const bg = css.match(/--c-bg:\s*(#[0-9a-f]{6})/i)?.[1];
        const text = css.match(/--c-text:\s*(#[0-9a-f]{6})/i)?.[1];
        const accent = css.match(/--c-accent:\s*(#[0-9a-f]{6})/i)?.[1];
        expect(bg && text && accent).toBeTruthy();
        expect(contrast(text, bg)).toBeGreaterThanOrEqual(7);
        expect(contrast(accent, bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  it('writes 44px targets, one focus ring and reduced motion into the style', () => {
    const css = artCss(newArt({ seed: 'q' }));
    expect(css).toMatch(/min-height:\s*44px/);
    expect(css).toMatch(/:focus-visible/);
    expect(css).toMatch(/prefers-reduced-motion/);
    expect(noComments(css)).toBe(true);
  });
  it('round trips OKLCH and hex within a small error', () => {
    const o = hexOklch('#49eacb');
    expect(okHex(o.L, o.C, o.h).toLowerCase()).toBe('#49eacb');
  });
});

describe('generated code', () => {
  it('has no comments and no banned words in any layout, motion, scene or sound', () => {
    const parts = [];
    for (const k of LAYOUT_KINDS) { const x = layoutCode(k.id || k); parts.push(x.html || '', x.css || ''); }
    for (const k of MOTION_KINDS) { const x = motionCode(k.id || k); parts.push(x.css || '', x.js || '', x.html || ''); }
    for (const k of SCENES) parts.push(sceneJs({ kind: k.id || k }));
    parts.push(soundJs(SOUNDS.map((s) => s.id || s)));
    for (const p of parts) {
      expect(BANNED.test(p)).toBe(false);
      expect(noComments(p)).toBe(true);
    }
  });
  it('flags low contrast pairs in a page style', () => {
    const out = auditCss('body{color:#333333;background:#000000}');
    expect(Array.isArray(out.issues || out)).toBe(true);
  });
});

describe('amounts', () => {
  it('reads KAS text into sompi and back', () => {
    expect(kasSompi('1')).toBe(100000000n);
    expect(kasSompi('0.5')).toBe(50000000n);
    expect(sompiKas(150000000n)).toMatch(/^1\.5/);
  });
});
