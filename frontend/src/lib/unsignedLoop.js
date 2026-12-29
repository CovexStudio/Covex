import { assertOpcodeOperation } from './opcodePolicy.js';
// Unsigned bind, fund intent, and spend plan for a compiled redeem.
// Nothing here signs, posts a fund, calls prepare_spend, or stamps an engine check.
// silverc output alone stays Compiled (unchecked).

import { blake2b } from '@noble/hashes/blake2b';
import { LABEL_UNCHECKED } from './execVerify.js';
import { readAbiActions } from './actions/deriveAbiPanel.js';
import { decodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import { p2shAddressFromRedeem } from './studio/deadmanScript.js';

export const UNSIGNED_LOOP_NOTE = 'Unsigned plan. signed is false. broadcast is false. exec_verified is false. This page does not call prepare_spend and does not submit a fund.';
export const CLOSED_PLAN_REASON = 'Bind stays closed until this script compiles.';
export const STALE_PLAN_REASON = 'The source changed after this compile. Compile again before the unsigned plan.';
export const SPEND_NOTE = 'This is not a prepare_spend response. That route is for an indexed covenant. This page does not broadcast.';
export const FUND_NOTE = 'Fund intent only. Nothing is posted.';
export const SIGHASH_SLOT = 'wallet signs this sighash';
export const WITNESS_LIST_NOTE = 'Script arguments. This page does not fill them. A signature stays in the wallet.';

const SECRET_NAME = /^(seed|wif|mnemonic|privatekey|private_key|privkey|xprv)$/i;
const MAX_SOMPI = 18446744073709551615n;

const SLOT_TEXT = Object.freeze({
  sig: SIGHASH_SLOT,
  pubkey: '32-byte x-only key',
  bytes: 'witness bytes, not a key',
  int: 'integer witness value',
  bool: 'boolean witness value',
});

function blank(reason) {
  return {
    ok: false,
    reason,
    signed: false,
    broadcast: false,
    exec_verified: false,
    verification: 'unchecked',
    prepare_spend_called: false,
    submitted: false,
    label: LABEL_UNCHECKED,
    redeem_hex: null,
    p2sh_script_hex: null,
    lock_note: '',
    address: null,
    address_note: '',
    witness: [],
    witness_note: '',
    fund: {
      ok: false,
      amount_sompi: null,
      address: null,
      submitted: false,
      note: FUND_NOTE,
      reason: '',
    },
    spend: {
      signed: false,
      broadcast: false,
      exec_verified: false,
      verification: 'unchecked',
      prepare_spend_called: false,
      note: SPEND_NOTE,
    },
  };
}

function redeemBytes(hex) {
  const clean = String(hex || '').trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length < 2 || clean.length % 2 !== 0) return null;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function hexOf(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function derivedLock(bytes) {
  return `aa20${hexOf(blake2b(bytes, { dkLen: 32 }))}87`;
}

function payloadOf(address) {
  try {
    const decoded = decodeKaspaAddress(address);
    if (decoded.version !== ADDRESS_VERSION.SCRIPT_HASH) return null;
    return hexOf(decoded.payload);
  } catch {
    return null;
  }
}

export function witnessSlots(abiDoc) {
  const read = readAbiActions(abiDoc);
  if (!read) {
    return { ok: false, reason: 'The compiler returned no ABI, so the witness list stays closed.', slots: [] };
  }
  if (read.entries.length === 0) {
    return { ok: false, reason: 'The compiler returned no entry, so the witness list stays closed.', slots: [] };
  }
  const slots = [];
  for (const entry of read.entries) {
    const inputs = Array.isArray(entry.inputs) ? entry.inputs : [];
    inputs.forEach((inp, index) => {
      const name = String(inp?.name ?? '');
      const typeName = String(inp?.type_name ?? '');
      if (SECRET_NAME.test(name) || SECRET_NAME.test(typeName)) {
        slots.push({ secret: true });
        return;
      }
      slots.push({
        entry: String(entry.name ?? ''),
        index,
        name,
        type_name: typeName,
        role: Object.prototype.hasOwnProperty.call(SLOT_TEXT, typeName) ? typeName : 'unknown',
        text: SLOT_TEXT[typeName] || 'this type stays a placeholder',
        holds_key: false,
        value: null,
      });
    });
  }
  if (slots.some((slot) => slot.secret)) {
    return { ok: false, reason: 'This plan refuses a signing-secret field.', slots: [] };
  }
  return { ok: true, reason: '', slots };
}

/** Exact KAS text for a sompi amount. Empty when the amount is not a whole sompi count. */
export function sompiKasLabel(sompi) {
  if (sompi == null || !/^[1-9]\d{0,19}$/.test(String(sompi))) return '';
  const n = BigInt(sompi);
  const whole = n / 100000000n;
  const frac = n % 100000000n;
  if (frac === 0n) return `${whole.toString()} KAS`;
  const fracText = frac.toString().padStart(8, '0').replace(/0+$/, '');
  return `${whole.toString()}.${fracText} KAS`;
}

/** One fund sentence. An amount stays local, and the KAS text is display only. */
export function fundAmountLine(fund, kasLabel = '') {
  if (!fund?.ok) return fund?.reason || '';
  if (!fund.amount_sompi) return fund.note || '';
  const kas = kasLabel ? ` (${kasLabel})` : '';
  return `${fund.note} ${fund.amount_sompi} sompi${kas}.`;
}

export function parseFundSompi(raw) {
  if (raw == null || String(raw).trim() === '') return { ok: true, sompi: null, reason: '' };
  const text = String(raw).trim();
  if (!/^[1-9]\d{0,19}$/.test(text) || BigInt(text) > MAX_SOMPI) {
    return {
      ok: false,
      sompi: null,
      reason: 'The fund amount is a positive whole number of sompi, or leave it empty. Nothing is posted.',
    };
  }
  return { ok: true, sompi: text, reason: '' };
}

export function unsignedPlan({ compile, amountSompi, blockedReason = '' } = {}) {
  if (blockedReason) return blank(String(blockedReason));
  if (!compile || compile.success === false) return blank(CLOSED_PLAN_REASON);
  if (compile.covenant_template === true) {
    return blank('This is a covenant pattern. This page does not show a lock address. The state coin is a different output, and this page does not build that transaction.');
  }
  const language = compile.language;
  if (language && language !== 'silverscript' && language !== 'continuation') {
    return blank('This compile is not a redeem script, so the fund intent stays closed.');
  }
  const redeemHex = typeof compile.script_hex === 'string' ? compile.script_hex.trim().replace(/^0x/i, '').toLowerCase() : '';
  if (!redeemHex) return blank(CLOSED_PLAN_REASON);
  if (redeemHex === 'a6') return blank('This page refuses a bare opcode 0xa6.');
  if (redeemHex === '00') return blank('This page refuses an empty script.');
  const bytes = redeemBytes(redeemHex);
  if (!bytes) return blank('The redeem hex is not even-length hex, so the plan stays closed.');

  try { assertOpcodeOperation(redeemHex,{network:'mainnet',operation:'fund'}); }
  catch (error) { return blank(error.message); }
  const witness = witnessSlots(compile.abi ?? compile);
  if (witness.slots.some((slot) => slot.secret) || witness.reason === 'This plan refuses a signing-secret field.') {
    return blank(witness.reason);
  }

  const lock = derivedLock(bytes);
  let address = null;
  try {
    address = p2shAddressFromRedeem(bytes, 'kaspa');
  } catch {
    address = null;
  }
  let shownLock = lock;
  let addressNote = '';
  let lockNote = '';
  if (!address || payloadOf(address) !== lock.slice(4, 68)) {
    address = null;
    shownLock = null;
    addressNote = 'This redeem did not encode an address.';
    lockNote = 'The lock script does not match this redeem, so this intent does not name it.';
  }
  if (typeof compile.address === 'string' && compile.address.trim()) {
    const given = compile.address.trim();
    if (!address || given.toLowerCase() !== address.toLowerCase()) {
      address = null;
      shownLock = null;
      addressNote = 'The compiled address and the address derived from this redeem differ, so this intent names neither.';
      lockNote = lockNote || 'The lock script does not match this redeem, so this intent does not name it.';
    }
  }
  if (typeof compile.p2sh_script_hex === 'string' && compile.p2sh_script_hex.trim()) {
    const givenLock = compile.p2sh_script_hex.trim().replace(/^0x/i, '').toLowerCase();
    if (givenLock !== lock) {
      shownLock = null;
      address = null;
      lockNote = 'The lock script does not match this redeem, so this intent does not name it.';
      if (!addressNote) {
        addressNote = 'The lock on this compile does not match the redeem, so this intent names no address.';
      }
    }
  }

  const amount = parseFundSompi(amountSompi);
  return {
    ok: true,
    reason: '',
    signed: false,
    broadcast: false,
    exec_verified: false,
    verification: 'unchecked',
    prepare_spend_called: false,
    submitted: false,
    label: LABEL_UNCHECKED,
    redeem_hex: redeemHex,
    p2sh_script_hex: shownLock,
    lock_note: lockNote,
    address,
    address_note: address ? '' : addressNote,
    witness: witness.ok ? witness.slots : [],
    witness_note: witness.ok ? '' : witness.reason,
    fund: {
      ok: amount.ok,
      amount_sompi: amount.ok ? amount.sompi : null,
      address,
      submitted: false,
      note: FUND_NOTE,
      reason: amount.reason,
    },
    spend: {
      signed: false,
      broadcast: false,
      exec_verified: false,
      verification: 'unchecked',
      prepare_spend_called: false,
      note: SPEND_NOTE,
    },
  };
}
