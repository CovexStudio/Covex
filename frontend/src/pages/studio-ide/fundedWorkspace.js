import { uint64, safeUint } from '../../lib/exactUint.js';
import { bindCurrentCoin } from '../../lib/platform/eventCoins.js';
import { importRoot } from '../../lib/platform/workbench.js';
import { readDraft, writeDraft } from './ideApi.js';
import { markDraftFunded, readDraftCovenant } from '../../lib/platform/studioDrafts.js';

const validId = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);

// Accepted funding provides a local design identity. It is not evidence that
// the script is unspent. Never infer confirmation from a saved project.
export function fundedIdentity(entry) {
  if (!entry || entry.draft || entry.simulated || !validId(entry.txid) ||
      !Number.isSafeInteger(entry.index) || entry.index < 0 || entry.index > 0xffffffff ||
      (entry.network && entry.network !== 'mainnet') ||
      (entry.submission && !['accepted', 'confirmed'].includes(entry.submission))) return '';
  const id = entry.covenant_id || entry.txid;
  return validId(id) && !/^0+$/.test(entry.txid) && !/^0+$/.test(id) ? id : '';
}

// A bound successor must match the on-chain script and exact state span.
// The initial output can also be found by outpoint before the indexer catches up.
// Plain P2SH coins have no covenant ID, even when opened under a txid URL.
export function verifiedRoot(entry, facts, reading) {
  if (!fundedIdentity(entry) || !facts?.contract || reading?.checked !== true ||
      !Array.isArray(reading.coins) || (entry.script_hash && facts.spk !== 'aa20' + entry.script_hash + '87')) return null;
  const cid = entry.covenant_id || '';
  const current = reading.coin;
  if (cid && current) {
    if (!current.observed || current.covenant_id !== cid || !uint64(current.daa_score)) return null;
    try {
      const coin = bindCurrentCoin(current, reading.coins);
      if (!coin || !uint64(coin.daa_score) || safeUint(coin.index) == null ||
          (coin.tx_id === entry.txid && (coin.index !== entry.index ||
            (entry.sompi && entry.sompi !== coin.value_sompi)))) return null;
      return importRoot(facts, facts.contract, coin, cid);
    } catch { return null; }
  }
  if (current) return null;
  const matches = reading.coins?.filter(c => c.txid === entry.txid && c.index === entry.index);
  if (matches?.length !== 1) return null;
  const [output] = matches;
  if (!uint64(output.daa) || output.reorged || output.unspent === false || output.script !== facts.spk || (output.covenant_id || '') !== cid ||
      (entry.sompi && String(entry.sompi) !== output.amount)) return null;
  return importRoot(facts, facts.contract, {txid:output.txid, index:output.index}, cid);
}

export function inheritedPage(id, owner = '') {
  const prior = id && readDraft(id, owner);
  if (!prior?.files?.['index.html']) return null;
  const { name, summary } = prior.meta || {};
  // Never bring a published id, signing authority or deployment data across.
  return { files: prior.files, assets:prior.assets || {}, meta: { name: name || '', summary: summary || '', event_id: '' } };
}

export function transferPage(id, entry) {
  const cid = fundedIdentity(entry);
  if (!cid || !validId(id) || cid === id || entry.draft_id !== id) return false;
  const draft = readDraftCovenant(id);
  if (!draft || draft.funded_as && draft.funded_as !== cid || draft.source !== entry.source ||
      JSON.stringify(draft.constructor_args) !== JSON.stringify(entry.constructor_args)) return false;
  const page = inheritedPage(id, entry.owner);
  if (page && !readDraft(cid) && !writeDraft(cid, page)) return false;
  return markDraftFunded(id, cid);
}
