import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';

vi.mock('../../components/WalletContext', () => ({ useWallet: () => ({ address: '' }) }));
import {
  SITE_KIND_KEYS, feeChoices, feeRangeText, siteKindOf, sitePath, stepError, defaultForm, createFormFor, countdown, durationText,
  liveDaa, rowStats, phaseLabel, nextDeadline, rangeOf, rangeLabels, timeLimits, findRow, contractFeeText, createSteps,
} from '../siteKinds.js';
import { createBody } from '../../lib/covenantGames.js';
import { importHistory } from '../roundHistory.js';
import { event, sample } from './historyFixture.js';
import { PoolBars, PriceChart, CountdownRing, PracticeConnect4, PracticeCheckers, PracticeTic, SideBar } from '../siteBoards.jsx';
import SiteHeroArt from '../SiteHeroArt.jsx';
import SiteCreateFlow from '../SiteCreateFlow.jsx';
import { DEFAULT_MEASURED_DAA_PER_SECOND, tickDaa } from '../../lib/daa.js';

const KEY = '11'.repeat(32);
const KINDS_ROW = { fee: { default_bps: 200, min_bps: 100, max_bps: 200 }, limits: { min_stake_sompi: 1000000000, move_window_daa: [600, 8640000], gas_sompi: 10000000 } };
const SWITCH_ROW = { fee: { default_bps: 200, min_bps: 100, max_bps: 200 }, limits: { min_deposit_sompi: 2010000000, interval_daa: [600, 3153600000] } };

describe('site kinds and routes', () => {
  it('has a site for the 7 listed kinds and friendly aliases', () => {
    expect(SITE_KIND_KEYS).toEqual(['price_event', 'pool_event', 'guess_cent', 'tic_match', 'connect4', 'checkers', 'dead_switch']);
    expect(siteKindOf('connect-4')).toBe('connect4');
    expect(siteKindOf('dead-mans-switch')).toBe('dead_switch');
    expect(siteKindOf('chess')).toBe('');
    expect(sitePath('connect4', 'ab')).toBe('/studio/c/connect4/ab');
  });
  it('a game never picks a fee: the only choice is the event fee', () => {
    for (const k of SITE_KIND_KEYS) {
      expect(feeChoices(k)).toEqual([200]);
      expect(feeRangeText(k)).toBe('2%');
      expect(feeRangeText(k)).not.toMatch(/50/);
    }
    expect(feeChoices('connect4', { fixed_bps: 150, min_bps: 100, max_bps: 200 })).toEqual([150]);
    expect(feeRangeText('connect4', { fixed_bps: 100 })).toBe('1%');
    expect(contractFeeText('price_event')).toContain('0 to 5000');
    expect(contractFeeText('connect4')).toContain('100 to 200');
    expect(contractFeeText('connect4')).toContain('event fee vault');
  });
  it('checks each step with the listed limits', () => {
    expect(stepError('connect4', 'setup', { amountKas: '5' }, { kindsRow: KINDS_ROW })).toMatch(/10 KAS/);
    expect(stepError('connect4', 'setup', { amountKas: '10' }, { kindsRow: KINDS_ROW })).toBe('');
    expect(stepError('dead_switch', 'setup', { amountKas: '20', heirPk: 'x' }, { kindsRow: SWITCH_ROW })).toMatch(/20.1 KAS/);
    expect(stepError('dead_switch', 'setup', { amountKas: '25', heirPk: '' }, { kindsRow: SWITCH_ROW })).toMatch(/heir/);
    expect(stepError('pool_event', 'setup', { p1Usd: '0.03', p2Usd: '0.02', p3Usd: '0.05' })).toMatch(/go up/);
    expect(stepError('tic_match', 'setup', { amountKas: '1.005' })).toMatch(/0.01/);
    expect(stepError('connect4', 'time', { closeInDaa: '599' }, { kindsRow: KINDS_ROW })).toMatch(/600 to 8,640,000/);
    expect(stepError('price_event', 'time', { closeInDaa: '36000' })).toBe('');
    expect(stepError('price_event', 'fee', { feePercent: '5' })).toMatch(/2%/);
    expect(stepError('price_event', 'fee', { feePercent: '2' })).toBe('');
    expect(timeLimits('dead_switch', SWITCH_ROW)).toEqual([600, 3153600000]);
    expect(createSteps('guess_cent').map((s) => s[0])).toEqual(['setup', 'time', 'review']);
  });
  it('the guided form builds the same create bodies the server takes', () => {
    for (const k of SITE_KIND_KEYS) {
      const form = { ...defaultForm(k), heirPk: '22'.repeat(32) };
      const b = createBody(k, createFormFor(k, form), { daa: 600000000, creator: KEY, feeOwner: '71fb164d5bdfe0fb947a969d6a81abae083a456751fe797e4156a3cca02017aa' });
      expect(b.error, k).toBeUndefined();
      const fee = b.gamesBody ? b.gamesBody.fee_bps : (b.body.ctor || b.body.state).fee_bps;
      expect(fee, k).toBe(200);
    }
    const c4 = createBody('connect4', createFormFor('connect4', { ...defaultForm('connect4'), closeInDaa: '6000', feePercent: '1.5' }), { daa: 1, creator: KEY });
    expect(c4.gamesBody).toMatchObject({ move_window_daa: 6000, fee_bps: 150, stake_sompi: 1000000000 });
    const ds = createBody('dead_switch', createFormFor('dead_switch', { ...defaultForm('dead_switch'), heirPk: '22'.repeat(32), closeInDaa: '864000' }), { daa: 1, creator: KEY });
    expect(ds.gamesBody).toMatchObject({ interval_daa: 864000, deposit_sompi: 2500000000 });
  });
});

