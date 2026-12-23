import { localCoins, planRows } from './cosignNode.fixture.js';
// Wallet stream G2 increment 2: the Covex waiting room for partly signed spends, the compressed
// ECDSA key, session key messages, the transaction-hash guard and the long request pieces.
// A stand-in server keeps what the real one keeps (backend src/pending_spend.rs): it verifies
// every signature against the slot key and the digest the sender names, and nothing else.
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { contractOf, planInput, p2pkLock } from '../covenantKit.js';
import { cosignHandlers, messageHandlers, compressedKeyOf, openPartial } from '../cosign.js';
import { slotIdOf, slotLink, putPending, getPending, listPending, closePending, closeMessage, digestsOf } from '../pendingSlot.js';
import { verifySlotSig, readPartial } from '../partialSpend.js';
import { memoryStore, sessionKey, sessionMessageSign, sessionPublicKeys } from '../session.js';
import { startBridge, parseChunk, parseRequest, METHODS, MAX_MESSAGE, CHUNK_TEXT } from '../bridge.js';
import { signPsktWithKey } from '../../../wallet/ext/signPskt.js';
import { signMessageWithKey, verifyMessageSignature, messageDigest } from '../../../wallet/core/signMessage.js';

const FIX = JSON.parse(readFileSync(new URL('./cosign.fixtures.json', import.meta.url)));
const hex = (b) => Buffer.from(b).toString('hex');
const sk = (n) => sha256(new TextEncoder().encode(`covex test key:${n}`));
const X = (n) => hex(schnorr.getPublicKey(sk(n)));
const txid = (n) => hex(sha256(new TextEncoder().encode(`coin ${n}`)));

function fakeWallet(name) {
  return {
    signTransactionInputs: async (txJsonString, signInputs, extra) => signPsktWithKey({ txJsonString, options: { ...extra, signInputs }, privateKey: sk(name) }),
    signMessage: async (message, options) => signMessageWithKey(message, sk(name), options),
  };
}

/** The server's rules in a few lines: keep a signature only if it verifies for its slot and digest. */
function fakeServer() {
  const db = new Map();
  const res = (code, body) => ({ ok: code < 400, status: code, json: async () => body });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url, 'https://covex.studio');
    const path = u.pathname.replace(/^\/api/, '');
    if (path === '/platform/pending' && init.method === 'POST') {
      const b = JSON.parse(init.body);
      const r = readPartial({ covex_partial: 1, id: b.partial.id, unsigned: b.partial.unsigned, sigs: {} });
      const have = db.get(b.partial.id) || { unsigned: b.partial.unsigned, sigs: {}, expires_ms: Date.now() + 72 * 3600000 };
      let refused = 0; let added = 0;
      for (const [k, sig] of Object.entries(b.partial.sigs)) {
        const slot = r.u.slots[Number(k)];
        if (slot && verifySlotSig(r.u, slot, sig, r.parsed) && b.digests[k]) { if (have.sigs[k] !== sig) added += 1; have.sigs[k] = sig; } else refused += 1;
      }
      if (!db.has(b.partial.id) && !Object.keys(have.sigs).length) return res(400, { ok: false, message: 'Put your own signature on the spend first.' });
      const created = !db.has(b.partial.id);
      db.set(b.partial.id, have);
      return res(200, { ok: true, created, added, refused, spend: { id: b.partial.id, unsigned: have.unsigned, sigs: have.sigs, expires_ms: have.expires_ms } });
    }
    let m = /^\/platform\/pending\/([0-9a-f]{64})$/.exec(path);
    if (m) {
      const e = db.get(m[1]);
      return e ? res(200, { ok: true, spend: { id: m[1], unsigned: e.unsigned, sigs: e.sigs, expires_ms: e.expires_ms } }) : res(404, { ok: false });
    }
    if (path === '/platform/pending' && !init.method) {
      const signer = u.searchParams.get('signer');
      const rows = [...db].filter(([, e]) => JSON.parse(e.unsigned).slots.some((s) => s.signer === signer)).map(([id, e]) => ({ id, slots: JSON.parse(e.unsigned).slots.length, signed: Object.keys(e.sigs).length, expires_ms: e.expires_ms, entry: JSON.parse(e.unsigned).meta.entry, note: JSON.parse(e.unsigned).meta.note }));
      return res(200, { ok: true, spends: rows });
    }
    m = /^\/platform\/pending\/([0-9a-f]{64})\/retire$/.exec(path);
    if (m) {
      const b = JSON.parse(init.body);
      const slot = JSON.parse(db.get(m[1]).unsigned).slots[Number(b.index)];
      const ok = schnorr.verify(b.sig, sha256(new TextEncoder().encode(closeMessage(m[1]))), slot.signer);
      if (!ok) return res(400, { ok: false, message: 'Only a signer of this spend can close it.' });
      db.delete(m[1]);
      return res(200, { ok: true });
    }
    return res(404, { ok: false });
  };
  return { db, fetchImpl };
}

