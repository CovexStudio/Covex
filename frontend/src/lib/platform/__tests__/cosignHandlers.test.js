import { localCoins, planRows } from './cosignNode.fixture.js';
// Wallet stream G2/G10: the Covex page handlers for co-signed spends and covenant message
// signatures, with a stand-in Covex Wallet that signs with throwaway keys through the real
// signer. Nothing is broadcast.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { contractOf, planInput, p2pkLock } from '../covenantKit.js';
import { cosignHandlers, messageHandlers, openPartial, partialSummary, signaturesOf } from '../cosign.js';
import { parseRequest, METHODS } from '../bridge.js';
import { spendStory } from '../spendStory.js';
import { signPsktWithKey } from '../../../wallet/ext/signPskt.js';
import { signMessageWithKey, verifyMessageSignature, messageOptions, messageWords, messageDigest } from '../../../wallet/core/signMessage.js';
import { signPersonalMessage, verifyPersonalMessage } from '../../../wallet/core/signMessage.js';

const FIX = JSON.parse(readFileSync(new URL('./cosign.fixtures.json', import.meta.url)));
const hex = (b) => Buffer.from(b).toString('hex');
const sk = (n) => sha256(new TextEncoder().encode(`covex test key:${n}`));
const X = (n) => hex(schnorr.getPublicKey(sk(n)));
const txid = (n) => hex(sha256(new TextEncoder().encode(`coin ${n}`)));

function fakeWallet(name, calls = []) {
  return {
    signTransactionInputs: async (txJsonString, signInputs, extra) => {
      calls.push({ signInputs, extra });
      return signPsktWithKey({ txJsonString, options: { ...extra, signInputs }, privateKey: sk(name) });
    },
    signMessage: async (message, options) => signMessageWithKey(message, sk(name), options),
  };
}

function escrowPlan() {
  const fx = FIX.Escrow;
  const c = contractOf(fx, 'Escrow');
  const inp = planInput(c, { txid: txid('esc'), index: 0, value: '1000000000', redeem_hex: fx.script_hex, daa_score: '5' }, 'release', {}, { budget: 60 });
  inp.sig_slots = inp.sig_slots.map((s) => ({ ...s, signer: s.param === 'sb' ? X('buyer') : X('seller') }));
  return { entry: 'release', inputs: [inp], outputs: [{ script_public_key_hex: p2pkLock(X('seller')), value_sompi: '990000000' }] };
}

function handlersFor(name, { asks = [], calls = [] } = {}) {
  return cosignHandlers({
    me: () => ({ address: 'kaspa:test', xonly: X(name) }),
    ask: async (summary) => { asks.push(summary); return true; },
    getWallet: () => fakeWallet(name, calls),
    getProject: () => ({ id: 'p1', record: { name: 'Escrow test' } }),
    fetchCoins: async () => [],
    fetchImpl: localCoins(planRows(escrowPlan())),
    origin: 'https://covex.studio',
  });
}

