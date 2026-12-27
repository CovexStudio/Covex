import { describe, it, expect, vi } from 'vitest';
import { covexPayLabel, payBeneficiary, payWithCovexWallet, WINDOW_BLOCKED } from '../tierPayFlow.js';

// one tap Covex Wallet payment. The order of the steps matters for money and for the
// browser, so each branch is driven with recorded callbacks.
const ME = 'kaspa:qyp4ayk5gk6xay2eh7k9kxkzf6c8rflc3wwlkqcg5y6q8nl3s8nhqgszfsmssz';
const FRIEND = 'kaspa:qqkqkzjvr7zwxxmjxjkmxxdwju9kjs6e9u82uh59z07vgaks6gg62v8707g73';
const intentFor = (beneficiary) => ({ ok: true, intent_id: 'i1', tier: 'PRO', beneficiary, price_kas: '100', amount_kas: '100.0012', required_confirmations: 6 });

function harness({ connected = null, joined = { success: true, address: ME }, gate = { ok: true }, sendResult = { txid: 'ab'.repeat(32) } } = {}) {
  const log = [];
  const deps = {
    covexAddress: connected,
    connect: vi.fn(() => { log.push('connect'); return Promise.resolve(joined); }),
    prepareWindow: vi.fn(() => { log.push('window'); return gate; }),
    ensureIntent: vi.fn(async (b) => { log.push(`intent:${b}`); return intentFor(b); }),
    send: vi.fn(async (p) => { log.push(`send:${p.priceKas}:${p.note}`); return sendResult; }),
    onStage: (s) => log.push(`stage:${s}`),
  };
  return { log, deps };
}

describe('labels', () => {
  it('reads Pay <price> KAS with Covex Wallet when connected and Connect Covex Wallet to pay when not', () => {
    expect(covexPayLabel({ covexConnected: true, priceKas: '100' })).toBe('Pay 100 KAS with Covex Wallet');
    expect(covexPayLabel({ covexConnected: false, priceKas: '100' })).toBe('Connect Covex Wallet to pay');
  });
  it('uses the typed address, else the wallet address', () => {
    expect(payBeneficiary(` ${FRIEND} `, ME)).toEqual({ ok: true, value: FRIEND });
    expect(payBeneficiary('', ME)).toEqual({ ok: true, value: ME });
    expect(payBeneficiary('', null).ok).toBe(false);
    expect(payBeneficiary('kaspa:abc', ME).ok).toBe(false);
  });
});

describe('connected: one tap to the approval', () => {
  it('raises the window inside the click, then fetches the intent, then sends the plain price with the note', async () => {
    const { log, deps } = harness({ connected: ME });
    const p = payWithCovexWallet({ typed: ME, ...deps });
    // Synchronous part of the click: the window was raised before the promise yielded.
    expect(log[0]).toBe('window');
    expect(deps.connect).not.toHaveBeenCalled();
    const r = await p;
    expect(log).toEqual(['window', 'stage:preparing', `intent:${ME}`, 'stage:approving', `send:100:covex:tier:v1:PRO:${ME}`]);
    expect(r.txid).toBe('ab'.repeat(32));
    expect(r.intent.beneficiary).toBe(ME);
  });

  it('a typed different address is what the note carries', async () => {
    const { log, deps } = harness({ connected: ME });
    const r = await payWithCovexWallet({ typed: FRIEND.toUpperCase(), ...deps });
    expect(log).toContain(`send:100:covex:tier:v1:PRO:${FRIEND}`);
    expect(r.intent.beneficiary).toBe(FRIEND);
  });

  it('stops on a blocked window and never sends', async () => {
    const { deps } = harness({ connected: ME, gate: { ok: false, error: 'blocked words' } });
    const r = await payWithCovexWallet({ typed: ME, ...deps });
    expect(r).toMatchObject({ error: 'blocked words', stage: 'window' });
    expect(deps.send).not.toHaveBeenCalled();
    const { deps: d2 } = harness({ connected: ME, gate: false });
    expect((await payWithCovexWallet({ typed: ME, ...d2 })).error).toBe(WINDOW_BLOCKED);
  });

  it('a bad typed address stops before any window opens', async () => {
    const { log, deps } = harness({ connected: ME });
    const r = await payWithCovexWallet({ typed: 'kaspa:abc', ...deps });
    expect(r.stage).toBe('address');
    expect(log).toEqual([]);
  });
});

