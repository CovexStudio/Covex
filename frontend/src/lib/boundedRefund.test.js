import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { blake2b } from '@noble/hashes/blake2b';
import { p2shLockHex } from './kaspaScript.js';
import { pushData } from './redeemer/covenantRedeemer.js';
import { replayBlob } from './replayBlob.js';
import { PRODUCT_DEPLOY_KINDS } from './productDeployAvailability.js';
import {
  BOUNDED_REFUND_ENGINE_ACCEPTED,
  MAX_REFUND_POSITIONS,
  compileBoundedRefund,
  outcomeHash,
  refundWitness,
  TESTED_REFUND_REDEEM_HEX,
  unsignedRefundLock,
  walletMaySignRefund,
} from './boundedRefund.js';
import { resolveToccataExec } from './testPinnedBinaries.js';

const ENGINE = resolveToccataExec();

function hex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

function unhex(text) {
  return Uint8Array.from(Buffer.from(text, 'hex'));
}

function runReplay(blob) {
  try {
    execFileSync(ENGINE, ['replay', hex(blob)], { stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, error: '' };
  } catch (error) {
    const stderr = error.stderr ? error.stderr.toString() : '';
    const stdout = error.stdout ? error.stdout.toString() : '';
    return { ok: false, error: (stderr || stdout || error.message).trim() };
  }
}

function p2pk(owner) {
  const out = new Uint8Array(34);
  out[0] = 0x20;
  out.set(owner, 1);
  out[33] = 0xac;
  return out;
}

describe.skipIf(!ENGINE)('bounded refund script', () => {
  it('returns every stake, fits one script element, and the engine accepts that spend', () => {
    const secretA = new Uint8Array(32).fill(3);
    const secretB = new Uint8Array(32).fill(4);
    const owners = [1, 2, 3, 4].map((n) => {
      const owner = new Uint8Array(32);
      owner[31] = n;
      return owner;
    });
    const stakes = [2_000_000n, 3_000_000n, 4_000_000n, 5_000_000n];
    const built = compileBoundedRefund({
      positions: owners.map((owner, index) => ({ owner, stake: stakes[index] })),
      hA: outcomeHash(secretA),
      hB: outcomeHash(secretB),
    });
    expect(built.redeem.length).toBeLessThanOrEqual(520);
    expect(built.redeem.length).toBeGreaterThan(0);
    expect(MAX_REFUND_POSITIONS).toBe(4);
    built.rows.forEach((row, index) => {
      expect(row.amount < row.stake).toBe(true);
      expect(row.amount + 5000n).toBe(row.stake);
      expect(Buffer.from(row.owner).equals(Buffer.from(owners[index]))).toBe(true);
    });
    expect(built.redeem.length).toBeLessThanOrEqual(520);
    const returned = built.rows.reduce((sum, row) => sum + row.amount, 0n);
    const locked = stakes.reduce((sum, stake) => sum + stake, 0n);
    expect(returned + 20000n).toBe(locked);
    const lock = unhex(p2shLockHex(built.redeem));
    const witness = Uint8Array.from([...refundWitness(secretA), ...pushData(built.redeem)]);
    const inputs = built.rows.map((row, index) => ({
      txid: new Uint8Array(32).fill(index + 1),
      index: 0,
      amount: row.stake,
      sequence: 0n,
      sigop: 1,
      sigScript: index === 0 ? witness : new Uint8Array(),
      spk: lock,
      daa: 474_165_565n,
    }));
    const outputs = built.rows.map((row) => ({ value: row.amount, spk: p2pk(row.owner) }));
    const accepted = runReplay(replayBlob({ inputs, outputs }));
    expect(accepted.ok, accepted.error).toBe(true);
    const taken = outputs.map((row, index) => (
      index === 0 ? { value: locked - 20000n, spk: row.spk } : row
    ));
    const refused = runReplay(replayBlob({ inputs, outputs: taken }));
    expect(refused.ok).toBe(false);
    expect(PRODUCT_DEPLOY_KINDS).not.toContain('bounded_refund');
    expect(PRODUCT_DEPLOY_KINDS).toHaveLength(15);
    const pool = readFileSync(new URL('./pool/script.js', import.meta.url), 'utf8');
    expect(pool).toContain('export const MAX_POSITIONS = 8');
    expect(pool).not.toContain('boundedRefund');
    expect(built.redeemHex).toBe(TESTED_REFUND_REDEEM_HEX);
    expect(BOUNDED_REFUND_ENGINE_ACCEPTED).toBe(true);
    expect(walletMaySignRefund(built.redeemHex)).toBe(true);
    expect(walletMaySignRefund('51')).toBe(false);
    expect(unsignedRefundLock(built.redeemHex)).toEqual({
      redeemHex: built.redeemHex,
      submit: false,
      sendsKas: false,
      transactionId: '',
    });
    expect(blake2b(secretA, { dkLen: 32 })).toEqual(outcomeHash(secretA));
  });
});
