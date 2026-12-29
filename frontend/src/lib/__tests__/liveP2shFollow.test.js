import { encodeKaspaAddress, ADDRESS_VERSION } from '../multiparty/kaspaAddress.js';
import { p2shScript } from '../pageOutpoint.js';
import { describe, expect, it, vi } from 'vitest';
import { watchObservedRead } from '../observedRead.js';
import {
  dataPushesHex,
  followLiveP2sh,
  lastDataPushHex,
  liveReadingWithFollow,
  pickContinuationOutput,
  redeemHexFromP2shSignatureScript,
} from '../liveP2shFollow.js';

const ORIGIN = 'aa'.repeat(32);
const NEXT = 'bb'.repeat(32);

function lock(byte) {
  const hash = new Uint8Array(32).fill(byte);
  return encodeKaspaAddress(hash, { version: ADDRESS_VERSION.SCRIPT_HASH });
}
function coin(txid, index, address, amountSompi) {
  return { txid, index, amountSompi, scriptHex: p2shScript(address) };
}
const address = lock(1);
const middle = lock(2);
const final = lock(3);
const LAST = 'cc'.repeat(32);
const tx = {
  transaction_id: NEXT,
  inputs: [{ previous_outpoint_hash: ORIGIN, previous_outpoint_index: 3, signature_script: '064d0300112233' }],
  outputs: [
    { amount: 95254375, script_public_key_address: 'kaspa:qchange' },
    { amount: 300000000, script_public_key_address: middle },
  ],
};

