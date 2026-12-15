// The entry model Studio and the Code tab share.
//
// A covenant source on this device (a script compiled on Build this session, or a
// lock saved from Build or Claim) lists its entries with their arguments. Studio
// reads them, shows the opcodes the redeem carries and the source logic of each
// entry, and lets the developer turn an entry into a button with form fields.
// A button only prepares a wallet request through handNextOutput. The visitor
// approves in Covex Wallet. Nothing here signs, fetches, or sends KAS.
//
// There is no cap on locks, entries, or arguments. Where Kaspa itself has a limit
// (transaction mass), the page shows a computed estimate as a warning.
import { claimRedeemHex, claimScriptId, claimLockAddress, cleanEntries, listClaimSites, saveClaimSite } from './claimSite.js';
import { entryShapes, contractName } from './covenantPage.js';
import { websitePreviewFromScript } from './studioBuildSync.js';
import { handNextOutput } from './handNextOutput.js';
import { lockStateView, stateFieldsFromCompile, stateFieldsFromSource, typeText } from './entryArgs.js';

export const BUILD_COMPILE_KEY = 'covex.build.compile.v1';

export { BLOCKED_BUTTON_LABELS, validateButtonLabel } from './studioLabels.js';

function sessionStore() {
  try { return globalThis.sessionStorage || null; } catch { return null; }
}

/** Entries from a compile: the ABI when the compiler wrote one, else the source. */
export function entriesFromCompile(result, source = '') {
  const abi = result?.abi;
  let contract = null;
  if (abi && typeof abi === 'object') {
    const list = abi.contracts;
    if (Array.isArray(list)) contract = list[0] || null;
    else if (list && typeof list === 'object') contract = Object.values(list)[0] || null;
    else if (abi.entries) contract = abi;
  }
  const rows = contract?.entries && typeof contract.entries === 'object'
    ? Object.entries(contract.entries).map(([name, entry]) => ({
      name,
      args: (Array.isArray(entry?.params) ? entry.params : []).map((p) => ({ name: String(p?.name || ''), type: typeText(p?.type) })),
    }))
    : [];
  return rows.length ? cleanEntries(rows) : entryShapes(source);
}

function compileContract(result) {
  const abi = result?.abi;
  if (!abi || typeof abi !== 'object') return null;
  const list = abi.contracts;
  if (Array.isArray(list)) return list[0] || null;
  if (list && typeof list === 'object') return Object.values(list)[0] || null;
  return abi.entries ? abi : null;
}

/** State fields and the compiler span from a compile, or from the source when there is no ABI. */
export function stateFromCompile(result, source = '') {
  const contract = compileContract(result);
  const fields = contract?.runtime_state ? stateFieldsFromCompile(contract.runtime_state) : stateFieldsFromSource(source);
  const raw = contract?.compiled?.state_span;
  const span = raw && Number.isInteger(raw.offset) && Number.isInteger(raw.len) && raw.len > 0 ? { offset: raw.offset, len: raw.len } : null;
  return { fields, span };
}

/** Keep the latest Build compile for this browser session. Source and redeem only, never a key. */
export function saveBuildCompile({ result, source } = {}) {
  const store = sessionStore();
  const redeem = claimRedeemHex(result?.script_hex || result?.scriptHex || '');
  if (!store || !redeem) return false;
  try {
    store.setItem(BUILD_COMPILE_KEY, JSON.stringify({
      source: String(source || ''),
      redeemHex: redeem,
      entries: entriesFromCompile(result, source),
      state: stateFromCompile(result, source),
      savedAt: Date.now(),
    }));
    return true;
  } catch {
    return false;
  }
}

