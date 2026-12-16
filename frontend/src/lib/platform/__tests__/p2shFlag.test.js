// Audit W-05 (Studio side): Covex pages mark every covenant (script hash) coin with p2sh: true,
// so Covex Wallet insists that the locking script it signs over is the 35 byte p2sh lock.
// Throwaway keys only; nothing is sent.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { hexToBytes, p2shSpkHex, p2pkSpkHex } from '../codec.js';
import { cleanPlan, chooseFunding, walletRequest } from '../txSign.js';
import { buildPartial, readPartial, requestFor } from '../partialSpend.js';
import { signPsktWithKey, previewSignPskt } from '../../../wallet/ext/signPskt.js';

const KEY = sha256(new TextEncoder().encode('covex p2sh flag test key'));
const ME = Buffer.from(schnorr.getPublicKey(KEY)).toString('hex');
const TX = '11'.repeat(32);
function covInput(extra = {}) {
  const sig = '00' + '41' + '00'.repeat(65);
  return { previous_outpoint: { transaction_id: TX, index: 0 }, redeem_hex: '5175', signature_script_hex: sig, value_sompi: '100000000', compute_budget: 100, covenant_id: '22'.repeat(32), sig_slots: [{ param: 'sig', witness_offset: 2, signer: ME }], ...extra };
}
const coins = [{ txid: '33'.repeat(32), index: 1, amount: 500000000n, daa: '9' }];
const planWithFunding = () => cleanPlan({ entry: 'step', inputs: [covInput()], outputs: [{ script_public_key_hex: p2pkSpkHex(ME), value_sompi: '300000000' }] }, ME);

describe('audit W-05: Covex marks script hash coins', () => {
  it('marks the covenant coin p2sh and leaves the wallet funding coin plain', () => {
    const plan = planWithFunding();
    const f = chooseFunding(plan, coins);
    expect(f.coins.length).toBe(1);
    const req = walletRequest(plan, f, ME);
    expect(req.options.signInputs).toEqual([{ index: 0, sighashType: 1, p2sh: true }, { index: 1, sighashType: 1 }]);
    const tx = JSON.parse(req.txJsonString);
    expect(tx.inputs[0].utxo.scriptPublicKey).toBe('0000' + p2shSpkHex(hexToBytes('5175')));
  });

  it('Covex Wallet signs the marked request, because the lock is the real p2sh lock', () => {
    const plan = planWithFunding();
    const req = walletRequest(plan, chooseFunding(plan, coins), ME);
    const out = signPsktWithKey({ txJsonString: req.txJsonString, options: req.options, privateKey: KEY });
    expect(out.signatures.map((s) => Number(s.index)).sort()).toEqual([0, 1]);
  });

  it('Covex Wallet refuses the marked coin when the request names the redeem script as its lock', () => {
    const plan = planWithFunding();
    const req = walletRequest(plan, chooseFunding(plan, coins), ME);
    const tx = JSON.parse(req.txJsonString);
    tx.inputs[0].utxo.scriptPublicKey = '0000' + '5175';
    expect(() => previewSignPskt({ txJsonString: JSON.stringify(tx), options: req.options })).toThrow(/35 byte script hash lock/);
  });

  it('a co-signed spend marks only the covenant coins', () => {
    const plan = cleanPlan({ entry: 'step', inputs: [covInput()], outputs: [{ script_public_key_hex: p2pkSpkHex(ME), value_sompi: '90000000' }] }, ME, { cosign: true });
    const funding = { coins: [], change: 0n, fee: 0n, fromWallet: 0n };
    const request = walletRequest(plan, funding, ME, { project: 'Test' });
    const r = readPartial(buildPartial({ plan, request, funding, madeBy: ME, project: { id: 'p1', name: 'Test' }, note: 'n', now: 1 }));
    const req = requestFor(r, ME);
    expect(req.options.signInputs).toEqual([{ index: 0, sighashType: 1, p2sh: true }]);
  });

  it('the Covex page passes the mark to Covex Wallet only, never to another wallet', () => {
    const src = readFileSync(new URL('../../../components/WalletContext.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/const p2sh = entry\.p2sh === true && provider\.isCovex === true;/);
    expect(src).toMatch(/\.\.\.\(p2sh \? \{ p2sh: true \} : \{\}\)/);
  });
});
