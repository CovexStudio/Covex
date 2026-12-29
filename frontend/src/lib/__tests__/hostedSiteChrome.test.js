import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  covenantHasCustomSurface,
  covenantPublicSitePath,
} from '../hostedSiteChrome.js';

const app = readFileSync(new URL('../../App.jsx', import.meta.url), 'utf8');
const page = readFileSync(new URL('../../pages/CovenantInteractive.jsx', import.meta.url), 'utf8');
const embed = readFileSync(new URL('../../pages/CovenantEmbed.jsx', import.meta.url), 'utf8');

describe('hosted covenant sites drop product chrome', () => {
  it('recognises a public covenant URL and a published puck page', () => {
    expect(covenantPublicSitePath('/covenant/5810550345f45e58f349084b69fd9c3532b5ecf6e0c28b1d361987303b799e6d')).toBe(true);
    expect(covenantPublicSitePath('/covenant/abc/studio')).toBe(false);
    expect(covenantPublicSitePath('/sandbox')).toBe(false);
    expect(covenantHasCustomSurface({
      custom_ui_config: { surface: 'puck', puck_data: { content: [{ type: 'HeroImage' }] } },
    })).toBe(true);
    expect(covenantHasCustomSurface({ custom_ui_config: { puck_data: { content: [] } } })).toBe(false);
  });

  it('hides the product shell on a hosted site', () => {
    expect(app).toContain('siteMode');
    expect(app).toContain("startsWith('/embed/')");
    expect(app).toContain('HostedSiteChromeProvider');
    expect(app).toContain('<ExploreReturn headerHidden={siteMode} />');
    expect(app).not.toContain('<DetailsRail');
    expect(app.indexOf('<ExploreReturn headerHidden={siteMode} />')).toBeLessThan(app.indexOf('id="main-content"'));
    expect(page).toContain('setHostedSite(covenantHasCustomSurface(covenant))');
    expect(page).toContain('setSiteDetails');
    expect(page).toContain('setDetailsOpen(true)');
    expect(page).toContain('hidden={hasCustomSurface && !detailsOpen}');
    expect(page).toContain('openOnPageSpend');
    expect(page).not.toContain('aria-label="Back to Explore"');
    expect(page).toContain('SiteTerminal');
    expect(page).not.toContain('fallback={surface}');
    expect(page).toContain('function PuckWithChess');
    expect(page).not.toContain('SiteTerminalInspectButton');
    expect(page).not.toContain('Hosted on Covex');
    expect(page).not.toContain("navigate('/claim')");
  });

  it('names an embed from the published Studio page and reserves its card height', () => {
    expect(embed).toContain('withStudioPageConfig');
    expect(embed).toContain('/terminal-config/');
    expect(embed).toContain('covenantDisplayName(cov)');
    expect(embed).toContain('min-h-[22rem]');
    expect(embed).toContain('pageLockAddress');
    expect(embed).toContain('pageKitLockedKas');
    expect(embed).toContain('previewFunding({cov, live:lockLive, kitKas, alternate})');
    const preview = readFileSync(new URL('../previewFunding.js', import.meta.url), 'utf8');
    expect(preview).toContain('hopAwareFunding({cov})');
    expect(preview).not.toMatch(/hopAwareFunding\([^)]*kitKas/);
    expect(embed).toContain('fetchAddressBalanceSompi');
  });
  it('keeps the lock audit off a designed site and reachable in Details', () => {
    expect(page).toContain("hasCustomSurface ? null : lockAuditNotice('banner')");
    expect(page).toContain("hasCustomSurface ? lockAuditNotice('details') : null");
    expect(page).toContain("const lockAuditNotice = (placement) =>");
    expect(page).toContain('data-covenant-audit={placement}');
    const customSurface = page.slice(
      page.indexOf('{hasCustomSurface && ('),
      page.indexOf("id={hasCustomSurface ? 'covenant-details-panel'"),
    );
    expect(customSurface).toContain('fullBleedCreatorSurface');
    expect(customSurface).not.toContain('<LockRoom');
    expect(customSurface).not.toContain('Open a vault you already locked');
    expect(customSurface).not.toContain('Lock your amount');
    expect(customSurface).not.toContain('<ReuseLock');
  });
});
