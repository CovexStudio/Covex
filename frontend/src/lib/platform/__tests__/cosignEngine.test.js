// Wallet stream G2/G10: co-signed spends, end to end, with throwaway test keys only.
// Each case builds a plan the way a creator site does, passes it between signers as a share
// code, signs every part with the real Covex Wallet signer (signPsktWithKey), and runs the
// finished transaction through the real rusty-kaspa v2.0.1 script engine (cosign-engine, a test
// harness that never talks to a node). Nothing is broadcast. Without the engine binary the
// engine step is skipped and the rest still runs.
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { contractOf, planInput, p2pkLock } from '../covenantKit.js';
import { cleanPlan, walletRequest } from '../txSign.js';
import {
  buildPartial, readPartial, requestFor, addSignatures, finalBody, encodeShare, decodeShare,
  mergePartials, toPortable, shareLink, NO_SIGNATURE,
} from '../partialSpend.js';
import { signPsktWithKey } from '../../../wallet/ext/signPskt.js';
import { signMessageWithKey, verifyMessageSignature, messageDigest } from '../../../wallet/core/signMessage.js';

const FIX = JSON.parse(readFileSync(new URL('./cosign.fixtures.json', import.meta.url)));
const ENGINE = process.env.COVEX_COSIGN_ENGINE || '/root/gb3wallet1210/cosign-engine';
const HAVE_ENGINE = existsSync(ENGINE);
const hex = (b) => Buffer.from(b).toString('hex');
const sk = (n) => sha256(new TextEncoder().encode(`covex test key:${n}`));
const X = (n) => hex(schnorr.getPublicKey(sk(n)));
const C = (n) => hex(secp256k1.getPublicKey(sk(n), true));
const txid = (n) => hex(sha256(new TextEncoder().encode(`coin ${n}`)));

function engineRun(body, u) {
  const tx = body.transaction;
  const j = {
    version: tx.version,
    inputs: tx.inputs.map((inp, i) => {
      const src = u.tx.inputs[i];
      return {
        txid: inp.previousOutpoint.transactionId, index: inp.previousOutpoint.index, sequence: inp.sequence,
        compute_budget: inp.computeBudget, signature_script_hex: inp.signatureScript,
        utxo: { amount: src.utxo.amount, spk_version: 0, spk_hex: src.utxo.scriptPublicKey.slice(4), daa: src.utxo.blockDaaScore, ...(src.utxo.covenantId ? { covenant_id: src.utxo.covenantId } : {}) },
      };
    }),
    outputs: tx.outputs.map((o) => ({ value: o.amount, spk_version: 0, spk_hex: o.scriptPublicKey.scriptPublicKey, ...(o.covenant ? { covenant: { authorizing_input: o.covenant.authorizingInput, covenant_id: o.covenant.covenantId } } : {}) })),
    lock_time: tx.lockTime,
    payload_hex: tx.payload || '',
  };
  return JSON.parse(execFileSync(ENGINE, ['exec'], { input: JSON.stringify(j) }).toString());
}

/** A plan for one covenant coin through `entry`, with slots named for `signers` (param -> key). */
function makePlan(name, entry, args, signers, { optional = [], min = null, outputs, sighash = {}, scheme = {}, budget = 60 } = {}) {
  const fx = FIX[name];
  const contract = contractOf(fx, name);
  const coin = { txid: txid(name), index: 0, value: '1000000000', redeem_hex: fx.script_hex, daa_score: '10' };
  const inp = planInput(contract, coin, entry, args, { budget });
  inp.sig_slots = inp.sig_slots.map((s) => ({
    ...s, signer: signers[s.param],
    ...(optional.includes(s.param) ? { optional: true } : {}),
    ...(sighash[s.param] ? { sighash: sighash[s.param] } : {}),
    ...(scheme[s.param] ? { scheme: scheme[s.param] } : {}),
  }));
  if (min) inp.min_signatures = min;
  return { entry, inputs: [inp], outputs: outputs || [{ script_public_key_hex: p2pkLock(X('payee')), value_sompi: '999000000' }] };
}

