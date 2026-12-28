import { describe, expect, it } from 'vitest';
import {
  GAME_KINDS, createBody, feePercent, feeSentence, groupTemplates, instanceText, kasToSompi, percentToBps, usdToE8,
} from '../covenantGames.js';

const K = 'ab'.repeat(32);
const sample = {
  success: true,
  virtual_daa_score: 600000000,
  templates: [
    { kind: 'chess', title: 'Chess 10 min', template_hash: 'c7'.repeat(32), fee: { default_bps: 200 }, create: { open: false, reason: 'no key' },
      instances: { active: [], waiting: [{ covenant_id: '11'.repeat(32), current_coin: { value_sompi: 50000000 }, fee_bps: 200 }] } },
    { kind: 'chess', title: 'Chess 30 min', template_hash: '64'.repeat(32), fee: { default_bps: 200 }, create: { open: false },
      instances: { active: [], waiting: [] } },
    { kind: 'tic_match', title: 'Tic tac toe match', template_hash: '69'.repeat(32), fee: { default_bps: 200 }, create: { open: true },
      instances: { active: [{ covenant_id: '22'.repeat(32), current_coin: { value_sompi: 200000000 }, fee_bps: 200 }], waiting: [] } },
    { kind: 'price_event', title: 'KAS price higher or lower', fee: { default_bps: 200 }, create: { open: true }, instances: { active: [], waiting: [] } },
  ],
};

describe('covenant games on Explore', () => {
  it('groups server templates into the four cards in a fixed order, rows only from the server', () => {
    const g = groupTemplates(sample);
    expect(g.map((c) => c.key)).toEqual(['chess', 'price_event', 'pool_event', 'guess_cent', 'tic_match', 'connect4', 'checkers', 'dead_switch']);
    const chess = g.find((c) => c.key === 'chess');
    expect(chess.waiting).toHaveLength(1);
    expect(chess.waiting[0].table).toBe('Chess 10 min');
    expect(chess.createOpen).toBe(false);
    expect(g.find((c) => c.key === 'tic_match').active).toHaveLength(1);
    const guess = g.find((c) => c.key === 'guess_cent');
    expect(guess.installed).toBe(false);
    expect(guess.waiting).toEqual([]);
    expect(guess.active).toEqual([]);
    expect(groupTemplates(null).every((c) => c.waiting.length === 0 && c.active.length === 0)).toBe(true);
    expect(groupTemplates({ templates: 'x' })[0].installed).toBe(false);
  });

  it('shows the fee from 0 to 50 percent, 2 percent by default', () => {
    expect(feePercent(200)).toBe('2%');
    expect(feePercent(0)).toBe('0%');
    expect(feePercent(5000)).toBe('50%');
    expect(feePercent(50)).toBe('0.5%');
    expect(feePercent(125)).toBe('1.25%');
    expect(feePercent(5001)).toBe('');
    expect(feePercent(-1)).toBe('');
    expect(feeSentence({ default_bps: 200 })).toBe('Fee 2%. It stays in the covenant.');
    expect(feeSentence({ default_bps: 200, min_bps: 100, max_bps: 200 })).toBe('Fee 2%. It stays in the covenant.');
    expect(feeSentence(null)).toBe('No listed fee.');
  });

  it('describes a row with the game value, never a payer', () => {
    const t = instanceText({ kind: 'chess', table: 'Chess 10 min', current_coin: { value_sompi: 50000000 }, fee_bps: 200 });
    expect(t).toBe('Chess 10 min, game value 0.5 KAS, fee 2%');
    expect(t.toLowerCase()).not.toContain('covex pays');
    for (const k of GAME_KINDS) {
      expect(`${k.lede} ${k.rules.join(' ')}`.toLowerCase()).not.toContain('covex pays');
      expect(`${k.title}${k.lede}`).not.toMatch(/[\u2013\u2014]/);
    }
  });

  it('parses amounts, lines and percents strictly', () => {
    expect(percentToBps('2')).toBe(200);
    expect(percentToBps('0.5')).toBe(50);
    expect(percentToBps('50')).toBe(5000);
    expect(percentToBps('51')).toBeNull();
    expect(percentToBps('-1')).toBeNull();
    expect(percentToBps('two')).toBeNull();
    expect(kasToSompi('1.5')).toBe(150000000);
    expect(kasToSompi('0')).toBeNull();
    expect(kasToSompi('1.123456789')).toBeNull();
    expect(usdToE8('0.03')).toBe(3000000);
    expect(usdToE8('')).toBeNull();
  });

  it('builds prepare-create bodies with the creator key and the DAA close', () => {
    const ctx = { daa: 600000000, creator: K };
    const p = createBody('price_event', { feePercent: '2', lineUsd: '0.03' }, ctx);
    expect(p.body.ctor).toMatchObject({ threshold_e8: 3000000, close_daa: 600864000, fee_bps: 200, init_owner: K });
    const pl = createBody('pool_event', { feePercent: '2', p1Usd: '0.02', p2Usd: '0.03', p3Usd: '0.05' }, ctx);
    expect(pl.body.ctor).toMatchObject({ t1_e8: 2000000, t2_e8: 3000000, t3_e8: 5000000, close_daa: 600864000, fee_bps: 200, init_owner: K });
    expect(createBody('pool_event', { feePercent: '2', p1Usd: '0.03', p2Usd: '0.02', p3Usd: '0.05' }, ctx).error).toContain('go up');
    const g = createBody('guess_cent', { feePercent: '0' }, ctx);
    expect(g.body.ctor).toMatchObject({ close_daa: 600864000, fee_bps: 0, init_owner: K });
    expect(createBody('price_event', { feePercent: '60' }, ctx).error).toBeTruthy();
    expect(createBody('price_event', {}, { daa: 600000000 }).error).toContain('Connect');
    expect(createBody('price_event', {}, { creator: K }).error).toContain('DAA');
    expect(createBody('tic_match', { amountKas: '1', feePercent: '2' }, ctx).error).toContain('0% only');
    const t = createBody('tic_match', { amountKas: '1', feePercent: '0' }, ctx);
    expect(t.body.state).toMatchObject({ phase: 0, amount: 100, fee_bps: 0, x_pk: K, join_deadline: 600864000 });
    const t2 = createBody('tic_match', { amountKas: '1', feePercent: '2' }, { ...ctx, feeOwner: 'cd'.repeat(32) });
    expect(t2.body.state.owner_pk).toBe('cd'.repeat(32));
    expect(createBody('tic_match', { amountKas: '1.001', feePercent: '0' }, ctx).error).toBeTruthy();
    expect(createBody('chess', {}, ctx).error).toBeTruthy();
    const ds600 = createBody('dead_switch', { amountKas: '20.1', closeInDaa: '600', feePercent: '1', heirPk: 'cd'.repeat(32) }, ctx);
    expect(ds600.error).toBeUndefined();
    expect(ds600.gamesBody).toMatchObject({ deposit_sompi: 2010000000, interval_daa: 600, fee_bps: 100 });
    const c4mw = createBody('connect4', { amountKas: '10', closeInDaa: '1200', feePercent: '2' }, ctx);
    expect(c4mw.gamesBody).toMatchObject({ stake_sompi: 1000000000, move_window_daa: 1200, fee_bps: 200 });
  });
});

