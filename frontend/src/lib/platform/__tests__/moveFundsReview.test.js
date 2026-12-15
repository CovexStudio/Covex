// The host payment review says plainly when a step moves funds out of the event's coins to wallets.
import { describe, it, expect } from 'vitest';
import { cleanPlan, chooseFunding, summarize } from '../txSign.js';
import { p2shSpkHex, p2pkSpkHex, hexToBytes } from '../codec.js';

const ME = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const vaultSpk = p2shSpkHex(hexToBytes('5175'));
const coin = (value, extra = {}) => ({ previous_outpoint: { transaction_id: '11'.repeat(32), index: 0 }, redeem_hex: '5175', signature_script_hex: '51', value_sompi: String(value), compute_budget: 1, sequence: 0, daa_score: '5', ...extra });
const summ = (raw, wallet = []) => { const p = cleanPlan(raw, ME); return summarize(p, chooseFunding(p, wallet), ME); };

describe('review: moves funds', () => {
  it('flags a step that pays wallets out of event coins and takes nothing from the wallet', () => {
    const s = summ({ entry: 'x', inputs: [coin(500_000_000)], outputs: [{ script_public_key_hex: vaultSpk, value_sompi: '200000000' }, { script_public_key_hex: p2pkSpkHex(ME), value_sompi: '297000000' }] });
    expect(s.movesFunds).toBe(true);
    expect(s.outToWallets).toBe(297_000_000n);
    expect(s.fromWallet).toBe(0n);
  });
  it('flags a payout to other wallets too', () => {
    const s = summ({ entry: 'x', inputs: [coin(500_000_000)], outputs: [{ script_public_key_hex: p2pkSpkHex(OTHER), value_sompi: '300000000' }, { script_public_key_hex: p2pkSpkHex(ME), value_sompi: '197000000' }] });
    expect(s.movesFunds).toBe(true);
    expect(s.outToWallets).toBe(497_000_000n);
  });
  it('does not flag a step that only moves a coin to another coin', () => {
    const s = summ({ entry: 'x', inputs: [coin(500_000_000)], outputs: [{ script_public_key_hex: vaultSpk, value_sompi: '497000000' }] });
    expect(s.movesFunds).toBe(false);
    expect(s.outToWallets).toBe(0n);
  });
  it('does not flag a payment the wallet makes into an event coin', () => {
    const s = summ({ entry: 'x', inputs: [], outputs: [{ script_public_key_hex: vaultSpk, value_sompi: '200000000', covenant: { genesis: true } }] }, [{ txid: '22'.repeat(32), index: 0, amount: 900_000_000n, daa: 1n }]);
    expect(s.movesFunds).toBe(false);
    expect(s.fromWallet > 0n).toBe(true);
  });
  it('does not flag a wallet paying a coin and receiving a small purse', () => {
    const s = summ({ entry: 'x', inputs: [coin(100_000_000)], outputs: [{ script_public_key_hex: vaultSpk, value_sompi: '300000000' }, { script_public_key_hex: p2pkSpkHex(OTHER), value_sompi: '20000000' }] }, [{ txid: '22'.repeat(32), index: 0, amount: 900_000_000n, daa: 1n }]);
    expect(s.fromWallet > 0n).toBe(true);
    expect(s.movesFunds).toBe(false);
  });
});
