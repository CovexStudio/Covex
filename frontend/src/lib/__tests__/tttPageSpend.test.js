import { describe, expect, it, vi } from 'vitest';
import { redeemJoined, redeemSeeking } from '../tttMachine.js';
import { tttMatchFromRedeem } from '../tttLiveWalk.js';
import { planClaim, planMove, verifiedGridCoin, walletTxJson } from '../tttPageSpend.js';

function oldTable(stakeSompi = 2_500_000_000_000_002n, rakeSompi = 1n) {
  const xKey = new Uint8Array(32).fill(1);
  const oKey = new Uint8Array(32).fill(2);
  const first = redeemSeeking({ xKey, stakeSompi, rakeSompi, nowDaa: 1 });
  const joined = redeemJoined(first.state, oKey, 2);
  const txid = 'ab'.repeat(32);
  const match = tttMatchFromRedeem({ originTxId: txid, redeemHex: joined.redeem });
  const amount = stakeSompi * 2n + rakeSompi;
  const row = { txid, index: 0, scriptHex: joined.scriptHex, amountSompi: String(amount) };
  const utxos = [{ txid: '23'.repeat(32), index: 3, amountSompi: '100000000' }];
  const args = { fromAddress: match.x, redeemHex: match.redeemHex, utxos };
  return { match, row, amount, args };
}

describe('existing grid exits', () => {
  it('refuses a move or a claim valued from rounded display KAS', () => {
    const { match, row, amount, args } = oldTable();
    const rounded = BigInt(Math.round((match.stakeKas * 2 + match.rakeKas) * 1e8));
    expect(rounded).toBe(amount - 1n);
    const covenant = { ...row, amount: rounded };
    expect(() => planMove({ ...args, covenant, cell: 0, nowDaa: 3 })).toThrow(/grid amount/i);
    expect(() => planClaim({ ...args, covenant, nowDaa: 7000 })).toThrow(/grid amount/i);
  });

  it.each([
    [100_000_005n, 1n],
    [2_500_000_000_000_002n, 1n],
    [9_007_199_254_740_993n, 3n],
  ])('reconciles a move and timeout claim exactly for stake %s and rake %s', async (stake, rake) => {
    const { match, row, amount, args } = oldTable(stake, rake);
    const read = vi.fn(async () => [{ ...row, txid: 'cd'.repeat(32) }, row]);
    const covenant = await verifiedGridCoin(match, read);
    expect(read).toHaveBeenCalledWith(match.hostP2sh, 'mainnet', undefined, { fallback: false });
    expect(covenant.amount).toBe(amount);
    const move = planMove({ ...args, covenant, cell: 0, nowDaa: 3 });
    const claim = planClaim({ ...args, covenant, nowDaa: 7000 });
    for (const plan of [move, claim]) {
      const inputs = plan.inputs.reduce((sum, i) => sum + i.amountSompi, 0n);
      const outputs = plan.outputs.reduce((sum, o) => sum + o.valueSompi, 0n);
      expect(inputs).toBe(outputs + plan.fee);
      expect(JSON.parse(walletTxJson(plan)).inputs[0].utxo.amount).toBe(String(amount));
    }
    expect(move.outputs[0].valueSompi).toBe(amount);
    expect(claim.winSompi + claim.houseSompi).toBe(amount);
    expect(claim.houseSompi).toBe(rake + stake * 2n * 200n / 10_000n);
  });

  it('preserves every sompi across five marks and a winning claim', async () => {
    const { match, row, amount, args } = oldTable();
    let current = match;
    const verified = () => verifiedGridCoin(current, async () => [{
      ...row, txid: current.deployTx, scriptHex: current.scriptHex,
    }]);
    for (const [turn, cell] of [0, 3, 1, 4, 2].entries()) {
      const move = planMove({
        fromAddress: turn % 2 ? current.o : current.x,
        covenant: await verified(), redeemHex: current.redeemHex, cell, nowDaa: 3 + turn,
      });
      expect(move.inputs[0].amountSompi).toBe(amount);
      expect(move.outputs[0].valueSompi).toBe(amount);
      current = tttMatchFromRedeem({
        originTxId: match.hostTx, redeemHex: move.redeem, deployTx: String(turn + 1).repeat(64),
      });
    }
    const claim = planClaim({
      ...args, covenant: await verified(), redeemHex: current.redeemHex, nowDaa: 8,
    });
    expect(claim.winnerKey).toEqual(new Uint8Array(32).fill(1));
    expect(claim.winSompi + claim.houseSompi).toBe(amount);
    expect(claim.change + claim.fee).toBe(100_000_000n);
  });

  it('rejects a stale grid preview and conflicting, ambiguous or unavailable funding', async () => {
    const { match, row, amount } = oldTable();
    const read = vi.fn(async () => [row]);
    for (const stale of [{ scriptHex: '00' }, { stateHex: '00' }, { hostP2sh: 'kaspa:other' }]) {
      await expect(verifiedGridCoin({ ...match, ...stale }, read)).rejects.toThrow(/grid/i);
    }
    expect(read).not.toHaveBeenCalled();
    for (const rows of [
      [], [row, row], [{ ...row, txid: 'cd'.repeat(32) }], [{ ...row, index: 1 }],
      [{ ...row, amountSompi: String(amount - 1n) }], [{ ...row, amountSompi: null }],
      [{ ...row, scriptHex: '00' }], [{ ...row, reorged: true }], [{ ...row, isCoinbase: true }],
    ]) {
      await expect(verifiedGridCoin(match, async () => rows)).rejects.toThrow(/grid/i);
    }
    await expect(verifiedGridCoin(match, async () => { throw new Error('offline'); })).rejects.toThrow();
  });
});
