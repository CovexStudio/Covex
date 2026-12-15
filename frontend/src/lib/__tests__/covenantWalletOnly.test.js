import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isCovenantWallet, COVENANT_WALLET_ONLY } from '../covenantWalletOnly.js';

const src = (f) => fs.readFileSync(path.resolve(__dirname, '..', '..', f), 'utf8');

describe('claim proofs are Covex Wallet only', () => {
  it('allows Covex Wallet and refuses every other wallet', () => {
    expect(isCovenantWallet('Covex')).toBe(true);
    expect(isCovenantWallet('CovexWeb')).toBe(true);
    for (const w of ['KasWare', 'Kastle', 'OKX', 'Kaspire', 'InApp', null, undefined]) expect(isCovenantWallet(w)).toBe(false);
    expect(COVENANT_WALLET_ONLY).toBe('Covenant steps are signed in Covex Wallet. Tap Connect to open it.');
  });
  it('WalletContext exposes signClaimMessage that refuses other wallets before any provider call', () => {
    const s = src('components/WalletContext.jsx');
    const body = s.slice(s.indexOf('const signClaimMessage = useCallback'), s.indexOf('const signClaimMessage = useCallback') + 500);
    expect(body).toMatch(/!devMode && !isCovenantWallet\(walletId\)\) throw new Error\(COVENANT_WALLET_ONLY\)/);
    expect(s).toMatch(/\n\s+signClaimMessage,\n/);
  });
  it('the Claim page and Build auto claim sign through signClaimMessage', () => {
    expect(src('components/ClaimForm.jsx')).toMatch(/signMessage = walletCtx\.signClaimMessage \|\| walletCtx\.signMessage/);
    expect(src('components/BuildCustomFund.jsx')).toMatch(/signMessage = wallet\.signClaimMessage \|\| wallet\.signMessage/);
  });
});
