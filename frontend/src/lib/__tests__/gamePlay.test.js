import { describe, it, expect } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { signPsktWithKey, previewSignPskt } from '../../wallet/ext/signPskt.js';
import fixture from './gamePlay.fixture.json';
import {
  GAME_FUNDING_INPUTS, GAME_CREATE_SIGNING, NETWORK_FEE_SOMPI, estimateSpendFee, walletCoins, pickCoin, genesisRequest, genesisBroadcastBody,
  spendRequest, spendBroadcastBody, ticMoveState, ticClaimOutputs, ticSpendRequest, plainBroadcastBody, planNeedsSignature, p2pkScript,
} from '../gamePlay.js';

// BIP340 public test vectors only (vector 0 secret 3, vector 1). No real key is used.
const SK0 = new Uint8Array(32); SK0[31] = 3;
const PK0 = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
const SK1 = Uint8Array.from(Buffer.from('b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef', 'hex'));
const PK1 = 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659';
const clone = (x) => JSON.parse(JSON.stringify(x));

describe('game play through the wallet', () => {
  it('funding inputs on after the engine gate check (owner t22s1)', () => {
    expect(GAME_FUNDING_INPUTS).toBe(true);
    expect(GAME_CREATE_SIGNING).toBe(true);
  });

  it('reads only coins paying to the wallet key and picks exact or covering coins', () => {
    const rows = [
      { address: 'kaspa:x', outpoint: { transactionId: 'aa'.repeat(32), index: 1 }, utxoEntry: { amount: '100000000', blockDaaScore: '5', isCoinbase: false, scriptPublicKey: { scriptPublicKey: p2pkScript(PK0), version: 0 } } },
      { address: 'kaspa:x', outpoint: { transactionId: 'bb'.repeat(32), index: 0 }, utxoEntry: { amount: '300000000', blockDaaScore: '5', isCoinbase: false, scriptPublicKey: { scriptPublicKey: p2pkScript(PK0), version: 0 } } },
      { address: 'kaspa:y', outpoint: { transactionId: 'cc'.repeat(32), index: 0 }, utxoEntry: { amount: '900000000', blockDaaScore: '5', isCoinbase: false, scriptPublicKey: { scriptPublicKey: 'aa20' + '11'.repeat(32) + '87', version: 0 } } },
    ];
    const coins = walletCoins(rows, PK0);
    expect(coins).toHaveLength(2);
    expect(pickCoin(coins, 100000000, { exact: true }).txid).toBe('aa'.repeat(32));
    expect(pickCoin(coins, 150000000).txid).toBe('bb'.repeat(32));
    expect(pickCoin(coins, 500000000)).toBeNull();
  });

  it('rebuilds the create transaction byte for byte with the server engine and signs it', () => {
    const prep = fixture.prep;
    const f = prep.funding;
    const coin = { txid: f.outpoint_hex, index: f.outpoint_index, amount: BigInt(f.input_amount), daa: String(f.block_daa_score), address: null };
    const req = genesisRequest(prep, coin, PK0, { game: 'Tic tac toe' });
    expect(req.covenantId).toBe(prep.plan.covenant_id);
    expect(req.options.covexReview).toMatchObject({ entry: 'create', covenantId: prep.plan.covenant_id, feeBps: 200 });
    const signed = signPsktWithKey({ ...req, privateKey: SK0 });
    const digest = previewSignPskt(req).digests[0].sighashHex;
    expect(digest).toBe(prep.plan.sighash);
    expect(schnorr.verify(signed.signatures[0].signatureHex, digest, PK0)).toBe(true);
    // Keep the historical signature vector. Its old 10,000 sompi fee is no
    // longer relayable, so exercise actual assembly with a freshly signed fee.
    expect(() => genesisBroadcastBody(req.txJsonString, signed)).toThrow(/at least 1152400 sompi/);
    const updated = JSON.parse(req.txJsonString);
    updated.outputs[1].value = String(f.input_amount - f.stake_sompi - NETWORK_FEE_SOMPI);
    const txJsonString = JSON.stringify(updated);
    expect(() => genesisBroadcastBody(txJsonString, signed)).toThrow(/did not verify/);
    const funded = signPsktWithKey({ ...req, txJsonString, privateKey: SK0 });
    const body = genesisBroadcastBody(txJsonString, funded, { checkOnly: true, address: 'kaspa:qtest' });
    expect(body.check_only).toBe(true);
    expect(body.transaction.inputs[0].signatureScript).toMatch(/^41[0-9a-f]{128}01$/);
    expect([body.transaction.inputs[0].sigOpCount, body.transaction.inputs[0].computeBudget]).toEqual([0, 11]);
    expect(body.transaction.outputs[0].covenant).toEqual({ authorizingInput: 0, covenantId: prep.plan.covenant_id });
    expect(body.transaction.outputs[1].amount).toBe(updated.outputs[1].value);
    expect(body.source_addresses).toEqual(['kaspa:qtest']);
  });

  it('refuses to sign a create whose rebuilt sighash differs from the server', () => {
    const prep = clone(fixture.prep);
    prep.funding.change_sompi -= 1;
    const f = prep.funding;
    const coin = { txid: f.outpoint_hex, index: 0, amount: BigInt(f.input_amount), daa: String(f.block_daa_score), address: null };
    expect(() => genesisRequest(prep, coin, PK0)).toThrow(/does not match the server engine/);
  });

  it('builds a join with the exact deposit coin, a fee coin and change, signed by the joiner only', () => {
    const plan = clone(fixture.join);
    plan.inputs[0].compute_budget = 2000; // the prepare routes add this per input (WV1 CLAIM 2)
    const exact = { txid: '11'.repeat(32), index: 0, amount: 100000000n, daa: '7', address: 'kaspa:qj' };
    const fee = { txid: '22'.repeat(32), index: 3, amount: 500000000n, daa: '7', address: 'kaspa:qj' };
    const req = spendRequest(plan, { coins: [exact, fee], xonly: PK1, coinCovenantId: fixture.prep.plan.covenant_id, game: 'Tic tac toe' });
    expect(req.options.signInputs.map((s) => s.index)).toEqual([1, 2]);
    const tx = JSON.parse(req.txJsonString);
    expect(tx.inputs[1].utxo.amount).toBe('100000000');
    expect(tx.outputs.map((o) => o.value)).toEqual(['200000000', String(500000000 - estimateSpendFee(plan, { extraInputs: 2 }))]);
    const signed = signPsktWithKey({ ...req, privateKey: SK1 });
    const body = spendBroadcastBody(plan, signed, { txJsonString: req.txJsonString, xonly: PK1, address: 'kaspa:qj' });
    expect(body.check_only).toBe(true);
    expect(body.transaction.inputs).toHaveLength(3);
    expect(body.transaction.inputs[0].computeBudget).toBe(2000);
    expect(body.transaction.inputs.slice(1).map((i) => [i.sigOpCount, i.computeBudget])).toEqual([[0, 11], [0, 11]]);
    expect(body.transaction.inputs[2].signatureScript).toMatch(/^41[0-9a-f]{128}01$/);
    expect(body.source_addresses).toEqual(['', 'kaspa:qj', 'kaspa:qj']);
    expect(body.transaction.outputs[0].covenant.covenantId).toBe(fixture.prep.plan.covenant_id);
  });

  it('mirrors the tic tac toe script for moves, wins and draws', () => {
    const st = { phase: 1, turn: 1, moves: 4, winner: 0, c0: 1, c1: 1, c2: 0, c3: 2, c4: 2, c5: 0, c6: 0, c7: 0, c8: 0 };
    expect(ticMoveState(st, 2)).toEqual({ phase: 2, turn: 1, moves: 5, winner: 1, c2: 1 });
    expect(ticMoveState(st, 8)).toEqual({ phase: 1, turn: 2, moves: 5, winner: 0, c8: 1 });
    expect(() => ticMoveState(st, 0)).toThrow(/taken/);
    const full = { phase: 1, turn: 1, moves: 8, winner: 0, c0: 1, c1: 2, c2: 1, c3: 1, c4: 2, c5: 2, c6: 2, c7: 1, c8: 0 };
    expect(ticMoveState(full, 8)).toMatchObject({ phase: 2, winner: 3, moves: 9 });
  });

  it('claims inside the script limits: draw keeps the fee, each pays half', () => {
    const UNIT = 1000000, FEE_CAP = 5000000;
    const st = { amount: 100, fee_bps: 200, winner: 3, x_pk: PK0, o_pk: PK1 };
    const c = ticClaimOutputs(st);
    const back = 100 * UNIT - 2 * UNIT;
    expect(c.successorValue).toBe(4 * UNIT);
    for (const o of c.outputs) expect(o.value_sompi).toBeLessThanOrEqual(back);
    expect(c.outputs[0].value_sompi + c.outputs[1].value_sompi + FEE_CAP).toBeGreaterThanOrEqual(2 * back);
    const win = ticClaimOutputs({ ...st, winner: 2 });
    expect(win.successorValue).toBe(4 * UNIT);
    expect(win.outputs[0].script_public_key_hex).toBe(p2pkScript(PK1));
    expect(win.outputs[0].value_sompi + FEE_CAP).toBeGreaterThanOrEqual(196 * UNIT);
    const free = ticClaimOutputs({ ...st, fee_bps: 0 });
    expect(free.nextState).toBeNull();
  });

  it('builds prepare requests from a chain row and sends claims without any wallet', () => {
    const row = { covenant_id: 'ab'.repeat(32), redeem_hex: '00', current_coin: { tx_id: 'cd'.repeat(32), index: 0, value_sompi: 200000000 }, state: { phase: 2, amount: 100, fee_bps: 200, winner: 1, turn: 1, x_pk: PK0, o_pk: PK1 } };
    const claim = ticSpendRequest(row, 'claim');
    expect(claim.path).toBe('prepare-move');
    expect(claim.body.next_state).toEqual({ phase: 3 });
    const plan = { tx_version: 1, inputs: [{ previous_outpoint: { transaction_id: 'cd'.repeat(32), index: 0 }, value_sompi: 200000000, signature_script_hex: '00', sig_slots: [] }], outputs: [{ value_sompi: 4000000, script_public_key_hex: 'aa', covenant: { authorizing_input: 0, covenant_id: 'ab'.repeat(32) } }] };
    expect(planNeedsSignature(plan)).toBe(false);
    expect(() => plainBroadcastBody(plan)).toThrow(/compute budget/);
    plan.inputs[0].compute_budget = 1500;
    expect(plainBroadcastBody(plan).transaction.outputs[0].covenant).toEqual({ authorizingInput: 0, covenantId: 'ab'.repeat(32) });
  });
});

