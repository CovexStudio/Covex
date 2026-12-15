import { execFileSync } from 'node:child_process';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  STATE_OUTPUT_GOLDEN_ID,
  TESTED_STATE_REDEEM_HEX,
  buildStateFunding,
  genesisCovenantId,
  plainSendCreatesStateCoin,
  stateOutputScriptHex,
} from './genesisCovenant.js';
import { pushData } from './redeemer/covenantRedeemer.js';
import { replayBlob } from './replayBlob.js';
import { outputFromTransaction, unspentFundingCoin } from './readFundingOutpoint.js';
import { studioPublishDecision } from './studioPublish.js';
import CovenantSiteRail from '../components/CovenantSiteRail.jsx';
import StateFundingPanel from '../components/StateFundingPanel.jsx';
import { classifyRail } from './covenantRail.js';
import { resolveToccataExec } from './testPinnedBinaries.js';

const ENGINE = resolveToccataExec();
// aa20 || blake2b256(probe redeem) || 87. A local replay of these bytes is not a transaction id.
const PROBE_STATE_SCRIPT = 'aa206111fe522aedc4012bb32c171fe43e4c78b3b0c69e6395d60a971cf7c04d438c87';
const PROBE_WITNESS = '0481876f37';
const SCRIPT = stateOutputScriptHex(TESTED_STATE_REDEEM_HEX);

function hexBytes(bytes) {
  return Buffer.from(bytes).toString('hex');
}

function unhex(text) {
  return Uint8Array.from(Buffer.from(text, 'hex'));
}

