// Recognition and assembly are local. High-level source needs a separate,
// deliberate compiler request and a subsequent check against the actual coin.
import { readJson, parseSpendPackage, publicData, SPEND_PACKAGE_LIMIT } from '../spendPackage.js';
import { sourceFormat, readSourceFile } from '../sourceProject.js';
import { resolveKaspaScript } from '../opcodeScript.js';
import { usesR0Succinct, R0_SUCCINCT_CLOSED } from '../compileClient.js';
import { argentRequest } from '../argentStudio.js';
import { requestJson } from '../submitCovenantSpend.js';
import { inspectRedeem } from '../spendLookup.js';

const psktError = 'PSKT files, PSKB bundles and wallet replies cannot replace the original spend. Conversion may lose compute budgets or covenant bindings. Keep the original and request a full Co-sign v1 file or an ordered plan with previous outputs and signer slots.';

// Native bundles use PSKB followed by a hex-encoded JSON array. Recognize
// the transport and decoded objects without selecting a transaction, trying
// to restore missing fields or inspecting the contents of a script payload.
const transport = text => typeof text === 'string' &&
  /^\s*(?:psk[tb]|50534b(?:54|42)|70736b(?:74|62))/i.test(text);
const pskt = data => data && typeof data === 'object' &&
  ('pskt' in data || 'global' in data || 'globalMap' in data || 'txJsonString' in data || 'signedJson' in data ||
    (data.version !== undefined && Array.isArray(data.inputs) && data.inputs.some(i => i?.utxo || i?.partialSigs)));

export function readSpendPlan(text) {
  if (transport(text)) throw Error(psktError);
  const data = readJson(text);
  if (transport(data) || pskt(data) || (Array.isArray(data) && data.some(pskt)) ||
      (typeof data?.state === 'string' && pskt(data.payload))) throw Error(psktError);
  return data;
}

export async function readSpendFile(file) {
  if (!file || file.size > SPEND_PACKAGE_LIMIT) throw Error('Choose a file up to 512 KiB.');
  const ext = file.name.split('.').pop().toLowerCase();
  if (ext === 'pskt' || ext === 'pskb') throw Error(psktError);
  if (ext === 'json') {
    const text = new TextDecoder('utf-8', { fatal:true }).decode(await file.arrayBuffer());
    const data = readSpendPlan(text);
    if (data?.covex_partial || Array.isArray(data?.inputs)) return { text };
    if (data?.format !== sourceFormat) return { record:parseSpendPackage(data) };
  }
  const { language, source } = await readSourceFile(file, 'mainnet');
  if (language !== 'script') return { source:{ language, source } };
  const decoded = resolveKaspaScript(source);
  if (!decoded.ok) throw Error(decoded.error);
  return { record:parseSpendPackage({ format:'covex.spend.v1', network:'mainnet', redeem_hex:decoded.hex, language, source }) };
}

export async function compileSpendSource({ language, source }, args, actor, options = {}) {
  const values = readJson(args);
  if (!Array.isArray(values)) throw Error('Supply an ordered JSON array of public constructor arguments.');
  publicData({ source, values, actor });
  if (usesR0Succinct(source)) throw Error(R0_SUCCINCT_CLOSED);
  if (!['argent','silverscript'].includes(language)) throw Error('Choose a public SilverScript or Argent source.');
  const request = language === 'argent' ? argentRequest(source, actor.trim(), values) : { source, constructor_args:values };
  const { ok, body } = await requestJson('/compile', {
    method:'POST', headers:{ 'content-type':'application/json' }, redirect:'error', credentials:'omit',
    body:JSON.stringify(request),
  }, options);
  if (!ok || body?.success !== true || !body.script_hex) {
    throw Error('No compiled redeem script. Check constructor arguments and actor selection in Build.');
  }
  const { redeem, script } = inspectRedeem(body.script_hex);
  if (body.p2sh_script_hex && body.p2sh_script_hex !== script) throw Error('Compiler lock mismatch. Keep the original deployment records.');
  if (language === 'argent' && actor.trim() && body.argent?.selected_actor !== actor.trim()) {
    throw Error('The compiler did not select the requested actor.');
  }
  return parseSpendPackage({ format:'covex.spend.v1', network:'mainnet', redeem_hex:redeem,
    language, source, constructor_args:values });
}
