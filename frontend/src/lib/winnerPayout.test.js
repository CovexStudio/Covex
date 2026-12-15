import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bytesToHex, pushData, push65 } from './redeemer/covenantRedeemer.js';
import {
  MAX_ELEMENT,
  MEASURED_REDEEM_LEN,
  PAY_TAG,
  REFUND_TAG,
  WINNER_PAYOUT_SOURCE,
  buildPayWitness,
  buildRefundWitness,
  isWinnerPayout,
  payTagHex,
  payoutFundable,
  refundTagHex,
} from './winnerPayout.js';
import { resolveSilverc } from './testPinnedBinaries.js';

const SILVERC = resolveSilverc();
const PINNED_SHA256 = '1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f';

function silvercPin() {
  try {
    const bin = readFileSync(SILVERC);
    return createHash('sha256').update(bin).digest('hex') === PINNED_SHA256;
  } catch {
    return false;
  }
}

function executedA6(bytes) {
  let count = 0;
  let i = 0;
  while (i < bytes.length) {
    const op = bytes[i];
    if (op >= 1 && op <= 75) {
      i += 1 + op;
      continue;
    }
    if (op === 0x4c) {
      i += 2 + bytes[i + 1];
      continue;
    }
    if (op === 0x4d) {
      i += 3 + (bytes[i + 1] | (bytes[i + 2] << 8));
      continue;
    }
    if (op === 0x4e) {
      const len = bytes[i + 1] | (bytes[i + 2] << 8) | (bytes[i + 3] << 16) | (bytes[i + 4] << 24);
      i += 5 + len;
      continue;
    }
    if (op === 0xa6) count += 1;
    i += 1;
  }
  return count;
}

describe.skipIf(!SILVERC)('winner payout source', () => {
  it('matches only the hash-pin source and stays unfundable', () => {
    expect(isWinnerPayout(WINNER_PAYOUT_SOURCE)).toBe(true);
    expect(isWinnerPayout(`${WINNER_PAYOUT_SOURCE}\n`)).toBe(false);
    expect(isWinnerPayout(WINNER_PAYOUT_SOURCE.replace('verifyingKeyHash', 'verifyingKey'))).toBe(false);
    expect(isWinnerPayout('')).toBe(false);
    expect(payoutFundable()).toBe(false);
    expect(payTagHex()).toBe('d3c386a5');
    expect(refundTagHex()).toBe('17a2027b');
    const file = readFileSync(new URL('./winnerPayout.js', import.meta.url), 'utf8');
    expect(file).toContain('export function payoutFundable() {\n  return false;\n}');
  });

  it('pushes proof, winner, statement, verifying key, then the pay tag', () => {
    const proof = Uint8Array.from({ length: 80 }, () => 0x11);
    const winner = Uint8Array.from({ length: 32 }, () => 0x22);
    const statement = Uint8Array.from({ length: 32 }, () => 0x33);
    const verifyingKey = Uint8Array.from({ length: 296 }, () => 0x44);
    const got = buildPayWitness({ proof, winner, statement, verifyingKey });
    const expected = concat([
      pushData(proof),
      pushData(winner),
      pushData(statement),
      pushData(verifyingKey),
      pushData(PAY_TAG),
    ]);
    expect(bytesToHex(got)).toBe(bytesToHex(expected));
    expect(got[0]).toBe(0x4c);
    expect(got[1]).toBe(80);
    expect(bytesToHex(got.subarray(got.length - 5))).toBe(`04${bytesToHex(PAY_TAG)}`);
    expect(() => buildPayWitness({
      proof: new Uint8Array(0),
      winner,
      statement,
      verifyingKey,
    })).toThrow(/proof/);
    expect(() => buildPayWitness({
      proof,
      winner: new Uint8Array(31),
      statement,
      verifyingKey,
    })).toThrow(/winner/);
    expect(() => buildPayWitness({
      proof,
      winner,
      statement,
      verifyingKey: new Uint8Array(MAX_ELEMENT + 1),
    })).toThrow(/verifying key/);
  });

  it('pushes the signature slot, then the refund tag', () => {
    const signature = Uint8Array.from({ length: 64 }, () => 0xab);
    const got = buildRefundWitness({ signature });
    expect(bytesToHex(got)).toBe(bytesToHex(concat([push65(signature), pushData(REFUND_TAG)])));
    expect(bytesToHex(got)).not.toContain(bytesToHex(PAY_TAG));
    expect(() => buildRefundWitness({ signature: new Uint8Array(63) })).toThrow(/signature/);
  });

  it('compiles on the pinned compiler to 333 bytes with one executed precompile', () => {
    expect(silvercPin()).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), 'winner-payout-'));
    const sourcePath = join(dir, 'source.sil');
    const ctorPath = join(dir, 'ctor.json');
    const outPath = join(dir, 'out.json');
    writeFileSync(sourcePath, WINNER_PAYOUT_SOURCE);
    const hash = Array(32).fill(2);
    const funder = Array(32).fill(17);
    const matchId = Array(32).fill(0);
    writeFileSync(ctorPath, JSON.stringify([
      { kind: 'bytes', value: hash, data: hash },
      { kind: 'int', value: 1000, data: 1000 },
      { kind: 'bytes', value: funder, data: funder },
      { kind: 'int', value: 100, data: 100 },
      { kind: 'bytes', value: matchId, data: matchId },
    ]));
    execFileSync(SILVERC, [sourcePath, '--constructor-args', ctorPath, '-o', outPath], { stdio: 'pipe' });
    const doc = JSON.parse(readFileSync(outPath, 'utf8'));
    const contract = doc.contracts.WinnerPayout;
    const bytecode = Uint8Array.from(contract.compiled.bytecode);
    expect(bytecode.length).toBe(MEASURED_REDEEM_LEN);
    expect(bytecode.length).toBeLessThanOrEqual(MAX_ELEMENT);
    expect(executedA6(bytecode)).toBe(1);
    expect(contract.entries.pay.dispatch_tag).toBe(payTagHex());
    expect(contract.entries.refund.dispatch_tag).toBe(refundTagHex());
  });
});

function concat(parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let off = 0;
  for (const part of parts) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}
