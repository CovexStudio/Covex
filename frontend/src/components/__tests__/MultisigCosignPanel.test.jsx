// MultisigCosignPanel.test.jsx - SSR gate for the I2 honest signature-collection UX.
//
// The panel is the single shared surface (EnforcedDeploy session spends + the Recover
// offline flow) where the m signatures of an m-of-n multisig are collected. The plan's
// I2 requirements it must pin:
//   - surface the EXACT signing parameters (sighash, lockTime, sequence, destination,
//     fee) so every co-signer signs identical parameters;
//   - honest m-of-n status: how many valid signatures exist, which members are missing;
//   - honest capability copy: no browser wallet extension can sign a covenant spend
//     today (raw-key / offline-tool flows only), the in-browser raw key is stored
//     unencrypted (weaker custody than an extension), and signatures - never private
//     keys - are what members hand over;
//   - session honesty (server-session context only): the prepare-spend session is
//     short-lived server memory, so signatures must be collected promptly.
//
// No jsdom/@testing-library in this repo: rendered with react-dom/server (same
// convention as EnforcedDeploy.multisigI1.test.jsx).

import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { schnorr } from '@noble/curves/secp256k1';
import MultisigCosignPanel from '../MultisigCosignPanel';

const hex = (b) => Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');
const PK1 = hex(schnorr.getPublicKey('11'.repeat(32)));
const PK2 = hex(schnorr.getPublicKey('22'.repeat(32)));
const PK3 = hex(schnorr.getPublicKey('33'.repeat(32)));

const SIGHASH = 'ab'.repeat(32);

const baseProps = {
  required: 2,
  total: 3,
  members: [PK1, PK2, PK3],
  signedXonlys: [PK1],
  sighashHex: SIGHASH,
  lockTime: 0,
  sequence: 0,
  destination: 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf',
  feeSompi: 2000,
  cosigText: '',
  context: 'session',
  busy: false,
  errors: [],
};

const render = (props = {}) =>
  renderToStaticMarkup(React.createElement(MultisigCosignPanel, { ...baseProps, ...props, onCosigText: () => {}, onSubmit: () => {} }));

describe('signing parameters: co-signers must see exactly what they are signing', () => {
  it('shows the sighash, destination, fee, lockTime and sequence verbatim', () => {
    const html = render({ lockTime: 12345, sequence: 7 });
    expect(html).toContain(SIGHASH);
    expect(html).toContain(baseProps.destination);
    expect(html).toContain('2000');
    expect(html).toContain('12345');
    expect(html).toContain('7');
  });

  it('says every co-signer must sign THIS sighash with identical parameters (BIP340)', () => {
    const html = render();
    expect(html).toMatch(/this exact sighash/i);
    expect(html).toMatch(/identical parameters/i);
    expect(html).toMatch(/BIP340/);
  });

  it('explains the sighash already commits destination, amount, lock time and sequence', () => {
    const html = render();
    expect(html).toMatch(/commits/i);
    expect(html).toMatch(/lock ?time/i);
    expect(html).toMatch(/sequence/i);
  });
});

describe('m-of-n status: honest progress, never over- or under-claiming', () => {
  it('states the true quorum (2 of 3) and the remaining count', () => {
    const html = render();
    expect(html).toMatch(/2 of\s*(the)?\s*3/i);
    expect(html).toMatch(/1 valid signature/i);
    expect(html).toMatch(/1 more/i);
  });

  it('lists each member with a signed / needed state', () => {
    const html = render();
    expect(html).toContain(PK1.slice(0, 12));
    expect(html).toContain(PK2.slice(0, 12));
    expect(html).toContain(PK3.slice(0, 12));
    expect(html).toMatch(/signed/i);
    expect(html).toMatch(/needed|missing|awaiting/i);
  });

  it('disables the submit action below quorum and enables it at quorum', () => {
    // renderToStaticMarkup emits a bare disabled="" attribute; the Tailwind
    // `disabled:` variant classes must not satisfy this, so match the attribute.
    const below = render(); // only PK1 signed of the 2 required
    expect(below).toMatch(/<button[^>]*\sdisabled=""[^>]*>Submit spend/i);
    const at = render({ signedXonlys: [PK1, PK3] });
    expect(at).not.toMatch(/\sdisabled=""/);
    expect(at).toMatch(/Submit .*2 signatures/i);
  });

  it('surfaces validation errors verbatim (a bad co-sig is caught here, not by a node)', () => {
    const html = render({ errors: ['line 2: signature does not verify against this sighash for member 2'] });
    expect(html).toMatch(/does not verify/);
  });
});

describe('honest capability + custody copy (the plan’s hard truths)', () => {
  it('says no browser wallet extension can sign a covenant spend today', () => {
    const html = render();
    expect(html).toMatch(/no browser wallet extension can sign a covenant spend/i);
  });

  it('sends members to the cold-recovery tool and does not ask for a private key', () => {
    const html = render();
    expect(html).toMatch(/cold-recovery tool/i);
    expect(html).not.toMatch(/in-browser raw key/i);
    expect(html).not.toMatch(/64 hex characters/i);
  });

  it('tells members to hand over signatures, never a private key', () => {
    const html = render();
    expect(html).toMatch(/never (their|your|a) private key/i);
  });

  it('session context: warns the signing session is short-lived server memory', () => {
    const html = render({ context: 'session' });
    expect(html).toMatch(/session/i);
    expect(html).toMatch(/10 minutes|short-lived/i);
    expect(html).toMatch(/promptly|expires?/i);
  });

  it('offline context (Recover): no server-session warning, fully local framing instead', () => {
    const html = render({ context: 'offline' });
    expect(html).not.toMatch(/10 minutes/);
    expect(html).toMatch(/assembled .*locally|entirely in (this|your) browser/i);
  });

  it('shows the paste format the collector actually parses (xonly:signature per line)', () => {
    const html = render();
    expect(html).toMatch(/member_xonly.*:.*signature|xonly.*:.*signature/i);
    expect(html).toMatch(/<textarea/i);
  });
});