function escrowPlan() {
  const fx = FIX.Escrow;
  const c = contractOf(fx, 'Escrow');
  const inp = planInput(c, { txid: txid('esc'), index: 0, value: '1000000000', redeem_hex: fx.script_hex, daa_score: '5' }, 'release', {}, { budget: 60 });
  inp.sig_slots = inp.sig_slots.map((s) => ({ ...s, signer: s.param === 'sb' ? X('buyer') : X('seller') }));
  return { entry: 'release', inputs: [inp], outputs: [{ script_public_key_hex: p2pkLock(X('seller')), value_sompi: '990000000' }] };
}

const handlers = (name, srv) => cosignHandlers({
  me: () => ({ address: 'kaspa:test', xonly: X(name) }),
  ask: async () => true,
  getWallet: () => fakeWallet(name),
  getProject: () => ({ id: 'p1', record: { name: 'Escrow test' } }),
  fetchCoins: async () => [],
  origin: 'https://covex.studio',
  fetchImpl: localCoins(planRows(escrowPlan()), srv.fetchImpl),
});

describe('the Covex waiting room for partly signed spends', () => {
  it('reads every spelling of a waiting spend', () => {
    const id = 'ab'.repeat(32);
    expect(slotIdOf(`slot.${id}`)).toBe(id);
    expect(slotIdOf(`https://covex.studio/cosign#slot.${id}`)).toBe(id);
    expect(slotIdOf({ slot: id.toUpperCase() })).toBe(id);
    expect(slotIdOf('cvx1.abc')).toBe(null);
    expect(slotIdOf({ slot: 'nope' })).toBe(null);
    expect(slotLink(id, 'https://covex.studio/')).toBe(`https://covex.studio/cosign#slot.${id}`);
  });

  it('one wallet signs and waits on Covex, the other finds it and signs without any file', async () => {
    const srv = fakeServer();
    const first = await handlers('buyer', srv)['tx.partial']({ plan: escrowPlan(), note: 'Release to the seller', host: true });
    expect(first.slot.id).toBe(first.id);
    expect(first.slot.link).toBe(`https://covex.studio/cosign#slot.${first.id}`);
    expect(first.complete).toBe(false);
    expect(srv.db.size).toBe(1);
    // The seller connects and sees it waiting, then signs it from the slot.
    const waiting = await handlers('seller', srv)['tx.waiting']();
    expect(waiting.spends).toHaveLength(1);
    expect(waiting.spends[0]).toMatchObject({ id: first.id, entry: 'release', note: 'Release to the seller', signed: 1, slots: 2 });
    const done = await handlers('seller', srv)['tx.cosign']({ partial: { slot: waiting.spends[0].id } });
    expect(done.complete).toBe(true);
    expect(done.slot.id).toBe(first.id);
    expect(Object.keys(srv.db.get(first.id).sigs)).toHaveLength(2);
    const body = await handlers('mallory', srv)['tx.complete']({ partial: `slot.${first.id}` });
    expect(body.body.transaction.inputs).toHaveLength(1);
    // A stranger sees nothing waiting for them.
    expect((await handlers('mallory', srv)['tx.waiting']()).spends).toHaveLength(0);
  });

  it('a signature that does not verify is never kept and is dropped when read back', async () => {
    const srv = fakeServer();
    const first = await handlers('buyer', srv)['tx.partial']({ plan: escrowPlan(), host: true });
    const e = srv.db.get(first.id);
    const forged = '11'.repeat(64);
    e.sigs['1'] = forged; // even if one got in, readers check it again
    const r = await getPending(first.id, { fetchImpl: srv.fetchImpl });
    expect(Object.keys(r.sigs)).toEqual(['0']);
    expect(r.dropped).toContain('1');
    // Offering a forged signature or one from the wrong key adds nothing.
    const r0 = await openPartial(first.code);
    const bad = { ...r0, sigs: { ...r0.sigs, 1: forged } };
    const out = await putPending(bad, { fetchImpl: srv.fetchImpl });
    expect(out.refused).toBe(1);
  });

  it('a spend nobody signed cannot be put on Covex, and a signer can close it', async () => {
    const srv = fakeServer();
    const plain = await handlers('buyer', srv)['tx.partial']({ plan: escrowPlan() });
    const r = await openPartial(plain.code);
    await putPending(r, { fetchImpl: srv.fetchImpl }); // the buyer signed one slot, so it is kept
    const unsigned = { ...r, sigs: {} };
    await expect(putPending(unsigned, { fetchImpl: srv.fetchImpl })).rejects.toThrow(/Sign your part first/);
    const wl = await listPending({ signer: X('seller'), fetchImpl: srv.fetchImpl });
    expect(wl).toHaveLength(1);
    const withSlot = await getPending(r.id, { fetchImpl: srv.fetchImpl });
    await expect(closePending(withSlot, { signMessage: async (m, o) => signMessageWithKey(m, sk('mallory'), o), xonly: X('mallory'), fetchImpl: srv.fetchImpl })).rejects.toThrow(/Only a signer/);
    await closePending(withSlot, { signMessage: async (m, o) => signMessageWithKey(m, sk('seller'), o), xonly: X('seller'), fetchImpl: srv.fetchImpl });
    expect(srv.db.size).toBe(0);
  });

  it('writes the fixture the Rust server test reads, when asked', async () => {
    const srv = fakeServer();
    const first = await handlers('buyer', srv)['tx.partial']({ plan: escrowPlan(), note: 'Release to the seller', host: true });
    const r = await openPartial(first.code);
    const body = { partial: { covex_partial: 1, id: r.id, unsigned: r.unsigned, sigs: r.sigs }, digests: digestsOf(r) };
    const seller = await handlers('seller', srv)['tx.cosign']({ partial: first.code });
    const r2 = await openPartial(seller.code);
    body.seller_sigs = r2.sigs;
    body.seller_digests = digestsOf(r2);
    expect(Object.keys(body.digests)).toEqual(['0']);
    if (process.env.WRITE_PENDING_FIXTURE) writeFileSync(process.env.WRITE_PENDING_FIXTURE, JSON.stringify(body));
  });
});

