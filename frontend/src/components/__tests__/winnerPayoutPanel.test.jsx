import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import CovenantSiteRail from '../CovenantSiteRail.jsx';
import { PLAIN_SOURCE } from '../../lib/covenantCatalog.js';
import { WINNER_PAYOUT_SOURCE } from '../../lib/winnerPayout.js';

describe('winner payout on the build rail', () => {
  it('shows the pay and refund order and no send control', () => {
    const html = renderToStaticMarkup(
      <CovenantSiteRail source={WINNER_PAYOUT_SOURCE} artifact={{ script_hex: 'aa'.repeat(333) }} />,
    );
    expect(html).toContain('data-testid="winner-payout-panel"');
    expect(html).toContain('Covex does not build the proof. This circuit binds a key and does not decide a game.');
    expect(html).toContain('This redeem is 333 bytes.');
    expect(html).toContain('pay tag d3c386a5');
    expect(html).toContain('refund tag 17a2027b');
    expect(html).toContain('does not send KAS');
    expect(html).not.toContain('Send to this lock');
    expect(html).not.toContain('Copy address');
    expect(html).not.toContain('site-spend-send');
    expect(html).not.toContain('<button');
  });

  it('hides the lock address when any redeem is over one element', () => {
    const html = renderToStaticMarkup(
      <CovenantSiteRail source={PLAIN_SOURCE} artifact={{ script_hex: 'ab'.repeat(521) }} />,
    );
    expect(html).toContain('data-testid="redeem-too-large"');
    expect(html).toContain('This redeem is 521 bytes.');
    expect(html).not.toContain('site-spend-send');
    expect(html).not.toContain('Copy address');
    expect(html).not.toContain('<button');
  });

  it('shows the lock and does not fund a short ordinary redeem', () => {
    const html = renderToStaticMarkup(
      <CovenantSiteRail source={PLAIN_SOURCE} artifact={{ script_hex: 'ac' }} />,
    );
    expect(html).toContain('data-testid="covenant-site-rail"');
    expect(html).toContain('Fund it with Deploy on Kaspa');
    expect(html).not.toContain('Send to this lock');
    expect(html).not.toContain('site-spend-send');
    expect(html).not.toContain('winner-payout-panel');
  });
});
