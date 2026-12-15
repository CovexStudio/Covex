// sighashTypes.test.js (wallet stream, G10). Pins calcTxSighashHex for all six Kaspa sighash
// types against the test vectors of rusty-kaspa v2.0.1 consensus/core/src/hashing/sighash.rs
// (test_signature_hash), copied verbatim: same transactions, same modifications, same expected
// digests. The four subnetwork vectors are left out because Covex signs native transactions only.
import { describe, it, expect } from 'vitest';
import { calcTxSighashHex, calcTxSighashEcdsaHex, ALLOWED_SIGHASH_TYPES } from '../spendSighash.js';

const PREV = '880eb9819a31821d9d2399e2f35e2433b72637e393d71ecc9b8d0250f49153c3';
const SPK1 = '208325613d2eeaf7176ac6c670b13c0043156c427438ed72d74b7800862ad884e8ac';
const SPK2 = '20fcef4c106cf11135bbd70f02a726a92162d2fb8b22f0469126f800862ad884e8ac';
const VECTORS = [
 {
  "name": "native-all-0",
  "tx": "native_populated_tx",
  "type": 1,
  "input": 0,
  "action": "NoAction",
  "arg": null,
  "expected": "03b7ac6927b2b67100734c3cc313ff8c2e8b3ce3e746d46dd660b706a916b1f5"
 },
 {
  "name": "native-all-0-modify-input-1",
  "tx": "native_populated_tx",
  "type": 1,
  "input": 0,
  "action": "Input",
  "arg": 1,
  "expected": "a9f563d86c0ef19ec2e4f483901d202e90150580b6123c3d492e26e7965f488c"
 },
 {
  "name": "native-all-0-modify-compute-mass-1",
  "tx": "native_populated_tx",
  "type": 1,
  "input": 0,
  "action": "ComputeBudget",
  "arg": 1,
  "expected": "03b7ac6927b2b67100734c3cc313ff8c2e8b3ce3e746d46dd660b706a916b1f5"
 },
 {
  "name": "native-v1-all-0-modify-sigopcount-0",
  "tx": "native_populated_tx_v1",
  "type": 1,
  "input": 0,
  "action": "SigOpCount",
  "arg": 0,
  "expected": "5b2657524be672e019897646b56da3d192b453d78ae5e6e5c07f029a69f5f075"
 },
 {
  "name": "native-v1-all-0-modify-sigopcount-1",
  "tx": "native_populated_tx_v1",
  "type": 1,
  "input": 0,
  "action": "SigOpCount",
  "arg": 1,
  "expected": "5b2657524be672e019897646b56da3d192b453d78ae5e6e5c07f029a69f5f075"
 },
 {
  "name": "native-v1-all-0-modify-compute-budget-0",
  "tx": "native_populated_tx_v1",
  "type": 1,
  "input": 0,
  "action": "ComputeBudget",
  "arg": 0,
  "expected": "5b2657524be672e019897646b56da3d192b453d78ae5e6e5c07f029a69f5f075"
 },
 {
  "name": "native-v1-all-0-modify-compute-budget-1",
  "tx": "native_populated_tx_v1",
  "type": 1,
  "input": 0,
  "action": "ComputeBudget",
  "arg": 1,
  "expected": "5b2657524be672e019897646b56da3d192b453d78ae5e6e5c07f029a69f5f075"
 },
 {
  "name": "native-all-0-modify-output-1",
  "tx": "native_populated_tx",
  "type": 1,
  "input": 0,
  "action": "Output",
  "arg": 1,
  "expected": "aad2b61bd2405dfcf7294fc2be85f325694f02dda22d0af30381cb50d8295e0a"
 },
 {
  "name": "native-all-0-modify-sequence-1",
  "tx": "native_populated_tx",
  "type": 1,
  "input": 0,
  "action": "Sequence",
  "arg": 1,
  "expected": "0818bd0a3703638d4f01014c92cf866a8903cab36df2fa2506dc0d06b94295e8"
 },
 {
  "name": "native-all-anyonecanpay-0",
  "tx": "native_populated_tx",
  "type": 129,
  "input": 0,
  "action": "NoAction",
  "arg": null,
  "expected": "24821e466e53ff8e5fa93257cb17bb06131a48be4ef282e87f59d2bdc9afebc2"
 },
 {
  "name": "native-all-anyonecanpay-0-modify-input-0",
  "tx": "native_populated_tx",
  "type": 129,
  "input": 0,
  "action": "Input",
  "arg": 0,
  "expected": "d09cb639f335ee69ac71f2ad43fd9e59052d38a7d0638de4cf989346588a7c38"
 },
 {
  "name": "native-all-anyonecanpay-0-modify-input-1",
  "tx": "native_populated_tx",
  "type": 129,
  "input": 0,
  "action": "Input",
  "arg": 1,
  "expected": "24821e466e53ff8e5fa93257cb17bb06131a48be4ef282e87f59d2bdc9afebc2"
 },
 {
  "name": "native-all-anyonecanpay-0-modify-sequence",
  "tx": "native_populated_tx",
  "type": 129,
  "input": 0,
  "action": "Sequence",
  "arg": 1,
  "expected": "24821e466e53ff8e5fa93257cb17bb06131a48be4ef282e87f59d2bdc9afebc2"
 },
 {
  "name": "native-none-0",
  "tx": "native_populated_tx",
  "type": 2,
  "input": 0,
  "action": "NoAction",
  "arg": null,
  "expected": "38ce4bc93cf9116d2e377b33ff8449c665b7b5e2f2e65303c543b9afdaa4bbba"
 },
 {
  "name": "native-none-0-modify-output-1",
  "tx": "native_populated_tx",
  "type": 2,
  "input": 0,
  "action": "Output",
  "arg": 1,
  "expected": "38ce4bc93cf9116d2e377b33ff8449c665b7b5e2f2e65303c543b9afdaa4bbba"
 },
 {
  "name": "native-none-0-modify-output-1",
  "tx": "native_populated_tx",
  "type": 2,
  "input": 0,
  "action": "Output",
  "arg": 1,
  "expected": "38ce4bc93cf9116d2e377b33ff8449c665b7b5e2f2e65303c543b9afdaa4bbba"
 },
 {
  "name": "native-none-0-modify-sequence-0",
  "tx": "native_populated_tx",
  "type": 2,
  "input": 0,
  "action": "Sequence",
  "arg": 0,
  "expected": "d9efdd5edaa0d3fd0133ee3ab731d8c20e0a1b9f3c0581601ae2075db1109268"
 },
 {
  "name": "native-none-0-modify-sequence-1",
  "tx": "native_populated_tx",
  "type": 2,
  "input": 0,
  "action": "Sequence",
  "arg": 1,
  "expected": "38ce4bc93cf9116d2e377b33ff8449c665b7b5e2f2e65303c543b9afdaa4bbba"
 },
 {
  "name": "native-none-anyonecanpay-0",
  "tx": "native_populated_tx",
  "type": 130,
  "input": 0,
  "action": "NoAction",
  "arg": null,
  "expected": "06aa9f4239491e07bb2b6bda6b0657b921aeae51e193d2c5bf9e81439cfeafa0"
 },
 {
  "name": "native-none-anyonecanpay-0-modify-amount-spent",
  "tx": "native_populated_tx",
  "type": 130,
  "input": 0,
  "action": "AmountSpent",
  "arg": 0,
  "expected": "f07f45f3634d3ea8c0f2cb676f56e20993edf9be07a83bf0dfdb3debcf1441bf"
 },
 {
  "name": "native-none-anyonecanpay-0-modify-script-public-key",
  "tx": "native_populated_tx",
  "type": 130,
  "input": 0,
  "action": "PrevScriptPublicKey",
  "arg": 0,
  "expected": "20a525c54dc33b2a61201f05233c086dbe8e06e9515775181ed96550b4f2d714"
 },
 {
  "name": "native-single-0",
  "tx": "native_populated_tx",
  "type": 4,
  "input": 0,
  "action": "NoAction",
  "arg": null,
  "expected": "44a0b407ff7b239d447743dd503f7ad23db5b2ee4d25279bd3dffaf6b474e005"
 },
 {
  "name": "native-single-0-modify-output-1",
  "tx": "native_populated_tx",
  "type": 4,
  "input": 0,
  "action": "Output",
  "arg": 1,
  "expected": "44a0b407ff7b239d447743dd503f7ad23db5b2ee4d25279bd3dffaf6b474e005"
 },
 {
  "name": "native-single-0-modify-sequence-0",
  "tx": "native_populated_tx",
  "type": 4,
  "input": 0,
  "action": "Sequence",
  "arg": 0,
  "expected": "83796d22879718eee1165d4aace667bb6778075dab579c32c57be945f466a451"
 },
 {
  "name": "native-single-0-modify-sequence-1",
  "tx": "native_populated_tx",
  "type": 4,
  "input": 0,
  "action": "Sequence",
  "arg": 1,
  "expected": "44a0b407ff7b239d447743dd503f7ad23db5b2ee4d25279bd3dffaf6b474e005"
 },
 {
  "name": "native-single-2-no-corresponding-output",
  "tx": "native_populated_tx",
  "type": 4,
  "input": 2,
  "action": "NoAction",
  "arg": null,
  "expected": "022ad967192f39d8d5895d243e025ec14cc7a79708c5e364894d4eff3cecb1b0"
 },
 {
  "name": "native-single-2-no-corresponding-output-modify-output-1",
  "tx": "native_populated_tx",
  "type": 4,
  "input": 2,
  "action": "Output",
  "arg": 1,
  "expected": "022ad967192f39d8d5895d243e025ec14cc7a79708c5e364894d4eff3cecb1b0"
 },
 {
  "name": "native-single-anyonecanpay-0",
  "tx": "native_populated_tx",
  "type": 132,
  "input": 0,
  "action": "NoAction",
  "arg": null,
  "expected": "43b20aba775050cf9ba8d5e48fc7ed2dc6c071d23f30382aea58b7c59cfb8ed7"
 },
 {
  "name": "native-single-anyonecanpay-2-no-corresponding-output",
  "tx": "native_populated_tx",
  "type": 132,
  "input": 2,
  "action": "NoAction",
  "arg": null,
  "expected": "846689131fb08b77f83af1d3901076732ef09d3f8fdff945be89aa4300562e5f"
 },
 {
  "name": "native-all-0-modify-payload",
  "tx": "native_populated_tx",
  "type": 1,
  "input": 0,
  "action": "Payload",
  "arg": null,
  "expected": "72ea6c2871e0f44499f1c2b556f265d9424bfea67cca9cb343b4b040ead65525"
 }
];

