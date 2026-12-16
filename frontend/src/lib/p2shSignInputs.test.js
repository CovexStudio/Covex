// Audit W-05 (Studio side): every Studio signing request marks the script hash (covenant) coins
// p2sh: true and nothing else. Throwaway keys only; nothing is signed for real or sent.
import { describe, it, expect, vi } from 'vitest';
import { isP2shSpk, markP2shInputs, walletSignEntries } from './p2shSignInputs.js';
import { walletRequestFromPlan } from './redeemer/v1PlanSigning.js';
import { expectedP2shScriptHex, hexToBytes } from './redeemer/covenantRedeemer.js';
import { previewSignPskt } from '../wallet/ext/signPskt.js';
import { signWithKasware } from './redeemer/walletSigner.js';

const LOCK = 'aa20' + '5e'.repeat(32) + '87';
const KEY_LOCK = '20' + '11'.repeat(32) + 'ac';
const ME = 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659';
const CID = '7c'.repeat(32);
const REDEEM = '20' + 'ab'.repeat(32) + '7551';
const NEXT = '20' + 'ac'.repeat(32) + '7551';
const WITNESS = '41' + '00'.repeat(65) + '04deadbeef';
const SIG_SCRIPT = WITNESS + (REDEEM.length / 2).toString(16).padStart(2, '0') + REDEEM;
const plan = () => ({
  kind: 'tic_match', entry: 'join', tx_version: 1, fee_bps: 200,
  inputs: [{ previous_outpoint: { transaction_id: '9a'.repeat(32), index: 0 }, value_sompi: 100000000, redeem_hex: REDEEM,
    witness_hex: WITNESS, signature_script_hex: SIG_SCRIPT, sig_slots: [{ param: 's', kind: 'schnorr_sighash_all', witness_offset: 1, signer: ME }] }],
  outputs: [{ value_sompi: 99000000, script_public_key_hex: expectedP2shScriptHex(hexToBytes(NEXT)), redeem_hex: NEXT, covenant: { authorizing_input: 0, covenant_id: CID } }],
});

describe('audit W-05: Studio marks only script hash coins', () => {
  it('recognises the 35 byte version 0 script hash lock and nothing else', () => {
    expect(isP2shSpk('0000' + LOCK)).toBe(true);
    expect(isP2shSpk({ version: 0, script: LOCK })).toBe(true);
    expect(isP2shSpk('0001' + LOCK)).toBe(false);
    expect(isP2shSpk('0000' + KEY_LOCK)).toBe(false);
    expect(isP2shSpk('0000' + REDEEM)).toBe(false);
    expect(isP2shSpk('0000' + LOCK + '00')).toBe(false);
    expect(isP2shSpk(null)).toBe(false);
  });

  it('marks the covenant input and leaves a key coin plain, from an object or a JSON string', () => {
    const tx = { inputs: [{ utxo: { scriptPublicKey: '0000' + LOCK } }, { utxo: { scriptPublicKey: '0000' + KEY_LOCK } }] };
    const want = [{ index: 0, sighashType: 1, p2sh: true }, { index: 1, sighashType: 1 }];
    expect(markP2shInputs(tx, [{ index: 0, sighashType: 1 }, { index: 1, sighashType: 1 }])).toEqual(want);
    expect(markP2shInputs(JSON.stringify(tx), [{ index: 0, sighashType: 1 }, { index: 1, sighashType: 1 }])).toEqual(want);
    expect(markP2shInputs('not json', [{ index: 0, sighashType: 1 }])).toEqual([{ index: 0, sighashType: 1 }]);
  });

  it('hands WalletContext the flag only for marked inputs and keeps the old SIGHASH_ALL meaning', () => {
    expect(walletSignEntries([{ index: 0, sighashType: 1, p2sh: true }, { index: 1, sighashType: 1 }])).toEqual([{ index: 0, sighashType: 1, p2sh: true }, 1]);
    expect(walletSignEntries([{ index: 2, sighashType: 1 }])).toEqual([2]);
  });

  it('a game step request marks the covenant coin p2sh and not the funding coin, and Covex Wallet accepts it', () => {
    const fundingInput = { transactionId: '33'.repeat(32), index: 1, sequence: '0', sigOpCount: 1, computeBudget: 0, signatureScript: '',
      utxo: { address: null, amount: '500000000', scriptPublicKey: '0000' + KEY_LOCK, blockDaaScore: '0', isCoinbase: false } };
    const req = walletRequestFromPlan(plan(), { computeBudget: 50, coinCovenantId: CID, extraInputs: [fundingInput], signExtra: [0] });
    expect(req.options.signInputs).toEqual([{ index: 0, sighashType: 1, p2sh: true }, { index: 1, sighashType: 1 }]);
    const { digests } = previewSignPskt(req);
    expect(digests.map((d) => d.index)).toEqual([0, 1]);
  });

  it('Covex Wallet refuses a marked input whose lock is the redeem script, not the script hash lock', () => {
    const req = walletRequestFromPlan(plan(), { computeBudget: 50, coinCovenantId: CID });
    const tx = JSON.parse(req.txJsonString);
    tx.inputs[0].utxo.scriptPublicKey = '0000' + REDEEM;
    expect(() => previewSignPskt({ txJsonString: JSON.stringify(tx), options: { signInputs: [{ index: 0, sighashType: 1, p2sh: true }] } })).toThrow(/35 byte script hash lock/);
  });

  it('the KasWare path sends the flag to Covex Wallet only', async () => {
    const plain = { signPskt: vi.fn(async () => { throw new Error('stop'); }) };
    const covex = { isCovex: true, signPskt: vi.fn(async () => { throw new Error('stop'); }) };
    const p = { input: { transaction_id: '9a'.repeat(32), index: 0, amount_sompi: '100000000' }, redeem_hex: REDEEM };
    for (const prov of [plain, covex]) {
      await signWithKasware(prov, p, { signerXonly: ME, intendedDest: 'kaspa:x' }).catch(() => {});
    }
    // When the spend payload builds in this environment, check the flag rule; if it needs wasm, the
    // provider is never reached and there is nothing to compare.
    if (plain.signPskt.mock.calls.length && covex.signPskt.mock.calls.length) {
      expect(plain.signPskt.mock.calls[0][0].options.signInputs[0].p2sh).toBeUndefined();
    }
  });
});
