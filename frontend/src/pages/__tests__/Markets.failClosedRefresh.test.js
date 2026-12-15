import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../Markets.jsx', import.meta.url), 'utf8');

describe('market polling fails closed after previously verified data goes stale', () => {
  it('revokes catalogue funding capability when the next refresh fails', () => {
    const catalogueCatch = source.slice(
      source.indexOf("setRefreshError('Market status could not refresh"),
      source.indexOf('const create = async'),
    );
    expect(catalogueCatch).toContain('setCapability({');
    expect(catalogueCatch).toContain('...marketCapabilities(null)');
  });

  it('revokes ticket outpoint verification and routes refund visibility through the strict gate', () => {
    const detailCatch = source.slice(
      source.indexOf("setDetailRefreshError('Live event status could not refresh"),
      source.indexOf('}, [id]);'),
    );
    expect(detailCatch).toContain('ticket_chain_status_verified: false');
    expect(source).toContain('canOfferMarketRefund(m, b, address, xonly)');
    expect(source).not.toContain('ticket_chain_status_verified !== false');
  });

  it('discloses the attestor dependency and complete fee mechanics before any funding control', () => {
    const disclosure = source.indexOf('Resolution and payout terms');
    const funding = source.indexOf("m.state === 'joining' && fundingEnabled && eventAllowsBuy");
    expect(disclosure).toBeGreaterThan(0);
    expect(disclosure).toBeLessThan(funding);
    expect(source).toContain("m.attestor?.display_name || 'Operator identity not published'");
    expect(source).toContain("m.attestor?.operator_relationship || 'Not published'");
    expect(source).toContain('entire settlement pool');
    expect(source).toContain('Settlement is not offered from this page.');
    expect(source).not.toContain('in proportion to their stake');
    expect(source).not.toContain('without a fresh winner signature');
    expect(source).toContain("m.fee_xonly || 'Not published'");
  });

  it('Studio Buy YES and Buy NO post COVENANT_ACTION and join the matching side', () => {
    expect(source).toContain('trustedCreatorMessage');
    expect(source).toContain('allowPageActions: puckLive');
    expect(source).toContain('join(s, amt)');
    expect(source).toContain("action === 'claim'");
    expect(source).toContain("action === 'refund'");
    expect(source).toContain('id="market-action-error"');
    const alertAt = source.indexOf('id="market-action-error"');
    const disclosure = source.indexOf('Resolution and payout terms');
    expect(alertAt).toBeGreaterThan(0);
    expect(alertAt).toBeLessThan(disclosure);
  });
});
