import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import SiteBackBar from '../SiteBackBar.jsx';

const html = () => renderToStaticMarkup(
  <MemoryRouter>
    <SiteBackBar />
  </MemoryRouter>,
);

describe('SiteBackBar', () => {
  it('only offers inspection when an event supplies its own record', () => {
    expect(html()).not.toContain('data-covex-details-control');
    const event=renderToStaticMarkup(<MemoryRouter><SiteBackBar details={<p>Event rules</p>}/></MemoryRouter>);
    expect(event.match(/data-covex-details-control/g)).toHaveLength(1);
  });
  it('is an icon-only Back to Explore control with a 44px target and no visible text', () => {
    const out = html();
    expect(out).toContain('aria-label="Back to Explore"');
    expect(out).toContain('href="/"');
    expect(out).toContain('data-site-back');
    expect(out).toContain('cs-back-arrow');
    expect(out).not.toContain('Back to lobby');
    expect(out).not.toContain('>Back to Explore<');
    expect(out).not.toContain('cs-back-label');
    expect(out).not.toContain('cs-crumbs');
  });
});