describe('not connected: connect, then straight to the approval', () => {
  it('starts the connect inside the click, then pays with no further click', async () => {
    const { log, deps } = harness({ connected: null });
    const p = payWithCovexWallet({ typed: '', ...deps });
    expect(log.slice(0, 2)).toEqual(['stage:connecting', 'connect']);
    expect(deps.prepareWindow).not.toHaveBeenCalled();
    const r = await p;
    expect(log.slice(2)).toEqual(['stage:preparing', `intent:${ME}`, 'stage:approving', `send:100:covex:tier:v1:PRO:${ME}`]);
    expect(r).toMatchObject({ txid: 'ab'.repeat(32), connectedAs: ME, stage: 'sent' });
  });

  it('an empty field becomes the connected address; a typed one wins', async () => {
    const { log, deps } = harness({ connected: null });
    await payWithCovexWallet({ typed: FRIEND, ...deps });
    expect(log).toContain(`intent:${FRIEND}`);
    expect(log).toContain(`send:100:covex:tier:v1:PRO:${FRIEND}`);
  });

  it('a refused or failed connect sends nothing', async () => {
    const { deps } = harness({ connected: null, joined: { success: false, error: 'User rejected' } });
    const r = await payWithCovexWallet({ typed: '', ...deps });
    expect(r).toMatchObject({ error: 'User rejected', stage: 'connect' });
    expect(deps.ensureIntent).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
  });
});

describe('failures after connect', () => {
  it('surfaces the intent error and sends nothing', async () => {
    const { deps } = harness({ connected: ME });
    deps.ensureIntent = vi.fn(async () => { throw new Error('Too many tries in a short time.'); });
    const r = await payWithCovexWallet({ typed: '', ...deps });
    expect(r).toMatchObject({ error: 'Too many tries in a short time.', stage: 'intent' });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it('surfaces a wallet refusal as a send error', async () => {
    const { deps } = harness({ connected: ME, sendResult: { error: 'Payment failed: User rejected' } });
    const r = await payWithCovexWallet({ typed: '', ...deps });
    expect(r).toMatchObject({ error: 'Payment failed: User rejected', stage: 'send' });
  });
});

describe('payment price integrity', () => {
  it.each([
    { price_kas: '1e2' },
    { price_kas: '100.000000001' },
    { price_kas: '100', price_sompi_exact: '10000000001' },
    { price_kas: '100', amount_sompi: 10000120001 },
    { price_kas: '100', amount_kas: '100.1' },
    { price_kas: '100', beneficiary: FRIEND },
  ])('stops before approval on a malformed or changed intent %j', async patch => {
    const { deps, log } = harness({ connected: ME });
    deps.ensureIntent.mockResolvedValue({ ...intentFor(ME), ...patch });
    const result = await payWithCovexWallet({ typed: ME, ...deps });
    expect(result).toMatchObject({ stage: 'intent', error: expect.any(String) });
    expect(log).not.toContain('stage:approving');
    expect(deps.send).not.toHaveBeenCalled();
  });
});

it('does not replace reviewed amounts from a later status response', async () => {
  const { readTierIntent } = await import('../tierIntent.js');
  const { MAINNET_TREASURY_ADDRESS } = await import('../../config/treasury.js');
  const previous = { ...intentFor(ME), treasury_address: MAINNET_TREASURY_ADDRESS,
    network: 'mainnet', permanent: true, as_of: 100 };
  const fetchStatus = patch => async () => ({ ok: true, json: async () => ({ ...previous,
    status: 'seen', confirmations: 2, tx_id:'ab'.repeat(32), payer: FRIEND, seen_at: 100, ...patch }) });
  await expect(readTierIntent('i1', fetchStatus({}), 0, previous)).resolves.toMatchObject({ status: 'seen' });
  for (const patch of [{ price_kas: '99.99999999' }, { amount_kas: '100.00120001' }, { treasury_address: 'other' }]) {
    await expect(readTierIntent('i1', fetchStatus(patch), 0, previous)).rejects.toThrow(/changed/);
  }
});
