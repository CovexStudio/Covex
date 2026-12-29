import { recoveryLockFixture } from './recoveryLockFixture.js';
// Recover.multisigI2.test.jsx - SSR gate for multi-party plan I2 on the RECOVERY
// (fully offline, no-Covex) redeem path.
//
// Before I2 the in-browser ClaimFlow structurally EXCLUDED multisig: it bound the
// key via assertSignerForBranch (which has no multisig entry), never passed the
// m-of-n `total` to buildUnsignedSpend (sigOpCount would throw), and called
// buildSatisfier without multisigSigs (which throws). This file pins the I2 truth:
//
// - a multisig recovery kit renders a working collection surface: the m-of-n
//     quorum read from the ON-CHAIN redeem script, a co-signature paste area, and
//     the EXACT sighash every member must sign - computed locally by the extracted
//     spendSighash module from the UTXO + destination + fee shown on the page;
//   - the honest capability copy (extensions cannot sign covenant spends; raw key /
//     offline tool only) is present on this surface too;
//   - non-multisig kits are untouched (singlesig renders no co-sign surface).
//
// Rendered with react-dom/server (repo convention - no jsdom).

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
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

const { ClaimFlow } = await import('../Recover.jsx');
const { calcSpendSighashHex } = await import('../../lib/redeemer/spendSighash');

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

describe('multisig recovery kit: the I2 collection surface', () => {
  it('reads the true quorum from the on-chain redeem script (2 of 3)', () => {
    const html = renderClaim(multisigKit);
    expect(html).toMatch(/2 of\s*(the)?\s*3/i);
  });

  it('displays the EXACT local sighash co-signers must sign (extracted hashing, 2000-sompi fee)', () => {
    const expected = calcSpendSighashHex({
      transactionId: UTXO.txid,
      index: UTXO.index,
      amountSompi: UTXO.amountSompi,
      redeemHex: REDEEM_2OF3,
      destAddr: WALLET_ADDR,
      outputValueSompi: BigInt(UTXO.amountSompi) - 2000n,
      lockTime: 0,
      sequence: 0,
      sigOpCount: 3,
    });
    const html = renderClaim(multisigKit);
    expect(html).toContain(expected);
  });

  it('renders the co-signature paste area and the member seat list', () => {
    const html = renderClaim(multisigKit);
    expect(html).toMatch(/<textarea/i);
    expect(html).toContain(PK1.slice(0, 12));
    expect(html).toContain(PK2.slice(0, 12));
    expect(html).toContain(PK3.slice(0, 12));
  });

  it('keeps the honest capability copy on the offline surface', () => {
    const html = renderClaim(multisigKit);
    expect(html).toMatch(/no browser wallet extension can sign a covenant spend/i);
    expect(html).toMatch(/never (their|your|a) private key/i);
  });

  it('a malformed multisig redeem fails closed with a plain message, not a broken form', () => {
    const html = renderClaim({ ...multisigKit, redeem_script_hex: '20' + PK1 + 'ac' });
    expect(html).toMatch(/could not (be )?(read|parsed?)|not a supported multisig/i);
  });
});

describe('non-multisig kits are untouched', () => {
  it('a singlesig kit renders no co-signature surface', () => {
    const html = renderClaim({
      ...multisigKit,
      redeem_kind: 'singlesig',
      redeem_script_hex: '20' + PK1 + 'ac',
    });
    expect(html).not.toMatch(/co-?sign/i);
    expect(html).toMatch(/Claim in your browser/);
  });
});
