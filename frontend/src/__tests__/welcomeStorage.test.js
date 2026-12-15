import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@kasflow/wallet-connector/react', () => ({}));

describe('network read when storage is unavailable', () => {
  beforeEach(() => {
    vi.resetModules();
    globalThis.window = {};
  });

  it('returns mainnet when localStorage throws', async () => {
    globalThis.localStorage = {
      getItem() { throw new Error('blocked'); },
      setItem() { throw new Error('blocked'); },
    };
    const { getCurrentNetwork, DEFAULT_NETWORK } = await import('../components/WalletContext.jsx');
    expect(getCurrentNetwork()).toBe(DEFAULT_NETWORK);
  });

  it('returns a stored mainnet choice when storage works', async () => {
    const jar = new Map([['kaspaNetwork', 'mainnet']]);
    globalThis.localStorage = {
      getItem(key) { return jar.get(key) ?? null; },
      setItem(key, value) { jar.set(key, String(value)); },
    };
    const { getCurrentNetwork } = await import('../components/WalletContext.jsx');
    expect(getCurrentNetwork()).toBe('mainnet');
  });
});
