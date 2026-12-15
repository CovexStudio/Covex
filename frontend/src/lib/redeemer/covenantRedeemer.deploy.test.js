import { describe, it, expect } from 'vitest';
import { deployPayload, expectedP2shScriptHex, verifyDeployPlan, deployAddrPrefix } from './covenantRedeemer';

// Importing covenantRedeemer.js does NOT load the ~15MB wasm (loadWasm is lazy, called only inside
// buildUnsignedDeploy/signInput). These tests exercise ONLY the pure money-lock logic: the
// payload/P2SH byte construction, the network-prefix normalization, and the fail-closed plan verifier.

const XONLY = '11'.repeat(32);
const REDEEM_HEX = `20${XONLY}ac`; // singlesig redeem: push-32 <xonly> OP_CHECKSIG
const ADDR = 'kaspatest:qexampledeployeraddr';
const bytesOf = (hex) => Uint8Array.from(hex.match(/../g).map((b) => parseInt(b, 16)));
const P2SH = expectedP2shScriptHex(bytesOf(REDEEM_HEX));

// Mirrors the planned deploy_plan wire shape: redeem_script_hex, string sompi, outputs[] with a
// bare-hex script_public_key, inputs[] with index (input position) + outpoint vout.
function goodPlan(over = {}) {
  return {
    redeem_script_hex: REDEEM_HEX,
    stake_sompi: '1000',
    deployer_addr: ADDR,
    inputs: [{ index: 0, outpoint_tx: 'aa'.repeat(32), outpoint_index: 0, amount_sompi: '1600' }],
    outputs: [
      { value: '1000', script_public_key: P2SH },
      { value: '500', script_public_key: 'deadbeef' }, // change script NOT trusted (rebuild pays the user)
    ],
    ...over,
  };
}
const OPTS = { networkId: 'mainnet', intendedStakeSompi: 1000n, deployerAddr: ADDR };

describe('deployPayload / expectedP2shScriptHex (byte structure)', () => {
  it('payload is 0xaa 0x20 || blake2b256(redeem) || redeem', () => {
    const r = bytesOf(REDEEM_HEX);
    const pl = deployPayload(r);
    expect(pl[0]).toBe(0xaa);
    expect(pl[1]).toBe(0x20);
    expect(pl.length).toBe(2 + 32 + r.length);
    expect(Array.from(pl.slice(34))).toEqual(Array.from(r)); // tail = redeem verbatim
  });

  it('P2SH script is aa 20 <32-byte hash> 87 and embeds the SAME hash as the payload', () => {
    const r = bytesOf(REDEEM_HEX);
    const spk = expectedP2shScriptHex(r);
    expect(spk.slice(0, 4)).toBe('aa20');
    expect(spk.slice(-2)).toBe('87');
    expect(spk.length).toBe((2 + 32 + 1) * 2);
    const pl = deployPayload(r);
    const payloadHashHex = Array.from(pl.slice(2, 34)).map((x) => x.toString(16).padStart(2, '0')).join('');
    expect(spk.slice(4, 4 + 64)).toBe(payloadHashHex);
  });

  it('blake2b-256 is deterministic, 32 bytes, distinct per redeem', () => {
    const a = expectedP2shScriptHex(bytesOf(REDEEM_HEX));
    const b = expectedP2shScriptHex(bytesOf(`20${'22'.repeat(32)}ac`));
    expect(a).not.toBe(b);
    expect(expectedP2shScriptHex(bytesOf(REDEEM_HEX))).toBe(a);
  });
});

describe('deployAddrPrefix (matches the backend starts_with logic, incl. mainnet-1)', () => {
  it('maps any mainnet* -> kaspa:, and REFUSES every testnet id (mainnet-only)', () => {
    expect(deployAddrPrefix('mainnet')).toBe('kaspa:');
    expect(deployAddrPrefix('mainnet-1')).toBe('kaspa:'); // the case the old hard-coded map bricked
    expect(() => deployAddrPrefix('testnet-10')).toThrow(/mainnet-only/);
    expect(() => deployAddrPrefix('testnet-12')).toThrow(/mainnet-only/);
  });
  it('throws on an unknown network', () => {
    expect(() => deployAddrPrefix('devnet')).toThrow(/unsupported networkId/);
  });
});

