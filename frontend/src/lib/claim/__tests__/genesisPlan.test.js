// the generic genesis of any compiled covenant (stateless P2SH and stateful KIP-20).
import { describe, expect, it } from 'vitest';
import vault from './fixtures/compile-vault.json';
import counter from './fixtures/compile-counter.json';
import { buildGenesisPlan, compileFacts, genesisBroadcastBodyFor, genesisCoinOf, genesisSignRequest, kasToSompi, kasText, MIN_CHANGE_SOMPI, MIN_GENESIS_SOMPI, needsCovenantBinding } from '../genesisPlan.js';
import { genesisCovenantId } from '../../gamePlay.js';
import { tightCallFee } from '../claimCall.js';

const XONLY = 'ab'.repeat(32);
const coin = (n, kas, extra = {}) => ({ txid: n.toString(16).padStart(64, '0'), index: 0, amount: BigInt(Math.round(kas * 1e8)), daa: '1000', address: 'kaspa:qtest', ...extra });

describe('compile facts', () => {
  it('refuses preview bytecode even when an otherwise valid redeem script is attached', () => {
    const compile = { ...vault, language: 'covex-dsl' };
    expect(() => compileFacts(compile)).toThrow(/preview only/);
    expect(() => buildGenesisPlan({ compile: { ...compile, p2sh_script_hex: null },
      amountSompi: kasToSompi('1'), coins: [coin(1, 5)], xonly: XONLY })).toThrow(/preview only/);
    expect(compileFacts({ ...vault, language: 'script' }).p2shHex).toBe(vault.p2sh_script_hex);
  });
  it('reads redeem, lock and state of a stateless and a stateful compile', () => {
    const v = compileFacts(vault);
    expect(v.stateful).toBe(false);
    expect(v.p2shHex).toBe(vault.p2sh_script_hex);
    const c = compileFacts(counter);
    expect(c.stateful).toBe(true);
    expect(c.stateSpan).toEqual({ offset: 1, len: 42 });
  });
  it('refuses a refused compile and a lock that does not match its script', () => {
    expect(() => compileFacts({ success: false })).toThrow(/Compile the covenant first/);
    expect(() => compileFacts({ ...vault, p2sh_script_hex: `aa20${'00'.repeat(32)}87` })).toThrow(/does not match/);
  });
  it('binds a stateful script and any script that reads covenant ids', () => {
    expect(needsCovenantBinding(compileFacts(counter), '')).toBe(true);
    expect(needsCovenantBinding(compileFacts(vault), 'entry a() { require(OpCovInputCount(x) == 1); }')).toBe(true);
    expect(needsCovenantBinding(compileFacts(vault), 'entry a(sig s) { require(checkSig(s, owner)); }')).toBe(false);
  });
});

describe('stateless genesis', () => {
  const plan = buildGenesisPlan({ compile: vault, source: 'x', amountSompi: kasToSompi('1'), coins: [coin(1, 5)], xonly: XONLY });
  it('pays the compiled lock as a plain P2SH output with no covenant binding', () => {
    expect(plan.bound).toBe(false);
    expect(plan.covenantId).toBe('');
    expect(plan.outputs[0]).toEqual({ value_sompi: '100000000', script_public_key_hex: vault.p2sh_script_hex });
    expect(plan.payloadHex).toBe('');
    expect(plan.p2shAddress).toMatch(/^kaspa:p/);
  });
  it('returns the rest to the wallet: input = amount + fee + change, exactly', () => {
    const fee = tightCallFee({ inputs: [], outputs: [{ script_public_key_hex: vault.p2sh_script_hex }], payload_hex: '' }, { walletInputs: 1, changeOutputs: 1 });
    expect(plan.feeSompi).toBe(fee);
    expect(plan.amountSompi + plan.feeSompi + plan.changeSompi).toBe(500000000n);
    expect(plan.outputs[1]).toEqual({ value_sompi: plan.changeSompi.toString(), script_public_key_hex: `20${XONLY}ac` });
  });
});

