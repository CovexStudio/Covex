import { afterEach, describe, expect, it, vi } from 'vitest';
import { markP2shInputs, walletSignEntries } from './p2shSignInputs.js';
import { attemptProviderConnect, normalizeNetworkId } from './walletProviderCore.js';
import { boundedPayment, requestPlanSignature, reviewedSigner, withWalletApproval } from './signingRequest.js';
import { sendWithProvider } from './walletSendAdapters.js';
import { previewSignPskt } from '../wallet/ext/signPskt.js';

const lock = '0000aa20' + '99'.repeat(32) + '87';
const fee = '000020' + '88'.repeat(32) + 'ac';
const transaction = {
  version: 1,
  inputs: [lock, fee].map((scriptPublicKey, index) => ({
    transactionId: 'aa'.repeat(32), index, computeBudget: 10, sequence: '0',
    utxo: { amount: '100000000', scriptPublicKey },
  })),
  outputs: [{ value: '198000000', scriptPublicKey: fee }],
};
const tx = JSON.stringify({ transaction });
const selected = [
  { index: 0, scheme: 'ecdsa', sighashType: 0x84, p2sh: true },
  { index: 1, sighashType: 0x81 },
];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('reviewing the exact signing request', () => {
  it('passes through the selected commitment and scheme for mixed covenant and fee inputs', async () => {
    const signInputs = walletSignEntries(selected);
    expect(signInputs).toEqual(selected);
    const wallet = { isCovex: true, signPskt: previewSignPskt };
    const preview = await requestPlanSignature(wallet, tx, signInputs, null, () => true);
    expect(preview.digests).toMatchObject([
      { index: 0, scheme: 'ecdsa', sighashType: 0x84 },
      { index: 1, scheme: 'schnorr', sighashType: 0x81 },
    ]);
  });

  it('lets the wallet refuse an unsafe fee signature instead of silently substituting ALL', async () => {
    const inputs = walletSignEntries([{ index: 1, sighashType: 2 }]);
    const wallet = { isCovex: true, signPskt: previewSignPskt };
    await expect(requestPlanSignature(wallet, tx, inputs, null, () => true)).rejects.toThrow(/without its outputs/);
  });

  it.each(['transaction', 'tx'])('recognizes script-hash coins in a %s envelope', field => {
    expect(markP2shInputs({ [field]: transaction }, [{ index: 0 }, { index: 1 }]))
      .toEqual([{ index: 0, p2sh: true }, { index: 1 }]);
  });

  it('isolates request inputs and review text from edits during a network check', async () => {
    const entries = selected.map(e => ({ ...e }));
    const options = { covexReview: { args: [{ value: 'original' }] } };
    const wallet = { isCovex: true, signPskt: request => request.options };
    const pending = requestPlanSignature(wallet, tx, entries, options, () => true);
    options.covexReview.args[0].value = 'edited';
    entries[0].sighashType = 1;
    const request = await pending;
    expect(request.signInputs).toEqual(selected);
    expect(request.covexReview.args[0].value).toBe('original');
    request.signInputs[0].index = 1;
    expect(entries[0].index).toBe(0);
  });

  it('matches network aliases exactly, without guessing mainnet from a substring', () => {
    for (const id of ['Mainnet', 'mainnet-1', 'kaspa_mainnet']) expect(normalizeNetworkId(id)).toBe('mainnet');
    for (const id of ['not-mainnet', 'mainnet-10', 'testnet-main', 'unknown mainnet']) {
      expect(normalizeNetworkId(id)).not.toBe('mainnet');
    }
  });
});

