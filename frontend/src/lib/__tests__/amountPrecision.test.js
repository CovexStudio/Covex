import { describe, expect, it } from 'vitest';
import { buildGenesisPlan, genesisCoinOf, kasToSompi, reviewGenesisAmounts } from '../claim/genesisPlan.js';
import { tightCallFee } from '../claim/claimCall.js';
import vault from '../claim/__tests__/fixtures/compile-vault.json';
import { deployDebitQuote, exactKasFromSompi, fundingAmount } from '../deployQuote.js';
import { plainAmount } from '../platform/plainAmount.js';
import { formatKasPrice, readTierQuote, tierPriceWords } from '../tierQuote.js';

const xonly = 'ab'.repeat(32);
const funding = (amount, stake = 125000000n) => buildGenesisPlan({
  compile: vault, amountSompi: stake, xonly,
  coins: [{ txid: '12'.repeat(32), index: 0, amount }],
});
const plan = {
  fee_sompi: '100000',
  inputs: [{ amount_sompi: '200000000' }],
  outputs: [{ value_sompi: '125000000' }, { value_sompi: '74900000' }],
};

describe('exact amounts and independent debit checks', () => {
  it('accepts one sompi and the uint64 limit without silently rounding', () => {
    expect(kasToSompi('0.00000001')).toBe(1n);
    expect(kasToSompi('184467440737.09551615')).toBe(2n ** 64n - 1n);
    for (const invalid of ['184467440737.09551616', '0.000000010', '1e-8', '-0', true, ['1'], 0.1]) {
      expect(kasToSompi(invalid)).toBeNull();
    }
    expect(() => fundingAmount(0.5)).toThrow();
    expect(() => exactKasFromSompi(2n ** 64n)).toThrow();
  });

  it('preserves one sompi beyond safe JS integers through the genesis coin record', () => {
    const s = 9007199254740993n;
    const p = funding(s + 200000000n, s);
    expect(genesisCoinOf(p, '12'.repeat(32)).value_sompi).toBe(String(s));
    expect(() => funding(s + 200000000n, Number(s))).toThrow();
  });

  it('reports the locked coin, change, network charge and net wallet debit separately', () => {
    expect(deployDebitQuote(plan, '125000000')).toMatchObject({
      stakeSompi: '125000000', platformSompi: '0', changeSompi: '74900000',
      feeSompi: '100000', debitSompi: '125100000',
    });
  });

  it('never counts an unreviewed output as change or accepts a dishonest fee with change', () => {
    expect(() => deployDebitQuote({ ...plan, outputs: [...plan.outputs, { value_sompi: '1' }] }, 125000000)).toThrow();
    expect(() => deployDebitQuote({ ...plan, fee_sompi: '100001' }, 125000000)).toThrow();
    expect(() => deployDebitQuote({ ...plan, fee_sompi: '99999' }, 125000000)).toThrow();
    expect(() => deployDebitQuote({ ...plan, inputs: [{ amount_sompi: ['200000000'] }] }, 125000000)).toThrow();
  });

  it('prices a genuine no-change output using the one-output shape', () => {
    const shape = { outputs: [{ script_public_key_hex: vault.p2sh_script_hex }] };
    const exact = tightCallFee(shape, { walletInputs: 1, changeOutputs: 0 });
    const withChange = tightCallFee(shape, { walletInputs: 1, changeOutputs: 1 });
    const p = funding(125000000n + exact);
    expect(p.feeSompi).toBe(exact);
    expect(p.changeSompi).toBe(0n);
    expect(p.tx.outputs).toHaveLength(1);
    expect(() => funding(125000000n + withChange)).toThrow();
  });

  it('reads large payout literals and tiny percentages without rounding them', () => {
    expect(plainAmount('9007199254740993')).toBe('90071992.54740993 KAS');
    expect(plainAmount('9007199254740993 - 9007199254740992')).toBe('1');
    expect(plainAmount('stake / 100000000')).toBe('0.000001 percent of the stake');
    expect(plainAmount('stake / 3')).toContain('divided by');
  });

  it('reads the canonical string price, rejects conflicting prices, and avoids exponent notation', () => {
    const read = fields => readTierQuote({ tiers: [{ name: 'PRO', ...fields }] }).byName.PRO;
    expect(formatKasPrice(1e-8)).toBe('0.00000001');
    expect(read({ price_kas: 2, price_sompi: 1 }).priceKas).toBeNull();
    expect(read({ price_kas: 1e-9 }).priceKas).toBeNull();
    const precise = read({ price_kas_exact: '90071992.54740993', price_sompi_exact: '9007199254740993' });
    expect(tierPriceWords(precise).sendLine).toBe('Send exactly 90071992.54740993 KAS');
    expect(read({ price_kas_exact: '1.00000001', price_sompi_exact: '100000000' }).priceKas).toBeNull();
  });
});

describe('reconciling the exact unsigned transaction', () => {
  const started = funding(200000000n);
  const review = tx => reviewGenesisAmounts(JSON.stringify(tx), { ...started, xonly });
  it('rejects a one-sompi change, foreign change lock, missing input, or unrecognized output', () => {
    expect(review(JSON.parse(started.txJsonString))).toMatchObject({ debitSompi: 125000000n + started.feeSompi });
    for (const edit of [
      t => { t.outputs[1].value = String(BigInt(t.outputs[1].value) + 1n); },
      t => { t.outputs[1].scriptPublicKey = '000020' + '11'.repeat(32) + 'ac'; },
      t => { t.outputs[0].value = String(BigInt(t.outputs[0].value) - 1n); },
      t => { t.inputs[0].utxo.amount = '199999999'; },
      t => { t.inputs[0].index += 1; },
      t => { t.inputs.pop(); },
      t => { t.outputs.push({ ...t.outputs[1], value: '1' }); },
    ]) {
      const altered = JSON.parse(started.txJsonString);
      edit(altered);
      expect(() => review(altered)).toThrow(/review/i);
    }
  });

  it('rejects a mutation to the independently rebuilt output even with a matching planner total', () => {
    const rebuilt = { inputs: [{}], outputs: [{ amount: '125000000' }, { amount: '74900001' }] };
    expect(() => deployDebitQuote(plan, '125000000', rebuilt)).toThrow(/changed/i);
  });

  it('cross-checks 256 generated values against an independent unsigned accounting sum', () => {
    let seed = 0x434f564558n;
    for (let i = 0; i < 256; i++) {
      seed = (seed * 6364136223846793005n + 1n) & ((1n << 64n) - 1n);
      const stake = 20000000n + seed % 100000000000000000n;
      const available = stake + 6000000n + (seed >> 42n);
      const p = funding(available, stake);
      const wire = JSON.parse(p.txJsonString);
      const returned = wire.outputs.filter(o => o.scriptPublicKey === '000020' + xonly + 'ac')
        .reduce((n, o) => n + BigInt(o.value), 0n);
      const paid = wire.outputs.reduce((n, o) => n + BigInt(o.value), 0n);
      expect(p.debitSompi).toBe(available - returned);
      expect(p.changeSompi).toBe(returned);
      expect(p.feeSompi).toBe(available - paid);
      expect(p.platformSompi).toBe(0n);
      expect(kasToSompi(exactKasFromSompi(stake))).toBe(stake);
    }
  });
});