describe('compressed ECDSA keys and session key messages', () => {
  it('an ECDSA message signature gives the compressed key, and only the right one', async () => {
    const h = messageHandlers({ me: () => ({ xonly: X('voter') }), getWallet: () => fakeWallet('voter') });
    const out = await h['wallet.signMessage']({ message: 'yes', hash: 'sha256', scheme: 'ecdsa' });
    expect(out.public_key).toBe(hex(secp256k1.getPublicKey(sk('voter'), true)));
    expect(out.public_key.slice(2)).toBe(X('voter'));
    expect(compressedKeyOf(out.signature, 'yes', { hash: 'sha256', scheme: 'ecdsa', encoding: 'text' }, X('other'))).toBe('');
    const pk = await h['wallet.publicKey']();
    expect(pk).toEqual({ xonly: X('voter'), compressed: out.public_key });
    const plain = await h['wallet.signMessage']({ message: 'yes' });
    expect(plain.public_key).toBeUndefined();
  });

  it('a session key signs a message in this browser and shows both key forms', async () => {
    const store = memoryStore();
    const k = await sessionKey(store, 'p1', 'move', { create: true });
    const keys = await sessionPublicKeys(store, 'p1', 'move');
    expect(keys.xonly).toBe(k.xonly);
    expect(keys.compressed.slice(2)).toBe(k.xonly);
    const s = await sessionMessageSign(store, 'p1', 'move', 'vote:3', { hash: 'sha256' });
    expect(s.public_key).toBe(k.xonly);
    expect(verifyMessageSignature(s.signature, 'vote:3', k.xonly, { hash: 'sha256' })).toBe(true);
    expect(s.digest).toBe(hex(messageDigest('vote:3', { hash: 'sha256' })));
    const e = await sessionMessageSign(store, 'p1', 'move', 'vote:3', { hash: 'sha256', scheme: 'ecdsa' });
    expect(e.public_key).toBe(keys.compressed);
    expect(verifyMessageSignature(e.signature, 'vote:3', keys.compressed, { hash: 'sha256', scheme: 'ecdsa' })).toBe(true);
    await expect(sessionMessageSign(store, 'p1', 'nothing', 'x', {})).rejects.toThrow(/no session key/);
    const h = messageHandlers({ me: () => ({ xonly: '' }), getWallet: () => null, store, pid: 'p1' });
    expect((await h['session.publicKey']({ label: 'move' })).compressed).toBe(keys.compressed);
    expect((await h['session.signMessage']({ label: 'move', message: 'vote:3', hash: 'sha256' })).xonly).toBe(k.xonly);
  });

  it('no message can start like an ECDSA transaction hash, so a message never signs a spend', () => {
    const tag = sha256(new TextEncoder().encode('TransactionSigningHashECDSA'));
    const crafted = hex(tag) + 'ab'.repeat(32);
    expect(() => messageDigest(crafted, { hash: 'sha256', encoding: 'hex' })).toThrow(/starts like a transaction/);
    expect(() => signMessageWithKey(crafted, sk('x'), { hash: 'sha256', scheme: 'ecdsa', encoding: 'hex' })).toThrow(/starts like a transaction/);
    expect(hex(messageDigest('ab'.repeat(40), { hash: 'sha256', encoding: 'hex' }))).toHaveLength(64);
  });
});

