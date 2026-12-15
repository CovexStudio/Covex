// MultisigCosignPanel.i8.test.jsx - SSR gate for the I8 additions to the shared
// signature-collection panel: the coordinator's portable signing request.
//
// I2 built the panel around a bare <xonly>:<sig> paste line; I8 upgrades the
// transport WITHOUT breaking it (MultisigCosignPanel.test.jsx still pins the I2
// contract untouched):
//   - when the parent supplies signingRequestJson, the panel renders a portable
//     signing-request section with instructions: send it to each co-signer, they
//     verify it in their own browser (no blind signing) and send back a signed
//     response;
//   - the paste area accepts BOTH signed-response JSON lines and plain
//     <xonly>:<sig> lines, and says so;
//   - without the prop, nothing new renders (the I2 surface is unchanged).

import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { schnorr } from '@noble/curves/secp256k1';
import MultisigCosignPanel from '../MultisigCosignPanel';
import { buildSigningRequest, encodeSigningRequest } from '../../lib/multiparty/signingRequest';

const hex = (b) => Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');
const PK1 = hex(schnorr.getPublicKey('11'.repeat(32)));
const PK2 = hex(schnorr.getPublicKey('22'.repeat(32)));
const PK3 = hex(schnorr.getPublicKey('33'.repeat(32)));
const REDEEM_2OF3 = '52' + [PK1, PK2, PK3].map((p) => '20' + p).join('') + '53ae';
const DEST = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';

const request = buildSigningRequest({
  network: 'mainnet',
  transactionId: '9'.repeat(64),
  index: 0,
  amountSompi: 300000000,
  redeemHex: REDEEM_2OF3,
  destination: DEST,
  feeSompi: 2000,
  lockTime: 0,
  sequence: 0,
});

const baseProps = {
  required: 2,
  total: 3,
  members: [PK1, PK2, PK3],
  signedXonlys: [PK1],
  sighashHex: request.sighash_hex,
  lockTime: 0,
  sequence: 0,
  destination: DEST,
  feeSompi: 2000,
  cosigText: '',
  context: 'session',
  busy: false,
  errors: [],
};

const render = (props = {}) =>
  renderToStaticMarkup(React.createElement(MultisigCosignPanel, { ...baseProps, ...props, onCosigText: () => {}, onSubmit: () => {} }));

describe('the portable signing request section (I8)', () => {
  it('renders the container JSON verbatim when the parent supplies it', () => {
    const html = render({ signingRequestJson: encodeSigningRequest(request) });
    expect(html).toContain('covex_signing_request');
    expect(html).toContain(request.content_hash);
  });

  it('instructs: send it to each co-signer; they verify in their own browser, no blind signing', () => {
    const html = render({ signingRequestJson: encodeSigningRequest(request) });
    expect(html).toMatch(/send (this )?to (each|every|your) co-signer/i);
    expect(html).toMatch(/their own browser|independently verif/i);
    expect(html).toMatch(/blind[- ]sign/i);
    expect(html).toMatch(/signed response/i);
  });

  it('without the prop the section does not exist (I2 surface unchanged)', () => {
    const html = render();
    expect(html).not.toContain('covex_signing_request');
  });
});

describe('the paste area accepts signed responses too', () => {
  it('says signed-response JSON lines are accepted alongside plain xonly:sig lines', () => {
    const html = render({ signingRequestJson: encodeSigningRequest(request) });
    expect(html).toMatch(/signed-response JSON/i);
    expect(html).toMatch(/member_xonly.*signature|xonly.*signature/i);
  });
});
