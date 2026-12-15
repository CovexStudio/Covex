import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { blake2b256, decodeRaffleRedeem, emptyBoard, filledCount, redeemRaffle, termsFrom, TICKETS } from '../ticket10.js';
import { publicKit, kitAddress, planTicket10Buy, restTransaction, nextRoundKit } from '../ticket10Plan.js';

const page = readFileSync(fileURLToPath(new URL('../../components/RaffleHall.jsx', import.meta.url)), 'utf8');

describe('ticket10 redeem', () => {
  it('compiles a ten-seat board under 4000 bytes', () => {
    const key = new Uint8Array(32).fill(7);
    const terms = termsFrom(key, key, blake2b256('secret'), 565768305n);
    const script = redeemRaffle(emptyBoard(), terms);
    expect(script.length).toBeGreaterThan(2000);
    expect(script.length).toBeLessThan(4000);
    expect(filledCount(emptyBoard())).toBe(0);
    expect(TICKETS).toBe(10);
  });

  it('puts the compiled redeem and disclosure on the live Details sheet', () => {
    expect(page).toContain('redeem_kind');
    expect(page).toContain('raffle_ten');
    expect(page).toContain('redeem_script_hex');
    expect(page).toContain('script_disclosure');
    expect(page).toContain('Send 2 KAS seed');
    expect(page).toContain('raffle-king');
    expect(page).toContain('Buy one ticket');
    expect(page).toContain('startNextRound');
    expect(page).toContain('Send 2 KAS for the next round');
    expect(page).toContain('waitForWalletUtxos');
    expect(page).toContain('publishLiveLock');
    expect(page).toContain('preferNewerKit');
    expect(page).not.toMatch(/10,?000 tickets/);
    expect(page).not.toMatch(/\b(odds|jackpot|casino|wager)\b/i);
    expect(page).toContain('walletTxJson');
    expect(page).toContain('payerFromClick');
    expect(page).toContain('HostedConfirmSheet');
    expect(page).toContain('approved: true');
    expect(page).toContain('recordLiveRaffleCoin');
    expect(page).toContain('followLiveP2sh');
    expect(page.indexOf('originTxId: pageId')).toBeGreaterThan(page.indexOf('const live = Boolean'));
    const interactive = readFileSync(fileURLToPath(new URL('../../pages/CovenantInteractive.jsx', import.meta.url)), 'utf8');
    expect(interactive).toContain('showSettledSpend');
    expect(interactive).toContain("['raffle', 'deadman']");
    const sheet = readFileSync(fileURLToPath(new URL('../../components/HostedConfirmSheet.jsx', import.meta.url)), 'utf8');
    expect(sheet).toContain('ticket-approval-popup');
    expect(sheet).toContain('Approve in Covex Wallet');
    expect(page).toContain('payerFor');
    expect(page).toContain('Wait for the live DAA tip');
    expect(page).toContain('Open Studio');
  });

  it('round-trips board and terms from the compiled redeem', () => {
    const key = new Uint8Array(32).fill(7);
    const fee = new Uint8Array(32).fill(9);
    const terms = termsFrom(key, fee, blake2b256('secret'), 565768305n);
    const board = emptyBoard();
    const script = redeemRaffle(board, terms);
    const decoded = decodeRaffleRedeem(script);
    expect(filledCount(decoded.board)).toBe(0);
    expect(Array.from(decoded.terms.creator)).toEqual(Array.from(key));
    expect(Array.from(decoded.terms.feeKey)).toEqual(Array.from(fee));
    expect(Array.from(decoded.terms.commitment)).toEqual(Array.from(terms.commitment));
    expect(decoded.terms.refundAfter).toBe(565768305n);
    const kit = publicKit(decoded.terms, decoded.board);
    expect(kitAddress(kit).address).toBe(kitAddress(publicKit(terms, board)).address);
  });

  it('pays a 10 KAS ticket from several smaller wallet coins', () => {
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
        { txid: '11'.repeat(32), index: 0, amountSompi: '400000000' },
        { txid: '22'.repeat(32), index: 1, amountSompi: '400000000' },
        { txid: '33'.repeat(32), index: 2, amountSompi: '300000000' },
      ],
      buyerAddress: buyer,
      secretHash: new Uint8Array(32).fill(3),
    });
    expect(plan.buyerIndexes.length).toBeGreaterThan(1);
    expect(plan.outputs[0].valueSompi).toBe(1200000000n);
    const paid = plan.inputs.slice(1).reduce((sum, input) => sum + BigInt(input.amountSompi), 0n);
    expect(paid).toBeGreaterThanOrEqual(1000000000n + plan.fee);
    const rest = restTransaction(plan, plan.buyerIndexes.map((index, i) => ({
      index,
      signature_hex: String(i + 1).repeat(2).slice(0, 2).repeat(64),
    })));
    expect(rest.transaction.inputs[0].signatureScript).toBe(plan.inputs[0].signatureScriptHex);
    expect(rest.transaction.inputs[0].signatureScript.length).toBeGreaterThan(4000);
    expect(plan.buyerIndexes).not.toContain(0);
    for (const index of plan.buyerIndexes) {
      expect(rest.transaction.inputs[index].signatureScript).toMatch(/^41[0-9a-f]{128}01$/);
    }
  });

  it('opens a new empty board for the next round with a new commitment', () => {
    const key = new Uint8Array(32).fill(7);
    const terms = termsFrom(key, key, blake2b256('secret'), 565768305n);
    const first = publicKit(terms, emptyBoard());
    const next = nextRoundKit(terms, 565900000n, 'round-2');
    const live = kitAddress(next);
    expect(filledCount({ slots: next.slots })).toBe(0);
    expect(next.creator).toBe(first.creator);
    expect(next.feeKey).toBe(first.feeKey);
    expect(next.commitment).not.toBe(first.commitment);
    expect(live.address).toMatch(/^kaspa:p/);
    expect(live.address).not.toBe(kitAddress(first).address);
  });
});
