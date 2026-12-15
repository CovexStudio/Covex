import { describe, expect, it } from 'vitest';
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

describe('live P2SH follow', () => {
  it('keeps the origin coin when that address still holds funds', async () => {
    const hop = await followLiveP2sh({
      originTxId: ORIGIN,
      originAddress: 'kaspa:porigin',
      fetchUtxos: async () => [{ txid: ORIGIN, amountSompi: '200000000' }],
      fetchTxs: async () => { throw new Error('should not list txs'); },
    });
    expect(hop).toEqual({
      txId: ORIGIN,
      address: 'kaspa:porigin',
      amountSompi: 200000000n,
      hop: 0,
    });
  });

  it('follows a ticket spend onto the next P2SH output', () => {
    const hop = pickContinuationOutput({
      transaction_id: NEXT,
      inputs: [{ previous_outpoint_hash: ORIGIN, previous_outpoint_index: 0 }],
      outputs: [
        { amount: 1200000000, script_public_key_address: 'kaspa:pnextlock' },
        { amount: 95254375, script_public_key_address: 'kaspa:qchange' },
      ],
    }, ORIGIN);
    expect(hop).toEqual({
      txId: NEXT,
      address: 'kaspa:pnextlock',
      amountSompi: 1200000000n,
    });
  });

  it('walks a second hop when the first continuation is spent', async () => {
    const hop = await followLiveP2sh({
      originTxId: ORIGIN,
      originAddress: 'kaspa:porigin',
      fetchUtxos: async (addr) => {
        if (addr === 'kaspa:pfinal') return [{ txid: 'cc'.repeat(32), amountSompi: '400000000' }];
        return [];
      },
      fetchTxs: async (addr) => {
        if (addr === 'kaspa:porigin') {
          return [{
            transaction_id: NEXT,
            inputs: [{ previous_outpoint_hash: ORIGIN, previous_outpoint_index: 0 }],
            outputs: [{ amount: 300000000, script_public_key_address: 'kaspa:pmid' }],
          }];
        }
        if (addr === 'kaspa:pmid') {
          return [{
            transaction_id: 'cc'.repeat(32),
            inputs: [{ previous_outpoint_hash: NEXT, previous_outpoint_index: 0 }],
            outputs: [{ amount: 400000000, script_public_key_address: 'kaspa:pfinal' }],
          }];
        }
        return [];
      },
    });
    expect(hop.hop).toBe(2);
    expect(hop.address).toBe('kaspa:pfinal');
    expect(hop.amountSompi).toBe(400000000n);
  });

  it('reads the hop from the address transaction list when the origin is empty', async () => {
    const hop = await followLiveP2sh({
      originTxId: `${ORIGIN}:0`,
      originAddress: 'kaspa:porigin',
      fetchUtxos: async (addr) => (
        addr === 'kaspa:pnextlock'
          ? [{ txid: NEXT, amountSompi: '1200000000' }]
          : []
      ),
      fetchTxs: async () => ([{
        transaction_id: NEXT,
        inputs: [{ previousOutpoint: { transactionId: ORIGIN, index: 0 } }],
        outputs: [
          { value: '1200000000', address: 'kaspa:pnextlock' },
        ],
      }]),
    });
    expect(hop.hop).toBe(1);
    expect(hop.address).toBe('kaspa:pnextlock');
    expect(hop.amountSompi).toBe(1200000000n);
    expect(hop.txId).toBe(NEXT);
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
