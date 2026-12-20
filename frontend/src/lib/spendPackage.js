// Public reconstruction records. Nothing here contacts a provider, saves a
// draft, loads a dependency, supplies an unlocking argument or approves a spend.
import { hexToBytes } from '@noble/hashes/utils';
import { EDITOR_REDEEM_LIMIT, p2shLockHex, walkOpcodes } from './kaspaScript.js';
import { resolveKaspaScript } from './opcodeScript.js';
import { importProject, compileProject, explanation } from './logicProject.js';
import { p2shAddressFromRedeem } from './studio/deadmanScript.js';

export const SPEND_PACKAGE_LIMIT = 512 * 1024;
export const SPEND_PACKAGE_FORMAT = 'covex.spend.v1';
const fields = [
  'format',
  'network',
  'redeem_hex',
  'script_public_key',
  'txid',
  'index',
  'sompi',
  'covenant_id',
  'funding_txid',
  'language',
  'source',
  'compiler_version',
  'script_hex',
  'abi',
  'constructor_args',
  'state',
  'conditions',
  'dependencies',
  'software',
];
const check = (ok, message) => {
  if (!ok) throw Error(message);
};
const object = (value) =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const id = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value);
const text = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit;
const bytes = (value) => new TextEncoder().encode(value).length;
const publicOnly =
  'Use only public records. Keep keys, secrets, signed transactions and unlocking arguments offline.';

// JSON.parse alone accepts duplicate keys and can round a non-integer to an
// integer. Validate the token spelling as well as the decoded JS values.
export function readJson(input) {
  check(
    typeof input === 'string' && input.length <= SPEND_PACKAGE_LIMIT && bytes(input) <= SPEND_PACKAGE_LIMIT,
    'Choose a JSON file up to 512 KiB.',
  );
  let value;
  try {
    value = JSON.parse(input);
  } catch {
    throw Error('Choose a valid UTF-8 JSON record.');
  }
  const stack = [];
  for (const [token] of input.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}[\]]|-?[\d.eE+-]+/g)) {
    if (token === '{' || token === '[') {
      check(stack.length < 24, 'The record is nested too deeply.');
      stack.push(new Set());
    } else if (token === '}' || token === ']') stack.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1));
      check(!stack.at(-1).has(key), 'Duplicate JSON field. Use one value per field.');
      stack.at(-1).add(key);
    } else if (/^[-\d]/.test(token)) {
      check(
        /^-?\d+$/.test(token) && Number.isSafeInteger(Number(token)),
        'Use exact integer JSON values. Quote large integers.',
      );
    }
  }
  return value;
}

export function publicData(value, depth = 0) {
  check(depth < 24, 'The record is nested too deeply.');
  if (typeof value === 'string') {
    check(
      !/[\uD800-\uDFFF\uFFFD\u202A-\u202E\u2066-\u2069]/u.test(value) && !value.includes('\0'),
      'Use valid UTF-8 without directional controls.',
    );
    check(
      !/-----BEGIN (?:\w+ )*PRIVATE KEY-----|\b(?:private[_ -]?key|mnemonic|recovery[_ -]?phrase|seed(?:[_ -]?phrase)?|api[_ -]?key|access[_ -]?token|password|secret|preimage|witness|signature)["']?\s*[:=]|\b(?:xprv|tprv)[a-z0-9]+|:\/\/[^/\s]+@/i.test(
        value,
      ),
      publicOnly,
    );
    return value;
  }
  if (value === null || typeof value === 'boolean' || Number.isSafeInteger(value)) return value;
  if (Array.isArray(value)) return value.map((item) => publicData(item, depth + 1));
  check(object(value), 'Use plain JSON and exact integers for public metadata.');
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    const name = key.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
    check(
      /^[A-Za-z0-9_.$-]{1,128}$/.test(key) &&
        !/private|privkey|secret|mnemonic|seed|passphrase|password|recoveryphrase|apikey|token|credential|witness|unlocking|preimage|signature|signedtx|signedtransaction|sigs|^sig$|^proto(type)?$|^wif$|^xprv$|^sk$/.test(
          name,
        ),
      publicOnly,
    );
    result[key] = publicData(item, depth + 1);
  }
  return result;
}