function runReplay(blob) {
  try {
    execFileSync(ENGINE, ['replay', hexBytes(blob)], { stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, error: '' };
  } catch (error) {
    const stderr = error.stderr ? error.stderr.toString() : '';
    const stdout = error.stdout ? error.stdout.toString() : '';
    return { ok: false, error: (stderr || stdout || error.message).trim() };
  }
}

describe.skipIf(!ENGINE)('genesis covenant id', () => {
  it('pins the engine golden and hides the id until the node has seen the coin', () => {
    expect(SCRIPT).toBe(PROBE_STATE_SCRIPT);
    expect(SCRIPT).toHaveLength(70);
    const id = genesisCovenantId({
      txid: '11'.repeat(32),
      index: 0,
      outputs: [{ index: 0, valueSompi: 900n, scriptHex: SCRIPT }],
    });
    expect(id).toBe(STATE_OUTPUT_GOLDEN_ID);
    expect(id).not.toBe('07'.repeat(32));
    const second = genesisCovenantId({
      txid: '22'.repeat(32),
      index: 7,
      outputs: [
        { index: 0, valueSompi: 900n, scriptHex: stateOutputScriptHex('51') },
        { index: 3, valueSompi: 100n, scriptHex: stateOutputScriptHex('51') },
      ],
    });
    expect(second).toBe('b808913eaea6f919630d739da7ad6f96d027e1e3ae8775f361c200ad17dc9b96');
    expect(() => buildStateFunding({
      redeemHex: TESTED_STATE_REDEEM_HEX,
      funding: { txid: 'ab'.repeat(32), index: 1, amountSompi: 100000n, scriptHex: '51' },
      seenOnNode: false,
    })).toThrow(/does not show a covenant id/);
  });

  it('builds an unsigned version 1 plan only for a seen coin, and only the tested redeem can be signed', () => {
    const funding = {
      txid: 'ab'.repeat(32),
      index: 2,
      amountSompi: '100000',
      scriptHex: `20${'11'.repeat(32)}ac`,
    };
    const plan = buildStateFunding({ redeemHex: TESTED_STATE_REDEEM_HEX, funding, seenOnNode: true, feeSompi: 1000 });
    expect(plan.version).toBe(1);
    expect(plan.submit).toBe(false);
    expect(plan.sendsKas).toBe(false);
    expect(plan.signable).toBe(true);
    expect(plan.outputValueSompi).toBe('99000');
    expect(plan.covenantId).toHaveLength(64);
    expect(plan.sighashHex).toHaveLength(64);
    const other = buildStateFunding({ redeemHex: '51', funding, seenOnNode: true, feeSompi: 1000 });
    expect(other.signable).toBe(false);
    expect(other.submit).toBe(false);
    // R1-G4: the 520-byte cap is gone. Past 520 builds; past 1,000,000 refuses.
    expect(stateOutputScriptHex('aa'.repeat(521))).toMatch(/^aa20[0-9a-f]{64}87$/);
    expect(stateOutputScriptHex('aa'.repeat(1_000_001))).toBe('');
  });

  it('accepts an unspent node coin and refuses a typed id', () => {
    const tx = {
      transaction_id: 'cd'.repeat(32),
      outputs: [{
        index: 1,
        amount: 50000,
        script_public_key: `20${'22'.repeat(32)}ac`,
        script_public_key_address: 'kaspa:qqexample',
      }],
    };
    const output = outputFromTransaction(tx, 1, 'cd'.repeat(32));
    expect(output.amountSompi).toBe('50000');
    expect(unspentFundingCoin(output, [])).toBeNull();
    const coin = unspentFundingCoin(output, [{
      txid: 'cd'.repeat(32),
      index: 1,
      amountSompi: '50000',
      scriptHex: output.scriptHex,
    }]);
    expect(coin.seenOnNode).toBe(true);
    expect(outputFromTransaction({ outputs: [] }, 0, 'ab'.repeat(32))).toBeNull();
  });

  it('keeps a device page local and refuses a program publish without a node outpoint', () => {
    const device = studioPublishDecision({ deviceOnly: true, idKind: 'program' });
    expect(device.network).toBe(false);
    expect(device.reason).toContain('not published');
    expect(device.reason).toContain('no account');
    const missing = studioPublishDecision({ deviceOnly: false, idKind: 'program', lockAddress: '' });
    expect(missing.network).toBe(false);
    expect(missing.reason).toContain('typed transaction id');
    const lock = studioPublishDecision({ deviceOnly: false, idKind: 'script', lockAddress: 'kaspa:qqexample' });
    expect(lock.network).toBe(true);
    expect(lock.bound).toBe('lock');
    const seen = studioPublishDecision({
      deviceOnly: false,
      idKind: 'program',
      stateOutpoint: { seenOnNode: true, txid: 'ab'.repeat(32), index: 0, covenantId: 'cd'.repeat(32) },
    });
    expect(seen.network).toBe(false);
    expect(seen.bound).toBe('state');
    expect(seen.reason).toContain('not published');
  });

  it('shows the read form for a program that fits, and not for the 710-byte sentence', () => {
    const html = renderToStaticMarkup(createElement(StateFundingPanel, {
      redeemHex: TESTED_STATE_REDEEM_HEX,
      fetchTx: () => {},
      fetchUtxos: () => {},
    }));
    expect(html).toContain('data-testid="state-funding"');
    expect(html).toContain('does not send KAS');
    expect(html).toContain('does not create a state coin');
    expect(html).not.toContain('kaspa:');
    // R1-G4: a 600-byte program now gets the read form; past 1,000,000 bytes it does not.
    expect(renderToStaticMarkup(createElement(StateFundingPanel, {
      redeemHex: 'aa'.repeat(600),
      fetchTx: () => {},
      fetchUtxos: () => {},
    }))).toContain('data-testid="state-funding"');
    expect(renderToStaticMarkup(createElement(StateFundingPanel, {
      redeemHex: 'aa'.repeat(1_000_001),
      fetchTx: () => {},
      fetchUtxos: () => {},
    }))).toBe('');
    const lineage = classifyRail('#[covenant]\nfunction transfer() {}', { script_hex: 'ab'.repeat(710) });
    expect(lineage.stateScriptHex).toBe('');
    expect(lineage.sentence).toContain('does not build that transaction');
    expect(lineage.sentence).not.toContain('520-byte pre-activation push');
    const shown = renderToStaticMarkup(createElement(CovenantSiteRail, {
      source: '#[covenant]\nfunction transfer() {}',
      artifact: { script_hex: TESTED_STATE_REDEEM_HEX },
    }));
    expect(shown).toContain('data-testid="covenant-state-script"');
    expect(shown).toContain(PROBE_STATE_SCRIPT);
    expect(shown).toContain('data-testid="state-funding"');
    expect(shown).toContain('does not send KAS');
    expect(shown).not.toContain('kaspa:');
  });

  it('accepts the probe redeem in the local engine and does not name a transaction id', () => {
    const redeem = unhex(TESTED_STATE_REDEEM_HEX);
    const lock = unhex(PROBE_STATE_SCRIPT);
    const plain = new Uint8Array(34);
    plain[0] = 0x20;
    plain[33] = 0xac;
    const good = Uint8Array.from([...unhex(PROBE_WITNESS), ...pushData(redeem)]);
    const outputs = [{ value: 900n, spk: plain }];
    const input = (sigScript, sigop) => ({
      txid: new Uint8Array(32).fill(0x11),
      index: 0,
      amount: 1000n,
      sequence: 0n,
      sigop,
      sigScript,
      spk: lock,
      daa: 474165565n,
    });
    let sigop = 0;
    let accepted = { ok: false, error: '' };
    for (let attempt = 0; attempt < 8 && !accepted.ok; attempt += 1) {
      accepted = runReplay(replayBlob({ inputs: [input(good, sigop)], outputs }));
      if (!accepted.ok && /scriptunit/i.test(accepted.error.replace(/\s+/g, ''))) sigop += 1;
      else break;
    }
    expect(accepted.ok, accepted.error).toBe(true);
    const empty = runReplay(replayBlob({ inputs: [input(pushData(redeem), sigop)], outputs }));
    expect(empty.ok).toBe(false);
    const plan = buildStateFunding({
      redeemHex: TESTED_STATE_REDEEM_HEX,
      funding: {
        txid: '11'.repeat(32),
        index: 0,
        amountSompi: 1000n,
        scriptHex: `20${'ab'.repeat(32)}ac`,
      },
      seenOnNode: true,
      feeSompi: 100,
    });
    expect(plan.stateScriptHex).toBe(PROBE_STATE_SCRIPT);
    expect(plan.covenantId).toBe(STATE_OUTPUT_GOLDEN_ID);
    expect(plan.submit).toBe(false);
    expect(plan.sendsKas).toBe(false);
    expect(plan.signable).toBe(true);
    expect(plan.transactionId).toBeUndefined();
    expect(plan.transaction.version).toBe(1);
    expect(plan.transaction.inputs[0].signatureScript).toBe('');
    expect(plan.transaction.inputs[0].sigOpCount).toBe(0);
    expect(plan.transaction.inputs[0].previousOutpoint.transactionId).toBe('11'.repeat(32));
    expect(plan.transaction.outputs).toHaveLength(1);
    expect(plan.transaction.outputs[0].scriptPublicKey.scriptPublicKey).toBe(PROBE_STATE_SCRIPT);
    expect(plan.transaction.outputs[0].covenant).toEqual({
      authorizingInput: 0,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
    });
    expect(plainSendCreatesStateCoin(plan.transaction)).toBe(true);
    expect(plainSendCreatesStateCoin({
      version: 0,
      outputs: [{ scriptPublicKey: { scriptPublicKey: PROBE_STATE_SCRIPT } }],
    })).toBe(false);
    expect(() => buildStateFunding({
      redeemHex: TESTED_STATE_REDEEM_HEX,
      funding: {
        txid: '11'.repeat(32),
        index: 0,
        amountSompi: 1000n,
        scriptHex: `20${'ab'.repeat(32)}ac`,
      },
      seenOnNode: true,
      attachLater: true,
    })).toThrow(/must not fund first/);
    expect(STATE_OUTPUT_GOLDEN_ID).not.toBe('b33958b97a87128feb27231dfbf1650b3fdc8aaf5fa794121fa2f443768dde7f');
  });
});

describe.skipIf(!ENGINE)("R1-G4 element limit after Toccata", () => {
  it("builds a state output for a redeem past 520 bytes and refuses one past 1,000,000", async () => {
    const mod = await import("./genesisCovenant.js");
    expect(mod.SCRIPT_ELEMENT_LIMIT).toBe(1_000_000);
    expect(mod.stateOutputScriptHex("51".repeat(710))).toMatch(/^aa20[0-9a-f]{64}87$/);
    expect(mod.stateOutputScriptHex("51".repeat(1_000_001))).toBe("");
  });
});
