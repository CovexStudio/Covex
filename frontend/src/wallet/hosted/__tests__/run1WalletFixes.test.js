import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { reviewSignRequest } from '../../../../../wallet/web/requestReview.js';
import { encodeKaspaAddress, ADDRESS_VERSION } from '../../../lib/multiparty/kaspaAddress.js';
import { previewAddress } from '../../ext/vaultRoster.js';

const XONLY = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const COV = 'ab'.repeat(32);
const bytes = (hex) => Uint8Array.from(hex.match(/../g), (b) => parseInt(b, 16));
const ME = encodeKaspaAddress(bytes(XONLY), { version: ADDRESS_VERSION.PUBKEY });

const readRepo = (rel) => fs.readFileSync(path.resolve(process.cwd(), '..', rel), 'utf8');

describe('Run 1 wallet and Build fixes + cc95 finding 9', () => {
  it('leads with net leaving and labels source coin and change on funded deploys', () => {
    const tx = {
      version: 1, lockTime: '0', gas: '0', payload: '', subnetworkId: '00'.repeat(20),
      inputs: [{ previousOutpoint: { transactionId: 'cd'.repeat(32), index: 0 }, sequence: '0', sigOpCount: 1, utxo: { amount: '107500000', scriptPublicKey: '000020' + XONLY + 'ac' } }],
      outputs: [
        { value: '100000000', scriptPublicKey: '0000aa20' + COV + '87' },
        { value: '7125000', scriptPublicKey: '000020' + XONLY + 'ac' },
      ],
    };
    const r = reviewSignRequest({
      txJsonString: JSON.stringify(tx),
      options: { signInputs: [{ index: 0, sighashType: 1 }], covexReview: { game: 'Wallet proof' } },
      walletAddresses: [ME],
      walletXonly: XONLY,
    });
    expect(r.plainLines[0]).toBe('Net leaving this wallet: 1.00375 KAS (uses 1.075 KAS from this wallet as the source and returns 0.07125 KAS change).');
    expect(r.plainLines.join('\n')).toContain('Uses 1.075 KAS from this wallet (a coin) as the input coin.');
    expect(r.plainLines.join('\n')).toContain('Returns 0.07125 KAS change to this wallet.');
  });

  it('never labels covenant requests as Game in wallet/web/connect.js', () => {
    const connectSrc = readRepo('wallet/web/connect.js');
    expect(connectSrc).not.toContain("reviewFact(what, 'Game',");
    expect(connectSrc).toContain("reviewFact(what, 'Covenant', review.game)");
    expect(connectSrc).not.toContain('Game value (stays in the covenant)');
    expect(connectSrc).toContain('Covenant value (stays locked)');
  });

  it('points to the Settings tab (not Tools tab) for switching saved wallets', () => {
    for (const rel of ['frontend/src/components/ConnectedAccount.jsx', 'frontend/src/pages/StudioManage.jsx']) {
      const src = readRepo(rel);
      expect(src).not.toContain('Tools tab');
      expect(src).toContain('Pick one under Wallets in its Settings tab');
    }
  });

  it('formats saved wallet addresses with 14 + ellipsis + 10 (cc95 finding 9)', () => {
    const addr = 'kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rzswaygcmk4';
    expect(previewAddress(addr)).toBe('kaspa:qzndvzfd\u2026zswaygcmk4');
    expect(previewAddress(addr)).not.toContain('...');
  });
});