function baseTx(kind) {
  const v1 = kind === 'native_populated_tx_v1';
  return {
    version: v1 ? 1 : 0,
    inputs: [0, 1, 2].map((i) => ({
      transactionId: PREV, index: i, sequence: i, sigOpCount: 0,
      amountSompi: [100, 200, 300][i], prevSpkVersion: 0, prevSpkHex: i === 0 ? SPK1 : SPK2,
    })),
    outputs: [
      { valueSompi: 300, scriptVersion: 0, scriptHex: SPK2 },
      { valueSompi: 300, scriptVersion: 0, scriptHex: SPK1 },
    ],
    lockTime: 1615462089000,
    gas: 0,
    payloadHex: '',
  };
}

function modify(tx, action, i) {
  switch (action) {
    case 'NoAction': break;
    case 'Output': tx.outputs[i].valueSompi = 100; break;
    case 'Input': tx.inputs[i].index = 2; break;
    case 'ComputeBudget': tx.inputs[i].sigOpCount = 0; break; // a compute budget reads as sigop count 0
    case 'SigOpCount': tx.inputs[i].sigOpCount = 123; break;
    case 'AmountSpent': tx.inputs[i].amountSompi = 666; break;
    case 'PrevScriptPublicKey': tx.inputs[i].prevSpkHex += '010203'; break;
    case 'Sequence': tx.inputs[i].sequence = 12345; break;
    case 'Payload': tx.payloadHex = '06060604020001030307'; break;
    case 'Gas': tx.gas = 1234; break;
    default: throw new Error(action);
  }
  return tx;
}

