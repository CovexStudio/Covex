import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

// THE CLAIM UNDER TEST. On a phone the connect drawer used to offer exactly one wallet, badged
// "cannot sign covenants", and a paragraph pointing at a laptop. The in-browser key signer
// works on a phone, so the drawer now leads with it. That row makes two statements a visitor
// will act on: it CAN sign covenants, and the key lives only in this page's memory. Both
// both have to stay true and stay together. A row that keeps the capability badge and loses
// the custody warning is the exact failure this file exists to catch.
vi.mock('@kasflow/wallet-connector/react', () => ({}));
vi.mock('@onekeyfe/kaspa-wasm', () => ({ default: () => {}, initSync: () => {} }));
vi.mock('@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin?url', () => ({ default: '' }));

const { InBrowserKeyRow } = await import('../WalletButton.jsx');
const { InBrowserKeyCustodyNotice } = await import('../InBrowserKeyPanel.jsx');

const row = (expanded = false) =>
  renderToStaticMarkup(<InBrowserKeyRow expanded={expanded} onToggle={() => {}} />);

describe('the in-browser key row stays honestly labelled when rendered', () => {
  it('names itself and says where it works', () => {
    const html = row();
    expect(html).toMatch(/In-browser key/);
    expect(html).toMatch(/Signs covenants here without an extension/i);
  });

  it('carries the one UNQUALIFIED signing claim in the drawer, and says where', () => {
    // "here" is doing real work. Every extension chip is qualified now, because a documented
    // signing method is not the same as a signature anyone has watched reach the chain - that
    // gap is what put SIGNS COVENANTS beside a wallet that then could not create one. This chip
    // is not qualified, because Covex owns both sides: it signs in this tab and verifies the
    // result itself, with no third-party build to take on trust.
    const html = row();
    expect(html).toMatch(/Signs covenants here/);
    expect(html).not.toMatch(/Cannot sign covenants/i);
    expect(html).not.toMatch(/probed/i);
    // The tooltip names the signing method and qualifies browser availability.
    expect(html).toMatch(/BIP340 Schnorr/);
    // It used to claim to be "the only signer that works on a phone". The hosted Covex Wallet is
    // now a phone signer too, so the claim would be false. Availability is qualified instead.
    expect(html).toMatch(/Availability depends on browser storage and pop-up policies/i);
    expect(html).not.toMatch(/only signer that works on a phone/i);
  });

  it('is a real control, not a decorative line', () => {
    expect(row(false)).toMatch(/aria-expanded="false"/);
    expect(row(true)).toMatch(/aria-expanded="true"/);
  });
});

describe('the custody trade-off is stated plainly, not softened', () => {
  const html = renderToStaticMarkup(<InBrowserKeyCustodyNotice />);

  it('says where the key comes from and where it is stored', () => {
    expect(html).toMatch(/generated or imported here/i);
    expect(html).toMatch(/page&#x27;s memory/i);
    expect(html).toMatch(/never written to browser storage/i);
    expect(html).toMatch(/reload or close/i);
  });

  it('names it a WEAKER posture than a hardware-backed extension', () => {
    // The word matters. "different" or "simpler" would be the soft version, and the co-signer
    // surface already tells members the blunt version in these same terms.
    expect(html).toMatch(/weaker custody posture/i);
    expect(html).toMatch(/hardware-backed/i);
  });

  it('bounds where it is the right answer, including where it is not', () => {
    expect(html).toMatch(/right choice for a covenant you are creating on a phone/i);
    expect(html).toMatch(/not the right place for life savings/i);
  });

  it('says the loss is unrecoverable rather than implying Covex can help', () => {
    expect(html).toMatch(/Covex cannot recover it/i);
    expect(html).toMatch(/Save the recovery phrase or private key before funding/i);
  });
});
