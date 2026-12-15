// publishHandoff.js (grokbot3 CC-29). What Build knows about a covenant it just created, kept in
// this tab's session storage so the Claim page and the claimed site can pick up where Build
// stopped: the source, its constructor values, the script, the address and the covenant id.
// Never a key, never a signature.
const KEY = 'covex:publish-handoff';
const store = () => { try { return typeof sessionStorage !== 'undefined' ? sessionStorage : null; } catch { return null; } };

const HEX64 = /^[0-9a-f]{64}$/;

/** The shape stored: only what is public on chain or typed by the visitor. */
export function handoffFrom({ source, constructorArgs, redeemHex, scriptHash, address, covenantId = '', genesisTxId = '', contract = '', coin = null, claimed = false }) {
  const coinTx = String(coin?.tx_id || coin?.txid || '').toLowerCase();
  return {
    source: String(source || ''),
    constructor_args: Array.isArray(constructorArgs) ? constructorArgs : null,
    redeem_hex: String(redeemHex || '').toLowerCase(),
    script_hash: String(scriptHash || '').toLowerCase(),
    address: String(address || ''),
    covenant_id: HEX64.test(String(covenantId || '').toLowerCase()) ? String(covenantId).toLowerCase() : '',
    genesis_tx_id: HEX64.test(String(genesisTxId || '').toLowerCase()) ? String(genesisTxId).toLowerCase() : '',
    contract: String(contract || ''),
    // A covenant claimed in Build (grokbot2 CC-CLAIM): its open coin now, which may be later
    // than the genesis output, and the script that coin holds.
    ...(HEX64.test(coinTx) ? { coin: { tx_id: coinTx, index: Number(coin.index) || 0, redeem_hex: String(coin.redeem_hex || '').toLowerCase() } } : {}),
    ...(claimed ? { claimed: true } : {}),
    saved_at: Date.now(),
  };
}

export function saveHandoff(h, storage = store()) {
  if (!storage || !h?.script_hash) return false;
  try { storage.setItem(KEY, JSON.stringify(h)); return true; } catch { return false; }
}

export function readHandoff(storage = store()) {
  if (!storage) return null;
  try {
    const h = JSON.parse(storage.getItem(KEY) || 'null');
    return h && HEX64.test(String(h.script_hash || '')) && typeof h.source === 'string' ? h : null;
  } catch { return null; }
}

export function clearHandoff(storage = store()) {
  try { storage?.removeItem(KEY); } catch { /* nothing to clear */ }
}

/** The id a site lives under: the covenant id when there is one, else the script hash. */
export const siteKeyOf = (x) => String(x?.covenant_id || x?.script_hash || '').toLowerCase();

/** Where the site opens, in edit mode. */
export const sitePathOf = (x, { edit = true } = {}) => `/studio/s/${siteKeyOf(x)}${edit ? '?edit=1' : ''}`;

/** Build's claim section (owner t238u: there is no Claim page), optionally filled with an
 *  address or id to look up. */
export const buildClaimPath = (q = '') => (String(q || '').trim() ? `/sandbox?claim=${encodeURIComponent(String(q).trim())}#claim` : '/sandbox#claim');
export const claimPathOf = (h) => buildClaimPath(h?.address || '');

// Build to Deploy (owner t237). Build is the one place to write and compile. Once a contract
// compiles, Build saves it here and opens Deploy at Coins. When Deploy sends a stored contract
// back to Build for editing, `edit` names the event and the contract, so Deploy puts the edited
// source back in place. Public data only: source, constructor values, names.
const DRAFT_KEY = 'covex:deploy-draft';
const EDIT_KEY = 'covex:deploy-edit';

export function saveDeployDraft({ source, constructorArgs, contract = '', edit = null, artifact = null }, storage = store()) {
  if (!storage || !String(source || '').trim()) return false;
  const d = { source: String(source), constructor_args: Array.isArray(constructorArgs) ? constructorArgs : [], contract: typeof contract === 'string' ? contract : String(contract?.name || ''), artifact: artifact && typeof artifact === 'object' && /^[0-9a-f]+$/.test(String(artifact.script_hex || '')) ? artifact : null, edit: edit && HEX64.test(String(edit.eventId || '')) ? { eventId: edit.eventId, index: Number(edit.index) || 0 } : null, saved_at: Date.now() };
  try { storage.setItem(DRAFT_KEY, JSON.stringify(d)); return true; } catch { return false; }
}

export function readDeployDraft(storage = store()) {
  if (!storage) return null;
  try {
    const d = JSON.parse(storage.getItem(DRAFT_KEY) || 'null');
    return d && typeof d.source === 'string' && d.source.trim() ? d : null;
  } catch { return null; }
}

/** What Build hands to Deploy: the newer of the funded handoff and the compiled draft. */
export function readBuildForDeploy(storage = store()) {
  const h = readHandoff(storage);
  const d = readDeployDraft(storage);
  // Continue to deploy saves a draft of the same contract the handoff already holds; the handoff
  // also knows its coin (funded or claimed in Build), so it wins for the same source and values.
  if (h && d && sameContract(h, d)) return h;
  if (h && d) return (d.saved_at || 0) >= (h.saved_at || 0) ? d : h;
  return d || h;
}

/** True when a draft and a handoff carry the same source and constructor values. */
export function sameContract(a, b) {
  const args = (x) => JSON.stringify(Array.isArray(x?.constructor_args) ? x.constructor_args : []);
  return String(a?.source || '') === String(b?.source || '') && args(a) === args(b);
}

/** Deploy asks Build to edit one stored contract. */
export function startBuildEdit({ eventId, index, contract }, storage = store()) {
  if (!storage) return false;
  try { storage.setItem(EDIT_KEY, JSON.stringify({ eventId, index: Number(index) || 0, contract: String(contract || '') })); return true; } catch { return false; }
}
export function readBuildEdit(storage = store()) {
  try { const e = JSON.parse(storage?.getItem(EDIT_KEY) || 'null'); return e && HEX64.test(String(e.eventId || '')) ? e : null; } catch { return null; }
}
export function clearBuildEdit(storage = store()) { try { storage?.removeItem(EDIT_KEY); } catch { /* nothing */ } }

/** Where Build's Continue to deploy goes. */
export const deployPathOf = (edit) => (edit ? `/studio/publish?from=build&update=${edit.eventId}` : '/sandbox?step=fund');