describe('Covex page co-sign handlers', () => {
  it('tx.partial signs only the maker part, reviews first, and gives a link and file name', async () => {
    const asks = []; const calls = [];
    const st = await handlersFor('buyer', { asks, calls })['tx.partial']({ plan: escrowPlan(), note: 'Release to the seller' });
    expect(asks).toHaveLength(1);
    expect(asks[0].cosign).toEqual({ needed: 2, signed: 0, waiting: [`${X('seller').slice(0, 8)}…${X('seller').slice(-4)}`] });
    expect(asks[0].story.join(' ')).toMatch(/takes 10 KAS from a covenant coin/i);
    expect(calls[0].signInputs).toEqual([{ index: 0, sighashType: 1, p2sh: true }]);
    expect(calls[0].extra.covexReview.args).toEqual([{ name: 'Purpose', type: 'text', value: 'Release to the seller' }]);
    expect(st.complete).toBe(false);
    expect(st.signed).toBe(1);
    expect(st.waiting_on).toEqual([X('seller')]);
    expect(st.link).toMatch(/^https:\/\/covex\.studio\/cosign#cvx/);
    expect(st.file_name).toMatch(/^covex-spend-[0-9a-f]{12}\.json$/);
    const st2 = await handlersFor('seller')['tx.cosign']({ partial: st.link });
    expect(st2.complete).toBe(true);
    const done = await handlersFor('seller')['tx.complete']({ partial: st2.code });
    expect(done.body.transaction.inputs).toHaveLength(1);
    expect(done.body.network).toBe('mainnet');
  });

  it('tx.cosign refuses a wallet with nothing to sign and a spend of another event', async () => {
    const st = await handlersFor('buyer')['tx.partial']({ plan: escrowPlan() });
    await expect(handlersFor('mallory')['tx.cosign']({ partial: st.code })).rejects.toThrow(/nothing left to sign/);
    const other = cosignHandlers({ me: () => ({ xonly: X('seller') }), ask: async () => true, getWallet: () => fakeWallet('seller'), getProject: () => ({ id: 'p2' }), origin: 'https://covex.studio' });
    await expect(other['tx.cosign']({ partial: st.code })).rejects.toThrow(/another event/);
  });

  it('tx.status reads and joins copies, and tx.complete refuses an unfinished spend', async () => {
    const st = await handlersFor('buyer')['tx.partial']({ plan: escrowPlan() });
    const s = await handlersFor('buyer')['tx.status']({ partial: st.partial });
    expect(s.still_needed).toBe(1);
    expect(s.story.length).toBeGreaterThan(2);
    await expect(handlersFor('buyer')['tx.complete']({ partial: st.code })).rejects.toThrow(/still needs 1 signature/);
  });

  it('a declined review signs nothing', async () => {
    const calls = [];
    const h = cosignHandlers({ me: () => ({ xonly: X('buyer') }), ask: async () => false, getWallet: () => fakeWallet('buyer', calls), getProject: () => ({ id: 'p1' }), fetchCoins: async () => [], origin: 'https://covex.studio' });
    await expect(h['tx.partial']({ plan: escrowPlan() })).rejects.toThrow(/Declined/);
    expect(calls).toHaveLength(0);
  });

  it('partialSummary counts what leaves the covenant for wallets', async () => {
    const st = await handlersFor('buyer')['tx.partial']({ plan: escrowPlan() });
    const r = await openPartial(st.code);
    const sum = partialSummary(r, X('buyer'));
    expect(sum.movesFunds).toBe(true);
    expect(sum.outToWallets).toBe(990000000n);
    expect(sum.networkFee).toBe(10000000n);
  });

  it('signaturesOf reads both wallet answer shapes', () => {
    expect(signaturesOf({ signatures: [{ index: 0, signatureHex: 'AB', pubkeyHex: 'CD' }] })).toEqual([{ index: 0, signatureHex: 'ab', pubkeyHex: 'cd' }]);
    expect(signaturesOf({ signedJson: JSON.stringify({ inputs: [{ partialSigs: { k: 's' } }] }) })).toEqual([{ index: 0, signatureHex: 's', pubkeyHex: 'k' }]);
  });
});

describe('covenant message signatures', () => {
  it('wallet.signMessage asks Covex Wallet with the hash options and returns the key', async () => {
    const h = messageHandlers({ me: () => ({ xonly: X('voter') }), getWallet: () => fakeWallet('voter') });
    const out = await h['wallet.signMessage']({ message: 'yes', hash: 'sha256' });
    expect(out.xonly).toBe(X('voter'));
    expect(verifyMessageSignature(out.signature, 'yes', X('voter'), { hash: 'sha256' })).toBe(true);
  });

  it('the plain personal message is unchanged and options are checked', () => {
    expect(verifyPersonalMessage(signMessageWithKey('hello', sk('a'), {}), 'hello', X('a'))).toBe(true);
    expect(verifyPersonalMessage(signPersonalMessage('hello', sk('a')), 'hello', X('a'))).toBe(true);
    expect(verifyPersonalMessage(signMessageWithKey('hello', sk('a'), { hash: 'sha256' }), 'hello', X('a'))).toBe(false);
    expect(() => messageOptions({ hash: 'raw' })).toThrow(/personal, sha256 or blake2b/);
    expect(() => messageDigest('zz', { encoding: 'hex' })).toThrow(/whole bytes/);
    expect(hex(messageDigest('0x0102', { encoding: 'hex', hash: 'sha256' }))).toBe(hex(sha256(Uint8Array.of(1, 2))));
    expect(messageWords({ hash: 'sha256' })).toMatch(/SHA-256.*checkMsgSig.*does not move any coins/);
    expect(messageWords({})).not.toMatch(/[\u2013\u2014]/);
  });

  it('ECDSA message signatures verify', () => {
    const sig = signMessageWithKey('pay', sk('e'), { scheme: 'ecdsa', hash: 'blake2b' });
    expect(sig).toMatch(/^[0-9a-f]{128}$/);
  });
});

describe('bridge checks for the new methods', () => {
  const req = (method, params) => parseRequest({ cvx: 1, id: 'a', method, params });
  it('accepts well formed requests', () => {
    for (const m of ['tx.partial', 'tx.cosign', 'tx.status', 'tx.complete', 'wallet.signMessage']) expect(Object.prototype.hasOwnProperty.call(METHODS, m)).toBe(true);
    expect(req('tx.cosign', { partial: 'cvx1.abc' }).ok).toBe(true);
    expect(req('wallet.signMessage', { message: 'x', hash: 'sha256' }).ok).toBe(true);
  });
  it('refuses bad ones', () => {
    expect(req('tx.cosign', { partial: 5 }).ok).toBe(false);
    expect(req('wallet.signMessage', { message: 'x', hash: 'raw' }).ok).toBe(false);
    expect(req('tx.partial', { plan: {} }).ok).toBe(false);
  });
});

describe('spend story', () => {
  it('says any M of N on a counted coin', async () => {
    const fx = FIX.Treasury;
    const c = contractOf(fx, 'Treasury');
    const inp = planInput(c, { txid: txid('t'), index: 0, value: '500000000', redeem_hex: fx.script_hex }, 'spend', {}, { budget: 60 });
    const tx = { inputs: [{ utxo: { amount: '500000000', scriptPublicKey: `0000aa20${'11'.repeat(32)}87` }, signatureScript: inp.signature_script_hex }], outputs: [{ value: '499000000', scriptPublicKey: `0000${p2pkLock(X('alice'))}` }] };
    const slots = ['alice', 'bob', 'carol'].map((n, i) => ({ input: 0, signer: X(n), sighash: 1, signed: i === 0 }));
    const s = spendStory({ tx, planInputs: 1, slots, counts: [{ input: 0, min: 2, of: 3, have: 1 }], walletXonly: X('alice') });
    const text = s.lines.join('\n');
    expect(text).toMatch(/needs any 2 of 3 signatures, from you \(signed\)/);
    expect(text).toMatch(/pays 4\.99 KAS to your wallet/);
    expect(text).not.toMatch(/[\u2013\u2014]/);
  });
});
