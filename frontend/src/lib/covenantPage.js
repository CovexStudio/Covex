import { loadBuildCompile } from './studioEntries.js';
// A website for a script this page compiled. The id is the redeem hash.
// It is not a funding transaction, and this module does not send KAS.
//
// A new page has no content blocks. The creator places tools on an empty
// canvas. This module keeps the lock record (name, redeem, entry names, other
// locks on the page) and never stamps a Hero, a ProcessFlow, or any other block.

import { claimLockAddress, claimRedeemHex, claimScriptId, claimTxId, cleanEntries, loadClaimSite, saveClaimSite } from './claimSite.js';
import { isCovenantTemplate } from './covenantRail.js';
import { loadDraft, saveDraft } from './studioDraft.js';

const ENTRY = /\bentry\s+([A-Za-z_][A-Za-z0-9_]*)/g;
const CONTRACT = /\bcontract\s+([A-Za-z_][A-Za-z0-9_]*)/;

export function contractName(source) {
  const match = CONTRACT.exec(String(source || ''));
  return match ? match[1] : '';
}

export function entryNames(source) {
  const names = [];
  for (const match of String(source || '').matchAll(ENTRY)) {
    if (!names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

const ENTRY_SHAPE = /\bentry\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/g;

/** Entry names with their argument names, in source order. */
export function entryShapes(source) {
  const rows = [];
  for (const match of String(source || '').matchAll(ENTRY_SHAPE)) {
    const args = match[2].split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
      const bits = part.split(/\s+/);
      return bits.length > 1 ? { type: bits.slice(0, -1).join(' '), name: bits[bits.length - 1] } : { type: '', name: bits[0] };
    });
    rows.push({ name: match[1], args });
  }
  const named = new Set(rows.map((row) => row.name));
  for (const name of entryNames(source)) if (!named.has(name)) rows.push({ name, args: [] });
  return cleanEntries(rows);
}

/** A new page for a compiled script. It has no content blocks. */
export function covenantPageDocument() {
  return { content: [], root: { props: {} } };
}

/**
 * Keep the compiled redeem and a Studio draft on this device.
 * A state template opens a page with no lock address. This does not send KAS.
 */
export function saveScriptPage({ source, scriptHex } = {}) {
  const template = isCovenantTemplate(source);
  const redeem = claimRedeemHex(scriptHex);
  const id = claimScriptId(redeem);
  const address = template ? '' : claimLockAddress(redeem);
  if (!id || (!template && !address)) {
    return {
      ok: false,
      reason: template
        ? 'Compile the program first. This page does not invent one.'
        : 'Compile a redeem first. This page does not invent one.',
    };
  }
  const entries = entryNames(source);
  const shapes = entryShapes(source);
  const prior = loadClaimSite(id);
  const locks = Array.isArray(prior?.locks) ? prior.locks : [];
  const saved = saveClaimSite({
    tx: id,
    idKind: template ? 'program' : 'script',
    name: contractName(source) || 'This covenant',
    description: template
      ? 'This program has no lock address. The state coin is a different output. This page does not send KAS.'
      : (entries.length ? `Entries: ${entries.join(', ')}.` : 'The redeem is the rule.'),
    redeemHex: redeem,
    locks,
    entries: shapes,
  });
  if (!saved) return { ok: false, reason: 'This browser did not keep the page.' };
  // An existing draft is the creator's own page. A new one starts empty.
  if (!loadDraft(id) && !saveDraft(id, covenantPageDocument())) {
    return { ok: false, reason: 'This browser did not keep the page.' };
  }
  return { ok: true, id, address };
}

/** A Studio page for a covenant that already exists. It starts with no content blocks. */
export function claimPageDocument() {
  return { content: [], root: { props: {} } };
}

/**
 * Keep a claimed lock and open its page.
 * A funding transaction id is the coin. A redeem alone uses the script hash.
 */
// R4-G2 / t29u: origin 'claim' (which opens Studio) is kept only for a covenant whose
// funding was read on chain or that the connected wallet created. Anything else is
// saved as 'device' and Studio stays closed for it.
export function saveExternalClaimPage({ tx, name, description, redeemHex, verified = false } = {}) {
  const redeem = claimRedeemHex(redeemHex);
  const funding = claimTxId(tx);
  const id = funding || claimScriptId(redeem);
  if (!id) {
    return { ok: false, reason: 'Paste the redeem script, or a funding transaction id of 64 hex characters.' };
  }
  const address = claimLockAddress(redeem);
  const saved = saveClaimSite({
    tx: id,
    idKind: funding ? 'lock' : 'script',
    origin: verified && funding ? 'claim' : 'device',
    name: String(name || '').trim() || 'Claimed covenant',
    description: String(description || '').trim(),
    redeemHex: redeem,
  });
  if (!saved) return { ok: false, reason: 'This browser did not keep the page.' };
  if (!loadDraft(id)) {
    const data = claimPageDocument();
    if (!saveDraft(id, data)) return { ok: false, reason: 'This browser did not keep the page.' };
  }
  return { ok: true, id, address };
}

/**
 * Put one saved lock on another page. There is no cap on locks.
 * The coins stay separate: the page does not spend one lock to pay another.
 * Nothing is placed on the canvas. A creator shows a lock with the tools.
 */
export function addLockToPage(pageId, lockId) {
  const page = claimTxId(pageId);
  const lock = claimTxId(lockId);
  if (!page || !lock) return { ok: false, reason: 'Choose a page and a lock that are already on this device.' };
  if (page === lock) return { ok: false, reason: 'Choose a different lock. A lock does not sit on itself.' };
  const host = loadClaimSite(page);
  const other = loadClaimSite(lock);
  if (!host || !other) return { ok: false, reason: 'That lock is not on this device.' };
  const locks = Array.isArray(host.locks) ? host.locks : [];
  if (locks.some((row) => row.id === lock)) return { ok: false, reason: 'That lock is already on this page.' };
  const next = [...locks, { id: lock, name: other.name, address: other.address }];
  const saved = saveClaimSite({
    tx: host.tx,
    idKind: host.idKind,
    name: host.name,
    description: host.description,
    redeemHex: host.redeemHex,
    locks: next,
    entries: host.entries,
  });
  if (!saved) return { ok: false, reason: 'This browser did not keep the page.' };
  return { ok: true, id: page, locks: saved.locks };
}

/**
 * The locks a page reads, lock 0 first, with no cap. Each row keeps its own
 * id, address, and script hash. An amount appears only when the node already
 * returned one for that coin; otherwise it stays empty.
 */
// L1-G1: the Build compile of the same redeem in this tab supplies entries a
// claimed lock was saved without.
function compileEntriesFor(redeem) {
  const compiled = loadBuildCompile();
  return compiled && redeem && compiled.redeemHex === redeem ? compiled.entries : [];
}

export function pageLockRows(covenant, { amountKas = null, covenantId = '' } = {}) {
  if (!covenant) return [];
  const redeem = claimRedeemHex(covenant.redeem_script_hex);
  const self = loadClaimSite(covenant.tx_id || covenant.id || '');
  const first = {
    id: String(covenant.tx_id || covenant.id || ''),
    name: String(covenant?.custom_ui_config?.name || covenant.name || '').trim(),
    address: String(covenant.p2sh_address || covenant.address || ''),
    script_hash: redeem ? claimScriptId(redeem) : '',
    covenant_id: /^[0-9a-f]{64}$/.test(String(covenantId || '')) ? String(covenantId) : '',
    amount_kas: typeof amountKas === 'number' && Number.isFinite(amountKas) ? amountKas : null,
    entries: cleanEntries(covenant.entries?.length ? covenant.entries : (self?.entries?.length ? self.entries : compileEntriesFor(redeem))),
  };
  const rows = [first];
  for (const row of Array.isArray(covenant.locks) ? covenant.locks : []) {
    const saved = loadClaimSite(row?.id);
    const other = claimRedeemHex(saved?.redeemHex);
    rows.push({
      id: String(row?.id || ''),
      name: String(row?.name || saved?.name || '').trim(),
      address: String(row?.address || saved?.address || ''),
      script_hash: other ? claimScriptId(other) : '',
      covenant_id: '',
      amount_kas: null,
      entries: cleanEntries(saved?.entries),
    });
  }
  return rows;
}

// The two-pool event page. Positions in the shared script stay coins.
// A separate lock is another saved script, added with addLockToPage.
const POOL_EVENT_SOURCE = `contract TwoPoolEvent() {
  entry settle() {
    require(tx.outputs.length >= 1);
  }
  entry refund() {
    require(tx.outputs.length >= 1);
  }
}`;

/** Keep the two-pool event script on this device. Its page starts empty like any other. */
export function savePoolEventPage({ redeemHex } = {}) {
  return saveScriptPage({ source: POOL_EVENT_SOURCE, scriptHex: redeemHex });
}
