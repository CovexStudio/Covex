// walletSigner.providerContract.test.js
//
// Pins the EXACT arguments Covex hands each wallet's covenant-signing method against that
// wallet's OWN published contract. This suite exists because a field-name drift here is
// invisible: Kastle's payload schema is `z.array(z.custom<ScriptOption>())`, which validates
// nothing, so a malformed `scripts` entry sailed through the extension and died inside the
// signer - every Kastle covenant redeem failed, and the only symptom was a generic
// "the wallet could not sign this covenant spend".
//
// Sources for every expectation below:
//   KasWare  docs.kasware.xyz .../kaspa/kaspa-transaction: signPskt({ txJsonString, options:
//            { signInputs: [{ index, sighashType }] } }); SighashType.All === 1. Mirrored in
//            kasware-wallet/extension src/content-script/pageProvider/index.ts.
//   Kastle   forbole/kastle lib/wallet/wallet-interface.ts:
//              ScriptOption = { inputIndex: number; scriptHex?: string; signType?: SignType }
//            forbole/kastle lib/kaspa.ts: SignType = keyof SIGN_TYPE ('All' | 'None' | ...)
//            forbole/kastle lib/wallet/account/hot-wallet-account.ts signTxInputWithScript()
//              reads script.inputIndex and indexes tx.inputs[script.inputIndex].
//            forbole/kastle api/browser.ts: signTx(networkId, txJson, scripts?) => Promise<string>
//
// NOT PROVEN HERE: that a live extension popup accepts these arguments and returns a valid
// signature. No extension can be installed or clicked in CI. This proves the WIRE FORMAT only.

import { describe, it, expect, vi } from 'vitest';

// Same faithful minimal kaspa-wasm fake as walletSigner.test.js: the real package is a
// wasm-bindgen web build vitest cannot load, and this keeps the ~15MB binary out of `npm test`.
//
// It carries NO verifyInputSignature, because the installed package carries none. This mock
// used to invent one, and that invention is why the wire-format assertions below could pass on
// a build whose signature verification could never run. The wire format is what this file
// grades; the signatures it feeds are now REAL, so reaching the wire-format assertion at all
// means the fail-closed verification let the call through honestly.
vi.mock('@onekeyfe/kaspa-wasm', () => {
  class Transaction {
    constructor(spec) { Object.assign(this, spec); }
    serializeToSafeJSON() {
      return JSON.stringify(this, (key, v) => (typeof v === 'bigint' ? v.toString() : v));
    }
  }
  return {
    Transaction,
    payToScriptHashScript: (redeem) => ({ kind: 'p2sh', version: 0, fromRedeemLen: redeem.length }),
    payToAddressScript: (addr) => ({ kind: 'address-spk', version: 0, addr }),
    SighashType: { All: 'all' },
  };
});

import { signWithKasware, signWithKastle } from './walletSigner.js';
import { push65, bytesToHex, hexToBytes } from './covenantRedeemer.js';
import { spendPlanSighashHex } from './spendSighash.js';
import { schnorr } from '@noble/curves/secp256k1';
import {
  DEPLOYER_PRIV, REDEEM_HEX, SPEND_DEST_ADDR, spendPlan, spendOpts,
} from './__tests__/walletSignerFixtures.js';

const DEST_TN10 = SPEND_DEST_ADDR;

const SPEND_PLAN = Object.freeze(spendPlan());
const SIGN_OPTS = Object.freeze(spendOpts());

// A REAL signature by the covenant key over the REAL recomputed digest of this exact spend.
const SIG_A_HEX = bytesToHex(schnorr.sign(
  spendPlanSighashHex(SPEND_PLAN, { intendedDest: DEST_TN10, payloadHex: SPEND_PLAN.payload_hex }),
  DEPLOYER_PRIV,
));
const SIG_A = hexToBytes(SIG_A_HEX);

// Kastle finalizes the input: encodePayToScriptHashSignatureScript(signature) => push(sig) push(script).
const kastleSignedTx = () => ({ inputs: [{ signatureScript: bytesToHex(push65(SIG_A)) }] });
// KasWare returns serializeToSafeJSON() of the signed Transaction (a finalized signatureScript).
const kaswareSignedTx = () => JSON.stringify({ inputs: [{ signatureScript: bytesToHex(push65(SIG_A)) }] });

