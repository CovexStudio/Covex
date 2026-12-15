import { describe, expect, it } from 'vitest';
import { apiUrl } from './apiBase.js';
import { fetchUtxoWatch, readUtxoWatch } from './covenantStateWatch.js';

const AMOUNT_LOCK = 'aa20be1d559d79f2df9040597055373c1ce8a70f0e2ad721d2985b36b60f732ce6db87';
const TOUCH_LOCK = 'aa20f3790521c673f393780ba7e9616b45f593055d95d5d765b8edf3849f5b2ae6b487';
const OTHER_P2SH = `aa20${'ab'.repeat(32)}87`;
const LOCAL_ID = '07'.repeat(32);

function entry(script, amount = '1000') {
  return {
    utxoEntry: {
      amount,
      scriptPublicKey: { version: 0, scriptPublicKey: script },
    },
  };
}

describe('readUtxoWatch', () => {
  it('names the amount-state compile and does not treat the coin as node state', () => {
    const result = readUtxoWatch([entry(AMOUNT_LOCK, '1000')]);
    expect(result.rows[0].coin).toBe('1000');
    expect(result.sentence).toContain('amount-state program');
    expect(result.sentence).toContain('1000');
    expect(result.sentence).toContain('locking script');
    expect(result.sentence).toContain('not a covenant state field from the node');
    expect(result.sentence).not.toContain('not on this page');
    expect(result.sentence).not.toContain(LOCAL_ID);
  });

  it('accepts the output amount as a number without reading it as compiled state', () => {
    const result = readUtxoWatch([entry(AMOUNT_LOCK.toUpperCase(), 900)]);
    expect(result.rows[0].coin).toBe('900');
    expect(result.sentences[0]).toContain('state amount 1000');
    expect(result.sentences[0]).not.toContain('900');
  });

  it('names the touch worker locking script', () => {
    const result = readUtxoWatch([entry(`0000${TOUCH_LOCK}`, 1)]);
    expect(result.rows[0].coin).toBe('1');
    expect(result.sentence).toContain('touch worker');
    expect(result.sentence).toContain('locking script');
    expect(result.sentence).not.toContain('amount-state program');
    expect(result.sentence).not.toContain(LOCAL_ID);
  });

  it('says an unknown 35-byte P2SH hides its redeem', () => {
    const result = readUtxoWatch([entry(OTHER_P2SH, '50')]);
    expect(OTHER_P2SH.length).toBe(70);
    expect(result.sentence).toContain('This output is a P2SH lock');
    expect(result.sentence).toContain('the redeem is not on this page');
    expect(result.sentence).toContain('the state inside it is not visible');
  });

  it('rejects a script that is not one of these programs, even if a state field was invented beside it', () => {
    const row = entry('20' + '11'.repeat(32) + 'ac', 0);
    row.utxoEntry.covenantState = 1000;
    row.utxoEntry.covenantId = LOCAL_ID;
    const result = readUtxoWatch([row]);
    expect(result.sentence).toBe('This output is not one of these programs.');
    expect(result.sentence).not.toContain(LOCAL_ID);
  });

  it('lists one sentence per output', () => {
    const result = readUtxoWatch([
      entry(AMOUNT_LOCK, '1000'),
      entry(TOUCH_LOCK, '2'),
      entry('ac', '3'),
    ]);
    expect(result.sentences).toHaveLength(3);
    expect(result.sentence).toContain('amount-state program');
    expect(result.sentence).toContain('touch worker');
    expect(result.sentence).toContain('not one of these programs');
  });

  it('says when no outputs were listed', () => {
    expect(readUtxoWatch([]).sentence).toBe('No outputs were listed.');
    expect(readUtxoWatch(null).sentence).toBe('No outputs were listed.');
  });
});

describe('fetchUtxoWatch', () => {
  it('does not call fetch unless the address starts with kaspa:', async () => {
    let called = false;
    const result = await fetchUtxoWatch('qqnotanaddress', async () => {
      called = true;
      return { ok: true, json: async () => [] };
    });
    expect(called).toBe(false);
    expect(result.sentence).toContain('address starts with kaspa:');
  });

  it('says the index did not answer when the request fails', async () => {
    const result = await fetchUtxoWatch('kaspa:qqexample', async () => {
      throw new Error('offline');
    });
    expect(result.sentence).toContain('The index did not answer.');
  });

  it('says the index did not return outputs on a non-OK response', async () => {
    const result = await fetchUtxoWatch('kaspa:qqexample', async () => ({
      ok: false,
      status: 503,
      json: async () => {
        throw new Error('body should not be read');
      },
    }));
    expect(result.sentence).toContain('The index did not return outputs.');
  });

  it('reads the JSON array from the address utxo route', async () => {
    const address = 'kaspa:qqexample';
    const calls = [];
    const result = await fetchUtxoWatch(address, async (url) => {
      calls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => [entry(AMOUNT_LOCK, '1000'), entry(OTHER_P2SH, 4)],
      };
    });
    expect(calls).toEqual([apiUrl(`/address/${address}/utxos`)]);
    expect(result.sentences).toHaveLength(2);
    expect(result.sentence).toContain('amount-state program');
    expect(result.sentence).toContain('P2SH lock');
    expect(result.rows[1].coin).toBe('4');
  });

  it('does not treat a non-array body as outputs', async () => {
    const result = await fetchUtxoWatch('kaspa:qqexample', async () => ({
      ok: true,
      json: async () => ({ utxoEntry: entry(AMOUNT_LOCK).utxoEntry }),
    }));
    expect(result.sentence).toContain('The index did not return outputs.');
  });
});
