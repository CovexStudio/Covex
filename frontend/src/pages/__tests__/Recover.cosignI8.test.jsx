import { recoveryLockFixture } from './recoveryLockFixture.js';
// Recover.cosignI8.test.jsx - SSR gate for multi-party plan I8 on the Recover page:
//
// 1. The co-signer surface is reachable without any recovery kit: the Recover
//      landing state renders the "Co-sign a spend request" panel, so a remote
//      co-signer who was handed a signing-request container has a place to paste
//      it, verify it, and sign - fully in-browser, no Covex record needed.
//   2. The COORDINATOR side of the same page (ClaimFlow, multisig kit) now
//      surfaces the portable signing request generated from the exact spend
//      parameters shown on the page - byte-bound to the same locally computed
//      sighash the I2 panel already displays.
//   3. Non-multisig kits are untouched (no signing-request JSON is generated).
//
// Rendered with react-dom/server (repo convention - no jsdom).

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { schnorr } from '@noble/curves/secp256k1';

const WALLET_ADDR = 'kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva';

vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({
    address: WALLET_ADDR,
    isDevMode: true,
    devMode: { privateKeyHex: 'b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef' },
  }),
}));

const { default: Recover, ClaimFlow } = await import('../Recover.jsx');
const { buildSigningRequest } = await import('../../lib/multiparty/signingRequest');

const hex = (b) => Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');
const PK1 = hex(schnorr.getPublicKey('11'.repeat(32)));
const PK2 = hex(schnorr.getPublicKey('22'.repeat(32)));
const PK3 = hex(schnorr.getPublicKey('33'.repeat(32)));
const REDEEM_2OF3 = '52' + [PK1, PK2, PK3].map((p) => '20' + p).join('') + '53ae';

const lock = recoveryLockFixture(REDEEM_2OF3);
const UTXO = { txid: '9'.repeat(64), index: 0, amountSompi: 300000000, scriptHex:lock.scriptHex };

const multisigKit = {
  tx_id: '9'.repeat(64),
  network: 'mainnet',
  address: lock.address,
  redeem_kind: 'multisig:3',
  redeem_script_hex: REDEEM_2OF3,
};

const renderClaim = (kit, utxos = [UTXO]) =>
  renderToStaticMarkup(React.createElement(ClaimFlow, { kit, utxos }));

describe('the Recover landing state carries the co-signer surface (no kit needed)', () => {
  it('renders the Co-sign a spend request panel alongside lookup and kit paste', () => {
    const html = renderToStaticMarkup(<MemoryRouter initialEntries={['/recover']}><Recover /></MemoryRouter>);
    expect(html).toMatch(/co-sign a (multisig )?spend request/i);
    expect(html).toMatch(/blind[- ]sign/i);
  });
});

describe('coordinator side: ClaimFlow generates the portable signing request', () => {
  it('a multisig kit surfaces the container JSON, bound to the on-page parameters', () => {
    // The exact container the page must generate: same UTXO, destination (the
    // connected wallet), 2000-sompi fee, quorum from the redeem script.
    const expected = buildSigningRequest({
      network: 'mainnet',
      transactionId: UTXO.txid,
      index: UTXO.index,
      amountSompi: UTXO.amountSompi,
      redeemHex: REDEEM_2OF3,
      destination: WALLET_ADDR,
      feeSompi: 2000,
      lockTime: 0,
      sequence: 0,
    });
    const html = renderClaim(multisigKit);
    expect(html).toContain('covex_signing_request');
    // The content hash binds every field; its presence pins the whole container.
    expect(html).toContain(expected.content_hash);
    expect(html).toContain(expected.sighash_hex);
  });

  it('tells the coordinator what to do with it (send to co-signers, collect responses)', () => {
    const html = renderClaim(multisigKit);
    expect(html).toMatch(/send (this )?to (each|every|your) co-signer/i);
    expect(html).toMatch(/signed response/i);
  });

  it('a singlesig kit generates no signing-request container', () => {
    const html = renderClaim({
      ...multisigKit,
      redeem_kind: 'singlesig',
      redeem_script_hex: '20' + PK1 + 'ac',
    });
    expect(html).not.toContain('covex_signing_request');
  });
});