describe('stateful genesis', () => {
  const plan = buildGenesisPlan({ compile: counter, source: 'validateOutputState()', amountSompi: kasToSompi('0.5'), coins: [coin(2, 3)], xonly: XONLY });
  it('binds output 0 to the KIP-20 id computed from the first coin and the output', () => {
    expect(plan.bound).toBe(true);
    expect(plan.covenantId).toBe(genesisCovenantId(coin(2, 3).txid, 0, [[0, '50000000', counter.p2sh_script_hex]]));
    expect(plan.outputs[0].covenant).toEqual({ authorizing_input: 0, covenant_id: plan.covenantId });
    const tx = JSON.parse(plan.txJsonString);
    expect(tx.version).toBe(1);
    expect(tx.outputs[0].covenant).toEqual({ authorizingInput: 0, covenantId: plan.covenantId });
    expect(tx.payload.startsWith('aa20')).toBe(true);
    expect(tx.outputs[0].scriptPublicKey).toBe(`0000${counter.p2sh_script_hex}`);
  });
  it('costs more than the same lock created plain (it carries the script as payload)', () => {
    const args = { compile: vault, source: '', amountSompi: kasToSompi('0.5'), coins: [coin(2, 3)], xonly: XONLY };
    expect(buildGenesisPlan({ ...args, bind: 'bound' }).feeSompi > buildGenesisPlan({ ...args, bind: 'plain' }).feeSompi).toBe(true);
  });
  it('refuses to create a stateful script unbound', () => {
    expect(() => buildGenesisPlan({ compile: counter, amountSompi: kasToSompi('0.5'), coins: [coin(2, 3)], xonly: XONLY, bind: 'plain' })).toThrow(/has to be created as a covenant/);
  });
  it('gives the first coin of a created covenant for the claim', () => {
    expect(genesisCoinOf(plan, 'AA'.repeat(32))).toEqual({ tx_id: 'aa'.repeat(32), index: 0, value_sompi: 50000000, covenant_id: plan.covenantId });
  });
});

describe('amounts, change and coins', () => {
  const base = { compile: vault, source: '', xonly: XONLY };
  it('refuses an amount below the minimum and a missing wallet', () => {
    expect(() => buildGenesisPlan({ ...base, amountSompi: MIN_GENESIS_SOMPI - 1n, coins: [coin(1, 5)] })).toThrow(/at least 0\.2 KAS/);
    expect(() => buildGenesisPlan({ ...base, amountSompi: kasToSompi('1'), coins: [coin(1, 5)], xonly: '' })).toThrow(/Connect a wallet/);
  });
  it('says what is missing when the wallet is too poor or empty', () => {
    expect(() => buildGenesisPlan({ ...base, amountSompi: kasToSompi('1'), coins: [] })).toThrow(/no coin/);
    expect(() => buildGenesisPlan({ ...base, amountSompi: kasToSompi('1'), coins: [coin(1, 0.5)] })).toThrow(/Add KAS or lock less/);
  });
  it('never makes change below the floor: it takes a bigger coin or adds another', () => {
    const fee = tightCallFee({ inputs: [], outputs: [{ script_public_key_hex: vault.p2sh_script_hex }], payload_hex: '' }, { walletInputs: 1, changeOutputs: 1 });
    const just = kasToSompi('1') + fee + MIN_CHANGE_SOMPI - 1n; // one sompi short of clean change
    const small = { txid: '01'.repeat(32), index: 0, amount: just, daa: '1', address: 'a' };
    const bigger = coin(9, 4);
    const plan = buildGenesisPlan({ ...base, amountSompi: kasToSompi('1'), coins: [small, bigger] });
    expect(plan.coins.map((c) => c.txid)).toEqual([bigger.txid]);
    const merged = buildGenesisPlan({ ...base, amountSompi: kasToSompi('1'), coins: [small, coin(8, 0.3)] });
    expect(merged.coins).toHaveLength(2);
    expect(merged.changeSompi >= MIN_CHANGE_SOMPI).toBe(true);
    expect(merged.amountSompi + merged.feeSompi + merged.changeSompi).toBe(small.amount + coin(8, 0.3).amount);
    expect(() => buildGenesisPlan({ ...base, amountSompi: kasToSompi('1'), coins: [small] })).toThrow(/cannot make clean change/);
  });
  it('parses KAS text', () => {
    expect(kasToSompi('1.5')).toBe(150000000n);
    expect(kasToSompi('0.00000001')).toBe(1n);
    expect(kasToSompi('1.123456789')).toBe(null);
    expect(kasToSompi('abc')).toBe(null);
    expect(kasText(150000000n)).toBe('1.5');
  });
});

