import { describe, it, expect, vi } from 'vitest';
import {
  KASPA_SIGHASH,
  KASPACOM_SIGHASH,
  toKaspaComSighash,
  toKaspaComSignInputs,
  isKaspireProvider,
  adaptKaspire,
  KASPIRE_WC_CHAIN,
  KASPIRE_WC_NAMESPACE,
  KASPIRE_WC_METHODS,
  KASPIRE_WC_SIGHASH,
  toKaspireWcSighash,
  toKaspireWcSignInputs,
  kaspaAddressFromCaip10,
  adaptKaspireWalletConnect,
} from '../walletAdapters.js';

// The sighash tests are the reason this file exists. Two wallets number the same
// six signing modes differently and the ranges OVERLAP, so a mistranslation does
// not throw, does not look wrong, and produces a valid signature over the wrong
// commitment. These pin the exact pairing.
describe('sighash translation between the two numberings', () => {
  it('pins the consensus values Kaspa itself uses', () => {
    // Bit flags, and what walletSigner already sends (SIG_HASH_ALL_TYPE = 1).
    expect(KASPA_SIGHASH).toEqual({
      All: 1, None: 2, Single: 4, AllAnyOneCanPay: 129, NoneAnyOneCanPay: 130, SingleAnyOneCanPay: 132,
    });
  });

  it('pins KaspaCom ordinals as published in its wallet-messages enum', () => {
    expect(KASPACOM_SIGHASH).toEqual({
      All: 0, None: 1, Single: 2, AllAnyOneCanPay: 3, NoneAnyOneCanPay: 4, SingleAnyOneCanPay: 5,
    });
  });

  it('translates All to All, NOT to the value that happens to share its number', () => {
    // THE BUG THIS FILE EXISTS TO PREVENT. Covex asks for All, which is 1 in
    // consensus numbering. Passing 1 through unchanged would mean None to
    // KaspaCom: a signature committing to no outputs, reusable to redirect the
    // funds. All must arrive as 0.
    expect(toKaspaComSighash(KASPA_SIGHASH.All)).toBe(KASPACOM_SIGHASH.All);
    expect(toKaspaComSighash(1)).toBe(0);
    expect(toKaspaComSighash(1)).not.toBe(KASPACOM_SIGHASH.None);
  });

  it('translates every mode by name, so the two tables cannot drift apart', () => {
    for (const name of Object.keys(KASPA_SIGHASH)) {
      expect(toKaspaComSighash(KASPA_SIGHASH[name])).toBe(KASPACOM_SIGHASH[name]);
    }
  });

  it('refuses an unknown value instead of defaulting to one', () => {
    // Every default is a real loss: 0 would silently widen a narrower request to
    // All, and passing through is the None-for-All confusion above.
    expect(() => toKaspaComSighash(3)).toThrow(/refusing to translate/i);
    expect(() => toKaspaComSighash(0)).toThrow();
    expect(() => toKaspaComSighash(undefined)).toThrow();
    expect(() => toKaspaComSighash('1')).toThrow();
  });

  it('translates a whole signInputs list, preserving index and order', () => {
    const out = toKaspaComSignInputs([
      { index: 0, sighashType: KASPA_SIGHASH.All },
      { index: 3, sighashType: KASPA_SIGHASH.SingleAnyOneCanPay },
    ]);
    expect(out).toEqual([
      { index: 0, sighashType: 0 },
      { index: 3, sighashType: 5 },
    ]);
  });

  it('leaves an absent sighashType absent rather than inventing a default', () => {
    expect(toKaspaComSignInputs([{ index: 2 }])).toEqual([{ index: 2 }]);
  });

  it('propagates the refusal when any single entry is untranslatable', () => {
    expect(() => toKaspaComSignInputs([
      { index: 0, sighashType: KASPA_SIGHASH.All },
      { index: 1, sighashType: 99 },
    ])).toThrow(/refusing to translate/i);
  });
});

describe('detecting Kaspire', () => {
  it('requires BOTH the marker and the request entry point', () => {
    expect(isKaspireProvider({ isKaspire: true, request: () => {} })).toBe(true);
    expect(isKaspireProvider({ isKaspire: true })).toBe(false);
    expect(isKaspireProvider({ request: () => {} })).toBe(false);
    expect(isKaspireProvider(null)).toBe(false);
    expect(isKaspireProvider(undefined)).toBe(false);
  });

  it('does not accept a truthy non-true marker', () => {
    // A different wallet setting isKaspire to a string is not Kaspire.
    expect(isKaspireProvider({ isKaspire: 'yes', request: () => {} })).toBe(false);
  });

  it('adaptKaspire returns null for anything that is not Kaspire', () => {
    expect(adaptKaspire({ signPskt: () => {} })).toBeNull();
    expect(adaptKaspire(null)).toBeNull();
  });
});

