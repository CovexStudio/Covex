import { describe, it, expect, beforeEach } from 'vitest';
import { entryFeeBps, observeWithRetry, daaText } from '../lib/covexGames.js';
import { coinActionState, lastCoinAction, rememberCoinAction, PENDING_MS } from '../lib/coinActions.js';
import { sentText } from '../components/CovexGamePlay.jsx';
import { durationText, SITE_COPY } from '../sites/siteKinds.js';

const CID = 'ab'.repeat(32);
const TX = 'cd'.repeat(32);

describe('switch wallet run fixes', () => {


  it('a check in shows no covenant fee, a cancel keeps the plan fee', () => {
    expect(entryFeeBps('check_in', { successor: { redeem_hex: '00' } })).toBe(0);
    expect(entryFeeBps('cancel', { outputs: [{}, {}] })).toBe(null);
    expect(entryFeeBps('join', { successor: { redeem_hex: '00' } })).toBe(null);
  });

  it('retries the coin record while the node answers 409, then stops', async () => {
    const codes = [409, 409, 200];
    let calls = 0;
    const fetcher = async () => { const status = codes[calls++]; return { ok: status === 200, status }; };
    const ok = await observeWithRetry(fetcher, '/x', {}, [1, 1, 1], async () => {});
    expect(ok).toBe(true);
    expect(calls).toBe(3);
    let n = 0;
    const bad = await observeWithRetry(async () => { n += 1; return { ok: false, status: 400 }; }, '/x', {}, [1, 1], async () => {});
    expect(bad).toBe(false);
    expect(n).toBe(1);
  });

  it('remembers a cancel as ended with its amounts, and a check in as pending for a while', () => {
    const plan = { outputs: [{ value_sompi: 40176000 }, { value_sompi: 1966624000 }] };
    rememberCoinAction(CID, { action: 'cancel', txId: TX, plan, kind: 'dead_switch', now: 1000 });
    const rec = lastCoinAction(CID);
    expect(rec).toMatchObject({ action: 'cancel', txId: TX, ends: true, feeSompi: 40176000, paidSompi: 1966624000 });
    expect(coinActionState(rec, 5000)).toBe('ended');
    rememberCoinAction(CID, { action: 'check_in', txId: TX, plan: { successor: { redeem_hex: '00' }, outputs: [{ value_sompi: 1 }] }, now: 1000 });
    expect(coinActionState(lastCoinAction(CID), 1000 + PENDING_MS - 1)).toBe('pending');
    expect(coinActionState(lastCoinAction(CID), 1000 + PENDING_MS + 1)).toBe(null);
  });

  it('says what a cancel paid and where the fee went', () => {
    const t = sentText('dead_switch', 'cancel', TX, { outputs: [{ value_sompi: 40176000 }, { value_sompi: 1966624000 }] });
    expect(t).toMatch(/cancelled: 19\.66624 KAS goes back to you and 0\.40176 KAS \(the event fee\) to the event fee vault/);
    expect(sentText('dead_switch', 'check_in', TX, { successor: {} })).toMatch(/^Checked in\./);
  });

  it('shows a 30 day interval the same way everywhere and says a cancel keeps the fee', () => {
    expect(durationText(25920000)).toBe('30 days');
    expect(daaText(25920000)).toBe('30 days');
    const cancel = SITE_COPY.dead_switch.how.find(([k]) => k === 'Cancel')[1];
    expect(cancel).toMatch(/less the event fee/);
  });
});
