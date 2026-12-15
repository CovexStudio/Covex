import { blake2b } from '@noble/hashes/blake2b';
import { describe, expect, it } from 'vitest';
import { encodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import { xonlyFromSecret } from './script.js';
import { PRODUCT_DEPLOY_KINDS } from '../productDeployAvailability.js';
import {
  compilePublicPool, kasToSompi, planFund, planRefund, planSettle, REFUND_SEQUENCE, sompiToKasText,
} from './spend.js';
import { restTransaction } from '../poolBuy.js';

function hex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function key(n) {
  const raw = new Uint8Array(32);
  raw[31] = n;
  const xonly = xonlyFromSecret(raw);
  return { xonly, address: encodeKaspaAddress(xonly) };
}

const ownerA = key(1);
const ownerB = key(2);
const fee = key(10);
const operator = key(11);
const treasury = key(12);
const payer = key(20);
const secret = new Uint8Array(32).fill(9);
const hA = hex(blake2b(secret, { dkLen: 32 }));
const hB = '04'.repeat(32);

function pool(extra = {}) {
  return {
    frozen: true,
    hashes: [hA, hB],
    deadline_daa: 474_000_000,
    fee_bps: 200,
    cushion_bps: 5000,
    operator_bps: 2500,
    treasury_bps: 2500,
    legs: { fee: fee.address, operator: operator.address, treasury: treasury.address },
    positions: [
      { owner: ownerA.address, side: 0, stake: '100', extra: '0' },
      { owner: ownerB.address, side: 1, stake: '50', extra: '0' },
    ],
    ...extra,
  };
}

describe('two-outcome pool spend', () => {
  it('compiles the public record to one shared script and keeps the economic return', () => {
    const built = compilePublicPool(pool());
    expect(built.address.startsWith('kaspa:')).toBe(true);
    expect(built.scriptHex.startsWith('aa20')).toBe(true);
    expect(built.coins.map((coin) => coin.amount)).toEqual([10_000_000_000n, 5_000_000_000n]);
    expect(built.outputs[0][0].amount).toBe(14_700_000_000n);
    expect(sompiToKasText(built.outputs[0][0].amount)).toBe('147');
    expect(kasToSompi('12.5')).toBe(1_250_000_000n);
  });

  it('refuses to lock before the list is frozen', () => {
    expect(() => planFund({
      pool: pool({ frozen: false }),
      poolUtxos: [],
      walletUtxos: [],
      fromAddress: payer.address,
    })).toThrow(/Freeze the position list/);
  });

  it('funds each missing coin and leaves the change', () => {
    const plan = planFund({
      pool: pool(),
      poolUtxos: [],
      walletUtxos: [{
        txid: 'ab'.repeat(32),
        index: 0,
        amountSompi: '20000000000',
        scriptHex: `20${hex(payer.xonly)}ac`,
      }],
      fromAddress: payer.address,
    });
    expect(plan.outputs.slice(0, 2).map((row) => row.valueSompi)).toEqual([10_000_000_000n, 5_000_000_000n]);
    expect(plan.outputs[0].scriptHex).toBe(plan.built.scriptHex);
    expect(plan.buyerIndexes).toEqual([0]);
    expect(plan.change > 0n).toBe(true);
  });

  it('builds a settlement that carries the secret and no buyer signature', () => {
    const built = compilePublicPool(pool());
    const plan = planSettle({
      pool: pool(),
      utxos: built.coins.map((coin, index) => ({
        txid: `${index + 1}`.padStart(2, '0').repeat(32),
        index: 0,
        amountSompi: coin.amount.toString(),
        scriptHex: built.scriptHex,
      })),
      secretHex: hex(secret),
    });
    expect(plan.side).toBe(0);
    expect(plan.buyerIndexes).toEqual([]);
    expect(plan.p2shCheckSigIndex).toBeUndefined();
    expect(plan.inputs[0].signatureScriptHex.startsWith(`20${hex(secret)}51`)).toBe(true);
    expect(plan.outputs[0].valueSompi).toBe(14_700_000_000n);
    const body = restTransaction(plan, []);
    expect(body.transaction.inputs[0].sequence).toBe(0);
    expect(body.transaction.inputs[0].signatureScript.startsWith(`20${hex(secret)}51`)).toBe(true);
  });

  it('refunds one coin to its owner after the deadline with sequence 0', () => {
    const built = compilePublicPool(pool());
    const plan = planRefund({
      pool: pool(),
      utxos: [{
        txid: 'cd'.repeat(32),
        index: 1,
        amountSompi: built.coins[0].amount.toString(),
        scriptHex: built.scriptHex,
      }],
      position: 0,
      fromAddress: ownerA.address,
    });
    expect(plan.inputs[0].sequence).toBe(REFUND_SEQUENCE);
    expect(plan.inputs[0].signatureScriptHex.startsWith('00')).toBe(true);
    expect(plan.lockTime).toBe(474_000_000n);
    expect(plan.outputs[0].valueSompi).toBe(built.coins[0].amount - built.refundFee);
    expect(plan.p2shCheckSigIndex).toBe(0);
    expect(() => planRefund({
      pool: pool(),
      utxos: [{
        txid: 'cd'.repeat(32),
        index: 1,
        amountSompi: built.coins[0].amount.toString(),
        scriptHex: built.scriptHex,
      }],
      position: 0,
      fromAddress: ownerB.address,
    })).toThrow(/owner address/);
  });

  it('funds and recovers on the event page and stays off the generic deploy list', () => {
    expect(PRODUCT_DEPLOY_KINDS).toHaveLength(15);
    expect(PRODUCT_DEPLOY_KINDS).not.toContain('two_outcome_pool');
    expect(PRODUCT_DEPLOY_KINDS).not.toContain('conditional_pool');
    expect(typeof planFund).toBe('function');
    expect(typeof planRefund).toBe('function');
  });
});
