import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const read = file=>readFileSync(new URL(file,import.meta.url),'utf8');
const app = read('../../App.jsx');
const foot = app.slice(app.indexOf('<footer'),app.indexOf('</footer>'));
const css = read('../../styles/covex-ds.css');
describe('Footer and site navigation',()=>{
  it('keeps recovery and legal destinations in both Docs menus without duplicate tool rows',()=>{
    const docs=read('../LearnMenu.jsx');
    for(const to of ['/tool','/recover','/terms','/privacy','/risk','/opcodes','/treasury']){
      expect(docs.split("'"+to+"'")).toHaveLength(2);
      expect(app).toContain('path="'+to+'"');
    }
    expect(app).toContain('LEARN_ITEMS.map');
    expect(app).toContain('<LearnMenu />');
    expect(foot).not.toContain('FooterRecoveryCard');
    expect(foot).not.toContain('site-footer-groups');
  });
  it('retains the lockup, social profiles, year and precise spending statement',()=>{
    expect(foot).toContain('to="/" aria-label="Covex home"');
    expect(foot).toContain('<CovexLogo size={32} />');
    expect(foot).toContain('href="https://github.com/CovexStudio"');
    expect(foot).toContain('href="https://x.com/covexstudio"');
    expect(foot.match(/rel="noopener noreferrer"/g)).toHaveLength(2);
    expect(foot).toContain('Kaspa enforces each covenant’s spending rules.');
    expect(foot).toContain('new Date().getFullYear()');
    expect(foot).not.toMatch(/border-t|Back to the top|ArrowUp|cx-top-btn/);
    expect(css).not.toMatch(/cx-top-btn|site-footer-bg::before/);
    expect(css).toContain('.site-footer-brand');
    expect(css).toContain('min-height:44px');
    expect(css).toContain('.site-footer-inner a:focus-visible');
    expect(foot).toContain('onClick={homeTop}');
    expect(app).toContain('prefers-reduced-motion: reduce');
  });
});
