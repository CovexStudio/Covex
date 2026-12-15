import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@kasflow/wallet-connector/react', () => ({}));
vi.mock('@onekeyfe/kaspa-wasm', () => ({ default: () => {}, initSync: () => {} }));
vi.mock('@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin?url', () => ({ default: '' }));

const { walletsForDevice } = await import('../WalletContext.jsx');

function phoneWith(globals = {}) {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Android 15; Mobile)', maxTouchPoints: 5 });
  vi.stubGlobal('window', {
    addEventListener() {},
    removeEventListener() {},
    ...globals,
  });
}

const injected = {
  requestAccounts: async () => ['kaspa:q'.padEnd(67, 'q')],
  sendKaspa: async () => 'txid',
};

afterEach(() => vi.unstubAllGlobals());

describe('mobile extension wallet roster', () => {
  it('hides paused extensions from the picker even when injected', () => {
    phoneWith({ kasware: injected, kaspa: injected });
    const ids = walletsForDevice().map((w) => w.id);
    expect(ids[0]).toBe('CovexWeb');
    expect(ids).not.toContain('KasWare');
    expect(ids).not.toContain('Kastle');
    expect(ids).not.toContain('Kaspire');
    expect(ids).not.toContain('InApp');
  });

  it('keeps the Covex extension distinct from its hosted wallet when injected on a phone', () => {
    phoneWith({ covex: injected });
    const ids = walletsForDevice().map((w) => w.id);
    expect(ids[0]).toBe('CovexWeb');
    expect(ids).toContain('Covex');
    expect(ids).not.toContain('InApp');
  });

  it('offers Covex Wallet on a phone and keeps paused extensions off the picker', () => {
    phoneWith();
    const list = walletsForDevice();
    const ids = list.map((w) => w.id);
    expect(ids[0]).toBe('CovexWeb');
    expect(ids).not.toContain('KasWare');
    expect(ids).not.toContain('Kastle');
    expect(ids).not.toContain('Kaspire');
    expect(ids).not.toContain('KaspireMobile');
    expect(ids).not.toContain('Covex');
    expect(ids).not.toContain('InApp');
  });

  it('does not invent a generic Your Kaspa wallet from an unknown provider', () => {
    phoneWith({ kaspa: injected });
    const ids = walletsForDevice().map((w) => w.id);
    expect(ids[0]).toBe('CovexWeb');
    expect(ids).not.toContain('InApp');
    expect(ids).toEqual(['CovexWeb']);
  });
});
