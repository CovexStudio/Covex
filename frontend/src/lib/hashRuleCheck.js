// Four short hash rules. A redeem under 10000 bytes is not too large to compile.
// A compile is not engine verification. This module does not fund or broadcast.

const IMAGE = '11'.repeat(32);
const OTHER_IMAGE = '22'.repeat(32);
const MAX_REDEEM = 10000;
const SIMULATION_ID = '07'.repeat(32);
export const HASH_PREIMAGE = '636f766578';
export const HASH_OTHER_PREIMAGE = '636f766579';
const BLAKE2B_IMAGE = 'f25019da5e3ffe94fe38c20b555f1153ef3902ffeb4ae924809c32fe2f91d6b6';
const SHA256_IMAGE = 'f0bf14acc6b4af5d29cc499de53020005037b7d65b812e081a2150e66643d13f';
const BLAKE3_IMAGE = '5d18de3b9f3a51b873aad365f4134d80d5c44570400febc01f071ad6b8ff60be';
const HASH_CONTRACTS = Object.freeze({
  blake2b: 'BlakeImage',
  sha256: 'ShaImage',
  blake3: 'Blake3Image',
});

function contract(name, param, line) {
  return `pragma silverscript ^0.1.0;\n\ncontract ${name}() {\n    entry spend(${param}) {\n        ${line}\n    }\n}\n`;
}

const knownImage = `byte[32](0x${IMAGE})`;

export const HASH_RULE_SOURCES = Object.freeze({
  blake2b: contract('BlakeImage', 'byte[] pre', `require(blake2b(pre) == byte[32](0x${BLAKE2B_IMAGE}));`),
  sha256: contract('ShaImage', 'byte[] pre', `require(sha256(pre) == byte[32](0x${SHA256_IMAGE}));`),
  blake3: contract('Blake3Image', 'byte[] pre', `require(blake3(pre) == byte[32](0x${BLAKE3_IMAGE}));`),
  known: contract('Known', 'byte[32] shown', `require(shown == ${knownImage});`),
});

export function hashRuleBodies() {
  return {
    blake2b: { source: HASH_RULE_SOURCES.blake2b, constructor_args: [] },
    sha256: { source: HASH_RULE_SOURCES.sha256, constructor_args: [] },
    blake3: { source: HASH_RULE_SOURCES.blake3, constructor_args: [] },
    known: { source: HASH_RULE_SOURCES.known, constructor_args: [] },
  };
}

function redeemBytes(data) {
  const hex = String((data && data.script_hex) || '').replace(/\s+/g, '');
  const verified = data && data.exec_verified === true;
  if (!(data && data.success === true) || verified || hex.length === 0 || hex.length % 2 !== 0) return 0;
  return hex.length / 2;
}

function shown(label, bytes, data) {
  if (bytes > 0 && bytes <= MAX_REDEEM) return `${label} compiled to ${bytes} bytes.`;
  if (bytes > MAX_REDEEM) return `${label} compiled to ${bytes} bytes, which is too large to lock from this page.`;
  const message = String((data && (data.compiler_message || data.error)) || `${label} did not return a redeem script.`);
  return /[.]$/.test(message) ? message : `${message}.`;
}

