import { describe, it, expect, vi } from 'vitest';

// THE BUG THIS FILE EXISTS TO PREVENT, found 2026-08-14 while promoting the in-browser key to
// a first-class option in the connect drawer:
//
//   deriveFromMnemonic / deriveFromPrivateKey called `toAddress('kaspa')`, and the comment
//   above the line asserted that the wasm expects that string. It does not. kaspa-wasm 1.0.2
//   takes a network TYPE ('mainnet'), not the address PREFIX ('kaspa'), and throws
//   "Invalid network type: kaspa" for the latter.
//
// So EVERY in-browser key path died at its last step: generate a wallet, import a phrase,
// import a hex key, desktop and phone alike. It had all the shape of working - the mnemonic
// was produced, the private key was derived - and then failed on the address. Worse, the wasm
// rejection is not an Error and carries no .message, so the UI could only say "Generation
// failed" with nothing after it, which is why this survived: the one visible symptom named
// neither the call nor the argument.
//
// The real @onekeyfe/kaspa-wasm is a wasm-bindgen "--target web" build that cannot load in
// vitest, so (following covenantRedeemer.wasm.test.js) the fake below is FAITHFUL on exactly
// the point that matters: it rejects 'kaspa' the way 1.0.2 does. That is what makes this a
// gate rather than a restatement - a revert to the old constant goes red here.

vi.mock('@kasflow/wallet-connector/react', () => ({}));

const PRIV_HEX = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const ADDRESS = 'kaspa:qr72r5zk0wfaketestaddresspayloadxxxxxxxxxxxxxxxxxxxxxxxxxxxx';

// Every network TYPE string kaspa-wasm 1.0.2 accepts. Anything else throws, and the throw is
// a bare string-ish rejection with no .message, exactly like the real one.
const ACCEPTED_NETWORK_TYPES = new Set(['mainnet', 'testnet', 'simnet', 'devnet']);

const seen = { networkTypes: [] };

function toAddress(networkType) {
  seen.networkTypes.push(networkType);
  if (!ACCEPTED_NETWORK_TYPES.has(networkType)) {
    // Faithful: the real module throws a wasm-bindgen value, NOT an Error instance.
    const err = { toString: () => `Invalid network type: ${networkType}` };
    throw err;
  }
  return { toString: () => ADDRESS };
}

class FakePrivateKey {
  toString() { return PRIV_HEX; }
  toAddress(networkType) { return toAddress(networkType); }
  free() {}
}

vi.mock('../../lib/kasSigner', () => ({
  loadKaspaWasm: async () => ({
    Mnemonic: class {
      toSeed() { return 'seed'; }
      free() {}
    },
    XPrv: class {
      derivePath() {
        return { toPrivateKey: () => new FakePrivateKey(), free() {} };
      }
      free() {}
    },
    PrivateKey: FakePrivateKey,
  }),
  requireKaspaWasm: async () => { throw new Error('not used here'); },
}));

const { deriveFromMnemonic, deriveFromPrivateKey } = await import('../WalletContext.jsx');

describe('in-browser key derivation reaches an address at all', () => {
  it('derives from a mnemonic instead of dying on the network type', async () => {
    const r = await deriveFromMnemonic('twelve words that the fake never validates', 'mainnet');
    expect(r.address).toBe(ADDRESS);
    expect(r.privateKeyHex).toBe(PRIV_HEX);
  });

  it('derives from a hex private key too', async () => {
    const r = await deriveFromPrivateKey(PRIV_HEX, 'mainnet');
    expect(r.address).toBe(ADDRESS);
  });

  it('passes the network TYPE, never the address prefix', async () => {
    // The assertion that would have caught the original bug on the day it was written.
    seen.networkTypes.length = 0;
    await deriveFromMnemonic('phrase', 'mainnet');
    await deriveFromPrivateKey(PRIV_HEX, 'mainnet');
    expect(seen.networkTypes).toEqual(['mainnet', 'mainnet']);
    expect(seen.networkTypes).not.toContain('kaspa');
  });

  it('non-vacuity: the fake really does reject the old constant', async () => {
    // If this stops throwing, every case above passes for free and proves nothing.
    expect(() => toAddress('kaspa')).toThrow();
    expect(String(ACCEPTED_NETWORK_TYPES.has('kaspa'))).toBe('false');
  });

  it('still refuses a non-mainnet network before touching the wasm', async () => {
    // The mainnet-only guard is upstream of the address call and must stay that way: a
    // real-funds address minted under a testnet label is the failure it exists to stop.
    await expect(deriveFromMnemonic('phrase', 'testnet-10')).rejects.toThrow(/mainnet-only/i);
    await expect(deriveFromPrivateKey(PRIV_HEX, 'testnet-10')).rejects.toThrow(/mainnet-only/i);
  });

  it('still rejects a malformed hex key', async () => {
    await expect(deriveFromPrivateKey('not-hex', 'mainnet')).rejects.toThrow(/64 hex characters/i);
  });
});