describe('signing and the check body', () => {
  const plan = buildGenesisPlan({ compile: counter, source: '', amountSompi: kasToSompi('0.5'), coins: [coin(2, 3)], xonly: XONLY });
  it('asks the wallet to sign every wallet input and describes the create', () => {
    const req = genesisSignRequest(plan, { game: 'Counter' });
    expect(req.inputIndexes).toEqual([0]);
    expect(req.options.signInputs).toEqual([{ index: 0, sighashType: 1 }]);
    expect(req.options.covexReview).toEqual({ entry: 'create', game: 'Counter', covenantId: plan.covenantId });
  });
  it('builds the check_only body with 41 <sig> 01 and carries the covenant binding', () => {
    const sig = 'c'.repeat(128);
    const body = genesisBroadcastBodyFor(plan, { signatures: [{ index: 0, signatureHex: sig }] }, { checkOnly: true, address: 'kaspa:qtest' });
    expect(body.check_only).toBe(true);
    expect(body.transaction.inputs[0].signatureScript).toBe(`41${sig}01`);
    expect(body.transaction.inputs[0].computeBudget).toBe(11);
    expect(body.transaction.outputs[0].covenant).toEqual({ authorizingInput: 0, covenantId: plan.covenantId });
    expect(body.transaction.outputs[0].scriptPublicKey).toEqual({ version: 0, scriptPublicKey: counter.p2sh_script_hex });
    expect(body.source_addresses).toEqual(['kaspa:qtest']);
    const send = genesisBroadcastBodyFor(plan, { signatures: [{ index: 0, signatureHex: sig }] }, { checkOnly: false });
    expect(send.check_only).toBeUndefined();
  });
  it('refuses when the wallet returns no signature', () => {
    expect(() => genesisBroadcastBodyFor(plan, { signatures: [] })).toThrow(/did not return a signature/);
  });
});

describe('OP2 genesis review binding', () => {
  const request = {compile:vault, amountSompi:kasToSompi('1'), coins:[coin(3,4)], xonly:XONLY};
  it('refuses release and compiler drift on a new approval while preserving existing inspection', () => {
    const changed = {...vault,compiler_id:'silverscript',compiler_sha256:'ab'.repeat(32)};
    expect(compileFacts(changed).redeemHex).toBe(vault.script_hex);
    for(const patch of [changed,{...vault,network:'other'},{...vault,compiler_id:'silverscript-latest'}]) {
      expect(() => buildGenesisPlan({...request,compile:patch})).toThrow(/review|compiler|network/i);
    }
  });
  it('rejects a stale byte interpretation, operation, network, program or fee before requesting approval', () => {
    const plan=buildGenesisPlan(request);
    expect(() => genesisSignRequest(plan)).not.toThrow();
    for(const patch of [{network:'other'},{reviewBinding:'changed'},{redeemHex:'51'},
      {operation:'spend'},{compilerIdentity:'changed'},{feeSompi:plan.feeSompi+1n},
      {txJsonString:plan.txJsonString+' '},{policy:'future'}]) {
      expect(() => genesisSignRequest({...plan,...patch})).toThrow(/review|compiler|network|policy/i);
    }
  });
});
