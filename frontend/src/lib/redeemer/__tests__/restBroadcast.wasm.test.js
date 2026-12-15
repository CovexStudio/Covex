// restBroadcast.wasm.test.js - proves restTransactionFromSigned against the REAL wasm.
//
// The REST-first broadcast (covenantRedeemer.broadcast) submits the SIGNED wasm transaction
// to the public REST API after a field mapping of the tx's own serializeToSafeJSON() output.
// A single mis-mapped field silently changes the submitted transaction away from the one the
// signature commits, and the node then rejects the claim on someone's worst day. So this test
// runs the ACTUAL buildUnsignedSpend against the real @onekeyfe/kaspa-wasm, attaches a
// signature script exactly the way Recover.jsx does, converts, and pins every REST field to
// its independently-known value.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { initSync } from '@onekeyfe/kaspa-wasm/kaspa.js';

// The app imports the bare specifier (lazy, inside loadWasm); alias it to the SAME
// namespace this test initializes, so buildUnsignedSpend runs for real.
vi.mock('@onekeyfe/kaspa-wasm', async () => await import('@onekeyfe/kaspa-wasm/kaspa.js'));

import { buildUnsignedSpend, restTransactionFromSigned, bytesToHex } from '../covenantRedeemer';
import { outputScriptForAddress } from '../spendSighash';

// Ground-truth address vector already used by spendSighash.wasm.test.js.
const DEST = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
// A minimal singlesig redeem: <32-byte pubkey push> OpCheckSig.
const REDEEM_SINGLESIG = `20${'ab'.repeat(32)}ac`;

const UTXO = {
  transactionId: '40b171c91f57ea5df44aabec1b48ffae7a0f1e51dcdcacf845f93739bb4d2851',
  index: 0,
  amount: 5000000n,
};
const FEE = 175500n;

beforeAll(() => {
  const wasmPath = fileURLToPath(new URL('../../../../node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin', import.meta.url));
  initSync({ module: new Uint8Array(readFileSync(wasmPath)) });
});

describe('restTransactionFromSigned maps the REAL signed wasm tx byte-for-byte', () => {
  it('every REST field equals its independently-known value', async () => {
    const tx = await buildUnsignedSpend({
      utxo: UTXO,
      redeemHex: REDEEM_SINGLESIG,
      destAddr: DEST,
      networkId: 'mainnet',
      fee: FEE,
      kind: 'singlesig',
      branch: 'claim',
    });
    // Attach a signature script exactly the way Recover.jsx does after assembleSigScript.
    const sigScript = Uint8Array.from([0x41, 0x01, 0x02, 0x03]);
    if (tx.inputs && tx.inputs[0]) tx.inputs[0].signatureScript = sigScript;

    const rest = restTransactionFromSigned(tx);

    expect(rest.allowOrphan).toBe(false);
    const t = rest.transaction;
    expect(t.version).toBe(0);
    expect(t.lockTime).toBe(0);
    expect(t.subnetworkId).toBe('0'.repeat(40));
    // The empty-payload rule (see buildUnsignedSpend): the browser-signed spend carries NO
    // payload, and the REST submission must not invent one.
    expect(t.payload).toBe('');

    expect(t.inputs).toHaveLength(1);
    const inp = t.inputs[0];
    expect(inp.previousOutpoint).toEqual({ transactionId: UTXO.transactionId, index: 0 });
    expect(inp.signatureScript.toLowerCase()).toBe(bytesToHex(sigScript));
    expect(inp.sequence).toBe(0);
    expect(inp.sigOpCount).toBe(1);

    expect(t.outputs).toHaveLength(1);
    const out = t.outputs[0];
    // The sole output value is DERIVED as utxo.amount - fee and serialized as an exact
    // decimal string (never through a float).
    expect(out.amount).toBe(String(UTXO.amount - FEE));
    // The destination script must byte-match the independent pure-JS encoder.
    const expected = outputScriptForAddress(DEST);
    expect(out.scriptPublicKey.scriptPublicKey.toLowerCase()).toBe(expected.scriptHex);
    expect(out.scriptPublicKey.version).toBe(expected.version);
  });

  it('refuses a non-wasm object instead of guessing', () => {
    expect(() => restTransactionFromSigned({})).toThrow(/serializeToSafeJSON/);
    expect(() => restTransactionFromSigned(null)).toThrow(/serializeToSafeJSON/);
  });
});