describe('Kastle signTx: the `scripts` entry must match forbole/kastle ScriptOption', () => {
  it('sends { inputIndex, scriptHex, signType } - NOT the { index } shape Kastle silently drops', async () => {
    const provider = { signTx: vi.fn(async () => kastleSignedTx()) };

    await signWithKastle(provider, SPEND_PLAN, { ...SIGN_OPTS, walletNetworkId: 'mainnet' });

    expect(provider.signTx).toHaveBeenCalledTimes(1);
    const [networkId, txJson, scripts] = provider.signTx.mock.calls[0];
    expect(networkId).toBe('mainnet');
    expect(typeof txJson).toBe('string');
    expect(Array.isArray(scripts)).toBe(true);
    expect(scripts).toHaveLength(1);

    const entry = scripts[0];
    // The exact field Kastle's signer dereferences. With `index` instead, script.inputIndex is
    // undefined, the range guard (`tx.inputs.length <= undefined`) is false, and the next line
    // throws on tx.inputs[undefined].signatureScript.
    expect(entry).toHaveProperty('inputIndex', 0);
    expect(entry).not.toHaveProperty('index');
    expect(entry.scriptHex).toBe(REDEEM_HEX);
    // SignType is a NAMED key of forbole/kastle lib/kaspa.ts SIGN_TYPE, not a numeric sighash.
    expect(entry.signType).toBe('All');
    expect(typeof entry.signType).toBe('string');
  });

  it('user rejection inside the Kastle popup is surfaced with the honest recovery-tool steer', async () => {
    const provider = {
      signTx: vi.fn(async () => { throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); }),
    };
    await expect(signWithKastle(provider, SPEND_PLAN, { ...SIGN_OPTS, walletNetworkId: 'mainnet' }))
      .rejects.toThrow(/could not sign this covenant spend[\s\S]*recovery key tool/i);
  });

  // WRONG NETWORK. COVEX_TO_KASTLE_NETWORK has no TN12 entry, so walletNetworkId is undefined
  // there. Kastle's own signTx types networkId as "mainnet".
  it('refuses to sign on a network Kastle does not support, before opening a popup', async () => {
    const provider = { signTx: vi.fn(async () => kastleSignedTx()) };
    await expect(signWithKastle(provider, SPEND_PLAN, { ...SIGN_OPTS, walletNetworkId: undefined }))
      .rejects.toThrow(/mainnet and testnet-10 only|cannot sign on this network/i);
    expect(provider.signTx).not.toHaveBeenCalled();
  });

  it('wallet absent: a provider with no signTx fails closed with an honest reason', async () => {
    await expect(signWithKastle({ getAccount: () => ({}) }, SPEND_PLAN, { ...SIGN_OPTS, walletNetworkId: 'mainnet' }))
      .rejects.toThrow(/does not expose signTx/i);
  });

  it('malformed response: a signed tx with no inputs array fails closed, never a blind submit', async () => {
    const provider = { signTx: vi.fn(async () => ({ ok: true })) };
    await expect(signWithKastle(provider, SPEND_PLAN, { ...SIGN_OPTS, walletNetworkId: 'mainnet' }))
      .rejects.toThrow(/no inputs array/i);
  });
});

describe('KasWare signPskt: the parameter object must match docs.kasware.xyz', () => {
  it('sends { txJsonString, options: { signInputs: [{ index: 0, sighashType: 1 }] } }', async () => {
    const provider = { signPskt: vi.fn(async () => kaswareSignedTx()) };

    await signWithKasware(provider, SPEND_PLAN, SIGN_OPTS);

    expect(provider.signPskt).toHaveBeenCalledTimes(1);
    const arg = provider.signPskt.mock.calls[0][0];
    expect(Object.keys(arg).sort()).toEqual(['options', 'txJsonString']);
    expect(typeof arg.txJsonString).toBe('string');
    expect(arg.options.signInputs).toEqual([{ index: 0, sighashType: 1 }]);
    // SighashType.All is the NUMBER 1 in KasWare's enum (docs table: All=1, None=2, Single=4).
    expect(arg.options.signInputs[0].sighashType).toBe(1);
  });

  it('the payload survives the JSON.stringify KasWare performs on every request', async () => {
    const provider = { signPskt: vi.fn(async () => kaswareSignedTx()) };
    await signWithKasware(provider, SPEND_PLAN, SIGN_OPTS);
    const arg = provider.signPskt.mock.calls[0][0];
    // kasware-wallet/extension pageProvider `_request` runs JSON.stringify(data, null, 2) on the
    // whole request; a BigInt anywhere in it would throw before the popup opened.
    expect(() => JSON.stringify(arg)).not.toThrow();
  });

  it('user rejection is surfaced with the honest recovery-tool steer', async () => {
    const provider = {
      signPskt: vi.fn(async () => { throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); }),
    };
    await expect(signWithKasware(provider, SPEND_PLAN, SIGN_OPTS))
      .rejects.toThrow(/could not sign this covenant spend[\s\S]*recovery key tool/i);
  });

  it('wallet absent: a provider with no signPskt fails closed with an honest reason', async () => {
    await expect(signWithKasware({ getAccounts: () => [] }, SPEND_PLAN, SIGN_OPTS))
      .rejects.toThrow(/does not expose signPskt/i);
  });

  it('malformed response: a non-JSON blob fails closed', async () => {
    const provider = { signPskt: vi.fn(async () => 'not json at all') };
    await expect(signWithKasware(provider, SPEND_PLAN, SIGN_OPTS))
      .rejects.toThrow(/non-JSON signed transaction/i);
  });

  it('malformed response: an unsigned input 0 fails closed rather than submitting nothing', async () => {
    const provider = { signPskt: vi.fn(async () => JSON.stringify({ inputs: [{ signatureScript: '' }] })) };
    await expect(signWithKasware(provider, SPEND_PLAN, SIGN_OPTS))
      .rejects.toThrow(/did not produce a signature for input 0/i);
  });
});
