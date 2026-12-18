import { describe, it, expect } from 'vitest';
import {
  newCommitPair,
  commitOfSecret,
  isValidSecretForCommit,
  joinerIsFirst,
  randomHex32,
} from '../commitReveal.js';
import {
  estimateSpendFee,
  NETWORK_FEE_SOMPI,
  TIC_FORFEIT_FEE_SOMPI,
  usdToPips,
  ticClaimOutputs,
  ticSpendRequest,
  needsOwnCoin,
} from '../gamePlay.js';
import { createBody, groupTemplates } from '../covenantGames.js';
import { eventStepBody, stepNeedsFeeCoin } from '../eventSteps.js';
import { estimateCovexJoinFee, covexStartState } from '../covexGames.js';
import { stepError } from '../../sites/siteKinds.js';

describe('commitReveal (batch v5)', () => {
  it('generates valid 32-byte commit/secret pairs and verifies parity', () => {
    const pair = newCommitPair();
    expect(pair.secretHex).toMatch(/^[0-9a-f]{64}$/);
    expect(pair.commitHex).toMatch(/^[0-9a-f]{64}$/);
    expect(commitOfSecret(pair.secretHex)).toBe(pair.commitHex);
    expect(isValidSecretForCommit(pair.secretHex, pair.commitHex)).toBe(true);
    expect(isValidSecretForCommit(randomHex32(), pair.commitHex)).toBe(false);
    expect(typeof joinerIsFirst(pair.secretHex, randomHex32())).toBe('boolean');
  });
});

describe('gamePlay fees and tic_match v5 transitions', () => {
  it('computes mass-based network fee at or above node minimum for tic move and chess route', () => {
    expect(estimateSpendFee({ inputs: [], outputs: [] })).toBe(NETWORK_FEE_SOMPI);

    const ticMoveFee = estimateSpendFee({
      inputs: [{ compute_budget: 17, sig_slots: [0], signature_script_hex: '00'.repeat(1500) }],
      outputs: [{ script_public_key_hex: 'aa20' + '11'.repeat(32) + '87', covenant: { covenant_id: '11'.repeat(32) } }],
      funding_input_compute_budget: 11,
    }, { extraInputs: 1 });
    // V1 uses 100 grams per budget unit per rusty-kaspa 2.1, with no v0 sigop charge.
    expect(ticMoveFee).toBe(NETWORK_FEE_SOMPI);

    const chessRouteFee = estimateSpendFee({
      inputs: [{ compute_budget: 30, sig_slots: [0], signature_script_hex: '00'.repeat(1800) }],
      outputs: [{ script_public_key_hex: 'aa20' + '11'.repeat(32) + '87', covenant: { covenant_id: '11'.repeat(32) } }],
      funding_input_compute_budget: 11,
    }, { extraInputs: 1 });
    expect(chessRouteFee).toBe(NETWORK_FEE_SOMPI);
  });

  it('handles $0.0001 pips conversion and caps ticClaimOutputs at coin value', () => {
    expect(usdToPips('0.1425')).toBe(1425);
    expect(usdToPips('0')).toBe(0);
    expect(usdToPips('-1')).toBeNull();
    const outs = ticClaimOutputs({
      amount: 200,
      winner: 1,
      x_pk: 'aa'.repeat(32),
      o_pk: 'bb'.repeat(32),
      fee_bps: 200,
    }, NETWORK_FEE_SOMPI, 400_000_000);
    const sum = outs.outputs.reduce((acc, o) => acc + o.value_sompi, 0) + (outs.successorValue || 0);
    expect(sum).toBeLessThanOrEqual(400_000_000);
    expect(sum).toBeGreaterThan(390_000_000);
  });

  it('builds join (phase 4), reveal, and keyless forfeit requests', () => {
    const row = {
      covenant_id: '11'.repeat(32),
      current_coin: { tx_id: '22'.repeat(32), index: 0, value_sompi: 200_000_000 },
      redeem_hex: 'aa',
      state: {
        x_pk: 'aa'.repeat(32),
        o_pk: '00'.repeat(32),
        turn: 1,
        phase: 0,
        winner: 0,
        amount: 200,
        fee_bps: 200,
        commit: commitOfSecret('ee'.repeat(32)),
        salt: '00'.repeat(32),
      },
    };
    const joinReq = ticSpendRequest(row, 'join', {
      xonly: 'bb'.repeat(32),
      joinerSalt: 'dd'.repeat(32),
    });
    expect(joinReq.body.next_state.phase).toBe(4);
    expect(joinReq.body.next_state.salt).toBe('dd'.repeat(32));
    expect(joinReq.body.successor_value_sompi).toBe(400_000_000);

    const revReq = ticSpendRequest({
      ...row,
      current_coin: { ...row.current_coin, value_sompi: 400_000_000 },
      state: { ...row.state, o_pk: 'bb'.repeat(32), phase: 4, salt: 'dd'.repeat(32) },
    }, 'reveal', { secret: 'ee'.repeat(32) });
    expect(revReq.body.args.secret).toBe('ee'.repeat(32));
    expect(needsOwnCoin('reveal')).toBe(true);

    const ffReq = ticSpendRequest({
      ...row,
      current_coin: { ...row.current_coin, value_sompi: 400_000_000 },
      state: { ...row.state, o_pk: 'bb'.repeat(32), phase: 4, salt: 'dd'.repeat(32) },
    }, 'forfeit');
    expect(ffReq.body.next_state.phase).toBe(2);
    expect(ffReq.body.next_state.winner).toBe(2);
    expect(ffReq.body.successor_value_sompi).toBe(400_000_000 - TIC_FORFEIT_FEE_SOMPI);
    expect(needsOwnCoin('forfeit')).toBe(false);
  });
});

