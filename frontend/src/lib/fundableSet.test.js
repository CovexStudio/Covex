import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import CovenantSiteRail from '../components/CovenantSiteRail.jsx';
import { TESTED_STATE_REDEEM_HEX, stateOutputScriptHex } from './genesisCovenant.js';
import { PRODUCT_DEPLOY_KINDS } from './productDeployAvailability.js';
import { pushData } from './redeemer/covenantRedeemer.js';
import { replayBlob } from './replayBlob.js';
import { compiledRedeemFundable, testedCompiledSpends } from './fundableSet.js';
import { resolveToccataExec } from './testPinnedBinaries.js';

const ENGINE = resolveToccataExec();
const PROBE_WITNESS = '0481876f37';

function unhex(text) {
  return Uint8Array.from(Buffer.from(text, 'hex'));
}

function runReplay(blob) {
  try {
    execFileSync(ENGINE, ['replay', Buffer.from(blob).toString('hex')], { stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, error: '' };
  } catch (error) {
    const stderr = error.stderr ? error.stderr.toString() : '';
    const stdout = error.stdout ? error.stdout.toString() : '';
    return { ok: false, error: (stderr || stdout || error.message).trim() };
  }
}

describe.skipIf(!ENGINE)('compiled fundable set', () => {
  it('admits only the redeem whose spend the engine accepted', () => {
    const spends = testedCompiledSpends();
    expect(spends).toHaveLength(1);
    expect(spends[0].redeemHex).toBe(TESTED_STATE_REDEEM_HEX);
    expect(spends[0].witnessHex).toBe(PROBE_WITNESS);
    const redeem = unhex(TESTED_STATE_REDEEM_HEX);
    const lock = unhex(stateOutputScriptHex(TESTED_STATE_REDEEM_HEX));
    const plain = new Uint8Array(34);
    plain[0] = 0x20;
    plain[33] = 0xac;
    const good = Uint8Array.from([...unhex(PROBE_WITNESS), ...pushData(redeem)]);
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
      accepted = runReplay(replayBlob({ inputs: [input(good, sigop)], outputs: [{ value: 900n, spk: plain }] }));
      if (!accepted.ok && /scriptunit/i.test(accepted.error.replace(/\s+/g, ''))) sigop += 1;
      else break;
    }
    expect(accepted.ok, accepted.error).toBe(true);
    const joined = compiledRedeemFundable(TESTED_STATE_REDEEM_HEX.toUpperCase());
    expect(joined.inFundableSet).toBe(true);
    expect(joined.fundable).toBe(true);
    expect(joined.submit).toBe(false);
    expect(joined.sendsKas).toBe(false);
    expect(joined.transactionId).toBe('');
    expect(joined.witnessHex).toBe(PROBE_WITNESS);
    expect(joined.reason).toContain('tested spend');
    expect(joined.reason).toContain('Deploy on Kaspa');
    const other = compiledRedeemFundable(`${TESTED_STATE_REDEEM_HEX.slice(0, -2)}00`);
    expect(other.inFundableSet).toBe(false);
    // Any well formed compiled redeem can be funded now; only the probe also has a tested spend.
    expect(other.fundable).toBe(true);
    expect(other.reason).toContain('only if the engine accepts it');
    expect(other.transactionId).toBe('');
    expect(other.sendsKas).toBe(false);
    expect(compiledRedeemFundable('51').inFundableSet).toBe(false);
    expect(compiledRedeemFundable('51').fundable).toBe(true);
    expect(compiledRedeemFundable('ab'.repeat(710)).inFundableSet).toBe(false);
    expect(compiledRedeemFundable('').inFundableSet).toBe(false);
    expect(compiledRedeemFundable('').fundable).toBe(false);
    expect(compiledRedeemFundable('xyz').fundable).toBe(false);
    expect(compiledRedeemFundable('ab'.repeat(10001)).fundable).toBe(false);
    expect(PRODUCT_DEPLOY_KINDS).toHaveLength(15);
    expect(PRODUCT_DEPLOY_KINDS).not.toContain('compiled');
    expect(PRODUCT_DEPLOY_KINDS).not.toContain('script_deploy');
    const deploy = readFileSync(new URL('../components/BuildDeploy.jsx', import.meta.url), 'utf8');
    expect(deploy).toContain("const compiledFundClosed = false;");
    expect(deploy).toContain('Fund a compiled script with Deploy on Kaspa.');
    const sandbox = readFileSync(new URL('../pages/Sandbox.jsx', import.meta.url), 'utf8');
    expect(sandbox).toContain("ready && !previewOnly && activeStage==='fund'");
    expect(sandbox).toContain('showResult && compiled.compiledFor===code && compiled.result.script_hex');
    expect(sandbox).toContain('<BuildCustomFund compiled={compiled}');
  });

  it('shows the set on the rail and still does not send', () => {
    const probe = renderToStaticMarkup(createElement(CovenantSiteRail, {
      source: '#[covenant]\nfunction transfer() {}',
      artifact: { script_hex: TESTED_STATE_REDEEM_HEX },
    }));
    expect(probe).toContain('data-testid="fundable-set"');
    expect(probe).toContain('data-in-set="1"');
    expect(probe).toContain('data-sends-kas="0"');
    expect(probe).toContain('tested spend');
    expect(probe).not.toContain('kaspa:');
    expect(probe).not.toContain('site-spend-send');
    expect(probe).not.toContain('Pay this wallet');
    const ordinary = renderToStaticMarkup(createElement(CovenantSiteRail, {
      source: '51',
      artifact: { script_hex: '51' },
    }));
    expect(ordinary).toContain('data-in-set="0"');
    expect(ordinary).not.toContain('does not fund');
    expect(ordinary).toContain('can be funded with Deploy on Kaspa');
    expect(ordinary).not.toContain('site-spend-send');
  });
});
