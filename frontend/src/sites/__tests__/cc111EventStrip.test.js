import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p) => readFileSync(join(process.cwd(), p), 'utf8');

describe('CC-111: no shared strip above event sites, Details and Back through the site kit', () => {
  const page = read('src/sites/CreatorEventPage.jsx');
  const sdk = read('public/site-sdk/v1.js');
  const bridge = read('src/lib/platform/bridge.js');

  it('creator event pages draw no back bar, no repeated title and no trust strip', () => {
    expect(page).not.toContain('SiteBackBar');
    expect(page).not.toContain('cs-backbar');
    expect(page).not.toContain('ps-trust');
    expect(page).not.toContain('ps-int-by');
  });

  it('keeps one compact 44 px Details icon even when the event has its own trigger', () => {
    expect(page).toContain('<DetailsSheet icon>');
    const css = read('src/components/details/detailsSheet.css');
    expect(css).not.toContain('.ps-details-float');
    expect(page).not.toContain('ps-details-float');
    expect(read('src/App.jsx')).toContain('<PageDetails path={location.pathname} />');
    const header = read('src/components/details/PageDetails.jsx');
    expect(header).toContain('if (!content?.children) return null');
    expect(header.match(/<DetailsSheet /g)).toHaveLength(1);
    expect(header).toContain('{content.children}');
    const sheet = read('src/components/details/DetailsSheet.jsx');
    expect(sheet).toContain('if (embedded || register) return null');
    expect(sheet).toContain('createPortal(sheet, portal)');
    expect(css).toMatch(/\.cxd-btn-icon \{[^}]*width: 44px;/);
  });

  it('the site kit offers Covex.openDetails and Covex.backToExplore and keeps the patchable view', () => {
    expect(sdk).toContain("openDetails: function (part) { return call('page.details'");
    expect(sdk).toContain("backToExplore: function () { return call('page.explore', {}); }");
    expect(sdk).toContain('window.Covex = patchView(covexApi);');
    expect(sdk).toContain("call('page.chrome', { details: own })");
    expect(bridge).toContain("'page.explore': () => ''");
    expect(bridge).toContain("'page.chrome':");
    expect(page).toContain("'page.explore': async () => { window.location.assign('/explore'); return true; }");
  });
});

describe('CC-111: Details Inspect section', () => {
  const details = read('src/components/details/EventDetails.jsx');
  const source = read('src/components/details/PublishedSource.jsx');

  it('Overview holds only the inspect overview, and Inspect is a section in the chip nav', () => {
    expect(details).toContain("['inspect', 'Inspect']");
    expect(details).toMatch(/<Section id="overview" title="Overview">\s*<PublishedSource[^>]*view="overview"/);
    expect(details).toMatch(/<Section id="inspect" title="Inspect">[\s\S]*view="inspect"/);
  });

  it('the overview view draws no Inspect title and no tool tab row', () => {
    expect(source).toContain('overviewOnly?null:<div className="psrc-actions">');
    expect(source).toContain('overviewOnly?null:<div className={"psrc-tabs"');
    expect(source).toContain('.filter(([,i])=>!inspectOnly||i!==0)');
  });
});
