// The browser and the server agree on a REAL mainnet funding transaction.
//
// WHY THIS FIXTURE IS DIFFERENT FROM THE OTHER GOLDENS. The redeem goldens pin script LEAVES
// against the Rust ScriptBuilder. This pins the whole funding TRANSACTION: the plan below was
// captured verbatim from the live https://covex.studio/api/covenant/p2sh/prepare-deploy on
// 2026-08-16 for a real mainnet UTXO of the Covex treasury address, so its inputs, its P2SH lock
// output, its change output, its fee, its payload and its per-input sighash are all values a real
// Kaspa node produced against real chain state. Nothing here is hand-made.
//
// WHAT IT PROVES. deployLocalSighashes rebuilds that transaction from scratch in the browser and
// must arrive at the SAME 32-byte digest the server advertised. That digest is what the wallet
// signs, so an agreement here is the difference between "a signature that a node will accept" and
// "a signature over a transaction only this browser believes in". Before this file, every check
// on the deploy path compared the response to itself.
//
// WHEN IT GOES RED. Any change to the funding-tx encoding, the sighash construction, the payload
// rule, the fee model, or the P2SH lock derivation - on EITHER side. That is the point: the two
// implementations are in different languages and this is the only place they are held to the same
// bytes end to end. Do not "fix" a red here by editing the fixture; re-capture it from a live
// prepare-deploy and understand what moved first.
import { describe, it, expect } from 'vitest';
import { deployLocalSighashes } from '../walletSigner';
import { intendedDeployRedeemHex, fundingKeyXonly } from '../intendedDeployRedeem';
import LIVE_PLANS from './liveDeployPlans.fixture.json';

// The Covex treasury address, used here ONLY as a real funded mainnet address to capture a plan
// against. No key for it exists in this repository and nothing here signs anything.
const DEPLOYER = 'kaspa:qpclk9jdt007p7u502tf665p4whqswj9vaglu7t7g9t28n9qyqt65m9kmzlvx';
const STAKE_SOMPI = 50_000_000;

const LIVE_PREP = Object.freeze({
  deploy_plan: {
    fee_sompi: 20000,
    gas: 0,
    inputs: [
      {
        amount_sompi: 100000000,
        index: 0,
        prev_script_public_key_hex:
          '00002071fb164d5bdfe0fb947a969d6a81abae083a456751fe797e4156a3cca02017aaac',
        sig_op_count: 1,
        transaction_id: 'b67d1a1a3d146a8826c4c32e0460861513d8c3636ded1e968d336d698ae47c8f',
      },
    ],
    lock_time: 0,
    outputs: [
      {
        script_public_key_hex:
          '0000aa20c28342bf4c9233aecb39dd618d7a090a6e8945c53645a32ed986ce84cf8f503e87',
        script_public_key_version: 0,
        value_sompi: 50000000,
      },
      {
        script_public_key_hex:
          '00002071fb164d5bdfe0fb947a969d6a81abae083a456751fe797e4156a3cca02017aaac',
        script_public_key_version: 0,
        value_sompi: 49980000,
      },
    ],
    p2sh_address: 'kaspa:prpgxs4lfjfr8tkt88wkrrt6py9xaz29c5mytgewmxrvapx03agru9k77mh5s',
    payload_hex:
      'aa20c28342bf4c9233aecb39dd618d7a090a6e8945c53645a32ed986ce84cf8f503e2071fb164d5bdfe0fb947a969d6a81abae083a456751fe797e4156a3cca02017aaac',
    redeem_hex: '2071fb164d5bdfe0fb947a969d6a81abae083a456751fe797e4156a3cca02017aaac',
    stake_sompi: 50000000,
    subnetwork_id: '0000000000000000000000000000000000000000',
    version: 0,
  },
  inputs: [
    {
      amount_sompi: 100000000,
      index: 0,
      outpoint_index: 0,
      outpoint_tx: 'b67d1a1a3d146a8826c4c32e0460861513d8c3636ded1e968d336d698ae47c8f',
      sighash: '67817f6305edc4b45af38534a5ade801947cf5b09b6270059cb4871a3ada4222',
    },
  ],
  p2sh_address: 'kaspa:prpgxs4lfjfr8tkt88wkrrt6py9xaz29c5mytgewmxrvapx03agru9k77mh5s',
  redeem_kind: 'singlesig',
  redeem_script_hex: '2071fb164d5bdfe0fb947a969d6a81abae083a456751fe797e4156a3cca02017aaac',
  signer_xonly: '71fb164d5bdfe0fb947a969d6a81abae083a456751fe797e4156a3cca02017aa',
});

const OWNER_XONLY = LIVE_PREP.signer_xonly;

