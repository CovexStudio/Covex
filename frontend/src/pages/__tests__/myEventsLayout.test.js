// /studio/manage "My events" redesign. Source checks that the layout keeps
// every action and uses the copy rules (no dashes, no bullets, no status dots).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(fileURLToPath(new URL('../StudioManage.jsx', import.meta.url)), 'utf8');
const css = readFileSync(fileURLToPath(new URL('../studioManage.css', import.meta.url)), 'utf8');

describe('My events redesign', () => {
  it('keeps every existing action', () => {
    for (const s of ['Close and withdraw', 'Cancel and take it back', 'Take off Explore', 'Put back on Explore', 'Switch wallet or account', 'Connect Covex Wallet', 'Event page']) expect(src).toContain(s);
    expect(src).toMatch(/send \? built : checkBody\(built\)/);
  });
  it('lays the page out as cards: intro fold-out, wallet, your events, open table coins', () => {
    expect(src).toContain("import './studioManage.css'");
    expect(src).toContain('<summary>How this works</summary>');
    for (const s of ['>Wallet<', '>Your events<', '>Open table coins<']) expect(src).toContain(s);
    expect(src).toContain('to="/build"');
    expect(src).toContain('to="/studio"');
    expect(src).not.toContain('<ConnectedAccount');
  });
  it('reads value locked like the Explore card, child coins included', () => {
    expect(src).toContain('getInstancesFull(p.id)');
    expect(src).toContain('childSompi(got)');
  });
  it('uses plain English with no dashes, bullets or status dots', () => {
    const visible = src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    expect(visible).not.toMatch(/[\u2013\u2014]/);
    expect(visible).not.toMatch(/[\u2022\u00b7]/);
    expect(css).not.toMatch(/content:\s*['"][\u2022\u00b7]/);
  });
  it('styles only this page', () => {
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((b) => b.split('{')[0].trim()).filter(Boolean);
    for (const s of selectors) if (!s.startsWith('@')) for (const part of s.split(',')) expect(part.trim()).toMatch(/\.me-/);
  });
});