describe('event create bodies match the script timing (GuessCent lists only attest = close + one day)', () => {
  const key = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
  it('guess_cent: attest one day after close, the round after attest, the opening coin as the pool', async () => {
    const { createBody, DAY_DAA } = await import('../covenantGames.js');
    const b = createBody('guess_cent', { feePercent: '2', closeInDaa: 36000, nowUnix: 1800000000 }, { daa: 1000000, creator: key });
    expect(b.body.ctor.attest_daa).toBe(b.body.ctor.close_daa + DAY_DAA);
    expect(b.body.ctor.finalize_daa).toBeGreaterThan(b.body.ctor.attest_daa);
    expect(b.body.ctor.resolve_ts).toBe(1800000000 + (36000 + DAY_DAA) / 10 + 600);
    expect(b.body.ctor.init_pool).toBe(20);
    expect(b.stakeSompi).toBe(20000000);
  });
  it('price_event: the deciding round starts after the close and refunds open later', async () => {
    const { createBody } = await import('../covenantGames.js');
    const b = createBody('price_event', { feePercent: '2', closeInDaa: 36000, lineUsd: '0.05', nowUnix: 1800000000 }, { daa: 1000000, creator: key });
    expect(b.body.ctor.resolve_ts).toBe(1800000000 + 3600 + 600);
    expect(b.body.ctor.refund_daa).toBeGreaterThan(b.body.ctor.finalize_daa);
  });
});


describe('gameLiveTvlKas', () => {
  it('sums unspent waiting and in-play coins and ignores finished ones', async () => {
    const { gameLiveTvlKas, groupTemplates } = await import('../covenantGames.js');
    const games = groupTemplates({
      templates: [
        { kind: 'connect4', title: 'Connect 4', instances: {
          waiting: [{ current_coin: { value_sompi: 1010000000, unspent: true } }],
          active: [{ current_coin: { value_sompi: 200000000, unspent: true } }],
          finished: [{ current_coin: { value_sompi: 9990000000, unspent: true } }],
        } },
      ],
    });
    const game = games.find((g) => g.key === 'connect4');
    expect(gameLiveTvlKas(game)).toBe(12.1);
    expect(gameLiveTvlKas({ tvl_kas: 3.5, waiting: [], active: [] })).toBe(3.5);
  });
});

describe('chess hall fee disclosures', () => {
  const hall = async (...fees) => {
    const { gameFeeSentence } = await import('../covenantGames.js');
    const [game] = groupTemplates({ templates: fees.map(fee => ({ kind: 'chess', fee })) })
      .filter(game => game.key === 'chess');
    return gameFeeSentence(game);
  };
  const vault = { default_bps: 200, fixed_bps: 125, listing: { fee_bps: 125 } };
  it('distinguishes a vault fee from a table default', async () => {
    expect(await hall(vault)).toBe('Fee 1.25%. It goes to the event fee vault.');
    expect(await hall({ default_bps: 200, listing: null })).toBe('Default fee 2%. Check the rate on the game.');
  });
  it('does not present a single fee for unlike tables or conflicting records', async () => {
    expect(await hall(vault, null)).toBe('Check the fee on each game.');
    expect(await hall(vault, { default_bps: 200 })).toBe('Check the fee on each game.');
    expect(await hall(vault, vault)).toBe(await hall(vault));
    expect(await hall({ ...vault, fixed_bps: 200 })).toBe('Fee unavailable. Check the game details.');
    expect(await hall({ ...vault, fixed_bps: null })).toBe('Fee unavailable. Check the game details.');
  });
  it('distinguishes zero from missing or malformed rates', async () => {
    expect(await hall(null)).toBe('No listed fee.');
    expect(await hall({ fixed_bps: 0 })).toBe('Game fee 0%.');
    for (const fixed_bps of [false, -1, 200.5, ' ', '1e2', 5001]) {
      expect(await hall({ fixed_bps })).toBe('Fee unavailable. Check the game details.');
    }
  });
});
