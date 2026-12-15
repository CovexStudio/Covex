import { describe, expect, it } from 'vitest';
import { redeemSeeking, redeemJoined, hopWitness, signatureScript } from '../tttMachine.js';
import { PHASE } from '../tttPacked.js';
import {
  fetchTttOrigin,
  nextTttRedeemHex,
  statusFromPhase,
  tttMatchFromRedeem,
  walkTttMatch,
} from '../tttLiveWalk.js';

const X = new Uint8Array(32); X[0] = 7;
const O = new Uint8Array(32); O[0] = 9;
const ORIGIN = 'aa'.repeat(32);
const NEXT = 'bb'.repeat(32);

describe('ttt live walk', () => {
  it('reads redeem from the wrapped covenant detail', async () => {
    const origin = await fetchTttOrigin(ORIGIN, async () => ({
      ok: true,
      json: async () => ({
        covenant: {
          redeem_script_hex: 'aa',
          p2sh_address: 'kaspa:pgrid',
        },
      }),
    }));
    expect(origin).toEqual({
      originTxId: ORIGIN,
      originAddress: 'kaspa:pgrid',
      originRedeemHex: 'aa',
    });
  });

  it('builds a seeking match from the origin redeem', () => {
    const opened = redeemSeeking({ xKey: X, stakeSompi: 100000000n, nowDaa: 12 });
    const row = tttMatchFromRedeem({
      originTxId: ORIGIN,
      redeemHex: opened.redeem,
      address: opened.address,
      deployTx: ORIGIN,
    });
    expect(row.status).toBe('seeking');
    expect(row.stakeKas).toBe(1);
    expect(row.hostTx).toBe(ORIGIN);
    expect(row.hostP2sh).toBe(opened.address);
    expect(row.o).toBe(null);
    expect(statusFromPhase(PHASE.LIVE)).toBe('live');
    expect(statusFromPhase(PHASE.HOUSE)).toBe('house');
  });

  it('reads the next redeem from a hop signature script', () => {
    const opened = redeemSeeking({ xKey: X, stakeSompi: 100000000n, nowDaa: 12 });
    const joined = redeemJoined(opened.state, O, 20);
    const sig = signatureScript(opened.redeem, hopWitness(joined.state));
    const nextHex = nextTttRedeemHex(sig);
    expect(nextHex).toBe(Buffer.from(joined.redeem).toString('hex'));
  });

  it('stays on the origin coin while that address still holds funds', async () => {
    const opened = redeemSeeking({ xKey: X, stakeSompi: 100000000n, nowDaa: 12 });
    const row = await walkTttMatch({
      originTxId: ORIGIN,
      originAddress: opened.address,
      originRedeemHex: opened.redeem,
      fetchUtxos: async () => [{ txid: ORIGIN, amountSompi: '100000000' }],
      fetchTxs: async () => { throw new Error('should not list txs'); },
    });
    expect(row.deployTx).toBe(ORIGIN);
    expect(row.status).toBe('seeking');
  });

  it('follows a join hop onto the live lock', async () => {
    const opened = redeemSeeking({ xKey: X, stakeSompi: 100000000n, nowDaa: 12 });
    const joined = redeemJoined(opened.state, O, 20);
    const sig = signatureScript(opened.redeem, hopWitness(joined.state));
    const sigHex = Buffer.from(sig).toString('hex');
    const row = await walkTttMatch({
      originTxId: ORIGIN,
      originAddress: opened.address,
      originRedeemHex: opened.redeem,
      fetchUtxos: async (addr) => {
        if (addr === joined.address) return [{ txid: NEXT, amountSompi: '200000000' }];
        return [];
      },
      fetchTxs: async (addr) => {
        if (addr !== opened.address) return [];
        return [{
          transaction_id: NEXT,
          inputs: [{
            previous_outpoint_hash: ORIGIN,
            previous_outpoint_index: 0,
            signature_script: sigHex,
          }],
          outputs: [{ amount: 200000000, script_public_key_address: joined.address }],
        }];
      },
    });
    expect(row.status).toBe('live');
    expect(row.deployTx).toBe(NEXT);
    expect(row.hostTx).toBe(ORIGIN);
    expect(row.hostP2sh).toBe(joined.address);
    expect(row.stateHex).toHaveLength(192);
  });
});