function covenantIdOf(raw) {
  const id = String(raw || '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(id) && id !== SIMULATION_ID ? id : '';
}

function responseId(row) {
  const id = row && typeof row.covenantId === 'string' ? row.covenantId.trim().toLowerCase() : '';
  return /^[0-9a-f]{64}$/.test(id) ? id : '';
}

/** The spend tag the compiler put on a contract. An absent tag is not a witness. */
export function spendDispatchTag(compileRow, contractName) {
  const tag = compileRow?.abi?.contracts?.[contractName]?.entries?.spend?.dispatch_tag;
  const text = String(tag || '').trim().toLowerCase();
  return /^[0-9a-f]{8}$/.test(text) ? text : '';
}

export function knownDispatchTag(compileRow) {
  return spendDispatchTag(compileRow, 'Known');
}

function pushWitness(dataHex, tag) {
  const len = dataHex.length / 2;
  return `${len.toString(16).padStart(2, '0')}${dataHex}04${tag}`;
}

/** One input. The witness is the public preimage, then the compiler tag. */
export function hashSpendBody(compileRow, rule, covenantId, preimage = HASH_PREIMAGE) {
  const contractName = HASH_CONTRACTS[rule];
  const source = HASH_RULE_SOURCES[rule];
  const tag = contractName ? spendDispatchTag(compileRow, contractName) : '';
  const raw = String(preimage || '').trim().toLowerCase();
  if (!source || !tag || !/^[0-9a-f]+$/.test(raw) || raw.length === 0 || raw.length % 2 !== 0 || raw.length / 2 > 75) return null;
  const body = {
    source,
    entry: 'spend',
    witness_hex: pushWitness(raw, tag),
    constructor_args: [],
    tx_version: 0,
    input_amount: 1000,
    lock_time: 0,
  };
  const id = covenantIdOf(covenantId);
  if (id) body.covenant_id = id;
  return body;
}

function knownWitness(tag, image) {
  return `20${image}04${tag}`;
}

/** One input. The witness is the image the script names, then the compiler tag. */
export function knownSpendBody(compileRow, covenantId, image = IMAGE) {
  const tag = knownDispatchTag(compileRow);
  if (!tag || !/^[0-9a-f]{64}$/.test(image)) return null;
  const body = {
    source: HASH_RULE_SOURCES.known,
    entry: 'spend',
    witness_hex: knownWitness(tag, image),
    constructor_args: [],
    tx_version: 0,
    input_amount: 1000,
    lock_time: 0,
  };
  const id = covenantIdOf(covenantId);
  if (id) body.covenant_id = id;
  return body;
}

export function knownOtherImage() {
  return OTHER_IMAGE;
}

/** Compiler sizes for the four hash rules. Verification stays unchecked. */
function accepted(row) {
  return !!(row && row.engineAccepted === true);
}

export function hashRuleReading(blakeData, shaData, blake3Data, knownData, matchRow, wrongRow, covenantId, blakeRow, shaRow, blake3Row, hashWrongRow) {
  const blake2bBytes = redeemBytes(blakeData);
  const sha256Bytes = redeemBytes(shaData);
  const blake3Bytes = redeemBytes(blake3Data);
  const knownBytes = redeemBytes(knownData);
  const sizes = [blake2bBytes, sha256Bytes, blake3Bytes, knownBytes];
  const tooLarge = sizes.some((bytes) => bytes > MAX_REDEEM);
  const allShort = sizes.every((bytes) => bytes > 0 && bytes <= MAX_REDEEM);
  const sizeText = [
    shown('BLAKE2b', blake2bBytes, blakeData),
    shown('SHA-256', sha256Bytes, shaData),
    shown('BLAKE3', blake3Bytes, blake3Data),
    shown('Known bytes', knownBytes, knownData),
  ].join(' ');
  const sizeSentence = allShort
    ? 'None of these is too large to compile.'
    : 'A missing or oversized redeem stays uncounted.';
  const tag = knownDispatchTag(knownData);
  const posted = covenantIdOf(covenantId);
  const returned = responseId(matchRow);
  const indexed = posted !== '' && returned === posted && matchRow && matchRow.simulationCovenantId === false;
  const knownAccepted = !!(matchRow && matchRow.engineAccepted === true);
  const knownWrongAccepted = !!(wrongRow && wrongRow.engineAccepted === true);
  const knownWrongVerifyError = !!(wrongRow && wrongRow.engineAccepted !== true);
  let engineText = 'The known-bytes engine was not checked.';
  if (matchRow) {
    const matchText = knownAccepted
      ? 'The known-bytes image matched and the local engine accepted that witness.'
      : `The known-bytes image returned ${matchRow.reason || 'a refusal'}.`;
    const wrongText = !wrongRow
      ? 'A different image was not checked.'
      : knownWrongAccepted
        ? 'A different image was accepted.'
        : `A different image returned ${wrongRow.reason || 'a refusal'}.`;
    const idText = indexed
      ? `The known-bytes covenant id is ${returned}. This id is not the local simulation id.`
      : 'The known-bytes covenant id on this call is the local simulation id.';
    engineText = `${matchText} ${wrongText} ${idText} The witness pushes the 32-byte image and then tag ${tag}.`;
  }
  const blakeAccepted = accepted(blakeRow);
  const shaAccepted = accepted(shaRow);
  const blake3Accepted = accepted(blake3Row);
  const hashWrongAccepted = accepted(hashWrongRow);
  const hashChecked = !!(blakeRow || shaRow || blake3Row || hashWrongRow);
  const hashLine = (label, row, did) => (
    did
      ? `${label} accepted the public preimage ${HASH_PREIMAGE}.`
      : `${label} returned ${row?.reason || 'no answer'}.`
  );
  const hashText = hashChecked
    ? `${hashLine('BLAKE2b', blakeRow, blakeAccepted)} ${hashLine('SHA-256', shaRow, shaAccepted)} ${hashLine('BLAKE3', blake3Row, blake3Accepted)} ${hashWrongRow ? (hashWrongAccepted ? 'A different preimage was accepted.' : `A different preimage returned ${hashWrongRow.reason || 'a refusal'}.`) : 'A different preimage was not checked.'}`
    : 'The hash engine was not checked.';
  const flagged = (key) => [matchRow, wrongRow, blakeRow, shaRow, blake3Row, hashWrongRow].some((row) => row && row[key] === true);
  return {
    blake2bBytes,
    sha256Bytes,
    blake3Bytes,
    knownBytes,
    tooLarge,
    hashPreimage: HASH_PREIMAGE,
    blake2bAccepted: blakeAccepted,
    sha256Accepted: shaAccepted,
    blake3Accepted,
    hashWrongAccepted,
    hashWrongVerifyError: !!(hashWrongRow && hashWrongRow.engineAccepted !== true),
    blake2bWitness: hashSpendBody(blakeData, 'blake2b', '')?.witness_hex || '',
    sha256Witness: hashSpendBody(shaData, 'sha256', '')?.witness_hex || '',
    blake3Witness: hashSpendBody(blake3Data, 'blake3', '')?.witness_hex || '',
    knownTag: tag,
    knownWitness: tag ? knownWitness(tag, IMAGE) : '',
    knownAccepted,
    knownWrongAccepted,
    knownWrongVerifyError,
    knownCovenantId: returned,
    knownSimulationCovenantId: !indexed,
    secondInputAdded: false,
    extraInputs: false,
    execVerified: false,
    fundable: false,
    broadcast: flagged('broadcast'),
    submitted: flagged('submitted'),
    reason: `${sizeText} ${sizeSentence} ${engineText} ${hashText} Verification stays unchecked. This page does not fund these scripts and does not broadcast them.`,
  };
}