// A fake Kaspire: one request() entry point, recording what it was asked.
function fakeKaspire(overrides = {}) {
  const calls = [];
  const raw = {
    isKaspire: true,
    calls,
    request: vi.fn(async ({ method, params }) => {
      calls.push({ method, params });
      if (overrides[method]) return overrides[method](params);
      if (method === 'requestAccounts' || method === 'getAccounts') return ['kaspa:qtest'];
      if (method === 'signPskt') return { txJsonString: '{"signed":true}' };
      return null;
    }),
    on: vi.fn(),
    removeListener: vi.fn(),
  };
  return raw;
}

describe('the Kaspire adapter speaks the app contract', () => {
  it('exposes signPskt as a FUNCTION, which is what the fail-closed check tests', () => {
    // walletSigner refuses any provider without a callable signPskt, so this is
    // the single property that decides whether Kaspire can sign a covenant.
    const p = adaptKaspire(fakeKaspire());
    expect(typeof p.signPskt).toBe('function');
    expect(typeof p.requestAccounts).toBe('function');
  });

  it('unwraps the envelope and passes the signing request through UNCHANGED', () => {
    // Kaspire uses the same consensus sighash numbering as KasWare, so the
    // request must arrive byte-identical. Any translation here would be a bug.
    const raw = fakeKaspire();
    const p = adaptKaspire(raw);
    return p.signPskt({
      txJsonString: '{"tx":1}',
      options: { signInputs: [{ index: 0, sighashType: KASPA_SIGHASH.All }] },
    }).then(() => {
      const sign = raw.calls.find((c) => c.method === 'signPskt');
      expect(sign.params.txJsonString).toBe('{"tx":1}');
      expect(sign.params.options).toEqual({ signInputs: [{ index: 0, sighashType: 1 }] });
    });
  });

  it('supplies the sender Kaspire requires, resolved from the connected account', async () => {
    const raw = fakeKaspire();
    const p = adaptKaspire(raw);
    await p.signPskt({ txJsonString: '{}', options: {} });
    const sign = raw.calls.find((c) => c.method === 'signPskt');
    expect(sign.params.sender).toBe('kaspa:qtest');
  });

  it('reuses the account from connect instead of re-reading it every sign', async () => {
    const raw = fakeKaspire();
    const p = adaptKaspire(raw);
    await p.requestAccounts();
    await p.signPskt({ txJsonString: '{}', options: {} });
    await p.signPskt({ txJsonString: '{}', options: {} });
    expect(raw.calls.filter((c) => c.method === 'getAccounts')).toHaveLength(0);
  });

  it('refuses to sign rather than guess an address when no account is available', async () => {
    const raw = fakeKaspire({ getAccounts: () => [] });
    const p = adaptKaspire(raw);
    await expect(p.signPskt({ txJsonString: '{}', options: {} })).rejects.toThrow(/no connected account/i);
    // and it did NOT send a sign request with a made-up sender
    expect(raw.calls.some((c) => c.method === 'signPskt')).toBe(false);
  });

  it('normalizes an account list of objects to a plain address', async () => {
    const raw = fakeKaspire({ requestAccounts: () => [{ address: 'kaspa:qobj' }] });
    const p = adaptKaspire(raw);
    await p.requestAccounts();
    await p.signPskt({ txJsonString: '{}', options: {} });
    expect(raw.calls.find((c) => c.method === 'signPskt').params.sender).toBe('kaspa:qobj');
  });

  it('forwards disconnect with the origin the extension expects', async () => {
    const raw = fakeKaspire();
    const p = adaptKaspire(raw);
    await p.disconnect('https://covex.studio');
    expect(raw.calls.find((c) => c.method === 'disconnect').params).toEqual({ origin: 'https://covex.studio' });
  });

  it('keeps events on the raw provider so the existing subscriptions bind', () => {
    const raw = fakeKaspire();
    const p = adaptKaspire(raw);
    expect(typeof p.on).toBe('function');
    p.on('accountsChanged', () => {});
    expect(raw.on).toHaveBeenCalled();
  });
});

// ── Kaspire over WalletConnect (the phone path) ──────────────────────────────
// The roster entry these back ships DISABLED (no pairing transport, no project id, no
// signature ever observed returning). The translation is still tested to the same standard
// as a live one, because the day the transport lands, the ONLY thing standing between a
// covenant and a wrong-numbering signature is what is pinned below.

