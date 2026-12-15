import { describe, expect, it } from 'vitest';
import { redeemSeeking, redeemJoined, joinWitness, signatureScript } from '../chessMachine.js';
import { colorCommit, PHASE } from '../chessPacked.js';
import { chessMatchFromRedeem, nextChessRedeemHex, statusFromChessPhase, walkChessMatch } from '../chessLiveWalk.js';

const KEY_W = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const KEY_B = Uint8Array.from({ length: 32 }, (_, i) => 80 + i);
const KEY_F = Uint8Array.from({ length: 32 }, (_, i) => 160 + (i % 16));
const SECRET = Uint8Array.from({ length: 32 }, (_, i) => 3 + i);
const NONCE = Uint8Array.from({ length: 32 }, (_, i) => 90 + i);
const ORIGIN = 'aa'.repeat(32);
const NEXT = 'bb'.repeat(32);

describe('chess live walk', () => {
  it('builds a seeking match from the origin redeem', () => {
    const opened = redeemSeeking({
      whiteKey: KEY_W, feeKey: KEY_F, stakeSompi: 100000000n, nowDaa: 12,
      colorCommit: colorCommit(SECRET),
    });
    const row = chessMatchFromRedeem({
      originTxId: ORIGIN,
      redeemHex: opened.redeem,
      address: opened.address,
      deployTx: ORIGIN,
    });
    expect(row.status).toBe('seeking');
    expect(row.stakeKas).toBe(1);
    expect(row.hostTx).toBe(ORIGIN);
    expect(row.hostP2sh).toBe(opened.address);
    expect(statusFromChessPhase(PHASE.COLOR)).toBe('color');
  });

  it('reads the next redeem from a join signature script', () => {
    const opened = redeemSeeking({
      whiteKey: KEY_W, feeKey: KEY_F, stakeSompi: 100000000n, nowDaa: 12,
      colorCommit: colorCommit(SECRET),
    });
    const joined = redeemJoined(opened.state, KEY_B, NONCE, 20);
    const sig = signatureScript(opened.redeem, joinWitness(joined.state));
    expect(nextChessRedeemHex(sig)).toBe(Buffer.from(joined.redeem).toString('hex'));
  });

  it('follows a join hop onto the color lock', async () => {
    const opened = redeemSeeking({
      whiteKey: KEY_W, feeKey: KEY_F, stakeSompi: 100000000n, nowDaa: 12,
      colorCommit: colorCommit(SECRET),
    });
    const joined = redeemJoined(opened.state, KEY_B, NONCE, 20);
    const sigHex = Buffer.from(signatureScript(opened.redeem, joinWitness(joined.state))).toString('hex');
    const row = await walkChessMatch({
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
    expect(row.status).toBe('color');
    expect(row.deployTx).toBe(NEXT);
    expect(row.hostTx).toBe(ORIGIN);
    expect(row.hostP2sh).toBe(joined.address);
  });
});
