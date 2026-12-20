import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import CovenantSiteRail from '../components/CovenantSiteRail.jsx';
import RedeemTooLarge from '../components/RedeemTooLarge.jsx';
import { TESTED_STATE_REDEEM_HEX } from './genesisCovenant.js';
import { redeemSigOpCount } from './covenantRail.js';
import { pushData } from './redeemer/covenantRedeemer.js';
import { massAndSizeForShape } from '../wallet/core/feeMass.js';
import { MAX_BLOCK_MASS, SCRIPT_STATE_BUDGET_BYTES, scriptMassReading } from './scriptMass.js';

function hexBytes(hex) {
  return Uint8Array.from(Buffer.from(hex, 'hex'));
}

describe('script mass before a payment', () => {
  it('prices the probe from the consensus mass formula and stays under both limits', () => {
    const redeem = hexBytes(TESTED_STATE_REDEEM_HEX);
    const expected = massAndSizeForShape(
      [{ sigScriptLen: pushData(redeem).length, sigOps: redeemSigOpCount(redeem) }],
      [35],
      0,
    ).mass;
    const reading = scriptMassReading({ redeemHex: TESTED_STATE_REDEEM_HEX });
    expect(MAX_BLOCK_MASS).toBe(500_000n);
    expect(SCRIPT_STATE_BUDGET_BYTES).toBe(300 * 1024);
    expect(reading.ok).toBe(true);
    expect(reading.scriptBytes).toBe(15);
    expect(reading.stateBytes).toBe(35);
    expect(reading.sharedBytes).toBe(50);
    expect(reading.mass).toBe(expected.toString());
    expect(BigInt(reading.mass) < MAX_BLOCK_MASS).toBe(true);
    expect(reading.fits).toBe(true);
    expect(reading.pays).toBe(false);
    expect(reading.sendsKas).toBe(false);
    expect(reading.submit).toBe(false);
    expect(reading.transactionId).toBe('');
    expect(reading.reason).toContain('Script 15 bytes');
    expect(reading.reason).toContain('307200 byte budget');
    expect(reading.reason).toContain('Block mass 500000');
    expect(reading.reason).toContain('does not send KAS');
    expect(reading.reason).not.toContain('1000000');
    const source = readFileSync(new URL('./scriptMass.js', import.meta.url), 'utf8');
    expect(source).not.toContain('1000000');
    expect(source).not.toContain('1_000_000');
  });

  it('refuses a pair past the shared budget while the byte count is under a million', () => {
    const wide = '00'.repeat(400_000);
    expect(wide.length / 2).toBe(400_000);
    expect(400_000).toBeLessThan(1_000_000);
    const reading = scriptMassReading({ redeemHex: wide });
    expect(reading.fitsBudget).toBe(false);
    expect(reading.fits).toBe(false);
    expect(reading.pays).toBe(false);
    expect(reading.sendsKas).toBe(false);
    expect(reading.transactionId).toBe('');
    expect(reading.reason).toContain('past the 307200 byte budget');
    expect(reading.reason).toContain('Block mass is the limit');
    expect(reading.reason).not.toContain('1000000');
    // R1-G4: a program past 520 bytes now has a state output (35 bytes), and it
    // counts against the same shared budget as the redeem.
    const edge = scriptMassReading({ redeemHex: '00'.repeat(SCRIPT_STATE_BUDGET_BYTES - 35) });
    expect(edge.sharedBytes).toBe(SCRIPT_STATE_BUDGET_BYTES);
    expect(edge.fitsBudget).toBe(true);
    expect(edge.fitsBlock).toBe(true);
    const over = scriptMassReading({ redeemHex: '00'.repeat(SCRIPT_STATE_BUDGET_BYTES - 34) });
    expect(over.fitsBudget).toBe(false);
    expect(over.pays).toBe(false);
  });

  it('refuses compute mass past the block while the shared byte budget still fits', () => {
    const reading = scriptMassReading({
      redeemHex: '51',
      stateHex: 'ab'.repeat(50_000),
    });
    expect(reading.scriptBytes).toBe(1);
    expect(reading.stateBytes).toBe(50_000);
    expect(reading.sharedBytes).toBeLessThan(SCRIPT_STATE_BUDGET_BYTES);
    expect(reading.fitsBudget).toBe(true);
    expect(reading.fitsBlock).toBe(false);
    expect(BigInt(reading.mass) > MAX_BLOCK_MASS).toBe(true);
    expect(reading.fits).toBe(false);
    expect(reading.pays).toBe(false);
    expect(reading.transactionId).toBe('');
    expect(reading.reason).toContain('past the block mass');
    expect(scriptMassReading({ redeemHex: 'abc' }).ok).toBe(false);
    expect(scriptMassReading({ redeemHex: 'abc' }).sendsKas).toBe(false);
  });

  it('shows the mass on the rail and on an oversized redeem, and does not send', () => {
    const probe = renderToStaticMarkup(createElement(CovenantSiteRail, {
      source: '#[covenant]\nfunction transfer() {}',
      artifact: { script_hex: TESTED_STATE_REDEEM_HEX },
    }));
    expect(probe).toContain('data-testid="script-mass"');
    expect(probe).toContain('data-pays="0"');
    expect(probe).toContain('data-sends-kas="0"');
    expect(probe).toContain('Script 15 bytes');
    expect(probe).toContain('does not send KAS');
    expect(probe).not.toContain('kaspa:');
    const ordinary = renderToStaticMarkup(createElement(CovenantSiteRail, {
      source: '51',
      artifact: { script_hex: '51' },
    }));
    expect(ordinary).toContain('data-testid="script-mass"');
    expect(ordinary).toContain('For supported scripts, choose Review &amp; Fund');
    expect(ordinary).not.toContain('does not fund');
    const tooLarge = renderToStaticMarkup(createElement(RedeemTooLarge, {
      bytes: 710,
      redeemHex: 'ab'.repeat(710),
    }));
    expect(tooLarge).toContain('This redeem is 710 bytes');
    expect(tooLarge).toContain('does not fund this redeem');
    expect(tooLarge).toContain('data-testid="script-mass"');
    expect(tooLarge).toContain('Script 710 bytes');
    expect(tooLarge).toContain('data-pays="0"');
    expect(tooLarge).not.toContain('kaspa:');
    const deploy = readFileSync(new URL('../components/BuildDeploy.jsx', import.meta.url), 'utf8');
    expect(deploy).toContain('data-testid="script-mass"');
    expect(deploy).toContain('data-pays="0"');
    expect(deploy).toContain("const compiledFundClosed = false;");
    expect(deploy).toContain('Fund a compiled script with Deploy on Kaspa.');
  });
});
