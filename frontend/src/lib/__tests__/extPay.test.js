import { describe, it, expect, vi } from 'vitest';
import { installedExtWallets, payFromExtension, kasToSompiExact } from '../extPay.js';

const TO = 'kaspa:qz23cx0cls6mh05gj4e342pyvv0enq2gjm2qlu7q26yhgfp6u48lvydd0000';
const kasware = (o = {}) => ({ requestAccounts: vi.fn(async () => [TO]), getNetwork: vi.fn(async () => 'kaspa_mainnet'), getBalance: vi.fn(async () => ({ total: '900000000000' })), sendKaspa: vi.fn(async () => JSON.stringify({ id: 'ab'.repeat(32) })), ...o });

describe('extension payments (t61u)', () => {
  it('lists only installed wallets', () => {
    expect(installedExtWallets({}).map((w) => w.id)).toEqual([]);
    expect(installedExtWallets({ kasware: kasware(), okxwallet: { kaspa: kasware() } }).map((w) => w.id)).toEqual(['KasWare', 'OKX']);
  });
  it('converts the exact tagged amount', () => {
    expect(kasToSompiExact('50.00012345')).toBe(5000012345n);
    expect(() => kasToSompiExact('1e3')).toThrow();
  });
  it('KasWare sends the exact sompi to the exact address and returns the txid', async () => {
    const p = kasware();
    const r = await payFromExtension({ walletId: 'KasWare', to: TO, amountKas: '50.00012345', win: { kasware: p } });
    expect(p.sendKaspa).toHaveBeenCalledWith(TO, 5000012345);
    expect(r.txid).toBe('ab'.repeat(32));
  });
  it('Kastle returns a txid string', async () => {
    const p = { connect: vi.fn(async () => true), getAccount: vi.fn(async () => ({ address: TO })), getNetwork: vi.fn(async () => 'mainnet'), getBalance: vi.fn(async () => ({ balance: '900000000000' })), sendKaspa: vi.fn(async () => 'cd'.repeat(32)) };
    const r = await payFromExtension({ walletId: 'Kastle', to: TO, amountKas: '25.5', win: { kastle: p } });
    expect(p.sendKaspa).toHaveBeenCalledWith(TO, 2550000000);
    expect(r.txid).toBe('cd'.repeat(32));
  });
  it('stops on the wrong network, a short balance, and a rejection', async () => {
    let r = await payFromExtension({ walletId: 'KasWare', to: TO, amountKas: '1', win: { kasware: kasware({ getNetwork: async () => 'kaspa_testnet_10' }) } });
    expect(r.stage).toBe('network');
    r = await payFromExtension({ walletId: 'KasWare', to: TO, amountKas: '1', win: { kasware: kasware({ getBalance: async () => ({ total: '1000' }) }) } });
    expect(r.stage).toBe('balance');
    r = await payFromExtension({ walletId: 'KasWare', to: TO, amountKas: '1', win: { kasware: kasware({ sendKaspa: async () => { throw Object.assign(new Error('User rejected'), { code: 4001 }); } }) } });
    expect(r.cancelled).toBe(true);
    r = await payFromExtension({ walletId: 'KasWare', to: TO, amountKas: '1', win: {} });
    expect(r.stage).toBe('detect');
  });
});

it('rechecks the active review after the asynchronous wallet checks', async () => {
  let open = true;
  const wallet = kasware({ getBalance: async () => { open = false; return { total:'900000000000' }; } });
  const result = await payFromExtension({walletId:'KasWare',to:TO,amountKas:'50.00012345',
    win:{kasware:wallet},canApprove:()=>open});
  expect(wallet.sendKaspa).not.toHaveBeenCalled();
  expect(result).toMatchObject({stage:'review',error:expect.any(String)});
});
