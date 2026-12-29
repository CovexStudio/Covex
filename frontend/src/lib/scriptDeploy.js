import { assertOpcodeOperation } from './opcodePolicy.js';
// One unsigned deploy for a SilverScript compile or a raw redeem.
// The compiler revision must be the pinned silverc. This module does not
// broadcast, does not invent a transaction id, and does not fund.

import { readAbiActions } from './actions/deriveAbiPanel.js';
import { stateOutputScriptHex } from './genesisCovenant.js';
import { normalizeScriptHex } from './kaspaScript.js';
import { p2shAddressFromRedeem } from './studio/deadmanScript.js';

export const PINNED_SILVERC_SHA256 = '1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f';
export const PINNED_SILVERC_PREFIX = '1548bbdd442ae3bc';

const ENTRY_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NO_SEND = 'This page does not send KAS.';

function fail(error) {
  return {
    ok: false,
    deploy: null,
    error,
  };
}

function revisionMatches(value) {
  const text = String(value || '').trim().toLowerCase().replace(/^0x/, '');
  if (text.length === 64) return text === PINNED_SILVERC_SHA256;
  if (text.length === PINNED_SILVERC_PREFIX.length) return text === PINNED_SILVERC_PREFIX;
  return false;
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function entrypointsFromAbi(abi) {
  const read = readAbiActions(abi);
  if (!read) return null;
  const contracts = abi && abi.contracts;
  const names = contracts && typeof contracts === 'object' && !Array.isArray(contracts) ? Object.keys(contracts) : [];
  const portable = names.length === 1 ? contracts[names[0]]?.entries : null;
  return read.entries.map((entry) => {
    const raw = portable && portable[entry.name];
    const tag = String(raw?.dispatch_tag || '').trim().toLowerCase();
    return {
      name: String(entry.name),
      dispatchTag: /^[0-9a-f]{8}$/.test(tag) ? tag : '',
      args: (entry.inputs || []).map((inp) => ({
        name: String(inp?.name || ''),
        type: String(inp?.type_name || ''),
      })),
    };
  });
}

function namedEntrypoints(value) {
  const rows = Array.isArray(value)
    ? value
    : String(value || '').split(/[\s,]+/).filter(Boolean).map((name) => ({ name }));
  const seen = new Set();
  const entrypoints = [];
  for (const row of rows) {
    const name = String(row?.name || row || '').trim();
    if (!ENTRY_NAME.test(name) || seen.has(name)) return null;
    seen.add(name);
    const args = Array.isArray(row?.args) ? row.args.map((arg) => ({
      name: String(arg?.name || ''),
      type: String(arg?.type || arg?.type_name || ''),
    })) : [];
    entrypoints.push({ name, dispatchTag: '', args });
  }
  return entrypoints;
}

function sameNames(left, right) {
  if (left.length !== right.length) return false;
  const names = new Set(left.map((entry) => entry.name));
  return right.every((entry) => names.has(entry.name));
}

function record({ source, redeemHex, compilerRevision, contractName, entrypoints, covenantTemplate }) {
  const stateScriptHex = covenantTemplate ? stateOutputScriptHex(redeemHex) : '';
  if (covenantTemplate && !stateScriptHex) {
    return fail('This program does not fit one script element. This page does not build that transaction.');
  }
  if (!covenantTemplate && !stateOutputScriptHex(redeemHex)) {
    return fail('This program does not fit one script element. This page does not build that transaction.');
  }
  try { assertOpcodeOperation(redeemHex,{network:'mainnet',operation:'construct'}); }
  catch (error) { return fail(error.message); }
  const names = entrypoints.map((entry) => entry.name).join(', ');
  const listed = names || 'none';
  const sentence = source === 'silverscript'
    ? `One deploy of this SilverScript. Compiler ${compilerRevision}. Entrypoints: ${listed}. ${NO_SEND}`
    : `One deploy of this redeem script. Entrypoints: ${listed}. ${NO_SEND}`;
  return {
    ok: true,
    error: '',
    deploy: {
      source,
      redeemHex,
      compilerRevision,
      contractName,
      entrypoints,
      stateScriptHex,
      address: covenantTemplate ? '' : p2shAddressFromRedeem(hexToBytes(redeemHex)),
      fundable: false,
      submit: false,
      sendsKas: false,
      transactionId: '',
      exec_verified: false,
      sentence,
    },
  };
}

/**
 * One deploy from SilverScript or from raw redeem hex plus entrypoints.
 * SilverScript must name the pinned compiler. Nothing here sends KAS.
 */
export function acceptScriptDeploy({
  kind,
  redeemHex,
  abi = null,
  compilerRevision = '',
  entrypoints = null,
  covenantTemplate = false,
} = {}) {
  const redeem = normalizeScriptHex(redeemHex);
  if (!redeem || redeem.length % 2 !== 0 || !/^[0-9a-f]+$/.test(redeem)) {
    return fail('The redeem script is an even number of hex bytes. This page does not send KAS.');
  }
  const source = kind === 'redeem' || kind === 'script' ? 'redeem' : 'silverscript';
  if (source === 'silverscript') {
    if (!revisionMatches(compilerRevision)) {
      const named = String(compilerRevision || '').trim();
      return fail(named
        ? 'This compile names a different compiler. This page does not deploy it and does not send KAS.'
        : 'This compile does not name the compiler revision. This page does not deploy it and does not send KAS.');
    }
    const compiled = entrypointsFromAbi(abi);
    if (!compiled) {
      return fail('The compiler did not return one contract. This page does not invent an entry and does not send KAS.');
    }
    if (entrypoints != null) {
      const named = namedEntrypoints(entrypoints);
      if (!named || !sameNames(compiled, named)) {
        return fail('The named entrypoints do not match this compile. This page does not deploy it and does not send KAS.');
      }
    }
    const read = readAbiActions(abi);
    return record({
      source,
      redeemHex: redeem,
      compilerRevision: PINNED_SILVERC_PREFIX,
      contractName: read?.contract_name || '',
      entrypoints: compiled,
      covenantTemplate: covenantTemplate === true,
    });
  }
  if (String(compilerRevision || '').trim()) {
    return fail('A raw redeem does not carry a compiler revision. This page does not deploy it and does not send KAS.');
  }
  const named = namedEntrypoints(entrypoints);
  if (!named || named.length < 1) {
    return fail('Name the entrypoints for this redeem. This page does not invent one and does not send KAS.');
  }
  return record({
    source,
    redeemHex: redeem,
    compilerRevision: '',
    contractName: '',
    entrypoints: named,
    covenantTemplate: covenantTemplate === true,
  });
}
