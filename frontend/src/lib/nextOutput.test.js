import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildNextOutput } from './nextOutput.js';
import { decodeStatePrefix } from './decodeStatePrefix.js';
import { genesisCovenantId, STATE_OUTPUT_GOLDEN_ID, TESTED_STATE_REDEEM_HEX } from './genesisCovenant.js';
import { p2shLockHex } from './kaspaScript.js';
import { calcTxSighashHex } from './redeemer/spendSighash.js';
import LiveCoinPanel from '../components/LiveCoinPanel.jsx';
import CovenantSiteRail from '../components/CovenantSiteRail.jsx';

const AMOUNT_SCRIPT = '6b08e8030000000000006c7604546eecfe8763757600a2697551676a68';
const PAIR_SCRIPT = '6b08070000000000000004010203046c7604546eecfe8763757800a26954549c69757551676a68';
const KNOWN_LOCK = 'aa206111fe522aedc4012bb32c171fe43e4c78b3b0c69e6395d60a971cf7c04d438c87';
const KNOWN_TX = 'b33958b97a87128feb27231dfbf1650b3fdc8aaf5fa794121fa2f443768dde7f';
const KNOWN_ID = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
const ID = 'ab'.repeat(32);
const TX = 'cd'.repeat(32);
const BIG = '9007199254740993';

function bytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function leHex(value) {
  let n = BigInt(value);
  if (n < 0n) n += 1n << 64n;
  let out = '';
  for (let i = 0; i < 8; i += 1) out += Number((n >> BigInt(i * 8)) & 0xffn).toString(16).padStart(2, '0');
  return out;
}

function coin(redeemHex, extra = {}) {
  return {
    live: true,
    covenantId: ID,
    txid: TX,
    index: 0,
    amountSompi: '100000',
    lockHex: p2shLockHex(bytes(redeemHex)),
    redeemHex,
    feeSompi: '1',
    ...extra,
  };
}

