import { assertOpcodeOperation } from './opcodePolicy.js';
// Device-only, public inputs for recovering an interrupted Build → Studio transition.
// The snapshot cannot be used to approve, sign or resubmit a transaction.
import { readDraftCovenant } from './platform/studioDrafts.js';
import { compileFacts, genesisCompilerIdentity } from './claim/genesisPlan.js';
import { handoffFrom, saveHandoff } from './claim/publishHandoff.js';
import { p2shAddressOf } from './claim/claimModel.js';
import { artifactFrom, listMine, readMine, saveMine, studioPathOf } from './platform/myCovenants.js';
import { setItemWithEviction } from './storageQuota.js';

const id = /^[0-9a-f]{64}$/;
const key = txid => 'covex.mainnet.editor.v1:' + txid;
// Record only a public outpoint. Recovery navigation is one-shot and can
// never authorize publication or spending. Do not clear the Claim record.
const navigationKey = txid => 'covex.mainnet.studio.open:' + txid;
export function clearHandoff(entry, storage = globalThis.localStorage) {
  try {
    const saved = readMine(entry.txid, storage);
    if (saved?.owner === entry.owner && saved?.index === entry.index)
      storage.removeItem(navigationKey(entry.txid));
  } catch { /* The saved project can still be opened from Studio. */ }
}

export function interruptedHandoff({ address, appNetwork, networkMismatch }, storage = globalThis.localStorage) {
  if (!address || appNetwork !== 'mainnet' || networkMismatch) return '';
  try {
    for (const entry of listMine(storage)) {
      if (entry.owner !== address || !id.test(entry.txid) ||
          storage.getItem(navigationKey(entry.txid)) !== 'open') continue;
      const verified = acceptedWorkspace({ txid:entry.txid, binding:entry.covenant_id, amount:entry.sompi },
        address, entry.script_hash, storage);
      if (verified) return verified.path;
    }
  } catch { /* An unreadable record is not a redirect. */ }
  return '';
}

const mismatch = () => new Error('The saved project does not match the first output. Check your wallet before continuing.');

