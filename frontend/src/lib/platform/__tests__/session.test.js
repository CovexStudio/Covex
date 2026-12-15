import { describe, it, expect } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { memoryStore, sessionKey, projectKeys, isProjectCoin, sessionSignatures, forgetKey } from '../session.js';
import { cleanPlan, chooseFunding, walletRequest, broadcastBody } from '../txSign.js';
import { p2shSpkHex, hexToBytes } from '../codec.js';
import { previewSignPskt } from '../../../wallet/ext/signPskt.js';

const ME = 'ab'.repeat(32);
const TX = '11'.repeat(32);
const project = { id: 'p1', compiled: { G: { code_prefix_hex: '51', code_suffix_hex: '75', state_len: 1 } } };
const REDEEM = '510075'; // prefix 51, state 00, suffix 75

function input(signer, redeem = REDEEM) {
  return { previous_outpoint: { transaction_id: TX, index: 0 }, redeem_hex: redeem, signature_script_hex: '0041' + '00'.repeat(65), value_sompi: '100000000', compute_budget: 50, covenant_id: '22'.repeat(32), sig_slots: [{ param: 'mover', witness_offset: 2, signer }] };
}

describe('session keys', () => {
  it('makes one key per project and label, kept until forgotten', async () => {
    const st = memoryStore();
    expect(await sessionKey(st, 'p1', 'move')).toBeNull();
    const a = await sessionKey(st, 'p1', 'move', { create: true });
    const b = await sessionKey(st, 'p1', 'move', { create: true });
    expect(a.fresh).toBe(true);
    expect(b.xonly).toBe(a.xonly);
    expect([...(await projectKeys(st, 'p1')).keys()]).toEqual([a.xonly]);
    expect((await projectKeys(st, 'p2')).size).toBe(0);
    await forgetKey(st, 'p1', 'move');
    expect(await sessionKey(st, 'p1', 'move')).toBeNull();
    await expect(sessionKey(st, 'p1', 'Bad Label', { create: true })).rejects.toThrow(/label/);
  });
  it('recognises coins of the project by code', () => {
    expect(isProjectCoin(project, REDEEM)).toBe(true);
    expect(isProjectCoin(project, '520075')).toBe(false);
    expect(isProjectCoin(project, '51000075')).toBe(false);
  });
  it('signs a session only step without the wallet, and the signature verifies', async () => {
    const st = memoryStore();
    const k = await sessionKey(st, 'p1', 'move', { create: true });
    const spk = p2shSpkHex(hexToBytes(REDEEM));
    const plan = cleanPlan({ inputs: [input(k.xonly)], outputs: [{ script_public_key_hex: spk, value_sompi: '80000000', covenant: { authorizing_input: 0, covenant_id: '22'.repeat(32) } }] }, ME, { sessionKeys: new Set([k.xonly]) });
    expect(plan.inputs[0].sig_slots[0].by).toBe('session');
    const req = walletRequest(plan, chooseFunding(plan, []), ME);
    expect(req.needsWallet).toBe(false);
    const sigs = await sessionSignatures(st, project, plan, req);
    const sig = sigs[k.xonly].get(0);
    const { digests } = previewSignPskt({ txJsonString: req.txJsonString, options: { signInputs: [{ index: 0, sighashType: 1 }] } });
    expect(schnorr.verify(sig, digests[0].sighashHex, k.xonly)).toBe(true);
    const body = broadcastBody(plan, req, null, { sessionSigs: sigs });
    expect(body.transaction.inputs[0].signatureScript).toBe(`0041${sig}01`);
  });
  it('refuses to sign a coin that is not the project s', async () => {
    const st = memoryStore();
    const k = await sessionKey(st, 'p1', 'move', { create: true });
    const plan = cleanPlan({ inputs: [input(k.xonly, '520075')], outputs: [{ script_public_key_hex: '51', value_sompi: '1' }] }, ME, { sessionKeys: new Set([k.xonly]) });
    const req = walletRequest(plan, chooseFunding(plan, []), ME);
    await expect(sessionSignatures(st, project, plan, req)).rejects.toThrow(/not a coin of this project/);
  });
  it('still refuses keys that are neither the wallet nor a session key', () => {
    expect(() => cleanPlan({ inputs: [input('cd'.repeat(32))], outputs: [{ script_public_key_hex: '51', value_sompi: '1' }] }, ME, { sessionKeys: new Set() })).toThrow(/another key/);
  });
});

import { sessionSecret, revealSecret, commitments } from '../session.js';
describe('commit and reveal secrets', () => {
  it('commits first and reveals the matching preimage later', async () => {
    const st = memoryStore();
    expect(await sessionSecret(st, 'p1', 'draw')).toBeNull();
    const c = await sessionSecret(st, 'p1', 'draw', { create: true });
    expect(c.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(c.secret).toBeUndefined();
    const again = await sessionSecret(st, 'p1', 'draw', { create: true });
    expect(again.sha256).toBe(c.sha256);
    const r = await revealSecret(st, 'p1', 'draw');
    expect(commitments(r.secret)).toEqual({ sha256: c.sha256, blake2b: c.blake2b });
    await expect(revealSecret(st, 'p2', 'draw')).rejects.toThrow(/does not hold/);
    expect((await projectKeys(st, 'p1')).size).toBe(0);
  });
});