describe('build the next output', () => {
  it('keeps the code, the covenant id, and the exact amounts', () => {
    const tail = AMOUNT_SCRIPT.slice(22);
    const plan = buildNextOutput(coin(AMOUNT_SCRIPT, {
      amountSompi: BIG,
      feeSompi: '1',
      span: { offset: 1, len: 9 },
      nextStateHex: `08${leHex('1001')}`,
    }));
    expect(plan.built).toBe(true);
    expect(plan.tailHex).toBe(tail);
    expect(plan.redeemHex.endsWith(tail)).toBe(true);
    expect(plan.redeemHex).not.toBe(AMOUNT_SCRIPT);
    expect(plan.stateHex).toBe(`08${leHex('1001')}`);
    expect(plan.covenantId).toBe(ID);
    expect(plan.covenantId).not.toBe(STATE_OUTPUT_GOLDEN_ID);
    expect(plan.transaction.outputs[0].covenant.covenantId).toBe(ID);
    expect(plan.transaction.outputs[0].covenant.authorizingInput).toBe(0);
    expect(plan.outputScriptHex).toBe(p2shLockHex(bytes(plan.redeemHex)));
    expect(plan.outputScriptHex).not.toBe(p2shLockHex(bytes(AMOUNT_SCRIPT)));
    expect(plan.inputAmountSompi).toBe(BIG);
    expect(plan.outputAmountSompi).toBe('9007199254740992');
    expect(plan.feeSompi).toBe('1');
    expect(typeof plan.inputAmountSompi).toBe('string');
    expect(typeof plan.outputAmountSompi).toBe('string');
    expect(typeof plan.feeSompi).toBe('string');
    expect(typeof plan.transaction.outputs[0].amount).toBe('string');
    expect(plan.transaction.outputs[0].amount).toBe('9007199254740992');
    expect(plan.transaction.inputs[0].sigOpCount).toBe(0);
    expect(plan.transaction.inputs[0].computeBudget).toBe(0);
    expect(plan.sigOpCount).toBe(0);
    expect(plan.sigopBudget).toBe(0);
    expect(plan.transactionId).toBe('');
    expect(plan.transaction.transactionId).toBeUndefined();
    expect(plan.sendsKas).toBe(false);
    expect(plan.submit).toBe(false);
    expect(plan.broadcast).toBe(false);
    expect(plan.signable).toBe(false);
    expect(plan.reason).toContain('commits the binding');
    expect(plan.reason).toContain('does not sign');
    expect(plan.reason).toContain('does not send KAS');
    const genesis = genesisCovenantId({
      txid: TX,
      index: 0,
      outputs: [{ index: 0, valueSompi: plan.outputAmountSompi, scriptHex: plan.outputScriptHex }],
    });
    expect(plan.covenantId).not.toBe(genesis);

    const pairTail = PAIR_SCRIPT.slice(32);
    const pair = buildNextOutput(coin(PAIR_SCRIPT, {
      span: { offset: 1, len: 14 },
      nextStateHex: '080800000000000000040a0b0c0d',
    }));
    expect(pair.built).toBe(true);
    expect(pair.tailHex).toBe(pairTail);
    expect(pair.stateHex).toBe('080800000000000000040a0b0c0d');
    expect(pair.covenantId).toBe(ID);

    const sighash = {
      version: 1,
      inputIndex: 0,
      lockTime: 0,
      payloadHex: '',
      inputs: [{
        transactionId: TX,
        index: 0,
        amountSompi: BIG,
        sequence: 0,
        sigOpCount: 0,
        prevSpkHex: p2shLockHex(bytes(AMOUNT_SCRIPT)),
      }],
      outputs: [{
        valueSompi: '9007199254740992',
        scriptHex: plan.outputScriptHex,
        covenant: { authorizingInput: 0, covenantId: ID },
      }],
    };
    expect(calcTxSighashHex(sighash)).toBe(plan.sighashHex);
    expect(calcTxSighashHex({
      ...sighash,
      outputs: [{ ...sighash.outputs[0], covenant: { authorizingInput: 0, covenantId: '12'.repeat(32) } }],
    })).not.toBe(plan.sighashHex);
    expect(calcTxSighashHex({
      ...sighash,
      outputs: [{ valueSompi: sighash.outputs[0].valueSompi, scriptHex: plan.outputScriptHex }],
    })).not.toBe(plan.sighashHex);
    expect(calcTxSighashHex({
      ...sighash,
      inputs: [{ ...sighash.inputs[0], sigOpCount: 7 }],
    })).toBe(plan.sighashHex);
    const version0 = { ...sighash, version: 0, outputs: [{ valueSompi: sighash.outputs[0].valueSompi, scriptHex: plan.outputScriptHex }] };
    expect(calcTxSighashHex({
      ...version0,
      inputs: [{ ...version0.inputs[0], sigOpCount: 7 }],
    })).not.toBe(calcTxSighashHex(version0));
  });

  it('prices one signature operation as sigop budget 10 and keeps sigop count 0', () => {
    const script = '6b01016c76ac';
    const plan = buildNextOutput(coin(script, { nextStateHex: '0102' }));
    expect(plan.built).toBe(true);
    expect(plan.tailHex).toBe('76ac');
    expect(plan.sigopBudget).toBe(10);
    expect(plan.sigOpCount).toBe(0);
    expect(plan.transaction.inputs[0].sigOpCount).toBe(0);
    expect(plan.transaction.inputs[0].computeBudget).toBe(10);
    expect(plan.transaction.inputs[0].signatureScript).toBe('');
    expect(plan.transactionId).toBe('');
    expect(plan.signable).toBe(false);
  });

  it('refuses a lock, the probe, a span mismatch, a coin that is not live, and the known output', () => {
    const rounded = buildNextOutput(coin(AMOUNT_SCRIPT, { amountSompi: Number('9007199254740993'), nextStateHex: `08${leHex('1001')}` }));
    expect(rounded.built).toBe(false);
    expect(rounded.transaction).toBe(null);
    expect(rounded.outputAmountSompi).toBe('');
    expect(rounded.reason).toContain('decimal string');
    expect(rounded.reason).not.toContain('9007199254740992');
    expect(rounded.transactionId).toBe('');

    const layout = buildNextOutput(coin(AMOUNT_SCRIPT, { nextStateHex: '07e803000000000000' }));
    expect(layout.built).toBe(false);
    expect(layout.reason).toContain('different layout');
    expect(layout.redeemHex).toBe('');

    const span = buildNextOutput(coin(PAIR_SCRIPT, { span: { offset: 1, len: 9 }, nextStateHex: '080800000000000000040a0b0c0d' }));
    expect(span.built).toBe(false);
    expect(span.stateHex).toBe('');
    expect(span.reason).toContain('does not match');

    const quiet = buildNextOutput(coin(AMOUNT_SCRIPT, { live: false, nextStateHex: `08${leHex('1001')}` }));
    expect(quiet.built).toBe(false);
    expect(quiet.reason).toContain('not live');
    expect(quiet.transaction).toBe(null);

    const probe = buildNextOutput(coin(TESTED_STATE_REDEEM_HEX, { nextStateHex: '00' }));
    expect(probe.built).toBe(false);
    expect(probe.reason).toContain('no state prefix');
    expect(probe.reason).toContain('does not invent one');

    const lock = buildNextOutput(coin(KNOWN_LOCK, { lockHex: KNOWN_LOCK, nextStateHex: '00' }));
    expect(lock.built).toBe(false);
    expect(lock.reason).toContain('not visible');
    expect(lock.transaction).toBe(null);

    const known = buildNextOutput(coin(AMOUNT_SCRIPT, {
      covenantId: KNOWN_ID,
      txid: KNOWN_TX,
      nextStateHex: `08${leHex('1001')}`,
    }));
    expect(known.built).toBe(false);
    expect(known.covenantId).toBe('');
    expect(known.transaction).toBe(null);
    expect(known.sighashHex).toBe('');
    expect(known.reason).toContain('not unspent');
    expect(known.reason).toContain('no revealed script');
    expect(known.reason).not.toContain('18000000');
    expect(known.transactionId).toBe('');

    const fixture = buildNextOutput(coin(AMOUNT_SCRIPT, { covenantId: STATE_OUTPUT_GOLDEN_ID, nextStateHex: `08${leHex('1001')}` }));
    expect(fixture.built).toBe(false);
    expect(fixture.reason).toContain('local fixture');
    expect(fixture.transaction).toBe(null);

    // R1-G4: one element holds 1,000,000 bytes, so a 710-byte redeem is no longer refused for size.
    const fat = `6b01016c${'51'.repeat(706)}`;
    expect(fat.length / 2).toBe(710);
    const midsize = buildNextOutput(coin(fat, { nextStateHex: '0102' }));
    expect(midsize.reason || '').not.toContain('does not fit one script element');
    const huge = `6b01016c${'51'.repeat(1_000_000)}`;
    const oversized = buildNextOutput(coin(huge, { nextStateHex: '0102' }));
    expect(oversized.built).toBe(false);
    expect(oversized.transaction).toBe(null);
    expect(oversized.reason).toContain('does not fit one script element');
    expect(oversized.reason).toContain('does not build that transaction');
    expect(oversized.reason).not.toContain('This redeem is 1000004 bytes');

    const decoded = decodeStatePrefix({ redeemHex: AMOUNT_SCRIPT, span: { offset: 1, len: 9 } });
    expect(decoded.reason).toContain('does not build the next output');
    expect(decoded.transaction).toBeUndefined();
  });

  it('leaves the idle form and the 710-byte page without a next output', () => {
    const html = renderToStaticMarkup(createElement(LiveCoinPanel, { readCoin: () => {} }));
    expect(html).toContain('next output can be built here');
    expect(html).toContain('does not sign');
    expect(html).toContain('does not send KAS');
    expect(html).not.toContain('data-testid="live-coin-next"');
    expect(html).not.toContain('kaspa:');
    const panel = readFileSync(new URL('../components/LiveCoinPanel.jsx', import.meta.url), 'utf8');
    const builder = readFileSync(new URL('./nextOutput.js', import.meta.url), 'utf8');
    const decoder = readFileSync(new URL('./decodeStatePrefix.js', import.meta.url), 'utf8');
    const rail = readFileSync(new URL('../components/CovenantSiteRail.jsx', import.meta.url), 'utf8');
    expect(panel).toContain('buildNextOutput');
    expect(panel).toContain('type="button"');
    expect(panel).toContain('prefix.decoded');
    expect(panel).not.toContain('broadcastTransaction');
    expect(panel).not.toContain('openBuildStage');
    expect(decoder).toContain('does not build the next output');
    expect(builder).not.toContain('This redeem is 710 bytes');
    expect(builder).not.toContain('broadcastTransaction');
    expect(builder).not.toContain('fetch(');
    expect(rail).not.toContain('nextOutput');
    const tooLarge = renderToStaticMarkup(createElement(CovenantSiteRail, {
      source: '#[covenant]\nfunction transfer() {}',
      artifact: { script_hex: 'ab'.repeat(710) },
    }));
    expect(tooLarge).toContain('This redeem is 710 bytes');
    expect(tooLarge).toContain('does not fund this redeem');
    expect(tooLarge).not.toContain('data-testid="live-coin"');
    expect(tooLarge).not.toContain('data-testid="live-coin-next"');
  });
});
