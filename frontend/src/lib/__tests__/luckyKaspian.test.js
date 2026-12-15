import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { bytesToHex } from '../redeemer/covenantRedeemer.js';
import {
  blake2b256, emptyBoard, filledCount, redeemRaffle, termsFrom, TICKETS, STATE_LEN, BOARD_PUSH_PREFIX,
} from '../luckyKaspian.js';
import { kitAddress, planTicket10Buy, publicKit, restTransaction, nextRoundKit } from '../luckyPlan.js';

const hall = readFileSync(fileURLToPath(new URL('../../components/LuckyHall.jsx', import.meta.url)), 'utf8');

describe('Lucky Kaspian 1 KAS buy', () => {
  it('keeps the P2SH redeem after Covex Wallet signs the buyer coins', () => {
    const key = new Uint8Array(32).fill(7);
    const terms = termsFrom(key, key, blake2b256('secret'), 565768305n);
    const board = emptyBoard();
    const live = kitAddress(publicKit(terms, board));
    const buyer = 'kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4';
    const plan = planTicket10Buy({
      board,
      terms,
      covenant: {
        txid: 'ab'.repeat(32),
        index: 0,
        amount: 200000000n,
        scriptHex: live.scriptHex,
      },
      utxos: [
        { txid: '11'.repeat(32), index: 0, amountSompi: '60000000' },
        { txid: '22'.repeat(32), index: 1, amountSompi: '60000000' },
      ],
      buyerAddress: buyer,
      secretHash: new Uint8Array(32).fill(3),
    });
    expect(TICKETS).toBe(50);
    expect(filledCount(board)).toBe(0);
    expect(plan.buyerIndexes).toEqual([1, 2]);
    expect(plan.fee).toBeGreaterThanOrEqual(2040800n);
    expect(plan.outputs[0].valueSompi).toBe(300000000n);
    expect(plan.inputs[0].signatureScriptHex.length).toBeGreaterThan(18000);
    expect(() => restTransaction(plan, [
      { index: 1, signature_hex: '11'.repeat(64) },
      { index: 2, signature_hex: '22'.repeat(64) },
    ])).not.toThrow();
    const rest = restTransaction(plan, [
      { index: 1, signature_hex: '11'.repeat(64) },
      { index: 2, signature_hex: '22'.repeat(64) },
    ]);
    expect(rest.transaction.inputs[0].signatureScript).toBe(plan.inputs[0].signatureScriptHex);
    expect(rest.transaction.inputs[1].signatureScript).toBe(`41${'11'.repeat(64)}01`);
    expect(rest.transaction.inputs[2].signatureScript).toBe(`41${'22'.repeat(64)}01`);
  });

  it('reconstructs the next lock with a 3208-byte board push, not the ten-seat header', () => {
    const key = new Uint8Array(32).fill(7);
    const terms = termsFrom(key, key, blake2b256('secret'), 565768305n);
    const redeem = redeemRaffle(emptyBoard(), terms);
    const hex = bytesToHex(redeem);
    expect(STATE_LEN).toBe(3208);
    expect([...BOARD_PUSH_PREFIX]).toEqual([0x4d, 0x88, 0x0c]);
    expect(hex.slice(0, 6)).toBe('4d880c');
    expect(hex).toContain('034d880c');
    expect(hex).not.toContain('034d8802');
    const live = kitAddress(publicKit(terms, emptyBoard()));
    const buyer = 'kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4';
    const plan = planTicket10Buy({
      board: emptyBoard(),
      terms,
      covenant: {
        txid: 'ab'.repeat(32),
        index: 0,
        amount: 200000000n,
        scriptHex: live.scriptHex,
      },
      utxos: [{ txid: '11'.repeat(32), index: 0, amountSompi: '200000000' }],
      buyerAddress: buyer,
      secretHash: new Uint8Array(32).fill(3),
    });
    const nextRedeem = redeemRaffle(plan.next, terms);
    expect(plan.outputs[0].scriptHex).toBe(kitAddress(publicKit(terms, plan.next)).scriptHex);
    expect(bytesToHex(nextRedeem).slice(0, 6)).toBe('4d880c');
  });

  it('opens a new empty board for the next round with a new commitment', () => {
    const key = new Uint8Array(32).fill(7);
    const terms = termsFrom(key, key, blake2b256('secret'), 565768305n);
    const first = publicKit(terms, emptyBoard());
    const next = nextRoundKit(terms, 565900000n, 'round-2');
    expect(next.creator).toBe(first.creator);
    expect(next.commitment).not.toBe(first.commitment);
    expect(kitAddress(next).address).not.toBe(kitAddress(first).address);
  });

  it('locks the next round on the same hall after payout', () => {
    expect(hall).toContain('startNextRound');
    expect(hall).toContain('waitForWalletUtxos');
    expect(hall).toContain('publishLiveLock');
    expect(hall).toContain('preferNewerKit');
    expect(hall).toContain('payerFromClick');
    expect(hall).toContain('HostedConfirmSheet');
    expect(hall).toContain('approved: true');
    expect(hall).toContain('recordLiveRaffleCoin');
    expect(hall).toContain('followLiveP2sh');
    expect(hall.indexOf('originTxId: pageId')).toBeGreaterThan(hall.indexOf('const live = Boolean'));
  });
});
