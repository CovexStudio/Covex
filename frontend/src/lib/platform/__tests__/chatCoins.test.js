import { describe, expect, it, vi } from 'vitest';
import { chatApi } from '../chat/net.js';
import { apiUrl } from '../../apiBase.js';

// Public codec vector from multiparty/__tests__/kaspaAddress.test.js, with invented
// outpoints. No provider, network request, private key or transaction is involved.
const key = 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659';
const address = 'kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva';
const script = '20' + key + 'ac';
const txid = 'a7'.repeat(32);
const pid = '3b'.repeat(32);
function row(index = 0, amount = '20000000') {
  return {
    address,
    outpoint: { transactionId: txid, index },
    utxoEntry: {
      amount, blockDaaScore: '125512879', isCoinbase: false,
      scriptPublicKey: { scriptPublicKey: script, version: 0 },
    },
  };
}

const read = fetchImpl => chatApi(pid, { fetchImpl }).utxos(key);
const rows = list => read(async () => Response.json(list));
const raw = text => read(async () => new Response(text, { headers: { 'Content-Type': 'application/json' } }));

describe('Chat coin evidence', () => {
  it('only accepts an explicit complete empty list as empty', async () => {
    const fetchImpl = vi.fn(async () => Response.json([]));
    expect(await read(fetchImpl)).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledWith(apiUrl('/address/' + encodeURIComponent(address) + '/utxos'),
      expect.objectContaining({ cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' }));
  });

  it('preserves independent values and distinct indexes without rounding', async () => {
    const large = row(4294967295, '9007199254740993');
    large.utxoEntry.blockDaaScore = '9007199254740997';
    expect(await rows([row(), large])).toEqual([
      { txid, index: 4294967295, amount: '9007199254740993', daa: '9007199254740997' },
      { txid, index: 0, amount: '20000000', daa: '125512879' },
    ]);
  });

  it.each(['null', '{}', '{"error":"retry"}', '{"items":[]}', '[', '[null]', '[] trailing', ''])(
    'does not infer an empty address from %j', async text => {
      await expect(raw(text)).rejects.toThrow(/chat/i);
    });

  it.each([
    ['wrong key', x => { x.utxoEntry.scriptPublicKey.scriptPublicKey = '20' + '99'.repeat(32) + 'ac'; }],
    ['wrong address', x => { x.address += 'a'; }],
    ['missing address', x => { delete x.address; }],
    ['other network', x => { x.network = 'testnet'; }],
    ['stale observation', x => { x.stale = true; }],
    ['pending entry', x => { x.utxoEntry.pending = true; }],
    ['rolled back', x => { x.utxoEntry.isAccepted = false; }],
    ['different script version', x => { x.utxoEntry.scriptPublicKey.version = 2; }],
    ['missing script version', x => { delete x.utxoEntry.scriptPublicKey.version; }],
    ['ambiguous script', x => { x.utxoEntry.scriptPublicKey.script = '00'; }],
    ['covenant id', x => { x.utxoEntry.covenantId = 'c0'.repeat(32); }],
    ['authorizing input', x => { x.utxoEntry.authorizingInput = 0; }],
    ['missing coin type', x => { delete x.utxoEntry.isCoinbase; }],
    ['false-like coin type', x => { x.utxoEntry.isCoinbase = 0; }],
    ['missing amount', x => { delete x.utxoEntry.amount; }],
    ['missing score', x => { delete x.utxoEntry.blockDaaScore; }],
    ['unsafe score', x => { x.utxoEntry.blockDaaScore = '18446744073709551616'; }],
    ['unknown score', x => { x.utxoEntry.blockDaaScore = '0'; }],
    ['missing output index', x => { delete x.outpoint.index; }],
    ['string output index', x => { x.outpoint.index = '1'; }],
    ['invalid output index', x => { x.outpoint.index = -1; }],
    ['overflow output index', x => { x.outpoint.index = 4294967296; }],
    ['wrong transaction id length', x => { x.outpoint.transactionId = 'f'.repeat(63); }],
    ['wrong transaction id format', x => { x.outpoint.transactionId = 'z'.repeat(64); }],
    ['duplicate outpoint', x => { x.outpoint.index = 0; }],
    ['duplicate differs in case', x => { x.outpoint = { transactionId: txid.toUpperCase(), index: 0 }; }],
    ['conflicting amount', x => { x.amountSompi = '90000000'; }],
  ])('does not drop a bad row and present a partial total for %s', async (_label, change) => {
    const second = row(1, '17000123');
    change(second);
    await expect(rows([row(), second])).rejects.toThrow(/chat/i);
  });

  it('distinguishes coinbase funds from spendable or absent coins', async () => {
    const reward = row();
    reward.utxoEntry.isCoinbase = true;
    await expect(rows([reward])).rejects.toThrow(/coinbase/i);
    await expect(rows([reward, row(1)])).rejects.toThrow(/coinbase/i);
  });

  it.each(['0', '-1', '+8', '0005', '20.1', '3e7', ' 2000 ', '2900000000000000001', '18446744073709551616', true, null, 3000000])(
    'requires a canonical quoted positive mainnet amount, refusing %j', async value => {
      await expect(rows([row(0, value)])).rejects.toThrow(/chat/i);
    });

  it('checks the sum against the supply bound', async () => {
    await expect(rows([row(0, '2900000000000000000'), row(1, '1')])).rejects.toThrow(/chat/i);
  });

  it('rejects duplicate JSON keys, unsafe tokens and noninteger spellings before conversion', async () => {
    const good = JSON.stringify([row()]);
    for (const bad of [
      good.replace('"amount":', '"amou\\u006et":"45000000","amount":'),
      good.replace('"20000000"', '9007199254740993'),
      good.replace('"index":0', '"index":0.00000000000000001'),
      good.replace('"index":0', '"index":1.00000000000000001'),
      good.replace('"index":0', '"index":-0'),
    ]) await expect(raw(bad)).rejects.toThrow(/chat/i);
  });

  it.each([
    ['partial HTTP status', { status: 206 }],
    ['service failure', { status: 503 }],
    ['partial content', { headers: { 'Content-Range': 'items 0-0/2' } }],
    ['pagination', { headers: { Link: '</more>; rel="next"' } }],
    ['aged response', { headers: { Age: '75' } }],
    ['stale warning', { headers: { Warning: '110 cache "Response is stale"' } }],
    ['unrecognized content', { headers: { 'Content-Type': 'text/html' } }],
  ])('refuses %s without another request', async (_label, init) => {
    const fetchImpl = vi.fn(async () => Response.json([], init));
    await expect(read(fetchImpl)).rejects.toThrow(/chat/i);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('does not include a private error or address in the rejection', async () => {
    const error = await read(async () => { throw new Error('private: ' + address); }).catch(e => e);
    expect(error.message).toMatch(/chat/i);
    expect(error.message).not.toContain('private');
    expect(error.message).not.toContain(address);
  });
});

describe('Incomplete or uncertain chat reads', () => {
  it('refuses an unaccepted transaction even when the script and amount match', async () => {
    const entry = row();
    entry.utxoEntry.blockDaaScore = '18446744073709551615';
    await expect(rows([entry])).rejects.toThrow(/chat/i);
  });

  it('never sends a malformed key in the URL', async () => {
    const fetchImpl = vi.fn();
    const api = chatApi(pid, { fetchImpl });
    for (const invalid of [null, key + ' ', '0x' + key, [key], '00'.repeat(32)]) {
      await expect(api.utxos(invalid)).rejects.toThrow(/chat/i);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses a confirmed binding even when other outputs are ordinary', async () => {
    const bound = row(1);
    bound.utxoEntry.covenantId = 'c0'.repeat(32);
    bound.utxoEntry.authorizingInput = 1;
    await expect(rows([row(), bound])).rejects.toThrow(/covenant/i);
  });

  it('requires a canonical outpoint before constructing the deduplication key', async () => {
    const invalid = row();
    invalid.outpoint.transactionId = { toString: null };
    await expect(rows([invalid])).rejects.toThrow(/chat/i);
  });

  it('checks a declared body length even if a truncated prefix looks like an empty list', async () => {
    await expect(read(async () => Response.json([], { headers: { 'Content-Length': '420' } }))).rejects.toThrow(/chat/i);
    await expect(read(async () => Response.json([], { headers: { 'Content-Length': '2' } }))).resolves.toEqual([]);
  });

  it('allows the encoded content length to differ on a decompressed response', async () => {
    const headers = { 'content-length': '22', 'content-encoding': 'gzip', age: '0' };
    await expect(read(async () => Response.json([], { headers }))).resolves.toEqual([]);
  });

  it('stops reading an oversized body without accepting an apparent prefix', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode('[]' + ' '.repeat(2 * 1024 * 1024))); },
      cancel,
    });
    const data = new Response(stream, { headers: { 'content-type': 'application/json' } });
    await expect(read(async () => data)).rejects.toThrow(/chat/i);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('refuses a stalled response even when the body ignores abort', async () => {
    vi.useFakeTimers();
    try {
      const cancel = vi.fn();
      const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('[]')); }, cancel });
      const response = new Response(stream, { headers: { 'content-type': 'application/json' } });
      const fetchImpl = vi.fn(async () => response);
      const closed = expect(read(fetchImpl)).rejects.toThrow(/chat/i);
      await vi.advanceTimersByTimeAsync(20_001);
      await closed;
      expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(true);
      expect(cancel).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it.each([-10_000, 20_001])('refuses a stale clock after suspension (%i ms)', async delta => {
    vi.useFakeTimers();
    try {
      const pending = read(async () => {
        vi.setSystemTime(Date.now() + delta);
        return Response.json([]);
      });
      await expect(pending).rejects.toThrow(/chat/i);
    } finally { vi.useRealTimers(); }
  });

  it('refuses a stale or redirected response even if its body is well formed', async () => {
    const response = Response.json([]);
    Object.defineProperty(response, 'redirected', { value: true });
    await expect(read(async () => response)).rejects.toThrow(/chat/i);
    const headers = { date: new Date(Date.now() - 3_600_000).toUTCString() };
    await expect(read(async () => Response.json([], { headers }))).rejects.toThrow(/chat/i);
  });
});

describe('Stable chat coin selection', () => {
  it('keeps the same order across node replies, prioritizing larger amounts with exact ties', async () => {
    const low = row(0, '9007199254740992');
    const high = row(1, '9007199254740993');
    const earlier = row(2, '9007199254740992');
    earlier.outpoint.transactionId = '51'.repeat(32);
    const later = row(3, '9007199254740992');
    const first = await rows([low, high, earlier, later]);
    const second = await rows([earlier, high, later, low]);
    expect(first.map(coin => coin.index)).toEqual([1, 2, 0, 3]);
    expect(second).toEqual(first);
  });

  it('retains the ninth coin when one review can consume only eight', async () => {
    const list = Array.from({ length: 9 }, (_, i) => row(i, String(20000000 + i)));
    const result = await rows(list);
    expect(result.map(coin => coin.index)).toEqual([8, 7, 6, 5, 4, 3, 2, 1, 0]);
    expect(result.reduce((sum, coin) => sum + BigInt(coin.amount), 0n)).toBe(180000036n);
  });
});
