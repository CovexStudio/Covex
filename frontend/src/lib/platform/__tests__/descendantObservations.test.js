import { describe, expect, it, vi } from 'vitest';
import { withDescendantObservations } from '../descendantCoins.js';
import { p2shSpkHex, hexToBytes } from '../codec.js';

let serial = 1;
function fixture() {
  const txid = (serial++).toString(16).padStart(64, '0');
  const covenant = 'a'.repeat(64);
  const redeem = '510068';
  const row = { txid, index: 0, address: 'kaspa:child', value: 100000000, covenant_id: covenant, unspent: true, redeem_hex: redeem, descendant: true };
  const utxo = {
    address: row.address,
    outpoint: { transactionId: txid, index: 0 },
    utxoEntry: {
      amount: String(row.value), blockDaaScore: '626927371', covenantId: covenant,
      scriptPublicKey: { scriptPublicKey: p2shSpkHex(hexToBytes(redeem)), version: 0 },
    },
  };
  return { row, utxo };
}

describe('timing of live descendant coins', () => {
  it('returns the exact node DAA and observation and reuses the verified result', async () => {
    const { row, utxo } = fixture();
    const reader = vi.fn(async () => [utxo]);
    const [got] = await withDescendantObservations([row], reader);
    expect(got).toMatchObject({
      ...row, daa: 626927371, daa_score: '626927371',
      observation: { txid: row.txid, index: 0, value_sompi: '100000000', block_daa_score: '626927371', script_public_key_hex: utxo.utxoEntry.scriptPublicKey.scriptPublicKey },
    });
    expect(row).not.toHaveProperty('daa');
    expect(await withDescendantObservations([row], reader)).toEqual([got]);
    expect(reader).toHaveBeenCalledTimes(1);
  });

  it('reads coins at the same address once', async () => {
    const a = fixture(), b = fixture();
    const reader = vi.fn(async () => [a.utxo, b.utxo]);
    const got = await withDescendantObservations([a.row, b.row], reader);
    expect(got.map((r) => r.daa)).toEqual([626927371, 626927371]);
    expect(reader).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['transaction', (u) => { u.outpoint.transactionId = 'f'.repeat(64); }],
    ['index', (u) => { u.outpoint.index = 1; }],
    ['amount', (u) => { u.utxoEntry.amount = '1'; }],
    ['script', (u) => { u.utxoEntry.scriptPublicKey.scriptPublicKey = '51'; }],
    ['covenant', (u) => { u.utxoEntry.covenantId = 'b'.repeat(64); }],
    ['zero DAA', (u) => { u.utxoEntry.blockDaaScore = '0'; }],
    ['missing DAA', (u) => { delete u.utxoEntry.blockDaaScore; }],
  ])('leaves the coin visible without timing when %s does not match', async (_, change) => {
    const { row, utxo } = fixture();
    change(utxo);
    expect(await withDescendantObservations([row], async () => [utxo])).toEqual([row]);
  });

  it('keeps coins visible after a failed read and retries next time', async () => {
    const { row, utxo } = fixture();
    expect(await withDescendantObservations([row], async () => { throw new Error('offline'); })).toEqual([row]);
    expect((await withDescendantObservations([row], async () => [utxo]))[0].daa).toBe(626927371);
  });

  it('returns visible coins when the node read does not finish in time', async () => {
    const { row } = fixture();
    expect(await withDescendantObservations([row], () => new Promise(() => {}), { timeoutMs: 10 })).toEqual([row]);
  });
});
