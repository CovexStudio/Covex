import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import StudioWorkspace from '../StudioWorkspace.jsx';

const route = vi.hoisted(() => ({ id: '' }));
vi.mock('react-router-dom', () => ({
  useParams: () => route,
  Navigate: ({ to }) => <span data-target={to} />,
  Link: ({ children, to }) => <a href={to}>{children}</a>,
}));
vi.mock('../StudioCanvas.jsx', () => ({ default: ({ lastLockId }) => <span data-last={lastLockId} /> }));

describe('Studio covenant links', () => {
  const id = '7a'.repeat(32);
  const render = value => {
    route.id = value;
    return renderToStaticMarkup(<StudioWorkspace />);
  };
  afterEach(() => vi.unstubAllGlobals());
  it('accepts a complete identifier in both supported spellings', () => {
    for (const value of [id, '0X'+id.toUpperCase()]) {
      expect(render(value)).toContain('data-target="/covenant/'+id+'/studio"');
    }
  });
  it('never extracts an identifier from a malformed path or substitutes the previous session', () => {
    vi.stubGlobal('sessionStorage', { getItem: () => '8b'.repeat(32) });
    for (const value of [id+'a', '0x'+id+'0', 'old-'+id, id+'-copy', id.slice(1)]) {
      const html = render(value);
      expect(html).not.toContain('data-target');
      expect(html).not.toContain('8b'.repeat(32));
      expect(html).toContain('href="/studio"');
    }
  });
  it('only offers a complete last identifier on an unbound workspace', () => {
    vi.stubGlobal('sessionStorage', { getItem: () => id });
    expect(render(undefined)).toContain('data-last="'+id+'"');
    vi.stubGlobal('sessionStorage', { getItem: () => id+'1' });
    expect(render(undefined)).toContain('data-last=""');
  });
});