describe('live numbers', () => {
  it('counts DAA down and ticks the live score at the measured rate', () => {
    expect(liveDaa(1000, 0, 2000)).toBe(Math.floor(1000 + 2 * DEFAULT_MEASURED_DAA_PER_SECOND));
    expect(tickDaa(1000, 0, 2000, 10)).toBe(1020);
    expect(countdown(1036000, 1000000).text).toBe('1 h 00 min');
    expect(countdown(5, 10).done).toBe(true);
    expect(durationText(864000 * 3)).toBe('3 days');
  });
  it('reads instance stats from the chain state only', () => {
    const row = { placement: 'active', fee_bps: 200, current_coin: { value_sompi: 2020000000 }, state: { phase: 1, stake: 1000000000, moves: 7, board: '00'.repeat(42) } };
    expect(rowStats('connect4', row)).toEqual([['Game value', '20.2 KAS'], ['Deposit each', '10 KAS'], ['Discs', '7'], ['Fee', '2%']]);
    expect(phaseLabel('connect4', row)).toBe('In play');
    const pe = { state: { phase: 0, total_h: 300, total_b: 100, n_h: 2, n_b: 1 }, ctor_values: { close_daa: 2000, refund_daa: 9000 }, current_coin: { value_sompi: 1 } };
    expect(nextDeadline('price_event', pe, 1000)).toEqual(['Deposits close', 2000]);
    expect(nextDeadline('price_event', pe, 3000)).toEqual(['Refunds open', 9000]);
    expect(phaseLabel('price_event', pe)).toBe('Open for deposits');
  });
  it('turns signed price rounds into chart points and places a price in a range', async () => {
    const { points: pts } = await importHistory(JSON.stringify({ rounds: [sample(), sample(10, 2500000, 1)] }), event);
    await expect(importHistory(JSON.stringify({ rounds: [{ ts: 20, price_e8: 3000000, verified: true }] }), event)).rejects.toThrow();
    expect(pts).toEqual([[10, 0.025, 1], [20, 0.03, 2]]);
    expect(rangeOf(0.025, [0.02, 0.03, 0.05])).toBe(1);
    expect(rangeOf(0.06, [0.02, 0.03, 0.05])).toBe(3);
    expect(rangeLabels([0.02, 0.03, 0.05])[0]).toBe('below $0.02');
  });
  it('finds a row by covenant id', () => {
    const game = { waiting: [{ covenant_id: 'AB'.repeat(32).toLowerCase() }], active: [], finished: [] };
    expect(findRow(game, 'AB'.repeat(32)).placement).toBe('waiting');
    expect(findRow(game, 'cd')).toBeNull();
    // A legacy row stays off the lobby lists but its own page still finds it, in its own bucket.
    const withLegacy = { ...game, legacy: [{ covenant_id: 'EF'.repeat(32), legacy: true, legacy_from: 'active' }] };
    expect(findRow(withLegacy, 'ef'.repeat(32)).placement).toBe('active');
    expect(findRow({ ...game, legacy: [{ covenant_id: '12'.repeat(32), legacy: true }] }, '12'.repeat(32)).placement).toBe('finished');
  });
});