/** The Build compile kept this session, or null. */
export function loadBuildCompile() {
  const store = sessionStore();
  if (!store) return null;
  try {
    const raw = JSON.parse(store.getItem(BUILD_COMPILE_KEY) || 'null');
    const redeem = claimRedeemHex(raw?.redeemHex);
    if (!redeem) return null;
    const source = String(raw.source || '');
    return {
      tx: claimScriptId(redeem),
      name: contractName(source) || 'This compile',
      redeemHex: redeem,
      address: claimLockAddress(redeem),
      source,
      entries: cleanEntries(raw.entries),
      state: {
        fields: (Array.isArray(raw.state?.fields) ? raw.state.fields : []).map((f) => ({ name: String(f?.name || '').slice(0, 64), type: String(f?.type || '').slice(0, 64) })).filter((f) => /^[A-Za-z_]\w*$/.test(f.name)),
        span: raw.state?.span && Number.isInteger(raw.state.span.offset) && Number.isInteger(raw.state.span.len) ? { offset: raw.state.span.offset, len: raw.state.span.len } : null,
      },
      session: true,
    };
  } catch {
    return null;
  }
}

/** True for a covenant Studio may open: one claimed on /claim, or one funded from Build. */
export function studioReady(row) {
  return Boolean(row && (row.origin === 'claim' || row.origin === 'deploy'));
}

/**
 * Every covenant Studio can open in this browser: claimed, or funded from Build.
 * A compile alone does not open Studio.
 */
export function studioSources() {
  return listClaimSites()
    .filter(studioReady)
    .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

/** The source text of one entry body, or '' when the source is not on this device. */
export function entryLogic(source, name) {
  const text = String(source || '');
  if (!text || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name || ''))) return '';
  const head = new RegExp(`\\bentry\\s+${name}\\s*\\(`).exec(text) || new RegExp(`\\bfunction\\s+${name}\\s*\\(`).exec(text);
  if (!head) return '';
  const open = text.indexOf('{', head.index);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(head.index, i + 1);
    }
  }
  return '';
}

/** Opcode names the redeem carries, pushes left out. Script-wide: one redeem serves every entry. */
export function redeemOpcodes(redeemHex) {
  const hex = claimRedeemHex(redeemHex);
  if (!hex) return [];
  try {
    const preview = websitePreviewFromScript(hex);
    return preview.ok ? preview.opcodes.map((op) => op.name) : [];
  } catch {
    return [];
  }
}

/**
 * One row per lock on the page, each with every entry, its arguments, the opcodes
 * the redeem carries, and the entry's source logic when the source is here.
 */
export function lockEntryModel(lockRows, sources = []) {
  const bySource = new Map((Array.isArray(sources) ? sources : []).map((row) => [row.tx, row]));
  return (Array.isArray(lockRows) ? lockRows : []).map((lock, index) => {
    const source = bySource.get(lock.id) || null;
    const redeem = claimRedeemHex(source?.redeemHex || lock.redeem_hex || '');
    const opcodes = redeemOpcodes(redeem);
    const text = String(source?.source || '');
    const stateFields = Array.isArray(lock.state_fields) && lock.state_fields.length ? lock.state_fields : stateFieldsFromSource(text);
    const state = redeem ? lockStateView({ redeemHex: redeem, fields: stateFields, span: lock.state_span || null }) : { ok: false, rows: [], reason: 'No redeem bytes on this device.' };
    return {
      index,
      id: String(lock.id || ''),
      name: String(lock.name || ''),
      address: String(lock.address || ''),
      script_hash: String(lock.script_hash || ''),
      redeem_bytes: redeem.length / 2,
      redeem_hex: redeem,
      opcodes,
      state,
      state_fields: stateFields,
      entries: (Array.isArray(lock.entries) ? lock.entries : []).map((entry) => ({
        name: entry.name,
        args: Array.isArray(entry.args) ? entry.args.map((arg) => ({ name: arg.name, type: arg.type || '' })) : [],
        logic: entryLogic(text, entry.name),
      })),
    };
  });
}

// Kaspa's standard transaction mass limit, in grams.
export const TX_MASS_LIMIT = 100000;

/**
 * A rough mass for one transaction that spends one coin from each listed lock:
 * the bytes of each redeem plus a fixed input overhead, and 1000 grams for each
 * signature check the redeem carries. This is an estimate for a warning only.
 * Covex Wallet computes the real mass before you approve.
 */