describe('exact coin split before a tic tac toe join (step 1)', () => {
  const X = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
  const coin = (amount, i = 0) => ({ txid: String(i).padStart(2, '0').repeat(32), index: i, amount: BigInt(amount), daa: '10', address: null });
  it('uses the exact coin and a fee coin when the wallet has both', async () => {
    const { planJoinCoins } = await import('../gamePlay.js');
    const r = planJoinCoins([coin(100000000, 1), coin(20000000, 2)], 100000000);
    expect(r.ready).toBe(true);
    expect(r.exact.index).toBe(1);
    expect(r.fee.index).toBe(2);
  });
  it('asks for a split from a coin that covers the amount, the fee and the change floor', async () => {
    const { planJoinCoins, SPLIT_MIN_CHANGE_SOMPI, NETWORK_FEE_SOMPI: FEE } = await import('../gamePlay.js');
    expect(planJoinCoins([coin(100000000, 1)], 100000000).ready).toBe(false);
    expect(planJoinCoins([coin(100000000 + FEE + SPLIT_MIN_CHANGE_SOMPI, 3)], 100000000).split.index).toBe(3);
    expect(planJoinCoins([coin(110000000, 4)], 100000000).split).toBe(null);
  });
  it('builds a version 1 split whose two outputs pay this wallet: the exact amount, then change', async () => {
    const { splitRequest } = await import('../gamePlay.js');
    const req = splitRequest(coin(500000000, 5), 100000000, X, { game: 'Tic tac toe' });
    const tx = JSON.parse(req.txJsonString);
    expect(tx.version).toBe(1);
    expect(tx.payload).toBe('');
    expect(tx.inputs[0].sigOpCount).toBe(0);
    expect(tx.inputs[0].computeBudget).toBe(11);
    expect(tx.outputs.map((o) => o.value)).toEqual(['100000000', '397500000']);
    expect(new Set(tx.outputs.map((o) => o.scriptPublicKey))).toEqual(new Set([`000020${X}ac`]));
    expect(() => splitRequest(coin(110000000, 6), 100000000, X)).toThrow();
  });
});

