// Device record of one unsigned deploy.
//
// The node does not return the redeem script, the entrypoints, or the covenant
// id after pruning. This store keeps those three on this browser. It is not the
// Studio page draft. That draft never contains a redeem script.
//
// A covenant id is stored only when it is the id derived from a funding outpoint
// the caller has already seen on a node. This module does not broadcast, does
// not invent a transaction id, and does not send KAS.

import { buildStateFunding } from './genesisCovenant.js';
import { normalizeScriptHex } from './kaspaScript.js';
import { PINNED_SILVERC_PREFIX, PINNED_SILVERC_SHA256 } from './scriptDeploy.js';

const PREFIX = 'covex.deploy.record.';
const INDEX_KEY = 'covex.deploy.record.index';
export const DEPLOY_RECORD_SCHEMA = 'covex-deploy-record-v1';
export const MAX_DEPLOY_RECORD_BYTES = 16 * 1024;
export const MAX_DEPLOY_RECORDS = 32;

const ENTRY_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NO_SEND = 'This page does not send KAS.';

function fail(error) {
  return { ok: false, record: null, error };
}

function store() {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function revisionMatches(value) {
  const text = String(value || '').trim().toLowerCase().replace(/^0x/, '');
  if (text.length === 64) return text === PINNED_SILVERC_SHA256;
  if (text.length === PINNED_SILVERC_PREFIX.length) return text === PINNED_SILVERC_PREFIX;
  return false;
}

function copyEntrypoints(value) {
  if (!Array.isArray(value) || value.length < 1) return null;
  const seen = new Set();
  const entrypoints = [];
  for (const row of value) {
    const name = String(row?.name || '').trim();
    if (!ENTRY_NAME.test(name) || seen.has(name)) return null;
    seen.add(name);
    const tag = String(row?.dispatchTag || '').trim().toLowerCase();
    if (tag && !/^[0-9a-f]{8}$/.test(tag)) return null;
    const args = Array.isArray(row?.args) ? row.args.map((arg) => ({
      name: String(arg?.name || ''),
      type: String(arg?.type || arg?.type_name || ''),
    })) : [];
    entrypoints.push({ name, dispatchTag: tag, args });
  }
  return entrypoints;
}

function readIndex(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(INDEX_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id) => /^[0-9a-f]{64}$/.test(String(id || '')));
  } catch {
    return [];
  }
}

function writeIndex(storage, ids) {
  storage.setItem(INDEX_KEY, JSON.stringify(ids.slice(0, MAX_DEPLOY_RECORDS)));
}

/**
 * Store the redeem script, the entrypoints, and the derived covenant id.
 * `deploy` is the result of acceptScriptDeploy. A closed deploy is not stored.
 */
export function saveDeployRecord({ deploy, funding, seenOnNode = false, covenantId = '', feeSompi } = {}) {
  if (!deploy || deploy.ok !== true || !deploy.deploy) {
    return fail(`This deploy is closed. This page does not store it and does not send KAS.`);
  }
  const body = deploy.deploy;
  if (body.mnemonic || body.seed || body.privateKey || body.secret || body.signature || body.partialSigs) {
    return fail(`This page does not store a key. ${NO_SEND}`);
  }
  if (body.fundable === true || body.submit === true || body.sendsKas === true) {
    return fail(`This page does not store a deploy that sends. ${NO_SEND}`);
  }
  if (String(body.transactionId || '').trim()) {
    return fail(`This page does not store a transaction id and does not send KAS.`);
  }
  const source = body.source === 'silverscript' ? 'silverscript' : (body.source === 'redeem' ? 'redeem' : '');
  if (!source) return fail(`This deploy is closed. This page does not store it and does not send KAS.`);
  if (source === 'silverscript') {
    if (!revisionMatches(body.compilerRevision)) {
      const named = String(body.compilerRevision || '').trim();
      return fail(named
        ? `This compile names a different compiler. This page does not deploy it and does not send KAS.`
        : `This compile does not name the compiler revision. This page does not deploy it and does not send KAS.`);
    }
  } else if (String(body.compilerRevision || '').trim()) {
    return fail(`A raw redeem does not carry a compiler revision. This page does not deploy it and does not send KAS.`);
  }
  const entrypoints = copyEntrypoints(body.entrypoints);
  if (!entrypoints) {
    return fail(`Name the entrypoints for this redeem. This page does not invent one and does not send KAS.`);
  }
  const redeemHex = normalizeScriptHex(body.redeemHex);
  let plan;
  try {
    plan = buildStateFunding({
      redeemHex,
      funding,
      seenOnNode,
      ...(feeSompi === undefined ? {} : { feeSompi }),
    });
  } catch (error) {
    return fail(error?.message || 'This page does not show a covenant id until the node returns that outpoint.');
  }
  if (plan.submit !== false || plan.sendsKas !== false || plan.transactionId) {
    return fail(`This page does not store a deploy that sends. ${NO_SEND}`);
  }
  const expected = normalizeScriptHex(covenantId);
  if (!/^[0-9a-f]{64}$/.test(expected) || expected !== plan.covenantId) {
    return fail(`This covenant id does not match the outpoint. This page does not store it and does not send KAS.`);
  }
  const record = {
    schema: DEPLOY_RECORD_SCHEMA,
    covenantId: plan.covenantId,
    source,
    redeemHex,
    compilerRevision: source === 'silverscript' ? PINNED_SILVERC_PREFIX : '',
    contractName: String(body.contractName || '').slice(0, 80),
    entrypoints,
    stateScriptHex: plan.stateScriptHex,
    fundable: false,
    submit: false,
    sendsKas: false,
    transactionId: '',
    savedAt: Date.now(),
  };
  const payload = JSON.stringify(record);
  if (payload.length > MAX_DEPLOY_RECORD_BYTES) {
    return fail(`This deploy does not fit on this device. ${NO_SEND}`);
  }
  const storage = store();
  if (!storage) return fail(`This browser has no local store. ${NO_SEND}`);
  const key = `${PREFIX}${plan.covenantId}`;
  const index = readIndex(storage);
  if (!index.includes(plan.covenantId) && index.length >= MAX_DEPLOY_RECORDS) {
    return fail(`This device already keeps ${MAX_DEPLOY_RECORDS} deploys. This page does not store another and does not send KAS.`);
  }
  try {
    storage.setItem(key, payload);
    if (!index.includes(plan.covenantId)) writeIndex(storage, [...index, plan.covenantId]);
  } catch {
    try { storage.removeItem(key); } catch { /* the write did not stay */ }
    return fail(`This browser has no local store. ${NO_SEND}`);
  }
  return { ok: true, record, error: '' };
}

