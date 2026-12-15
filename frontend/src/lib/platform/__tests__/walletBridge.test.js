import { describe, it, expect } from 'vitest';
import { walletInfo, walletHandlers, walletChange } from '../walletBridge.js';
import { parseRequest } from '../bridge.js';

const ADDR = 'kaspa:qqmpyavsgcl06j7xpawhu2xp4p7j0rwc7y3pvalzfefufshuurwaku55pchnw';

describe('wallet methods for creator sites', () => {
  it('the bridge knows wallet.info and wallet.connect and takes no params', () => {
    expect(parseRequest({ cvx: 1, id: 'a', method: 'wallet.info' }).ok).toBe(true);
    expect(parseRequest({ cvx: 1, id: 'b', method: 'wallet.connect', params: {} }).ok).toBe(true);
  });
  it('reports no wallet without throwing', () => {
    expect(walletInfo({ address: '' })).toMatchObject({ connected: false, address: '', can_sign_covenant: false });
  });
  it('reports the connected wallet by name and keeps the reason when it cannot sign covenants', () => {
    const w = { address: ADDR, network: 'mainnet', activeWalletId: 'kasware', walletMeta: { name: 'KasWare' }, canSignCovenant: false, covenantSignReason: 'Sign in another wallet.' };
    expect(walletInfo(w, () => 'ab'.repeat(32))).toEqual({ connected: true, address: ADDR, xonly: 'ab'.repeat(32), network: 'mainnet', wallet: 'KasWare', can_sign_covenant: false, reason: 'Sign in another wallet.' });
  });
  it('connect returns at once when a wallet is there', async () => {
    let opened = 0;
    const h = walletHandlers({ getWallet: () => ({ address: ADDR }), openWallet: () => { opened += 1; }, xonlyOf: () => '' });
    expect((await h['wallet.connect']()).connected).toBe(true);
    expect(opened).toBe(0);
  });
  it('connect opens the panel and waits until a wallet connects', async () => {
    let opened = 0; let polls = 0;
    const h = walletHandlers({ getWallet: () => ({ address: polls >= 3 ? ADDR : '' }), openWallet: () => { opened += 1; }, xonlyOf: () => '', sleep: async () => { polls += 1; } });
    expect((await h['wallet.connect']()).address).toBe(ADDR);
    expect(opened).toBe(1);
  });
  it('connect gives up after the wait', async () => {
    const h = walletHandlers({ getWallet: () => ({ address: '' }), openWallet: () => {}, xonlyOf: () => '', waitMs: 800, sleep: async () => {} });
    await expect(h['wallet.connect']()).rejects.toThrow('No wallet was connected.');
  });
  it('a change event fires only when address, network or wallet moved', () => {
    expect(walletChange({ address: ADDR }, { address: ADDR })).toBeNull();
    expect(walletChange({ address: '' }, { address: ADDR })?.connected).toBe(true);
    expect(walletChange({ address: ADDR }, { address: '' })?.connected).toBe(false);
  });
});
