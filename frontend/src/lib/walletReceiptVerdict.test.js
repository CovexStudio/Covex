import { describe, it, expect, vi } from 'vitest';
import { normalizeNetworkId, peekProviderAccounts, requestProviderAccounts, requireProviderIdentity } from './walletProviderCore.js';
import { sendWithProvider } from './walletSendAdapters.js';
import { encodeKaspaAddress } from './multiparty/kaspaAddress.js';

const receiver = encodeKaspaAddress(new Uint8Array(32).fill(1));
const payer = encodeKaspaAddress(new Uint8Array(32).fill(2));
const amount = 202000000n;
const txid = 'ab'.repeat(32);
const other = 'cd'.repeat(32);

describe.each(['Covex', 'CovexWeb'])('%s receipt contract', walletId => {
  const request = (reply, note = '') => {
    const wallet = {
      isCovex: true, isCovexHosted: walletId === 'CovexWeb',
      sendKaspa: vi.fn(async () => reply),
      sendKaspaWithNote: vi.fn(async () => reply),
      sendTransaction: vi.fn(), request: vi.fn(),
    };
    return { wallet, result: sendWithProvider(wallet, walletId, receiver, amount, { note, payer }) };
  };
  it('accepts one exact transaction id for a plain payment or a payment note', async () => {
    for (const note of ['', 'placement']) {
      const { result } = request(txid, note);
      await expect(result).resolves.toEqual({ sent: true, txid });
    }
  });
  it.each([
    { txid, ok: false }, { txid, outcomeUnknown: true }, { txid, network: 'testnet' },
    { txid, toAddress: payer }, { txid, payer: receiver }, { txid, sompi: '202000001' },
    { txid, success: false }, { txid, transactionId: other }, { txid, error: 'refused' },
    { txid }, [{txid}, {txid:other}], JSON.stringify({ txid }), txid + ' ',
  ].map(reply => [reply]))('does not convert an ambiguous reply to payment authority %j', async reply => {
    for (const note of ['', 'placement']) {
      const { wallet, result } = request(reply, note);
      await expect(result).rejects.toMatchObject({ outcomeUnknown: true });
      expect(wallet.sendKaspa).toHaveBeenCalledTimes(note ? 0 : 1);
      expect(wallet.sendKaspaWithNote).toHaveBeenCalledTimes(note ? 1 : 0);
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
      expect(wallet.request).not.toHaveBeenCalled();
    }
  });
  it('retains the selected provider contract through a delayed response', async () => {
    const wallet = { isCovex: true, sendKaspa: async () => { wallet.isCovex = false; return null; } };
    await expect(sendWithProvider(wallet, walletId, receiver, amount)).rejects.toMatchObject({ outcomeUnknown: true });
    wallet.isCovex = true;
    await expect(sendWithProvider(wallet, 'InApp', receiver, amount)).rejects.toMatchObject({ outcomeUnknown: true });
  });
});

describe('compatibility receipts', () => {
  const pay = reply => sendWithProvider({sendKaspa: async () => reply}, 'KasWare', receiver, amount, {payer});
  it.each([
    { txid, ok: false }, { txid, accepted: false }, { txid, outcomeUnknown: true },
    false, { txid, status:'failed' }, { txid, status:'unknown' }, { txid, cancelled:true },
    { txid, data:{success:false} }, { txid, status:'rejected' }, { txid, status:'cancelled' },
    { txid, networkId: 'testnet' }, { txid, toAddress: payer }, { txid, to: payer },
    { txid, recipient: payer }, { txid, payer: receiver }, { txid, fromAddress: receiver },
    { txid, sompi: '202000001' }, { txid, success: false }, { txid, transactionId: other },
    { txid, transaction: { id: other } }, { txid, tx: { error: 'rejected' } },
    '{"ok":false,"ok":true,"txid":"' + txid + '"}',
  ])('rejects explicit payment conflicts even in legacy returns %j', async reply => {
    await expect(pay(reply)).rejects.toMatchObject({ outcomeUnknown: true });
  });
  it('keeps matching serialized transaction and id aliases and never resends on a missing id', async () => {
    const wire = JSON.stringify({id:txid, network:'kaspa_mainnet', payer, recipient:receiver, sompi:String(amount)});
    for (const reply of [wire, {txid,tx:{id:txid}}, {txId:txid}, {transactionId:txid}, {transaction:{id:txid}}]) {
      await expect(pay(reply)).resolves.toEqual({sent:true,txid});
    }
    await expect(pay(undefined)).resolves.toEqual({sent:true,txid:null});
  });
});

describe('network and account replies', () => {
  it.each(['kaspa_mainnet','Mainnet','mainnet-1','mainnet',{network:'mainnet'},{networkId:'mainnet-1'},
    {id:'mainnet'},{network:'mainnet', networkId:'kaspa_mainnet'}])('preserves the mainnet alias %j', value => {
    expect(normalizeNetworkId(value)).toBe('mainnet');
  });
  it.each([
    {network:'mainnet', networkId:'testnet'}, {network:'mainnet', id:'devnet'},
    {networkId:'mainnet', network_id:'testnet'}, {network:'mainnet',ok:false},
    {network:['mainnet']}, {network:'mainnet',success:false}, {network:'mainnet',error:'denied'},
  ])('does not coerce or select a convenient network from %j', value => {
    expect(normalizeNetworkId(value)).toBeNull();
    expect(normalizeNetworkId(['mainnet'])).toBeNull();
  });
  it('checks both discovery and approval of a claimed account on a contradictory network', async () => {
    for (const item of [{address:payer, network:'testnet'}, {address:payer, ok:false}, {address:payer, success:false}]) {
      const provider = {getAccounts: async () => [item], requestAccounts: async () => [item]};
      await expect(peekProviderAccounts(provider)).resolves.toBeNull();
      await expect(requestProviderAccounts(provider)).rejects.toThrow();
    }
    for (const item of [payer,{address:payer},{address:payer,network:'mainnet-1'}]) {
      const provider = {getAccounts: async () => [item], requestAccounts: async () => [item]};
      await expect(peekProviderAccounts(provider)).resolves.toBe(payer);
      await expect(requestProviderAccounts(provider)).resolves.toBe(payer);
    }
  });
});

it('retains the selected transport and its silent account check through page resume', () => {
  const extension = {isCovex:true, getAccounts:async () => [payer]};
  const hosted = {...extension, isCovexHosted:true};
  expect(() => requireProviderIdentity('Covex', extension)).not.toThrow();
  expect(() => requireProviderIdentity('CovexWeb', hosted)).not.toThrow();
  expect(() => requireProviderIdentity('CovexWeb', extension)).toThrow(/changed/);
  expect(() => requireProviderIdentity('Covex', hosted)).toThrow(/changed/);
  expect(() => requireProviderIdentity('Covex', {...extension,isCovex:false})).toThrow(/changed/);
  expect(() => requireProviderIdentity('Covex', {...extension,getAccounts:undefined})).toThrow(/changed/);
});

it.each(['kaspatest', 'kaspadev', 'kaspasim'])('rejects a foreign %s account before wallet review', async prefix => {
  const account = payer.replace('kaspa:', prefix + ':');
  for (const entry of [account, {address:account,network:'mainnet'}]) {
    const wallet = {getAccount: async () => entry};
    await expect(peekProviderAccounts(wallet)).resolves.toBeNull();
    await expect(requestProviderAccounts(wallet)).rejects.toThrow();
  }
});