describe('interrupted wallet handoff', () => {
  it.each(['signTx', 'signPskt'])('does not open a late %s prompt after preparation outlives cancellation', async method => {
    const controller = new AbortController();
    const provider = { [method]: vi.fn() };
    let resume;
    const pending = withWalletApproval({ current: null }, (_signal, check) => {
      const signer = reviewedSigner(provider, check);
      return new Promise(resolve => { resume = () => resolve(signer[method]()); });
    }, { signal: controller.signal });
    controller.abort(new Error('Cancelled'));
    await expect(pending).rejects.toThrow('Cancelled');
    expect(resume).toThrow('Cancelled');
    expect(provider[method]).not.toHaveBeenCalled();
  });

  it('does not cancel a hosted review for an attempt that never started', async () => {
    const control = new AbortController();
    control.abort();
    const cancel = vi.fn();
    const work = vi.fn();
    await expect(withWalletApproval({ current: null }, work, { cancel, signal: control.signal })).rejects.toThrow();
    expect(cancel).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
  });

  it('stops a handoff after a silent URL change while checking the network', async () => {
    const host = Object.assign(new EventTarget(), { location: { href: '/contract?id=1#action' } });
    vi.stubGlobal('window', host);
    const wallet = { isCovex: true, signPskt: vi.fn() };
    const active = { current: null };
    const pending = withWalletApproval(active, (signal, check) =>
      requestPlanSignature(wallet, tx, selected, null, () => true, signal, check));
    host.location.href = '/contract?id=2#action';
    await expect(pending).rejects.toThrow(/Page changed/);
    expect(wallet.signPskt).not.toHaveBeenCalled();
    expect(active.current).toBeNull();
  });

  it('reports uncertainty when the session is lost after handoff and never repeats a payment', async () => {
    const host = Object.assign(new EventTarget(), { location: { href: '/pay' } });
    vi.stubGlobal('window', host);
    const active = { current: null };
    const post = vi.fn(() => new Promise(() => {}));
    const result = boundedPayment(active, () => true, post);
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    host.location.href += '#elsewhere';
    host.dispatchEvent(new Event('hashchange'));
    await expect(result).rejects.toMatchObject({ outcomeUnknown: true });
    expect(post).toHaveBeenCalledOnce();
    expect(active.current).toBeNull();
  });
});

describe('extension cancellation at adapter boundaries', () => {
  function review() {
    const { promise, resolve } = Promise.withResolvers();
    const cancelCovexReview = vi.fn();
    Object.defineProperty(promise, 'cancelCovexReview', { value: cancelCovexReview });
    return { start: vi.fn(() => promise), resolve, cancelCovexReview };
  }

  it.each(['abort', 'timeout'])('withdraws an unfinished connection on %s and isolates a fresh review', async mode => {
    vi.useFakeTimers();
    const prior = review();
    const signal = new AbortController();
    const pending = attemptProviderConnect({ requestAccounts: prior.start }, 'Extension', {
      signal: signal.signal, timeoutMs: 200,
    });
    if (mode === 'abort') signal.abort();
    else await vi.advanceTimersByTimeAsync(200);
    expect((await pending).success).toBe(false);
    expect(prior.cancelCovexReview).toHaveBeenCalledOnce();
    const next = review();
    const retry = attemptProviderConnect({ requestAccounts: next.start }, 'Extension');
    prior.resolve(['stale']);
    next.resolve(['current']);
    await expect(retry).resolves.toEqual({ success: true, address: 'current' });
    expect(next.cancelCovexReview).not.toHaveBeenCalled();
  });

  it.each(['isCovex', 'isCovexHosted'])('requires a receipt from %s before reporting payment success', async flag => {
    const wallet = {
      [flag]: true,
      sendKaspa: vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce('aa'.repeat(32)),
      sendTransaction: vi.fn(),
    };
    await expect(sendWithProvider(wallet, 'Covex', 'fixture only', 100n)).rejects.toMatchObject({ outcomeUnknown: true });
    expect(wallet.sendKaspa).toHaveBeenCalledOnce();
    expect(wallet.sendTransaction).not.toHaveBeenCalled();
    await expect(sendWithProvider(wallet, 'Covex', 'fixture only', 100n)).resolves.toEqual({
      sent: true, txid: 'aa'.repeat(32),
    });
  });

  it.each(['plan', 'legacy'])('withdraws a %s PSKT review with no signal or cancellation handle serialized', async mode => {
    const current = review();
    const wallet = { isCovex: true, signPskt: current.start };
    const control = new AbortController();
    const active = { current: null };
    const result = withWalletApproval(active, (signal, check) => mode === 'plan'
      ? requestPlanSignature(wallet, tx, selected, null, () => true, signal, check)
      : reviewedSigner(wallet, check, signal).signPskt({ txJsonString: tx, options: { signInputs: selected } }),
    { signal: control.signal });
    await vi.waitFor(() => expect(current.start).toHaveBeenCalledOnce());
    expect(current.start.mock.calls[0]).toEqual([{ txJsonString: tx, options: { signInputs: selected } }]);
    control.abort(new Error('Withdrawn'));
    current.resolve('stale');
    await expect(result).rejects.toThrow('Withdrawn');
    expect(current.cancelCovexReview).toHaveBeenCalledOnce();
    expect(active.current).toBeNull();
  });
});