function start(raw, maker, note = 'Pay out the agreed amount') {
  const plan = cleanPlan(raw, X(maker), { cosign: true });
  const funding = { coins: [], change: 0n, fee: 0n, fromWallet: 0n };
  const request = walletRequest(plan, funding, X(maker), { project: 'Test', note });
  return readPartial(buildPartial({ plan, request, funding, madeBy: X(maker), project: { id: 'p1', name: 'Test' }, note, now: 1 }));
}

/** One person opens the share code, signs their own slots in Covex Wallet, and passes it on. */
async function signAs(code, who) {
  const r = await decodeShare(code);
  const req = requestFor(r, X(who));
  expect(req).not.toBeNull();
  const signed = signPsktWithKey({ txJsonString: req.txJsonString, options: req.options, privateKey: sk(who) });
  const next = addSignatures(r, signed.signatures);
  return { r: next, code: await encodeShare(next) };
}

describe('co-signed spends through the script engine (throwaway keys)', () => {
  it('runs the engine when it is named', () => {
    if (process.env.COVEX_COSIGN_ENGINE) expect(HAVE_ENGINE).toBe(true);
  });
  it('escrow: buyer and seller both sign, passed by share code', async () => {
    const r0 = start(makePlan('Escrow', 'release', {}, { sb: X('buyer'), ss: X('seller') }), 'buyer');
    expect(r0.complete).toBe(false);
    expect(r0.waitingOn).toEqual([X('buyer'), X('seller')]);
    const a = await signAs(await encodeShare(r0), 'buyer');
    expect(a.r.waitingOn).toEqual([X('seller')]);
    expect(shareLink(a.code, 'https://covex.studio')).toMatch(/^https:\/\/covex\.studio\/cosign#cvx[01]\./);
    const b = await signAs(a.code, 'seller');
    expect(b.r.complete).toBe(true);
    const body = finalBody(b.r);
    if (HAVE_ENGINE) expect(engineRun(body, b.r.u)).toEqual({ ok: true, inputs: [{ input: 0, ok: true }] });
  });

  it('escrow: arbiter and seller settle it; a missing signature is refused before sending', async () => {
    const r0 = start(makePlan('Escrow', 'arbitrate', { to_seller: true }, { sa: X('arbiter'), sp: X('seller') }), 'arbiter');
    const a = await signAs(await encodeShare(r0), 'arbiter');
    expect(() => finalBody(a.r)).toThrow(/still needs 1 signature/);
    const b = await signAs(a.code, 'seller');
    if (HAVE_ENGINE) expect(engineRun(finalBody(b.r), b.r.u).ok).toBe(true);
  });

  it('treasury 2 of 3: two sign, the third slot stays empty and the covenant accepts it', async () => {
    const raw = makePlan('Treasury', 'spend', {}, { sa: X('alice'), sb: X('bob'), sc: X('carol') }, { optional: ['sa', 'sb', 'sc'], min: 2 });
    const r0 = start(raw, 'alice');
    expect(r0.stillNeeded).toBe(2);
    const a = await signAs(await encodeShare(r0), 'alice');
    expect(a.r.complete).toBe(false);
    expect(a.r.stillNeeded).toBe(1);
    const c = await signAs(a.code, 'carol');
    expect(c.r.complete).toBe(true);
    expect(requestFor(c.r, X('alice'))).toBeNull();
    const body = finalBody(c.r);
    expect(body.transaction.inputs[0].signatureScript).toContain(`${NO_SIGNATURE}01`);
    if (HAVE_ENGINE) expect(engineRun(body, c.r.u).ok).toBe(true);
  });

  it('treasury 2 of 3: the covenant itself refuses one signature even if forced through', async () => {
    const raw = makePlan('Treasury', 'spend', {}, { sa: X('alice'), sb: X('bob'), sc: X('carol') }, { optional: ['sa', 'sb', 'sc'], min: 2 });
    const a = await signAs(await encodeShare(start(raw, 'alice')), 'alice');
    expect(() => finalBody(a.r)).toThrow(/still needs 1 signature/);
    const forced = finalBody({ ...a.r, complete: true });
    if (HAVE_ENGINE) {
      const out = engineRun(forced, a.r.u);
      expect(out.ok).toBe(false);
      expect(out.inputs[0].error).toMatch(/VerifyError|false|EvalFalse/i);
    }
  });

  it('DAO council 3 of 5 paying a named payee, signed by members in any order', async () => {
    const signers = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`s${n}`, X(`m${n}`)]));
    const raw = makePlan('Council', 'pay', {}, signers, { optional: Object.keys(signers), min: 3, outputs: [{ script_public_key_hex: p2pkLock(X('payee')), value_sompi: '999000000' }] });
    const r0 = start(raw, 'm5');
    let step = { code: await encodeShare(r0) };
    for (const who of ['m5', 'm1', 'm3']) step = await signAs(step.code, who);
    expect(step.r.complete).toBe(true);
    if (HAVE_ENGINE) expect(engineRun(finalBody(step.r), step.r.u).ok).toBe(true);
  });

  it('DAO council: the covenant refuses a payee it does not name, with all signatures in', async () => {
    const signers = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`s${n}`, X(`m${n}`)]));
    const raw = makePlan('Council', 'pay', {}, signers, { optional: Object.keys(signers), min: 3, outputs: [{ script_public_key_hex: p2pkLock(X('m1')), value_sompi: '999000000' }] });
    let step = { code: await encodeShare(start(raw, 'm1')) };
    for (const who of ['m1', 'm2', 'm4']) step = await signAs(step.code, who);
    if (HAVE_ENGINE) expect(engineRun(finalBody(step.r), step.r.u).ok).toBe(false);
  });

  it('two player settlement: both players sign, joined from two separate copies', async () => {
    const r0 = start(makePlan('Duel', 'settle', {}, { s1: X('player1'), s2: X('player2') }, { outputs: [{ script_public_key_hex: p2pkLock(X('player1')), value_sompi: '600000000' }, { script_public_key_hex: p2pkLock(X('player2')), value_sompi: '399000000' }] }), 'player1');
    const code = await encodeShare(r0);
    const one = await signAs(code, 'player1');
    const two = await signAs(code, 'player2');
    const both = mergePartials(toPortable(one.r), toPortable(two.r));
    expect(both.complete).toBe(true);
    if (HAVE_ENGINE) expect(engineRun(finalBody(both), both.u).ok).toBe(true);
  });

  it('ALL with anyone can pay and SINGLE signatures pass the engine with their own type byte', async () => {
    const raw = makePlan('Duel', 'settle', {}, { s1: X('player1'), s2: X('player2') }, { sighash: { s1: 'all_anyone', s2: 'single' } });
    let step = { code: await encodeShare(start(raw, 'player1')) };
    for (const who of ['player1', 'player2']) step = await signAs(step.code, who);
    const body = finalBody(step.r);
    const script = body.transaction.inputs[0].signatureScript;
    const s1 = step.r.slots.find((s) => s.param === 's1');
    const s2 = step.r.slots.find((s) => s.param === 's2');
    expect(script.slice((s1.offset + 64) * 2, (s1.offset + 65) * 2)).toBe('81');
    expect(script.slice((s2.offset + 64) * 2, (s2.offset + 65) * 2)).toBe('04');
    if (HAVE_ENGINE) expect(engineRun(body, step.r.u).ok).toBe(true);
  });

  it('ECDSA and Schnorr signers on one coin', async () => {
    const raw = makePlan('EcdsaLock', 'spend', {}, { se: C('dave'), so: X('erin') }, { scheme: { se: 'ecdsa' } });
    let step = { code: await encodeShare(start(raw, 'erin')) };
    for (const who of ['erin', 'dave']) step = await signAs(step.code, who);
    expect(step.r.complete).toBe(true);
    if (HAVE_ENGINE) expect(engineRun(finalBody(step.r), step.r.u).ok).toBe(true);
  });

  it('a message signature a covenant checks with checkMsgSig (sha256 of the message)', async () => {
    const choice = 'yes';
    const vote = signMessageWithKey(choice, sk('voter'), { hash: 'sha256' });
    expect(verifyMessageSignature(vote, choice, X('voter'), { hash: 'sha256' })).toBe(true);
    expect(hex(messageDigest(choice, { hash: 'sha256' }))).toBe(hex(sha256(new TextEncoder().encode(choice))));
    const raw = makePlan('Ballot', 'count', { vote, choice: hex(new TextEncoder().encode(choice)) }, { sk: X('keeper') });
    const step = await signAs(await encodeShare(start(raw, 'keeper')), 'keeper');
    if (HAVE_ENGINE) expect(engineRun(finalBody(step.r), step.r.u).ok).toBe(true);
    const bad = signMessageWithKey('no', sk('voter'), { hash: 'sha256' });
    const raw2 = makePlan('Ballot', 'count', { vote: bad, choice: hex(new TextEncoder().encode(choice)) }, { sk: X('keeper') });
    const step2 = await signAs(await encodeShare(start(raw2, 'keeper')), 'keeper');
    if (HAVE_ENGINE) expect(engineRun(finalBody(step2.r), step2.r.u).ok).toBe(false);
  });
});

