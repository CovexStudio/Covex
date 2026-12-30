import { describe, expect, it } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { deriveSteps, buildSecretStep, sendDerived, withEntryLock, findKeptSecret, secretCommitOf } from '../derivedSteps.js';
import { encodeState, bytesToHex, hexToBytes, decodeState, decodeCvx1, blake2b32, redeemFor, p2shSpkHex } from '../codec.js';
import { keylessBody } from '../keeper.js';
import { memoryStore } from '../session.js';
import { transactionIdFor } from '../../../wallet/core/broadcast.js';

const prefix = 'feed:v1:';
const prefixHex = bytesToHex(new TextEncoder().encode(prefix));
const source = `
contract Watch(byte[32] key, int close_at, int start_ts, int span, int final_at, byte[32] commit, int init_phase, int init_seen, int init_pick) {
    int phase = init_phase;
    int seen = init_seen;
    int pick = init_pick;
    int constant CAP = 5000000;
    function num(byte[] s) : (int) {
        int v = 0;
        for (i, 0, s.length, 12) { v = v * 10 + (unsigned(s[i]) - 48); }
        return (v);
    }
    function keep(State next) {
        require(this.activeInputIndex == 0);
        require(OpAuthOutputCount(this.activeInputIndex) == 1);
        require(tx.outputs[0].value + CAP >= tx.inputs[0].value);
        validateOutputState(0, next);
    }
    function ok() : (int) { require(span > 0); return (1); }
    entry seal() {
        require(phase == 0);
        require(tx.daa >= close_at);
        keep(State { phase: 1, seen: seen, pick: pick });
    }
    entry post(byte[] value_s, byte[] time_s, datasig proof) {
        (int fine) = ok();
        require(fine == 1);
        require(phase == 1);
        require(tx.daa >= close_at);
        byte[] msg = byte[](0x${prefixHex}) + value_s + byte[](0x3a) + time_s;
        require(checkMsgSig(proof, blake2b(msg), pubkey(key)));
        int t = num(time_s).0;
        require(t >= start_ts && t <= start_ts + span);
        keep(State { phase: 2, seen: t, pick: pick });
    }
    entry finalize() {
        require(phase == 2);
        require(tx.daa >= final_at);
        keep(State { phase: 3, seen: seen, pick: pick });
    }
    entry reveal(byte[32] secret) {
        (int fine) = ok();
        require(fine == 1);
        require(phase == 3);
        require(blake2b(byte[](secret)) == commit);
        byte[32] seed = blake2b(byte[](secret));
        keep(State { phase: 4, seen: seen, pick: unsigned(seed[0]) });
    }
}
`;

const priv = hexToBytes('22'.repeat(32));
const pub = bytesToHex(schnorr.getPublicKey(priv));
const secret = '33'.repeat(32);
const commit = bytesToHex(blake2b32(hexToBytes(secret)));
const fields = ['phase', 'seen', 'pick'].map(name => ({ name, type: { kind: 'int' } }));
const int = v => ({ kind: 'int', value: v });
const raw = h => ({ kind: 'bytes', value: Array.from(hexToBytes(h)) });
const project = {
  id: 'aa'.repeat(32),
  record: { name: 'Watch', steps: [], contracts: [{ name: 'Watch', source, ctor_args: [raw(pub), int(1000), int(1700000000), int(600), int(2000), raw(commit), int(0), int(0), int(0)] }] },
  compiled: { Watch: { code_prefix_hex: '6b', code_suffix_hex: '6c', state_len: 27, state_fields: fields, entries: {
    seal: { dispatch_tag: '01020304', params: [] },
    post: { dispatch_tag: '05060708', params: [{ name: 'value_s', type: { kind: 'bytes' } }, { name: 'time_s', type: { kind: 'bytes' } }, { name: 'proof', type: { kind: 'datasig' } }] },
    finalize: { dispatch_tag: '090a0b0c', params: [] },
    reveal: { dispatch_tag: '0d0e0f10', params: [{ name: 'secret', type: { kind: 'fixed_bytes', len: 32 } }] },
  } } },
};
const coin = (phase = 0) => ({ contract: 'Watch', txid: 'bb'.repeat(32), index: 0, covenant_id: 'cc'.repeat(32), value: '100000000', unspent: true,
  state_hex: bytesToHex(encodeState(fields, { phase: String(phase), seen: '0', pick: '0' })) });
function round(ts, key = priv) {
  const message = prefix + '4200:' + ts;
  return { value: 4200, ts, message, pubkey: bytesToHex(schnorr.getPublicKey(key)), signature: bytesToHex(schnorr.sign(blake2b32(new TextEncoder().encode(message)), key)) };
}
const feed = r => ({ fields: ['value', 'ts'], timeField: 'ts', priceField: 'value', latest: async () => round(1690000000), first: async () => r });
const nextOf = plan => decodeState(fields, decodeCvx1(plan.payload_hex)[0].stateHex);