function drop(storage, covenantId) {
  try { storage.removeItem(`${PREFIX}${covenantId}`); } catch { /* already gone */ }
  try {
    const index = readIndex(storage).filter((id) => id !== covenantId);
    writeIndex(storage, index);
  } catch { /* the index is advisory */ }
}

function usable(parsed, covenantId) {
  if (!parsed || parsed.schema !== DEPLOY_RECORD_SCHEMA) return false;
  if (parsed.covenantId !== covenantId) return false;
  if (!/^[0-9a-f]+$/.test(String(parsed.redeemHex || '')) || String(parsed.redeemHex).length < 2) return false;
  if (!Array.isArray(parsed.entrypoints) || parsed.entrypoints.length < 1) return false;
  if (parsed.fundable !== false || parsed.submit !== false || parsed.sendsKas !== false) return false;
  if (parsed.transactionId) return false;
  return true;
}

/** The stored deploy for this covenant id, or null. A bad entry is removed. */
export function loadDeployRecord(covenantId) {
  const id = normalizeScriptHex(covenantId);
  if (!/^[0-9a-f]{64}$/.test(id)) return null;
  const storage = store();
  if (!storage) return null;
  let raw;
  try {
    raw = storage.getItem(`${PREFIX}${id}`);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!usable(parsed, id)) {
      drop(storage, id);
      return null;
    }
    return parsed;
  } catch {
    drop(storage, id);
    return null;
  }
}

/** Every deploy this device kept. Skips a record that does not round-trip. */
export function listDeployRecords() {
  const storage = store();
  if (!storage) return [];
  return readIndex(storage).map((id) => loadDeployRecord(id)).filter(Boolean);
}

export function clearDeployRecord(covenantId) {
  const id = normalizeScriptHex(covenantId);
  const storage = store();
  if (!storage || !/^[0-9a-f]{64}$/.test(id)) return;
  drop(storage, id);
}

/**
 * Keep the unsigned deploy after the funding coin has been seen.
 * A missing or closed deploy stores nothing and is not an error.
 */
export function recordAfterSeenCoin({ deploy = null, funding = null, covenantId = '' } = {}) {
  if (!deploy || deploy.ok !== true) {
    return { ok: true, stored: false, record: null, error: '' };
  }
  if (funding?.seenOnNode !== true) {
    return {
      ok: false,
      stored: false,
      record: null,
      error: 'This page does not show a covenant id until the node returns that outpoint.',
    };
  }
  const saved = saveDeployRecord({ deploy, funding, seenOnNode: true, covenantId });
  if (!saved.ok) return { ok: false, stored: false, record: null, error: saved.error };
  const loaded = loadDeployRecord(saved.record.covenantId);
  if (
    !loaded
    || loaded.redeemHex !== saved.record.redeemHex
    || loaded.covenantId !== saved.record.covenantId
    || loaded.transactionId
    || loaded.submit
    || loaded.sendsKas
    || loaded.fundable
  ) {
    return {
      ok: false,
      stored: false,
      record: null,
      error: 'This device did not keep the redeem script. This page does not send KAS.',
    };
  }
  return { ok: true, stored: true, record: loaded, error: '' };
}
