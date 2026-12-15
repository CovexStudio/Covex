import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { communitySignJson } from './communitySignRequest.js';
import { resolveToccataExec } from './testPinnedBinaries.js';

const ENGINE = resolveToccataExec();
const ID = '07'.repeat(32);

function engineSighash() {
  return execFileSync(ENGINE, [
    'covenant-sighash',
    '51',
    ID,
    'e803000000000000',
    '0000000000000000',
    '0100',
    'e803000000000000',
    '51',
  ], { encoding: 'utf8' }).trim();
}

describe.skipIf(!ENGINE)('community version-1 sign request', () => {
  it('matches the engine and does not sign or submit', () => {
    const sighash = engineSighash();
    const request = communitySignJson({
      redeemHex: '51',
      sighashHex: sighash,
      covenantId: ID,
      inputAmount: 1000,
      lockTime: 0,
      outputs: [{ amount: 1000, redeemHex: '51' }],
    });
    expect(request.ok).toBe(true);
    expect(request.sighashHex).toBe(sighash);
    expect(request.txVersion).toBe(1);
    expect(request.signed).toBe(false);
    expect(request.broadcast).toBe(false);
    expect(request.submitted).toBe(false);
    expect(request.fundable).toBe(false);
    expect(request.holdsKey).toBe(false);
    expect(request.feeSompi).toBe(0);
  });

  it('refuses a default-outpoint engine digest when the outpoint changes, and does not submit', () => {
    const outpoint = '05'.repeat(32);
    const sighash = engineSighash();
    const wrong = communitySignJson({
      redeemHex: '51',
      sighashHex: sighash,
      covenantId: ID,
      outpointHex: outpoint,
      inputAmount: 1000,
      lockTime: 0,
      outputs: [{ amount: 1000, redeemHex: '51' }],
    });
    expect(wrong.ok).toBe(false);
    expect(wrong.reason).toContain('does not match');
    expect(wrong.submitted).toBe(false);
    expect(wrong.broadcast).toBe(false);
    expect(wrong.holdsKey).toBe(false);
    expect(JSON.stringify(wrong)).not.toContain('covenant-submit');
    expect(JSON.stringify(wrong)).not.toContain('node_url');
    const baseline = communitySignJson({
      redeemHex: '51',
      sighashHex: sighash,
      covenantId: ID,
      outputs: [{ amount: 1000, redeemHex: '51' }],
    });
    expect(baseline.ok).toBe(true);
    expect(baseline.outpointHex).not.toBe(outpoint);
  });

  it('refuses a digest from one covenant id when a different id is named, and does not submit', () => {
    const id = 'aa'.repeat(32);
    const sighash = engineSighash();
    const wrong = communitySignJson({
      redeemHex: '51',
      sighashHex: sighash,
      covenantId: id,
      inputAmount: 1000,
      lockTime: 0,
      outputs: [{ amount: 1000, redeemHex: '51' }],
    });
    expect(wrong.ok).toBe(false);
    expect(wrong.reason).toContain('does not match');
    expect(wrong.submitted).toBe(false);
    expect(wrong.broadcast).toBe(false);
    expect(JSON.stringify(wrong)).not.toContain('node_url');
    expect(JSON.stringify(wrong)).not.toContain('covenant-submit');
    const baseline = communitySignJson({
      redeemHex: '51',
      sighashHex: sighash,
      covenantId: ID,
      outputs: [{ amount: 1000, redeemHex: '51' }],
    });
    expect(baseline.ok).toBe(true);
    expect(baseline.covenantId).toBe(ID);
    expect(baseline.covenantId).not.toBe(id);
  });

  it('refuses a digest that is not the engine sighash', () => {
    const request = communitySignJson({
      redeemHex: '51',
      sighashHex: 'ab'.repeat(32),
      covenantId: ID,
      outputs: [{ amount: 1000, redeemHex: '51' }],
    });
    expect(request.ok).toBe(false);
    expect(request.signed).toBe(false);
    expect(request.broadcast).toBe(false);
    expect(request.reason).toContain('does not match');
  });
});
