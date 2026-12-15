// CosignRequestPanel.test.jsx - SSR gate for the I8 co-signer verify-then-sign
// surface (multi-party plan I8: kill co-signer blind-signing).
//
// The panel is where a REMOTE co-signer lands with a portable signing-request
// container. The honesty contract this file pins:
//   - verify-then-sign framing: the panel says plainly that it refuses to render
//     or sign a request that fails its integrity/sighash checks (no blind signing);
//   - a VERIFIED container renders who-pays-what-where in plain language: the KAS
//     amount leaving the covenant, the exact destination, the fee, the quorum,
//     the network, and the locally recomputed sighash;
//   - a TAMPERED container renders the refusal and NONE of the container's values
//     (fail-closed: a lying destination must never reach the co-signer's eyes as
//     if it were verified);
//   - key handling truths: the raw key is used only to sign locally, never
//     transmitted, never persisted, cleared after signing; no browser extension
//     can sign a covenant spend today;
//   - a mainnet request carries a real-value warning.
//
// Rendered with react-dom/server (repo convention - no jsdom). The panel accepts
// initialRequestText so the verified/refused states are SSR-reachable.

import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { schnorr } from '@noble/curves/secp256k1';
import CosignRequestPanel from '../CosignRequestPanel';
import {
  buildSigningRequest,
  encodeSigningRequest,
  requestContentHash,
} from '../../lib/multiparty/signingRequest';

const hex = (b) => Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');
const PK1 = hex(schnorr.getPublicKey('11'.repeat(32)));
const PK2 = hex(schnorr.getPublicKey('22'.repeat(32)));
const PK3 = hex(schnorr.getPublicKey('33'.repeat(32)));
const REDEEM_2OF3 = '52' + [PK1, PK2, PK3].map((p) => '20' + p).join('') + '53ae';

const TXID = '9'.repeat(64);
const DEST = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
const DEST2 = 'kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva';
const DEST_MAINNET = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';

const validRequestJson = (overrides = {}) => encodeSigningRequest(buildSigningRequest({
  network: 'mainnet',
  transactionId: TXID,
  index: 0,
  amountSompi: 300000000,
  redeemHex: REDEEM_2OF3,
  destination: DEST,
  feeSompi: 2000,
  lockTime: 0,
  sequence: 0,
  ...overrides,
}));

const render = (props = {}) =>
  renderToStaticMarkup(React.createElement(CosignRequestPanel, props));

describe('default state: honest verify-then-sign framing before anything is pasted', () => {
  it('renders the paste surface and names itself a co-sign surface', () => {
    const html = render();
    expect(html).toMatch(/co-sign/i);
    expect(html).toMatch(/<textarea/i);
  });

  it('states the no-blind-signing contract: verification happens BEFORE signing', () => {
    const html = render();
    expect(html).toMatch(/blind[- ]sign/i);
    expect(html).toMatch(/before/i);
    expect(html).toMatch(/refuses/i);
  });

  it('says verification is local (this browser recomputes the sighash itself)', () => {
    const html = render();
    expect(html).toMatch(/in (this|your) browser/i);
    expect(html).toMatch(/recompute|reconstruct|rebuil/i);
  });

  it('does not render a key input before a request has been verified', () => {
    const html = render();
    expect(html).not.toContain('aria-label="Your member private key (64 hex)"');
  });
});

