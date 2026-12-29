import { describe, it, expect, vi } from 'vitest';
import { entryFeeBps, observeWithRetry, daaText } from '../lib/covexGames.js';
import { coinActionState, lastCoinAction, rememberCoinAction, PENDING_MS } from '../lib/coinActions.js';
import { sentText } from '../sites/gameReceipt.js';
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
    // The local record is a plan. The amounts and destinations must match
    // the receipt even while confirmation is outstanding.
    const plan = { outputs: [{ value_sompi: '40176000' }, { value_sompi: '1966624000' }] };
    const receipt = rememberCoinAction(CID, { action: 'cancel', txId: TX, plan, kind: 'dead_switch' });
    expect(receipt).toMatchObject({feeSompi:40176000, paidSompi:1966624000});
    expect(receipt.feeSompi + receipt.paidSompi).toBe(2006800000);
    const text = sentText('dead_switch', receipt.action, receipt.txId, plan);
    expect(text).toContain('19.66624 KAS goes back to you');
    expect(text).toContain('0.40176 KAS (the event fee) to the event fee vault');
    expect(text).toContain('Awaiting confirmation');
  });

  it('retains the last sompi in browser storage and refuses malformed receipts', ({ onTestFinished }) => {
    const values = new Map();
    vi.stubGlobal('localStorage', { getItem:key=>values.get(key), setItem:(key, value)=>values.set(key, value) });
    onTestFinished(() => vi.unstubAllGlobals());
    const remember = (value, id=TX) => rememberCoinAction(CID, {action:'cancel', txId:id,
      plan:{outputs:[{value_sompi:1}, {value_sompi:value}]}, kind:'dead_switch'});
    expect(remember('9007199254740993').paidSompi).toBe('9007199254740993');
    expect(lastCoinAction(CID)).toMatchObject({network:'mainnet',feeSompi:1,paidSompi:'9007199254740993'});
    expect(JSON.parse(values.get('covex.coinActions.v1'))[CID].paidSompi).toBe('9007199254740993');
    expect(remember(2, 'invalid')).toBeNull();
    expect(lastCoinAction(CID).paidSompi).toBe('9007199254740993');
    for (const value of [false,null,9007199254740992,-1,'18446744073709551616','0.01']) {
      expect(remember(value).paidSompi).toBeNull();
    }
    expect(remember(0).paidSompi).toBe(0);
  });

  it('says what a cancellation would pay without treating a submitted plan as confirmed', () => {
    const t = sentText('dead_switch', 'cancel', TX, { outputs: [{ value_sompi: 40176000 }, { value_sompi: 1966624000 }] });
    expect(t).toBe('Submitted. Awaiting confirmation. If confirmed, 19.66624 KAS goes back to you and 0.40176 KAS (the event fee) to the event fee vault.');
    const check = sentText('dead_switch', 'check_in', TX, { successor: {} });
    expect(check).toBe('Submitted. Awaiting confirmation. The clock resets when the check-in confirms.');
    expect(check).not.toMatch(/Checked in|usually within/);
    expect(sentText('connect4', 'claim', TX, {})).toBe('Submitted. Awaiting confirmation.');
  });

  it('shows exact planned sompi or a request to check without inventing success', () => {
    const trigger = value => sentText('dead_switch', 'trigger', TX, {
      outputs: [{ value_sompi: '1' }, { value_sompi: value }],
    });
    expect(trigger('9007199254740993')).toContain('90,071,992.54740993 KAS goes to the heir and 0.00000001 KAS');
    for (const n of [undefined, -1, 9007199254740992, false, '1.2']) {
      expect(trigger(n)).toContain('Check the payment and event fee');
      expect(trigger(n)).not.toMatch(/NaN| KAS/);
    }
    for (const id of [null, '', 'truncated']) {
      expect(sentText('dead_switch', 'cancel', id, {})).toContain('Submission uncertain');
    }
  });

  it('shows a 30 day interval the same way everywhere and says a cancel keeps the fee', () => {
    expect(durationText(25920000)).toBe('30 days');
    expect(daaText(25920000)).toBe('30 days');
    const cancel = SITE_COPY.dead_switch.how.find(([k]) => k === 'Cancel')[1];
    expect(cancel).toMatch(/less the event fee/);
  });
});