function normalize(record) {
  check(object(record) && record.format === SPEND_PACKAGE_FORMAT, 'Choose a covex.spend.v1 public record.');
  check(
    Object.keys(record).every((k) => fields.includes(k)),
    'Unsupported field. Use only public spend fields.',
  );
  const item = publicData(record);
  check(item.network === 'mainnet', 'This spend reader supports mainnet records only.');
  const redeem = item.redeem_hex;
  check(
    text(redeem, EDITOR_REDEEM_LIMIT * 2) && /^[a-f0-9]+$/.test(redeem) && walkOpcodes(redeem),
    'Use a complete redeem script in lowercase hex, up to 10,000 bytes.',
  );
  const lock = p2shLockHex(hexToBytes(redeem));
  check(
    item.script_public_key === undefined || item.script_public_key === lock,
    'The previous output lock does not match the redeem script.',
  );
  item.script_public_key = lock;
  check(
    item.script_hex === undefined || item.script_hex === redeem,
    'The compiled script does not match the redeem script.',
  );
  if ('txid' in item || 'index' in item) {
    check(
      id(item.txid) && Number.isInteger(item.index) && item.index >= 0 && item.index <= 0xffffffff,
      'Supply the full transaction ID and zero-based output index together.',
    );
  }
  if ('funding_txid' in item) check(id(item.funding_txid), 'Invalid original funding transaction ID.');
  if ('covenant_id' in item) check(item.covenant_id === null || id(item.covenant_id), 'Invalid covenant ID.');
  if ('sompi' in item)
    check(
      typeof item.sompi === 'string' &&
        /^[1-9]\d{0,18}$/.test(item.sompi) &&
        BigInt(item.sompi) <= 2100000000000000000n,
      'Use an exact positive decimal string for sompi.',
    );
  if ('language' in item)
    check(['silverscript', 'argent', 'script'].includes(item.language), 'Unknown source language.');
  if ('source' in item) {
    check(
      item.language && text(item.source, 100000) && bytes(item.source) <= 100000,
      'Supply a source language and up to 100 KB of public source.',
    );
    if (item.language === 'script')
      check(resolveKaspaScript(item.source).hex === redeem, 'The raw source does not match the redeem script.');
  }
  if ('compiler_version' in item) check(text(item.compiler_version, 256), 'Invalid compiler version.');
  if ('abi' in item) check(object(item.abi) || Array.isArray(item.abi), 'Expected a public ABI object or array.');
  if ('constructor_args' in item)
    check(Array.isArray(item.constructor_args), 'Use an ordered array of public constructor arguments.');
  if ('state' in item) check(object(item.state), 'Use a public state object.');
  if ('software' in item)
    check(
      object(item.software) && Object.values(item.software).every((v) => text(v, 256)),
      'Supply software versions as strings.',
    );
  for (const key of ['conditions', 'dependencies']) {
    if (key in item)
      check(
        Array.isArray(item[key]) && item[key].length <= 128 && item[key].every((v) => text(v, 8192)),
        'Use a list of public descriptions for conditions and dependencies.',
      );
  }
  check(bytes(JSON.stringify(item)) <= SPEND_PACKAGE_LIMIT, 'Record exceeds 512 KiB.');
  return item;
}

function historicalKit(value) {
  const nested = value.covex_recovery_kit_version === 2;
  const c = nested ? value.covenant : value;
  check(object(c) && c.network === 'mainnet', 'Check the original kit and its network.');
  // Never import even a previously revealed answer. Keep the original kit
  // separate. Only public identity fields cross this compatibility boundary.
  check(c.revealed_secret == null && c.preimage_hex == null && c.covenant_secret == null, publicOnly);
  const item = { format: SPEND_PACKAGE_FORMAT, network: c.network, redeem_hex: c.redeem_script_hex };
  if (nested && c.tx_id != null) {
    check(
      typeof c.tx_id === 'string' && /^[a-f0-9]{64}(?::(?:0|[1-9]\d{0,9}))?$/.test(c.tx_id),
      'Invalid kit transaction reference.',
    );
    const [txid, index] = c.tx_id.split(':');
    item.funding_txid = txid;
    if (index !== undefined) Object.assign(item, { txid, index: Number(index) });
  } else if (!nested) {
    check(object(c.funding) && typeof c.kind === 'string', 'Choose a public funding kit with its outpoint.');
    Object.assign(item, { txid: c.funding.transactionId, index: c.funding.index, sompi: c.funding.amount });
  }
  const normalized = normalize(item);
  if (c.script_hash != null)
    check(c.script_hash === normalized.script_public_key.slice(4, -2), 'Kit script hash mismatch.');
  if (c.p2sh_address != null)
    check(c.p2sh_address === p2shAddressFromRedeem(hexToBytes(item.redeem_hex)), 'Kit address mismatch.');
  return normalized;
}

function historicalLogic(value) {
  let project, built;
  try {
    project = importProject(JSON.stringify(value), 'mainnet');
    check(!project.analysisOnly, 'Inspection only.');
    built = compileProject(project, 'mainnet');
  } catch {
    throw Error('Use an intact mainnet Logic v1 project with complete public keys and a supported script.');
  }
  const item = {
    format: SPEND_PACKAGE_FORMAT,
    network: 'mainnet',
    redeem_hex: built.redeem,
    script_public_key: built.lock,
  };
  if (built.opaque) Object.assign(item, { language: 'script', source: project.raw });
  else
    item.conditions = project.paths.map(
      (path) => path.label + ' - ' + path.rules.map((r) => explanation(r, project)).join(' '),
    );
  return normalize(item);
}

export function parseSpendPackage(input) {
  const value = typeof input === 'string' ? readJson(input) : input;
  check(object(value), 'Choose a public spend JSON object.');
  if ('format' in value) return normalize(value);
  if (value.project?.schema === 1) return historicalLogic(value);
  if (value.covex_recovery_kit_version === 2 || (!('covex_recovery_kit_version' in value) && value.funding))
    return historicalKit(value);
  throw Error('Unsupported file. Keep private recovery kits offline.');
}

export function serializeSpendPackage(record) {
  check(object(record), 'Choose a public spend JSON object.');
  return JSON.stringify(normalize({ format: SPEND_PACKAGE_FORMAT, ...record }));
}
