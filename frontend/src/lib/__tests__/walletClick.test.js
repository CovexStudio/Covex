import { describe, expect, it, vi } from 'vitest';
import { payerFromClick } from '../walletClick.js';

describe('payerFromClick', () => {
  it('returns the connected address without a second click', async () => {
    const prepareWalletWindow = vi.fn(() => true);
    const signalWalletBusy = vi.fn();
    const connect = vi.fn();
    await expect(payerFromClick({
      address: 'kaspa:qconnected',
      canSignCovenant: true,
      prepareWalletWindow,
      signalWalletBusy,
      connect,
    })).resolves.toBe('kaspa:qconnected');
    expect(connect).not.toHaveBeenCalled();
    expect(prepareWalletWindow).toHaveBeenCalledTimes(1);
    expect(signalWalletBusy).toHaveBeenCalledTimes(1);
  });

  it('uses the address connect() returns in the same click', async () => {
    const connect = vi.fn(async () => ({ success: true, address: 'kaspa:qfresh' }));
    await expect(payerFromClick({
      address: '',
      canSignCovenant: false,
      prepareWalletWindow: () => true,
      connect,
      action: 'buy a ticket',
    })).resolves.toBe('kaspa:qfresh');
    expect(connect).toHaveBeenCalledWith('CovexWeb');
  });

  it('surfaces a declined or blocked connect', async () => {
    await expect(payerFromClick({
      address: '',
      prepareWalletWindow: () => true,
      connect: async () => ({ success: false, error: 'You declined.' }),
    })).rejects.toThrow('You declined.');
    await expect(payerFromClick({
      address: '',
      prepareWalletWindow: () => false,
      connect: async () => ({ success: true, address: 'kaspa:q' }),
    })).rejects.toThrow(/Allow pop-ups/);
  });

  it('clears the waiting overlay when connect is declined', async () => {
    const clearWalletBusy = vi.fn();
    const signalWalletBusy = vi.fn();
    await expect(payerFromClick({
      address: '',
      prepareWalletWindow: () => true,
      signalWalletBusy,
      clearWalletBusy,
      connect: async () => ({ success: false, error: 'You declined.' }),
    })).rejects.toThrow('You declined.');
    expect(signalWalletBusy).toHaveBeenCalledTimes(1);
    expect(clearWalletBusy).toHaveBeenCalledTimes(1);
  });
});
