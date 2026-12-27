import { homePath } from '../../../scripts/operator-paths.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { p2shScriptHex } from '../ticket10.js';
import { calcTxSighashHex } from './spendSighash.js';

const ENGINE = [
  process.env.COVEX_TOCCATA_EXEC,
  '/srv/covex/bin/toccata-exec',
  '/workspace/covex/wv1/toccata-exec',
  homePath('work/covex-studio/backend/toccata-engine/target/release/toccata-exec'),
].find((p) => p && existsSync(p)) || '/srv/covex/bin/toccata-exec';
const REDEEM = new Uint8Array([0x51]);
const LOCK = p2shScriptHex(REDEEM);
const ID = '07'.repeat(32);

function engine(versionHex) {
  return execFileSync(ENGINE, [
    'covenant-sighash',
    '51',
    ID,
    'e803000000000000',
    '0000000000000000',
    versionHex,
    'e803000000000000',
    '51',
  ], { encoding: 'utf8' }).trim();
}

function page(version, covenant) {
  return calcTxSighashHex({
    version,
    lockTime: 0,
    gas: 0,
    payloadHex: '',
    inputIndex: 0,
    inputs: [{
      transactionId: '04'.repeat(32),
      index: 0,
      amountSompi: 1000,
      sequence: 0,
      sigOpCount: 160,
      prevSpkVersion: 0,
      prevSpkHex: LOCK,
    }],
    outputs: [{
      valueSompi: 1000,
      scriptVersion: 0,
      scriptHex: LOCK,
      covenant,
    }],
  });
}

describe('version 1 covenant sighash', () => {
  it('matches the engine and differs from version 0', () => {
    const committed = engine('0100');
    const open = engine('0000');
    expect(page(1, { authorizingInput: 0, covenantId: ID })).toBe(committed);
    expect(page(0)).toBe(open);
    expect(committed).not.toBe(open);
  });
});