describe('batch v5 create validation and guess_pips lobby', () => {
  it('merges guess_pips under guess_cent and validates min/max stakes', () => {
    const grouped = groupTemplates({
      templates: [
        { kind: 'guess_cent', title: 'Guess the price', category: 'game', create: { open: false } },
        { kind: 'guess_pips', title: 'Guess the price', category: 'game', create: { open: true }, fee: { min_bps: 100, max_bps: 200, default_bps: 200 } },
      ],
    });
    const guessCard = grouped.find((g) => g.key === 'guess_cent');
    expect(guessCard.create.some((c) => c.kind === 'guess_pips' && c.open)).toBe(true);
    expect(guessCard.fee.min_bps).toBe(100);

    const opts = { daa: 1000000, creator: 'aa'.repeat(32), feeOwner: 'bb'.repeat(32), commitHex: 'cc'.repeat(32), feeRange: [100, 200] };
    expect(createBody('tic_match', { amountKas: '0.5', feePercent: '2' }, opts)).toHaveProperty('error');
    expect(createBody('tic_match', { amountKas: '100001', feePercent: '2' }, opts)).toHaveProperty('error');
    expect(createBody('tic_match', { amountKas: '1', feePercent: '3' }, opts)).toHaveProperty('error');
    expect(createBody('tic_match', { amountKas: '1', feePercent: '2' }, opts)).not.toHaveProperty('error');

    expect(createBody('guess_pips', { stakeKas: '0.5', initPoolKas: '1', feePercent: '2' }, opts)).toHaveProperty('error');
    const gpOk = createBody('guess_pips', { stakeKas: '2', initPoolKas: '5', feePercent: '1.5' }, opts);
    expect(gpOk.error).toBeUndefined();
    expect(gpOk.stakeSompi).toBe(520_000_000);
    expect(gpOk.body.ctor.fee_bps).toBe(150);

    const stepRow = {
      covenant_id: '11'.repeat(32),
      current_coin: { tx_id: '22'.repeat(32), index: 0, value_sompi: 500_000_000 },
      redeem_hex: 'aa',
      state: { phase: 4, closest_pk: 'bb'.repeat(32) },
    };
    const body = eventStepBody('guess_pips', stepRow, 'release', { receipt: { tx_id: '33'.repeat(32), index: 1, value_sompi: 50_000_000, redeem_hex: '0108910500000000000008c80000000000000020bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' } });
    expect(body.entry).toBe('release');
    expect(stepNeedsFeeCoin('guess_pips', 'release', stepRow)).toBe(false);
    expect(stepNeedsFeeCoin('guess_pips', 'owner_claim', stepRow)).toBe(false);
    expect(stepNeedsFeeCoin('guess_cent', 'seal', stepRow)).toBe(true);
    expect(stepNeedsFeeCoin('guess_pips', 'seal', { current_coin: { value_sompi: 500_000_000 }, state: { pool: 500 } })).toBe(true);
    expect(stepNeedsFeeCoin('guess_pips', 'seal', { current_coin: { value_sompi: 520_000_000 }, state: { pool: 500 } })).toBe(false);

    expect(stepError('tic_match', 'setup', { amountKas: '0.5' })).toMatch(/1 KAS/);
    expect(stepError('tic_match', 'setup', { amountKas: '100001' })).toMatch(/100,000 KAS/);
    expect(stepError('connect4', 'setup', { amountKas: '5' })).toMatch(/10 KAS/);
    expect(stepError('connect4', 'setup', { amountKas: '1000001' })).toMatch(/1,000,000 KAS/);
    expect(stepError('dead_switch', 'setup', { amountKas: '1000001', heirPk: 'aa'.repeat(32) })).toMatch(/1,000,000 KAS/);
  });

  it('raises covex join fee above 0.002 KAS and sets commitHex in covexStartState', () => {
    expect(estimateCovexJoinFee(null)).toBeGreaterThanOrEqual(2_500_000);
    const st = covexStartState('connect4', { creator: 'aa'.repeat(32), stakeSompi: 1_000_000_000, commitHex: 'cc'.repeat(32), feeBps: 200 });
    expect(st.state.commit).toBe('cc'.repeat(32));
    expect(st.state.fee_bps).toBe(200);
  });
});