export function fundingWorkspace({ result, source, sourceProject, draftId, logicProject }) {
  const { contract, redeemHex } = compileFacts(result);
  assertOpcodeOperation(redeemHex, { network: 'mainnet', operation: 'attach' });
  genesisCompilerIdentity(result);
  const artifact = artifactFrom(result, contract);
  if (!artifact || typeof source !== 'string' || !source.trim()) throw mismatch();
  const language = sourceProject?.active || artifact.language;
  if (sourceProject && language === 'argent') artifact.original_source = sourceProject.buffers?.argent;
  else if (sourceProject && sourceProject.buffers?.[language] !== source) throw new Error('The source has changed. Compile the current file before funding.');
  artifact.language = language;
  for (const field of ['compiler_version', 'compiler_id', 'compiler_release', 'compiler_sha256']) {
    if (typeof result[field] === 'string') artifact[field] = result[field];
  }
  if (!artifact.compiler_id && result.compiler) artifact.compiler_id = result.compiler;
  if (logicProject) artifact.logic_project = logicProject;
  const snapshot = {
    artifact, contract, source, constructor_args: result.constructor_args || [],
    project_id: sourceProject?.id || '', project_name: sourceProject?.name || contract,
    draft_id: draftId || '',
  };
  const wire = JSON.stringify(snapshot);
  if (/-----BEGIN (?:\w+ )*PRIVATE KEY-----|\b(?:private[_ -]?key|mnemonic|recovery[_ -]?phrase|seed[_ -]?phrase|api[_ -]?key|access[_ -]?token)(?:\\?["'])?\s*[:=]/i.test(wire)) {
    throw new Error('Remove private material from the public source and settings before funding.');
  }
  return JSON.parse(wire);
}

export function reserveWorkspace({ snapshot, receipt, plan, owner }, storage = globalThis.localStorage) {
  const { txid, binding, amount } = receipt;
  const facts = compileFacts({ ...snapshot.artifact, success:true });
  if (!id.test(txid) || !owner || binding !== plan.covenantId || amount !== String(plan.amountSompi) ||
      plan.p2shHex !== facts.p2shHex || plan.redeemHex !== facts.redeemHex) throw mismatch();
  const entry = {
    ...snapshot, owner, network:'mainnet', index:0, txid, covenant_id:binding, sompi:amount,
    script_hash:plan.scriptHash, address:p2shAddressOf(plan.scriptHash), submission:'unresolved',
  };
  const text = JSON.stringify(entry);
  const saved = setItemWithEviction(storage, key(txid), text, { protectIds: [txid, binding, snapshot.draft_id].filter(Boolean) });
  if (!saved.ok) throw new Error('Save the project and check device storage before funding.');
  if (storage.getItem(key(txid)) !== text) throw new Error('Save the project and check device storage before funding.');
  return entry;
}

export function retainedWorkspace(receipt, owner, hash, storage = globalThis.localStorage) {
  const raw = storage.getItem(key(receipt.txid));
  if (!raw) return null;
  const entry = JSON.parse(raw);
  if (!id.test(receipt.txid) || entry.owner !== owner || entry.network !== 'mainnet' ||
      entry.index !== 0 || entry.covenant_id !== receipt.binding || entry.txid !== receipt.txid ||
      entry.sompi !== receipt.amount || entry.script_hash !== hash || entry.address !== p2shAddressOf(hash) ||
      compileFacts({ ...entry.artifact, success:true }).p2shHex !== 'aa20' + hash + '87') throw mismatch();
  return entry;
}

export function acceptWorkspace({ receipt, owner, hash, confirmed = false, legacySnapshot }, storage = globalThis.localStorage) {
  const accepted = acceptedWorkspace(receipt, owner, hash, storage);
  if (accepted && (!confirmed || accepted.entry.submission === 'confirmed')) return accepted;
  let entry = accepted?.entry || retainedWorkspace(receipt, owner, hash, storage);
  if (!entry && confirmed && legacySnapshot) {
    // Older builds stored the public receipt only. Require a live index match first.
    entry = reserveWorkspace({ snapshot:legacySnapshot, owner, receipt, plan:{
      scriptHash:hash, p2shHex:'aa20'+hash+'87', redeemHex:legacySnapshot.artifact.script_hex,
      covenantId:receipt.binding, amountSompi:receipt.amount,
    }}, storage);
  }
  if (!entry) throw mismatch();
  const existing = readMine(receipt.binding || receipt.txid, storage);
  if (existing && (existing.txid !== entry.txid || existing.index !== entry.index)) throw mismatch();
  entry.submission = confirmed || existing?.submission === 'confirmed' ? 'confirmed' : 'accepted';
  if (!saveMine({ ...entry, claimed:existing?.claimed }, storage)) {
    throw new Error('Funding recorded. Free device storage, then check this transaction to open Studio. Do not send again.');
  }
  const handoff = handoffFrom({ source:entry.source, constructorArgs:entry.constructor_args,
    redeemHex:entry.artifact.script_hex, scriptHash:hash, address:entry.address, covenantId:receipt.binding,
    genesisTxId:receipt.txid, contract:entry.contract });
  saveHandoff(handoff);
  try { storage.removeItem(key(entry.txid)); } catch { /* the receipt remains authoritative */ }
  try { storage.setItem(navigationKey(entry.txid), 'open'); } catch { /* navigation can proceed */ }
  return { entry, handoff, path:studioPathOf(entry) };
}

export function acceptedWorkspace(receipt, owner, hash, storage = globalThis.localStorage) {
  const entry = readMine(receipt.binding || receipt.txid, storage);
  if (!entry || !['accepted','confirmed'].includes(entry.submission)) return null;
  if (!id.test(receipt.txid) || (receipt.binding && !id.test(receipt.binding)) || !id.test(hash) ||
      entry.address !== p2shAddressOf(hash)) throw mismatch();
  if (entry.owner !== owner || entry.network !== 'mainnet' || entry.txid !== receipt.txid || entry.index !== 0 ||
      entry.covenant_id !== receipt.binding || entry.sompi !== receipt.amount || entry.script_hash !== hash ||
      compileFacts({ ...entry.artifact, success:true }).p2shHex !== 'aa20'+hash+'87') throw mismatch();
  return { entry, path:studioPathOf(entry) };
}

export function assertDraftCurrent(snapshot, storage, marker = null) {
  const draft = snapshot?.draft_id;
  if (!draft) return;
  const entry = readDraftCovenant(draft, storage);
  if (!entry || entry.funded_as || entry.source !== snapshot.source ||
      JSON.stringify(entry.constructor_args) !== JSON.stringify(snapshot.constructor_args) ||
      storage.getItem('covex:studio-funding:' + draft) !== marker ||
      (entry.artifact?.script_hex && entry.artifact.script_hex !== snapshot.artifact.script_hex)) {
    throw new Error('The saved project changed or funding already started. Reopen it before signing.');
  }
}

export async function verifyFundingSource(snapshot, signal, fetchImpl) {
  const { artifact, source, constructor_args } = snapshot;
  let actual;
  if (artifact.language === 'script') {
    const { resolveKaspaScript } = await import('./opcodeScript.js');
    const result = resolveKaspaScript(source);
    if (!result.ok) throw new Error('Review the script instructions and compile again.');
    actual = result.hex;
  } else {
    const { requestJson } = await import('./submitCovenantSpend.js');
    if (artifact.language === 'argent') {
      const { argentRequest, needsOtherActor } = await import('./argentStudio.js');
      if (!artifact.original_source?.trim()) throw mismatch();
      const lower = await requestJson('/compile', {
        method:'POST', headers:{ 'Content-Type':'application/json' },
        body:JSON.stringify(argentRequest(artifact.original_source)),
      }, { signal, fetchImpl });
      const actors = lower.body?.argent?.actors;
      const matches = Array.isArray(actors) ? actors.filter(a => a.silverscript_source === source) : [];
      if (!lower.ok || !lower.body?.success || matches.length !== 1 || needsOtherActor(matches[0])) {
        throw new Error('Review the original Argent source and recompile a standalone actor before funding.');
      }
    }
    const reply = await requestJson('/compile', {
      method:'POST', headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({ source, ...(constructor_args.length ? {constructor_args} : {}) }),
    }, { signal, fetchImpl });
    if (!reply.ok || reply.body?.success !== true) throw new Error('Could not repeat compilation. Check the source and try again.');
    genesisCompilerIdentity(reply.body);
    if (artifact.compiler_sha256 && reply.body.compiler_sha256 !== artifact.compiler_sha256) {
      throw new Error('The compiler changed. Review the current program before funding.');
    }
    actual = compileFacts(reply.body).redeemHex;
  }
  signal.throwIfAborted();
  assertOpcodeOperation(actual, { network: 'mainnet', operation: 'attach' });
  if (actual !== artifact.script_hex) throw new Error('The compiled script changed. Compile again and review the current source.');
}
