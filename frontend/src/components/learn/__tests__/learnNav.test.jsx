import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import LearnNav, { isLearnPath, LEARN_PAGES } from '../LearnNav.jsx';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const NAV = read('../LearnNav.jsx');
const LEARN_CSS = read('../../../styles/learn.css');
const DS_CSS = read('../../../styles/covex-ds.css');
const COOKBOOK = read('../../../pages/OpcodeCookbook.jsx');
const APP = read('../../../App.jsx');

function renderAt(path) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>
      <LearnNav />
    </MemoryRouter>,
  );
}

describe('Docs pages have no in-page link bar', () => {
  it('keeps the page list and drops the pill bar and every toc helper', () => {
    expect(NAV).toContain("['/about', 'About Covex']");
    expect(NAV).not.toContain('lx-learnbar');
    expect(NAV).not.toContain('lx-learn-select');
    expect(NAV).not.toContain('lx-learnbar-strip');
    expect(NAV).not.toContain('On this page');
    expect(NAV).not.toContain('lx-toc-toggle');
    expect(NAV).not.toContain('lx-toc-mobile');
    expect(NAV).not.toContain('lx-toc-rail');
    expect(NAV).not.toContain('lx-toc-list');
    expect(NAV).not.toContain('useHeadings');
    expect(NAV).not.toContain('readHeadings');
    expect(LEARN_CSS).not.toMatch(/\.lx-toc-/);
    expect(LEARN_CSS).not.toContain('.lx-rail-links');
    expect(DS_CSS).not.toContain('lx-toc-toggle');
    expect(DS_CSS).not.toContain('lx-toc-mobile');
    expect(COOKBOOK).not.toContain('On this page');
    expect(COOKBOOK).not.toContain('lx-rail-links');
    expect(COOKBOOK).toContain('lx-jump');
  });

  it('renders no link bar on docs routes, and nothing off them', () => {
    expect(isLearnPath('/about')).toBe(true);
    expect(isLearnPath('/explore')).toBe(false);
    expect(LEARN_PAGES).toHaveLength(9);
    expect(isLearnPath('/roadmap')).toBe(true);
    const about = renderAt('/about');
    expect(about).not.toContain('lx-learnbar');
    expect(about).not.toContain('Learn section');
    expect(about).not.toContain('On this page');
    expect(about).not.toContain('lx-toc-toggle');
    expect(about).not.toContain('How Covex works');
    expect(renderAt('/studio')).toBe('');
  });

  it('shares Docs destinations between mobile and desktop', () => {
    const menu = read('../../LearnMenu.jsx');
    expect(APP).toContain('LEARN_ITEMS.map');
    expect(APP).toContain('<LearnMenu />');
    expect(APP).not.toContain("['Learn', [");
    expect(APP).toContain('Docs <ChevronDown');
    expect(APP).not.toMatch(/(^|[^a-zA-Z])Learn <ChevronDown/);
    expect(menu).toContain('Docs <ChevronDown');
    expect(menu).toContain('aria-label="Docs"');
    expect(menu).not.toContain('Learn <ChevronDown');
  });
});