describe('live P2SH follow', () => {
  it('rereads the exact spend and successor once on reconnect and discards a replaced coin', async () => {
    vi.useFakeTimers();
    const host = new EventTarget();
    const page = new EventTarget();
    const reports = [];
    let moved = false;
    let replaced = false;
    const fetchTxs = vi.fn(async () => [tx]);
    const fetchUtxos = vi.fn(async addr => addr === address
      ? (moved ? [] : [coin(ORIGIN, 3, address, '200000000')])
      : [coin(NEXT, 1, middle, replaced ? '1' : '300000000')]);
    const stop = watchObservedRead(signal => followLiveP2sh({
      originTxId: ORIGIN, originIndex:3, originAddress:address, signal, fetchTxs, fetchUtxos,
    }), result => reports.push(result), { host, page, interval:1000, timeout:500 });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(reports.at(-1).value.txId).toBe(ORIGIN);
      host.dispatchEvent(new Event('offline'));
      expect(reports.at(-1).status).toBe('unavailable');
      moved = true;
      host.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
      host.dispatchEvent(new Event('online'));
      host.dispatchEvent(new Event('pageshow'));
      await vi.advanceTimersByTimeAsync(0);
      expect(reports.at(-1).value).toEqual({ txId:NEXT,index:1,address:middle,amountSompi:300000000n,hop:1 });
      expect(fetchUtxos.mock.calls.map(([addr]) => addr)).toEqual([address, address, middle]);
      expect(fetchTxs).toHaveBeenCalledOnce();
      replaced = true;
      await vi.advanceTimersByTimeAsync(1000);
      expect(reports.at(-1).value).toBeNull();
    } finally { stop(); vi.useRealTimers(); }
  });

  it('refuses contradictory status, transaction IDs and successor fields after a reconnect', async () => {
    const next = tx.outputs[1];
    const read = row => followLiveP2sh({
      originTxId: ORIGIN, originIndex:3, originAddress:address,
      fetchUtxos: async addr => addr === middle ? [coin(NEXT,1,middle,'300000000')] : [],
      fetchTxs: async () => [row],
    });
    const output = patch => ({ ...tx, outputs:[tx.outputs[0],{ ...next,...patch }] });
    const matching = output({ value:'300000000', address:middle, scriptHex:p2shScript(middle) });
    expect((await read({ ...matching, transactionId:NEXT.toUpperCase(), is_accepted:true })).txId).toBe(NEXT);
    for (const row of [
      { ...tx, is_accepted:'false' }, { ...tx, isAccepted:0 }, { ...tx, transactionId:LAST },
      output({ value:1 }), output({ address:final }), output({ scriptPublicKey:{version:1,scriptPublicKey:p2shScript(middle)} }),
      output({ script_public_key:p2shScript(middle), scriptHex:p2shScript(final) }),
    ]) expect(await read(row)).toBeNull();
  });

  it('denies a bounded exact outpoint read if the local wall clock moved backwards', async () => {
    vi.useFakeTimers();
    try {
      const reading = await followLiveP2sh({
        originTxId:ORIGIN, originIndex:3, originAddress:address,
        fetchUtxos: async () => {
          vi.setSystemTime(Date.now()-10000);
          return [coin(ORIGIN,3,address,'200000000')];
        },
      });
      expect(reading).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('reads only the recorded outpoint, regardless of other payments or row order', async () => {
    const hop = await followLiveP2sh({
      originTxId: ORIGIN, originAddress: address,
      fetchUtxos: async () => [coin(NEXT, 0, address, '900000000'), coin(ORIGIN, 0, address, '200000000')],
      fetchTxs: async () => { throw new Error('should not list txs'); },
    });
    expect(hop).toEqual({ txId: ORIGIN, index: 0, address, amountSompi: 200000000n, hop: 0 });
  });

  it('requires an exact previous index and never copies its redeem into a successor', () => {
    expect(pickContinuationOutput(tx, ORIGIN)).toBeNull();
    expect(pickContinuationOutput(tx, ORIGIN + ':3')).toEqual({
      txId: NEXT, index: 1, address: middle, amountSompi: 300000000n,
    });
    expect(pickContinuationOutput({ ...tx, inputs: [{ previous_outpoint_hash: ORIGIN, index: 0 }] }, ORIGIN)).toBeNull();
    expect(pickContinuationOutput({ ...tx, outputs: [...tx.outputs, { amount: 999999999, address }] }, ORIGIN + ':3')).toBeNull();
    for (const change of [{ amount: 1.5 }, { index: '9' }, { script_public_key: p2shScript(address) }, { address: 'kaspa:pinvalid', script_public_key_address: null }]) {
      expect(pickContinuationOutput({ ...tx, outputs: [{ ...tx.outputs[1], ...change }] }, ORIGIN + ':3')).toBeNull();
    }
  });

  it('walks an exact second hop even with unrelated deposits and a nonzero index', async () => {
    const hop = await followLiveP2sh({
      originTxId: ORIGIN, originIndex: 3, originAddress: address,
      fetchUtxos: async addr => addr === final ? [coin(LAST, 0, final, '400000000')] : [coin(ORIGIN, 1, addr, 200000000)],
      fetchTxs: async addr => addr === address ? [tx] : [{
        transaction_id: LAST,
        inputs: [{ previousOutpoint: { transactionId: NEXT, index: 1 } }],
        outputs: [{ value: '400000000', address: final }],
      }],
    });
    expect(hop).toEqual({ txId: LAST, index: 0, address: final, amountSompi: 400000000n, hop: 2 });
  });

  it('returns no candidate for ambiguous, unavailable, reorged or stale data', async () => {
    const read = (rows, history = [tx]) => followLiveP2sh({
      originTxId: ORIGIN + ':3', originAddress: address,
      fetchUtxos: async addr => addr === middle ? rows : [],
      fetchTxs: async () => history,
    });
    const good = coin(NEXT, 1, middle, '300000000');
    expect((await read([good])).hop).toBe(1);
    expect(await read([good, good])).toBeNull();
    expect(await read([good], [tx, { ...tx, transaction_id: LAST }])).toBeNull();
    expect(await read([good], [{ ...tx, is_accepted: false }])).toBeNull();
    for (const change of [{ index: 0 }, { txid: ORIGIN }, { amountSompi: 9 }, { reorged: true }, { pending: true }, { scriptHex: '' }]) {
      expect(await read([{ ...good, ...change }])).toBeNull();
    }
    let signal;
    expect(await followLiveP2sh({ originTxId: ORIGIN, originAddress: address, timeoutMs: 8,
      fetchUtxos: (_, s) => { signal = s; return new Promise(() => {}); } })).toBeNull();
    expect(signal.aborted).toBe(true);
  });

  it('ignores malformed or truncated data pushes, including overflowing PUSHDATA4 lengths', () => {
    for (const hex of ['01014effffffff', '01014d0100', '01zz']) expect(dataPushesHex(hex)).toEqual([]);
  });

  it('reads the redeem as the last data push of a P2SH signature script', () => {
    const redeem = '4d0300112233';
    const sig = `20${'aa'.repeat(32)}20${'bb'.repeat(32)}010106${redeem}`;
    expect(dataPushesHex(sig)[0]).toHaveLength(64);
    expect(lastDataPushHex(sig)).toBe(redeem);
    expect(redeemHexFromP2shSignatureScript(sig)).toBe(redeem);
  });

  it('uses the continuation reading so a ticket hop is not SPENT', () => {
    const reading = liveReadingWithFollow(
      { tx_id: ORIGIN, address: 'kaspa:porigin' },
      { 'kaspa:porigin': { status: 'ok', sompi: 0, kas: 0 } },
      { [ORIGIN]: { txId: NEXT, address: 'kaspa:pnextlock', kas: 12 } },
    );
    expect(reading).toEqual({ status: 'ok', sompi: 1200000000, kas: 12 });
  });
});