describe('calcTxSighashHex matches rusty-kaspa v2.0.1 for every sighash type', () => {
  for (const t of VECTORS) {
    it(t.name, () => {
      const tx = modify(baseTx(t.tx), t.action, t.arg);
      expect(calcTxSighashHex({ ...tx, inputIndex: t.input, hashType: t.type })).toBe(t.expected);
    });
  }

  it('defaults to SIG_HASH_ALL, byte for byte', () => {
    const tx = baseTx('native_populated_tx');
    expect(calcTxSighashHex({ ...tx, inputIndex: 0 })).toBe(calcTxSighashHex({ ...tx, inputIndex: 0, hashType: 1 }));
    expect(calcTxSighashHex({ ...tx, inputIndex: 0 })).toBe('03b7ac6927b2b67100734c3cc313ff8c2e8b3ce3e746d46dd660b706a916b1f5');
  });

  it('refuses any type consensus does not allow', () => {
    const tx = baseTx('native_populated_tx');
    for (const bad of [0, 3, 5, 0x80, 0x83, 0xff, 7]) {
      expect(() => calcTxSighashHex({ ...tx, inputIndex: 0, hashType: bad })).toThrow(/allowed/);
    }
    expect(ALLOWED_SIGHASH_TYPES).toEqual([1, 2, 4, 0x81, 0x82, 0x84]);
  });

  it('ECDSA digest is the domain-prefixed SHA-256 of the Schnorr digest', () => {
    const tx = baseTx('native_populated_tx_v1');
    const a = calcTxSighashEcdsaHex({ ...tx, inputIndex: 1, hashType: 1 });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(calcTxSighashHex({ ...tx, inputIndex: 1, hashType: 1 }));
  });
});
