// Unsigned amount-state transaction for the two continuations the engine accepted.
// signed is false. broadcast is false. This module does not submit the transaction.

import { blake2b } from '@noble/hashes/blake2b';
import { calcTxSighashHex } from './redeemer/spendSighash.js';
import {
  LOCAL_COVENANT_ID,
  REDEEM_BYTES,
  STATE_LENGTH,
  STATE_OFFSET,
  encodeAmountWitness,
  redeemWithAmount,
  toHex,
} from './covenantSpendBytes.js';

/** Outpoint used by execute_covenant: 32 bytes of 0x04. */
export const ENGINE_OUTPOINT = '04'.repeat(32);
export const ENGINE_DAA = 474165565;
export const ENGINE_SIGOP = 160;
export const ENGINE_VALUE_SOMPI = 1000;

export const AMOUNT_REDEEM_HEX = '6b08e8030000000000006c7604249d2ebf87637578825897009d7578827c75589654a169b9cf76d07654a16978d27654a16900005379787853799454a1697652799f6376577978d17678c902c60294515193935279c902c60294515193935893bc56797893577a7553795193557a757b757b757b75727b687652799f6376577978d17678c902c60294515193935279c902c60294515193935893bc56797893577a7553795193557a757b757b757b75727b687652799f6376577978d17678c902c60294515193935279c902c60294515193935893bc56797893577a7553795193557a757b757b757b75727b687652799f6376577978d17678c902c60294515193935279c902c60294515193935893bc56797893577a7553795193557a757b757b757b75727b6800005a79827c755896787853799454a1697652799f63765b7978d35e79527958957658937f56797893577a757801087858cd7eb976c902c60294765193bc7c7eb976c97602bc82937cbc7eaa02000001aa7e01207e7c7e01877e5479c38854795193567a75777b757b757b75727b687652799f63765b7978d35e79527958957658937f56797893577a757801087858cd7eb976c902c60294765193bc7c7eb976c97602bc82937cbc7eaa02000001aa7e01207e7c7e01877e5479c38854795193567a75777b757b757b75727b687652799f63765b7978d35e79527958957658937f56797893577a757801087858cd7eb976c902c60294765193bc7c7eb976c97602bc82937cbc7eaa02000001aa7e01207e7c7e01877e5479c38854795193567a75777b757b757b75727b687652799f63765b7978d35e79527958957658937f56797893577a757801087858cd7eb976c902c60294765193bc7c7eb976c97602bc82937cbc7eaa02000001aa7e01207e7c7e01877e5479c38854795193567a75777b757b757b75727b6857795479a2697575757575757575757575757551676a68';

function p2shScript(redeem) {
  const hash = blake2b(redeem, { dkLen: 32 });
  const script = new Uint8Array(35);
  script[0] = 0xaa;
  script[1] = 0x20;
  script.set(hash, 2);
  script[34] = 0x87;
  return toHex(script);
}

function amountRedeem() {
  const out = new Uint8Array(AMOUNT_REDEEM_HEX.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(AMOUNT_REDEEM_HEX.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function closed(reason) {
  return {
    ok: false,
    signed: false,
    broadcast: false,
    fundable: false,
    sighashHex: '',
    reason,
  };
}

/**
 * Unsigned transaction for keep 1000 or lower 1000 to 900.
 * Any other amount fails before a sighash is built.
 */
export function unsignedAmountTx(toAmount) {
  if (typeof toAmount !== 'bigint' && !Number.isSafeInteger(toAmount)
      && !(typeof toAmount === 'string' && /^\d{1,19}$/.test(toAmount))) {
    return closed('The next amount must be a whole number. No sighash is built.');
  }
  const exact = BigInt(toAmount);
  if (exact < 0n) return closed('The next amount cannot be negative. No sighash is built.');
  const to = exact <= 1000n ? Number(exact) : null;
  if (exact > 1000n) return closed('The output amount is above the input state. No sighash is built.');
  if (to !== 1000 && to !== 900) {
    return closed('This page builds the unsigned transaction for keep 1000 and for lower 1000 to 900.');
  }
  const inputRedeem = amountRedeem();
  const outputRedeem = redeemWithAmount(inputRedeem, to);
  const inputScript = p2shScript(inputRedeem);
  const outputScript = p2shScript(outputRedeem);
  const sighashHex = calcTxSighashHex({
    version: 0,
    lockTime: 0,
    gas: 0,
    payloadHex: '',
    inputIndex: 0,
    inputs: [{
      transactionId: ENGINE_OUTPOINT,
      index: 0,
      sequence: 0,
      sigOpCount: ENGINE_SIGOP,
      amountSompi: ENGINE_VALUE_SOMPI,
      prevSpkVersion: 0,
      prevSpkHex: inputScript,
    }],
    outputs: [{
      valueSompi: ENGINE_VALUE_SOMPI,
      scriptVersion: 0,
      scriptHex: outputScript,
    }],
  });
  return {
    ok: true,
    signed: false,
    broadcast: false,
    fundable: false,
    version: 0,
    lockTime: 0,
    daa: ENGINE_DAA,
    covenantId: LOCAL_COVENANT_ID,
    stateOffset: STATE_OFFSET,
    stateLength: STATE_LENGTH,
    redeemBytes: REDEEM_BYTES,
    input: {
      transactionId: ENGINE_OUTPOINT,
      index: 0,
      sequence: 0,
      sigOpCount: ENGINE_SIGOP,
      valueSompi: ENGINE_VALUE_SOMPI,
      stateAmount: 1000,
      scriptHex: inputScript,
    },
    output: {
      valueSompi: ENGINE_VALUE_SOMPI,
      stateAmount: to,
      scriptHex: outputScript,
      authorizingInput: 0,
      covenantId: LOCAL_COVENANT_ID,
    },
    witnessHex: toHex(encodeAmountWitness([to])),
    sighashHex,
    reason: 'Unsigned transaction. signed is false. This page does not submit it. The sighash covers the version-0 input and output. It is not a signature.',
  };
}