describe('the Kaspire WalletConnect namespace is pinned to what the wallet publishes', () => {
  it('uses the kaspa namespace and the mainnet chain id', () => {
    expect(KASPIRE_WC_NAMESPACE).toBe('kaspa');
    expect(KASPIRE_WC_CHAIN).toBe('kaspa:mainnet');
  });

  it('requests only the two methods Covex actually drives', () => {
    // The wallet's guide asks integrators to narrow this: every extra REQUIRED method is
    // another reason for a session proposal to be refused. Covex reads the account and signs
    // one input; it never sends KAS or tokens over this path, so those methods stay out.
    expect(KASPIRE_WC_METHODS).toEqual(['kaspa_getAccounts', 'kaspa_signPskt']);
    expect(KASPIRE_WC_METHODS).not.toContain('kaspa_sendTransaction');
  });
});

describe('sighash over the Kaspire session', () => {
  it('accepts exactly the six consensus values the wallet documents', () => {
    expect(KASPIRE_WC_SIGHASH).toEqual({
      All: 1, None: 2, Single: 4, AllAnyOneCanPay: 129, NoneAnyOneCanPay: 130, SingleAnyOneCanPay: 132,
    });
  });

  it('is the SAME numbering walletSigner already sends, so nothing is renumbered', () => {
    // This is the whole reason the mobile path is a transport swap and not a rewrite. If these
    // ever stop agreeing, this case is where it surfaces, not in a signed transaction.
    for (const name of Object.keys(KASPA_SIGHASH)) {
      expect(toKaspireWcSighash(KASPA_SIGHASH[name])).toBe(KASPIRE_WC_SIGHASH[name]);
    }
    expect(toKaspireWcSighash(1)).toBe(1);
  });

  it('REFUSES 0, the value that means All in the other numbering', () => {
    // The identity mapping is deliberately a table lookup, not a pass-through, for exactly
    // this: 0 is KaspaCom's ordinal for All. Passing it through would be a covenant signed
    // under a numbering this wallet does not use. It must throw here, in this browser.
    expect(() => toKaspireWcSighash(KASPACOM_SIGHASH.All)).toThrow(/refusing to translate/i);
    expect(() => toKaspireWcSighash(0)).toThrow();
  });

  it('refuses anything else it cannot state exactly instead of defaulting', () => {
    expect(() => toKaspireWcSighash(3)).toThrow(/refusing to translate/i);
    expect(() => toKaspireWcSighash(255)).toThrow();
    expect(() => toKaspireWcSighash('1')).toThrow();
    expect(() => toKaspireWcSighash(undefined)).toThrow();
    expect(() => toKaspireWcSighash(null)).toThrow();
  });

  it('translates a whole signInputs list, preserving index and order', () => {
    expect(toKaspireWcSignInputs([
      { index: 0, sighashType: KASPA_SIGHASH.All },
      { index: 2, sighashType: KASPA_SIGHASH.SingleAnyOneCanPay },
    ])).toEqual([
      { index: 0, sighashType: 1 },
      { index: 2, sighashType: 132 },
    ]);
  });

  it('leaves an absent sighashType absent rather than inventing the documented default', () => {
    expect(toKaspireWcSignInputs([{ index: 1 }])).toEqual([{ index: 1 }]);
  });

  it('propagates the refusal when any single entry is untranslatable', () => {
    expect(() => toKaspireWcSignInputs([
      { index: 0, sighashType: KASPA_SIGHASH.All },
      { index: 1, sighashType: 0 },
    ])).toThrow(/refusing to translate/i);
  });
});