describe('verifyDeployPlan (fail-closed money-lock check)', () => {
  it('accepts a well-formed plan and returns rebuild params', () => {
    const v = verifyDeployPlan(goodPlan(), OPTS);
    expect(v.stakeSompi).toBe(1000n);
    expect(v.changeSompi).toBe(500n);
    expect(v.redeemHex).toBe(REDEEM_HEX);
    expect(v.deployerAddr).toBe(ADDR);
    expect(v.inputs).toHaveLength(1);
    expect(v.inputs[0].amount).toBe(1600n);
    expect(v.inputs[0].index).toBe(0);
  });

  it('accepts an object-form script_public_key {version:0, script}', () => {
    const v = verifyDeployPlan(goodPlan({ outputs: [
      { value: '1000', script_public_key: { version: 0, script: P2SH } },
      { value: '500', script_public_key: { version: 0, script: 'deadbeef' } },
    ] }), OPTS);
    expect(v.stakeSompi).toBe(1000n);
  });

  it('REJECTS a non-zero script version on Output 0', () => {
    const bad = goodPlan({ outputs: [{ value: '1000', script_public_key: { version: 1, script: P2SH } }] });
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/script version/);
  });

  it('REJECTS a tampered Output 0 P2SH (server points the lock at a different script)', () => {
    const bad = goodPlan();
    bad.outputs[0].script_public_key = `aa20${'ff'.repeat(32)}87`;
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/not P2SH\(redeem\)/);
  });

  it('REJECTS a tampered stake amount on Output 0', () => {
    const bad = goodPlan();
    bad.outputs[0].value = '999';
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/output\[0\] value/);
  });

  it('REJECTS when the server-claimed stake != the user-intended stake', () => {
    expect(() => verifyDeployPlan(goodPlan(), { ...OPTS, intendedStakeSompi: 2000n })).toThrow(/server amount/);
  });

  it('REJECTS a changed deployer (funder / change recipient) address', () => {
    expect(() => verifyDeployPlan(goodPlan(), { ...OPTS, deployerAddr: 'kaspatest:qsomeoneelse' })).toThrow(/deployer address/);
  });

  it('REJECTS a third (siphon) output', () => {
    const bad = goodPlan();
    bad.outputs.push({ value: '10', script_public_key: 'cafe' });
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/outputs/);
  });

  it('REJECTS an underfunded plan (inputs < stake + change)', () => {
    const bad = goodPlan();
    bad.inputs[0].amount_sompi = '1400'; // 1400 < 1000 + 500
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/do not cover|fee/);
  });

  it('REJECTS a gross implied fee (miner-bleed beyond the 1 KAS ceiling)', () => {
    const bad = goodPlan();
    bad.inputs[0].amount_sompi = (1000n + 500n + 200_000_000n).toString(); // 2 KAS fee
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/ceiling/);
  });

  it('REJECTS a sompi field that arrived as an unsafe JSON number (>2^53 precision loss)', () => {
    const bad = goodPlan();
    // A NUMBER above 2^53; written via Number('...') because the raw literal itself trips
    // no-loss-of-precision - the runtime value is identically rounded either way, which is
    // exactly the precision loss this test asserts the verifier rejects.
    bad.inputs[0].amount_sompi = Number('9007199254740993'); // JSON.parse would round it the same way
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/unsafe JSON number|decimal string/);
  });

  it('REJECTS a non-integer sompi string', () => {
    const bad = goodPlan();
    bad.outputs[0].value = '10.5';
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/not a non-negative integer/);
  });

  it('REJECTS a duplicate funding input (same outpoint twice)', () => {
    const dup = { index: 0, outpoint_tx: 'bb'.repeat(32), outpoint_index: 3, amount_sompi: '800' };
    const bad = goodPlan({ inputs: [dup, { ...dup, index: 1 }] });
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/duplicate outpoint/);
  });

  it('REJECTS a missing / invalid outpoint_index', () => {
    const bad = goodPlan();
    delete bad.inputs[0].outpoint_index;
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/outpoint_index/);
  });

  it('REJECTS a malformed outpoint_tx', () => {
    const bad = goodPlan();
    bad.inputs[0].outpoint_tx = 'not-a-64-hex-txid';
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/outpoint_tx/);
  });

  it('REJECTS a non-positive change output', () => {
    const bad = goodPlan();
    bad.outputs[1].value = '0';
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/change output/);
  });

  it('REJECTS a non-positive funding input', () => {
    const bad = goodPlan();
    bad.inputs[0].amount_sompi = '0';
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/non-positive amount/);
  });

  it('accepts a no-change (single-output) plan', () => {
    const plan = {
      redeem_script_hex: REDEEM_HEX, stake_sompi: '1000', deployer_addr: ADDR,
      inputs: [{ index: 0, outpoint_tx: 'aa'.repeat(32), outpoint_index: 0, amount_sompi: '1100' }],
      outputs: [{ value: '1000', script_public_key: P2SH }],
    };
    expect(verifyDeployPlan(plan, OPTS).changeSompi).toBe(0n);
  });

  it('REFUSES a missing / empty plan (never blind-signs)', () => {
    expect(() => verifyDeployPlan(null, OPTS)).toThrow(/Refusing to blind-sign/);
    expect(() => verifyDeployPlan({}, OPTS)).toThrow(/Refusing to blind-sign/);
    expect(() => verifyDeployPlan({ inputs: [], outputs: [] }, OPTS)).toThrow(/Refusing to blind-sign/);
  });

  it('requires the safety opts (networkId, intendedStakeSompi, deployerAddr)', () => {
    expect(() => verifyDeployPlan(goodPlan(), { intendedStakeSompi: 1000n, deployerAddr: ADDR })).toThrow(/networkId/);
    expect(() => verifyDeployPlan(goodPlan(), { networkId: 'mainnet', deployerAddr: ADDR })).toThrow(/intendedStakeSompi/);
    expect(() => verifyDeployPlan(goodPlan(), { networkId: 'mainnet', intendedStakeSompi: 1000n })).toThrow(/deployerAddr/);
  });

  it('REJECTS a non-positive intended stake', () => {
    expect(() => verifyDeployPlan(goodPlan(), { ...OPTS, intendedStakeSompi: 0n })).toThrow(/intended amount must be > 0/);
  });

  it('REJECTS a plan missing redeem_script_hex', () => {
    const bad = goodPlan();
    delete bad.redeem_script_hex;
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/no redeem_script_hex/);
  });

  it('REJECTS a non-script-typed script_public_key', () => {
    const bad = goodPlan({ outputs: [{ value: '1000', script_public_key: 12345 }] });
    expect(() => verifyDeployPlan(bad, OPTS)).toThrow(/not a script_public_key/);
  });
});
