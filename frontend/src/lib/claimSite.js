// A covenant made anywhere Kaspa accepts can keep a page on this device.
// This module does not submit, fund, or write an index row.

import { blake2b } from '@noble/hashes/blake2b';
import { normalizeScriptHex } from './kaspaScript.js';
import { ADDRESS_VERSION, encodeKaspaAddress } from './multiparty/kaspaAddress.js';

const SCHEMA = 'covex.claim-site.v1';

export function claimTxId(raw) {
  const bare = String(raw || '').trim().toLowerCase().replace(/^0x/, '').split(':')[0];
  return /^[0-9a-f]{64}$/.test(bare) ? bare : '';
}

export function claimRedeemHex(raw) {
  const hex = normalizeScriptHex(raw);
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return '';
  return hex;
}

function redeemBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

/** 32-byte blake2b of a redeem. This is the script id, not a funding transaction. */
export function claimScriptId(redeemHex) {
  const hex = claimRedeemHex(redeemHex);
  if (!hex) return '';
  return bytesToHex(blake2b(redeemBytes(hex), { dkLen: 32 }));
}

/** P2SH address for a redeem, or '' when the redeem is not hex. */
export function claimLockAddress(redeemHex) {
  const id = claimScriptId(redeemHex);
  if (!id) return '';
  const hash = redeemBytes(id);
  return encodeKaspaAddress(hash, { version: ADDRESS_VERSION.SCRIPT_HASH });
}

function storage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function key(tx) {
  return `covex.claimSite.${tx}`;
}

function cleanLocks(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    const id = claimTxId(row?.id || row?.tx);
    if (!id || out.some((item) => item.id === id)) continue;
    out.push({
      id,
      name: String(row?.name || '').trim().slice(0, 80),
      address: String(row?.address || '').trim().slice(0, 120),
    });
  }
  return out;
}

// The entry names (and their argument names) a lock's own source declares.
// Every entry the source declares, with no cap. Nothing here invents an entry or a witness.
export function cleanEntries(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  const word = (v) => String(v || '').trim().slice(0, 64);
  for (const row of rows) {
    const name = word(row?.name);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || out.some((item) => item.name === name)) continue;
    const args = (Array.isArray(row?.args) ? row.args : [])
      .map((arg) => ({ name: word(arg?.name), type: word(arg?.type) }))
      .filter((arg) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(arg.name));
    out.push({ name, args });
  }
  return out;
}

export function saveClaimSite({ tx, name, description, redeemHex, idKind, locks, entries, origin } = {}) {
  const id = claimTxId(tx);
  const store = storage();
  if (!id || !store) return null;
  const redeem = claimRedeemHex(redeemHex);
  const kind = idKind === 'script' || idKind === 'program' ? idKind : 'lock';
  const body = {
    schema: SCHEMA,
    tx: id,
    idKind: kind,
    name: String(name || '').trim().slice(0, 80),
    description: String(description || '').trim().slice(0, 400),
    redeemHex: redeem,
    address: kind === 'program' ? '' : claimLockAddress(redeem),
    locks: cleanLocks(locks).filter((row) => row.id !== id),
    entries: cleanEntries(entries),
    savedAt: Date.now(),
  };
  // Where the covenant came from: 'claim' for one claimed on /claim, 'deploy' for
  // one funded from Build. A compile alone has no origin. Studio opens only for
  // a covenant with an origin. A later save keeps the first origin.
  const prior = loadClaimSite(id);
  const kept = ['claim', 'deploy'].includes(origin) ? origin : (['claim', 'deploy'].includes(prior?.origin) ? prior.origin : '');
  if (kept) body.origin = kept;
  try {
    store.setItem(key(id), JSON.stringify(body));
    return body;
  } catch {
    return null;
  }
}

export function listClaimSites() {
  const store = storage();
  if (!store || typeof store.key !== 'function' || typeof store.length !== 'number') return [];
  const out = [];
  for (let i = 0; i < store.length; i += 1) {
    const stored = store.key(i);
    if (!stored || !stored.startsWith('covex.claimSite.')) continue;
    const row = loadClaimSite(stored.slice('covex.claimSite.'.length));
    if (row) out.push(row);
  }
  return out;
}

export function loadClaimSite(tx) {
  const id = claimTxId(tx);
  const store = storage();
  if (!id || !store) return null;
  try {
    const raw = JSON.parse(store.getItem(key(id)) || 'null');
    if (!raw || raw.schema !== SCHEMA || raw.tx !== id) return null;
    return raw;
  } catch {
    return null;
  }
}

/** A Studio row for a lock this browser saved. It is not an index record. */
export function localCovenantFromClaim(record) {
  const id = claimTxId(record?.tx);
  if (!id) return null;
  const name = String(record.name || '').trim();
  const description = String(record.description || '').trim();
  const program = record.idKind === 'program';
  const address = program ? '' : String(record.address || claimLockAddress(record.redeemHex) || '');
  return {
    tx_id: id,
    address,
    p2sh_address: address,
    redeem_script_hex: claimRedeemHex(record.redeemHex),
    creator_addr: '',
    covenant_type: 'external',
    classification_source: 'local-claim',
    network: 'mainnet',
    funding_state: 'unverified',
    current_balance_kas: null,
    spendable: null,
    local_only: true,
    ...(program ? { id_kind: 'program' } : {}),
    ...(record.idKind === 'script' ? { id_kind: 'script' } : {}),
    locks: cleanLocks(record.locks),
    entries: cleanEntries(record.entries),
    custom_ui_config: { name, description },
    custom_ui_html: '',
  };
}

/** Forget one saved covenant on this device. The coin and the chain are untouched. */
export function forgetClaimSite(tx) {
  const id = claimTxId(tx);
  const store = storage();
  if (!id || !store) return false;
  try {
    store.removeItem(key(id));
    return true;
  } catch {
    return false;
  }
}
