import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { schnorr } from '@noble/curves/secp256k1';
import { describe, expect, it } from 'vitest';
import {
  DAY_DAA,
  EVENT_SHAPES,
  KEEP_BPS_DEFAULT,
  LISTED_FEE_BPS,
  PRICE_LINE_E8,
  eventSettings,
  eventTerminalRows,
  feeSentence,
  formatFeePercent,
  formatUsdFromE8,
  guessCloseDaa,
  listMatches,
  rowsFromGameIndex,
  ownerClaimSompi,
  resolveFeeBps,
  eventDeposit,
  eventDepositRecord,
  eventDepositPlan,
  eventDepositPlanSentence,
  eventDepositInputs,
  eventDepositInputsSentence,
  eventReceiptList,
  eventPageView,
  eventStateRead,
  eventStatusSentence,
  eventReceiptSentence,
  eventMatchRead,
  eventMatchSentence,
  eventPayQuote,
  eventPaySentence,
  eventNearestCent,
  eventGuessCloser,
  eventGuessCloserSentence,
  eventMatchMove,
  eventMatchMoveSentence,
  eventMatchJoin,
  eventMatchJoinSentence,
  eventMatchJoinInputs,
  eventMatchJoinInputsSentence,
  eventReceiptInputs,
  eventReceiptInputsSentence,
  eventMatchStateInputs,
  eventMatchStateInputsSentence,
  eventMatchClaimInputs,
  eventMatchClaimInputsSentence,
  eventGuessOneInputs,
  eventGuessOneInputsSentence,
  eventLineClockInputs,
  eventLineClockInputsSentence,
  eventOwnerCoins,
  eventOwnerCoinsSentence,
  eventMatchClaim,
  eventMatchClaimSentence,
  eventMatchRefund,
  eventMatchRefundSentence,
  eventMatchResign,
  eventMatchResignSentence,
  eventMatchTimeout,
  eventMatchTimeoutSentence,
  eventMatchCancel,
  eventMatchCancelSentence,
  eventMatchFeeClaim,
  eventMatchFeeClaimSentence,
  eventGuessFeeClaim,
  eventGuessFeeClaimSentence,
  eventGuessFinalize,
  eventGuessFinalizeSentence,
  eventGuessRelease,
  eventGuessReleaseSentence,
  eventGuessSeal,
  eventGuessSealSentence,
  eventGuessAttest,
  eventGuessAttestSentence,
  eventLineClose,
  eventLineCloseSentence,
  eventLinePropose,
  eventLineProposeSentence,
  eventLineFinal,
  eventLineFinalSentence,
  eventLineRefund,
  eventLineRefundSentence,
  eventLinePayCoin,
  eventLinePayCoinSentence,
  eventReceiptMove,
  eventReceiptMoveSentence,
  TIC_OWNER_SENTENCE,
  GUESS_OWNER_SENTENCE,
  OWNER_CLAIM_SENTENCE,
  formatUnitsKas,
  DEPOSIT_SENTENCE,
  GUESS_POOL_SENTENCE,
  LINE_RECEIPT_SENTENCE,
  GUESS_RECEIPT_SENTENCE,
  RECEIPT_LIST_SENTENCE,
  GUESS_MAX_CENTS,
} from '../eventBoard.js';

const BANNED = /\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|stake|gate)\b|[\u2013\u2014]/i;
const A = '11'.repeat(32);
const B = '22'.repeat(32);
const C = '33'.repeat(32);
const T = 'aa'.repeat(32);

