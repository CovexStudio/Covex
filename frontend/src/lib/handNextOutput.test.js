import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildNextOutput } from './nextOutput.js';
import { handNextOutput } from './handNextOutput.js';
import { STATE_OUTPUT_GOLDEN_ID, TESTED_STATE_REDEEM_HEX } from './genesisCovenant.js';
import { p2shLockHex } from './kaspaScript.js';
import { calcTxSighashHex } from './redeemer/spendSighash.js';
import { parseSafeJsonTx } from '../wallet/ext/signPskt.js';
import LiveCoinPanel from '../components/LiveCoinPanel.jsx';
import CovenantSiteRail from '../components/CovenantSiteRail.jsx';

const AMOUNT_SCRIPT = '6b08e8030000000000006c7604546eecfe8763757600a2697551676a68';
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

function planFor(extra = {}) {
  return buildNextOutput({
    live: true,
    covenantId: ID,
    txid: TX,
    index: 0,
    amountSompi: BIG,
    lockHex: p2shLockHex(bytes(AMOUNT_SCRIPT)),
    redeemHex: AMOUNT_SCRIPT,
    span: { offset: 1, len: 9 },
    nextStateHex: `08${leHex('1001')}`,
    feeSompi: '1',
    ...extra,
  });
}

describe('hand the next output to the visitor wallet', () => {
  it('packs the unsigned transaction and keeps the binding sighash', () => {
    const plan = planFor();
    expect(plan.built).toBe(true);
    let called = false;
    const refused = handNextOutput(plan, { wallet() { called = true; } });
    expect(called).toBe(false);
    expect(refused.handed).toBe(false);
    expect(refused.pageSigned).toBe(false);
    expect(refused.transactionId).toBe('');

    const hand = handNextOutput(plan);
    expect(hand.handed).toBe(true);
    expect(hand.signed).toBe(false);
    expect(hand.pageSigned).toBe(false);
    expect(hand.cosigned).toBe(false);
    expect(hand.holdsStake).toBe(false);
    expect(hand.signable).toBe(false);
    expect(hand.sendsKas).toBe(false);
    expect(hand.submit).toBe(false);
    expect(hand.broadcast).toBe(false);
    expect(hand.transactionId).toBe('');
    expect(hand.covenantId).toBe(ID);
    expect(hand.inputAmountSompi).toBe(BIG);
    expect(hand.outputAmountSompi).toBe('9007199254740992');
    expect(hand.feeSompi).toBe('1');
    expect(typeof hand.inputAmountSompi).toBe('string');
    expect(hand.sigOpCount).toBe(0);
    expect(hand.sighashHex).toBe(plan.sighashHex);
    expect(hand.reason).toContain('does not sign');
    expect(hand.reason).toContain('does not add a signature');
    expect(hand.reason).toContain('does not hold the deposit');
    expect(hand.reason).toContain('does not send KAS');
    expect(hand.request.options.signInputs).toEqual([{ index: 0, sighashType: 1, p2sh: true }]);

    const wire = JSON.parse(hand.request.txJsonString);
    expect(wire.id).toBeUndefined();
    expect(wire.transactionId).toBeUndefined();
    expect(wire.version).toBe(1);
    expect(wire.inputs).toHaveLength(1);
    expect(wire.outputs).toHaveLength(1);
    expect(wire.inputs[0].sigOpCount).toBe(0);
    expect(wire.inputs[0].computeBudget).toBe(0);
    expect(wire.inputs[0].signatureScript).toBe('');
    expect(wire.inputs[0].partialSigs).toBeUndefined();
    expect(wire.inputs[0].utxo.amount).toBe(BIG);
    expect(wire.outputs[0].value).toBe('9007199254740992');
    expect(wire.outputs[0].covenant.covenantId).toBe(ID);
    expect(wire.outputs[0].covenant.authorizingInput).toBe(0);

    const parsed = parseSafeJsonTx(hand.request.txJsonString);
    expect(parsed.inputs[0].sigOpCount).toBe(0);
    expect(parsed.outputs[0].covenant.covenantId).toBe(ID);
    expect(calcTxSighashHex({
      version: parsed.version,
      inputs: parsed.inputs,
      outputs: parsed.outputs,
      lockTime: parsed.lockTime,
      gas: parsed.gas,
      payloadHex: parsed.payloadHex,
      inputIndex: 0,
    })).toBe(plan.sighashHex);

    const moved = handNextOutput({ ...plan, sighashHex: '12'.repeat(32) });
    expect(moved.handed).toBe(false);
    expect(moved.request).toBe(null);
    expect(moved.reason).toContain('does not commit this binding');
  });

  it('refuses a key, a second output, the known coin, and a plan that was not built', () => {
    const plan = planFor();
    const key = handNextOutput(plan, { privateKey: new Uint8Array(32) });
    expect(key.handed).toBe(false);
    expect(key.signed).toBe(false);
    expect(key.reason).toContain('does not sign');
    expect(JSON.stringify(key)).not.toContain('signatureHex');

    const stake = handNextOutput({
      ...plan,
      transaction: {
        ...plan.transaction,
        outputs: [...plan.transaction.outputs, plan.transaction.outputs[0]],
      },
    });
    expect(stake.handed).toBe(false);
    expect(stake.holdsStake).toBe(false);
    expect(stake.reason).toContain('does not hold the deposit');

    const known = handNextOutput({
      built: true,
      covenantId: KNOWN_ID,
      transactionId: '',
      sighashHex: '',
      feeSompi: '1',
      inputAmountSompi: '1',
      outputAmountSompi: '1',
      sigopBudget: 0,
      outputScriptHex: 'aa',
      transaction: {
        version: 1,
        inputs: [{
          previousOutpoint: { transactionId: KNOWN_TX, index: 0 },
          signatureScript: '',
          sigOpCount: 0,
          computeBudget: 0,
          utxo: { amount: '2', scriptPublicKey: { scriptPublicKey: 'aa' } },
        }],
        outputs: [{
          amount: '1',
          scriptPublicKey: { scriptPublicKey: 'aa' },
          covenant: { authorizingInput: 0, covenantId: KNOWN_ID },
        }],
      },
    });
    expect(known.handed).toBe(false);
    expect(known.covenantId).toBe('');
    expect(known.reason).toContain('not unspent');
    expect(known.reason).not.toContain('18000000');
    expect(known.transactionId).toBe('');

    const fixture = handNextOutput({
      ...plan,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
      transaction: {
        ...plan.transaction,
        outputs: [{
          ...plan.transaction.outputs[0],
          covenant: { authorizingInput: 0, covenantId: STATE_OUTPUT_GOLDEN_ID },
        }],
      },
    });
    expect(fixture.handed).toBe(false);
    expect(fixture.reason).toContain('local fixture');

    const missing = handNextOutput(buildNextOutput({
      live: true,
      covenantId: ID,
      txid: TX,
      redeemHex: TESTED_STATE_REDEEM_HEX,
      lockHex: p2shLockHex(bytes(TESTED_STATE_REDEEM_HEX)),
      amountSompi: '100000',
      feeSompi: '1',
      nextStateHex: '00',
    }));
    expect(missing.handed).toBe(false);
    expect(missing.request).toBe(null);
    expect(missing.reason).toContain('no next output');
  });

  it('leaves the idle form and the 710-byte page without a wallet request', () => {
    const html = renderToStaticMarkup(createElement(LiveCoinPanel, { readCoin: () => {} }));
    expect(html).toContain('visitor wallet can take that transaction');
    expect(html).toContain('does not sign');
    expect(html).toContain('does not send KAS');
    expect(html).not.toContain('data-testid="live-coin-handoff"');
    expect(html).not.toContain('data-testid="live-coin-hand"');
    expect(html).not.toContain('kaspa:');
    const panel = readFileSync(new URL('../components/LiveCoinPanel.jsx', import.meta.url), 'utf8');
    const source = readFileSync(new URL('./handNextOutput.js', import.meta.url), 'utf8');
    expect(panel).toContain('handNextOutput');
    expect(panel).toContain('type="button"');
    expect(panel).not.toContain('signPskt');
    expect(panel).not.toContain('broadcastTransaction');
    expect(panel).not.toContain('schnorr');
    expect(source).not.toContain('schnorr');
    expect(source).not.toContain('signPskt');
    expect(source).not.toContain('broadcastTransaction');
    expect(source).toContain('broadcast: false');
    const tooLarge = renderToStaticMarkup(createElement(CovenantSiteRail, {
      source: '#[covenant]\nfunction transfer() {}',
      artifact: { script_hex: 'ab'.repeat(710) },
    }));
    expect(tooLarge).toContain('This redeem is 710 bytes');
    expect(tooLarge).not.toContain('data-testid="live-coin-handoff"');
    expect(tooLarge).not.toContain('data-testid="live-coin"');
  });
});