describe('event deposits (price_event, guess_cent)', () => {
  const coin = (amount, i = 0) => ({ txid: String(i).padStart(2, '0').repeat(32), index: i, amount: BigInt(amount), daa: '10', address: null });
  it('reads a USD guess as cents and KAS as units of 0.01', async () => {
    const { usdToCents, kasToUnits } = await import('../gamePlay.js');
    expect(usdToCents('0.12')).toBe(12);
    expect(usdToCents('1.5')).toBe(150);
    expect(usdToCents('0.123')).toBe(null);
    expect(kasToUnits('2.5')).toBe(250);
    expect(kasToUnits('-1')).toBe(null);
  });
  it('pays a deposit from an exact coin or one that leaves change of at least 0.2 KAS', async () => {
    const { depositCoin } = await import('../gamePlay.js');
    const need = 100 * 1000000 + 50000000 + 3500000;
    expect(depositCoin([coin(need, 1)], 100).coin.index).toBe(1);
    expect(depositCoin([coin(need + 1000, 2)], 100).coin).toBe(null);
    expect(depositCoin([coin(need + 1000, 2), coin(need + 20000000, 3)], 100).coin.index).toBe(3);
  });
  it('builds the prepare-deposit body from the chain row', async () => {
    const { eventDepositBody } = await import('../gamePlay.js');
    const row = { covenant_id: 'cd'.repeat(32), redeem_hex: 'aa', current_coin: { tx_id: 'ef'.repeat(32), index: 0, value_sompi: 20000000 } };
    expect(eventDepositBody(row, { choice: 1, units: 150, xonly: 'ab'.repeat(32) })).toEqual({
      covenant_id: 'cd'.repeat(32), coin_tx_id: 'ef'.repeat(32), coin_index: 0, coin_value_sompi: 20000000, redeem_hex: 'aa', choice: 1, amount: 150, owner_pk_hex: 'ab'.repeat(32),
    });
  });
});