describe('decoding the CAIP-10 account', () => {
  it('re-adds the prefix the session drops, instead of concatenating the chain', () => {
    // THE TRAP. The account is kaspa:mainnet:q..., NOT chain + ':' + address, because the
    // redundant kaspa: prefix is stripped from the payload. Both naive readings produce
    // something that is not an address, and the address is what the redeem path is keyed on.
    expect(kaspaAddressFromCaip10('kaspa:mainnet:qabc')).toBe('kaspa:qabc');
    expect(kaspaAddressFromCaip10('kaspa:mainnet:qabc')).not.toBe('kaspa:mainnet:qabc');
    expect(kaspaAddressFromCaip10('kaspa:mainnet:qabc')).not.toBe('kaspa:kaspa:qabc');
  });

  it('tolerates a session that left the prefix in, without doubling it', () => {
    expect(kaspaAddressFromCaip10('kaspa:mainnet:kaspa:qabc')).toBe('kaspa:qabc');
  });

  it('refuses a chain that is not mainnet, because that is all this surface serves', () => {
    expect(() => kaspaAddressFromCaip10('kaspa:testnet-10:qabc')).toThrow(/mainnet/i);
  });

  it('refuses a malformed or empty account rather than returning a partial address', () => {
    expect(() => kaspaAddressFromCaip10('')).toThrow();
    expect(() => kaspaAddressFromCaip10(null)).toThrow();
    expect(() => kaspaAddressFromCaip10('qabc')).toThrow(/unrecognised/i);
    expect(() => kaspaAddressFromCaip10('eip155:1:0xabc')).toThrow(/unrecognised/i);
    expect(() => kaspaAddressFromCaip10('kaspa:mainnet:')).toThrow();
  });
});

// A fake session: one request() entry point, recording what it was asked. Standing in for the
// relay is the point - the adapter takes its transport as an argument precisely so the request
// shape can be proven without a pairing.
function fakeSession(overrides = {}) {
  const calls = [];
  return {
    calls,
    account: 'kaspa:mainnet:qphone',
    request: vi.fn(async ({ method, params }) => {
      calls.push({ method, params });
      if (overrides[method]) return overrides[method](params);
      if (method === 'kaspa_getAccounts') return ['kaspa:qphone'];
      if (method === 'kaspa_signPskt') return '{"signed":true}';
      return null;
    }),
  };
}

describe('the Kaspire WalletConnect adapter speaks the app contract', () => {
  it('exposes signPskt as a FUNCTION, which is what the fail-closed check tests', () => {
    const p = adaptKaspireWalletConnect(fakeSession());
    expect(typeof p.signPskt).toBe('function');
    expect(p.address).toBe('kaspa:qphone');
  });

  it('sends the SAME request object walletSigner builds for KasWare', async () => {
    const s = fakeSession();
    const p = adaptKaspireWalletConnect(s);
    await p.signPskt({
      txJsonString: '{"tx":1}',
      options: { signInputs: [{ index: 0, sighashType: KASPA_SIGHASH.All }] },
    });
    const sign = s.calls.find((c) => c.method === 'kaspa_signPskt');
    expect(sign.params.txJsonString).toBe('{"tx":1}');
    expect(sign.params.options).toEqual({ signInputs: [{ index: 0, sighashType: 1 }] });
  });

  it('sends NO sender or from key, unlike the injected extension', async () => {
    // The desktop provider requires `sender`; the WalletConnect params do not include it, and
    // whether an extra key is ignored or rejected is undocumented. Send the documented keys
    // and nothing else.
    const s = fakeSession();
    const p = adaptKaspireWalletConnect(s);
    await p.signPskt({ txJsonString: '{}', options: { signInputs: [{ index: 0, sighashType: 1 }] } });
    const sign = s.calls.find((c) => c.method === 'kaspa_signPskt');
    expect(sign.params).not.toHaveProperty('sender');
    expect(sign.params).not.toHaveProperty('from');
    expect(Object.keys(sign.params).sort()).toEqual(['options', 'txJsonString']);
  });

  it('refuses to sign rather than send a sighash it cannot state exactly', async () => {
    const s = fakeSession();
    const p = adaptKaspireWalletConnect(s);
    await expect(
      p.signPskt({ txJsonString: '{}', options: { signInputs: [{ index: 0, sighashType: 0 }] } })
    ).rejects.toThrow(/refusing to translate/i);
    // and nothing was sent
    expect(s.calls.some((c) => c.method === 'kaspa_signPskt')).toBe(false);
  });

  it('refuses a session on any chain that is not kaspa:mainnet', () => {
    expect(() => adaptKaspireWalletConnect({
      request: async () => null, account: 'kaspa:mainnet:qphone', chainId: 'kaspa:testnet-10',
    })).toThrow(/mainnet/i);
  });

  it('refuses a bad account at CONNECT time, not at sign time', () => {
    // Resolving the address eagerly is what stops a malformed session sitting there looking
    // connected until somebody presses sign on real funds.
    expect(() => adaptKaspireWalletConnect({ request: async () => null, account: 'nonsense' })).toThrow();
  });

  it('returns null without a transport instead of a facade that cannot call', () => {
    expect(adaptKaspireWalletConnect(null)).toBeNull();
    expect(adaptKaspireWalletConnect({ account: 'kaspa:mainnet:qphone' })).toBeNull();
  });
});
