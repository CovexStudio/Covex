// Pure, opt-in source edit. These signatures attest one fixed message. They
// do not authorize a transaction, designate a payee, expire, or prevent reuse.
import { schnorr } from '@noble/curves/secp256k1';
import { authorScopes } from './opcodeAuthoring.js';
import { normalizeNetworkId } from './kaspaNetworkIds.js';
import { attestDigestHex } from './platform/attest.js';

const token = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;
const failed = error => ({ok:false, error});
export const OBSERVER_LIMIT = 3;

function validKey(key) {
  if (!/^[0-9a-f]{64}$/.test(key)) return false;
  try {
    schnorr.utils.lift_x(BigInt('0x' + key));
    return true;
  } catch {
    return false;
  }
}

/**
 * The signed bytes are the exact returned ASCII message (UTF-8, no newline).
 * One 64-byte Schnorr datasig per key in the supplied order, all required.
 * Anyone with the signatures can present them on any matching entry. Verify
 * transaction authorization, outputs and fallback paths separately.
 */
export function observerCondition(options) {
  if (!options || typeof options !== 'object' ||
      Object.keys(options).some(k => !['source','entry','event','outcome','network','keys'].includes(k))) {
    return failed('Use an exact outcome and all provider keys. No optional threshold or time rule is applied.');
  }
  const {source, entry, event, outcome} = options;
  const network = normalizeNetworkId(options.network);
  if (typeof network !== 'string' || !/^(?:mainnet|testnet(?:-[0-9]{1,4})?|devnet|simnet)$/.test(network)) {
    return failed('Select the Kaspa network for the signed message.');
  }
  if (![event, outcome].every(s => typeof s === 'string' && token.test(s))) {
    return failed('Enter an event ID and outcome of 1 to 96 characters each. Start with a letter or digit and use only ASCII letters, digits, period, underscore, colon or hyphen.');
  }
  if (!Array.isArray(options.keys) || !options.keys.length || options.keys.length > OBSERVER_LIMIT) {
    return failed('Supply 1 to ' + OBSERVER_LIMIT + ' provider public keys. All must sign.');
  }
  const keys = Array.from(options.keys, key => typeof key === 'string' ? key.trim().toLowerCase() : '');
  if (!keys.every(validKey)) return failed('Use valid 32-byte x-only public keys, each written as 64 hex digits.');
  if (new Set(keys).size !== keys.length) return failed('Use distinct provider public keys.');
  if (typeof source !== 'string' || !source.trim()) return failed('Start with a SilverScript entry that protects the spend.');
  if (source.length > 100000) return failed('Shorten this file to 100 KB before adding an observation.');
  const scope = authorScopes(source);
  if (!scope?.entries.length) return failed('Choose one complete SilverScript contract with a spending entry.');
  const target = entry == null || entry === ''
    ? (scope.entries.length === 1 && scope.entries[0])
    : scope.entries.find(e => e.name === entry);
  if (!target) return failed('Select the spending entry to change.');
  const {open, close, stop, param} = target;
  if (!scope.clean.slice(open+1, close).trim()) return failed('Protect the spend before adding an observation.');
  const names = keys.map((_, i) => 'observationSignature_' + target.name + '_' + (i + 1));
  const used = new Set(scope.clean.match(/[a-zA-Z_]\w*/g));
  if (names.some(name => used.has(name))) {
    return failed('This entry already uses an observation signature name. Review the existing checks.');
  }

  const message = 'covex-observation/v1|' + network + '|' + event + '|' + outcome;
  const digest = attestDigestHex(message, 'sha256');
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  const base = source.slice(source.lastIndexOf('\n', open)+1, open).match(/^[ \t]*/)[0];
  const indent = source.slice(open+1, close).match(/\n([ \t]+)\S/)?.[1] || base + (base.includes('\t') ? '\t' : '    ');
  const lines = [
    '// SHA-256 of these exact UTF-8 bytes, without a newline',
    '// ' + message,
    '// Reusable signatures. Check spending rights and destinations separately.',
    ...keys.map((key,i) => `require(checkMsgSig(${names[i]}, byte[32](0x${digest}), pubkey(byte[32](0x${key}))));`),
  ];
  const params = scope.clean.slice(param+1, stop).trimEnd();
  const added = (params && !params.endsWith(',') ? ', ' : '') + names.map(n => 'datasig ' + n).join(', ');
  // Prepend at the top level, before any nested branch or return in this entry.
  const body = nl + lines.map(line => indent + line).join(nl) + (/^[ \t]*\r?\n/.test(source.slice(open+1)) ? '' : nl + indent);
  const next = source.slice(0, stop) + added + source.slice(stop, open+1) + body + source.slice(open+1);
  if (new TextEncoder().encode(next).length > 100000) return failed('The result exceeds 100 KB. Shorten this file first.');
  return {ok:true, source:next, entry:target.name, message, digest, keys};
}