export function estimateRequestMass(model, items) {
  let mass = 300;
  for (const item of Array.isArray(items) ? items : []) {
    const lock = model[item.lock];
    if (!lock) continue;
    const sigops = lock.opcodes.filter((op) => /CHECKSIG|CHECKMULTISIG/.test(op)).length || 1;
    mass += (lock.redeem_bytes || 0) + 150 + sigops * 1000;
  }
  return { mass, limit: TX_MASS_LIMIT, over: mass > TX_MASS_LIMIT };
}

const ARG_VALUE_MAX = 4096;

/**
 * Check one wallet request (from an entry button or the Code tab SDK) against the
 * page's locks. Returns { ok, items } or { ok:false, reason }. A request that
 * carries a key, a signer, or a send flag is refused.
 */
export function validateWalletRequest(request, model) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return { ok: false, reason: 'A wallet request is an object with items.' };
  for (const bad of ['privateKey', 'private_key', 'mnemonic', 'seed', 'sign', 'signer', 'provider', 'wallet', 'send', 'broadcast', 'submit']) {
    if (Object.prototype.hasOwnProperty.call(request, bad)) return { ok: false, reason: 'A wallet request does not carry a key or a signer. This page does not sign.' };
  }
  const items = Array.isArray(request.items) ? request.items : null;
  if (!items || !items.length) return { ok: false, reason: 'A wallet request names at least one entry.' };
  const out = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') return { ok: false, reason: 'Each item names a lock and an entry.' };
    const lockIndex = Number(item.lock);
    if (!Number.isInteger(lockIndex) || lockIndex < 0 || lockIndex >= model.length) return { ok: false, reason: 'An item names a lock this page does not have.' };
    const lock = model[lockIndex];
    const entry = lock.entries.find((row) => row.name === item.entry);
    if (!entry) return { ok: false, reason: `Lock ${lockIndex + 1} has no entry named ${String(item.entry || '').slice(0, 40)}.` };
    const args = {};
    const given = item.args && typeof item.args === 'object' && !Array.isArray(item.args) ? item.args : {};
    for (const key of Object.keys(given)) {
      if (!entry.args.some((arg) => arg.name === key)) return { ok: false, reason: `Entry ${entry.name} has no argument named ${key.slice(0, 40)}.` };
      const value = given[key];
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return { ok: false, reason: `Argument ${key} is text, a number, or true or false.` };
      const text = String(value);
      if (text.length > ARG_VALUE_MAX) return { ok: false, reason: `Argument ${key} is too long.` };
      args[key] = text;
    }
    out.push({ lock: lockIndex, entry: entry.name, args });
  }
  return { ok: true, items: out };
}

/**
 * The combined request the page shows for the visitor to approve in Covex Wallet.
 * Each item goes through handNextOutput exactly as the Wallet request tool does.
 * Nothing is signed or sent; the result says so.
 */
export function prepareWalletRequest(items, model, lockRows) {
  const rows = Array.isArray(lockRows) ? lockRows : [];
  const prepared = items.map((item) => {
    const lock = model[item.lock];
    const handed = handNextOutput(rows[item.lock]?.next_output_plan || null);
    return {
      lock: item.lock + 1,
      name: lock.name,
      address: lock.address,
      script_hash: lock.script_hash,
      entry: item.entry,
      args: item.args,
      next_output: handed.handed ? handed.request : null,
      note: handed.handed ? '' : handed.reason,
    };
  });
  const mass = estimateRequestMass(model, items);
  return {
    items: prepared,
    mass,
    approveIn: 'your wallet',
    signed: false,
    sendsKas: false,
  };
}

/**
 * Keep a covenant funded from Build so /studio opens for it. Reads the deploy
 * result the page already holds (tx is the backend's deploy_tx_id, redeem_script_hex
 * as returned). Source, redeem, and entries only: never a key or the secret.
 * Returns the saved row, or null when the result has no tx or redeem.
 */
export function saveDeployedCovenant(done, source = '') {
  if (!done || typeof done.tx !== 'string' || !done.tx || !done.redeem_script_hex) return null;
  return saveClaimSite({
    tx: done.tx,
    idKind: 'lock',
    origin: 'deploy',
    name: contractName(source) || 'Deployed covenant',
    redeemHex: done.redeem_script_hex,
    entries: entryShapes(source),
  });
}