describe('long requests travel in pieces', () => {
  function pair(handlerMap) {
    const sdkListeners = [];
    const hostListeners = [];
    const sdkWin = { addEventListener: (t, fn) => { if (t === 'message') sdkListeners.push(fn); }, parent: null };
    const sent = [];
    const hostWin = { addEventListener: (t, fn) => { if (t === 'message') hostListeners.push(fn); }, removeEventListener: () => {} };
    const frame = { contentWindow: { postMessage: (m) => sdkListeners.forEach((fn) => fn({ source: sdkWin.parent, data: m })) } };
    sdkWin.parent = { postMessage: (m) => { sent.push(m); hostListeners.forEach((fn) => fn({ source: frame.contentWindow, data: m })); } };
    startBridge({ frame, handlers: handlerMap, win: hostWin });
    const SRC = readFileSync(`${process.cwd()}/public/site-sdk/v1.js`, 'utf8');
    new Function('window', 'setTimeout', 'clearTimeout', SRC)(sdkWin, setTimeout, clearTimeout);
    return { Covex: sdkWin.Covex, sent };
  }

  it('a 200 KB request goes in pieces and arrives whole; a small one stays one message', async () => {
    const got = [];
    const { Covex, sent } = pair({ 'tx.cosign': async (p) => { got.push(p.partial.unsigned.length); return { ok: true }; } });
    const big = { unsigned: 'x'.repeat(190 * 1024) };
    await Covex.tx.cosign(big);
    expect(got).toEqual([190 * 1024]);
    expect(sent.length).toBeGreaterThan(4);
    expect(sent.every((m) => m.chunk && m.data.length <= CHUNK_TEXT)).toBe(true);
    sent.length = 0;
    await Covex.tx.cosign({ unsigned: 'y' });
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe('tx.cosign');
  });

  it('refuses pieces that do not fit together, too much text, and a request over one megabyte', async () => {
    expect(parseChunk({ cvx: 1, chunk: { id: 'a', i: 0, n: 1 }, data: 'x' })).toBe(null);
    expect(parseChunk({ cvx: 1, chunk: { id: 'a', i: 2, n: 2 }, data: 'x' })).toBe(null);
    expect(parseChunk({ cvx: 1, chunk: { id: 'a', i: 0, n: 99 }, data: 'x' })).toBe(null);
    expect(parseChunk({ cvx: 1, chunk: { id: 'a', i: 0, n: 2 }, data: 'x'.repeat(CHUNK_TEXT + 2000) })).toBe(null);
    expect(parseChunk({ cvx: 1, chunk: { id: 'a', i: 0, n: 2 }, data: 'x' })).toEqual({ id: 'a', i: 0, n: 2, text: 'x' });
    const { Covex } = pair({ 'tx.cosign': async () => ({ ok: true }) });
    await expect(Covex.tx.cosign({ unsigned: 'z'.repeat(1.1 * 1024 * 1024) })).rejects.toThrow(/too large/);
    expect(parseRequest({ cvx: 1, id: 'a', method: 'tx.cosign', params: { partial: { unsigned: 'x'.repeat(MAX_MESSAGE) } } }).error).toMatch(/too large/);
  });

  it('checks the assembled request like any other, and new methods have their checks', () => {
    const slot = 'cd'.repeat(32);
    expect(METHODS['tx.cosign']({ partial: { slot }, host: true })).toBe('');
    expect(METHODS['tx.cosign']({ partial: { slot: 'bad' } })).not.toBe('');
    expect(METHODS['tx.waiting']()).toBe('');
    expect(METHODS['wallet.publicKey']()).toBe('');
    expect(METHODS['session.signMessage']({ label: 'move', message: 'm', hash: 'sha256', scheme: 'ecdsa' })).toBe('');
    expect(METHODS['session.signMessage']({ label: 'Move', message: 'm' })).not.toBe('');
    expect(METHODS['session.publicKey']({ label: 'move' })).toBe('');
    expect(METHODS['tx.partial']({ plan: { inputs: [], outputs: [] }, host: 'yes' })).not.toBe('');
  });

  it('Covex.tx.waiting() unwraps { spends } into the documented array', async () => {
    const row = { id: 'ab'.repeat(32), entry: 'release', signed: 1, slots: 2, expires_ms: 123456, link: 'https://covex.studio/cosign#slot.' + 'ab'.repeat(32) };
    const { Covex } = pair({ 'tx.waiting': async () => ({ spends: [row] }) });
    const list = await Covex.tx.waiting();
    expect(Array.isArray(list)).toBe(true);
    expect(list).toEqual([row]);
    const { Covex: emptyCovex } = pair({ 'tx.waiting': async () => ({ spends: [] }) });
    expect(await emptyCovex.tx.waiting()).toEqual([]);
  });
});
