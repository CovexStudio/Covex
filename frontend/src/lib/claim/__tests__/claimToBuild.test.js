// grokbot2 CC-CLAIM (owner t238u): a covenant claimed in Build reaches the same Build state and the
// same handoff to Deploy as one compiled and funded in Build (release 2: compiled in Build, then
// Continue to deploy carries the claimed coin, as a funded handoff does).
import { describe, expect, it } from 'vitest';
import counter from './fixtures/compile-counter.json';
import { buildStateFromClaim, handoffCore } from '../claimToBuild.js';
import { handoffFrom, saveHandoff, saveDeployDraft, readBuildForDeploy, readHandoff, deployPathOf, buildClaimPath, claimPathOf } from '../publishHandoff.js';
import { buildProgressState } from '../../../components/BuildProgress.jsx';
import { contractName } from '../../../components/BuildContinue.jsx';

const SRC = `pragma silverscript ^0.1.0;
contract Counter(int init_count, byte[32] init_owner) {
    int count = init_count;
    byte[32] owner = init_owner;
    entry bump(sig s, int step) {
        require(checkSig(s, pubkey(owner)));
        require(step >= 1 && step <= 10);
        validateOutputState(0, State { count: count + step, owner: owner });
    }
}`;
const ARGS = [{ kind: 'int', value: 0, data: 0 }, { kind: 'bytes', value: Array(32).fill(17), data: Array(32).fill(17) }];
const compiled = { result: { ...counter, language: 'silverscript', constructor_args: ARGS }, stale: false };
const SCRIPT_HASH = counter.p2sh_script_hex.slice(4, 68);
const ADDRESS = 'kaspa:pr9kvnsdqetnaaq...counter';
const CID = 'cd'.repeat(32);
const GENESIS = 'ef'.repeat(32);

function memStore() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

// What Build saves after it compiles and funds this covenant (BuildCustomFund.send).
const fundedInBuild = () => handoffFrom({
  source: SRC, constructorArgs: compiled.result.constructor_args, redeemHex: counter.script_hex, scriptHash: SCRIPT_HASH,
  address: ADDRESS, covenantId: CID, genesisTxId: GENESIS, contract: contractName(compiled.result, SRC),
});

// What GET /claims/:key returns for the same covenant made elsewhere and claimed with its source.
const claimBody = (over = {}) => ({
  ok: true,
  key: SCRIPT_HASH,
  covenant_id: CID,
  latest_script_hex: counter.script_hex,
  coins: [{ tx_id: GENESIS, index: 0, value_sompi: 100000000 }],
  claim: {
    script_hash: SCRIPT_HASH, address: ADDRESS, redeem_hex: counter.script_hex, proof: 'source',
    source: SRC, constructor_args: ARGS, source_compile: { contract: 'Counter' },
    covenant_id: CID, genesis_tx_id: GENESIS, latest_coin: { tx_id: GENESIS, index: 0 }, claimer_address: 'kaspa:qme',
    ...over,
  },
});

describe('a claimed covenant lands in Build like a compiled and funded one', () => {
  it('loads the same source and constructor values into the editor', () => {
    const got = buildStateFromClaim(claimBody());
    expect(got.ok).toBe(true);
    expect(got.source).toBe(SRC);
    expect(got.values).toEqual({ init_count: '0', init_owner: '11'.repeat(32) });
    expect(got.contract).toBe('Counter');
  });

  it('saves the same handoff Build saves after a funding', () => {
    const got = buildStateFromClaim(claimBody());
    expect(handoffCore(got.handoff)).toEqual(handoffCore(fundedInBuild()));
    expect(got.handoff.claimed).toBe(true);
    expect(got.handoff.coin).toEqual({ tx_id: GENESIS, index: 0, redeem_hex: counter.script_hex });
  });

  it('shows the same Build steps and the same next step as a compiled covenant', () => {
    // Build tracks Write, Compile, Design UI, Fund, Publish (the pre release 2 design, restored on owner request t42u).
    // A claim loads the editor on the script stage and compiles, so the track is the compiled one.
    const viaCompile = buildProgressState({ source: SRC, compiled, stage: 'script' });
    const viaClaim = buildProgressState({ source: buildStateFromClaim(claimBody()).source, compiled, stage: 'script' });
    for (const k of ['reached', 'active', 'line']) expect(viaClaim[k]).toEqual(viaCompile[k]);
    expect(viaClaim.action).toEqual(viaCompile.action);
    expect(viaClaim.action).toBeNull();
    expect(viaClaim.reached).toBe(2);
  });

  it('a claimed plain script (no covenant id) also goes on to Deploy, not to a claim page', () => {
    const body = claimBody({ covenant_id: null, genesis_tx_id: null });
    body.covenant_id = null;
    const got = buildStateFromClaim(body);
    expect(got.handoff.covenant_id).toBe('');
    const store = memStore();
    saveHandoff(got.handoff, store);
    saveDeployDraft({ source: got.source, constructorArgs: ARGS, contract: got.contract }, store);
    expect(readBuildForDeploy(store).redeem_hex).toBe(counter.script_hex);
    expect(readHandoff(store).coin.tx_id).toBe(GENESIS);
  });

  it('Continue to deploy hands Deploy the same covenant with its coin', () => {
    const viaFund = memStore();
    saveHandoff(fundedInBuild(), viaFund);
    saveDeployDraft({ source: SRC, constructorArgs: ARGS, contract: 'Counter' }, viaFund);
    const viaClaim = memStore();
    saveHandoff(buildStateFromClaim(claimBody()).handoff, viaClaim);
    saveDeployDraft({ source: SRC, constructorArgs: ARGS, contract: 'Counter' }, viaClaim);
    const a = readBuildForDeploy(viaFund);
    const b = readBuildForDeploy(viaClaim);
    expect(handoffCore(b)).toEqual(handoffCore(a));
    expect(b.covenant_id).toBe(CID);
    expect(b.genesis_tx_id).toBe(GENESIS);
    expect(readHandoff(viaClaim).coin.tx_id).toBe(GENESIS);
    expect(deployPathOf(null)).toBe('/sandbox?step=fund');
  });

  it('a later coin of a claimed covenant is the one Deploy starts from', () => {
    const later = 'ab'.repeat(32);
    const got = buildStateFromClaim({ ...claimBody(), coins: [{ tx_id: later, index: 1, value_sompi: 5 }] });
    expect(got.handoff.coin).toMatchObject({ tx_id: later, index: 1 });
  });

  it('a key claim with no source asks for the source instead of loading an empty editor', () => {
    const got = buildStateFromClaim(claimBody({ source: null, constructor_args: null, proof: 'key' }));
    expect(got.ok).toBe(false);
    expect(got.needSource).toBe(true);
  });

  it('every claim link points at Build', () => {
    expect(buildClaimPath()).toBe('/sandbox#claim');
    expect(buildClaimPath('kaspa:pabc')).toBe('/sandbox?claim=kaspa%3Apabc#claim');
    expect(claimPathOf({ address: 'kaspa:pabc' })).toBe('/sandbox?claim=kaspa%3Apabc#claim');
  });
});
