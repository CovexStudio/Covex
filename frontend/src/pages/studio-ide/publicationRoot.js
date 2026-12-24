import { canonical } from '../../lib/platform/publication.js';
import { compileSource, readWorkspaceCoin } from './ideChain.js';
import { fundedIdentity, verifiedRoot } from './fundedWorkspace.js';

// Only publication triggers a fresh compile. Studio can still edit an accepted
// output offline. An artifact loaded from local storage cannot authorize a write.
export async function publicationRoot(entry, expected, owner, compile = compileSource, observe = readWorkspaceCoin) {
  const id = fundedIdentity(entry);
  if (!id || !owner || (entry.owner && entry.owner !== owner) || !entry.source || entry.artifact?.language === 'script') {
    throw new Error('Review the funded covenant and connect its owner before publishing.');
  }
  const facts = await compile(entry.source, entry.constructor_args);
  // Studio reads a covenant claimed in Build from its saved script alone (the artifact has no ABI),
  // so those facts carry no state span (0, 0). A span the saved facts do not record is not a
  // mismatch: the fresh compile of the saved source supplies it. The script bytes, contract and
  // script hash must still match exactly, and a recorded span must still be the compiled one.
  const spanRecorded = !!(expected.stateOffset || expected.stateLen);
  const sameSpan = !spanRecorded || (facts.stateOffset === expected.stateOffset && facts.stateLen === expected.stateLen);
  if (!facts.scriptHex || facts.scriptHex !== expected.scriptHex || facts.contract !== expected.contract || !sameSpan ||
      (entry.script_hash && facts.spk !== 'aa20' + entry.script_hash + '87')) {
    throw new Error('The saved source and constructor no longer reproduce the funded script. Check the original project in Build.');
  }
  const reading = await observe(id, facts.address, false, new AbortController().signal);
  const root = verifiedRoot(entry, facts, reading);
  if (!root) throw new Error('Studio could not verify an unspent output. Wait for indexing or check the current transaction.');
  return root;
}

export function checkUpdate(previous, proposed) {
  const known = new Map(previous.map(c => [c.name, c]));
  for (const c of proposed) {
    const saved = known.get(c.name);
    if (saved && (saved.source !== c.source || canonical(saved.ctor_args || []) !== canonical(c.ctor_args || []))) {
      throw new Error('A contract with the same name has different source or constructor values. Review the event before publishing.');
    }
    known.set(c.name, c);
  }
}

// Verify only new links. Historical roots may have been spent in later states.
// A newer successor is not the outpoint the creator requested.
export async function verifyUpdateLink(facts, contract, txid, index, cid, observe = readWorkspaceCoin) {
  if (!facts || !/^[a-f0-9]{64}$/.test(txid) || (cid && !/^[a-f0-9]{64}$/.test(cid)) ||
      !Number.isInteger(index) || index < 0 || index > 65535) throw Error('Check the contract, transaction ID, output index and covenant ID.');
  const result = await observe(cid || txid, facts.address, false, new AbortController().signal);
  const root = verifiedRoot({ txid, index, covenant_id:cid }, facts, result);
  if (!root || root.txid !== txid || root.index !== index) {
    throw Error('Could not verify this unspent output. Check the contract and current transaction, then try again.');
  }
  return { ...root, contract };
}