describe('derived keyless steps', () => {
  it('builds a timed step with the lock time, fee and successor the covenant needs', async () => {
    const [s, ...rest] = await deriveSteps(project, coin(0), { daa: '900' }, feed(null), 1690000000000);
    expect(rest).toEqual([]);
    expect(s).toMatchObject({ entry: 'seal', label: 'Seal', status: 'waiting', gate: '1000', fee: '3000000' });
    expect(s.plan.lock_time).toBe('1000');
    expect(s.plan.outputs[0].value_sompi).toBe('97000000');
    expect(nextOf(s.plan).phase).toBe('1');
    expect(s.plan.outputs[0].script_public_key_hex).toBe(p2shSpkHex(redeemFor(project.compiled.Watch, decodeCvx1(s.plan.payload_hex)[0].stateHex)));
    expect(s.plan.inputs[0].signature_script_hex.startsWith('0401020304')).toBe(true);
    const [ready] = await deriveSteps(project, coin(0), { daa: '1000' }, feed(null), 1690000000000);
    expect(ready.status).toBe('ready');
  });

  it('waits for a signed round in the window and then posts it', async () => {
    const [w] = await deriveSteps(project, coin(1), { daa: '1500' }, feed(null), 1690000000000);
    expect(w).toMatchObject({ kind: 'signed', label: 'Post signed price', status: 'waiting_for_round', window: { from: '1700000000', to: '1700000600' } });
    const r = round(1700000100);
    const [s] = await deriveSteps(project, coin(1), { daa: '1500' }, feed(r), 1700000200000);
    expect(s.status).toBe('ready');
    expect(s.plan.lock_time).toBe('1000');
    expect(s.plan.inputs[0].signature_script_hex).toContain('40' + r.signature);
    expect(nextOf(s.plan)).toMatchObject({ phase: '2', seen: '1700000100' });
  });

  it('refuses a round from another key or outside the window', async () => {
    const other = round(1700000100, hexToBytes('44'.repeat(32)));
    expect((await deriveSteps(project, coin(1), { daa: '1500' }, feed(other), 1700000200000))[0].plan).toBeUndefined();
    expect((await deriveSteps(project, coin(1), { daa: '1500' }, feed(round(1700000700)), 1700000800000))[0].status).toBe('no_round');
  });

  it('leaves published steps to their own rules and ignores unrelated covenants', async () => {
    const published = { ...project, record: { ...project.record, steps: [{ contract: 'Watch', entry: 'seal', fee: '2000000', budget: 60, outputs: [{ to: 'self', value: 'value - fee' }] }] } };
    expect(await deriveSteps(published, coin(0), { daa: '1500' }, feed(null), 1690000000000)).toEqual([]);
    expect((await deriveSteps(published, coin(2), { daa: '2500' }, feed(null), 1690000000000))[0].fee).toBe('2000000');
    const unrelated = { ...feed(null), latest: async () => ({ value: 1, ts: 2, message: 'other:1:2', signature: '00'.repeat(64), pubkey: pub }) };
    expect(await deriveSteps(project, coin(0), { daa: '1500' }, unrelated, 1690000000000)).toEqual([]);
  });

  it('reveals only the committed secret and finds one kept in this browser', async () => {
    expect(secretCommitOf(project, 'Watch', 'reveal')).toBe(commit);
    const [s] = await deriveSteps(project, coin(3), { daa: '2500' }, feed(null), 1690000000000);
    expect(s).toMatchObject({ kind: 'secret', label: 'Reveal', commit });
    expect(() => buildSecretStep(project, s, '55'.repeat(32), { daa: '2500' })).toThrow();
    const built = buildSecretStep(project, s, secret, { daa: '2500' });
    expect(built.next.phase).toBe('4');
    const store = memoryStore();
    await store.put('draft:secret:x', { kind: 'secret', secret });
    expect(await findKeptSecret(commit, store, { getItem: () => null })).toBe(secret);
    expect(await findKeptSecret(commit, memoryStore(), { getItem: k => k === 'covex:creator-secrets' ? JSON.stringify([{ secret, commit }]) : null })).toBe(secret);
    expect(await findKeptSecret('00'.repeat(32), store, { getItem: () => null })).toBe('');
  });

  it('fills a missing lock time on a keyless site transaction', async () => {
    const [s] = await deriveSteps(project, coin(0), { daa: '1500' }, feed(null), 1690000000000);
    const body = keylessBody(s.plan);
    body.transaction.lockTime = 0;
    expect(withEntryLock(project, body, [coin(0)]).transaction.lockTime).toBe(1000);
    const set = keylessBody({ ...s.plan, lock_time: '1200' });
    expect(withEntryLock(project, set, [coin(0)])).toBe(set);
  });

  it('checks with the engine before sending and never sends early', async () => {
    const [s] = await deriveSteps(project, coin(0), { daa: '1500' }, feed(null), 1690000000000);
    const calls = [];
    const txid = transactionIdFor(keylessBody(s.plan));
    const post = async b => { calls.push(!!b.check_only); return { ok: true, reply: b.check_only ? { checked: true, may_submit: true } : { accepted: true, submitted: true, tx_id: txid } }; };
    await expect(sendDerived(s, s.plan, { daa: '999' }, post)).rejects.toThrow();
    expect(calls).toEqual([]);
    expect((await sendDerived(s, s.plan, { daa: '1500' }, post)).txid).toBe(txid);
    expect(calls).toEqual([true, false]);
    await expect(sendDerived(s, s.plan, { daa: '1500' }, async () => ({ ok: true, reply: { checked: true, may_submit: false } }))).rejects.toThrow(/refused/);
  });
});
