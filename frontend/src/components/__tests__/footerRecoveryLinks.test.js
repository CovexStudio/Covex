import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP = readFileSync(fileURLToPath(new URL('../../App.jsx', import.meta.url)), 'utf8');
const FOOT = APP.slice(APP.indexOf('site-footer-groups'), APP.indexOf('Funds sit in covenants'));

// covexbot 2026-11-23 (owner t13u): the Offline column folded into "Use Covex" as one
// "Offline tool" link to /tool (which opens the offline page and its download). Four
// groups, Kaspa teal headings, two columns on a phone, four on a wide screen.
describe('footer groups', () => {
  it('has one Offline tool link and no duplicate tool rows', () => {
    expect(FOOT).toContain("['Offline tool', '/tool']");
    expect(FOOT).not.toContain('Save the tool');
    expect(FOOT).not.toContain('covex.studio/tool');
    expect(FOOT).not.toContain('<FooterRecoveryCard />');
  });
  it('groups and names read plainly', () => {
    for (const g of ["['Use Covex',", "['Docs',", "['Reference',", "['Legal',"]) expect(FOOT).toContain(g);
    expect(FOOT).not.toContain("'/claim'");
    for (const l of ["['Recover funds', '/recover']", "['Opcodes', '/opcodes']", "['Placement payments', '/treasury']"]) expect(FOOT).toContain(l);
  });
  it('lays out in two columns on a phone and four on a wide screen, teal headings, 44px rows on a phone', () => {
    expect(FOOT).toContain('grid-cols-2');
    expect(FOOT).toContain('lg:grid-cols-4');
    expect(FOOT).toContain('text-[#70C7BA]');
    expect(FOOT).toContain('min-h-11');
    expect(FOOT).toContain('lg:min-h-9');
  });
});

const CSS = readFileSync(fileURLToPath(new URL('../../styles/covex-ds.css', import.meta.url)), 'utf8');

describe('footer has no lines or back-to-top (owner t57u)', () => {
  const APP_FOOT = APP.slice(APP.indexOf('<footer'), APP.indexOf('</footer>'));
  it('drops the divider, the top hairline and the back-to-top button', () => {
    expect(APP_FOOT).not.toContain('border-t');
    expect(APP_FOOT).not.toContain('cx-top-btn');
    expect(APP_FOOT).not.toContain('Back to the top');
    expect(APP_FOOT).not.toContain('ArrowUp');
    expect(APP).not.toContain('ArrowUp');
    expect(APP_FOOT).toContain('site-footer-bg');
    expect(APP_FOOT).toContain('text-white/55');
    expect(APP_FOOT).toContain('hover:text-white');
    expect(CSS).not.toContain('cx-top-btn');
    expect(CSS).not.toContain('site-footer-bg::before');
    expect(APP_FOOT).toContain('site-footer-brand');
    expect(APP_FOOT).toContain('<CovexLogo size={32} />');
    expect(APP_FOOT).toContain('aria-label="Covex home"');
  });
});
