import { describe, it, expect } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { walletRequestFromPlan, broadcastBodyFromSigned } from '../v1PlanSigning.js';
import { expectedP2shScriptHex, hexToBytes } from '../covenantRedeemer.js';
import { previewSignPskt, signPsktWithKey } from '../../../wallet/ext/signPskt.js';
import { reviewSignRequest } from '../../../../../wallet/web/requestReview.js';

// Public BIP340 test vector #1 secret key (not a wallet key).
const KEY = hexToBytes('b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef');
const ME = 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659';
const CID = '7c'.repeat(32);
const REDEEM = `20${'ab'.repeat(32)}7551`;
const NEXT = `20${'ac'.repeat(32)}7551`;
// Witness: 0x41 + 65 empty bytes, then a 4 byte dispatch tag; signature script = witness + push(redeem).
const WITNESS = `41${'00'.repeat(65)}04deadbeef`;
const SIG_SCRIPT = `${WITNESS}${(REDEEM.length / 2).toString(16).padStart(2, '0')}${REDEEM}`;

function plan(over = {}) {
  return {
    success: true, signed: false, submit: false, broadcast: false, kind: 'tic_match', entry: 'join', tx_version: 1, fee_bps: 200,
    inputs: [{ previous_outpoint: { transaction_id: '9a'.repeat(32), index: 0 }, value_sompi: 100000000, redeem_hex: REDEEM,
      witness_hex: WITNESS, signature_script_hex: SIG_SCRIPT, sig_slots: [{ param: 's', kind: 'schnorr_sighash_all', witness_offset: 1, signer: ME }] }],
    outputs: [{ value_sompi: 99000000, script_public_key_hex: expectedP2shScriptHex(hexToBytes(NEXT)), redeem_hex: NEXT, covenant: { authorizing_input: 0, covenant_id: CID } }],
    ...over,
  };
}

