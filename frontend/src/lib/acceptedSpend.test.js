import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { pushData } from './redeemer/covenantRedeemer.js';
import { p2shLockHex } from './kaspaScript.js';
import { replayBlob } from './replayBlob.js';
import { CHESS_RAIL } from './covenantRails.js';
import {
  buildOpeningE4,
  buildPoolSettlement,
  hashSecret,
  signVersion0Input,
} from './acceptedSpend.js';
import { OPENING_E4_NEXT_LOCK } from './chessOpeningHop.js';
import { p2shAddress } from './chessMachine.js';
import { resolveToccataExec } from './testPinnedBinaries.js';

const ENGINE = resolveToccataExec();

function hex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

function unhex(text) {
  return Uint8Array.from(Buffer.from(text, 'hex'));
}

function key(fill) {
  const secret = new Uint8Array(32);
  secret[31] = fill;
  return { secret, xonly: schnorr.getPublicKey(secret) };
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

describe.skipIf(!ENGINE)('accepted local spends', () => {
  it('builds one chess hop the engine accepts and does not name a transaction id', () => {
    expect(CHESS_RAIL.onKaspa).toBe(false);
    const hop = buildOpeningE4({
      white: key(7),
      black: key(8),
      fee: key(9),
      outpoint: new Uint8Array(32).fill(0x11),
    });
    expect(hop.san).toBe('e4');
    expect(hop.submit).toBe(false);
    expect(hop.transactionId).toBe('');
    expect(hop.onKaspa).toBe(false);
    expect(p2shAddress(hop.next)).toBe(OPENING_E4_NEXT_LOCK);
    const outputs = [{ value: hop.amount, spk: hop.nextSpk }];
    let sigop = 1;
    let result = { ok: false, error: '' };
    for (let attempt = 0; attempt < 30 && !result.ok; attempt += 1) {
      const sig65 = signVersion0Input({
        secret: key(7).secret,
        txid: hop.txid,
        index: 0,
        amount: hop.amount,
        sigop,
        spk: hop.spk,
        outputs,
      });
      const sigScript = Uint8Array.from([...sig65, ...hop.tail]);
      result = runReplay(replayBlob({
        inputs: [{
          txid: hop.txid,
          index: 0,
          amount: hop.amount,
          sequence: 0n,
          sigop,
          sigScript,
          spk: hop.spk,
          daa: 571000000n,
        }],
        outputs,
      }));
      if (!result.ok && /scriptunit/i.test(result.error.replace(/\s+/g, ''))) sigop += 1;
      else break;
    }
    expect(result.ok, result.error).toBe(true);
  });

  it('builds one pool settlement the engine accepts and keeps the secret off the returned id', () => {
    const owners = [1, 2].map((n) => key(n));
    const fee = key(10);
    const operator = key(11);
    const treasury = key(12);
    const secret = new Uint8Array(32).fill(8);
    const other = new Uint8Array(32).fill(9);
    const kas = 100_000_000n;
    const positions = [
      { owner: owners[0].xonly, side: 0, stake: 100n * kas, extra: 0n },
      { owner: owners[1].xonly, side: 1, stake: 50n * kas, extra: 0n },
    ];
    const plan = buildPoolSettlement({
      positions,
      hA: hashSecret(other),
      hB: hashSecret(secret),
      deadlineDaa: 474_000_000n,
      rates: { feeBps: 200, cushionBps: 5000, operatorBps: 2500, treasuryBps: 2500 },
      feeKey: fee.xonly,
      operatorKey: operator.xonly,
      treasuryKey: treasury.xonly,
      secret,
      side: 1,
    });
    expect(plan.submit).toBe(false);
    expect(plan.transactionId).toBe('');
    expect(plan.secretOnWire).toBe(false);
    expect(plan.built.redeem.length).toBeGreaterThan(0);
    const lock = unhex(p2shLockHex(plan.built.redeem));
    const inputs = plan.built.coins.map((coin, index) => ({
      txid: new Uint8Array(32).fill(index + 1),
      index: 0,
      amount: coin.amount,
      sequence: 0n,
      sigop: 1,
      sigScript: index === 0 ? plan.witness : new Uint8Array(),
      spk: lock,
      daa: 474_165_565n,
    }));
    const accepted = runReplay(replayBlob({ inputs, outputs: plan.outputs }));
    expect(accepted.ok, accepted.error).toBe(true);
    const changed = plan.outputs.map((row, index) => (
      index === 0 ? { ...row, value: row.value + 1n } : row
    ));
    expect(runReplay(replayBlob({ inputs, outputs: changed })).ok).toBe(false);
    expect(pushData(secret).length).toBeGreaterThan(32);
  });
});