describe('partly signed spends refuse anything that does not check out', () => {
  const plan = () => makePlan('Escrow', 'release', {}, { sb: X('buyer'), ss: X('seller') });

  it('a changed output breaks the id, so it cannot be opened', async () => {
    const r0 = start(plan(), 'buyer');
    const p = toPortable(r0);
    const u = JSON.parse(p.unsigned);
    u.tx.outputs[0].value = '999999999';
    const forged = { ...p, unsigned: JSON.stringify(u) };
    expect(() => readPartial(forged)).toThrow(/changed after it was made|canonical/);
  });

  it('a signature from the wrong key is refused and a bad one in a file is dropped', async () => {
    const r0 = start(plan(), 'buyer');
    const req = requestFor(r0, X('buyer'));
    const wrong = signPsktWithKey({ txJsonString: req.txJsonString, options: req.options, privateKey: sk('mallory') });
    expect(() => addSignatures(r0, wrong.signatures.map((s) => ({ ...s, pubkeyHex: X('buyer') })))).toThrow(/does not verify/);
    const p = toPortable(r0);
    p.sigs = { 0: wrong.signatures[0].signatureHex };
    const back = readPartial(p);
    expect(back.sigs).toEqual({});
    expect(back.dropped).toEqual(['0']);
  });

  it('a wallet that is not a signer gets nothing to sign', () => {
    expect(requestFor(start(plan(), 'buyer'), X('mallory'))).toBeNull();
  });

  it('a plain spend still refuses other people\'s slots without co-signing', () => {
    expect(() => cleanPlan(plan(), X('buyer'))).toThrow(/Covex\.tx\.partial/);
  });

  it('optional slots need a signature count, and counts must fit', () => {
    const raw = makePlan('Treasury', 'spend', {}, { sa: X('alice'), sb: X('bob'), sc: X('carol') }, { optional: ['sa'] });
    expect(() => cleanPlan(raw, X('alice'), { cosign: true })).toThrow(/needs min_signatures/);
    const raw2 = makePlan('Treasury', 'spend', {}, { sa: X('alice'), sb: X('bob'), sc: X('carol') }, { optional: ['sa', 'sb', 'sc'], min: 4 });
    expect(() => cleanPlan(raw2, X('alice'), { cosign: true })).toThrow(/min_signatures must be from 1/);
  });

  it('the share code carries no key, only public keys and signatures', async () => {
    const a = await signAs(await encodeShare(start(plan(), 'buyer')), 'buyer');
    const text = JSON.stringify(toPortable(a.r));
    for (const n of ['buyer', 'seller']) expect(text).not.toContain(hex(sk(n)));
  });
});