describe('site parts render', () => {
  it('renders every hero art, chart and board', () => {
    for (const k of SITE_KIND_KEYS) expect(renderToStaticMarkup(<SiteHeroArt kind={k} />)).toContain('cs-art');
    expect(renderToStaticMarkup(<PriceChart points={[[1, 0.03, 1], [2, 0.031, 2]]} lines={[0.02, 0.03, 0.05]} hitIndex={1} />)).toContain('cs-band-hit');
    expect(renderToStaticMarkup(<PoolBars sizes={[1e8, 0, 2e8, 0]} labels={['a', 'b', 'c', 'd']} hitIndex={2} />)).toContain('cs-pool-hit');
    expect(renderToStaticMarkup(<SideBar higher={3e8} lower={1e8} />)).toContain('width:75%');
    expect(renderToStaticMarkup(<CountdownRing progress={0.5} big="1 day" small="left" />)).toContain('1 day');
    expect(renderToStaticMarkup(<PracticeConnect4 />)).toContain('Drop in column 7');
    const ck = renderToStaticMarkup(<PracticeCheckers />);
    expect((ck.match(/cs-piece /g) || []).length).toBe(24);
    expect(renderToStaticMarkup(<PracticeTic />)).toContain('Square 9');
  });
  it('the Create flow opens on step one with no misleading fee text', () => {
    for (const k of SITE_KIND_KEYS) {
      const html = renderToStaticMarkup(<MemoryRouter><SiteCreateFlow kind={k} game={{ title: k, tables: [] }} kindsRow={null} daa={1000} /></MemoryRouter>);
      expect(html).toMatch(/Step \d: Review and sign/);
      expect(html).not.toMatch(/0 to 50/);
      expect(html).not.toMatch(/Listed fee|radiogroup[^>]*>[^<]*<button[^>]*>1%/);
    }
  });
  it('carries no house names from the no-premade denylist', () => {
    const deny = JSON.parse(readFileSync(new URL('../../../scripts/no-premade-denylist.json', import.meta.url), 'utf8'));
    const files = ['../siteKinds.js', '../siteBoards.jsx', '../SiteHeroArt.jsx', '../SiteCreateFlow.jsx', '../CovenantSite.jsx', '../../lib/startBoard.js', '../../components/startBoards/StartBoard.jsx', '../../components/startBoards/DrawReveal.jsx'].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8'));
    for (const label of deny.names) {
      const lit = new RegExp(`(['"\`])${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\1|>\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*<`);
      for (const f of files) expect(f, label).not.toMatch(lit);
    }
    for (const f of files) expect(f).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('join offers and script minimums', async () => {
  const K = await import('../siteKinds.js');
  it('a covex game join shows the same stake plus the opener gas', () => {
    const o = K.joinOffer('connect4', { state: { stake: 1000000000 }, current_coin: { value_sompi: 1010000000 } });
    expect(o.stake).toBe(1000000000); expect(o.extra).toBe(10000000); expect(o.total).toBe(1010000000);
  });
  it('a tic tac toe join is one exact coin of the opener amount', () => {
    expect(K.joinOffer('tic_match', { state: { amount: 100 } }).total).toBe(100000000);
  });
  it('tic tac toe follows listed(): at least 1 KAS, coins below it are flagged', () => {
    const kr = null;
    expect(K.stepError('tic_match', 'setup', { ...K.defaultForm('tic_match'), amountKas: '0.2' }, { kindsRow: kr })).toMatch(/smallest/);
    expect(K.stepError('tic_match', 'setup', { ...K.defaultForm('tic_match'), amountKas: '1' }, { kindsRow: kr })).toBe('');
    expect(K.ticBelowMinimum('tic_match', { state: { amount: 20 } })).toBe(true);
    expect(K.ticBelowMinimum('tic_match', { state: { amount: 100 } })).toBe(false);
    const small = { state: { amount: 20 }, placement: 'waiting', current_coin: { value_sompi: 20000000 } };
    const ok = { state: { amount: 100 }, placement: 'waiting', current_coin: { value_sompi: 100000000 } };
    expect(K.phaseLabel('tic_match', small)).toBe('Cannot be joined');
    expect(K.phaseLabel('tic_match', ok)).toBe('Waiting for a player');
    expect(K.heroPrimaryLabel('tic_match', small)).toBe('Details');
    expect(K.heroPrimaryLabel('tic_match', ok)).toBe('Join this game');
    expect(K.lobbyRow('tic_match', small).action).toBe('Details');
    expect(K.lobbyRow('tic_match', small).joinable).toBe(false);
    expect(K.lobbyRow('tic_match', ok).joinable).toBe(true);
  });
});