describe('event rules', () => {
  it('uses a 24 hour close at 10 blocks a second', () => {
    expect(DAY_DAA).toBe(864000);
    expect(guessCloseDaa(864000)).toBe(0n);
    expect(guessCloseDaa(900000)).toBe(36000n);
    expect(guessCloseDaa(863999)).toBeNull();
    expect(guessCloseDaa('nope')).toBeNull();
  });

  it('sets the listed line at 3 cents and the listed fee at 2 percent', () => {
    expect(PRICE_LINE_E8).toBe(3000000);
    expect(formatUsdFromE8(PRICE_LINE_E8)).toBe('$0.03');
    expect(LISTED_FEE_BPS).toBe(200);
    expect(formatFeePercent(200)).toBe('2%');
    expect(formatFeePercent(0)).toBe('0%');
    expect(formatFeePercent(50)).toBe('0.5%');
    expect(formatFeePercent(5000)).toBe('50%');
    expect(formatFeePercent(5001)).toBe('');
    expect(resolveFeeBps({ fee_percent: 0 })).toBe(0);
    expect(resolveFeeBps({ fee_percent: 2 })).toBe(200);
    expect(resolveFeeBps({ fee_percent: 50 })).toBe(5000);
    expect(resolveFeeBps({ fee_percent: 51 })).toBeNull();
    expect(resolveFeeBps({ fee_percent: '  ' })).toBeNull();
    expect(resolveFeeBps({ fee_percent: ' 2 ' })).toBe(200);
    expect(resolveFeeBps({ feeBps: 200, fee_percent: 0 })).toBe(200);
    expect(resolveFeeBps({})).toBeNull();
    const percentRows = eventTerminalRows({ shape: 'price_line', fee_percent: 0, keepBps: 2500, thresholdE8: 3000000 });
    expect(percentRows.find((row) => row.label === 'Creator fee').value).toContain('0% is written on this page.');
  });

  it('lets the owner claim at most 99 percent and never empty a coin', () => {
    expect(ownerClaimSompi(0n)).toEqual({ claim: 0n, leave: 0n });
    expect(ownerClaimSompi(1n)).toEqual({ claim: 0n, leave: 1n });
    expect(ownerClaimSompi(100n)).toEqual({ claim: 99n, leave: 1n });
    expect(ownerClaimSompi(10000n)).toEqual({ claim: 9900n, leave: 100n });
    const twoKas = ownerClaimSompi(200000000n);
    expect(twoKas.leave).toBe(2000000n);
    expect(twoKas.claim + twoKas.leave).toBe(200000000n);
    expect(twoKas.leave > 0n).toBe(true);
  });

  it('writes the price line, the safety net, the guess close, and a zero fee', () => {
    const line = eventSettings({ shape: 'price_line', feeBps: 200 });
    expect(line.thresholdE8).toBe(PRICE_LINE_E8);
    expect(line.keepBps).toBe(KEEP_BPS_DEFAULT);
    expect(line.art).toBe('needle');
    const rows = eventTerminalRows({ shape: 'price_line', feeBps: '0' });
    const text = rows.map((row) => `${row.label} ${row.value}`).join('\n');
    expect(text).toMatch(/0%/);
    expect(text).toMatch(/\$0\.03/);
    expect(text).toMatch(/keeps 25%/);
    expect(text).toMatch(/one fee vault/);
    expect(text).toMatch(/redeem actually checks/);
    expect(text).not.toMatch(BANNED);
    const guess = eventTerminalRows({ shape: 'price_guess', feeBps: 200, attestDaa: 1_000_000 });
    expect(guess.find((row) => row.label === 'Guess close').value).toMatch(/136000/);
    expect(guess.map((row) => row.value).join('\n')).not.toMatch(BANNED);
  });

  it('lists many coins of one script, and keeps one coin once', () => {
    expect(EVENT_SHAPES).toEqual(['price_line', 'price_guess', 'chess', 'tictactoe', 'matched']);
    const listed = listMatches([
      { covenantId: A, templateHash: T, status: 'waiting', openedDaa: 4, deposit: 100000000 },
      { covenantId: B, templateHash: T, status: 'active', openedDaa: 9, deposit: 100000000 },
      { covenantId: A, templateHash: T, status: 'live', openedDaa: 1 },
      { covenantId: C, templateHash: 'bb'.repeat(32), status: 'waiting', openedDaa: 8 },
      { id: 'not-a-coin', templateHash: T, status: 'waiting' },
    ], T);
    expect(listed.waiting.map((row) => row.covenantId)).toEqual([A]);
    expect(listed.live.map((row) => row.covenantId)).toEqual([B]);
    expect(listed.ended).toEqual([]);
    const chess = eventTerminalRows({ shape: 'chess', fee_bps: 200 });
    expect(chess.find((row) => row.label === 'Matches').value).toMatch(/Another coin of the same script/);
    expect(feeSentence(200)).not.toMatch(BANNED);
  });

  it('reads a chess game index row and skips a spent opening', () => {
    const games = [
      { covenant_id: A, status: 'waiting', deposit_sompi: 100000000 },
      { covenant_id: B, status: 'opening_spent', deposit_sompi: 200000000 },
      { covenant_id: 'short', status: 'waiting', deposit_sompi: 1 },
      { covenant_id: C, status: 'live', deposit_sompi: 100000000 },
    ];
    const rows = rowsFromGameIndex(games);
    expect(rows.map((row) => row.covenantId)).toEqual([A, C]);
    const listed = listMatches(rows, T);
    expect(listed.waiting.map((row) => row.covenantId)).toEqual([A]);
    expect(listed.waiting[0].deposit).toBe(100000000);
    expect(listed.live.map((row) => row.covenantId)).toEqual([C]);
    const direct = listMatches([{ covenant_id: A, deposit_sompi: 50000000, status: 'waiting' }], T);
    expect(direct.waiting[0].deposit).toBe(50000000);
  });

  it('quotes a deposit without sending KAS', () => {
    const line = eventDeposit({
      shape: 'price_line',
      amountUnits: 100,
      coinSompi: 200000000n,
      poolUnits: 0,
    });
    expect(line).toEqual({
      amountUnits: 100n,
      addedSompi: 100000000n,
      receiptSompi: 50000000n,
      nextCoinSompi: 300000000n,
    });
    expect(eventDeposit({ shape: 'price_line', amountUnits: 99, coinSompi: 0n })).toBeNull();
    const high = eventDeposit({ shape: 'price_line', amountUnits: 10000001, coinSompi: 0n });
    expect(high).toEqual({
      amountUnits: 10000001n,
      addedSompi: 10000001000000n,
      receiptSompi: 50000000n,
      nextCoinSompi: 10000001000000n,
    });
    expect(eventDeposit({ shape: 'price_guess', amountUnits: 10000001, coinSompi: 0n, poolUnits: 0 })).toBeNull();
    expect(eventDeposit({ shape: 'price_guess', amountUnits: 10000000, coinSompi: 0n, poolUnits: 0 }).amountUnits).toBe(10000000n);
    expect(eventDeposit({ shape: 'price_line', amountUnits: 9223372036855n, coinSompi: 0n })).toBeNull();
    const edge = eventDeposit({ shape: 'price_line', amountUnits: 9223372036854n, coinSompi: 0n });
    expect(edge.addedSompi).toBe(9223372036854000000n);
    expect(edge.nextCoinSompi).toBe(9223372036854000000n);
    expect(eventDeposit({ shape: 'price_line', amountUnits: 100n, coinSompi: 9223372036854775807n })).toBeNull();
    expect(eventDeposit({ shape: 'price_line', amountUnits: 100, coinSompi: 50000000n, poolUnits: 100 })).toBeNull();
    expect(eventDeposit({ shape: 'chess', amountUnits: 100, coinSompi: 0n })).toBeNull();
    const guess = eventDeposit({ shape: 'price_guess', amountUnits: '100', coinSompi: '0', poolUnits: '0' });
    expect(guess.addedSompi).toBe(100000000n);
    expect(guess.receiptSompi).toBe(50000000n);
    expect(eventDeposit({ shape: 'price_guess', amountUnits: 100, coinSompi: 200000000n, poolUnits: 0 })).toBeNull();
    const rows = eventTerminalRows({ shape: 'price_guess', feeBps: 200, attestDaa: 1_000_000 });
    expect(rows.find((row) => row.label === 'Deposit').value).toBe(DEPOSIT_SENTENCE);
    expect(rows.find((row) => row.label === 'Pool').value).toBe(GUESS_POOL_SENTENCE);
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
    expect(DEPOSIT_SENTENCE).toMatch(/0\.5 KAS/);
    expect(DEPOSIT_SENTENCE).toMatch(/does not send KAS/);
  });

  it('refuses a deposit when the supplied fee is outside 0 through 5000', () => {
    const base = { shape: 'price_line', amountUnits: 100, coinSompi: 0n };
    expect(eventDeposit({ ...base, feeBps: 5001 })).toBeNull();
    expect(eventDeposit({ ...base, fee_bps: 5001 })).toBeNull();
    expect(eventDeposit({ ...base, feeBps: 5000 }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...base, feeBps: 0 }).addedSompi).toBe(100000000n);
    expect(eventDeposit(base).addedSompi).toBe(100000000n);
    expect(eventDeposit({ ...base, feeBps: '' }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...base, feeBps: 5001, coinFeeBps: 200 }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...base, feeBps: 200, coinFeeBps: 5001 })).toBeNull();
    expect(eventDeposit({ ...base, fee_bps: 200, coin_fee_bps: 0 }).addedSompi).toBe(100000000n);
    expect(eventDeposit({
      shape: 'price_guess',
      amountUnits: 100,
      coinSompi: 0n,
      poolUnits: 0,
      feeBps: 5001,
    })).toBeNull();
    const line = {
      shape: 'price_line',
      side: 0,
      amountUnits: 100,
      coinSompi: 200000000,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      receiptTemplate: T,
      owner: A,
      walletSompi: 150000000,
    };
    expect(eventDepositPlan({ ...line, feeBps: 5001 })).toBeNull();
    expect(eventDepositPlan({ ...line, feeBps: 5000 }).accepted).toBe(true);
    expect(eventDepositPlan({
      shape: 'price_guess',
      cents: 3,
      amountUnits: 100,
      coinSompi: 0,
      pool: 0,
      settled: -1,
      bestCents: 0,
      bestDistance: 0,
      bestSet: 0,
      bestOwner: '00'.repeat(32),
      receiptTemplate: T,
      owner: A,
      walletSompi: 150000000,
      feeBps: 5001,
    })).toBeNull();
  });

  it('quotes the receipt fields a deposit writes', () => {
    const line = eventDepositRecord({
      shape: 'price_line',
      side: 0,
      amountUnits: 100,
      coinSompi: 200000000n,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      receiptTemplate: T,
      owner: A,
    });
    expect(line.authOutputs).toBe(2);
    expect(line.nextCoinSompi).toBe(300000000n);
    expect(line.receiptSompi).toBe(50000000n);
    expect(line.state).toEqual({
      receiptTemplate: T,
      phase: 0n,
      totalH: 100n,
      totalB: 0n,
      nH: 1n,
      nB: 0n,
      claimed: 0n,
      propSide: -1n,
      propTs: 0n,
    });
    expect(line.receipt).toEqual({ side: 0n, amount: 100n, owner: A });
    const lower = eventDepositRecord({
      shape: 'price_line',
      side: '1',
      amountUnits: 100,
      coinSompi: '0',
      total_h: 0,
      total_b: 0,
      n_h: 0,
      n_b: 0,
      receipt_template: T,
      owner_pk: B,
    });
    expect(lower.state.totalB).toBe(100n);
    expect(lower.state.nB).toBe(1n);
    expect(lower.receipt.owner).toBe(B);
    expect(eventDepositRecord({
      shape: 'price_line',
      side: 0,
      amountUnits: 100,
      coinSompi: 50000000n,
      totalH: 100,
      totalB: 0,
      nH: 1,
      nB: 0,
      receiptTemplate: T,
      owner: A,
    })).toBeNull();
    expect(eventDepositRecord({
      shape: 'price_line',
      side: 2,
      amountUnits: 100,
      coinSompi: 0,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      receiptTemplate: T,
      owner: A,
    })).toBeNull();
    expect(eventDepositRecord({
      shape: 'price_line',
      side: 0,
      amountUnits: 100,
      coinSompi: '9223372036854775807000000',
      totalH: '9223372036854775807',
      totalB: 0,
      nH: 0,
      nB: 0,
      receiptTemplate: T,
      owner: A,
    })).toBeNull();
    const guess = eventDepositRecord({
      shape: 'price_guess',
      cents: 3,
      amountUnits: 100,
      coinSompi: 0,
      pool: 0,
      settled: -1,
      bestCents: 0,
      bestDistance: 0,
      bestSet: 0,
      bestOwner: '00'.repeat(32),
      receiptTemplate: T,
      owner: A,
    });
    expect(guess.state.pool).toBe(100n);
    expect(guess.state.settled).toBe(-1n);
    expect(guess.state.phase).toBe(0n);
    expect(guess.receipt).toEqual({ cents: 3n, amount: 100n, owner: A });
    expect(guess.authOutputs).toBe(2);
    expect(eventDepositRecord({
      shape: 'price_guess',
      cents: 3,
      amountUnits: 100,
      coinSompi: 200000000n,
      pool: 0,
      settled: -1,
      bestCents: 0,
      bestDistance: 0,
      bestSet: 0,
      bestOwner: '00'.repeat(32),
      receiptTemplate: T,
      owner: A,
    })).toBeNull();
    expect(eventDepositRecord({
      shape: 'price_guess',
      cents: GUESS_MAX_CENTS + 1n,
      amountUnits: 100,
      coinSompi: 0,
      pool: 0,
      settled: -1,
      bestCents: 0,
      bestDistance: 0,
      bestSet: 0,
      bestOwner: '00'.repeat(32),
      receiptTemplate: T,
      owner: A,
    })).toBeNull();
    expect(eventDepositRecord({ shape: 'chess', amountUnits: 100, coinSompi: 0, receiptTemplate: T, owner: A })).toBeNull();
    const rows = eventTerminalRows({ shape: 'price_line', feeBps: 0, keepBps: 2500, thresholdE8: 3000000 });
    expect(rows.find((row) => row.label === 'Receipt').value).toBe(LINE_RECEIPT_SENTENCE);
    const guessRows = eventTerminalRows({ shape: 'price_guess', feeBps: 200, attestDaa: 1_000_000 });
    expect(guessRows.find((row) => row.label === 'Receipt').value).toBe(GUESS_RECEIPT_SENTENCE);
    expect([LINE_RECEIPT_SENTENCE, GUESS_RECEIPT_SENTENCE, ...guessRows.map((row) => row.value)].join('\n')).not.toMatch(BANNED);
    expect(rows.find((row) => row.label === 'Receipts').value).toBe(RECEIPT_LIST_SENTENCE);
    expect(guessRows.find((row) => row.label === 'Receipts').value).toBe(RECEIPT_LIST_SENTENCE);
  });

  it('lists only the receipt coins it was given', () => {
    const coin = 50000000n;
    const empty = eventReceiptList({ shape: 'price_line', receipts: [] });
    expect(empty.receipts).toEqual([]);
    expect(empty.listedUnits).toBe(0n);
    expect(empty.kept).toBe(0);
    expect(empty.dropped).toBe(0);
    expect(empty.higherCount).toBe(0);
    const listed = eventReceiptList({
      shape: 'price_line',
      receipts: [
        { side: 0, amount: 100, owner: A, coinSompi: coin },
        { side: 1, amount: 250, owner: B, value_sompi: '50000000' },
        { side: 0, amount: 10000001, owner: A, coinSompi: coin },
        { side: 2, amount: 100, owner: A, coinSompi: coin },
        { side: 0, amount: 100, owner: A, coinSompi: coin + 1n },
        { side: 0, amount: 99, owner: A, coinSompi: coin },
      ],
    });
    expect(listed.receipts.map((row) => row.owner)).toEqual([A, B, A]);
    expect(listed.higherUnits).toBe(10000101n);
    expect(listed.lowerUnits).toBe(250n);
    expect(listed.listedUnits).toBe(10000351n);
    expect(listed.higherCount).toBe(2);
    expect(listed.lowerCount).toBe(1);
    expect(listed.dropped).toBe(3);
    const mine = eventReceiptList({
      shape: 'price_guess',
      owner: A,
      receipts: [
        { cents: 3, amount: 100, owner: A, coinSompi: coin },
        { cents: 4, amount: 100, owner: B, coinSompi: coin },
        { cents: 3, amount: 10000001, owner: A, coinSompi: coin },
      ],
    });
    expect(mine.receipts).toEqual([{ cents: 3n, amount: 100n, owner: A }]);
    expect(mine.dropped).toBe(1);
    expect(mine.kept).toBe(1);
    expect(eventReceiptList({ shape: 'price_guess', receipts: null })).toBeNull();
    expect(eventReceiptList({ shape: 'chess', receipts: [] })).toBeNull();
    expect(eventReceiptList({ shape: 'price_line', owner: 'zz', receipts: [] })).toBeNull();
    expect(RECEIPT_LIST_SENTENCE).not.toMatch(BANNED);
  });

  it('keeps a supplied receipt list for one coin', () => {
    const coin = 50000000n;
    const listed = eventReceiptList({
      shape: 'price_line',
      covenantId: A,
      owner: A,
      receipts: [
        { side: 0, amount: 100, owner: A, coinSompi: coin, covenantId: A },
        { side: 1, amount: 100, owner: A, coinSompi: coin },
        { side: 0, amount: 100, owner: A, coinSompi: coin, covenantId: '' },
        { side: 0, amount: 100, owner: A, coinSompi: coin, covenantId: B },
        { side: 0, amount: 100, owner: A, coinSompi: coin, covenant_id: 'zz' },
        { side: 0, amount: 100, owner: B, coinSompi: coin, covenantId: A },
      ],
    });
    expect(listed.kept).toBe(3);
    expect(listed.dropped).toBe(2);
    expect(listed.listedUnits).toBe(300n);
    expect(listed.receipts.map((row) => row.owner)).toEqual([A, A, A]);
    const skipped = eventReceiptList({
      shape: 'price_line',
      covenantId: A,
      owner: A,
      receipts: [
        { side: 0, amount: 100, owner: B, coinSompi: coin, covenantId: B },
        { side: 0, amount: 100, owner: B, coinSompi: coin, covenantId: A },
      ],
    });
    expect(skipped.kept).toBe(0);
    expect(skipped.dropped).toBe(1);
  });

  it('reads state and receipts for one coin', () => {
    const raw = { shape: 'price_line', feeBps: 200, keepBps: 2500, thresholdE8: 3000000 };
    const openState = {
      phase: 0, totalH: 0, totalB: 0, nH: 0, nB: 0, coinSompi: 200000000,
    };
    const missing = eventPageView(raw, { covenantId: A });
    expect(missing.coinRead).toBe('This read is for one coin. No state was given. No receipt list was given. This page does not send KAS.');
    expect(missing.coinRead).not.toContain(A);
    expect(missing.coinRead).not.toContain('No receipts were given.');
    expect(eventTerminalRows(missing).find((row) => row.label === 'Coin read').value).toBe(missing.coinRead);
    expect(eventTerminalRows(missing).find((row) => row.label === 'Listed')).toBeUndefined();

    const empty = eventPageView(raw, { covenantId: A, receipts: [] });
    expect(empty.coinRead).toContain('No state was given.');
    expect(empty.coinRead).toContain('No receipts were given.');
    expect(empty.coinRead).not.toContain('No receipt list was given.');

    const inherited = eventPageView(raw, { covenantId: A, state: openState, receipts: [] });
    expect(inherited.coinRead).toContain('The state is for this coin.');
    expect(eventTerminalRows(inherited).find((row) => row.label === 'Status').value).toContain('This coin is open.');

    const folded = eventPageView(raw, {
      covenantId: T.toUpperCase(),
      state: { ...openState, covenant_id: T },
      receipts: [],
    });
    expect(folded.covenantId).toBe(T);
    expect(folded.coinRead).toContain('The state is for this coin.');
    expect(folded.coinRead).not.toContain(T);
    expect(eventTerminalRows(folded).find((row) => row.label === 'Status').value).toContain('This coin is open.');

    const foreign = eventPageView(raw, {
      covenantId: A,
      state: { ...openState, phase: 3, covenantId: B, totalH: 100, nH: 1, coinSompi: 100000000 },
      receipts: [
        { side: 0, amount: 100, owner: A, coinSompi: 50000000, covenantId: A },
        { side: 1, amount: 100, owner: A, coinSompi: 50000000 },
        { side: 0, amount: 100, owner: A, coinSompi: 50000000, covenantId: B },
        { side: 0, amount: 100, owner: A, coinSompi: 50000000, covenantId: 'nope' },
      ],
    });
    expect(foreign.phase).toBeUndefined();
    expect(foreign.receipts).toHaveLength(4);
    expect(foreign.coinRead).toContain('The supplied state is a different coin.');
    expect(foreign.coinRead).toContain('Listed receipts hold 2 KAS on 2 coins.');
    expect(foreign.coinRead).toContain('2 coins were left off.');
    expect(foreign.coinRead).not.toContain(A);
    expect(foreign.coinRead).not.toContain(B);
    const foreignRows = eventTerminalRows(foreign);
    expect(foreignRows.find((row) => row.label === 'Status')).toBeUndefined();
    expect(foreignRows.find((row) => row.label === 'Listed').value).toBe('Listed receipts hold 2 KAS on 2 coins. 2 coins were left off.');
    expect(foreignRows.map((row) => row.value).join('\n')).not.toContain('This coin is final.');
    expect(foreignRows.find((row) => row.label === 'Coin read').value).toBe(foreign.coinRead);

    const bad = eventPageView(raw, { covenantId: 'zz', state: openState, receipts: [] });
    expect(bad.coinRead).toBeUndefined();
    expect(eventTerminalRows(bad).find((row) => row.label === 'Coin read')).toBeUndefined();
    expect(eventTerminalRows(bad).find((row) => row.label === 'Status').value).toContain('This coin is open.');

    const unnamed = eventPageView(raw, { state: { ...openState, covenantId: B }, receipts: [] });
    expect(unnamed.coinRead).toBeUndefined();
    expect(unnamed.covenantId).toBeUndefined();
    expect(eventTerminalRows(unnamed).find((row) => row.label === 'Status').value).toContain('This coin is open.');

    const guess = eventPageView(
      { shape: 'price_guess', feeBps: 200, attestDaa: 1864000 },
      { covenant_id: A },
    );
    expect(guess.coinRead).toContain('This read is for one coin.');
    expect(guess.coinRead).toContain('No receipt list was given.');
    expect(guess.coinRead).not.toContain(A);

    const chess = eventPageView(
      { shape: 'chess', feeBps: 200 },
      { covenantId: A, state: { phase: 1, covenantId: B } },
    );
    expect(chess.coinRead).toBeUndefined();
    expect(chess.phase).toBe(1);
    expect(eventTerminalRows(chess).some((row) => row.label === 'Coin read')).toBe(false);

    expect([missing.coinRead, empty.coinRead, inherited.coinRead, folded.coinRead, foreign.coinRead, guess.coinRead].join('\n')).not.toMatch(BANNED);
  });

  it('leaves off a supplied receipt from a different coin', () => {
    const raw = { shape: 'price_line', feeBps: 200, keepBps: 2500, thresholdE8: 3000000 };
    const payState = {
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 200,
      coinSompi: 100000000000,
      nH: 1,
      nB: 0,
      claimed: 0,
    };
    const receipt = { side: 0, amount: 6000, coinSompi: 50000000 };
    const foreign = eventPageView(raw, { covenantId: A, state: payState, receipt: { ...receipt, covenantId: B } });
    const foreignRows = eventTerminalRows(foreign);
    expect(foreign.receiptAmount).toBeUndefined();
    expect(foreign.coinRead).toContain('The supplied receipt is a different coin.');
    expect(foreign.coinRead).toContain('The state is for this coin.');
    expect(foreign.coinRead).not.toContain(A);
    expect(foreign.coinRead).not.toContain(B);
    expect(foreignRows.map((row) => row.value).join('\n')).not.toContain('910.8 KAS');
    const same = eventPageView(raw, { covenantId: A, state: payState, receipt: { ...receipt, covenantId: A } });
    expect(eventTerminalRows(same).find((row) => row.label === 'Pay coin').value).toContain('910.8 KAS');
    expect(same.coinRead).toContain('The receipt is for this coin.');
    expect(same.coinRead).not.toContain(A);
    const inherited = eventPageView(raw, { covenantId: A, state: payState, receipt });
    expect(eventTerminalRows(inherited).find((row) => row.label === 'Pay coin').value).toContain('910.8 KAS');
    expect(inherited.coinRead).toContain('The receipt is for this coin.');
    const bad = eventPageView(raw, { covenantId: A, state: payState, receipt: { ...receipt, covenantId: 'zz' } });
    expect(bad.receiptAmount).toBeUndefined();
    expect(bad.coinRead).toContain('The supplied receipt is a different coin.');
    expect(eventTerminalRows(bad).map((row) => row.value).join('\n')).not.toContain('910.8 KAS');
    const unnamed = eventPageView(raw, { state: payState, receipt: { ...receipt, covenantId: B } });
    expect(unnamed.coinRead).toBeUndefined();
    expect(eventTerminalRows(unnamed).find((row) => row.label === 'Pay coin').value).toContain('910.8 KAS');
    const chess = eventPageView(
      { shape: 'chess', feeBps: 200 },
      { covenantId: A, receipt: { side: 0, amount: 6000, covenantId: B } },
    );
    expect(chess.coinRead).toBeUndefined();
    expect(chess.receiptSide).toBe(0);
    expect([foreign.coinRead, same.coinRead, inherited.coinRead, bad.coinRead].join('\n')).not.toMatch(BANNED);
  });

  it('leaves off a supplied state coin from a different coin', () => {
    const raw = { shape: 'price_line', feeBps: 200, keepBps: 2500, thresholdE8: 3000000 };
    const state = {
      phase: 0,
      totalH: 0,
      totalB: 0,
      coinSompi: 200000000,
      closeDaa: 1000000,
    };
    const clock = { txid: T, index: 1, valueSompi: 200000000 };
    const clockSentence = 'Input 0 is the state coin of 2 KAS. It is the one input of this covenant. A plain input beside it is allowed. The next coin stays from 1.95 KAS to 2 KAS. This page does not send KAS.';
    const foreign = eventPageView(raw, {
      covenantId: A,
      daa: 1000000,
      state,
      stateOutpoint: { ...clock, covenantId: B },
    });
    const foreignRows = eventTerminalRows(foreign);
    expect(foreign.stateOutpoint).toBeUndefined();
    expect(foreignRows.find((row) => row.label === 'Clock coins')).toBeUndefined();
    expect(foreignRows.find((row) => row.label === 'Close').value).toContain('Entries stop at block score 1000000.');
    expect(foreign.coinRead).toContain('The supplied state coin is a different coin.');
    expect(foreign.coinRead).toContain('The state is for this coin.');
    expect(foreign.coinRead).not.toContain('The state coin is for this coin.');
    expect(foreign.coinRead).not.toContain(A);
    expect(foreign.coinRead).not.toContain(B);
    expect(foreign.coinRead).not.toContain(T);
    expect(foreignRows.map((row) => row.value).join('\n')).not.toContain(T);
    const same = eventPageView(raw, {
      covenantId: A,
      daa: 1000000,
      state,
      stateOutpoint: { ...clock, covenantId: A },
    });
    expect(eventTerminalRows(same).find((row) => row.label === 'Clock coins').value).toBe(clockSentence);
    expect(same.coinRead).toContain('The state coin is for this coin.');
    expect(same.coinRead).not.toContain('The supplied state coin is a different coin.');
    expect(same.coinRead).not.toContain(A);
    const inherited = eventPageView(raw, {
      covenantId: A,
      daa: 1000000,
      state,
      state_outpoint: clock,
    });
    expect(eventTerminalRows(inherited).find((row) => row.label === 'Clock coins').value).toBe(clockSentence);
    expect(inherited.coinRead).toContain('The state coin is for this coin.');
    const bad = eventPageView(raw, {
      covenantId: A,
      daa: 1000000,
      state,
      stateOutpoint: { ...clock, covenantId: 'zz' },
    });
    expect(bad.stateOutpoint).toBeUndefined();
    expect(eventTerminalRows(bad).find((row) => row.label === 'Clock coins')).toBeUndefined();
    expect(bad.coinRead).toContain('The supplied state coin is a different coin.');
    const unnamed = eventPageView(raw, {
      daa: 1000000,
      state,
      stateOutpoint: { ...clock, covenantId: B },
    });
    expect(unnamed.coinRead).toBeUndefined();
    expect(unnamed.stateOutpoint.txid).toBe(T);
    expect(eventTerminalRows(unnamed).find((row) => row.label === 'Clock coins').value).toBe(clockSentence);
    const badPage = eventPageView(raw, {
      covenantId: 'zz',
      daa: 1000000,
      state,
      stateOutpoint: { ...clock, covenantId: B },
    });
    expect(badPage.coinRead).toBeUndefined();
    expect(badPage.stateOutpoint.txid).toBe(T);
    expect(eventTerminalRows(badPage).find((row) => row.label === 'Clock coins').value).toBe(clockSentence);
    const chess = eventPageView(
      { shape: 'chess', feeBps: 200 },
      { covenantId: A, stateOutpoint: { ...clock, covenantId: B } },
    );
    expect(chess.coinRead).toBeUndefined();
    expect(chess.stateOutpoint.txid).toBe(T);
    expect([foreign.coinRead, same.coinRead, inherited.coinRead, bad.coinRead].join('\n')).not.toMatch(BANNED);
  });

  it('leaves off a supplied receipt coin and a supplied deposit from a different coin', () => {
    const raw = { shape: 'price_line', feeBps: 200, keepBps: 2500, thresholdE8: 3000000 };
    const payState = {
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 200,
      side: 0,
      amountUnits: 6000,
      coinSompi: 100000000000,
      nH: 1,
      nB: 0,
      claimed: 0,
    };
    const stateCoin = { txid: T, index: 0, valueSompi: 100000000000 };
    const receiptCoin = { txid: C, index: 1, valueSompi: 50000000 };
    const foreign = eventPageView(raw, {
      covenantId: A,
      state: payState,
      receiptSompi: 50000000,
      stateOutpoint: { ...stateCoin, covenantId: A },
      receiptOutpoint: { ...receiptCoin, covenantId: B },
    });
    expect(foreign.receiptOutpoint).toBeUndefined();
    expect(foreign.stateOutpoint.txid).toBe(T);
    expect(eventTerminalRows(foreign).find((row) => row.label === 'Receipt coins').value).toBe(
      'The receipt coin is not on this page. This page does not send KAS.',
    );
    expect(foreign.coinRead).toContain('The supplied receipt coin is a different coin.');
    expect(foreign.coinRead).toContain('The state coin is for this coin.');
    expect(foreign.coinRead).not.toContain('The receipt coin is for this coin.');
    expect(foreign.coinRead).not.toContain(A);
    expect(foreign.coinRead).not.toContain(B);
    expect(foreign.coinRead).not.toContain(C);
    const same = eventPageView(raw, {
      covenantId: A,
      state: payState,
      receiptSompi: 50000000,
      stateOutpoint: stateCoin,
      receiptOutpoint: { ...receiptCoin, covenantId: A },
    });
    expect(eventTerminalRows(same).find((row) => row.label === 'Receipt coins').value).toContain('Input 1 is the receipt coin of 0.5 KAS');
    expect(same.coinRead).toContain('The receipt coin is for this coin.');
    expect(same.coinRead).not.toContain(A);
    const inherited = eventPageView(raw, {
      covenantId: A,
      state: payState,
      receiptSompi: 50000000,
      stateOutpoint: stateCoin,
      receipt_outpoint: receiptCoin,
    });
    expect(eventTerminalRows(inherited).find((row) => row.label === 'Receipt coins').value).toContain('910.8 KAS');
    expect(inherited.coinRead).toContain('The receipt coin is for this coin.');
    const bad = eventPageView(raw, {
      covenantId: A,
      state: payState,
      receiptSompi: 50000000,
      stateOutpoint: stateCoin,
      receiptOutpoint: { ...receiptCoin, covenantId: 'zz' },
    });
    expect(bad.receiptOutpoint).toBeUndefined();
    expect(bad.coinRead).toContain('The supplied receipt coin is a different coin.');
    const droppedDeposit = eventPageView(raw, {
      covenantId: A,
      deposit: { walletSompi: 150000000, covenantId: B },
      walletOutpoints: [{ txid: T, index: 2, valueSompi: 150000000, covenantId: B }],
    });
    expect(droppedDeposit.walletSompi).toBeUndefined();
    expect(droppedDeposit.walletOutpoints).toHaveLength(1);
    expect(droppedDeposit.walletOutpoints[0].txid).toBe(T);
    expect(droppedDeposit.coinRead).toContain('The supplied deposit is a different coin.');
    expect(droppedDeposit.coinRead).not.toContain('The deposit is for this coin.');
    expect(droppedDeposit.coinRead).not.toContain(T);
    const keptDeposit = eventPageView(raw, {
      covenantId: A,
      walletSompi: 150000000,
      deposit: { walletSompi: 999, covenantId: B },
    });
    expect(keptDeposit.walletSompi).toBe(150000000);
    expect(keptDeposit.coinRead).toContain('The supplied deposit is a different coin.');
    const plainDeposit = eventPageView(raw, {
      covenantId: A,
      deposit: { wallet_sompi: 150000000 },
    });
    expect(plainDeposit.walletSompi).toBe(150000000);
    expect(plainDeposit.coinRead).toContain('The deposit is for this coin.');
    expect(plainDeposit.coinRead).not.toContain(A);
    const chess = eventPageView(
      { shape: 'chess', feeBps: 200 },
      { stateOutpoint: { ...stateCoin, covenantId: B }, deposit: { walletSompi: 150000000, covenantId: B } },
    );
    expect(chess.coinRead).toBeUndefined();
    expect(chess.stateOutpoint.txid).toBe(T);
    expect(chess.walletSompi).toBe(150000000);
    expect([
      foreign.coinRead,
      same.coinRead,
      inherited.coinRead,
      bad.coinRead,
      droppedDeposit.coinRead,
      keptDeposit.coinRead,
      plainDeposit.coinRead,
    ].join('\n')).not.toMatch(BANNED);
  });

  it('reads a supplied coin and says whether another deposit can be added', () => {
    expect(formatUnitsKas(0n)).toBe('0 KAS');
    expect(formatUnitsKas(100n)).toBe('1 KAS');
    expect(formatUnitsKas(250n)).toBe('2.5 KAS');
    const open = eventStateRead({
      shape: 'price_line',
      phase: 0,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      coinSompi: 200000000n,
    });
    expect(open.depositOpen).toBe(true);
    expect(open.phaseLabel).toBe('open');
    expect(open.coinCoversPool).toBe(true);
    expect(eventStatusSentence(open)).toBe(
      'This coin is open. Higher holds 0 KAS from 0 entries and lower holds 0 KAS from 0 entries. Another deposit can be added.',
    );
    const short = eventStateRead({
      shape: 'price_line',
      phase: 0,
      totalH: 100,
      totalB: 0,
      nH: 1,
      nB: 0,
      coinSompi: 50000000n,
    });
    expect(short.depositOpen).toBe(false);
    expect(eventStatusSentence(short)).toContain('The coin value is below the recorded totals.');
    const closed = eventStateRead({
      shape: 'price_line',
      phase: 1,
      total_h: 60000,
      total_b: 40000,
      n_h: 2,
      n_b: 1,
      coin_sompi: '100000000000',
    });
    expect(closed.phaseLabel).toBe('closed');
    expect(closed.depositOpen).toBe(false);
    expect(eventStatusSentence(closed)).toContain('Higher holds 600 KAS from 2 entries');
    expect(eventStatusSentence(closed)).toContain('lower holds 400 KAS from 1 entry');
    expect(eventStatusSentence(closed)).toContain('Another deposit cannot be added.');
    const guess = eventStateRead({
      shape: 'price_guess',
      phase: 0,
      pool: 100,
      coinSompi: 100000000n,
      bestCents: 3,
      bestDistance: 0,
      bestSet: 1,
      bestOwner: '00'.repeat(32),
      settled: -1,
    });
    expect(guess.depositOpen).toBe(true);
    expect(guess.bestCents).toBe(3n);
    expect(eventStatusSentence(guess)).toBe(
      'This coin is open. The pool holds 1 KAS. The recorded guess is 3 cents. Another deposit can be added.',
    );
    expect(eventStatusSentence(guess)).not.toContain('00');
    const uneven = eventStateRead({ shape: 'price_guess', phase: 0, pool: 0, coinSompi: 200000000n });
    expect(uneven.depositOpen).toBe(false);
    expect(eventStatusSentence(uneven)).toContain('The coin value must equal the pool.');
    const sealed = eventStateRead({ shape: 'price_guess', phase: 2, pool: 400, coinSompi: 400000000n, settled: 3 });
    expect(sealed.phaseLabel).toBe('attested');
    expect(eventStatusSentence(sealed)).toContain('The attested price is 3 cents.');
    expect(eventStateRead({ shape: 'price_line', phase: 5, totalH: 0, totalB: 0, nH: 0, nB: 0, coinSompi: 0 })).toBeNull();
    expect(eventStateRead({ shape: 'chess', phase: 0, coinSompi: 0 })).toBeNull();
    expect(eventStateRead({ shape: 'price_guess', pool: 0 })).toBeNull();
    expect(eventReceiptSentence({ shape: 'price_guess', receipts: [] })).toBe('No receipts were given.');
    const rows = eventTerminalRows({
      shape: 'price_line',
      feeBps: 200,
      keepBps: 2500,
      thresholdE8: 3000000,
      phase: 0,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      coinSompi: 200000000,
      receipts: [],
    });
    expect(rows.find((row) => row.label === 'Status').value).toContain('Another deposit can be added.');
    expect(rows.find((row) => row.label === 'Listed').value).toBe('No receipts were given.');
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
  });

  it('reads a supplied tic tac toe coin', () => {
    const cells = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const waiting = eventMatchRead({
      shape: 'tictactoe',
      phase: 0,
      amount: 100,
      feeBps: 0,
      joinDeadline: 1000000,
      playDeadline: 2000000,
      turn: 1,
      moves: 0,
      winner: 0,
      cells,
      coinSompi: 100000000,
    });
    expect(waiting.listed).toBe(true);
    expect(waiting.joinOpen).toBe(true);
    expect(waiting.board).toBe('.........');
    const waitingText = eventMatchSentence(waiting);
    expect(waitingText).toContain('This coin is waiting.');
    expect(waitingText).toContain('The amount is 1 KAS.');
    expect(waitingText).toContain('creator fee of 0%');
    expect(waitingText).toContain('joins by matching that amount');
    expect(waitingText).toContain('block score 1000000');
    const live = eventMatchRead({
      shape: 'tictactoe',
      phase: 1,
      amount: 100,
      fee_bps: 200,
      join_deadline: 1000000,
      play_deadline: 2000000,
      turn: 2,
      moves: 1,
      winner: 0,
      cells: [0, 0, 0, 0, 2, 0, 0, 0, 0],
      coinSompi: 200000000,
    });
    expect(live.coinMatches).toBe(true);
    expect(eventMatchSentence(live)).toContain('O is to move.');
    expect(eventMatchSentence(live)).toContain('The board is ....O....');
    const won = eventMatchRead({
      shape: 'tictactoe',
      phase: 2,
      amount: 100,
      feeBps: 200,
      joinDeadline: 1,
      playDeadline: 2,
      turn: 1,
      moves: 5,
      winner: 1,
      cells: [1, 1, 1, 2, 2, 0, 0, 0, 0],
      coinSompi: 200000000,
    });
    expect(won.feeUnits).toBe(4n);
    expect(eventMatchSentence(won)).toContain('X won.');
    expect(eventMatchSentence(won)).toContain('The fee kept in the coin is 0.04 KAS.');
    const drawn = eventMatchRead({
      ...{
        shape: 'tictactoe',
        phase: 2,
        amount: 100,
        feeBps: 200,
        joinDeadline: 1,
        playDeadline: 2,
        turn: 1,
        moves: 9,
        winner: 3,
        cells: [1, 2, 1, 1, 2, 2, 2, 1, 1],
        coinSompi: 200000000,
      },
    });
    expect(eventMatchSentence(drawn)).toContain('The match is a draw.');
    expect(eventMatchSentence(drawn)).toContain('does not take the fee');
    const feeCoin = eventMatchRead({
      shape: 'tictactoe',
      phase: 3,
      amount: 100,
      feeBps: 200,
      joinDeadline: 1,
      playDeadline: 2,
      turn: 1,
      moves: 5,
      winner: 1,
      cells: [1, 1, 1, 2, 2, 0, 0, 0, 0],
      coinSompi: 4000000,
    });
    expect(feeCoin.phaseLabel).toBe('fee');
    expect(eventMatchSentence(feeCoin)).toContain('This coin holds the fee.');
    expect(eventMatchSentence(feeCoin)).toContain('keeps at least 0.1%');
    const unlisted = eventMatchRead({
      shape: 'tictactoe',
      phase: 0,
      amount: 100,
      feeBps: 5001,
      joinDeadline: 1,
      playDeadline: 2,
      turn: 1,
      moves: 0,
      winner: 0,
      cells,
      coinSompi: 100000000,
    });
    expect(unlisted.listed).toBe(false);
    expect(unlisted.joinOpen).toBe(false);
    expect(eventMatchSentence(unlisted)).toContain('not listed');
    const short = eventMatchRead({
      shape: 'tictactoe',
      phase: 0,
      amount: 100,
      feeBps: 200,
      joinDeadline: 1,
      playDeadline: 2,
      turn: 1,
      moves: 0,
      winner: 0,
      cells,
      coinSompi: 50000000,
    });
    expect(short.joinOpen).toBe(false);
    expect(eventMatchSentence(short)).toContain('must equal that amount');
    expect(eventMatchRead({ shape: 'tictactoe', phase: 0, amount: 100, feeBps: 200, joinDeadline: 1, playDeadline: 2, turn: 1, moves: 0, winner: 0, cells: [3, 0, 0, 0, 0, 0, 0, 0, 0], coinSompi: 100000000 })).toBeNull();
    expect(eventMatchRead({ shape: 'chess', phase: 0, coinSompi: 0 })).toBeNull();
    const rows = eventTerminalRows({
      shape: 'tictactoe',
      feeBps: 200,
      phase: 0,
      amount: 100,
      joinDeadline: 1000000,
      playDeadline: 2000000,
      turn: 1,
      moves: 0,
      winner: 0,
      cells,
      coinSompi: 100000000,
    });
    expect(rows.find((row) => row.label === 'Status').value).toContain('creator fee of 2%');
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
    expect(waitingText).not.toMatch(BANNED);
  });

  it('quotes the pay entry in units', () => {
    const board = {
      shape: 'price_line',
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 200,
    };
    const win = eventPayQuote({ ...board, side: 0, amountUnits: 6000 });
    expect(win.owedUnits).toBe(8920n);
    expect(win.feeUnits).toBe(800n);
    expect(win.keptUnits).toBe(10000n);
    expect(win.sharedUnits).toBe(29200n);
    expect(win.matchesResult).toBe(true);
    expect(eventPaySentence(win)).toBe('This receipt is on the side that matches the result. It is paid 89.2 KAS.');
    const lose = eventPayQuote({ ...board, side: 1, amountUnits: 4000 });
    expect(lose.owedUnits).toBe(1000n);
    expect(eventPaySentence(lose)).toContain('on the other side');
    expect(eventPaySentence(lose)).toContain('10 KAS');
    const zero = eventPayQuote({ ...board, feeBps: 0, side: 0, amountUnits: 6000 });
    expect(zero.owedUnits).toBe(9000n);
    const last = eventPayQuote({
      ...board,
      feeBps: 0,
      side: 0,
      amountUnits: 6000,
      nH: 1,
      nB: 1,
      claimed: 1,
    });
    expect(last.takesRemainder).toBe(true);
    expect(eventPaySentence(last)).toContain('last receipt');
    expect(eventPayQuote({ ...board, phase: 0, side: 0, amountUnits: 6000 })).toBeNull();
    expect(eventPayQuote({ ...board, keepBps: 10000, feeBps: 10000, side: 0, amountUnits: 6000 })).toBeNull();
    const refund = eventPayQuote({ shape: 'price_line', phase: 4, amountUnits: 100 });
    expect(refund.refund).toBe(true);
    expect(refund.owedUnits).toBe(100n);
    expect(eventPaySentence(refund)).toBe('This receipt is paid 1 KAS.');
    const guess = eventPayQuote({ shape: 'price_guess', pool: 400, feeBps: 200 });
    expect(guess.feeUnits).toBe(8n);
    expect(guess.payUnits).toBe(392n);
    expect(eventPaySentence(guess)).toBe('The recorded guess is paid 3.92 KAS. The coin keeps 0.08 KAS. Any other receipt returns 0.5 KAS.');
    expect(eventPayQuote({ shape: 'price_guess', pool: 400, feeBps: 200, bestSet: 0 })).toBeNull();
    expect(eventPayQuote({ shape: 'chess', pool: 400, feeBps: 200 })).toBeNull();
    const rows = eventTerminalRows({ ...board, side: 0, amountUnits: 6000, thresholdE8: 3000000 });
    expect(rows.find((row) => row.label === 'Pay').value).toContain('89.2 KAS');
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
    expect(eventPaySentence(guess)).not.toMatch(BANNED);
  });

  it('rounds half up and replaces a guess only when it is strictly closer', () => {
    expect(eventNearestCent(2822000)).toBe(3n);
    expect(eventNearestCent(2500000)).toBe(3n);
    expect(eventNearestCent(2499999)).toBe(2n);
    expect(eventNearestCent(500000)).toBe(1n);
    expect(eventNearestCent(-1)).toBeNull();
    const first = eventGuessCloser({ shape: 'price_guess', settled: 3, bestSet: 0, cents: 4 });
    expect(first.gap).toBe(1n);
    expect(first.replaces).toBe(true);
    expect(eventGuessCloserSentence(first)).toContain('It becomes the recorded guess.');
    const nearer = eventGuessCloser({
      shape: 'price_guess',
      phase: 2,
      settled: 3,
      bestSet: 1,
      bestDistance: 2,
      guessCents: 4,
    });
    expect(nearer.replaces).toBe(true);
    expect(eventGuessCloserSentence(nearer)).toContain('It replaces the recorded guess.');
    const tied = eventGuessCloser({
      shape: 'price_guess',
      settled: 3,
      bestSet: 1,
      bestDistance: 1,
      cents: 2,
    });
    expect(tied.gap).toBe(1n);
    expect(tied.replaces).toBe(false);
    expect(tied.tie).toBe(true);
    expect(eventGuessCloserSentence(tied)).toContain('recorded guess stays');
    const farther = eventGuessCloser({
      shape: 'price_guess',
      settled: 3,
      bestSet: 1,
      bestDistance: 1,
      cents: 5,
    });
    expect(farther.replaces).toBe(false);
    expect(farther.tie).toBe(false);
    expect(eventGuessCloserSentence(farther)).toContain('The recorded guess stays.');
    const early = eventGuessCloser({ shape: 'price_guess', phase: 0, settled: 3, bestSet: 0, cents: 3 });
    expect(early.replaces).toBe(false);
    expect(eventGuessCloserSentence(early)).toBe('This comparison waits until the price is attested.');
    expect(eventGuessCloser({ shape: 'price_guess', settled: -1, bestSet: 0, cents: 3 })).toBeNull();
    expect(eventGuessCloser({ shape: 'chess', settled: 3, bestSet: 0, cents: 3 })).toBeNull();
    const rows = eventTerminalRows({
      shape: 'price_guess',
      feeBps: 200,
      priceE8: 2500000,
      settled: 3,
      bestSet: 1,
      bestDistance: 2,
      guessCents: 4,
    });
    expect(rows.find((row) => row.label === 'Nearest cent').value).toBe('2500000 e8 rounds to 3 cents.');
    expect(rows.find((row) => row.label === 'Closer').value).toContain('replaces the recorded guess');
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
  });

  it('quotes the next tic tac toe coin a cell would write', () => {
    const live = {
      shape: 'tictactoe',
      phase: 1,
      amount: 100,
      feeBps: 200,
      joinDeadline: 1,
      playDeadline: 2,
      turn: 1,
      moves: 0,
      winner: 0,
      cells: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      coinSompi: 200000000,
    };
    const center = eventMatchMove({ ...live, cell: 4 });
    expect(center.accepted).toBe(true);
    expect(center.nextTurn).toBe(2n);
    expect(center.nextMoves).toBe(1n);
    expect(center.nextPhase).toBe(1n);
    expect(center.board).toBe('....X....');
    expect(eventMatchMoveSentence(center)).toBe('X plays cell 4. O is to move. The board is ....X....');
    const win = eventMatchMove({
      ...live,
      moves: 2,
      cells: [1, 1, 0, 0, 0, 0, 0, 0, 0],
      cell: 2,
    });
    expect(win.nextWinner).toBe(1n);
    expect(win.nextPhase).toBe(2n);
    expect(win.nextTurn).toBe(1n);
    expect(eventMatchMoveSentence(win)).toContain('X won.');
    expect(win.board).toBe('XXX......');
    const draw = eventMatchMove({
      ...live,
      moves: 8,
      cells: [1, 2, 1, 1, 2, 2, 2, 1, 0],
      cell: 8,
    });
    expect(draw.nextWinner).toBe(3n);
    expect(draw.nextPhase).toBe(2n);
    expect(draw.board).toBe('XOXXOOOXX');
    expect(eventMatchMoveSentence(draw)).toContain('The match is a draw.');
    const taken = eventMatchMove({ ...live, cells: [1, 0, 0, 0, 0, 0, 0, 0, 0], cell: 0, moves: 1 });
    expect(taken.accepted).toBe(false);
    expect(eventMatchMoveSentence(taken)).toBe('That cell is taken, so this move is refused.');
    const blocked = eventMatchMove({
      ...live,
      turn: 2,
      moves: 3,
      cells: [1, 1, 1, 0, 0, 0, 0, 0, 0],
      cell: 8,
    });
    expect(blocked.accepted).toBe(false);
    expect(blocked.reason).toBe('line');
    const waiting = eventMatchMove({ ...live, phase: 0, coinSompi: 100000000, cell: 0 });
    expect(eventMatchMoveSentence(waiting)).toBe('This move waits until the coin is live.');
    expect(eventMatchMove({ ...live, cell: 9 }).reason).toBe('range');
    expect(eventMatchMove({ shape: 'chess', cell: 0 })).toBeNull();
    const rows = eventTerminalRows({ ...live, cell: 4 });
    expect(rows.find((row) => row.label === 'Move').value).toContain('O is to move');
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
  });

  it('quotes the live coin a second person would write', () => {
    const waiting = {
      shape: 'tictactoe',
      phase: 0,
      amount: 100,
      feeBps: 0,
      joinDeadline: 1000000,
      playDeadline: 2000000,
      turn: 1,
      moves: 0,
      winner: 0,
      cells: [1, 0, 0, 0, 0, 0, 0, 0, 0],
      coinSompi: 100000000,
      xPk: A,
      joiner: B,
      daa: 1000001,
    };
    const join = eventMatchJoin(waiting);
    expect(join.accepted).toBe(true);
    expect(join.nextPhase).toBe(1n);
    expect(join.nextTurn).toBe(1n);
    expect(join.nextMoves).toBe(0n);
    expect(join.nextWinner).toBe(0n);
    expect(join.nextCoinSompi).toBe(200000000n);
    expect(join.inputs).toBe(2);
    expect(join.outputs).toBe(1);
    expect(join.board).toBe('.........');
    expect(eventMatchJoinSentence(join)).toBe(
      'A second person joins by matching 1 KAS. The next coin is live and holds 2 KAS. The board is ......... and X is to move. A join can still match the amount after block score 1000000 until a refund.',
    );
    expect(eventMatchJoin({ ...waiting, joiner: A }).reason).toBe('same');
    expect(eventMatchJoinSentence(eventMatchJoin({ ...waiting, joiner: A }))).toBe(
      'The second person must use a different key.',
    );
    expect(eventMatchJoin({ ...waiting, phase: 1, coinSompi: 200000000 }).reason).toBe('phase');
    expect(eventMatchJoin({ ...waiting, coinSompi: 99999999 }).reason).toBe('coin');
    expect(eventMatchJoin({ ...waiting, feeBps: 5001 }).reason).toBe('listed');
    expect(eventMatchJoin({ ...waiting, turn: 2 }).reason).toBe('waiting');
    const noSeat = { ...waiting };
    delete noSeat.xPk;
    expect(eventMatchJoin(noSeat).reason).toBe('seat');
    const without = { ...waiting };
    delete without.joiner;
    expect(eventMatchJoin(without)).toBeNull();
    expect(eventMatchJoin({ shape: 'chess', joiner: B })).toBeNull();
    const rows = eventTerminalRows(waiting);
    expect(rows.find((row) => row.label === 'Join').value).toContain('holds 2 KAS');
    expect(rows.find((row) => row.label === 'Move')).toBeUndefined();
    expect(eventTerminalRows(without).find((row) => row.label === 'Join')).toBeUndefined();
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
    const shown = Object.values(join).filter((value) => typeof value === 'string').join('\n');
    expect(shown).not.toContain(A);
    expect(shown).not.toContain(B);
  });

  it('quotes what a finished tic tac toe coin pays', () => {
    const finished = {
      shape: 'tictactoe',
      phase: 2,
      amount: 100,
      feeBps: 200,
      joinDeadline: 1,
      playDeadline: 2,
      turn: 1,
      moves: 5,
      winner: 1,
      cells: [1, 1, 1, 2, 2, 0, 0, 0, 0],
      coinSompi: 200000000,
    };
    const win = eventMatchClaim(finished);
    expect(win.accepted).toBe(true);
    expect(win.payUnits).toBe(196n);
    expect(win.feeUnits).toBe(4n);
    expect(win.takesFee).toBe(true);
    expect(win.outputs).toBe(2);
    expect(win.nextPhase).toBe(3n);
    expect(win.paySompi).toBe(196000000n);
    expect(win.feeSompi).toBe(4000000n);
    expect(eventMatchClaimSentence(win)).toBe('X is paid 1.96 KAS. The coin keeps 0.04 KAS.');
    const other = eventMatchClaim({ ...finished, winner: 2 });
    expect(eventMatchClaimSentence(other)).toBe('O is paid 1.96 KAS. The coin keeps 0.04 KAS.');
    const coinFee = eventMatchClaim({ ...finished, feeBps: 0, coinFeeBps: 200 });
    expect(coinFee.payUnits).toBe(196n);
    const noFee = eventMatchClaim({ ...finished, feeBps: 0 });
    expect(noFee.takesFee).toBe(false);
    expect(noFee.outputs).toBe(1);
    expect(noFee.nextPhase).toBeNull();
    expect(eventMatchClaimSentence(noFee)).toBe('X is paid 2 KAS. No fee stays in the coin.');
    const floored = eventMatchClaim({ ...finished, feeBps: 1 });
    expect(floored.takesFee).toBe(false);
    expect(floored.outputs).toBe(1);
    const draw = eventMatchClaim({ ...finished, winner: 3, moves: 9, feeBps: 5000 });
    expect(draw.takesFee).toBe(false);
    expect(draw.eachUnits).toBe(100n);
    expect(draw.outputs).toBe(2);
    expect(draw.feeUnits).toBe(0n);
    expect(eventMatchClaimSentence(draw)).toBe(
      'The match is a draw. Each person is returned 1 KAS. A draw does not take the fee.',
    );
    expect(eventMatchClaim({ ...finished, phase: 1, coinSompi: 200000000 })).toBeNull();
    expect(eventMatchClaim({ ...finished, phase: 3, coinSompi: 4000000 })).toBeNull();
    expect(eventMatchClaim({ ...finished, winner: 0 }).reason).toBe('winner');
    expect(eventMatchClaim({ ...finished, feeBps: 5001 }).reason).toBe('listed');
    expect(eventMatchClaim({ ...finished, coinSompi: 199999999 }).reason).toBe('coin');
    expect(eventMatchClaim({ shape: 'chess', phase: 2, winner: 1 })).toBeNull();
    const rows = eventTerminalRows(finished);
    expect(rows.find((row) => row.label === 'Claim').value).toContain('1.96 KAS');
    expect(rows.find((row) => row.label === 'Join')).toBeUndefined();
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
  });

  it('quotes a refund once the block score is reached', () => {
    const waiting = {
      shape: 'tictactoe',
      phase: 0,
      amount: 100,
      feeBps: 200,
      joinDeadline: 1000000,
      playDeadline: 2000000,
      turn: 2,
      moves: 0,
      winner: 0,
      cells: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      coinSompi: 100000000,
      xPk: A,
      daa: 1000000,
    };
    const refund = eventMatchRefund(waiting);
    expect(refund.accepted).toBe(true);
    expect(refund.returnSompi).toBe(100000000n);
    expect(refund.inputs).toBe(1);
    expect(refund.outputs).toBe(1);
    expect(eventMatchRefundSentence(refund)).toBe('A refund returns 1 KAS to the opener.');
    const early = eventMatchRefund({ ...waiting, daa: 999999 });
    expect(early.accepted).toBe(false);
    expect(early.reason).toBe('early');
    expect(eventMatchRefundSentence(early)).toBe('A refund waits until block score 1000000.');
    expect(eventMatchRefund({ ...waiting, phase: 1, coinSompi: 200000000 }).reason).toBe('phase');
    expect(eventMatchRefund({ ...waiting, coinSompi: 99999999 }).reason).toBe('coin');
    expect(eventMatchRefund({ ...waiting, feeBps: 5001 }).reason).toBe('listed');
    const quiet = { ...waiting };
    delete quiet.daa;
    expect(eventMatchRefund(quiet)).toBeNull();
    expect(eventMatchRefund({ shape: 'chess', daa: 1000000 })).toBeNull();
    const rows = eventTerminalRows(waiting);
    expect(rows.find((row) => row.label === 'Refund').value).toContain('returns 1 KAS');
    expect(eventTerminalRows(quiet).find((row) => row.label === 'Refund')).toBeUndefined();
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
    const shown = Object.values(refund).filter((value) => typeof value === 'string').join('\n');
    expect(shown).not.toContain(A);
  });

  it('quotes a resign and a timeout on a live tic tac toe coin', () => {
    const live = {
      shape: 'tictactoe',
      phase: 1,
      amount: 100,
      feeBps: 200,
      joinDeadline: 1,
      playDeadline: 2000000,
      turn: 1,
      moves: 1,
      winner: 0,
      cells: [0, 0, 0, 0, 1, 0, 0, 0, 0],
      coinSompi: 200000000,
      xPk: A,
      resign: true,
    };
    const resign = eventMatchResign(live);
    expect(resign.accepted).toBe(true);
    expect(resign.nextWinner).toBe(2n);
    expect(resign.nextPhase).toBe(2n);
    expect(resign.nextTurn).toBe(1n);
    expect(resign.nextMoves).toBe(1n);
    expect(resign.nextCoinSompi).toBe(200000000n);
    expect(resign.board).toBe('....X....');
    expect(eventMatchResignSentence(resign)).toBe(
      'X resigns. O won. The board stays ....X.... The coin stays 2 KAS.',
    );
    const other = eventMatchResign({
      ...live,
      turn: 2,
      cells: [0, 0, 0, 0, 2, 0, 0, 0, 0],
    });
    expect(other.nextWinner).toBe(1n);
    expect(eventMatchResignSentence(other)).toBe(
      'O resigns. X won. The board stays ....O.... The coin stays 2 KAS.',
    );
    expect(eventMatchResign({ ...live, resign: false })).toBeNull();
    expect(eventMatchResign({ ...live, phase: 0, coinSompi: 100000000 }).reason).toBe('phase');
    expect(eventMatchResignSentence(eventMatchResign({ ...live, phase: 0, coinSompi: 100000000 }))).toBe(
      'This resign waits until the coin is live.',
    );
    expect(eventMatchResign({ ...live, coinSompi: 100000000 }).reason).toBe('coin');
    expect(eventMatchResign({ ...live, feeBps: 5001 }).reason).toBe('listed');
    expect(eventMatchResign({ ...live, turn: 0 }).reason).toBe('turn');
    expect(eventMatchResign({ shape: 'chess', resign: true })).toBeNull();
    const timeout = eventMatchTimeout({ ...live, resign: false, playDaa: 2000000 });
    expect(timeout.accepted).toBe(true);
    expect(timeout.nextWinner).toBe(2n);
    expect(timeout.nextPhase).toBe(2n);
    expect(timeout.nextCoinSompi).toBe(200000000n);
    expect(eventMatchTimeoutSentence(timeout)).toBe(
      'O won because X did not move. The board stays ....X.... The coin stays 2 KAS.',
    );
    const early = eventMatchTimeout({ ...live, resign: false, playDaa: 1999999 });
    expect(early.reason).toBe('early');
    expect(eventMatchTimeoutSentence(early)).toBe('A timeout waits until block score 2000000.');
    expect(eventMatchTimeout({ ...live, resign: false, daa: 2000000 })).toBeNull();
    expect(eventMatchTimeout({ ...live, resign: false, phase: 0, coinSompi: 100000000, playDaa: 2000000 }).reason).toBe('phase');
    const rows = eventTerminalRows(live);
    expect(rows.find((row) => row.label === 'Resign').value).toContain('O won.');
    expect(rows.find((row) => row.label === 'Timeout')).toBeUndefined();
    const timed = eventTerminalRows({ ...live, resign: false, playDaa: 2000000 });
    expect(timed.find((row) => row.label === 'Timeout').value).toContain('did not move');
    expect(timed.find((row) => row.label === 'Resign')).toBeUndefined();
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
    expect(timed.map((row) => row.value).join('\n')).not.toMatch(BANNED);
    const shown = Object.values(resign).filter((value) => typeof value === 'string').join('\n');
    expect(shown).not.toContain(A);
  });

  it('quotes a cancel on a waiting tic tac toe coin', () => {
    const waiting = {
      shape: 'tictactoe',
      phase: 0,
      amount: 100,
      feeBps: 200,
      joinDeadline: 1000000,
      playDeadline: 2000000,
      turn: 2,
      moves: 0,
      winner: 0,
      cells: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      coinSompi: 100000000,
      xPk: A,
      cancel: true,
      daa: 1,
    };
    const cancel = eventMatchCancel(waiting);
    expect(cancel.accepted).toBe(true);
    expect(cancel.returnSompi).toBe(100000000n);
    expect(cancel.inputs).toBe(1);
    expect(cancel.outputs).toBe(1);
    expect(eventMatchCancelSentence(cancel)).toBe('The opener cancels. The coin returns 1 KAS to the opener.');
    expect(eventMatchCancel({ ...waiting, cancel: false })).toBeNull();
    expect(eventMatchCancel({ ...waiting, phase: 1, coinSompi: 200000000 }).reason).toBe('phase');
    expect(eventMatchCancelSentence(eventMatchCancel({ ...waiting, phase: 1, coinSompi: 200000000 }))).toBe(
      'This cancel waits until the coin is waiting.',
    );
    expect(eventMatchCancel({ ...waiting, coinSompi: 99999999 }).reason).toBe('coin');
    expect(eventMatchCancel({ ...waiting, feeBps: 5001 }).reason).toBe('listed');
    expect(eventMatchCancel({ shape: 'chess', cancel: true })).toBeNull();
    const rows = eventTerminalRows({ ...waiting, daa: undefined });
    expect(rows.find((row) => row.label === 'Cancel').value).toContain('returns 1 KAS');
    expect(rows.find((row) => row.label === 'Refund')).toBeUndefined();
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
    const shown = Object.values(cancel).filter((value) => typeof value === 'string').join('\n');
    expect(shown).not.toContain(A);
  });

  it('quotes the KAS left in a tic tac toe fee coin', () => {
    const feeCoin = {
      shape: 'tictactoe',
      phase: 3,
      amount: 100,
      feeBps: 200,
      joinDeadline: 1,
      playDeadline: 2,
      turn: 1,
      moves: 5,
      winner: 1,
      cells: [1, 1, 1, 0, 0, 0, 0, 0, 0],
      coinSompi: 4000000,
      ownerPk: A,
    };
    const quote = eventMatchFeeClaim(feeCoin);
    expect(quote.accepted).toBe(true);
    expect(quote.leaveSompi).toBe(40000n);
    expect(quote.claimSompi).toBe(3960000n);
    expect(quote.nextPhase).toBe(3n);
    expect(quote.inputs).toBe(1);
    expect(quote.outputs).toBe(2);
    expect(eventMatchFeeClaimSentence(quote)).toBe(
      'This fee coin holds 0.04 KAS. The owner must leave at least 0.0004 KAS and can take at most 0.0396 KAS.',
    );
    expect(eventMatchFeeClaim({ ...feeCoin, phase: 2, coinSompi: 200000000 })).toBeNull();
    expect(eventMatchFeeClaim({ ...feeCoin, feeBps: 5001 }).reason).toBe('listed');
    expect(eventMatchFeeClaim({ ...feeCoin, coinSompi: 1 }).reason).toBe('small');
    expect(eventMatchFeeClaim({ shape: 'chess', phase: 3, coinSompi: 4000000 })).toBeNull();
    const rows = eventTerminalRows(feeCoin);
    expect(rows.find((row) => row.label === 'Owner claim').value).toContain('0.0004 KAS');
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(/at any time/);
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
    const waiting = eventTerminalRows({
      shape: 'tictactoe',
      feeBps: 200,
      phase: 0,
      amount: 100,
      joinDeadline: 1,
      playDeadline: 2,
      turn: 1,
      moves: 0,
      winner: 0,
      cells: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      coinSompi: 100000000,
    });
    expect(waiting.find((row) => row.label === 'Owner claim').value).toBe(TIC_OWNER_SENTENCE);
    const price = eventTerminalRows({ shape: 'price_line', feeBps: 200, thresholdE8: 3000000, keepBps: 2500 });
    expect(price.find((row) => row.label === 'Owner claim').value).toBe(OWNER_CLAIM_SENTENCE);
    const shown = Object.values(quote).filter((value) => typeof value === 'string').join('\n');
    expect(shown).not.toContain(A);
  });

  it('plans two covenant outputs for a deposit', () => {
    const line = {
      shape: 'price_line',
      side: 0,
      amountUnits: 100,
      coinSompi: 200000000,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      receiptTemplate: T,
      owner: A,
      walletSompi: 150000000,
    };
    const exact = eventDepositPlan(line);
    expect(exact.accepted).toBe(true);
    expect(exact.oneOutput).toBe(false);
    expect(exact.authOutputs).toBe(2);
    expect(exact.covenantInputs).toBe(1);
    expect(exact.covenantIndex).toBe(0);
    expect(exact.outputs).toEqual([
      { index: 0, role: 'state', valueSompi: 300000000n, authorizingInput: 0, covenant: true },
      { index: 1, role: 'receipt', valueSompi: 50000000n, authorizingInput: 0, covenant: true },
    ]);
    expect(eventDepositPlanSentence(exact)).toBe(
      'Wallet coins of 1.5 KAS fund this deposit. Output 0 is the next coin of 3 KAS. Output 1 is the 0.5 KAS receipt. There is no remainder. This page does not send KAS.',
    );
    const extraWallet = eventDepositPlan({ ...line, walletSompi: 200000000 });
    expect(extraWallet.changeSompi).toBe(50000000n);
    expect(extraWallet.outputs[2]).toEqual({ index: 2, role: 'remainder', valueSompi: 50000000n, covenant: false });
    expect(eventDepositPlanSentence(extraWallet)).toContain('The remainder is 0.5 KAS.');
    const short = eventDepositPlan({ ...line, walletSompi: 149999999 });
    expect(short.reason).toBe('short');
    expect(short.neededSompi).toBe(150000000n);
    expect(eventDepositPlanSentence(short)).toBe(
      'The wallet coins are short of the 1.5 KAS this deposit needs. This page does not send KAS.',
    );
    const guess = eventDepositPlan({
      shape: 'price_guess',
      cents: 3,
      amountUnits: 100,
      coinSompi: 0,
      pool: 0,
      settled: -1,
      bestCents: 0,
      bestDistance: 0,
      bestSet: 0,
      bestOwner: '00'.repeat(32),
      receiptTemplate: T,
      owner: A,
      walletSompi: 150000000,
    });
    expect(guess.outputs[0].valueSompi).toBe(100000000n);
    expect(guess.outputs[0].authorizingInput).toBe(0);
    expect(guess.outputs[1].authorizingInput).toBe(0);
    expect(guess.outputs).toHaveLength(2);
    expect(eventDepositPlan({ ...line, walletSompi: undefined })).toBeNull();
    expect(eventDepositPlan({ shape: 'chess', walletSompi: 150000000, amountUnits: 100 })).toBeNull();
    const rows = eventTerminalRows(line);
    expect(rows.find((row) => row.label === 'Deposit plan').value).toContain('Output 1 is the 0.5 KAS receipt.');
    expect(eventTerminalRows({ shape: 'price_line', feeBps: 200, thresholdE8: 3000000, keepBps: 2500 }).find((row) => row.label === 'Deposit plan')).toBeUndefined();
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
    const shown = exact.outputs.map((row) => Object.values(row).filter((value) => typeof value === 'string').join(' ')).join('\n');
    expect(shown).not.toContain(A);
    expect(shown).not.toContain(T);
  });

  it('names the state coin and the wallet coins for a deposit', () => {
    const line = {
      shape: 'price_line',
      side: 0,
      amountUnits: 100,
      coinSompi: 200000000,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      receiptTemplate: T,
      owner: A,
      stateOutpoint: { txid: T, index: 1, valueSompi: 200000000 },
      walletOutpoints: [{ txid: B, index: 3, valueSompi: 150000000 }],
    };
    const named = eventDepositInputs(line);
    expect(named.accepted).toBe(true);
    expect(named.version).toBe(1);
    expect(named.submit).toBe(false);
    expect(named.covenantBound).toBe(true);
    expect(named.oneOutput).toBe(false);
    expect(named.sighash).toBeUndefined();
    expect(named.inputs[0]).toEqual({
      index: 0, role: 'state', txid: T, outpointIndex: 1n, valueSompi: 200000000n, covenant: true,
    });
    expect(named.inputs[1].role).toBe('wallet');
    expect(named.inputs[1].covenant).toBe(false);
    expect(named.inputs[1].outpointIndex).toBe(3n);
    expect(named.outputs).toHaveLength(2);
    expect(named.outputs[0].valueSompi).toBe(300000000n);
    expect(eventDepositInputsSentence(named)).toBe(
      'Input 0 is the state coin. It is the one input of this covenant. 1 wallet coin follows. Output 0 is the next coin of 3 KAS. Output 1 is the 0.5 KAS receipt. There is no remainder. This page does not send KAS.',
    );
    const split = eventDepositInputs({
      ...line,
      walletOutpoints: [
        { txid: B, index: 3, valueSompi: 100000000 },
        { txid: C, index: 0, valueSompi: 100000000 },
      ],
    });
    expect(split.walletInputs).toBe(2n);
    expect(split.outputs[2].role).toBe('remainder');
    expect(split.outputs[2].valueSompi).toBe(50000000n);
    expect(eventDepositInputsSentence(split)).toContain('2 wallet coins follow');
    expect(eventDepositInputs({
      ...line,
      walletOutpoints: [{ txid: B, index: 3, valueSompi: 150005000 }],
    }).reason).toBe('dust');
    expect(eventDepositInputs({
      ...line,
      walletOutpoints: [
        { txid: B, index: 3, valueSompi: 100000000 },
        { txid: B, index: 3, valueSompi: 50000000 },
      ],
    }).reason).toBe('duplicate');
    expect(eventDepositInputs({
      ...line,
      walletOutpoints: [{ txid: T, index: 1, valueSompi: 150000000 }],
    }).reason).toBe('duplicate');
    expect(eventDepositInputs({ ...line, signature: '00' }).reason).toBe('signed');
    expect(eventDepositInputs({
      ...line,
      stateOutpoint: { txid: T, index: 1, valueSompi: 1 },
    }).reason).toBe('coin');
    expect(eventDepositInputs({ ...line, walletSompi: 1 }).reason).toBe('sum');
    expect(eventDepositInputs({ ...line, walletOutpoints: [] }).reason).toBe('wallet');
    expect(eventDepositInputs({ ...line, walletOutpoints: [{ txid: B, index: 3, valueSompi: 0 }] }).reason).toBe('value');
    expect(eventDepositInputs({ shape: 'price_line', amountUnits: 100 })).toBeNull();
    const rows = eventTerminalRows(line);
    expect(rows.find((row) => row.label === 'Inputs').value).toContain('Input 0 is the state coin.');
    expect(rows.map((row) => row.value).join('\n')).not.toContain(T);
    expect(rows.map((row) => row.value).join('\n')).not.toContain(B);
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
  });

  it('quotes the KAS left in a nearest cent fee coin', () => {
    const feeCoin = {
      shape: 'price_guess',
      phase: 3,
      pool: 400,
      feeBps: 200,
      coinSompi: 8000000,
      owner: A,
    };
    const quote = eventGuessFeeClaim(feeCoin);
    expect(quote.accepted).toBe(true);
    expect(quote.leaveSompi).toBe(80000n);
    expect(quote.claimSompi).toBe(7920000n);
    expect(quote.nextPhase).toBe(3n);
    expect(quote.inputs).toBe(1);
    expect(quote.outputs).toBe(2);
    expect(eventGuessFeeClaimSentence(quote)).toBe(
      'This fee coin holds 0.08 KAS. The owner must leave at least 0.0008 KAS and can take at most 0.0792 KAS.',
    );
    expect(eventGuessFeeClaim({ ...feeCoin, phase: 2 })).toBeNull();
    expect(eventGuessFeeClaim({ ...feeCoin, feeBps: 5001 }).reason).toBe('listed');
    expect(eventGuessFeeClaim({ ...feeCoin, coinFeeBps: 0 }).claimSompi).toBe(7920000n);
    expect(eventGuessFeeClaim({ ...feeCoin, coinSompi: 1 }).reason).toBe('small');
    expect(eventGuessFeeClaim({ ...feeCoin, coinSompi: undefined })).toBeNull();
    expect(eventGuessFeeClaim({ shape: 'chess', phase: 3, coinSompi: 8000000, feeBps: 200 })).toBeNull();
    expect(eventGuessFeeClaim({ shape: 'price_line', phase: 3, coinSompi: 8000000, feeBps: 200 })).toBeNull();
    const rows = eventTerminalRows(feeCoin);
    expect(rows.find((row) => row.label === 'Owner claim').value).toContain('0.0008 KAS');
    expect(rows.filter((row) => row.label === 'Owner claim')).toHaveLength(1);
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(/at any time/);
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
    const hidden = eventTerminalRows({ ...feeCoin, coinFeeBps: 5001 });
    expect(hidden.find((row) => row.label === 'Owner claim').value).toBe('It is not listed, so the owner cannot claim.');
    const open = eventTerminalRows({ shape: 'price_guess', feeBps: 200, attestDaa: 1000000 });
    expect(open.find((row) => row.label === 'Owner claim').value).toBe(GUESS_OWNER_SENTENCE);
    expect(open.map((row) => row.value).join('\n')).not.toMatch(/at any time/);
    const attested = eventTerminalRows({ ...feeCoin, phase: 2, coinSompi: 400000000 });
    expect(attested.find((row) => row.label === 'Owner claim').value).toBe(GUESS_OWNER_SENTENCE);
    const price = eventTerminalRows({
      shape: 'price_line',
      feeBps: 200,
      phase: 3,
      coinSompi: 8000000,
      thresholdE8: 3000000,
      keepBps: 2500,
    });
    expect(price.find((row) => row.label === 'Owner claim').value).toBe(OWNER_CLAIM_SENTENCE);
    expect(eventGuessFeeClaim({ ...feeCoin, attestDaa: 1000000 }).accepted).toBe(true);
    const shown = Object.values(quote).filter((value) => typeof value === 'string').join('\n');
    expect(shown).not.toContain(A);
  });

  it('quotes the nearest cent pay entry from the block score', () => {
    const ready = {
      shape: 'price_guess',
      phase: 2,
      pool: 400,
      feeBps: 200,
      bestSet: 1,
      coinSompi: 400000000,
      finalizeDaa: 1865000,
      daa: 1865000,
      owner: A,
    };
    const quote = eventGuessFinalize(ready);
    expect(quote.accepted).toBe(true);
    expect(quote.payUnits).toBe(392n);
    expect(quote.feeUnits).toBe(8n);
    expect(quote.nextCoinSompi).toBe(8000000n);
    expect(quote.nextPhase).toBe(3n);
    expect(quote.inputs).toBe(1);
    expect(quote.outputs).toBe(2);
    expect(eventGuessFinalizeSentence(quote)).toBe(
      'The recorded guess is paid 3.92 KAS. The next coin holds 0.08 KAS.',
    );
    const early = eventGuessFinalize({ ...ready, daa: 1864999 });
    expect(early.reason).toBe('early');
    expect(eventGuessFinalizeSentence(early)).toBe('This pay waits until block score 1865000.');
    expect(eventGuessFinalize({ ...ready, daa: 1865001 }).accepted).toBe(true);
    expect(eventGuessFinalize({ ...ready, phase: 1 }).reason).toBe('phase');
    expect(eventGuessFinalize({ ...ready, phase: 3, coinSompi: 8000000 })).toBeNull();
    expect(eventGuessFinalize({ ...ready, bestSet: 0 }).reason).toBe('record');
    expect(eventGuessFinalize({ ...ready, coinSompi: 399999999 }).reason).toBe('coin');
    expect(eventGuessFinalize({ ...ready, feeBps: 5001 }).reason).toBe('listed');
    expect(eventGuessFinalizeSentence(eventGuessFinalize({ ...ready, coinFeeBps: 0 }))).toBe(
      'The recorded guess is paid 4 KAS. The next coin holds 0 KAS.',
    );
    expect(eventGuessFinalize({ ...ready, daa: undefined })).toBeNull();
    expect(eventGuessFinalize({ ...ready, finalizeDaa: undefined })).toBeNull();
    expect(eventGuessFinalize({ shape: 'price_line', finalizeDaa: 1865000, daa: 1865000 })).toBeNull();
    expect(eventGuessFinalize({ shape: 'chess', finalizeDaa: 1865000, daa: 1865000 })).toBeNull();
    const rows = eventTerminalRows(ready);
    expect(rows.find((row) => row.label === 'Finalize').value).toContain('The next coin holds 0.08 KAS.');
    expect(rows.find((row) => row.label === 'Pay').value).toContain('3.92 KAS');
    expect(rows.filter((row) => row.label === 'Finalize')).toHaveLength(1);
    const earlyRows = eventTerminalRows({ ...ready, daa: 1864999 });
    expect(earlyRows.find((row) => row.label === 'Pay')).toBeUndefined();
    expect(earlyRows.find((row) => row.label === 'Finalize').value).toContain('waits until block score 1865000');
    expect(rows.find((row) => row.label === 'Owner claim').value).toBe(GUESS_OWNER_SENTENCE);
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(/at any time/);
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
    expect(eventTerminalRows({ shape: 'price_guess', feeBps: 200, pool: 400, phase: 2, bestSet: 1, coinSompi: 400000000 }).find((row) => row.label === 'Finalize')).toBeUndefined();
    const shown = Object.values(quote).filter((value) => typeof value === 'string').join('\n');
    expect(shown).not.toContain(A);
  });

  it('quotes the 0.5 KAS a nearest cent receipt returns', () => {
    const feeCoin = {
      shape: 'price_guess',
      phase: 3,
      pool: 400,
      feeBps: 200,
      coinSompi: 8000000,
      receiptSompi: 50000000,
      release: true,
      owner: A,
    };
    const quote = eventGuessRelease(feeCoin);
    expect(quote.accepted).toBe(true);
    expect(quote.receiptSompi).toBe(50000000n);
    expect(quote.nextCoinSompi).toBe(8000000n);
    expect(quote.nextPhase).toBe(3n);
    expect(quote.inputs).toBe(2);
    expect(quote.outputs).toBe(2);
    expect(quote.authOutputs).toBe(1);
    expect(eventGuessReleaseSentence(quote)).toBe(
      'The receipt returns 0.5 KAS. The fee coin stays 0.08 KAS.',
    );
    expect(eventGuessRelease({ ...feeCoin, phase: 2, coinSompi: 400000000 }).reason).toBe('phase');
    expect(eventGuessReleaseSentence(eventGuessRelease({ ...feeCoin, phase: 2, coinSompi: 400000000 }))).toBe(
      'This release waits until the pay entry leaves the fee in the coin.',
    );
    expect(eventGuessRelease({ ...feeCoin, coinSompi: 8000001 }).reason).toBe('coin');
    expect(eventGuessRelease({ ...feeCoin, receiptSompi: 49999999 }).reason).toBe('receipt');
    expect(eventGuessRelease({ ...feeCoin, receiptSompi: undefined }).reason).toBe('receipt');
    expect(eventGuessRelease({ ...feeCoin, feeBps: 5001 }).reason).toBe('listed');
    expect(eventGuessReleaseSentence(eventGuessRelease({ ...feeCoin, coinFeeBps: 0, coinSompi: 0 }))).toBe(
      'The receipt returns 0.5 KAS. The fee coin stays 0 KAS.',
    );
    expect(eventGuessRelease({ ...feeCoin, release: false })).toBeNull();
    expect(eventGuessRelease({ ...feeCoin, release: { owner: A } }).accepted).toBe(true);
    expect(eventGuessRelease({ shape: 'price_line', phase: 3, release: true, coinSompi: 8000000 })).toBeNull();
    expect(eventGuessRelease({ shape: 'chess', release: true })).toBeNull();
    const rows = eventTerminalRows(feeCoin);
    expect(rows.find((row) => row.label === 'Release').value).toBe('The receipt returns 0.5 KAS. The fee coin stays 0.08 KAS.');
    expect(rows.filter((row) => row.label === 'Release')).toHaveLength(1);
    expect(rows.find((row) => row.label === 'Owner claim').value).toContain('0.0008 KAS');
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(/at any time/);
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
    expect(eventTerminalRows({ ...feeCoin, release: false }).find((row) => row.label === 'Release')).toBeUndefined();
    const shown = [quote, eventGuessRelease({ ...feeCoin, release: { owner: A } })]
      .flatMap((item) => Object.values(item).filter((value) => typeof value === 'string'))
      .join('\n');
    expect(shown).not.toContain(A);
  });

  it('quotes the close score and the attested cent', () => {
    const open = {
      shape: 'price_guess',
      phase: 0,
      feeBps: 200,
      coinSompi: 400000000,
      closeDaa: 1000000,
      daa: 1000000,
      owner: A,
    };
    const seal = eventGuessSeal(open);
    expect(seal.accepted).toBe(true);
    expect(seal.nextPhase).toBe(1n);
    expect(seal.nextCoinSompi).toBe(400000000n);
    expect(seal.inputs).toBe(1);
    expect(seal.outputs).toBe(1);
    expect(seal.authOutputs).toBe(1);
    expect(eventGuessSealSentence(seal)).toBe(
      'Entries stop at block score 1000000. The coin stays 4 KAS.',
    );
    const earlySeal = eventGuessSeal({ ...open, daa: 999999 });
    expect(earlySeal.reason).toBe('early');
    expect(eventGuessSealSentence(earlySeal)).toBe('Entries stay open until block score 1000000.');
    expect(eventGuessSeal({ ...open, phase: 1 })).toBeNull();
    expect(eventGuessSeal({ ...open, feeBps: 5001 }).reason).toBe('listed');
    expect(eventGuessSeal({ ...open, daa: undefined })).toBeNull();
    expect(eventGuessSeal({ ...open, closeDaa: undefined })).toBeNull();
    expect(eventGuessSeal({ shape: 'price_line', closeDaa: 1000000, daa: 1000000, coinSompi: 1, feeBps: 200 })).toBeNull();
    const sealed = {
      shape: 'price_guess',
      phase: 1,
      feeBps: 200,
      coinSompi: 400000000,
      attestDaa: 1864000,
      daa: 1864000,
      priceE8: 2500000,
      owner: A,
    };
    const attest = eventGuessAttest(sealed);
    expect(attest.accepted).toBe(true);
    expect(attest.settled).toBe(3n);
    expect(attest.nextPhase).toBe(2n);
    expect(attest.nextCoinSompi).toBe(400000000n);
    expect(attest.inputs).toBe(1);
    expect(attest.outputs).toBe(1);
    expect(eventGuessAttestSentence(attest)).toBe(
      'The attested price is 3 cents. The coin stays 4 KAS.',
    );
    expect(eventGuessAttest({ ...sealed, priceE8: 2499999 }).settled).toBe(2n);
    expect(eventGuessAttest({ ...sealed, priceE8: 2822000 }).settled).toBe(3n);
    const earlyAttest = eventGuessAttest({ ...sealed, daa: 1863999 });
    expect(earlyAttest.reason).toBe('early');
    expect(eventGuessAttestSentence(earlyAttest)).toBe('The price waits until block score 1864000.');
    expect(eventGuessAttestSentence(eventGuessAttest({ ...sealed, phase: 0 }))).toBe(
      'The price waits until entries stop.',
    );
    expect(eventGuessAttest({ ...sealed, phase: 2 })).toBeNull();
    expect(eventGuessAttest({ ...sealed, feeBps: 5001 }).reason).toBe('listed');
    expect(eventGuessAttest({ ...sealed, priceE8: undefined })).toBeNull();
    expect(eventGuessAttest({ ...sealed, daa: undefined })).toBeNull();
    expect(eventGuessAttest({ shape: 'chess', attestDaa: 1, daa: 1, priceE8: 1 })).toBeNull();
    const sealRows = eventTerminalRows(open);
    expect(sealRows.find((row) => row.label === 'Seal').value).toContain('The coin stays 4 KAS.');
    expect(sealRows.find((row) => row.label === 'Attest')).toBeUndefined();
    const attestRows = eventTerminalRows(sealed);
    expect(attestRows.find((row) => row.label === 'Attest').value).toContain('3 cents');
    expect(attestRows.find((row) => row.label === 'Seal')).toBeUndefined();
    expect(eventTerminalRows({ shape: 'price_guess', feeBps: 200, attestDaa: 1864000 }).find((row) => row.label === 'Attest')).toBeUndefined();
    const shown = [seal, attest].flatMap((item) => Object.values(item).filter((value) => typeof value === 'string')).join('\n');
    expect(shown).not.toContain(A);
    expect([sealRows, attestRows].flatMap((rows) => rows.map((row) => row.value)).join('\n')).not.toMatch(BANNED);
  });

  it('quotes the price line close and the side a price records', () => {
    const open = {
      shape: 'price_line',
      phase: 0,
      feeBps: 200,
      thresholdE8: 3000000,
      keepBps: 2500,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      coinSompi: 200000000,
      closeDaa: 1000000,
      daa: 1000000,
      owner: A,
    };
    const close = eventLineClose(open);
    expect(close.accepted).toBe(true);
    expect(close.nextPhase).toBe(1n);
    expect(close.minSompi).toBe(195000000n);
    expect(close.maxSompi).toBe(200000000n);
    expect(close.authOutputs).toBe(1);
    expect(eventLineCloseSentence(close)).toBe(
      'Entries stop at block score 1000000. The next coin stays from 1.95 KAS to 2 KAS.',
    );
    const covered = eventLineClose({ ...open, totalH: 100, coinSompi: 100000000 });
    expect(covered.minSompi).toBe(100000000n);
    expect(covered.maxSompi).toBe(100000000n);
    expect(eventLineCloseSentence(covered)).toBe('Entries stop at block score 1000000. The coin stays 1 KAS.');
    expect(eventLineCloseSentence(eventLineClose({ ...open, daa: 999999 }))).toBe(
      'Entries stay open until block score 1000000.',
    );
    expect(eventLineClose({ ...open, totalH: 100, coinSompi: 1 }).reason).toBe('coin');
    expect(eventLineClose({ ...open, phase: 1 })).toBeNull();
    expect(eventLineClose({ ...open, daa: undefined })).toBeNull();
    expect(eventLineClose({ shape: 'price_guess', closeDaa: 1, daa: 1, coinSompi: 1, totalH: 0, totalB: 0 })).toBeNull();
    const lower = eventLinePropose({
      ...open,
      phase: 1,
      priceE8: 2999999,
      roundTs: 1700000000,
    });
    expect(lower.accepted).toBe(true);
    expect(lower.side).toBe(1n);
    expect(lower.nextPhase).toBe(2n);
    expect(eventLineProposeSentence(lower)).toBe(
      'This price is below $0.03, so the lower side is recorded. The next coin stays from 1.95 KAS to 2 KAS.',
    );
    const higher = eventLinePropose({ ...open, priceE8: 3000000, roundTs: 1700000000 });
    expect(higher.side).toBe(0n);
    expect(eventLineProposeSentence(higher)).toContain('at or above $0.03');
    expect(eventLineProposeSentence(higher)).toContain('Entries stop with this proposal.');
    const replaced = eventLinePropose({
      ...open,
      phase: 2,
      priceE8: 2999999,
      roundTs: 1699999999,
      propTs: 1700000000,
    });
    expect(replaced.accepted).toBe(true);
    expect(eventLineProposeSentence(replaced)).toContain('replaces the recorded side');
    expect(eventLinePropose({ ...open, phase: 2, priceE8: 2999999, roundTs: 1700000000, propTs: 1700000000 }).reason).toBe('later');
    expect(eventLinePropose({ ...open, phase: 3, priceE8: 3000000, roundTs: 1 })).toBeNull();
    expect(eventLinePropose({ ...open, priceE8: undefined, roundTs: 1 })).toBeNull();
    expect(eventLinePropose({ shape: 'price_guess', priceE8: 1, roundTs: 1, phase: 1, coinSompi: 1, totalH: 0, totalB: 0 })).toBeNull();
    const rows = eventTerminalRows(open);
    expect(rows.find((row) => row.label === 'Close').value).toContain('from 1.95 KAS to 2 KAS');
    expect(rows.find((row) => row.label === 'Owner claim').value).toBe(OWNER_CLAIM_SENTENCE);
    expect(rows.find((row) => row.label === 'Proposal')).toBeUndefined();
    const proposed = eventTerminalRows({ ...open, phase: 1, priceE8: 2999999, roundTs: 1700000000 });
    expect(proposed.find((row) => row.label === 'Proposal').value).toContain('lower side');
    expect(proposed.find((row) => row.label === 'Close')).toBeUndefined();
    const plain = eventTerminalRows({ shape: 'price_line', feeBps: 200, thresholdE8: 3000000, keepBps: 2500 });
    expect(plain.find((row) => row.label === 'Close')).toBeUndefined();
    expect(plain.find((row) => row.label === 'Proposal')).toBeUndefined();
    const shown = [close, lower, higher, replaced]
      .flatMap((item) => Object.values(item).filter((value) => typeof value === 'string'))
      .join('\n');
    expect(shown).not.toContain(A);
    expect([rows, proposed, plain].flatMap((list) => list.map((row) => row.value)).join('\n')).not.toMatch(BANNED);
  });

  it('quotes when a price line becomes final and when a refund opens', () => {
    const proposed = {
      shape: 'price_line',
      phase: 2,
      feeBps: 200,
      thresholdE8: 3000000,
      keepBps: 2500,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      coinSompi: 200000000,
      finalizeDaa: 1865000,
      daa: 1865000,
      propSide: 0,
      owner: A,
    };
    const finalQuote = eventLineFinal(proposed);
    expect(finalQuote.accepted).toBe(true);
    expect(finalQuote.nextPhase).toBe(3n);
    expect(finalQuote.propSide).toBe(0n);
    expect(finalQuote.minSompi).toBe(195000000n);
    expect(finalQuote.authOutputs).toBe(1);
    expect(eventLineFinalSentence(finalQuote)).toBe(
      'The higher side becomes final at block score 1865000. The next coin stays from 1.95 KAS to 2 KAS.',
    );
    expect(eventLineFinalSentence(eventLineFinal({ ...proposed, propSide: 1 }))).toContain('The lower side becomes final');
    expect(eventLineFinalSentence(eventLineFinal({ ...proposed, propSide: undefined }))).toContain('The recorded side becomes final');
    expect(eventLineFinalSentence(eventLineFinal({ ...proposed, daa: 1864999 }))).toBe(
      'The recorded side waits until block score 1865000.',
    );
    expect(eventLineFinal({ ...proposed, phase: 1 }).reason).toBe('phase');
    expect(eventLineFinal({ ...proposed, phase: 3 })).toBeNull();
    expect(eventLineFinal({ ...proposed, totalH: 100, coinSompi: 1 }).reason).toBe('coin');
    expect(eventLineFinal({ ...proposed, finalizeDaa: undefined })).toBeNull();
    expect(eventLineFinal({ shape: 'price_guess', phase: 2, finalizeDaa: 1, daa: 1, coinSompi: 1, totalH: 0, totalB: 0 })).toBeNull();
    const covered = {
      shape: 'price_line',
      phase: 0,
      feeBps: 200,
      totalH: 100,
      totalB: 0,
      coinSompi: 100000000,
      refundDaa: 2000000,
      daa: 2000000,
      owner: A,
    };
    const refund = eventLineRefund(covered);
    expect(refund.accepted).toBe(true);
    expect(refund.nextPhase).toBe(4n);
    expect(refund.minSompi).toBe(100000000n);
    expect(refund.maxSompi).toBe(100000000n);
    expect(eventLineRefundSentence(refund)).toBe('A refund opens at block score 2000000. The coin stays 1 KAS.');
    expect(eventLineRefund({ ...covered, phase: 1 }).accepted).toBe(true);
    expect(eventLineRefundSentence(eventLineRefund({ ...covered, daa: 1999999 }))).toBe(
      'A refund waits until block score 2000000.',
    );
    expect(eventLineRefund({ ...covered, phase: 2 })).toBeNull();
    expect(eventLineRefund({ ...covered, coinSompi: 1 }).reason).toBe('coin');
    expect(eventLineRefund({ shape: 'tictactoe', refundDaa: 1, daa: 1 })).toBeNull();
    const finalRows = eventTerminalRows(proposed);
    expect(finalRows.find((row) => row.label === 'Final').value).toContain('The higher side becomes final');
    expect(finalRows.find((row) => row.label === 'Owner claim').value).toBe(OWNER_CLAIM_SENTENCE);
    expect(finalRows.find((row) => row.label === 'Refund')).toBeUndefined();
    const refundRows = eventTerminalRows(covered);
    expect(refundRows.find((row) => row.label === 'Refund').value).toContain('The coin stays 1 KAS.');
    expect(refundRows.find((row) => row.label === 'Final')).toBeUndefined();
    const plain = eventTerminalRows({ shape: 'price_line', feeBps: 200, thresholdE8: 3000000, keepBps: 2500 });
    expect(plain.find((row) => row.label === 'Final')).toBeUndefined();
    expect(plain.find((row) => row.label === 'Refund')).toBeUndefined();
    const text = [finalQuote, refund]
      .flatMap((item) => Object.values(item).filter((value) => typeof value === 'string'))
      .join('\n');
    expect(text).not.toContain(A);
    expect([finalRows, refundRows, plain].flatMap((list) => list.map((row) => row.value)).join('\n')).not.toMatch(BANNED);
  });

  it('quotes the coin a price line receipt pay leaves', () => {
    const board = {
      shape: 'price_line',
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 200,
      side: 0,
      amountUnits: 6000,
      coinSompi: 100000000000n,
      receiptSompi: 50000000n,
      nH: 2,
      nB: 2,
      claimed: 0,
    };
    const moving = eventLinePayCoin(board);
    expect(moving.accepted).toBe(true);
    expect(moving.ends).toBe(false);
    expect(moving.authOutputs).toBe(1);
    expect(moving.nextCoinSompi).toBe(91080000000n);
    expect(moving.ownerMinSompi).toBe(8965000000n);
    expect(eventLinePayCoinSentence(moving)).toBe(
      'The next coin holds 910.8 KAS. The receipt owner output is at least 89.65 KAS.',
    );
    expect(eventPaySentence(eventPayQuote(board))).toBe(
      'This receipt is on the side that matches the result. It is paid 89.2 KAS.',
    );
    const last = eventLinePayCoin({ ...board, nH: 1, nB: 0 });
    expect(last.accepted).toBe(true);
    expect(last.feeSompi).toBe(800000000n);
    expect(eventLinePayCoinSentence(last)).toBe(
      'The next coin holds 910.8 KAS and keeps at least the 8 KAS fee. The receipt owner output is at least 89.65 KAS.',
    );
    const ended = eventLinePayCoin({
      ...board,
      feeBps: 0,
      nH: 1,
      nB: 1,
      claimed: 1,
    });
    expect(ended.ends).toBe(true);
    expect(ended.authOutputs).toBe(0);
    expect(ended.ownerMinSompi).toBe(100045000000n);
    expect(eventLinePayCoinSentence(ended)).toBe(
      'The coin ends. The receipt owner output is at least 1000.45 KAS.',
    );
    const refundPay = eventLinePayCoin({
      shape: 'price_line',
      phase: 4,
      amountUnits: 100,
      coinSompi: 200000000n,
      receiptSompi: 50000000n,
      nH: 2,
      nB: 2,
      claimed: 0,
    });
    expect(refundPay.ends).toBe(false);
    expect(refundPay.nextCoinSompi).toBe(100000000n);
    expect(eventLinePayCoinSentence(refundPay)).toBe(
      'The next coin holds 1 KAS. The receipt owner output is at least 1.45 KAS.',
    );
    expect(eventLinePayCoin({ ...board, coinSompi: 100000000n }).reason).toBe('coin');
    expect(eventLinePayCoinSentence(eventLinePayCoin({ ...board, coinSompi: 100000000n }))).toBe(
      'The coin does not cover this pay.',
    );
    expect(eventLinePayCoin({ ...board, nH: 1, nB: 0, coinSompi: 9719000000n }).reason).toBe('fee');
    expect(eventLinePayCoin({ ...board, claimed: 4 }).reason).toBe('count');
    expect(eventLinePayCoin({ ...board, nH: undefined, nB: undefined, claimed: undefined })).toBeNull();
    expect(eventLinePayCoin({ ...board, receiptSompi: undefined })).toBeNull();
    expect(eventLinePayCoin({ ...board, phase: 2 })).toBeNull();
    expect(eventLinePayCoin({ shape: 'price_guess', phase: 3, coinSompi: 1, receiptSompi: 1, pool: 400, feeBps: 200 })).toBeNull();
    const rows = eventTerminalRows(board);
    expect(rows.find((row) => row.label === 'Pay').value).toContain('89.2 KAS');
    expect(rows.find((row) => row.label === 'Pay coin').value).toContain('910.8 KAS');
    expect(rows.find((row) => row.label === 'Owner claim').value).toBe(OWNER_CLAIM_SENTENCE);
    const shortRows = eventTerminalRows({ ...board, coinSompi: 100000000n });
    expect(shortRows.find((row) => row.label === 'Pay')).toBeUndefined();
    expect(shortRows.find((row) => row.label === 'Pay coin').value).toBe('The coin does not cover this pay.');
    const plain = eventTerminalRows({ shape: 'price_line', feeBps: 200, thresholdE8: 3000000, keepBps: 2500 });
    expect(plain.find((row) => row.label === 'Pay coin')).toBeUndefined();
    const text = [moving, last, ended, refundPay]
      .flatMap((item) => Object.values(item).filter((value) => typeof value === 'string'))
      .join('\n');
    expect(text).not.toMatch(BANNED);
    expect([rows, shortRows, plain].flatMap((list) => list.map((row) => row.value)).join('\n')).not.toMatch(BANNED);
  });

  it('quotes when a supplied receipt can move', () => {
    const line = {
      shape: 'price_line',
      phase: 3,
      feeBps: 200,
      keepBps: 2500,
      thresholdE8: 3000000,
      receiptSompi: 50000000n,
      receiptSide: 0,
      receiptAmount: 6000,
    };
    const finalMove = eventReceiptMove(line);
    expect(finalMove.accepted).toBe(true);
    expect(finalMove.authOutputs).toBe(0);
    expect(eventReceiptMoveSentence(finalMove)).toBe(
      'This receipt is the second input and creates no covenant output.',
    );
    expect(eventReceiptMove({ ...line, phase: 4 }).accepted).toBe(true);
    expect(eventReceiptMoveSentence(eventReceiptMove({ ...line, phase: 2 }))).toBe(
      'This receipt waits until the result is final or a refund is open.',
    );
    expect(eventReceiptMove({ ...line, phase: 0 }).reason).toBe('phase');
    expect(eventReceiptMove({ shape: 'price_line', phase: 3, amountUnits: 6000 })).toBeNull();
    const guess = eventReceiptMove({ shape: 'price_guess', phase: 2, receiptSompi: 50000000n });
    expect(guess.accepted).toBe(true);
    expect(guess.authOutputs).toBe(0);
    expect(eventReceiptMoveSentence(guess)).toBe(
      'This receipt is the second input and creates no covenant output.',
    );
    expect(eventReceiptMove({ shape: 'price_guess', phase: 3, receiptAmount: 100 }).accepted).toBe(true);
    expect(eventReceiptMoveSentence(eventReceiptMove({ shape: 'price_guess', phase: 1, receiptSompi: 50000000n }))).toBe(
      'This receipt waits until the price is attested.',
    );
    expect(eventReceiptMove({ shape: 'price_guess', phase: 2, guessCents: 3 })).toBeNull();
    expect(eventReceiptMove({ shape: 'price_line', receiptSompi: 50000000n })).toBeNull();
    expect(eventReceiptMove({ shape: 'tictactoe', phase: 1, receiptSompi: 1 })).toBeNull();
    const rows = eventTerminalRows(line);
    expect(rows.find((row) => row.label === 'Receipt move').value).toContain('second input');
    expect(rows.find((row) => row.label === 'Owner claim').value).toBe(OWNER_CLAIM_SENTENCE);
    const waiting = eventTerminalRows({ ...line, phase: 1 });
    expect(waiting.find((row) => row.label === 'Receipt move').value).toContain('refund is open');
    const plain = eventTerminalRows({ shape: 'price_line', feeBps: 200, thresholdE8: 3000000, keepBps: 2500 });
    expect(plain.find((row) => row.label === 'Receipt move')).toBeUndefined();
    const text = [finalMove, guess]
      .flatMap((item) => Object.values(item).filter((value) => typeof value === 'string'))
      .join('\n');
    expect(text).not.toMatch(BANNED);
    expect([rows, waiting, plain].flatMap((list) => list.map((row) => row.value)).join('\n')).not.toMatch(BANNED);
  });

  it('names the two coins a tic tac toe join would spend', () => {
    const waiting = {
      shape: 'tictactoe',
      phase: 0,
      amount: 100,
      feeBps: 200,
      joinDeadline: 1000000,
      playDeadline: 2000000,
      turn: 1,
      moves: 0,
      winner: 0,
      cells: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      coinSompi: 100000000,
      xPk: A,
      joiner: B,
      stateOutpoint: { txid: T, index: 0, valueSompi: 100000000 },
      joinerOutpoint: { txid: C, index: 1, valueSompi: 100000000 },
    };
    const named = eventMatchJoinInputs(waiting);
    expect(named.accepted).toBe(true);
    expect(named.version).toBe(1);
    expect(named.submit).toBe(false);
    expect(named.covenantBound).toBe(true);
    expect(named.sighash).toBeUndefined();
    expect(named.inputs[0]).toEqual({
      index: 0, role: 'state', txid: T, outpointIndex: 0n, valueSompi: 100000000n, covenant: true,
    });
    expect(named.inputs[1].role).toBe('joiner');
    expect(named.inputs[1].covenant).toBe(false);
    expect(named.inputs[1].outpointIndex).toBe(1n);
    expect(named.outputs).toEqual([{ index: 0, role: 'state', valueSompi: 200000000n, covenant: true }]);
    expect(eventMatchJoinInputsSentence(named)).toBe(
      'Input 0 is the waiting coin of 1 KAS. Input 1 matches that amount. No other input is accepted. Output 0 is the live coin of 2 KAS. This page does not send KAS.',
    );
    expect(eventMatchJoinInputs({ ...waiting, joinerOutpoint: { txid: T, index: 0, valueSompi: 100000000 } }).reason).toBe('duplicate');
    expect(eventMatchJoinInputs({ ...waiting, signature: '00' }).reason).toBe('signed');
    expect(eventMatchJoinInputs({ ...waiting, joinerOutpoint: undefined }).reason).toBe('joiner');
    expect(eventMatchJoinInputs({ ...waiting, stateOutpoint: { txid: T, index: 0, valueSompi: 1 } }).reason).toBe('coin');
    expect(eventMatchJoinInputs({
      ...waiting,
      joinerOutpoint: { txid: C, index: 1, valueSompi: 150000000 },
    }).reason).toBe('match');
    expect(eventMatchJoinInputs({ ...waiting, joiner: A }).reason).toBe('same');
    expect(eventMatchJoinInputsSentence(eventMatchJoinInputs({ ...waiting, joiner: A }))).toBe('');
    expect(eventMatchJoinInputs({ shape: 'price_line', stateOutpoint: waiting.stateOutpoint })).toBeNull();
    const bare = { ...waiting };
    delete bare.stateOutpoint;
    delete bare.joinerOutpoint;
    expect(eventMatchJoinInputs(bare)).toBeNull();
    const rows = eventTerminalRows(waiting);
    expect(rows.find((row) => row.label === 'Join coins').value).toContain('live coin of 2 KAS');
    expect(eventTerminalRows(bare).find((row) => row.label === 'Join coins')).toBeUndefined();
    const text = rows.map((row) => row.value).join('\n');
    expect(text).not.toContain(T);
    expect(text).not.toContain(C);
    expect(text).not.toContain(A);
    expect(text).not.toContain(B);
    expect(text).not.toMatch(BANNED);
  });

  it('names the state coin and the receipt coin', () => {
    const pay = {
      shape: 'price_line',
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 200,
      side: 0,
      amountUnits: 6000,
      coinSompi: 100000000000n,
      receiptSompi: 50000000n,
      nH: 1,
      nB: 0,
      claimed: 0,
      stateOutpoint: { txid: T, index: 0, valueSompi: 100000000000n },
      receiptOutpoint: { txid: C, index: 1, valueSompi: 50000000n },
    };
    const named = eventReceiptInputs(pay);
    expect(named.accepted).toBe(true);
    expect(named.version).toBe(1);
    expect(named.submit).toBe(false);
    expect(named.covenantBound).toBe(true);
    expect(named.sighash).toBeUndefined();
    expect(named.kind).toBe('pay');
    expect(named.inputs[0].covenant).toBe(true);
    expect(named.inputs[1]).toEqual({
      index: 1, role: 'receipt', txid: C, outpointIndex: 1n, valueSompi: 50000000n, covenant: true,
    });
    expect(named.outputs[0].valueSompi).toBe(91080000000n);
    expect(named.outputs[1].minSompi).toBe(8965000000n);
    expect(eventReceiptInputsSentence(named)).toBe(
      'Input 0 is the state coin of 1000 KAS. Input 1 is the receipt coin of 0.5 KAS. It is two inputs of this covenant. A plain input beside them is allowed. Output 0 is the next coin of 910.8 KAS. The receipt owner output is at least 89.65 KAS. This page does not send KAS.',
    );
    const ended = eventReceiptInputs({ ...pay, feeBps: 0, nH: 1, nB: 1, claimed: 1 });
    expect(ended.kind).toBe('pay');
    expect(ended.covenantBound).toBe(false);
    expect(ended.authOutputs).toBe(0);
    expect(eventReceiptInputsSentence(ended)).toBe(
      'Input 0 is the state coin of 1000 KAS. Input 1 is the receipt coin of 0.5 KAS. It is two inputs of this covenant. A plain input beside them is allowed. The coin ends. The receipt owner output is at least 1000.45 KAS. This page does not send KAS.',
    );
    const release = eventReceiptInputs({
      shape: 'price_guess',
      phase: 3,
      release: true,
      pool: 400,
      feeBps: 200,
      coinSompi: 8000000n,
      receiptSompi: 50000000n,
      stateOutpoint: { txid: T, index: 0, valueSompi: 8000000n },
      receiptOutpoint: { txid: C, index: 1, valueSompi: 50000000n },
    });
    expect(release.kind).toBe('release');
    expect(release.inputs[0].covenant).toBe(true);
    expect(release.inputs[1].covenant).toBe(true);
    expect(eventReceiptInputsSentence(release)).toBe(
      'Input 0 is the fee coin of 0.08 KAS. Input 1 is the receipt coin of 0.5 KAS. It is two inputs of this covenant. A plain input beside them is allowed. Output 0 stays 0.08 KAS. The receipt owner output stays from 0.45 KAS to 0.5 KAS. This page does not send KAS.',
    );
    const closer = eventReceiptInputs({
      shape: 'price_guess',
      phase: 2,
      pool: 400,
      feeBps: 200,
      settled: 3,
      bestSet: 0,
      guessCents: 4,
      coinSompi: 400000000n,
      receiptSompi: 50000000n,
      stateOutpoint: { txid: T, index: 2, valueSompi: 400000000n },
      receiptOutpoint: { txid: C, index: 3, valueSompi: 50000000n },
    });
    expect(closer.kind).toBe('improve');
    expect(closer.outputs[0].valueSompi).toBe(400000000n);
    expect(eventReceiptInputsSentence(closer)).toBe(
      'Input 0 is the state coin of 4 KAS. Input 1 is the receipt coin of 0.5 KAS. It is two inputs of this covenant. A plain input beside them is allowed. Output 0 stays 4 KAS. The receipt owner output stays from 0.45 KAS to 0.5 KAS. This page does not send KAS.',
    );
    expect(eventReceiptInputs({ ...pay, receiptOutpoint: { txid: T, index: 0, valueSompi: 50000000n } }).reason).toBe('duplicate');
    expect(eventReceiptInputs({ ...pay, signature: '00' }).reason).toBe('signed');
    expect(eventReceiptInputs({ ...pay, receiptOutpoint: undefined }).reason).toBe('receipt');
    expect(eventReceiptInputs({
      ...pay,
      stateOutpoint: { txid: T, index: 0, valueSompi: 1n },
    }).reason).toBe('outpoint');
    expect(eventReceiptInputs({
      ...pay,
      receiptOutpoint: { txid: C, index: 1, valueSompi: 1n },
    }).reason).toBe('value');
    expect(eventReceiptInputs({
      shape: 'price_guess',
      phase: 2,
      feeBps: 5001,
      pool: 400,
      settled: 3,
      bestSet: 0,
      guessCents: 4,
      coinSompi: 400000000n,
      receiptSompi: 50000000n,
      stateOutpoint: pay.stateOutpoint,
      receiptOutpoint: pay.receiptOutpoint,
    }).reason).toBe('listed');
    const bare = { ...pay };
    delete bare.stateOutpoint;
    delete bare.receiptOutpoint;
    expect(eventReceiptInputs(bare)).toBeNull();
    expect(eventReceiptInputs({ shape: 'tictactoe', stateOutpoint: pay.stateOutpoint, receiptOutpoint: pay.receiptOutpoint })).toBeNull();
    const rows = eventTerminalRows(pay);
    expect(rows.find((row) => row.label === 'Receipt coins').value).toContain('910.8 KAS');
    expect(eventTerminalRows(bare).find((row) => row.label === 'Receipt coins')).toBeUndefined();
    const text = [named, ended, release, closer]
      .flatMap((item) => Object.values(item).filter((value) => typeof value === 'string'))
      .join('\n');
    expect(text).not.toMatch(BANNED);
    expect(rows.map((row) => row.value).join('\n')).not.toContain(T);
    expect(rows.map((row) => row.value).join('\n')).not.toContain(C);
    expect(rows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
  });

  it('names the one coin a tic tac toe entry spends', () => {
    const waiting = {
      shape: 'tictactoe',
      phase: 0,
      amount: 100,
      feeBps: 200,
      joinDeadline: 1000000,
      playDeadline: 2000000,
      turn: 1,
      moves: 0,
      winner: 0,
      cells: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      coinSompi: 100000000n,
      xPk: A,
      stateOutpoint: { txid: T, index: 0, valueSompi: 100000000n },
    };
    const cancel = eventMatchStateInputs({ ...waiting, cancel: true });
    expect(cancel.accepted).toBe(true);
    expect(cancel.version).toBe(1);
    expect(cancel.submit).toBe(false);
    expect(cancel.covenantBound).toBe(false);
    expect(cancel.sighash).toBeUndefined();
    expect(cancel.kind).toBe('cancel');
    expect(cancel.authOutputs).toBe(0);
    expect(cancel.inputs[0].covenant).toBe(true);
    expect(cancel.outputs[0].minSompi).toBe(95000000n);
    expect(cancel.outputs[0].maxSompi).toBe(100000000n);
    expect(eventMatchStateInputsSentence(cancel)).toBe(
      'Input 0 is the waiting coin of 1 KAS. No other input is accepted. The opener output stays from 0.95 KAS to 1 KAS. This page does not send KAS.',
    );
    const refund = eventMatchStateInputs({ ...waiting, daa: 1000000 });
    expect(refund.kind).toBe('refund');
    expect(eventMatchStateInputsSentence(refund)).toBe(eventMatchStateInputsSentence(cancel));
    const live = {
      ...waiting,
      phase: 1,
      coinSompi: 200000000n,
      stateOutpoint: { txid: T, index: 4, valueSompi: 200000000n },
    };
    const move = eventMatchStateInputs({ ...live, cell: 0 });
    expect(move.kind).toBe('move');
    expect(move.covenantBound).toBe(true);
    expect(move.authOutputs).toBe(1);
    expect(move.outputs[0].valueSompi).toBe(200000000n);
    expect(eventMatchStateInputsSentence(move)).toBe(
      'Input 0 is the live coin of 2 KAS. No other input is accepted. Output 0 stays 2 KAS. This page does not send KAS.',
    );
    const resign = eventMatchStateInputs({ ...live, resign: true });
    expect(resign.kind).toBe('resign');
    expect(eventMatchStateInputsSentence(resign)).toBe(eventMatchStateInputsSentence(move));
    const timeout = eventMatchStateInputs({ ...live, playDaa: 2000000 });
    expect(timeout.kind).toBe('timeout');
    expect(eventMatchStateInputsSentence(timeout)).toBe(eventMatchStateInputsSentence(move));
    expect(eventMatchStateInputs({ ...waiting, cancel: true, signature: '00' }).reason).toBe('signed');
    expect(eventMatchStateInputs({
      ...waiting,
      cancel: true,
      stateOutpoint: { txid: T, index: 0, valueSompi: 1n },
    }).reason).toBe('outpoint');
    const bare = { ...waiting, cancel: true };
    delete bare.stateOutpoint;
    expect(eventMatchStateInputs(bare)).toBeNull();
    expect(eventMatchStateInputs({ shape: 'price_line', stateOutpoint: waiting.stateOutpoint, cancel: true })).toBeNull();
    const rows = eventTerminalRows({ ...waiting, cancel: true });
    expect(rows.find((row) => row.label === 'State coin').value).toContain('0.95 KAS');
    const shown = rows.map((row) => row.value).join('\n');
    expect(shown).not.toContain(T);
    expect(shown).not.toContain(A);
    expect(shown).not.toMatch(BANNED);
  });

it('names the live coin a finished tic tac toe pays', () => {
    const finished = {
      shape: 'tictactoe',
      phase: 2,
      amount: 100,
      feeBps: 200,
      joinDeadline: 1,
      playDeadline: 2,
      turn: 1,
      moves: 5,
      winner: 1,
      cells: [1, 1, 1, 2, 2, 0, 0, 0, 0],
      coinSompi: 200000000,
      stateOutpoint: { txid: T, index: 0, valueSompi: 200000000 },
    };
    const win = eventMatchClaimInputs(finished);
    expect(win.accepted).toBe(true);
    expect(win.version).toBe(1);
    expect(win.submit).toBe(false);
    expect(win.covenantBound).toBe(true);
    expect(win.sighash).toBeUndefined();
    expect(win.kind).toBe('win');
    expect(win.authOutputs).toBe(1);
    expect(win.inputs[0].covenant).toBe(true);
    expect(win.outputs[0].valueSompi).toBe(4000000n);
    expect(win.outputs[1].minSompi).toBe(191000000n);
    expect(win.outputs[1].maxSompi).toBe(196000000n);
    expect(eventMatchClaimInputsSentence(win)).toBe(
      'Input 0 is the live coin of 2 KAS. It is the one input of this covenant. A plain input beside it is allowed. Output 0 is the fee coin of 0.04 KAS. The winner output stays from 1.91 KAS to 1.96 KAS. This page does not send KAS.',
    );
    const noFee = eventMatchClaimInputs({ ...finished, feeBps: 0 });
    expect(noFee.covenantBound).toBe(false);
    expect(noFee.authOutputs).toBe(0);
    expect(noFee.outputs).toHaveLength(1);
    expect(noFee.outputs[0].minSompi).toBe(195000000n);
    expect(noFee.outputs[0].maxSompi).toBe(200000000n);
    expect(eventMatchClaimInputsSentence(noFee)).toBe(
      'Input 0 is the live coin of 2 KAS. It is the one input of this covenant. A plain input beside it is allowed. The winner output stays from 1.95 KAS to 2 KAS. This page does not send KAS.',
    );
    const floored = eventMatchClaimInputs({ ...finished, feeBps: 1 });
    expect(floored.covenantBound).toBe(false);
    expect(floored.outputs).toHaveLength(1);
    const draw = eventMatchClaimInputs({ ...finished, winner: 3, moves: 9, feeBps: 5000 });
    expect(draw.kind).toBe('draw');
    expect(draw.covenantBound).toBe(false);
    expect(draw.authOutputs).toBe(0);
    expect(draw.outputs[0].maxSompi).toBe(100000000n);
    expect(draw.outputs[1].maxSompi).toBe(100000000n);
    expect(draw.togetherMin).toBe(195000000n);
    expect(draw.togetherMax).toBe(200000000n);
    expect(eventMatchClaimInputsSentence(draw)).toBe(
      'Input 0 is the live coin of 2 KAS. It is the one input of this covenant. A plain input beside it is allowed. Each return is at most 1 KAS. Together they stay from 1.95 KAS to 2 KAS. This page does not send KAS.',
    );
    expect(eventMatchClaimInputs({ ...finished, signature: '00' }).reason).toBe('signed');
    expect(eventMatchClaimInputs({ ...finished, signature: '00' }).signature).toBeUndefined();
    expect(eventMatchClaimInputsSentence(eventMatchClaimInputs({ ...finished, signature: '00' }))).toBe(
      'This plan refuses a signature. This page does not send KAS.',
    );
    expect(eventMatchClaimInputs({
      ...finished,
      stateOutpoint: { txid: T, index: 0, valueSompi: 1 },
    }).reason).toBe('outpoint');
    expect(eventMatchClaimInputs({ ...finished, phase: 1 })).toBeNull();
    expect(eventMatchClaimInputs({ ...finished, stateOutpoint: { txid: 'zz', index: 0, valueSompi: 1 } })).toBeNull();
    const bare = { ...finished };
    delete bare.stateOutpoint;
    expect(eventMatchClaimInputs(bare)).toBeNull();
    expect(eventMatchClaimInputs({ shape: 'chess', stateOutpoint: finished.stateOutpoint })).toBeNull();
    const rows = eventTerminalRows(finished);
    expect(rows.find((row) => row.label === 'Claim').value).toContain('1.96 KAS');
    expect(rows.find((row) => row.label === 'Claim coins').value).toContain('1.91 KAS');
    expect(rows.find((row) => row.label === 'State coin')).toBeUndefined();
    expect(rows.find((row) => row.label === 'Owner coins')).toBeUndefined();
    const shown = rows.map((row) => row.value).join('\n');
    expect(shown).not.toContain(T);
    expect(shown).not.toMatch(BANNED);
  });

  it('names the coin a nearest cent seal, attestation, or pay entry spends', () => {
    const open = {
      shape: 'price_guess',
      phase: 0,
      pool: 400,
      feeBps: 200,
      coinSompi: 400000000,
      closeDaa: 1000000,
      daa: 1000000,
      stateOutpoint: { txid: T, index: 2, valueSompi: 400000000 },
    };
    const seal = eventGuessOneInputs(open);
    expect(seal.accepted).toBe(true);
    expect(seal.version).toBe(1);
    expect(seal.submit).toBe(false);
    expect(seal.sighash).toBeUndefined();
    expect(seal.kind).toBe('seal');
    expect(seal.covenantBound).toBe(true);
    expect(seal.authOutputs).toBe(1);
    expect(seal.outputs[0].valueSompi).toBe(400000000n);
    expect(eventGuessOneInputsSentence(seal)).toBe(
      'Input 0 is the state coin of 4 KAS. It is the one input of this covenant. A plain input beside it is allowed. Output 0 stays 4 KAS. This page does not send KAS.',
    );
    const sealed = {
      ...open,
      phase: 1,
      attestDaa: 1864000,
      daa: 1864000,
      priceE8: 2499999,
    };
    const attest = eventGuessOneInputs(sealed);
    expect(attest.kind).toBe('attest');
    expect(eventGuessOneInputsSentence(attest)).toBe(eventGuessOneInputsSentence(seal));
    const ready = {
      shape: 'price_guess',
      phase: 2,
      pool: 400,
      feeBps: 200,
      bestSet: 1,
      coinSompi: 400000000,
      finalizeDaa: 1865000,
      daa: 1865000,
      stateOutpoint: { txid: T, index: 2, valueSompi: 400000000 },
    };
    const pay = eventGuessOneInputs(ready);
    expect(pay.kind).toBe('finalize');
    expect(pay.authOutputs).toBe(1);
    expect(pay.outputs[0].valueSompi).toBe(8000000n);
    expect(pay.outputs[1].minSompi).toBe(387000000n);
    expect(pay.outputs[1].maxSompi).toBe(392000000n);
    expect(eventGuessOneInputsSentence(pay)).toBe(
      'Input 0 is the state coin of 4 KAS. It is the one input of this covenant. A plain input beside it is allowed. Output 0 is the fee coin of 0.08 KAS. The recorded guess output stays from 3.87 KAS to 3.92 KAS. This page does not send KAS.',
    );
    const free = eventGuessOneInputs({ ...ready, feeBps: 0 });
    expect(free.outputs[0].valueSompi).toBe(0n);
    expect(free.outputs[1].minSompi).toBe(395000000n);
    expect(free.outputs[1].maxSompi).toBe(400000000n);
    expect(eventGuessOneInputsSentence(free)).toBe(
      'Input 0 is the state coin of 4 KAS. It is the one input of this covenant. A plain input beside it is allowed. Output 0 is the fee coin of 0 KAS. The recorded guess output stays from 3.95 KAS to 4 KAS. This page does not send KAS.',
    );
    expect(eventGuessOneInputs({ ...open, daa: 999999 })).toBeNull();
    expect(eventGuessOneInputs({ ...open, feeBps: 5001 })).toBeNull();
    expect(eventGuessOneInputs({ ...ready, signature: '00' }).reason).toBe('signed');
    expect(eventGuessOneInputs({
      ...ready,
      stateOutpoint: { txid: T, index: 2, valueSompi: 8000000 },
    }).reason).toBe('outpoint');
    expect(eventGuessOneInputs({ ...ready, stateOutpoint: { txid: 'zz', index: 0, valueSompi: 1 } })).toBeNull();
    const rows = eventTerminalRows(ready);
    expect(rows.find((row) => row.label === 'Finalize coins').value).toContain('3.87 KAS');
    expect(rows.find((row) => row.label === 'Seal coins')).toBeUndefined();
    expect(rows.find((row) => row.label === 'Pay').value).toContain('3.92 KAS');
    const sealRows = eventTerminalRows(open);
    expect(sealRows.find((row) => row.label === 'Seal coins').value).toContain('Output 0 stays 4 KAS');
    expect(sealRows.find((row) => row.label === 'Attest coins')).toBeUndefined();
    expect(sealRows.find((row) => row.label === 'Inputs')).toBeUndefined();
    const shown = rows.map((row) => row.value).join('\n');
    expect(shown).not.toContain(T);
    expect(shown).not.toMatch(BANNED);
  });

  it('names the state coin a price line clock entry keeps', () => {
    const line = {
      shape: 'price_line',
      phase: 0,
      feeBps: 200,
      keepBps: 2500,
      thresholdE8: 3000000,
      totalH: 0,
      totalB: 0,
      coinSompi: 200000000,
      closeDaa: 1000000,
      daa: 1000000,
      priceE8: 3000000,
      roundTs: 10,
      stateOutpoint: { txid: T, index: 1, valueSompi: 200000000 },
    };
    const close = eventLineClockInputs(line);
    expect(close.accepted).toBe(true);
    expect(close.version).toBe(1);
    expect(close.submit).toBe(false);
    expect(close.sighash).toBeUndefined();
    expect(close.kind).toBe('close');
    expect(close.covenantBound).toBe(true);
    expect(close.authOutputs).toBe(1);
    expect(close.inputs).toHaveLength(1);
    expect(close.outputs[0].minSompi).toBe(195000000n);
    expect(close.outputs[0].maxSompi).toBe(200000000n);
    expect(close.outputs[0].covenant).toBe(true);
    expect(eventLineClockInputsSentence(close)).toBe(
      'Input 0 is the state coin of 2 KAS. It is the one input of this covenant. A plain input beside it is allowed. The next coin stays from 1.95 KAS to 2 KAS. This page does not send KAS.',
    );
    expect(eventLineClockInputsSentence(close)).not.toMatch(/only one|exactly one/);
    const proposed = eventLineClockInputs({ ...line, closeDaa: undefined });
    expect(proposed.kind).toBe('propose');
    expect(eventLineClockInputsSentence(proposed)).toBe(eventLineClockInputsSentence(close));
    const covered = eventLineClockInputs({
      ...line,
      closeDaa: undefined,
      priceE8: undefined,
      roundTs: undefined,
      totalH: 100,
      coinSompi: 100000000,
      refundDaa: 2000000,
      daa: 2000000,
      stateOutpoint: { txid: T, index: 1, valueSompi: 100000000 },
    });
    expect(covered.kind).toBe('refund');
    expect(covered.outputs[0].minSompi).toBe(100000000n);
    expect(eventLineClockInputsSentence(covered)).toBe(
      'Input 0 is the state coin of 1 KAS. It is the one input of this covenant. A plain input beside it is allowed. The coin stays 1 KAS. This page does not send KAS.',
    );
    const recorded = {
      ...line,
      phase: 2,
      closeDaa: undefined,
      propTs: 100,
      propSide: 0,
      finalizeDaa: 1865000,
      daa: 1865000,
      roundTs: 50,
    };
    expect(eventLineClockInputs(recorded).kind).toBe('propose');
    expect(eventLineClockInputs({ ...recorded, roundTs: 100 }).kind).toBe('final');
    expect(eventLineClockInputs({ ...line, daa: 999999, priceE8: undefined, roundTs: undefined })).toBeNull();
    expect(eventLineClockInputs({ ...line, totalH: 100, coinSompi: 50000000, priceE8: undefined, roundTs: undefined })).toBeNull();
    expect(eventLineClockInputs({ ...line, signature: '00' }).reason).toBe('signed');
    expect(eventLineClockInputs({
      ...line,
      stateOutpoint: { txid: T, index: 1, valueSompi: 1 },
    }).reason).toBe('outpoint');
    const rows = eventTerminalRows(line);
    expect(rows.find((row) => row.label === 'Clock coins').value).toContain('1.95 KAS');
    expect(rows.filter((row) => row.label === 'Clock coins')).toHaveLength(1);
    expect(rows.find((row) => row.label === 'Inputs')).toBeUndefined();
    expect(rows.find((row) => row.label === 'Owner claim').value).toBe(OWNER_CLAIM_SENTENCE);
    expect(rows.find((row) => row.label === 'Owner coins').value).toContain('1.98 KAS');
    const shown = rows.map((row) => row.value).join('\n');
    expect(shown).not.toContain(T);
    expect(shown).not.toMatch(BANNED);
  });

  it('names the coin an owner claim keeps', () => {
    const price = {
      shape: 'price_line',
      phase: 0,
      feeBps: 200,
      keepBps: 2500,
      thresholdE8: 3000000,
      coinSompi: 200000000,
      totalH: 0,
      totalB: 0,
      stateOutpoint: { txid: T, index: 4, valueSompi: 200000000 },
    };
    const line = eventOwnerCoins(price);
    expect(line.accepted).toBe(true);
    expect(line.version).toBe(1);
    expect(line.submit).toBe(false);
    expect(line.sighash).toBeUndefined();
    expect(line.kind).toBe('price');
    expect(line.covenantBound).toBe(true);
    expect(line.authOutputs).toBe(1);
    expect(line.outputs[0].minSompi).toBe(2000000n);
    expect(line.outputs[0].maxSompi).toBe(199999999n);
    expect(line.outputs[1].maxSompi).toBe(198000000n);
    expect(line.outputs[1].minSompi).toBeUndefined();
    expect(eventOwnerCoinsSentence(line)).toBe(
      'Input 0 is the state coin of 2 KAS. No other input is accepted. Output 0 stays at least 0.02 KAS and below 2 KAS. The owner output is at most 1.98 KAS. This page does not send KAS.',
    );
    const guessRaw = {
      shape: 'price_guess',
      phase: 3,
      pool: 400,
      feeBps: 200,
      coinSompi: 8000000,
      stateOutpoint: { txid: T, index: 5, valueSompi: 8000000 },
    };
    const guess = eventOwnerCoins(guessRaw);
    expect(guess.kind).toBe('guess');
    expect(guess.outputs[0].minSompi).toBe(80000n);
    expect(guess.outputs[1].maxSompi).toBe(7920000n);
    expect(eventOwnerCoinsSentence(guess)).toBe(
      'Input 0 is the fee coin of 0.08 KAS. No other input is accepted. Output 0 stays at least 0.0008 KAS and below 0.08 KAS. The owner output is at most 0.0792 KAS. This page does not send KAS.',
    );
    const ticCoin = {
      shape: 'tictactoe',
      phase: 3,
      amount: 100,
      feeBps: 200,
      joinDeadline: 1,
      playDeadline: 2,
      turn: 1,
      moves: 5,
      winner: 1,
      cells: [1, 1, 1, 0, 0, 0, 0, 0, 0],
      coinSompi: 4000000,
      stateOutpoint: { txid: T, index: 6, valueSompi: 4000000 },
    };
    expect(eventMatchRead(ticCoin).coinMatches).toBe(false);
    const tic = eventOwnerCoins(ticCoin);
    expect(tic.kind).toBe('tic');
    expect(tic.outputs[0].minSompi).toBe(40000n);
    expect(tic.outputs[0].maxSompi).toBe(3999999n);
    expect(tic.outputs[1].maxSompi).toBe(3960000n);
    expect(eventOwnerCoinsSentence(tic)).toBe(
      'Input 0 is the fee coin of 0.04 KAS. No other input is accepted. Output 0 stays at least 0.0004 KAS and below 0.04 KAS. The owner output is at most 0.0396 KAS. This page does not send KAS.',
    );
    expect(eventOwnerCoins({ ...price, signature: '00' }).reason).toBe('signed');
    expect(eventOwnerCoins({ ...price, coinSompi: 1, stateOutpoint: { txid: T, index: 4, valueSompi: 1 } })).toBeNull();
    expect(eventOwnerCoins({
      ...guessRaw,
      phase: 2,
      coinSompi: 400000000,
      stateOutpoint: { txid: T, index: 5, valueSompi: 400000000 },
    })).toBeNull();
    expect(eventOwnerCoins({
      ...price,
      stateOutpoint: { txid: T, index: 4, valueSompi: 1 },
    }).reason).toBe('outpoint');
    const rows = eventTerminalRows(price);
    expect(rows.find((row) => row.label === 'Owner claim').value).toBe(OWNER_CLAIM_SENTENCE);
    expect(rows.find((row) => row.label === 'Owner coins').value).toContain('at most 1.98 KAS');
    expect(rows.filter((row) => row.label === 'Owner claim')).toHaveLength(1);
    const ticRows = eventTerminalRows(ticCoin);
    expect(ticRows.find((row) => row.label === 'Owner claim').value).toContain('0.0004 KAS');
    expect(ticRows.find((row) => row.label === 'Owner coins').value).toContain('0.0396 KAS');
    expect(ticRows.find((row) => row.label === 'Claim coins')).toBeUndefined();
    const shown = rows.map((row) => row.value).join('\n') + ticRows.map((row) => row.value).join('\n');
    expect(shown).not.toContain(T);
    expect(shown).not.toMatch(BANNED);
  });

  it('checks a supplied KAS-USD round before the proposal or the attestation', () => {
    const secret = hexToBytes('77'.repeat(32));
    const pk = bytesToHex(schnorr.getPublicKey(secret));
    const sign = (price, ts, conf = '1', round = '1', symbol = 'KAS-USD') => {
      const message = 'example:v2:' + [symbol, price, conf, ts, round].join(':');
      const digest = blake2b(new TextEncoder().encode(message), { dkLen: 32 });
      return bytesToHex(schnorr.sign(digest, secret, new Uint8Array(32)));
    };
    const fields = (price, ts, sig) => ({
      priceText: price,
      confText: '1',
      tsText: ts,
      roundText: '1',
      resolveTs: 1700000000,
      resolveWindow: 600,
      roundSig: sig,
      publicKey: pk, signedMessage: 'example:v2:KAS-USD:' + [price, '1', ts, '1'].join(':'),
    });
    const line = {
      shape: 'price_line',
      phase: 1,
      feeBps: 200,
      thresholdE8: 3000000,
      keepBps: 2500,
      totalH: 0,
      totalB: 0,
      coinSompi: 200000000,
      priceE8: 3000000,
      roundTs: 1700000000,
    };
    const bare = eventLinePropose(line);
    expect(bare.accepted).toBe(true);
    expect(bare.roundChecked).toBeUndefined();
    expect(eventLineProposeSentence(bare)).not.toContain('round signature');
    const matched = eventLinePropose({ ...line, ...fields('3000000', '1700000000', sign('3000000', '1700000000')) });
    expect(matched.accepted).toBe(true);
    expect(matched.side).toBe(0n);
    expect(matched.roundChecked).toBe(true);
    expect(matched.roundSig).toBeUndefined();
    expect(eventLineProposeSentence(matched)).toBe(
      'This price is at or above $0.03, so the higher side is recorded. The next coin stays from 1.95 KAS to 2 KAS. The round signature matches.',
    );
    const lower = eventLinePropose({
      ...line,
      priceE8: 2999999,
      roundTs: 1700000000,
      ...fields('2999999', '1700000000', sign('2999999', '1700000000')),
    });
    expect(lower.side).toBe(1n);
    expect(eventLineProposeSentence(lower)).toContain('below $0.03');
    expect(eventLineProposeSentence(lower)).toContain('The round signature matches.');
    const flipped = sign('3000000', '1700000000').replace(/.$/, (digit) => (digit === '0' ? '1' : '0'));
    const bad = eventLinePropose({ ...line, ...fields('3000000', '1700000000', flipped) });
    expect(bad.reason).toBe('round');
    expect(eventLineProposeSentence(bad)).toBe('The round signature does not match.');
    expect(eventLinePropose({ ...line, ...fields('3000000', '1700000000', sign('3000000', '1700000000', '1', '1', 'BTC-USD')) }).reason).toBe('round');
    expect(eventLinePropose({
      ...line,
      ...fields('3000000', '1700000000', sign('3000000', '1700000000')),
      priceText: '03000000',
    }).reason).toBe('round');
    expect(eventLinePropose({
      ...line,
      ...fields('3000000', '1700000000', sign('3000000', '1700000000')),
      confText: '1:2',
    }).reason).toBe('round');
    expect(eventLinePropose({
      ...line,
      ...fields('3000000', '1699999999', sign('3000000', '1699999999')),
      roundTs: 1699999999,
    }).reason).toBe('round');
    expect(eventLinePropose({
      ...line,
      ...fields('3000000', '1700000601', sign('3000000', '1700000601')),
      roundTs: 1700000601,
    }).reason).toBe('round');
    const edge = eventLinePropose({
      ...line,
      ...fields('3000000', '1700000600', sign('3000000', '1700000600')),
      roundTs: 1700000600,
    });
    expect(edge.accepted).toBe(true);
    expect(eventLinePropose({
      ...line,
      ...fields('3000000', '1700000000', `${sign('3000000', '1700000000')}01`),
    }).reason).toBe('round');
    expect(eventLinePropose({
      ...line,
      ...fields('3000000', '1700000000', sign('3000000', '1700000000')),
      publicKey: undefined,
    }).reason).toBe('round');
    expect(eventLinePropose({
      ...line,
      ...fields('2999999', '1700000000', sign('2999999', '1700000000')),
      priceE8: 3000000,
    }).reason).toBe('round');
    expect(eventLinePropose({
      ...line,
      phase: 2,
      propTs: 1700000000,
      roundTs: 1700000001,
      ...fields('3000000', '1700000001', sign('3000000', '1700000001')),
    }).reason).toBe('later');
    expect(eventLinePropose({
      ...line,
      phase: 2,
      propTs: 1700000000,
      roundTs: 1700000001,
      ...fields('3000000', '1700000001', flipped),
    }).reason).toBe('round');
    const coinId = 'ee'.repeat(32);
    const namedCoin = { stateOutpoint: { txid: coinId, index: 0, valueSompi: 200000000 } };
    const clock = eventLineClockInputs({
      ...line,
      ...namedCoin,
      ...fields('3000000', '1700000000', sign('3000000', '1700000000')),
    });
    expect(clock.kind).toBe('propose');
    expect(clock.submit).toBe(false);
    expect(eventLineClockInputsSentence(clock)).not.toContain(sign('3000000', '1700000000'));
    expect(eventLineClockInputsSentence(clock)).not.toContain(coinId);
    expect(eventLineClockInputs({
      ...line,
      ...namedCoin,
      ...fields('3000000', '1700000000', flipped),
    })).toBeNull();
    const sealed = {
      shape: 'price_guess',
      phase: 1,
      feeBps: 200,
      coinSompi: 400000000,
      attestDaa: 1864000,
      daa: 1864000,
      priceE8: 2500000,
    };
    const plainAttest = eventGuessAttest(sealed);
    expect(plainAttest.accepted).toBe(true);
    expect(eventGuessAttestSentence(plainAttest)).toBe('The attested price is 3 cents. The coin stays 4 KAS.');
    const attested = eventGuessAttest({ ...sealed, ...fields('2500000', '1700000000', sign('2500000', '1700000000')) });
    expect(attested.settled).toBe(3n);
    expect(attested.roundChecked).toBe(true);
    expect(eventGuessAttestSentence(attested)).toBe(
      'The attested price is 3 cents. The coin stays 4 KAS. The round signature matches.',
    );
    expect(eventGuessAttest({ ...sealed, ...fields('2500000', '1700000000', flipped) }).reason).toBe('round');
    const rows = eventTerminalRows({ ...line, ...fields('3000000', '1700000000', sign('3000000', '1700000000')) });
    const text = rows.map((row) => row.value).join('\n');
    expect(text).toContain('The round signature matches.');
    expect(text).not.toContain(sign('3000000', '1700000000'));
    expect(text).not.toContain(pk);
    expect(text).not.toContain('77'.repeat(32));
    expect(text).not.toMatch(BANNED);
  });

  it('keeps a supplied coin value when the page field is blank', () => {
    const blank = { shape: 'price_line', feeBps: '', keepBps: '', thresholdE8: '', attestDaa: '' };
    const coin = {
      phase: 0,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      coinSompi: 100000000,
      feeBps: 200,
      keepBps: 0,
      thresholdE8: 4000000,
    };
    const left = eventPageView(blank, { covenantId: A, state: coin });
    const leftRows = eventTerminalRows(left);
    const leftText = leftRows.map((row) => row.value).join('\n');
    expect(leftRows.find((row) => row.label === 'Creator fee')).toBeUndefined();
    expect(left.coinFeeBps).toBe(200);
    expect(leftRows.find((row) => row.label === 'Price line').value).toBe('KAS at $0.04 or higher, or KAS below $0.04.');
    expect(leftRows.find((row) => row.label === 'Safety net').value).toBe('The side that is wrong keeps 0% of its amount.');
    expect(leftText).not.toContain('$0.03');
    expect(leftText).not.toContain(A);

    const missed = eventPageView(
      { shape: 'price_line', feeBps: 200, keepBps: undefined, thresholdE8: undefined },
      { state: coin },
    );
    const missedRows = eventTerminalRows(missed);
    expect(missedRows.find((row) => row.label === 'Price line').value).toContain('$0.04');
    expect(missedRows.find((row) => row.label === 'Safety net').value).toBe('The side that is wrong keeps 0% of its amount.');
    expect(missedRows.find((row) => row.label === 'Creator fee').value).toContain('2% is written on this page.');

    const written = eventPageView(
      { shape: 'price_line', feeBps: 0, keepBps: 2500, thresholdE8: 3000000 },
      { covenantId: A, state: coin },
    );
    const writtenRows = eventTerminalRows(written);
    expect(writtenRows.find((row) => row.label === 'Creator fee').value).toContain('0% is written on this page.');
    expect(writtenRows.find((row) => row.label === 'Price line').value).toContain('$0.03');
    expect(writtenRows.find((row) => row.label === 'Price line').value).not.toContain('$0.04');
    expect(writtenRows.find((row) => row.label === 'Safety net').value).toBe('The side that is wrong keeps 25% of its amount.');

    const snake = eventPageView(
      { shape: 'price_line', feeBps: 200, keepBps: '', keep_bps: 0, thresholdE8: '', threshold_e8: 3000000 },
      { state: { keepBps: 2500, thresholdE8: 4000000, phase: 0, totalH: 0, totalB: 0, nH: 0, nB: 0, coinSompi: 100000000 } },
    );
    const snakeRows = eventTerminalRows(snake);
    expect(snakeRows.find((row) => row.label === 'Safety net').value).toBe('The side that is wrong keeps 0% of its amount.');
    expect(snakeRows.find((row) => row.label === 'Price line').value).toContain('$0.03');
    expect(snakeRows.find((row) => row.label === 'Price line').value).not.toContain('$0.04');

    const payState = {
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 200,
      thresholdE8: 4000000,
      coinSompi: 100000000000,
      nH: 1,
      nB: 0,
      claimed: 0,
    };
    const pay = eventPageView(blank, {
      covenantId: A,
      state: payState,
      receipt: { side: 0, amount: 6000, coinSompi: 50000000 },
    });
    const payRows = eventTerminalRows(pay);
    expect(payRows.find((row) => row.label === 'Pay coin').value).toContain('910.8 KAS');
    expect(payRows.find((row) => row.label === 'Safety net').value).toBe('The side that is wrong keeps 25% of its amount.');
    expect(payRows.find((row) => row.label === 'Price line').value).toContain('$0.04');
    expect(payRows.find((row) => row.label === 'Creator fee')).toBeUndefined();
    expect(payRows.map((row) => row.value).join('\n')).not.toContain(A);

    const guessBlank = eventPageView(
      { shape: 'price_guess', feeBps: 200, attestDaa: '' },
      { covenantId: A, state: { attestDaa: 1864000, phase: 0, pool: 400, feeBps: 200, coinSompi: 400000000 } },
    );
    const guessText = eventTerminalRows(guessBlank).find((row) => row.label === 'Guess close').value;
    expect(guessText).toContain('Entries stop at block score 1000000, which is 864000 blocks before attestation 1864000.');
    expect(guessText).not.toContain(A);

    const guessWritten = eventPageView(
      { shape: 'price_guess', feeBps: 200, attestDaa: 2864000 },
      { covenantId: A, state: { attestDaa: 1864000, phase: 0, pool: 400, feeBps: 200, coinSompi: 400000000 } },
    );
    const guessWrittenText = eventTerminalRows(guessWritten).find((row) => row.label === 'Guess close').value;
    expect(guessWrittenText).toContain('Entries stop at block score 2000000, which is 864000 blocks before attestation 2864000.');
    expect(guessWrittenText).not.toContain('1864000');

    const chess = eventPageView(
      { shape: 'chess', feeBps: 200, keepBps: '', thresholdE8: '', attestDaa: '' },
      { covenantId: A, state: { phase: 1, keepBps: 0 } },
    );
    expect(chess.phase).toBe(1);
    expect(chess.keepBps).toBe(0);
    expect(chess.coinRead).toBeUndefined();
    expect(eventTerminalRows(chess).some((row) => row.label === 'Coin read')).toBe(false);

    expect([
      leftText,
      missedRows.map((row) => row.value).join('\n'),
      writtenRows.map((row) => row.value).join('\n'),
      snakeRows.map((row) => row.value).join('\n'),
      payRows.map((row) => row.value).join('\n'),
      guessText,
      guessWrittenText,
    ].join('\n')).not.toMatch(BANNED);
  });

  it('keeps a supplied coin value when the page field is only spaces', () => {
    const spaces = { shape: 'price_line', feeBps: '  ', keepBps: '  ', thresholdE8: '  ', attestDaa: '  ' };
    const coin = {
      phase: 0,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      coinSompi: 100000000,
      feeBps: 200,
      keepBps: 0,
      thresholdE8: 4000000,
    };
    const view = eventPageView(spaces, { covenantId: A, state: coin });
    const rows = eventTerminalRows(view);
    const text = rows.map((row) => row.value).join('\n');
    expect(rows.find((row) => row.label === 'Creator fee')).toBeUndefined();
    expect(view.coinFeeBps).toBe(200);
    expect(rows.find((row) => row.label === 'Price line').value).toBe('KAS at $0.04 or higher, or KAS below $0.04.');
    expect(rows.find((row) => row.label === 'Safety net').value).toBe('The side that is wrong keeps 0% of its amount.');
    expect(text).not.toContain('$0.03');
    expect(text).not.toContain(A);

    const padded = eventPageView(
      { shape: 'price_line', feeBps: ' 0 ', keepBps: ' 2500 ', thresholdE8: ' 3000000 ' },
      { covenantId: A, state: coin },
    );
    const paddedRows = eventTerminalRows(padded);
    expect(paddedRows.find((row) => row.label === 'Creator fee').value).toContain('0% is written on this page.');
    expect(paddedRows.find((row) => row.label === 'Price line').value).toContain('$0.03');
    expect(paddedRows.find((row) => row.label === 'Price line').value).not.toContain('$0.04');
    expect(paddedRows.find((row) => row.label === 'Safety net').value).toBe('The side that is wrong keeps 25% of its amount.');

    const snake = eventPageView(
      { shape: 'price_line', feeBps: '  ', fee_bps: 200, keepBps: '  ', keep_bps: 0, thresholdE8: '  ', threshold_e8: 4000000 },
      { state: { keepBps: 2500, thresholdE8: 3000000, feeBps: 0, phase: 0, totalH: 0, totalB: 0, nH: 0, nB: 0, coinSompi: 100000000 } },
    );
    const snakeRows = eventTerminalRows(snake);
    expect(snakeRows.find((row) => row.label === 'Creator fee').value).toContain('2% is written on this page.');
    expect(snakeRows.find((row) => row.label === 'Safety net').value).toBe('The side that is wrong keeps 0% of its amount.');
    expect(snakeRows.find((row) => row.label === 'Price line').value).toContain('$0.04');
    expect(snakeRows.find((row) => row.label === 'Price line').value).not.toContain('$0.03');

    const guess = eventPageView(
      { shape: 'price_guess', feeBps: 200, attestDaa: '  ' },
      { covenantId: A, state: { attestDaa: 1864000, phase: 0, pool: 400, feeBps: 200, coinSompi: 400000000 } },
    );
    const guessText = eventTerminalRows(guess).find((row) => row.label === 'Guess close').value;
    expect(guessText).toContain('Entries stop at block score 1000000, which is 864000 blocks before attestation 1864000.');

    const chess = eventPageView(
      { shape: 'chess', keepBps: '  ' },
      { state: { phase: 1, keepBps: 0 } },
    );
    expect(chess.phase).toBe(1);
    expect(chess.keepBps).toBe(0);
    expect(chess.coinRead).toBeUndefined();

    expect([
      text,
      paddedRows.map((row) => row.value).join('\n'),
      snakeRows.map((row) => row.value).join('\n'),
      guessText,
    ].join('\n')).not.toMatch(BANNED);
  });

  it('uses a written percent when no bps value is written', () => {
    const feeCoin = {
      shape: 'price_guess',
      phase: 3,
      pool: 400,
      fee_percent: 2,
      coinSompi: 8000000,
    };
    const claim = eventGuessFeeClaim(feeCoin);
    expect(claim.accepted).toBe(true);
    expect(claim.leaveSompi).toBe(80000n);
    expect(claim.claimSompi).toBe(7920000n);
    expect(eventGuessFeeClaimSentence(claim)).toBe(
      'This fee coin holds 0.08 KAS. The owner must leave at least 0.0008 KAS and can take at most 0.0792 KAS.',
    );
    const claimRows = eventTerminalRows(feeCoin);
    expect(claimRows.find((row) => row.label === 'Creator fee').value).toContain('2% is written on this page.');
    expect(claimRows.find((row) => row.label === 'Owner claim').value).toContain('0.0008 KAS');
    expect(claimRows.find((row) => row.label === 'Owner claim').value).not.toContain('not listed');
    expect(eventGuessFeeClaim({ ...feeCoin, fee_percent: 0 }).accepted).toBe(true);
    expect(eventGuessFeeClaim({ ...feeCoin, fee_percent: 51 }).reason).toBe('listed');
    expect(eventGuessFeeClaim({ ...feeCoin, fee_percent: '  ' }).reason).toBe('listed');
    expect(eventGuessFeeClaim({ ...feeCoin, feeBps: 0, fee_percent: 2 }).accepted).toBe(true);
    expect(eventGuessFeeClaim({ ...feeCoin, feeBps: '  ', fee_percent: 2 }).reason).toBe('listed');
    const spacesRows = eventTerminalRows({ ...feeCoin, fee_percent: '  ' });
    expect(spacesRows.find((row) => row.label === 'Creator fee')).toBeUndefined();
    expect(spacesRows.map((row) => row.value).join('\n')).not.toContain('0% is written');

    const ready = {
      shape: 'price_guess',
      phase: 2,
      pool: 400,
      fee_percent: 2,
      bestSet: 1,
      coinSompi: 400000000,
      finalizeDaa: 1865000,
      daa: 1865000,
    };
    const paid = eventGuessFinalize(ready);
    expect(paid.accepted).toBe(true);
    expect(paid.payUnits).toBe(392n);
    expect(paid.feeUnits).toBe(8n);
    expect(paid.nextCoinSompi).toBe(8000000n);
    expect(eventGuessFinalizeSentence(paid)).toBe(
      'The recorded guess is paid 3.92 KAS. The next coin holds 0.08 KAS.',
    );
    expect(eventGuessFinalizeSentence(eventGuessFinalize({ ...ready, fee_percent: 0 }))).toBe(
      'The recorded guess is paid 4 KAS. The next coin holds 0 KAS.',
    );
    expect(eventGuessFinalizeSentence(eventGuessFinalize({ ...ready, feeBps: 0, fee_percent: 2 }))).toBe(
      'The recorded guess is paid 4 KAS. The next coin holds 0 KAS.',
    );
    expect(eventGuessFinalizeSentence(eventGuessFinalize({ ...ready, coinFeeBps: 200, fee_percent: 0 }))).toBe(
      'The recorded guess is paid 3.92 KAS. The next coin holds 0.08 KAS.',
    );
    expect(eventGuessFinalize({ ...ready, fee_percent: 51 }).reason).toBe('listed');
    expect(eventGuessFinalize({ ...ready, fee_percent: '  ' }).reason).toBe('listed');
    expect(eventGuessFinalize({ ...ready, feeBps: 5001, fee_percent: 2 }).reason).toBe('listed');
    const finalRows = eventTerminalRows(ready);
    expect(finalRows.find((row) => row.label === 'Finalize').value).toContain('3.92 KAS');
    expect(finalRows.find((row) => row.label === 'Pay').value).toContain('3.92 KAS');
    expect(finalRows.find((row) => row.label === 'Creator fee').value).toContain('2% is written on this page.');

    const board = {
      shape: 'price_line',
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      side: 0,
      amountUnits: 6000,
      fee_percent: 2,
    };
    const win = eventPayQuote(board);
    expect(win.owedUnits).toBe(8920n);
    expect(win.feeUnits).toBe(800n);
    const zero = eventPayQuote({ ...board, fee_percent: 0 });
    expect(zero.owedUnits).toBe(9000n);
    expect(zero.feeUnits).toBe(0n);
    const { fee_percent, ...noFee } = board;
    expect(eventPayQuote(noFee)).toBeNull();
    expect(eventPayQuote({ ...board, feeBps: 0, fee_percent: 2 }).owedUnits).toBe(9000n);
    expect(eventPayQuote({ ...board, coinFeeBps: 200, feeBps: 0, fee_percent: 2 }).feeUnits).toBe(800n);
    expect(eventPayQuote({ ...board, coinFeeBps: 200, fee_percent: 0 }).feeUnits).toBe(800n);
    expect(eventPayQuote({ ...board, feeBps: 'zz', fee_percent: 2 })).toBeNull();
    expect(eventPayQuote({ ...board, feeBps: '  ', fee_percent: 2 })).toBeNull();
    const refund = eventPayQuote({ shape: 'price_line', phase: 4, amountUnits: 100, fee_percent: 51 });
    expect(refund.refund).toBe(true);
    expect(refund.owedUnits).toBe(100n);
    const guessPay = eventPayQuote({ shape: 'price_guess', pool: 400, fee_percent: 2 });
    expect(guessPay.payUnits).toBe(392n);
    expect(guessPay.feeUnits).toBe(8n);
    expect(eventPaySentence(guessPay)).toBe(
      'The recorded guess is paid 3.92 KAS. The coin keeps 0.08 KAS. Any other receipt returns 0.5 KAS.',
    );
    expect(eventPayQuote({ shape: 'price_guess', pool: 400, fee_percent: 0 }).payUnits).toBe(400n);
    expect(eventPayQuote({ shape: 'price_guess', pool: 400 })).toBeNull();
    expect(eventPayQuote({ shape: 'price_guess', pool: 400, fee_percent: 51 })).toBeNull();
    expect(eventPayQuote({ shape: 'price_guess', pool: 400, fee_percent: '  ' })).toBeNull();
    expect(eventPayQuote({ shape: 'price_guess', pool: 400, feeBps: 0, fee_percent: 2 }).feeUnits).toBe(0n);
    expect(eventPayQuote({ shape: 'price_guess', pool: 400, coinFeeBps: 200, fee_percent: 0 }).feeUnits).toBe(8n);

    const won = {
      shape: 'tictactoe',
      phase: 2,
      amount: 100,
      fee_percent: 2,
      joinDeadline: 1,
      playDeadline: 2,
      turn: 1,
      moves: 5,
      winner: 1,
      cells: [1, 1, 1, 2, 2, 0, 0, 0, 0],
      coinSompi: 200000000,
    };
    const read = eventMatchRead(won);
    expect(read.feeBps).toBe(200n);
    expect(read.feeUnits).toBe(4n);
    expect(read.listed).toBe(true);
    const ticRows = eventTerminalRows(won);
    expect(ticRows.find((row) => row.label === 'Creator fee').value).toContain('2% is written on this page.');
    expect(ticRows.find((row) => row.label === 'Status').value).toContain('creator fee of 2%');
    expect(eventMatchRead({ ...won, fee_percent: '2' }).feeUnits).toBe(4n);
    expect(eventMatchRead({ ...won, fee_percent: 51 })).toBeNull();
    expect(eventMatchRead({ ...won, fee_percent: '  ' })).toBeNull();
    expect(eventMatchRead({ ...won, feeBps: 5001, fee_percent: 2 }).listed).toBe(false);
    expect(eventMatchRead({ ...won, feeBps: 5001, fee_percent: 2 }).feeBps).toBe(5001n);
    expect(eventMatchRead({ ...won, feeBps: 0, fee_percent: 2 }).feeBps).toBe(0n);
    expect(eventMatchRead({ ...won, coinFeeBps: 200, fee_percent: 0 }).feeBps).toBe(200n);
    expect(eventMatchRead({ ...won, coinFeeBps: 200, fee_percent: 0 }).feeUnits).toBe(4n);
    expect(eventMatchRead({ ...won, feeBps: '  ', fee_percent: 2 })).toBeNull();

    expect([
      claimRows.map((row) => row.value).join('\n'),
      finalRows.map((row) => row.value).join('\n'),
      ticRows.map((row) => row.value).join('\n'),
      eventGuessFeeClaimSentence(claim),
      eventGuessFinalizeSentence(paid),
      eventPaySentence(guessPay),
    ].join('\n')).not.toMatch(BANNED);
  });

  it('uses a written percent on a deposit quote when no bps value is written', () => {
    const base = { shape: 'price_line', amountUnits: 100, coinSompi: 0n };
    expect(eventDeposit({ ...base, fee_percent: 2 }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...base, fee_percent: 0 }).addedSompi).toBe(100000000n);
    expect(eventDeposit({ ...base, fee_percent: ' 2 ' }).nextCoinSompi).toBe(100000000n);
    expect(eventDeposit({ ...base, fee_percent: 50 }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...base, fee_percent: 51 })).toBeNull();
    expect(eventDeposit({ ...base, fee_percent: 'zz' })).toBeNull();
    expect(eventDeposit({ ...base, fee_percent: '  ' }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...base, feePercent: 51 })).toBeNull();
    expect(eventDeposit({ ...base, feeBps: 200, fee_percent: 51 }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...base, feeBps: 0, fee_percent: 51 }).addedSompi).toBe(100000000n);
    expect(eventDeposit({ ...base, feeBps: 5001, fee_percent: 2 })).toBeNull();
    expect(eventDeposit({ ...base, coinFeeBps: 200, fee_percent: 51 }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...base, coinFeeBps: 0, fee_percent: 51 }).addedSompi).toBe(100000000n);
    expect(eventDeposit({ ...base, coinFeeBps: 5001, fee_percent: 2 })).toBeNull();
    expect(eventDeposit({ ...base, feeBps: '  ', fee_percent: 2 })).toBeNull();
    expect(eventDeposit({ ...base, feeBps: 'zz', fee_percent: 2 })).toBeNull();
    expect(eventDeposit(base).amountUnits).toBe(100n);
    const guess = { shape: 'price_guess', amountUnits: 100, coinSompi: 0n, poolUnits: 0 };
    expect(eventDeposit({ ...guess, fee_percent: 2 }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...guess, fee_percent: 51 })).toBeNull();
    expect(eventDeposit({ ...guess, fee_percent: '  ' }).addedSompi).toBe(100000000n);
    expect(eventDeposit(guess).amountUnits).toBe(100n);
    const line = {
      shape: 'price_line',
      side: 0,
      amountUnits: 100,
      coinSompi: 200000000,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      receiptTemplate: T,
      owner: A,
      walletSompi: 150000000,
      thresholdE8: 3000000,
      keepBps: 2500,
    };
    expect(eventDepositPlan({ ...line, fee_percent: 51 })).toBeNull();
    expect(eventDepositPlan({ ...line, fee_percent: 2 }).accepted).toBe(true);
    expect(eventDepositPlan(line).accepted).toBe(true);
    const hidden = eventTerminalRows({ ...line, fee_percent: 51 });
    expect(hidden.find((row) => row.label === 'Deposit plan')).toBeUndefined();
    expect(hidden.find((row) => row.label === 'Creator fee')).toBeUndefined();
    const shown = eventTerminalRows({ ...line, fee_percent: 2 });
    expect(shown.find((row) => row.label === 'Deposit plan').value).toContain('Output 1 is the 0.5 KAS receipt.');
    expect(shown.find((row) => row.label === 'Creator fee').value).toContain('2% is written on this page.');
    expect(eventDepositPlan({
      shape: 'price_guess',
      cents: 3,
      amountUnits: 100,
      coinSompi: 0,
      pool: 0,
      settled: -1,
      bestCents: 0,
      bestDistance: 0,
      bestSet: 0,
      bestOwner: '00'.repeat(32),
      receiptTemplate: T,
      owner: A,
      walletSompi: 150000000,
      fee_percent: 51,
    })).toBeNull();
    expect([
      hidden.map((row) => row.value).join('\n'),
      shown.map((row) => row.value).join('\n'),
    ].join('\n')).not.toMatch(BANNED);
    expect(shown.map((row) => row.value).join('\n')).not.toContain(A);
    expect(shown.map((row) => row.value).join('\n')).not.toContain(T);
  });

  it('leaves a nearest cent quote off when the supplied scores do not match', () => {
    const open = {
      shape: 'price_guess',
      phase: 0,
      feeBps: 200,
      coinSompi: 400000000,
      closeDaa: 1000000,
      daa: 1000000,
    };
    expect(eventGuessSeal({ ...open, attestDaa: 1864000 }).accepted).toBe(true);
    expect(eventGuessSeal(open).accepted).toBe(true);
    expect(eventGuessSeal({ ...open, attestDaa: '  ' }).accepted).toBe(true);
    const mismatch = eventGuessSeal({ ...open, attestDaa: 1864001 });
    expect(mismatch.reason).toBe('listed');
    expect(eventGuessSealSentence(mismatch)).toBe('It is not listed, so entries cannot stop.');
    expect(eventGuessSeal({ ...open, attestDaa: 'zz' }).reason).toBe('listed');

    const sealed = {
      shape: 'price_guess',
      phase: 1,
      feeBps: 200,
      coinSompi: 400000000,
      attestDaa: 1864000,
      daa: 1864000,
      priceE8: 2500000,
    };
    expect(eventGuessAttest(sealed).accepted).toBe(true);
    expect(eventGuessAttest({ ...sealed, closeDaa: 1000000 }).accepted).toBe(true);
    expect(eventGuessAttest({ ...sealed, closeDaa: 1000001 }).reason).toBe('listed');
    expect(eventGuessAttest({ ...sealed, finalizeDaa: 1864000 }).reason).toBe('listed');
    expect(eventGuessAttest({ ...sealed, finalizeDaa: 1864001 }).accepted).toBe(true);

    const ready = {
      shape: 'price_guess',
      phase: 2,
      pool: 400,
      feeBps: 200,
      bestSet: 1,
      coinSompi: 400000000,
      finalizeDaa: 1865000,
      daa: 1865000,
    };
    expect(eventGuessFinalize(ready).accepted).toBe(true);
    expect(eventGuessFinalize({ ...ready, attestDaa: 1864000 }).accepted).toBe(true);
    expect(eventGuessFinalize({ ...ready, attestDaa: 1865000 }).reason).toBe('listed');
    expect(eventGuessFinalize({ ...ready, closeDaa: 1000000, attestDaa: 1864000 }).accepted).toBe(true);
    expect(eventGuessFinalize({ ...ready, closeDaa: 999999, attestDaa: 1864000 }).reason).toBe('listed');

    const feeCoin = { shape: 'price_guess', phase: 3, pool: 400, feeBps: 200, coinSompi: 8000000 };
    expect(eventGuessFeeClaim(feeCoin).accepted).toBe(true);
    expect(eventGuessFeeClaim({ ...feeCoin, closeDaa: 1000000, attestDaa: 1864001 }).reason).toBe('listed');
    expect(eventGuessFeeClaim({ ...feeCoin, attestDaa: 1864000, finalizeDaa: 1864000 }).reason).toBe('listed');

    const release = {
      shape: 'price_guess',
      phase: 3,
      pool: 400,
      feeBps: 200,
      coinSompi: 8000000,
      receiptSompi: 50000000,
      release: true,
    };
    expect(eventGuessRelease(release).accepted).toBe(true);
    expect(eventGuessRelease({ ...release, closeDaa: 1000000, attestDaa: 1864001 }).reason).toBe('listed');

    const deposit = { shape: 'price_guess', amountUnits: 100, coinSompi: 0n, poolUnits: 0 };
    expect(eventDeposit(deposit).amountUnits).toBe(100n);
    expect(eventDeposit({ ...deposit, closeDaa: 1000000, attestDaa: 1864000 }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...deposit, closeDaa: 1000000, attestDaa: 1864001 })).toBeNull();
    expect(eventDeposit({ ...deposit, attestDaa: 1864000, finalizeDaa: 1864000 })).toBeNull();
    expect(eventDeposit({ ...deposit, closeDaa: '  ' }).amountUnits).toBe(100n);
    expect(eventDeposit({
      shape: 'price_line',
      amountUnits: 100,
      coinSompi: 0n,
      closeDaa: 1,
      attestDaa: 2,
    }).amountUnits).toBe(100n);

    const broken = eventTerminalRows({
      shape: 'price_guess',
      feeBps: 200,
      attestDaa: 1864000,
      closeDaa: 1000001,
    });
    const brokenClose = broken.find((row) => row.label === 'Guess close').value;
    expect(brokenClose).toContain('It is not listed, so entries cannot stop.');
    expect(brokenClose).not.toContain('1000000');
    const matched = eventTerminalRows({
      shape: 'price_guess',
      feeBps: 200,
      attestDaa: 1864000,
      closeDaa: 1000000,
    });
    expect(matched.find((row) => row.label === 'Guess close').value).toContain(
      'Entries stop at block score 1000000, which is 864000 blocks before attestation 1864000.',
    );
    expect([
      eventGuessSealSentence(mismatch),
      brokenClose,
      matched.find((row) => row.label === 'Guess close').value,
    ].join('\n')).not.toMatch(BANNED);
  });

  it('leaves a nearest cent pay and a closer quote off when the supplied scores do not match', () => {
    const pay = { shape: 'price_guess', pool: 400, feeBps: 200 };
    expect(eventPayQuote(pay).payUnits).toBe(392n);
    expect(eventPayQuote(pay).feeUnits).toBe(8n);
    expect(eventPayQuote({ ...pay, closeDaa: 1000000, attestDaa: 1864000 }).payUnits).toBe(392n);
    expect(eventPayQuote({ ...pay, closeDaa: 1000001, attestDaa: 1864000 })).toBeNull();
    expect(eventPayQuote({ ...pay, attestDaa: 1864000, finalizeDaa: 1864000 })).toBeNull();
    expect(eventPayQuote({ ...pay, closeDaa: '  ' }).payUnits).toBe(392n);
    expect(eventPayQuote({ ...pay, closeDaa: 1000000 }).payUnits).toBe(392n);

    const line = {
      shape: 'price_line',
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 200,
      side: 0,
      amountUnits: 6000,
      closeDaa: 1,
      attestDaa: 2,
    };
    expect(eventPayQuote(line).owedUnits).toBe(8920n);

    const first = { shape: 'price_guess', settled: 3, bestSet: 0, cents: 4 };
    expect(eventGuessCloser(first).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, closeDaa: 1000000, attestDaa: 1864000 }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, closeDaa: 1000001, attestDaa: 1864000 })).toBeNull();
    expect(eventGuessCloser({ ...first, attestDaa: 1864000, finalizeDaa: 1864000 })).toBeNull();
    expect(eventGuessCloser({ ...first, closeDaa: '  ' }).replaces).toBe(true);

    const coins = {
      shape: 'price_guess',
      phase: 2,
      pool: 400,
      feeBps: 200,
      settled: 3,
      bestSet: 0,
      guessCents: 4,
      coinSompi: 400000000n,
      receiptSompi: 50000000n,
      stateOutpoint: { txid: T, index: 2, valueSompi: 400000000n },
      receiptOutpoint: { txid: C, index: 3, valueSompi: 50000000n },
    };
    expect(eventReceiptInputs(coins).kind).toBe('improve');
    expect(eventReceiptInputs({ ...coins, closeDaa: 1000000, attestDaa: 1864000 }).kind).toBe('improve');
    const refused = eventReceiptInputs({ ...coins, closeDaa: 1000001, attestDaa: 1864000 });
    expect(refused.reason).toBe('listed');
    expect(eventReceiptInputsSentence(refused)).toBe(
      'It is not listed, so these coins cannot move. This page does not send KAS.',
    );

    const broken = eventTerminalRows({
      shape: 'price_guess',
      pool: 400,
      feeBps: 200,
      attestDaa: 1864000,
      closeDaa: 1000001,
      settled: 3,
      bestSet: 1,
      bestDistance: 2,
      guessCents: 4,
    });
    expect(broken.find((row) => row.label === 'Guess close').value).toContain(
      'It is not listed, so entries cannot stop.',
    );
    expect(broken.find((row) => row.label === 'Pay')).toBeUndefined();
    expect(broken.find((row) => row.label === 'Closer')).toBeUndefined();

    const matched = eventTerminalRows({
      shape: 'price_guess',
      pool: 400,
      feeBps: 200,
      attestDaa: 1864000,
      closeDaa: 1000000,
      settled: 3,
      bestSet: 1,
      bestDistance: 2,
      guessCents: 4,
    });
    expect(matched.find((row) => row.label === 'Pay').value).toContain('3.92 KAS');
    expect(matched.find((row) => row.label === 'Closer').value).toContain('replaces the recorded guess');

    const shown = [
      eventPaySentence(eventPayQuote(pay)),
      eventReceiptInputsSentence(refused),
      broken.find((row) => row.label === 'Guess close').value,
      matched.find((row) => row.label === 'Pay').value,
      matched.find((row) => row.label === 'Closer').value,
    ].join('\n');
    expect(shown).not.toMatch(BANNED);
    expect(broken.map((row) => row.value).join('\n')).not.toContain(T);
    expect(matched.map((row) => row.value).join('\n')).not.toContain(C);
  });

  it('leaves a nearest cent pay off when the supplied fee is outside 0 through 5000', () => {
    const pay = { shape: 'price_guess', pool: 400, feeBps: 200 };
    expect(eventPayQuote(pay).payUnits).toBe(392n);
    expect(eventPayQuote({ shape: 'price_guess', pool: 400, feeBps: 0 }).payUnits).toBe(400n);
    expect(eventPayQuote({ shape: 'price_guess', pool: 400, feeBps: 5000 }).payUnits).toBe(200n);
    expect(eventPayQuote({ shape: 'price_guess', pool: 400, feeBps: 5001 })).toBeNull();
    expect(eventPayQuote({ shape: 'price_guess', pool: 400, feeBps: 10000 })).toBeNull();
    expect(eventPayQuote({ ...pay, feeBps: 5001, coinFeeBps: 200 }).payUnits).toBe(392n);
    expect(eventPayQuote({ ...pay, feeBps: 200, coinFeeBps: 5001 })).toBeNull();
    expect(eventPayQuote({ shape: 'price_guess', pool: 400, fee_percent: 50 }).payUnits).toBe(200n);
    expect(eventPayQuote({ shape: 'price_guess', pool: 400, fee_percent: 51 })).toBeNull();
    expect(eventPayQuote({ shape: 'price_guess', pool: 400 })).toBeNull();

    const line = {
      shape: 'price_line',
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 5001,
      side: 0,
      amountUnits: 6000,
    };
    const quoted = eventPayQuote(line);
    expect(quoted.feeUnits).toBe(20004n);
    expect(quoted.owedUnits).toBe(6999n);
    expect(eventPayQuote({
      shape: 'price_line',
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 0,
      feeBps: 10000,
      side: 0,
      amountUnits: 6000,
    }).owedUnits).toBe(6000n);
    expect(eventPayQuote({ ...line, feeBps: 10001 })).toBeNull();

    expect(eventTerminalRows({ shape: 'price_guess', pool: 400, feeBps: 5001 }).find((row) => row.label === 'Pay')).toBeUndefined();
    const cap = eventTerminalRows({ shape: 'price_guess', pool: 400, feeBps: 5000 });
    expect(cap.find((row) => row.label === 'Pay').value).toBe(
      'The recorded guess is paid 2 KAS. The coin keeps 2 KAS. Any other receipt returns 0.5 KAS.',
    );
    const zero = eventTerminalRows({ shape: 'price_guess', pool: 400, feeBps: 0 });
    expect(zero.find((row) => row.label === 'Pay').value).toContain('4 KAS');
    const lineRows = eventTerminalRows({ ...line, thresholdE8: 3000000 });
    expect(lineRows.find((row) => row.label === 'Pay').value).toContain('69.99 KAS');
    expect([
      cap.find((row) => row.label === 'Pay').value,
      zero.find((row) => row.label === 'Pay').value,
      lineRows.find((row) => row.label === 'Pay').value,
    ].join('\n')).not.toMatch(BANNED);
  });

  it('leaves a proposal and an attestation off when the round time is outside the resolve window', () => {
    const open = {
      shape: 'price_line',
      phase: 1,
      thresholdE8: 3000000,
      totalH: 0,
      totalB: 0,
      coinSompi: 200000000,
      priceE8: 3000000,
      roundTs: 1700000000,
      resolveTs: 1700000000,
      resolveWindow: 600,
    };
    expect(eventLinePropose(open).accepted).toBe(true);
    expect(eventLinePropose(open).side).toBe(0n);
    expect(eventLinePropose({ ...open, resolveTs: undefined, resolveWindow: undefined }).accepted).toBe(true);
    expect(eventLinePropose({ ...open, resolveWindow: undefined }).accepted).toBe(true);
    expect(eventLinePropose({ ...open, resolveTs: '  ' }).accepted).toBe(true);
    expect(eventLinePropose({ ...open, resolveWindow: 0 }).accepted).toBe(true);
    expect(eventLinePropose({ ...open, resolveWindow: 0, roundTs: 1700000001 }).reason).toBe('window');
    const early = eventLinePropose({ ...open, roundTs: 1699999999 });
    expect(early.reason).toBe('window');
    expect(eventLineProposeSentence(early)).toBe('This round is outside the resolve window.');
    expect(eventLinePropose({ ...open, roundTs: 1700000601 }).reason).toBe('window');
    expect(eventLinePropose({ ...open, roundTs: 1700000600 }).accepted).toBe(true);
    expect(eventLinePropose({ ...open, resolveTs: 'zz' }).reason).toBe('window');
    expect(eventLinePropose({ ...open, resolveTs: 1, resolve_ts: 2 }).reason).toBe('window');
    expect(eventLinePropose({
      ...open,
      phase: 2,
      propTs: 1700000000,
      roundTs: 1700000000,
      resolveTs: undefined,
      resolveWindow: undefined,
    }).reason).toBe('later');
    expect(eventLinePropose({
      ...open,
      phase: 2,
      propTs: 1700000000,
      roundTs: 1699999999,
    }).reason).toBe('window');
    expect(eventLineClockInputs({
      ...open,
      roundTs: 1699999999,
      stateOutpoint: { txid: T, index: 0, valueSompi: 200000000 },
    })).toBeNull();
    expect(eventLineClockInputs({
      ...open,
      stateOutpoint: { txid: T, index: 0, valueSompi: 200000000 },
    }).kind).toBe('propose');

    const sealed = {
      shape: 'price_guess',
      phase: 1,
      feeBps: 200,
      coinSompi: 400000000,
      attestDaa: 1864000,
      daa: 1864000,
      priceE8: 2500000,
      resolveTs: 1700000000,
      resolveWindow: 600,
    };
    expect(eventGuessAttest(sealed).accepted).toBe(true);
    expect(eventGuessAttest({ ...sealed, roundTs: 1700000000 }).settled).toBe(3n);
    expect(eventGuessAttest({ ...sealed, roundTs: 1700000600 }).accepted).toBe(true);
    const outside = eventGuessAttest({ ...sealed, roundTs: 1700000601 });
    expect(outside.reason).toBe('window');
    expect(eventGuessAttestSentence(outside)).toBe('This round is outside the resolve window.');
    expect(eventGuessAttest({ ...sealed, roundTs: '  ' }).accepted).toBe(true);
    expect(eventGuessAttest({ ...sealed, resolveTs: 'zz' }).reason).toBe('window');

    const rows = eventTerminalRows({ ...open, roundTs: 1699999999 });
    expect(rows.find((row) => row.label === 'Proposal').value).toBe('This round is outside the resolve window.');
    const attestRows = eventTerminalRows({ ...sealed, roundTs: 1700000601 });
    expect(attestRows.find((row) => row.label === 'Attest').value).toBe('This round is outside the resolve window.');
    const shown = [
      eventLineProposeSentence(early),
      eventGuessAttestSentence(outside),
      rows.find((row) => row.label === 'Proposal').value,
      attestRows.find((row) => row.label === 'Attest').value,
    ].join('\n');
    expect(shown).not.toMatch(BANNED);
    expect(shown).not.toContain(T);
  });

  it('leaves a deposit quote off when the supplied phase is not open', () => {
    const line = { shape: 'price_line', amountUnits: 100, coinSompi: 0n };
    expect(eventDeposit(line).amountUnits).toBe(100n);
    expect(eventDeposit({ ...line, phase: 0 }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...line, phase: '  ' }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...line, phase: 1 })).toBeNull();
    expect(eventDeposit({ ...line, phase: 3 })).toBeNull();
    expect(eventDeposit({ ...line, phase: 'zz' })).toBeNull();
    expect(eventDeposit({ ...line, side: 0 }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...line, side: 1 }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...line, side: '  ' }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...line, side: 2 })).toBeNull();
    expect(eventDeposit({ ...line, cents: 1000000001 }).amountUnits).toBe(100n);

    const guess = { shape: 'price_guess', amountUnits: 100, coinSompi: 0n, poolUnits: 0 };
    expect(eventDeposit(guess).amountUnits).toBe(100n);
    expect(eventDeposit({ ...guess, phase: 0, cents: 0 }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...guess, cents: 1000000000 }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...guess, cents: '  ' }).amountUnits).toBe(100n);
    expect(eventDeposit({ ...guess, cents: 1000000001 })).toBeNull();
    expect(eventDeposit({ ...guess, guessCents: 4, cents: 3 })).toBeNull();
    expect(eventDeposit({ ...guess, phase: 1 })).toBeNull();
    expect(eventDeposit({ ...guess, side: 2 }).amountUnits).toBe(100n);

    const plan = {
      shape: 'price_line',
      side: 0,
      amountUnits: 100,
      coinSompi: 200000000,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      receiptTemplate: T,
      owner: A,
      walletSompi: 150000000,
    };
    expect(eventDepositPlan({ ...plan, phase: 0 }).accepted).toBe(true);
    expect(eventDepositPlanSentence(eventDepositPlan({ ...plan, phase: 0 }))).toBe(
      'Wallet coins of 1.5 KAS fund this deposit. Output 0 is the next coin of 3 KAS. Output 1 is the 0.5 KAS receipt. There is no remainder. This page does not send KAS.',
    );
    expect(eventDepositPlan({ ...plan, phase: 1 })).toBeNull();
    const openRows = eventTerminalRows({ ...plan, phase: 0, feeBps: 200, keepBps: 2500, thresholdE8: 3000000 });
    expect(openRows.find((row) => row.label === 'Deposit').value).toBe(DEPOSIT_SENTENCE);
    expect(openRows.find((row) => row.label === 'Deposit plan').value).toContain('0.5 KAS receipt');
    const closedRows = eventTerminalRows({ ...plan, phase: 1, feeBps: 200, keepBps: 2500, thresholdE8: 3000000 });
    expect(closedRows.find((row) => row.label === 'Deposit').value).toBe(DEPOSIT_SENTENCE);
    expect(closedRows.find((row) => row.label === 'Deposit plan')).toBeUndefined();
    const shown = closedRows.map((row) => row.value).join('\n');
    expect(shown).not.toMatch(BANNED);
    expect(shown).not.toContain(A);
    expect(shown).not.toContain(T);
  });

  it('leaves a closer quote off when the receipt amount is below 1 KAS', () => {
    const first = { shape: 'price_guess', settled: 3, bestSet: 0, cents: 4 };
    expect(eventGuessCloser(first).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, amount: 100 }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, amount: 10000001 }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, receiptAmount: '  ' }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, amount: 99 })).toBeNull();
    expect(eventGuessCloser({ ...first, amount: 0 })).toBeNull();
    expect(eventGuessCloser({ ...first, amount: 'zz' })).toBeNull();
    expect(eventGuessCloser({ ...first, amount: 100, receiptAmount: 50 })).toBeNull();

    const coins = {
      shape: 'price_guess',
      phase: 2,
      pool: 400,
      feeBps: 200,
      settled: 3,
      bestSet: 0,
      guessCents: 4,
      coinSompi: 400000000n,
      receiptSompi: 50000000n,
      stateOutpoint: { txid: T, index: 2, valueSompi: 400000000n },
      receiptOutpoint: { txid: C, index: 3, valueSompi: 50000000n },
    };
    expect(eventReceiptInputs(coins).kind).toBe('improve');
    expect(eventReceiptInputs({ ...coins, amount: 100 }).kind).toBe('improve');
    expect(eventReceiptInputs({ ...coins, amount: 10000001 }).kind).toBe('improve');
    const small = eventReceiptInputs({ ...coins, amount: 99 });
    expect(small.reason).toBe('small');
    expect(eventReceiptInputsSentence(small)).toBe(
      'The receipt amount is below 1 KAS, so these coins cannot move. This page does not send KAS.',
    );
    const unread = eventReceiptInputs({ ...coins, amount: 'zz' });
    expect(unread.reason).toBe('amount');
    expect(eventReceiptInputsSentence(unread)).toBe(
      'The receipt amount is not a whole number of units, so these coins cannot move. This page does not send KAS.',
    );

    const hidden = eventTerminalRows({ ...first, phase: 2, feeBps: 200, amount: 99 });
    expect(hidden.find((row) => row.label === 'Closer')).toBeUndefined();
    const shownRows = eventTerminalRows({ ...first, phase: 2, feeBps: 200, amount: 100 });
    expect(shownRows.find((row) => row.label === 'Closer').value).toContain('becomes the recorded guess');
    const coinRows = eventTerminalRows({ ...coins, amount: 99 });
    expect(coinRows.find((row) => row.label === 'Receipt coins').value).toBe(
      'The receipt amount is below 1 KAS, so these coins cannot move. This page does not send KAS.',
    );
    const shown = [
      eventReceiptInputsSentence(small),
      eventReceiptInputsSentence(unread),
      shownRows.find((row) => row.label === 'Closer').value,
      coinRows.find((row) => row.label === 'Receipt coins').value,
    ].join('\n');
    expect(shown).not.toMatch(BANNED);
    expect(shown).not.toContain(T);
    expect(shown).not.toContain(C);
  });

  it('leaves a nearest cent pay quote off when the phase is not attested or the coin is not the pool', () => {
    const pay = { shape: 'price_guess', pool: 400, feeBps: 200 };
    expect(eventPayQuote(pay).payUnits).toBe(392n);
    expect(eventPayQuote({ ...pay, phase: '  ' }).payUnits).toBe(392n);
    expect(eventPayQuote({ ...pay, phase: ' 2 ' }).payUnits).toBe(392n);
    expect(eventPayQuote({ ...pay, phase: 2, coinSompi: 400000000 }).payUnits).toBe(392n);
    expect(eventPayQuote({ ...pay, phase: 2, coinSompi: ' 400000000 ' }).payUnits).toBe(392n);
    expect(eventPayQuote({ ...pay, coinSompi: '  ' }).payUnits).toBe(392n);
    expect(eventPayQuote({ ...pay, phase: 0 })).toBeNull();
    expect(eventPayQuote({ ...pay, phase: 1 })).toBeNull();
    expect(eventPayQuote({ ...pay, phase: 3 })).toBeNull();
    expect(eventPayQuote({ ...pay, phase: 'zz' })).toBeNull();
    expect(eventPayQuote({ ...pay, phase: 2, coinSompi: 399999999 })).toBeNull();
    expect(eventPayQuote({ ...pay, phase: 2, coinSompi: 0 })).toBeNull();
    expect(eventPayQuote({ ...pay, coinSompi: 'zz' })).toBeNull();
    expect(eventPayQuote({ ...pay, coinSompi: 400000000, coin_sompi: 1 })).toBeNull();
    const line = {
      shape: 'price_line',
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 200,
      side: 0,
      amountUnits: 6000,
      coinSompi: 1,
    };
    expect(eventPayQuote(line).owedUnits).toBe(8920n);
    expect(eventTerminalRows({ ...pay, phase: 0 }).find((row) => row.label === 'Pay')).toBeUndefined();
    expect(eventTerminalRows({ ...pay, phase: 2, coinSompi: 1 }).find((row) => row.label === 'Pay')).toBeUndefined();
    const shownRows = eventTerminalRows({ ...pay, phase: 2, coinSompi: 400000000 });
    expect(shownRows.find((row) => row.label === 'Pay').value).toContain('3.92 KAS');
    expect(shownRows.map((row) => row.value).join('\n')).not.toMatch(BANNED);
  });

  it('leaves a closer quote off when the receipt coin is not 0.5 KAS', () => {
    const first = { shape: 'price_guess', settled: 3, bestSet: 0, cents: 4 };
    expect(eventGuessCloser(first).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, receiptSompi: '  ' }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, receiptSompi: 50000000 }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, receiptSompi: ' 50000000 ' }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, receiptSompi: 49999999 })).toBeNull();
    expect(eventGuessCloser({ ...first, receiptSompi: 0 })).toBeNull();
    expect(eventGuessCloser({ ...first, receiptSompi: 'zz' })).toBeNull();
    expect(eventGuessCloser({ ...first, receiptSompi: 50000000, receipt_sompi: 1 })).toBeNull();

    const coins = {
      shape: 'price_guess',
      phase: 2,
      pool: 400,
      feeBps: 200,
      settled: 3,
      bestSet: 0,
      guessCents: 4,
      coinSompi: 400000000n,
      receiptSompi: 50000000n,
      stateOutpoint: { txid: T, index: 2, valueSompi: 400000000n },
      receiptOutpoint: { txid: C, index: 3, valueSompi: 50000000n },
    };
    expect(eventReceiptInputs(coins).kind).toBe('improve');
    const wrong = eventReceiptInputs({ ...coins, receiptSompi: 1n });
    expect(wrong.reason).toBe('value');
    expect(eventReceiptInputsSentence(wrong)).toBe(
      'The receipt coin value does not match this receipt. This page does not send KAS.',
    );

    expect(eventTerminalRows({ ...first, phase: 2, feeBps: 200, receiptSompi: 1 }).find((row) => row.label === 'Closer')).toBeUndefined();
    const shownRows = eventTerminalRows({ ...first, phase: 2, feeBps: 200, receiptSompi: 50000000 });
    expect(shownRows.find((row) => row.label === 'Closer').value).toContain('becomes the recorded guess');
    const coinRows = eventTerminalRows({ ...coins, receiptSompi: 1n });
    expect(coinRows.find((row) => row.label === 'Receipt coins').value).toBe(
      'The receipt coin value does not match this receipt. This page does not send KAS.',
    );
    const shown = [
      eventReceiptInputsSentence(wrong),
      shownRows.find((row) => row.label === 'Closer').value,
      coinRows.find((row) => row.label === 'Receipt coins').value,
    ].join('\n');
    expect(shown).not.toMatch(BANNED);
    expect(shown).not.toContain(T);
    expect(shown).not.toContain(C);
  });

  it('leaves a closer quote off when the supplied fee is outside 0 through 5000', () => {
    const first = { shape: 'price_guess', settled: 3, bestSet: 0, cents: 4 };
    expect(eventGuessCloser(first).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, feeBps: 0 }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, feeBps: 5000 }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, feeBps: ' 0 ' }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, fee_percent: '  ' }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, fee_percent: 2 }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, feeBps: 5001, coinFeeBps: 200 }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, feeBps: 5001 })).toBeNull();
    expect(eventGuessCloser({ ...first, feeBps: 10000 })).toBeNull();
    expect(eventGuessCloser({ ...first, feeBps: 'zz' })).toBeNull();
    expect(eventGuessCloser({ ...first, feeBps: '  ' })).toBeNull();
    expect(eventGuessCloser({ ...first, fee_percent: 51 })).toBeNull();
    expect(eventGuessCloser({ ...first, feeBps: 200, coinFeeBps: 5001 })).toBeNull();

    const coins = {
      shape: 'price_guess',
      phase: 2,
      pool: 400,
      settled: 3,
      bestSet: 0,
      guessCents: 4,
      coinSompi: 400000000n,
      receiptSompi: 50000000n,
      stateOutpoint: { txid: T, index: 2, valueSompi: 400000000n },
      receiptOutpoint: { txid: C, index: 3, valueSompi: 50000000n },
    };
    expect(eventReceiptInputs({ ...coins, feeBps: 200 }).kind).toBe('improve');
    expect(eventReceiptInputs({ ...coins, feeBps: 0 }).kind).toBe('improve');
    expect(eventReceiptInputs({ ...coins, feeBps: 5000 }).kind).toBe('improve');
    const high = eventReceiptInputs({ ...coins, feeBps: 5001 });
    expect(high.reason).toBe('listed');
    expect(eventReceiptInputsSentence(high)).toBe(
      'It is not listed, so these coins cannot move. This page does not send KAS.',
    );
    const line = {
      shape: 'price_line',
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 5001,
      side: 0,
      amountUnits: 6000,
    };
    expect(eventPayQuote(line).owedUnits).toBe(6999n);

    expect(eventTerminalRows({ ...first, phase: 2, feeBps: 5001 }).find((row) => row.label === 'Closer')).toBeUndefined();
    const shownRows = eventTerminalRows({ ...first, phase: 2, feeBps: 200 });
    expect(shownRows.find((row) => row.label === 'Closer').value).toContain('becomes the recorded guess');
    const coinRows = eventTerminalRows({ ...coins, feeBps: 5001 });
    expect(coinRows.find((row) => row.label === 'Receipt coins').value).toBe(
      'It is not listed, so these coins cannot move. This page does not send KAS.',
    );
    const shown = [
      eventReceiptInputsSentence(high),
      shownRows.find((row) => row.label === 'Closer').value,
      coinRows.find((row) => row.label === 'Receipt coins').value,
    ].join('\n');
    expect(shown).not.toMatch(BANNED);
    expect(shown).not.toContain(T);
    expect(shown).not.toContain(C);
  });

  it('leaves a closer quote off when the state coin does not equal the pool', () => {
    const first = { shape: 'price_guess', settled: 3, bestSet: 0, cents: 4 };
    expect(eventGuessCloser(first).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, pool: 400 }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, coinSompi: '  ' }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, pool: 400, coinSompi: 400000000 }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, pool: ' 400 ', coinSompi: ' 400000000 ' }).replaces).toBe(true);
    expect(eventGuessCloser({ ...first, pool: 400, coinSompi: 399999999 })).toBeNull();
    expect(eventGuessCloser({ ...first, pool: 400, coinSompi: 0 })).toBeNull();
    expect(eventGuessCloser({ ...first, pool: 400, coinSompi: 'zz' })).toBeNull();
    expect(eventGuessCloser({ ...first, pool: 'zz', coinSompi: 400000000 })).toBeNull();
    expect(eventGuessCloser({ ...first, pool: 400, poolUnits: 1, coinSompi: 400000000 })).toBeNull();

    const coins = {
      shape: 'price_guess',
      phase: 2,
      pool: 400,
      feeBps: 200,
      settled: 3,
      bestSet: 0,
      guessCents: 4,
      coinSompi: 400000000n,
      receiptSompi: 50000000n,
      stateOutpoint: { txid: T, index: 2, valueSompi: 400000000n },
      receiptOutpoint: { txid: C, index: 3, valueSompi: 50000000n },
    };
    expect(eventReceiptInputs(coins).kind).toBe('improve');
    const wrong = eventReceiptInputs({
      ...coins,
      coinSompi: 1n,
      stateOutpoint: { txid: T, index: 2, valueSompi: 1n },
    });
    expect(wrong.reason).toBe('outpoint');
    expect(eventReceiptInputsSentence(wrong)).toBe(
      'The state coin value does not match this coin. This page does not send KAS.',
    );
    const line = {
      shape: 'price_line',
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 200,
      side: 0,
      amountUnits: 6000,
      coinSompi: 1,
    };
    expect(eventPayQuote(line).owedUnits).toBe(8920n);

    expect(eventTerminalRows({ ...first, phase: 2, feeBps: 200, pool: 400, coinSompi: 1 }).find((row) => row.label === 'Closer')).toBeUndefined();
    const shownRows = eventTerminalRows({ ...first, phase: 2, feeBps: 200, pool: 400, coinSompi: 400000000 });
    expect(shownRows.find((row) => row.label === 'Closer').value).toContain('becomes the recorded guess');
    const coinRows = eventTerminalRows({
      ...coins,
      coinSompi: 1n,
      stateOutpoint: { txid: T, index: 2, valueSompi: 1n },
    });
    expect(coinRows.find((row) => row.label === 'Receipt coins').value).toBe(
      'The state coin value does not match this coin. This page does not send KAS.',
    );
    const shown = [
      eventReceiptInputsSentence(wrong),
      shownRows.find((row) => row.label === 'Closer').value,
      coinRows.find((row) => row.label === 'Receipt coins').value,
    ].join('\n');
    expect(shown).not.toMatch(BANNED);
    expect(shown).not.toContain(T);
    expect(shown).not.toContain(C);
  });
});
