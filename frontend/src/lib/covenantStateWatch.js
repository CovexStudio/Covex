// Match a Kaspa UTXO locking script to a program this page already compiled.
// The public record has scriptPublicKey and amount. It does not include a covenant state field.

import { apiUrl } from './apiBase.js';

// Script bytes only. The version word is a separate field on the UTXO record.
const AMOUNT_LOCK = 'aa20be1d559d79f2df9040597055373c1ce8a70f0e2ad721d2985b36b60f732ce6db87';
const TOUCH_LOCK = 'aa20f3790521c673f393780ba7e9616b45f593055d95d5d765b8edf3849f5b2ae6b487';
const COMPILED_STATE_AMOUNT = '1000';

function normalizeScript(raw) {
  let hex = String(raw ?? '').trim().toLowerCase().replace(/^0x/, '').replace(/\s+/g, '');
  if (!/^[0-9a-f]*$/.test(hex) || hex.length % 2 !== 0) return '';
  // Some copies prepend the version word. The script itself starts after that.
  if (hex.length > 4 && hex.startsWith('0000') && /^(?:20|21|aa)/.test(hex.slice(4))) {
    hex = hex.slice(4);
  }
  return hex;
}

function utxoOf(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const nested = entry.utxoEntry ?? entry.utxo_entry;
  if (nested && typeof nested === 'object') return nested;
  return entry;
}

function scriptOf(entry) {
  const utxo = utxoOf(entry);
  if (!utxo) return '';
  const spk = utxo.scriptPublicKey ?? utxo.script_public_key;
  if (typeof spk === 'string') return normalizeScript(spk);
  if (!spk || typeof spk !== 'object') return '';
  return normalizeScript(spk.scriptPublicKey ?? spk.script_public_key ?? '');
}

function coinOf(entry) {
  const utxo = utxoOf(entry);
  const raw = utxo ? utxo.amount : undefined;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) return null;
    return String(raw);
  }
  if (typeof raw === 'string' && /^[0-9]+$/.test(raw.trim())) return raw.trim();
  return null;
}

function sentenceFor(script) {
  if (script === AMOUNT_LOCK) {
    return `This locking script matches the amount-state program. The compile that produced it has state amount ${COMPILED_STATE_AMOUNT}. This is not a covenant state field from the node.`;
  }
  if (script === TOUCH_LOCK) {
    return 'This locking script matches the 35-byte touch worker. It has no amount state.';
  }
  if (script.length === 70 && script.startsWith('aa20') && script.endsWith('87')) {
    return 'This output is a P2SH lock and the redeem is not on this page, so the state inside it is not visible.';
  }
  return 'This output is not one of these programs.';
}

function report(rows) {
  const sentences = rows.length
    ? rows.map((row) => row.sentence)
    : ['No outputs were listed.'];
  return { rows, sentences, sentence: sentences.join(' ') };
}

export function readUtxoWatch(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const rows = list.map((entry) => {
    const script = scriptOf(entry);
    return { script, coin: coinOf(entry), sentence: sentenceFor(script) };
  });
  return report(rows);
}

function status(sentence) {
  return { rows: [], sentences: [sentence], sentence };
}

export async function fetchUtxoWatch(address, fetchImpl = globalThis.fetch) {
  const clean = String(address ?? '').trim();
  if (!clean.startsWith('kaspa:')) {
    return status('An address starts with kaspa:.');
  }
  if (typeof fetchImpl !== 'function') {
    return status('The index did not answer.');
  }
  let response;
  try {
    response = await fetchImpl(apiUrl(`/address/${clean}/utxos`));
  } catch {
    return status('The index did not answer.');
  }
  if (!response || response.ok !== true) {
    return status('The index did not return outputs.');
  }
  let body;
  try {
    body = await response.json();
  } catch {
    return status('The index did not return outputs.');
  }
  if (!Array.isArray(body)) {
    return status('The index did not return outputs.');
  }
  return readUtxoWatch(body);
}
