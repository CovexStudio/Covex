import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { p2shLockHex } from './kaspaScript.js';
import { pushData } from './redeemer/covenantRedeemer.js';
import { replayBlob } from './replayBlob.js';
import { PRODUCT_DEPLOY_KINDS } from './productDeployAvailability.js';
import {
  CUSHION_BPS,
  CUSHION_ENGINE_ACCEPTED,
  MAX_CUSHION_POSITIONS,
  compileCushionMarket,
  cushionSettlement,
  cushionWitness,
  outcomeHash,
  TESTED_CUSHION_REDEEM_HEX,
  unsignedCushionLock,
  walletMaySignCushion,
} from './cushionMarket.js';
import { resolveToccataExec } from './testPinnedBinaries.js';

const ENGINE = resolveToccataExec();
const UNIT = 100_000_000n;

function hex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

function unhex(text) {
  return Uint8Array.from(Buffer.from(text, 'hex'));
}

function key(n) {
  const owner = new Uint8Array(32);
  owner[31] = n;
  return owner;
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

function roster() {
  return [
    { owner: key(1), side: 0, stake: 50n * UNIT, extra: 50n * UNIT },
    { owner: key(2), side: 1, stake: 100n * UNIT, extra: 0n },
  ];
}

describe.skipIf(!ENGINE)('cushion settlement', () => {
  it('returns only the cushion half of a losing extra, and keeps the base stake', () => {
    const paid = cushionSettlement({ positions: roster(), winningSide: 1 });
    expect(MAX_CUSHION_POSITIONS).toBe(2);
    expect(CUSHION_BPS).toBe(5000n);
    expect(paid.marketFee).toBe(4n * UNIT);
    expect(paid.cushions).toHaveLength(1);
    expect(paid.cushions[0].amount).toBe(25n * UNIT);
    expect(paid.winners).toHaveLength(1);
    const winner = paid.winners[0].amount;
    expect(winner).toBe(paid.locked - paid.marketFee - 25n * UNIT - paid.minerFee);
    expect(winner).toBeLessThan(paid.locked);
    const boosted = 50n * UNIT + (50n * UNIT * 2500n / 10000n);
    expect(boosted).toBe(625n * UNIT / 10n);
  });

  it('refuses a third position in the script and does not edit the eight-position list', () => {
    expect(() => cushionSettlement({
      positions: [
        { owner: key(1), side: 0, stake: 50n * UNIT, extra: 0n },
        { owner: key(3), side: 0, stake: 100n * UNIT, extra: 0n },
        { owner: key(2), side: 1, stake: 100n * UNIT, extra: 0n },
      ],
      winningSide: 0,
    })).toThrow(/at most 2/);
    const pool = readFileSync(new URL('./pool/script.js', import.meta.url), 'utf8');
    expect(pool).toContain('export const MAX_POSITIONS = 8');
    expect(pool).not.toContain('cushionMarket');
    expect(PRODUCT_DEPLOY_KINDS).not.toContain('cushion_market');
    expect(PRODUCT_DEPLOY_KINDS).toHaveLength(15);
  });
});

describe.skipIf(!ENGINE)('cushion redeem', () => {
  it('fits one script element, pays the frozen outputs, and stays unsigned', () => {
    const secret0 = new Uint8Array(32).fill(3);
    const secret1 = new Uint8Array(32).fill(4);
    const secretR = new Uint8Array(32).fill(5);
    const built = compileCushionMarket({
      positions: roster(),
      feeOwner: key(9),
      hSide0: outcomeHash(secret0),
      hSide1: outcomeHash(secret1),
      hRefund: outcomeHash(secretR),
    });
    expect(built.redeem.length).toBeLessThanOrEqual(520);
    expect(built.redeem.length).toBeGreaterThan(0);
    const lock = unhex(p2shLockHex(built.redeem));
    const witness = Uint8Array.from([...cushionWitness(secret1), ...pushData(built.redeem)]);
    const inputs = built.side1.rows.map((row, index) => ({
      txid: new Uint8Array(32).fill(index + 1),
      index: 0,
      amount: row.locked,
      sequence: 0n,
      sigop: 1,
      sigScript: index === 0 ? witness : new Uint8Array(),
      spk: lock,
      daa: 474_165_565n,
    }));
    const outputs = [
      { value: built.side1.marketFee, spk: p2pk(key(9)) },
      ...built.side1.cushions.map((row) => ({ value: row.amount, spk: p2pk(row.owner) })),
      ...built.side1.winners.map((row) => ({ value: row.amount, spk: p2pk(row.owner) })),
    ];
    const accepted = runReplay(replayBlob({ inputs, outputs }));
    expect(accepted.ok, `${accepted.error}\nredeem ${built.redeemHex}`).toBe(true);
    const dropped = [outputs[0], { value: outputs[1].value + outputs[2].value, spk: outputs[2].spk }];
    const refused = runReplay(replayBlob({ inputs, outputs: dropped }));
    expect(refused.ok).toBe(false);
    expect(CUSHION_ENGINE_ACCEPTED).toBe(true);
    expect(built.redeemHex).toBe(TESTED_CUSHION_REDEEM_HEX);
    expect(walletMaySignCushion(built.redeemHex)).toBe(true);
    expect(walletMaySignCushion('51')).toBe(false);
    expect(unsignedCushionLock(built.redeemHex)).toEqual({
      redeemHex: built.redeemHex,
      submit: false,
      sendsKas: false,
      transactionId: '',
    });
  });
});
