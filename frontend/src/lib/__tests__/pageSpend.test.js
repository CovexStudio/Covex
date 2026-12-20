import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { describeMissingP2shUtxo, pageSpendClosedReason, pickSpendOutpoint } from '../pageSpend.js';

const page = readFileSync(new URL('../../pages/CovenantInteractive.jsx', import.meta.url), 'utf8');
const sheet = readFileSync(new URL('../../components/SiteSpendSheet.jsx', import.meta.url), 'utf8');

describe('on-page spend rails', () => {
  it('keeps locally signable spends on the covenant URL', () => {
    expect(page).toContain('isLocallySignableRedeem(covenant?.redeem_kind) && covenant?.redeem_script_hex');
    expect(page).toContain('pageSpendClosedReason(tool.id)');
    expect(page).toContain('routeCovenantIntent(intent.action, null, intent.outcome, { fromPageClick: true })');
    expect(page).toContain('id="on-page-spend"');
    expect(sheet).toContain('className="site-spend-sheet mx-auto w-full max-w-xl mb-28"');
    expect(sheet).not.toContain('fixed inset-0');
    expect(sheet).not.toContain('WalletButton');
  });

  it('names closed settlement and output-binding paths', () => {
    expect(pageSpendClosedReason('pari_settle')).toContain('will not broadcast a market settlement');
    expect(pageSpendClosedReason('bound_pay')).toBe('');
    expect(pageSpendClosedReason('escrow_a')).toBe('');
    expect(pageSpendClosedReason('claim_after_age')).toBe('');
  });

  it('explains a missing P2SH coin from the live UTXO set', () => {
    expect(describeMissingP2shUtxo([], 'aa'.repeat(32), 0)).toContain('does not list a coin');
    expect(describeMissingP2shUtxo([{ txid: 'aa'.repeat(32), index: 0 }], 'aa'.repeat(32), 0)).toContain('has the coin');
    expect(describeMissingP2shUtxo([{ txid: 'bb'.repeat(32), index: 1 }], 'aa'.repeat(32), 0)).toContain('not the output this page recorded');
  });

  it('spends the recorded outpoint when it is still live, never another coin without a choice', () => {
    const origin = 'aa'.repeat(32);
    const hop = 'bb'.repeat(32);
    expect(pickSpendOutpoint([{ txid: origin, index: 0, amountSompi: '100' }], origin, 0)).toEqual({
      txid: origin, index: 0, exact: true,
    });
    expect(pickSpendOutpoint([
      { txid: hop, index: 1, amountSompi: '300' },
      { txid: hop, index: 0, amountSompi: '100' },
    ], origin, 0)).toBeNull();
    for (const index of [1, null, false, undefined, '0.1']) {
      expect(pickSpendOutpoint([{ txid: origin, index }], origin, 0)).toBeNull();
    }
    const coin = { txid: origin, index: 1 };
    expect(pickSpendOutpoint([coin], origin + ':1', 0)).toBeNull();
    expect(pickSpendOutpoint([coin, coin], origin, 1)).toBeNull();
    expect(pickSpendOutpoint([{ ...coin, reorged: true }], origin, 1)).toBeNull();
    expect(pickSpendOutpoint([], origin, 0)).toBeNull();
  });

  it('keeps a secret-needed spend on the page until Sign, then opens Covex Wallet', () => {
    const start = page.indexOf('const openOnPageSpend =');
    const end = page.indexOf('useEffect(() => {\n    if (loading) return undefined;', start);
    const open = page.slice(start, end);
    expect(open.indexOf('spendNeedsPreimage')).toBeGreaterThan(-1);
    expect(open.indexOf('spendNeedsPreimage')).toBeLessThan(open.indexOf('prepareWalletWindow()'));
    expect(open).toContain('Enter the secret, then press Review in your wallet.');
    expect(sheet.indexOf('Review in your wallet')).toBeGreaterThan(-1);
    expect(sheet).toContain('Connect and sign');
    expect(sheet.indexOf('{busy ? \'Approve in your wallet\' : (canSign ? \'Review in your wallet\' : \'Connect and sign\')}')).toBeLessThan(sheet.indexOf('placeholder="default: this wallet"'));
    expect(page).toContain('submitSpendFromSheet');
    expect(page).toContain('pickSpendOutpoint');
    expect(page).toContain('outpoint_index');
    expect(page).toContain('onAct={(tool) => openSpend(tool)}');
  });
});
