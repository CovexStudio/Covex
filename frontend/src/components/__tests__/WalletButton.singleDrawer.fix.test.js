// an in page Connect button must open exactly one wallet drawer.
import { describe, it, expect, vi } from 'vitest';
import { registerDrawerOpener, dispatchDrawerOpen, walletBalanceText, walletBalanceReport, narrowBalanceText } from '../../lib/walletButtonHelpers.js';

vi.stubGlobal("window", new EventTarget());

describe("wallet drawer open signal", () => {
  it('opens only the visible WalletButton drawer', () => {
    const hidden = { open: vi.fn(), visible: () => false };
    const shown = { open: vi.fn(), visible: () => true };
    const page = { open: vi.fn(), visible: () => false };
    const offs = [registerDrawerOpener(hidden), registerDrawerOpener(shown), registerDrawerOpener(page)];
    window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'));
    expect(shown.open).toHaveBeenCalledTimes(1);
    expect(hidden.open).not.toHaveBeenCalled();
    expect(page.open).not.toHaveBeenCalled();
    offs.forEach((off) => off());
  });
  it('falls back to the newest one when none is visible, and never opens two', () => {
    const a = { open: vi.fn(), visible: () => false };
    const b = { open: vi.fn(), visible: () => { throw new Error('gone'); } };
    const offs = [registerDrawerOpener(a), registerDrawerOpener(b)];
    window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'));
    expect(a.open.mock.calls.length + b.open.mock.calls.length).toBe(1);
    expect(b.open).toHaveBeenCalledTimes(1);
    offs.forEach((off) => off());
  });
  it('does nothing and stops listening when every button unmounts', () => {
    const a = { open: vi.fn(), visible: () => true };
    registerDrawerOpener(a)();
    window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'));
    expect(a.open).not.toHaveBeenCalled();
    expect(dispatchDrawerOpen()).toBe(false);
  });
});

describe('wallet balance text', () => {
  it('distinguishes one sompi from zero and preserves the exact panel balance', () => {
    expect(walletBalanceText(0)).toEqual({ compact:'0', exact:'0' });
    expect(walletBalanceText(1)).toEqual({ compact:'<0.01', exact:'0.00000001' });
    expect(walletBalanceText(100000000)).toEqual({ compact:'1', exact:'1' });
    expect(walletBalanceText(99999999)).toEqual({ compact:'0.99', exact:'0.99999999' });
    expect(walletBalanceText(Number.MAX_SAFE_INTEGER).exact).toBe('90071992.54740991');
  });
  it('does not present malformed or missing balances as zero', () => {
    for (const bad of [null, undefined, -1, 0.1, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(walletBalanceText(bad)).toBeNull();
    }
  });
});


describe('account amounts retain their source and exact precision', () => {
  it('formats the header in whole sompi, never rounding up to the next cent', () => {
    expect(walletBalanceText(447000000)).toEqual({compact:'4.47',exact:'4.47'});
    expect(walletBalanceText('447999999')).toEqual({compact:'4.47',exact:'4.47999999'});
    expect(walletBalanceText(999999n)).toEqual({compact:'<0.01',exact:'0.00999999'});
    expect(walletBalanceText('18446744073709551615')).toEqual({compact:'184467440737.09',exact:'184467440737.09551615'});
    expect(narrowBalanceText('18446744073709551615')).toBe('184.46B');
    expect(narrowBalanceText(99999999999999n)).toBe('999.99K');
    for (const bad of [true,'','1.2','1e8','18446744073709551616',-1n]) expect(walletBalanceText(bad)).toBeNull();
  });
  it('never counts pending or unconfirmed amounts towards an available amount', () => {
    const report = walletBalanceReport({ available:'447000000', confirmed:'500000000',
      pending:1, reserved:'53000000', unconfirmed:1000 });
    expect(report).toMatchObject({label:'Available',estimated:false,sompi:'447000000',numeric:447000000});
    expect(report.details).toEqual([{label:'Confirmed',amount:'5'},{label:'Pending',amount:'0.00000001'},
      {label:'Reserved',amount:'0.53'},{label:'Unconfirmed',amount:'0.00001'}]);
    expect(walletBalanceReport({available:0,confirmed:500000000}).numeric).toBe(0);
    expect(walletBalanceReport({confirmed:'500000000'}).label).toBe('Confirmed');
    expect(walletBalanceReport({balance:'500000000'},true).label).toBe('On-chain balance');
  });
  it('does not convert a missing, estimated, stale or unsafe reading into a spendable number', () => {
    for (const data of [{}, {available:-1}, {confirmed:NaN}, {total:0}, {confirmed:100,stale:true},
      {confirmed:100,unavailable:true}, {available:100,error:'stale'}, {available:Number.MAX_SAFE_INTEGER+1}]) {
      expect(walletBalanceReport(data)).toBeNull();
    }
    expect(walletBalanceReport({pending:12,reserved:'unknown'})).toMatchObject({numeric:null,sompi:null,
      details:[{label:'Pending',amount:'0.00000012'},{label:'Reserved',amount:null}]});
    expect(walletBalanceReport({available:42,estimated:true})).toMatchObject({estimated:true,numeric:null});
    expect(walletBalanceReport({balance:'9007199254740993'},true)).toMatchObject({sompi:'9007199254740993',numeric:null});
  });
});

describe('account differences', () => {
  it('keeps spendable funds separate from a different total without guessing why', () => {
    const report = walletBalanceReport({ available:0, confirmed:1, total:'18446744073709551615' });
    expect(report.numeric).toBe(0);
    expect(report.details).toEqual([
      {label:'Confirmed',amount:'0.00000001'}, {label:'Total',amount:'184467440737.09551615'},
    ]);
    expect(walletBalanceReport({confirmed:'447100000',total:447100000}).details).toEqual([]);
  });
  it('omits empty activity and keeps unknown reservations explicit', () => {
    expect(walletBalanceReport({available:8,pending:0,reserved:'0',unconfirmed:0}).details).toEqual([]);
    expect(walletBalanceReport({confirmed:8,pending:0,reserved:null}).details)
      .toEqual([{label:'Reserved',amount:null}]);
    expect(walletBalanceReport({balance:8,available:4,pending:1},true).details).toEqual([]);
  });
});