function verifyOpts(overrides = {}) {
  return {
    signerXonly: OWNER_XONLY,
    intendedRedeemHex: LIVE_PREP.redeem_script_hex,
    deployerAddress: DEPLOYER,
    stakeSompi: STAKE_SOMPI,
    ...overrides,
  };
}

describe('the browser and a live mainnet prepare-deploy agree byte for byte', () => {
  it('decodes the funding key out of the connected address, without reading the response', () => {
    // fundingKeyXonly checksums the address itself. Matching signer_xonly means the server derived
    // the redeem key from the same payload we did.
    expect(fundingKeyXonly(DEPLOYER)).toBe(OWNER_XONLY);
  });

  it('rebuilds the SAME redeem script the server locked the stake to', () => {
    expect(intendedDeployRedeemHex({ kind: 'singlesig' }, fundingKeyXonly(DEPLOYER)))
      .toBe(LIVE_PREP.redeem_script_hex);
  });

  it('rebuilds the SAME per-input sighash a real node-backed plan advertised', () => {
    // THE assertion. This digest is what a wallet signs; a node accepts the broadcast only if the
    // signature covers the transaction the node itself will hash.
    const local = deployLocalSighashes(LIVE_PREP, verifyOpts());
    expect(local).toEqual([LIVE_PREP.inputs[0].sighash]);
  });

  it('refuses the same plan when the advertised sighash is not the rebuilt one', () => {
    // Proving the check above can actually go red: flip one byte of what the server advertised and
    // the browser must refuse rather than sign it.
    const tampered = {
      ...LIVE_PREP,
      inputs: [{ ...LIVE_PREP.inputs[0], sighash: `00${LIVE_PREP.inputs[0].sighash.slice(2)}` }],
    };
    expect(() => deployLocalSighashes(tampered, verifyOpts()))
      .toThrow(/different transaction than the one it described/i);
  });

  it('refuses a plan whose lock output is not the covenant this browser built', () => {
    // A server answering a singlesig request with a lock to somebody else's script: the P2SH
    // output no longer hashes the redeem we built here, so the rebuild must refuse.
    const swapped = JSON.parse(JSON.stringify(LIVE_PREP));
    swapped.deploy_plan.outputs[0].script_public_key_hex =
      `0000aa20${'11'.repeat(32)}87`;
    expect(() => deployLocalSighashes(swapped, verifyOpts())).toThrow();
  });
});

// ── EVERY offered lock, not just the default one ────────────────────────────────────────────────
// The Build page used to post a hardcoded `{ kind: 'singlesig' }`, so one agreeing kind was the
// whole deploy surface. Now the picker can deploy four, and each compiles to different consensus
// bytes: a CheckLockTimeVerify clause, a CheckSequenceVerify clause, a Blake2b/EqualVerify clause.
// Each fixture below is a real mainnet plan captured from the live prepare-deploy on 2026-08-16
// for the same treasury UTXO, so the browser is held to the server's own bytes for all of them.
describe.each([
  ['timelock', { kind: 'timelock', lock_daa: 600000000 }],
  ['relative_timelock', { kind: 'relative_timelock', lock_daa: 1000 }],
  ['hashlock', { kind: 'hashlock', preimage_hex: 'ab'.repeat(32) }],
])('a live mainnet %s plan', (name, spec) => {
  const prep = LIVE_PLANS[name];

  it('is a lock this browser rebuilds byte for byte', () => {
    expect(intendedDeployRedeemHex(spec, fundingKeyXonly(DEPLOYER))).toBe(prep.redeem_script_hex);
  });

  it('is NOT the single-key script, so choosing it changed what Kaspa will enforce', () => {
    // The regression this whole change exists to prevent: a picker that shows four covenants and
    // deploys one.
    expect(prep.redeem_script_hex).not.toBe(LIVE_PREP.redeem_script_hex);
  });

  it('produces the same per-input sighash the server advertised', () => {
    const local = deployLocalSighashes(prep, {
      signerXonly: OWNER_XONLY,
      intendedRedeemHex: prep.redeem_script_hex,
      deployerAddress: DEPLOYER,
      stakeSompi: STAKE_SOMPI,
    });
    expect(local).toEqual([prep.inputs[0].sighash]);
  });

  it('is refused when the plan is bound to a DIFFERENT lock than the one configured', () => {
    // Cross-binding check: hand the verifier this plan while claiming the singlesig lock. The
    // P2SH output hashes a script we did not build, so it must refuse rather than sign.
    expect(() => deployLocalSighashes(prep, {
      signerXonly: OWNER_XONLY,
      intendedRedeemHex: LIVE_PREP.redeem_script_hex,
      deployerAddress: DEPLOYER,
      stakeSompi: STAKE_SOMPI,
    })).toThrow();
  });
});