describe('a VERIFIED container: who-pays-what-where in plain language', () => {
  it('shows the KAS amounts, the destination, the fee and the quorum', () => {
    const html = render({ initialRequestText: validRequestJson() });
    expect(html).toContain('2.99998');   // what the destination receives
    expect(html).toContain('3');          // what leaves the covenant (KAS)
    expect(html).toContain(DEST);         // where it goes
    expect(html).toContain('2000');       // fee in sompi
    expect(html).toMatch(/2 of 3/);       // the quorum
    expect(html).toContain('mainnet'); // which network
  });

  it('shows the locally recomputed sighash and says it was verified here', () => {
    const json = validRequestJson();
    const sighash = JSON.parse(json).sighash_hex;
    const html = render({ initialRequestText: json });
    expect(html).toContain(sighash);
    expect(html).toMatch(/verified/i);
    expect(html).toMatch(/match/i);
  });

  it('lists the member seats so the co-signer can find their own key', () => {
    const html = render({ initialRequestText: validRequestJson() });
    expect(html).toContain(PK1.slice(0, 12));
    expect(html).toContain(PK2.slice(0, 12));
    expect(html).toContain(PK3.slice(0, 12));
  });

  it('advises comparing the sighash with the coordinator over a second channel', () => {
    const html = render({ initialRequestText: validRequestJson() });
    expect(html).toMatch(/second channel|out.of.band|another channel/i);
  });

  it('renders the sign section with the key-custody truths', () => {
    const html = render({ initialRequestText: validRequestJson() });
    expect(html).toContain('aria-label="Your member private key (64 hex)"');
    expect(html).toMatch(/never transmitted/i);
    expect(html).toMatch(/never persisted|not stored/i);
    expect(html).toMatch(/cleared after/i);
    expect(html).toMatch(/no browser wallet extension can sign/i);
  });

  it('explains the output: a signed response goes back to the coordinator, never a key', () => {
    const html = render({ initialRequestText: validRequestJson() });
    expect(html).toMatch(/signed response/i);
    expect(html).toMatch(/never (your|a) (private )?key/i);
  });

  it('a mainnet request carries the real-value warning (there is no other kind of request now)', () => {
    // This used to assert the ABSENCE of the warning on a testnet container. The app is
    // mainnet-only: every verifiable request is mainnet and the warning must be present.
    const html = render({ initialRequestText: validRequestJson() });
    expect(html).toMatch(/real KAS/i);
  });
});

describe('a TAMPERED container: refusal, and NONE of its values rendered', () => {
  const tamperedJson = () => {
    const t = JSON.parse(validRequestJson());
    t.destination = DEST2; // naive tamper: content hash no longer matches
    return JSON.stringify(t);
  };

  const rehashedTamperJson = () => {
    const t = JSON.parse(validRequestJson());
    t.destination = DEST2; // sophisticated tamper: rehash so only the sighash check can catch it
    t.content_hash = requestContentHash(t);
    return JSON.stringify(t);
  };

  it('a hash-mismatch container is refused and its destination never appears', () => {
    const html = render({ initialRequestText: tamperedJson() });
    expect(html).toMatch(/refus/i);
    expect(html).not.toContain(DEST2);
    expect(html).not.toContain(DEST);
  });

  it('a rehashed (sighash-lying) container is refused and its destination never appears', () => {
    const html = render({ initialRequestText: rehashedTamperJson() });
    expect(html).toMatch(/refus/i);
    expect(html).toMatch(/sighash/i);
    expect(html).not.toContain(DEST2);
  });

  it('no key input is offered for a refused request (nothing to sign)', () => {
    const html = render({ initialRequestText: tamperedJson() });
    expect(html).not.toContain('aria-label="Your member private key (64 hex)"');
  });

  it('an unknown-version container is refused without rendering values', () => {
    const t = JSON.parse(validRequestJson());
    t.covex_signing_request = 99;
    const html = render({ initialRequestText: JSON.stringify(t) });
    expect(html).toMatch(/version/i);
    expect(html).not.toContain(DEST);
  });

  it('plain garbage is reported as unreadable, not exploded', () => {
    const html = render({ initialRequestText: '{truncated' });
    expect(html).toMatch(/JSON|read/i);
  });
});

describe('mainnet request: real-value warning', () => {
  it('a verified mainnet container carries the real-mainnet-value warning', () => {
    const html = render({
      initialRequestText: validRequestJson({ network: 'mainnet', destination: DEST_MAINNET }),
    });
    expect(html).toContain(DEST_MAINNET);
    expect(html).toMatch(/real KAS/i);
  });
});
