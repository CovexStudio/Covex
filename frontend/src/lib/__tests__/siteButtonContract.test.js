import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { pageButtonOpensWallet, resolvePageButton } from '../siteButtonContract.js';

const page = readFileSync(new URL('../../pages/CovenantInteractive.jsx', import.meta.url), 'utf8');

describe('site button contract', () => {
  it('turns YES/NO outcome clicks into the spend branches the script records', () => {
    expect(resolvePageButton({ kind: 'binary_oracle_select', action: 'outcome', outcome: 'yes' })).toBe('outcome_a');
    expect(resolvePageButton({ kind: 'binary_oracle_select', action: 'interact', outcome: 'no' })).toBe('outcome_b');
    expect(resolvePageButton({ kind: 'deadman', action: 'owner' })).toBe('owner');
    expect(resolvePageButton({ kind: 'singlesig', action: 'interact' })).toBe('interact');
  });

  it('opens your wallet for every spend and deposit action', () => {
    expect(pageButtonOpensWallet('owner')).toBe(true);
    expect(pageButtonOpensWallet('heir')).toBe(true);
    expect(pageButtonOpensWallet('outcome_a')).toBe(true);
    expect(pageButtonOpensWallet('deposit')).toBe(true);
    expect(pageButtonOpensWallet('interact')).toBe(false);
  });

  it('uses the same click to open your wallet on the covenant page', () => {
    expect(page).toContain('resolvePageButton');
    expect(page).toContain('fromPageClick');
    expect(page).toContain("connect('CovexWeb')");
    expect(page).toContain('Connect Covex Wallet, then press the same button.');
    expect(page).toContain('puckHasSpendControls');
    expect(page).toContain('hideHostSpendBar');
    expect(page).toContain('Press Sign on this page. That click opens your wallet.');
  });
});
