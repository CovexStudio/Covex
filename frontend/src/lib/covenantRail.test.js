import { describe, expect, it } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from './redeemer/covenantRedeemer.js';
import {
  applyWalletSignature,
  assertSiteFee,
  assertSiteSignature,
  buildWitness,
  classifyRail,
  creatorCircuitPinned,
  isCovenantTemplate,
  pickLockCoin,
  planSiteSpend,
  redeemSigOpCount,
  signatureFromWallet,
  signingPlan,
  siteRestTransaction,
  siteSighashHex,
  siteWalletTxJson,
} from './covenantRail.js';

const REDEEM = '51';
const DATA = '11'.repeat(32);

describe('covenant site rail', () => {
  it('keeps a covenant template off the P2SH lock', () => {
    expect(isCovenantTemplate('contract K() {\n  #[covenant(binding = cov)]\n  function transfer() {}\n}')).toBe(true);
    const rail = classifyRail('#[covenant.delegate]\nfunction authorize() {}', {
      script_hex: '00',
      language: 'silverscript',
    });
    expect(rail.program).toBe('template');
    expect(rail.fundable).toBe(false);
    expect(rail.address).toBe('');
    expect(rail.lockScriptHex).toBe('');
    expect(rail.stateScriptHex.startsWith('aa20')).toBe(true);
    expect(rail.stateScriptHex.endsWith('87')).toBe(true);
    expect(rail.stateScriptHex).toHaveLength(70);
    expect(rail.sentence).toContain('does not lock KAS');
    expect(rail.sentence).toContain('not a kaspa address');
    expect(rail.sentence).not.toContain('kaspa:');
  });

  it('pins a creator circuit only when the key is a constructor', () => {
    const pinned = 'contract Groth16Check(byte[] verifyingKey) {\n  entry verify(byte[] proof, byte[32] publicInput) { g16.verify(verifyingKey, proof, publicInput); }\n}';
    const open = 'contract Groth16Check() {\n  entry verify(byte[] verifyingKey, byte[] proof, byte[32] publicInput) { g16.verify(verifyingKey, proof, publicInput); }\n}';
    expect(creatorCircuitPinned(pinned)).toBe(true);
    expect(creatorCircuitPinned(open)).toBe(false);
    const r0Pinned = 'contract R(byte[32] imageId) {\n  entry verify(byte[32] journalHash, byte[] proof) { r0.g16.verify(journalHash, proof, imageId); }\n}';
    const r0Open = 'contract R() {\n  entry verify(byte[32] journalHash, byte[] proof, byte[32] imageId) { r0.g16.verify(journalHash, proof, imageId); }\n}';
    expect(creatorCircuitPinned(r0Pinned)).toBe(true);
    expect(creatorCircuitPinned(r0Open)).toBe(false);
    const rail = classifyRail(open, { script_hex: REDEEM });
    expect(rail.fundable).toBe(false);
    expect(rail.sentence).toContain('different circuit');
    expect(rail.sentence).toContain('does not build that proof');
  });

  it('names the P2SH of an accepted redeem and leaves deploy closed', () => {
    const rail = classifyRail('51', { script_hex: REDEEM, language: 'script' });
    expect(rail.program).toBe('p2sh');
    expect(rail.fundable).toBe(false);
    expect(rail.lockScriptHex.startsWith('aa20')).toBe(true);
    expect(rail.lockScriptHex.endsWith('87')).toBe(true);
    expect(rail.address.startsWith('kaspa:')).toBe(true);
    expect(rail.sentence).toContain('Fund it with Deploy on Kaspa');
    expect(rail.sentence).not.toContain('Deploy stays closed');
    expect(rail.sentence).toContain('send KAS to the address below');
    expect(rail.fundable).toBe(false);
  });

  it('pushes witness data before the redeem and reserves a signature slot', () => {
    const built = buildWitness({
      redeemHex: REDEEM,
      fields: [
        { id: 'secret', kind: 'data', label: 'Secret' },
        { id: 'owner', kind: 'signature', label: 'Owner' },
      ],
      values: { secret: DATA },
    });
    expect(built.signatureScriptHex.startsWith(`20${DATA}`)).toBe(true);
    expect(built.signatureScriptHex.endsWith('0151')).toBe(true);
    expect(built.signatureSlots).toEqual([{ index: 1, start: 34, length: 65 }]);
    const slot = built.signatureScriptHex.slice(34 * 2, (34 + 65) * 2);
    expect(slot.endsWith('01')).toBe(true);
    expect(slot.startsWith('00'.repeat(64))).toBe(true);
  });

  it('pays only the outputs named on the site', () => {
    const plan = planSiteSpend({
      redeemHex: REDEEM,
      fields: [{ id: 'secret', kind: 'data', label: 'Secret' }],
      values: { secret: DATA },
      outputs: [{ label: 'Owner', scriptHex: `20${'ab'.repeat(32)}ac`, amountSompi: '900000' }],
      inputSompi: '1000000',
      feeSompi: '100000',
    });
    expect(plan.outputs).toHaveLength(1);
    expect(plan.outputs[0].valueSompi).toBe(900000n);
    expect(plan.feeSompi).toBe(100000n);
    expect(() => planSiteSpend({
      redeemHex: REDEEM,
      fields: [],
      values: {},
      outputs: [{ scriptHex: '51', amountSompi: '2' }],
      inputSompi: '2',
      feeSompi: '1',
    })).toThrow(/equal the locked coin/);
  });

  it('refuses a spend with no outputs', () => {
    expect(() => planSiteSpend({
      redeemHex: REDEEM,
      fields: [],
      values: {},
      outputs: [],
      inputSompi: '2',
      feeSompi: '1',
    })).toThrow(/Name every output/);
  });

  it('counts signature operations and leaves a template unfundable', () => {
    expect(redeemSigOpCount('51')).toBe(0);
    expect(redeemSigOpCount('ac')).toBe(1);
    expect(redeemSigOpCount('acac')).toBe(2);
    expect(redeemSigOpCount('52ae')).toBe(2);
    expect(redeemSigOpCount('ae')).toBe(20);
    const rail = classifyRail('#[covenant]\nfunction transfer() {}', { script_hex: 'ac' });
    expect(rail.address).toBe('');
    expect(rail.fundable).toBe(false);
  });

  it('puts the wallet signature in the slot and refuses a placeholder', () => {
    const built = buildWitness({
      redeemHex: 'ac',
      fields: [{ id: 'owner', kind: 'signature', label: 'Owner' }],
      values: {},
    });
    expect(() => applyWalletSignature(built.signatureScriptHex, built.signatureSlots, '00'.repeat(64))).toThrow(/did not return a signature/);
    const sig = 'ab'.repeat(64);
    const filled = applyWalletSignature(built.signatureScriptHex, built.signatureSlots, sig);
    expect(filled).toContain(sig);
    expect(filled).not.toContain('00'.repeat(64));
    expect(filled.endsWith('01ac')).toBe(true);
  });

  it('signs the P2SH of this redeem and submits that signature', () => {
    const secret = '11'.repeat(32);
    const pub = bytesToHex(schnorr.getPublicKey(secret));
    const spend = planSiteSpend({
      redeemHex: 'ac',
      fields: [{ id: 'owner', kind: 'signature', label: 'Owner' }],
      values: {},
      outputs: [{ label: 'Owner', scriptHex: `20${pub}ac`, amountSompi: '90000000' }],
      inputSompi: '100000000',
      feeSompi: '10000000',
    });
    const txid = 'ab'.repeat(32);
    const plan = signingPlan({ spend, outpoint: { txid, index: 1 } });
    expect(plan.inputs[0].prevSpkHex.startsWith('aa20')).toBe(true);
    expect(plan.inputs[0].prevSpkHex.endsWith('87')).toBe(true);
    expect(plan.inputs[0].sigOpCount).toBe(1);
    expect(plan.inputs[0].index).toBe(1);
    assertSiteFee(plan);
    const walletTx = JSON.parse(siteWalletTxJson(plan));
    expect(walletTx.inputs[0].signatureScript).toBe('');
    expect(walletTx.inputs[0].utxo.scriptPublicKey.endsWith(plan.inputs[0].prevSpkHex)).toBe(true);
    const signature = bytesToHex(schnorr.sign(siteSighashHex(plan), secret));
    assertSiteSignature(plan, signature, pub);
    const other = bytesToHex(schnorr.sign(siteSighashHex(plan), '22'.repeat(32)));
    expect(() => assertSiteSignature(plan, other, pub)).toThrow(/signed a different transaction/);
    const tampered = {
      ...plan,
      outputs: [{ ...plan.outputs[0], valueSompi: plan.outputs[0].valueSompi - 1n }],
    };
    expect(() => assertSiteSignature(tampered, signature, pub)).toThrow(/signed a different transaction/);
    const signedJson = JSON.stringify({
      inputs: [{ partialSigs: { [pub]: signature } }],
    });
    expect(signatureFromWallet(signedJson, pub)).toBe(signature);
    const rest = siteRestTransaction(plan, signature);
    const script = rest.transaction.inputs[0].signatureScript;
    expect(script).toContain(signature);
    expect(script).not.toContain('00'.repeat(64));
    expect(script.endsWith('01ac')).toBe(true);
    expect(rest.transaction.inputs[0].sigOpCount).toBe(1);
    expect(rest.transaction.outputs[0].scriptPublicKey.scriptPublicKey).toBe(`20${pub}ac`);
  });

  it('submits a public witness without a signature and refuses a fee below the minimum', () => {
    const spend = planSiteSpend({
      redeemHex: '51',
      fields: [{ id: 'note', kind: 'data', label: 'Note' }],
      values: { note: 'aa' },
      outputs: [{ label: 'Anyone', scriptHex: '51', amountSompi: '90000000' }],
      inputSompi: '100000000',
      feeSompi: '10000000',
    });
    const plan = signingPlan({ spend, outpoint: { txid: 'cd'.repeat(32), index: 0 } });
    expect(plan.signatureSlots).toEqual([]);
    expect(plan.inputs[0].sigOpCount).toBe(0);
    const rest = siteRestTransaction(plan, '');
    expect(rest.transaction.inputs[0].signatureScript).toContain('aa');
    expect(rest.transaction.inputs[0].signatureScript.endsWith('0151')).toBe(true);
    expect(() => assertSiteFee({ ...plan, feeSompi: 1n })).toThrow(/at least/);
  });

  it('picks the largest coin whose script is this lock', () => {
    const lock = 'aa20' + 'ab'.repeat(32) + '87';
    const other = 'aa20' + 'cd'.repeat(32) + '87';
    expect(pickLockCoin([
      { txid: '11'.repeat(32), index: 0, amountSompi: '5', scriptHex: lock },
      { txid: '22'.repeat(32), index: 1, amountSompi: '9', scriptHex: other },
      { txid: '33'.repeat(32), index: 2, amountSompi: '0', scriptHex: lock },
      { txid: '44'.repeat(32), index: 3, amountSompi: '7', scriptHex: lock },
    ], lock)).toEqual({ txid: '44'.repeat(32), index: 3, amountSompi: 7n });
    expect(pickLockCoin([
      { txid: '55'.repeat(32), index: 0, amountSompi: '3' },
      { txid: '66'.repeat(32), index: 4, amountSompi: '8' },
    ], lock)).toEqual({ txid: '66'.repeat(32), index: 4, amountSompi: 8n });
  });
});
