// W3 regression (owner t39u): every Build and Studio control rendered here has an
// accessible name. A button needs text or aria-label; an input, select or textarea
// needs a label, aria-label or aria-labelledby (a placeholder is not a name).
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../components/WalletContext', () => ({
  useWallet: () => ({ address: '', canSignCovenant: false, covenantSignReason: null, signCovenantDeploy: vi.fn(), signMessage: vi.fn() }),
  getCurrentNetwork: () => 'mainnet',
}));

const { default: Sandbox } = await import('../pages/Sandbox.jsx');
const { default: StudioOpenGate } = await import('../components/StudioOpenGate.jsx');
const { default: BuildChecklist } = await import('../components/BuildChecklist.jsx');
const { ColorField } = await import('../lib/puckFields.jsx');
const { default: StudioEssentials } = await import('../components/StudioEssentials.jsx');

const render = (el, path = '/') => renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{el}</MemoryRouter>);

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? m[1] : null;
};
const text = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, 'x').replace(/\s+/g, ' ').trim();

/** Every control in a static render that has no accessible name. */
export function unnamedControls(html) {
  const missing = [];
  const labelFor = new Set([...html.matchAll(/<label[^>]*\sfor="([^"]+)"/g)].map((m) => m[1]));
  for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    const open = `<button${m[1]}>`;
    if (attr(open, 'aria-hidden') === 'true') continue;
    const name = attr(open, 'aria-label') || attr(open, 'aria-labelledby') || text(m[2]) || (m[2].match(/<img[^>]*alt="([^"]+)"/) || [])[1] || attr(open, 'title');
    if (!name || !String(name).trim()) missing.push(open.slice(0, 160));
  }
  for (const m of html.matchAll(/<(input|select|textarea)\b([^>]*)>/g)) {
    const open = m[0];
    const type = attr(open, 'type');
    if (type === 'hidden') continue;
    if (type === 'submit' || type === 'button') { if (attr(open, 'value') || attr(open, 'aria-label')) continue; }
    if (attr(open, 'aria-label') || attr(open, 'aria-labelledby')) continue;
    const id = attr(open, 'id');
    if (id && labelFor.has(id)) continue;
    // wrapped in a <label> ... </label>
    const before = html.slice(0, m.index);
    const lastOpen = before.lastIndexOf('<label');
    const lastClose = before.lastIndexOf('</label>');
    if (lastOpen > lastClose) continue;
    missing.push(open.slice(0, 160));
  }
  for (const m of html.matchAll(/<a\b([^>]*href=[^>]*)>([\s\S]*?)<\/a>/g)) {
    const open = `<a${m[1]}>`;
    const name = attr(open, 'aria-label') || text(m[2]) || (m[2].match(/<img[^>]*alt="([^"]+)"/) || [])[1];
    if (!name) missing.push(open.slice(0, 160));
  }
  return missing;
}

describe('accessible names on Build and Studio controls', () => {
  it('the checker itself catches a nameless button and a placeholder-only input', () => {
    expect(unnamedControls('<button type="button"><svg><path/></svg></button>')).toHaveLength(1);
    expect(unnamedControls('<input type="text" placeholder="#49EACB"/>')).toHaveLength(1);
    expect(unnamedControls('<label for="a">A</label><input id="a"/>')).toHaveLength(0);
    expect(unnamedControls('<button aria-label="Close"><svg></svg></button>')).toHaveLength(0);
  });

  for (const path of ['/sandbox', '/sandbox?step=rules', '/sandbox?step=fund', '/build?step=fund']) {
    it(`Build at ${path}: every control is named`, () => {
      const html = render(<Sandbox />, path.replace('/build', '/sandbox'));
      expect(html.length).toBeGreaterThan(1000);
      expect(unnamedControls(html)).toEqual([]);
    });
  }

  it('Build checklist items are named buttons with test ids', () => {
    const html = render(<BuildChecklist source="x" compiled={{ result: { success: true, bytecode_len: 31, entries: [{}] }, stale: false }} onStep={() => {}} />);
    expect(unnamedControls(html)).toEqual([]);
    for (const id of ['write', 'compile', 'review', 'fund', 'publish']) expect(html).toContain(`data-testid="build-check-${id}"`);
    expect(html).toContain('31 bytes, 1 entry');
  });

  it('Studio start (/studio with nothing open): every control is named', () => {
    const html = render(<StudioOpenGate lastLockId="" />, '/studio');
    expect(unnamedControls(html)).toEqual([]);
    expect(html).toContain('Covenant id');
    expect(html).toContain('Open in Studio');
  });

  it('Studio tool chips are named and do not share a name with the block list', () => {
    const html = renderToStaticMarkup(<StudioEssentials onAdd={() => {}} />);
    expect(unnamedControls(html)).toEqual([]);
    const names = [...html.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]).filter((n) => n.startsWith('Add a '));
    expect(names.length).toBeGreaterThan(5);
    expect(new Set(names).size).toBe(names.length);
    expect(html).toContain('data-testid="studio-tool-Heading"');
  });

  it('Studio colour field: picker button and hex input are both named', () => {
    const html = renderToStaticMarkup(<ColorField value="#49EACB" onChange={() => {}} field={{ label: 'Color: accent' }} />);
    expect(unnamedControls(html)).toEqual([]);
    expect(html).toContain('aria-label="Color: accent: open the color picker"');
    expect(html).toContain('aria-label="Color: accent, hex value"');
  });
});