describe('v1PlanSigning: backend plan -> Covex Wallet -> /covenant/broadcast body', () => {
  it('builds a version 1 signPskt request the wallet can read, with the covenant binding and budget', () => {
    const req = walletRequestFromPlan(plan(), { computeBudget: 50, coinCovenantId: CID, game: 'Tic tac toe' });
    const tx = JSON.parse(req.txJsonString);
    expect(tx.version).toBe(1);
    expect(tx.inputs[0]).toMatchObject({ sigOpCount: 0, computeBudget: 50, utxo: { amount: '100000000', scriptPublicKey: `0000${expectedP2shScriptHex(hexToBytes(REDEEM))}`, covenantId: CID } });
    expect(tx.outputs[0].covenant).toEqual({ authorizingInput: 0, covenantId: CID });
    expect(req.options.signInputs).toEqual([{ index: 0, sighashType: 1, p2sh: true }]);
    expect(req.options.covexReview).toMatchObject({ entry: 'join', game: 'Tic tac toe', feeBps: 200, covenantId: CID });
    const { summary } = previewSignPskt(req);
    expect(summary.version).toBe(1);
    expect(summary.feeSompi).toBe('1000000');
  });

  it('the review screen shows the covenant, game value, fee and outputs for that request', () => {
    const req = walletRequestFromPlan(plan(), { computeBudget: 50, coinCovenantId: CID, game: 'Tic tac toe' });
    const r = reviewSignRequest({ ...req, walletAddresses: [], walletXonly: ME });
    expect(r.version).toBe(1);
    expect(r.versionLabel).toMatch(/Version 1/);
    expect(r.game).toBe('Tic tac toe');
    expect(r.covenantIds).toEqual([CID]);
    expect(r.gameValueSompi).toBe('99000000');
    expect(r.covenantFee).toEqual({ bps: 200, percent: '2%', ofGameValueSompi: '1980000' });
    expect(r.outputs[0]).toMatchObject({ role: 'continues', createsCovenant: false, authorizingInput: 0 });
    expect(r.totals.feeSompi).toBe('1000000');
    expect(r.warnings).toEqual([]);
  });

  it('fills the signature slot with sig||01 and the signature verifies over the wallet v1 digest', () => {
    const req = walletRequestFromPlan(plan(), { computeBudget: 50, coinCovenantId: CID });
    const signed = signPsktWithKey({ ...req, privateKey: KEY });
    const body = broadcastBodyFromSigned(plan(), signed, { walletXonlyHex: ME, txJsonString: req.txJsonString, checkOnly: true });
    expect(body.check_only).toBe(true);
    const inp = body.transaction.inputs[0];
    expect(inp).toMatchObject({ sigOpCount: 0, computeBudget: 50, previousOutpoint: { transactionId: '9a'.repeat(32), index: 0 } });
    const sig = inp.signatureScript.slice(2, 130);
    expect(inp.signatureScript.slice(130, 132)).toBe('01');
    expect(inp.signatureScript.slice(132)).toBe(SIG_SCRIPT.slice(132));
    const { digests } = previewSignPskt(req);
    expect(schnorr.verify(sig, digests[0].sighashHex, ME)).toBe(true);
    expect(body.transaction.outputs[0]).toMatchObject({ amount: '99000000', scriptPublicKey: { version: 0 }, covenant: { authorizingInput: 0, covenantId: CID } });
    // The same body read from the signed JSON (partialSigs) gives the same script.
    const viaJson = broadcastBodyFromSigned(plan(), signed.signedJson, { walletXonlyHex: ME, txJsonString: req.txJsonString });
    expect(viaJson.transaction.inputs[0].signatureScript).toBe(inp.signatureScript);
  });

  it('refuses what it cannot prove', () => {
    expect(() => walletRequestFromPlan(plan())).toThrow(/compute budget/);
    expect(() => walletRequestFromPlan(plan({ tx_version: 0 }), { computeBudget: 1 })).toThrow(/version 1/);
    expect(() => walletRequestFromPlan(plan({ signed: true }), { computeBudget: 1 })).toThrow(/already signed/);
    const bad = plan();
    bad.outputs[0].redeem_hex = REDEEM;
    expect(() => walletRequestFromPlan(bad, { computeBudget: 1 })).toThrow(/does not lock to the redeem/);
    const far = plan();
    far.outputs[0].covenant.authorizing_input = 3;
    expect(() => walletRequestFromPlan(far, { computeBudget: 1 })).toThrow(/authorizing input/);
    const req = walletRequestFromPlan(plan(), { computeBudget: 50 });
    const signed = signPsktWithKey({ ...req, privateKey: KEY });
    expect(() => broadcastBodyFromSigned(plan(), signed, { walletXonlyHex: '11'.repeat(32), txJsonString: req.txJsonString })).toThrow(/another key/);
    const used = plan();
    used.inputs[0].signature_script_hex = `41${'01'.repeat(65)}${SIG_SCRIPT.slice(132)}`;
    expect(() => broadcastBodyFromSigned(used, signed, { walletXonlyHex: ME, txJsonString: req.txJsonString })).toThrow(/not empty/);
  });

  it('a new covenant (genesis) is labelled as created when the spent coins carry no such id', () => {
    const genesis = plan({ entry: 'create' });
    const req = walletRequestFromPlan(genesis, { computeBudget: 50, coinCovenantId: '11'.repeat(32) });
    const r = reviewSignRequest({ ...req, walletAddresses: [], walletXonly: ME });
    expect(r.outputs[0].createsCovenant).toBe(true);
    expect(r.outputs[0].title).toBe('Creates a covenant coin');
    expect(r.createsCovenant).toBe(true);
  });
});

it('refuses pending version 1 contexts, sentinel DAA, reorgs and duplicate outpoints', () => {
  const request = extra => walletRequestFromPlan(plan(), {computeBudget:50, ...extra});
  expect(() => request({coinPending:true})).toThrow('index');
  expect(() => request({coinDaaScore:'18446744073709551615'})).toThrow('index');
  const moved = plan();
  moved.inputs[0].reorged = true;
  expect(() => walletRequestFromPlan(moved,{computeBudget:50})).toThrow('index');
  const duplicate = plan();
  duplicate.inputs.push(duplicate.inputs[0]);
  expect(() => walletRequestFromPlan(duplicate,{computeBudget:50})).toThrow('same coin');
});
