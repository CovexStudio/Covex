import { describe, it, expect } from 'vitest';
import fx from './tableCoins.fixture.json';
import { openedByMe, tableContract, openingCoin } from '../tableCoins.js';
import { planInput, planOutput } from '../platform/covenantKit.js';
import { lockOf } from '../platform/manageHelpers.js';
import { cleanPlan, chooseFunding, feeFor } from '../platform/txSign.js';

const OPENER = 'f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb';

function cancelPlan(budget = 40) {
  const [row] = openedByMe({ templates: [fx.template] }, OPENER);
  const contract = tableContract(fx.family_open);
  const coin = openingCoin(row, { utxoEntry: { amount: '70000000', blockDaaScore: '600000000' } });
  const input = planInput(contract, coin, 'cancel', {}, { budget, signer: OPENER });
  // The form prefills the output as the coin minus 0.02 KAS.
  const outputs = [planOutput(lockOf('me', OPENER), 70000000 - 2000000)];
  return cleanPlan({ inputs: [input], outputs }, OPENER);
}

describe('chess opening cancel on /studio/manage: wallet coins must be read for the fee (owner)', () => {
  it('the real fee of the cancel is more than the 0.02 KAS the form keeps back', () => {
    const plan = cancelPlan();
    expect(feeFor(plan, 0)).toBeGreaterThan(2000000n);
  });
  it('with no wallet coins read, the check wrongly says the wallet is short', () => {
    expect(() => chooseFunding(cancelPlan(), [])).toThrow(/does not hold enough KAS/);
  });
  it('with the wallet coins read, one wallet coin pays the fee difference and change goes back', () => {
    const plan = cancelPlan();
    const wallet = [{ txid: 'ab'.repeat(32), index: 0, amount: 2_755_000_000n, daa: '600000000', address: null }];
    const f = chooseFunding(plan, wallet);
    expect(f.coins).toHaveLength(1);
    const inSum = 70000000n + f.coins[0].amount;
    const outSum = 68000000n + f.change;
    expect(inSum - outSum).toBe(f.fee);
    expect(f.fromWallet).toBeGreaterThan(0n);
    expect(f.fromWallet).toBeLessThan(20_000_000n);
  });
});
