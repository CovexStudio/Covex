// Calls an outside agent can make. This module does not hold a key, invent a
// witness, or submit a transaction.

import { ARGENT_HOLD_WITNESS, ARGENTC_COMMIT } from './argentProbe.js';
import { hexToBytes } from './redeemer/covenantRedeemer.js';
import { p2shAddress, p2shScriptHex } from './ticket10.js';
import { KCC20_BYTES_ERROR, KCC20_COMPILER_ERROR, KCC20_REFERENCE, kcc20Status } from './kcc20Status.js';
import { CHESS_RAIL } from './covenantRails.js';
import { amountSignJson } from './amountSignRequest.js';
import { designFor, pageHtml, preparePageButton } from './covenantPageDesign.js';
import { LOCAL_COVENANT_ID } from './covenantSpendBytes.js';
import { unsignedAmountTx } from './covenantTx.js';
import { chipListGuard, opcodeCoverage, scriptSpellingGroups, unwiredOpcodeGroups } from './opcodeCoverage.js';
import { opcodesInScript } from './opcodeScript.js';
import { decideTestnetPost } from './testnetPost.js';
import { apiUrl } from './apiBase.js';

/** The chip list does not include a script spelling, a locking-script opcode, or a refused byte. */
export function compileChipGuard() {
  return chipListGuard();
}

/** What this page can compile. A script spelling is not a chip and does not fund. */
export function compileCeiling() {
  const table = opcodeCoverage();
  return {
    executable: table.executable,
    silver: table.silver,
    script: table.script,
    refused: table.refused,
    fundable: false,
    submitted: false,
    reason: `${table.silver} opcodes compile as SilverScript rules. ${table.script} are Kaspa script spellings and are not chips. ${table.refused} bytes stay unwired. This page does not fund an address from a compile.`,
  };
}

/** Names of the bytes that stay unwired. This list does not add a chip. */
export function compileUnwired() {
  const groups = unwiredOpcodeGroups();
  return {
    refused: groups.disabled.length + groups.reserved.length + groups.illegal.length,
    disabled: groups.disabled,
    reserved: groups.reserved,
    illegal: groups.illegal,
    chips: false,
    fundable: false,
    submitted: false,
    reason: `${groups.disabled.length} disabled bytes, ${groups.reserved.length} reserved bytes, and ${groups.illegal.length} always-illegal bytes stay unwired. This page does not add them as chips and does not fund an address from this list.`,
  };
}

/** Script spellings grouped for an outside agent. A spelling is not a chip. */
export function compileScriptSpellings() {
  const groups = scriptSpellingGroups();
  const script = groups.pushes.length + groups.locking.length + groups.covenant.length + groups.rest.length;
  return {
    script,
    pushes: groups.pushes,
    locking: groups.locking,
    covenant: groups.covenant,
    rest: groups.rest,
    chips: false,
    fundable: false,
    submitted: false,
    reason: `${groups.pushes.length} push spellings, ${groups.locking.length} locking-script spellings, ${groups.covenant.length} covenant spellings, and ${groups.rest.length} other script spellings are not chips. scriptPubKey can emit a locking-script opcode. Those opcodes are rules on this page. This page does not fund an address from this list.`,
  };
}

/** Lane counts for one redeem. A script spelling is not a chip. Verification stays unchecked. */
export function compileLaneReading(scriptHex) {
  const text = String(scriptHex || '').replace(/\s+/g, '');
  const closed = {
    readable: false,
    opcodes: 0,
    silver: 0,
    script: 0,
    unwired: 0,
    unwiredNames: [],
    fundable: false,
    execVerified: false,
    submitted: false,
  };
  if (!text) {
    return {
      ...closed,
      reason: 'Compile a script to read its lanes. This page does not fund an address from a compile.',
    };
  }
  const ops = opcodesInScript(text);
  if (!ops) {
    return {
      ...closed,
      reason: 'This redeem could not be read. This page does not fund it and does not broadcast it.',
    };
  }
  const surfaces = new Map(opcodeCoverage().rows.map((row) => [row.name, row.surface]));
  let silver = 0;
  let script = 0;
  const unwiredNames = [];
  for (const op of ops) {
    const surface = surfaces.get(op.name);
    if (surface === 'silver') silver += 1;
    else if (surface === 'script') script += 1;
    else unwiredNames.push(op.name);
  }
  const unwired = unwiredNames.length;
  return {
    readable: true,
    opcodes: ops.length,
    silver,
    script,
    unwired,
    unwiredNames,
    fundable: false,
    execVerified: false,
    submitted: false,
    reason: unwired > 0
      ? 'This redeem contains a byte that stays unwired. This page does not fund it and does not broadcast it.'
      : `${silver} opcodes in this redeem are SilverScript rules. ${script} are Kaspa script spellings and are not chips. Verification stays unchecked. This page does not fund this script and does not broadcast it.`,
  };
}

export const AGENT_PROBE_SOURCE = `pragma silverscript ^0.1.0;

contract AgentProbe() {
    entry ping() {
        require(true);
    }
}
`;

function refused(entry) {
  return {
    ok: false,
    entry,
    witnessHex: '',
    engineAccepted: false,
    broadcast: false,
    reason: 'No tested witness for this entry. Covex does not invent one.',
  };
}

export function agentWitness(entry) {
  const name = String(entry || '').trim();
  if (name === 'keep' || name === 'lower') {
    const tx = unsignedAmountTx(name === 'keep' ? 1000 : 900);
    return {
      ok: tx.ok,
      entry: name,
      witnessHex: tx.witnessHex || '',
      engineAccepted: tx.ok,
      broadcast: false,
      reason: tx.ok
        ? 'A local engine run accepted this amount-state shape. This call does not broadcast it.'
        : tx.reason,
    };
  }
  if (name === 'hold') {
    return {
      ok: true,
      entry: name,
      witnessHex: ARGENT_HOLD_WITNESS,
      engineAccepted: false,
      broadcast: false,
      reason: 'This is the hold dispatch tag. It is not an engine accept of a new entry. This call does not broadcast it.',
    };
  }
  if (name === 'ping') {
    return {
      ok: true,
      entry: name,
      witnessHex: PING_WITNESS,
      engineAccepted: false,
      broadcast: false,
      reason: 'This is the tested ping tag. A separate engine check accepts it. This call does not broadcast it.',
    };
  }
  return refused(name);
}

/** The tested ping tag. This body does not carry a node url or a signature. */
export const PING_WITNESS = '0481876f37';

/** One input of 1000 becomes outputs of 400 and 600. No node url and no second input. */
export function fanoutEngineBody(source, covenantId) {
  const body = {
    source: String(source || ''),
    entry: 'fanout',
    constructor_args: [
      { kind: 'int', value: 4, data: 4 },
      { kind: 'int', value: 4, data: 4 },
      { kind: 'int', value: 1000, data: 1000 },
    ],
  };
  const id = String(covenantId || '').trim().toLowerCase();
  if (/^[0-9a-f]{64}$/.test(id) && id !== '07'.repeat(32)) body.covenant_id = id;
  return body;
}

/** Keep or lower on the 710-byte amount program. No node url and no invented witness. */
export function amountEngineBody(source, entry, covenantId) {
  const body = {
    source: String(source || ''),
    entry: String(entry || '').trim(),
    constructor_args: [
      { kind: 'int', value: 4, data: 4 },
      { kind: 'int', value: 4, data: 4 },
      { kind: 'int', value: 1000, data: 1000 },
    ],
  };
  const id = String(covenantId || '').trim().toLowerCase();
  if (/^[0-9a-f]{64}$/.test(id) && id !== '07'.repeat(32)) body.covenant_id = id;
  return body;
}

export function pingEngineBody(source, covenantId) {
  const body = {
    source: String(source || ''),
    entry: 'ping',
    constructor_args: [],
    witness_hex: PING_WITNESS,
    tx_version: 1,
    input_amount: 1000,
    lock_time: 0,
  };
  const id = String(covenantId || '').trim().toLowerCase();
  if (/^[0-9a-f]{64}$/.test(id) && id !== '07'.repeat(32)) body.covenant_id = id;
  return body;
}

/** Read one engine answer. A missing answer is not an accept. */
export function pingEngineReading(data) {
  const accepted = !!(data && data.engineAccepted === true);
  return {
    engineAccepted: accepted,
    submitted: !!(data && data.submitted === true),
    broadcast: !!(data && data.broadcast === true),
    indexed: !!(data && data.indexed === true),
    witnessHex: data && typeof data.witnessHex === 'string' ? data.witnessHex : '',
    covenantId: data && /^[0-9a-f]{64}$/.test(String(data.covenantId || '')) ? String(data.covenantId).toLowerCase() : '',
    simulationCovenantId: !(data && /^[0-9a-f]{64}$/.test(String(data.covenantId || ''))) || String(data.covenantId).toLowerCase() === '07'.repeat(32),
    reason: accepted && data && /^[0-9a-f]{64}$/.test(String(data.covenantId || '')) && String(data.covenantId).toLowerCase() !== '07'.repeat(32)
      ? 'The local engine accepted this witness for this covenant id. This page does not submit.'
      : accepted
        ? 'The local engine accepted the ping witness. This page does not submit.'
        : 'The engine did not accept this entry. This page does not invent a witness and does not submit.',
  };
}

export function agentUnsigned(entry) {
  const name = String(entry || '').trim();
  const closed = {
    ok: false,
    signed: false,
    broadcast: false,
    submitted: false,
    holdsKey: false,
    fundable: false,
  };
  if (name !== 'keep' && name !== 'lower') {
    return {
      ...closed,
      entry: name,
      reason: 'No engine accept for this entry. This page does not build an unsigned transaction.',
    };
  }
  const tx = unsignedAmountTx(name === 'keep' ? 1000 : 900);
  if (!tx.ok) return { ...closed, entry: name, reason: tx.reason };
  return {
    ok: true,
    entry: name,
    signed: false,
    broadcast: false,
    submitted: false,
    holdsKey: false,
    fundable: false,
    indexed: false,
    version: tx.version,
    lockTime: tx.lockTime,
    covenantId: tx.covenantId,
    feeSompi: tx.input.valueSompi - tx.output.valueSompi,
    stateAmount: tx.output.stateAmount,
    sighashHex: tx.sighashHex,
    witnessHex: tx.witnessHex,
    input: tx.input,
    output: {
      valueSompi: tx.output.valueSompi,
      stateAmount: tx.output.stateAmount,
      lockingScriptHex: tx.output.scriptHex,
      covenant: {
        covenantId: tx.covenantId,
        authorizingInput: tx.output.authorizingInput,
        stateAmount: tx.output.stateAmount,
      },
    },
    reason: 'Unsigned covenant output. The locking script commits to the next redeem. The covenant id and the state amount sit on that output. signed is false. This page does not submit it.',
  };
}

export function agentSign(entry = 'keep') {
  return agentUnsigned(entry);
}

export function agentPost(body) {
  const decision = decideTestnetPost(body);
  return { ...decision, holdsKey: false };
}

export function agentStudio(entry = 'keep') {
  return preparePageButton({ entry, covenantId: LOCAL_COVENANT_ID, index: {} });
}

/**
 * Whether a submit could become an index row.
 * The simulation id is refused. A transaction id equal to the covenant id is refused.
 * This function does not write a row and does not call covenant-submit.
 */
export function indexDecision({ txId = '', covenantId = '' } = {}) {
  const tx = String(txId || '').trim().toLowerCase();
  const id = String(covenantId || '').trim().toLowerCase();
  const closed = { allowed: false, written: false, submitted: false, posted: false };
  if (tx === '') {
    return {
      ...closed,
      reason: 'No transaction id has been returned. This page does not write an index row.',
    };
  }
  if (id === '' || id === '07'.repeat(32)) {
    return {
      ...closed,
      reason: 'The simulation id is not an index record. This page does not write a row.',
    };
  }
  if (!/^[0-9a-f]{64}$/.test(id) || !/^[0-9a-f]{64}$/.test(tx)) {
    return {
      ...closed,
      reason: 'The transaction id and the covenant id must each be 32 bytes. This page does not write a row.',
    };
  }
  if (tx === id) {
    return {
      ...closed,
      reason: 'The transaction id is not a covenant id. This page does not write a row.',
    };
  }
  return {
    allowed: true,
    written: false,
    submitted: false,
    posted: false,
    reason: 'This pair could be indexed after a submit returns this transaction id. This page does not write the row. The Studio button stays off.',
  };
}

const LAUNCH_OUTPOINT = /^[0-9a-f]{64}$/;
const LAUNCH_SIMULATION = '04'.repeat(32);
const RECORD_FIELDS = ['transactionId', 'index', 'amount', 'lockingScript', 'blockDaaScore', 'isCoinbase'];

function recordFieldNames(record, recordSeen) {
  if (!recordSeen || !Array.isArray(record.fields)) return [];
  const present = new Set(record.fields.filter((name) => typeof name === 'string'));
  return RECORD_FIELDS.filter((name) => present.has(name));
}

/**
 * The three closed launch steps. A typed transaction id is not a submit.
 * This function does not write an index row and does not enable Studio.
 */
export function launchSteps({
  coin = null,
  signatureMatches = false,
  signedOutpoint = '',
  submitReturned = false,
  submitTxId = '',
  record = null,
} = {}) {
  const outpoint = String(coin && coin.outpointHex || '').trim().toLowerCase();
  const address = String(coin && coin.address || '').trim();
  const coinLocked = !!(
    coin
    && coin.ok === true
    && coin.scriptMatches === true
    && LAUNCH_OUTPOINT.test(outpoint)
    && outpoint !== LAUNCH_SIMULATION
  );
  const signed = String(signedOutpoint || '').trim().toLowerCase();
  const ownerSigned = coinLocked && signatureMatches === true && signed === outpoint;
  const tx = String(submitTxId || '').trim().toLowerCase();
  const submitHasTx = submitReturned === true
    && LAUNCH_OUTPOINT.test(tx)
    && tx !== '07'.repeat(32);
  const addressEmpty = !!(coin && coin.empty === true && address);
  const recordSeen = !!(record && record.seen === true) && !addressEmpty;
  const covenantField = addressEmpty ? null : (recordSeen ? record.covenantField === true : null);
  const fields = addressEmpty ? [] : recordFieldNames(record, recordSeen);
  let reason = 'A launch still needs a coin locked to the covenant, an owner signature over that coin, and one submit that returns a transaction id. The Studio button stays off. This page does not write an index row.';
  if (coinLocked && ownerSigned && submitHasTx) {
    reason = 'A submit returned a transaction id for the signed coin. The Studio button stays off. This page does not write an index row.';
  } else if (coinLocked && ownerSigned) {
    reason = 'The owner signature matches the coin locked to this covenant. No submit has returned a transaction id. The Studio button stays off. This page does not write an index row.';
  } else if (coinLocked) {
    reason = 'A coin is locked to this covenant. An owner signature over that coin is still required, and no submit has returned a transaction id. The Studio button stays off. This page does not write an index row.';
  } else if (addressEmpty) {
    reason = 'This address has no coin. There is no address record and no covenant field. The coin step stays closed. This page does not fund this address, does not invent a covenant field, and does not write an index row.';
  } else if (coin && coin.mismatch === true && covenantField === false) {
    const listed = fields.length > 0 ? ` The record fields are ${fields.join(', ')}.` : '';
    reason = `This coin exists and its locking script is not this covenant. The address record has no covenant field.${listed} The coin step stays closed. This page does not invent a covenant field, does not use that coin, and does not write an index row.`;
  } else if (coin && coin.mismatch === true) {
    reason = 'This coin exists and its locking script is not this covenant. The coin step stays closed. This page does not use that coin and does not write an index row.';
  }
  return {
    coinLocked,
    ownerSigned,
    submitReturned: submitHasTx,
    address,
    covenantField,
    fields,
    studioEnabled: false,
    indexed: false,
    written: false,
    fundable: false,
    submitted: false,
    broadcast: false,
    reason,
  };
}

/** Body for POST /covenant/post. The transaction id field is not a parameter. */
export function covenantPostBody({ entry = '', scriptHex = '', witnessHex = '', sighashHex = '' } = {}) {
  return {
    entry: String(entry || '').trim(),
    script_hex: scriptHex || '00',
    signature: '',
    witness_hex: witnessHex || '',
    sighash_hex: sighashHex || '',
  };
}

/**
 * The Studio button for the id on the page.
 * The local simulation id is never indexed. A missing index row leaves the
 * button off. This function does not write a row and does not submit.
 */
/**
 * The unsigned keep spend a Studio button would build.
 * The button stays off. This function does not submit and does not write an index row.
 */
export function studioSpendPreview() {
  const keep = unsignedAmountTx(1000);
  const lower = unsignedAmountTx(900);
  return {
    entry: 'keep',
    lowerEntry: 'lower',
    buttonEnabled: false,
    indexed: false,
    signed: false,
    broadcast: false,
    fundable: false,
    submitted: false,
    version: keep.ok ? keep.version : 0,
    inputSompi: keep.ok ? keep.input.valueSompi : 0,
    outputState: keep.ok ? keep.output.stateAmount : 0,
    lowerOutputState: lower.ok ? lower.output.stateAmount : 0,
    redeemBytes: keep.ok ? keep.redeemBytes : 0,
    witnessHex: keep.ok ? keep.witnessHex : '',
    sighashHex: keep.ok ? keep.sighashHex : '',
    lowerWitnessHex: lower.ok ? lower.witnessHex : '',
    lowerSighashHex: lower.ok ? lower.sighashHex : '',
    reason: 'These are the unsigned keep and lower spends the Studio button would build. The button stays off. This page does not submit these spends.',
  };
}

/** Script-free preview. Keep and lower stay off because the id is not indexed. */
function hexText(value) {
  const text = String(value || '');
  return /^[0-9a-f]+$/.test(text) ? text : '';
}

function plainText(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function studioPagePreview() {
  const design = designFor({ title: 'Amount', entries: ['keep', 'lower'], bytes: 710 });
  const base = pageHtml(design, { covenantId: '07'.repeat(32), index: {} });
  const spend = studioSpendPreview();
  const simulationId = '07'.repeat(32);
  const steps = launchSteps({
    coin: {
      ok: false,
      empty: true,
      scriptMatches: false,
      outpointHex: '',
      address: 'preview',
    },
  });
  const flags = `coinLocked ${steps.coinLocked}. ownerSigned ${steps.ownerSigned}. submitReturned ${steps.submitReturned}.`;
  const note = `<p>Version 0. Covenant id ${simulationId}.</p><p>Keep witness ${hexText(spend.witnessHex)}. Keep sighash ${hexText(spend.sighashHex)}.</p><p>Lower witness ${hexText(spend.lowerWitnessHex)}. Lower sighash ${hexText(spend.lowerSighashHex)}.</p><p>The keep sighash and the lower sighash are not an owner signature over a coin.</p><p>These spends are unsigned. This id is not an index record. The buttons stay off.</p><p>${plainText(steps.reason)}</p><p>The field list is empty.</p><p>${plainText(flags)}</p>`;
  const html = base.replace('</body>', `${note}</body>`);
  return {
    scriptFree: !/<script|javascript:|onerror=/i.test(html),
    keepEnabled: false,
    lowerEnabled: false,
    submitted: false,
    broadcast: false,
    fields: steps.fields,
    coinLocked: steps.coinLocked,
    ownerSigned: steps.ownerSigned,
    submitReturned: steps.submitReturned,
    html,
    reason: 'This preview has keep and lower. Both buttons are off. The covenant id is the local simulation id and is not an index record. This page does not send KAS.',
  };
}

/** Wallet request for the keep preview. The Studio button stays off. */
export function keepSpendSignRequest() {
  const preview = studioSpendPreview();
  const request = amountSignJson(1000);
  if (!request.ok || request.sighashHex !== preview.sighashHex) {
    return {
      ok: false,
      buttonEnabled: false,
      submitted: false,
      broadcast: false,
      reason: 'The wallet digest does not match the keep spend. This page does not submit.',
    };
  }
  return {
    ok: true,
    buttonEnabled: false,
    submitted: false,
    broadcast: false,
    fundable: false,
    signed: false,
    sighashHex: request.sighashHex,
    witnessHex: request.witnessHex,
    txJsonString: request.txJsonString,
    reason: 'The wallet can sign the keep spend. The Studio button stays off. This page does not hold a key and does not submit.',
  };
}

/** Wallet request for the lower preview. The Studio button stays off. */
export function lowerSpendSignRequest() {
  const preview = studioSpendPreview();
  const request = amountSignJson(900);
  if (!request.ok || request.sighashHex !== preview.lowerSighashHex) {
    return {
      ok: false,
      buttonEnabled: false,
      submitted: false,
      broadcast: false,
      reason: 'The wallet digest does not match the lower spend. This page does not submit.',
    };
  }
  return {
    ok: true,
    buttonEnabled: false,
    submitted: false,
    broadcast: false,
    fundable: false,
    signed: false,
    sighashHex: request.sighashHex,
    witnessHex: request.witnessHex,
    txJsonString: request.txJsonString,
    reason: 'The wallet can sign the lower spend. The Studio button stays off. This page does not hold a key and does not submit.',
  };
}

/** A matching sighash is not an owner signature until a coin is locked. */
export function sighashMatchNote({ signatureMatches = false, coinLocked = false } = {}) {
  if (signatureMatches !== true) {
    return { shown: false, ownerSigned: false, submitted: false, reason: '' };
  }
  if (coinLocked === true) {
    return {
      shown: true,
      ownerSigned: false,
      submitted: false,
      reason: 'The sighash matched this coin. A submit has not returned a transaction id. This page does not submit.',
    };
  }
  return {
    shown: true,
    ownerSigned: false,
    submitted: false,
    reason: 'The sighash matched. ownerSigned stays false because no coin is locked to the covenant. This page does not submit.',
  };
}

/** The Launch box. A matched sighash does not become an owner signature. */
export function launchReadout(launch, matchNote) {
  const matched = !!(matchNote && matchNote.shown === true);
  const coinLocked = !!(launch && launch.coinLocked === true);
  return {
    ...(launch || {}),
    sighashMatched: matched,
    ownerSigned: !!(launch && launch.ownerSigned === true),
    reason: matched && !coinLocked && matchNote.reason ? matchNote.reason : (launch && launch.reason) || '',
  };
}

/** Signature checks do not travel with a node url. */
export function covenantExecAttachment({ pubkeyHex, signatureHex, outpointHex, nodeUrl } = {}) {
  const attached = ownerSpendAttachment({ pubkeyHex, signatureHex, outpointHex });
  if (!attached.ok) return { ok: false, send: {}, nodeUrlSent: false };
  const send = { ...attached.send };
  const hasSignature = typeof send.signature_hex === 'string' && send.signature_hex.length > 0;
  if (!hasSignature) {
    const picked = ownerNodeUrl(nodeUrl);
    if (picked.ok && picked.send) send.node_url = picked.nodeUrl;
  }
  return {
    ok: true,
    send,
    nodeUrlSent: typeof send.node_url === 'string' && send.node_url.length > 0,
  };
}

/** A pasted wallet answer. A non-signature does not fill the owner fields. */
export function walletAnswerOutcome(value) {
  const text = String(value || '').trim();
  if (!text) {
    return { ok: false, filled: false, ownerSigned: false, submitted: false, holdsKey: false, reason: '' };
  }
  const fields = walletOwnerFields(text);
  if (!fields.ok) {
    return {
      ok: false,
      filled: false,
      ownerSigned: false,
      submitted: false,
      holdsKey: false,
      reason: 'The wallet answer is not a signature. This page does not hold a key and does not submit.',
    };
  }
  return {
    ok: true,
    filled: true,
    ownerSigned: false,
    submitted: false,
    holdsKey: false,
    pubkeyHex: fields.pubkeyHex,
    signatureHex: fields.signatureHex,
    reason: 'The wallet answer has a signature. The node url is cleared. ownerSigned stays false until a coin is locked to the covenant and the signature matches that coin. This page does not submit.',
  };
}

/** No connected wallet. The note does not carry a signature. */
export function namedSpendMiss(error) {
  const message = String((error && error.message) || '');
  const noWallet = message === '' || /no wallet connected/i.test(message);
  return {
    ownerSigned: false,
    holdsKey: false,
    submitted: false,
    copied: false,
    reason: noWallet
      ? 'No wallet is connected. This page does not hold a key and does not submit.'
      : `${message} The Studio button stays off. This page does not hold a key and does not submit.`,
  };
}

/** A keep or lower wallet answer stays off the covenant check. */
export function spendSignOutcome({ kind, signed } = {}) {
  const fields = walletOwnerFields(signed);
  const label = kind === 'lower' ? 'lower' : 'keep';
  return {
    kind: label,
    posted: false,
    submitted: false,
    buttonEnabled: false,
    hasSignature: fields.ok === true,
    reason: fields.ok
      ? `The wallet returned a ${label} signature. It stays off the covenant check. The Studio button stays off. This page does not submit.`
      : `The wallet answered without a ${label} signature. The Studio button stays off. This page does not submit.`,
  };
}

const ENTRY_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function entryLabel(entry) {
  const name = String(entry || '').trim().slice(0, 40);
  return ENTRY_NAME.test(name) ? name : 'this entry';
}

/**
 * Entry names from one silverc portable artifact.
 * A missing or multi-contract document is not a list. This function does not invent names.
 */
export function entryNamesFromAbi(abi) {
  const contracts = abi && typeof abi === 'object' ? abi.contracts : null;
  if (!contracts || typeof contracts !== 'object' || Array.isArray(contracts)) {
    return { ok: false, contract: '', entries: [], reason: 'The compiler did not return one contract. This page does not invent an entry.' };
  }
  const names = Object.keys(contracts);
  if (names.length !== 1) {
    return { ok: false, contract: '', entries: [], reason: 'The compiler did not return one contract. This page does not invent an entry.' };
  }
  const entries = contracts[names[0]] && contracts[names[0]].entries;
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
    return { ok: false, contract: names[0], entries: [], reason: 'The compiler did not return entries. This page does not invent one.' };
  }
  const list = Object.keys(entries).filter((name) => ENTRY_NAME.test(name)).sort();
  return {
    ok: true,
    contract: names[0],
    entries: list,
    reason: list.length > 0
      ? `The compiled contract names ${list.join(', ')}.`
      : 'The compiled contract names no entries. This page does not invent one.',
  };
}

function compiledList(value) {
  if (!Array.isArray(value)) return null;
  return value.filter((name) => ENTRY_NAME.test(String(name || ''))).map((name) => String(name));
}

export function studioButtonState({ entry = 'move', covenantId = '', found = false, compiledEntries = null } = {}) {
  const id = String(covenantId || '').trim().toLowerCase();
  const label = entryLabel(entry);
  const listed = compiledList(compiledEntries);
  const closed = { enabled: false, publishes: false, broadcast: false, submitted: false, indexed: false };
  const withCompile = (row) => ({
    ...row,
    compiled: listed !== null,
    compiledEntries: listed || [],
    entryInContract: listed !== null && listed.includes(label),
  });
  if (listed && !listed.includes(label)) {
    const names = listed.length > 0 ? listed.join(', ') : 'none';
    return withCompile({
      ...closed,
      witnessHex: '',
      reason: `The compiled contract has no entry named ${label}. It names ${names}. This page does not invent a witness and does not submit.`,
    });
  }
  if (id === '' || id === '07'.repeat(32)) {
    return withCompile({
      ...closed,
      reason: 'The local simulation id is not an index record. This button stays off. This page does not submit.',
    });
  }
  if (!/^[0-9a-f]{64}$/.test(id)) {
    return withCompile({
      ...closed,
      reason: 'The covenant id must be 32 bytes. This button stays off. This page does not submit.',
    });
  }
  if (found !== true) {
    return withCompile({
      ...closed,
      reason: 'This id is not in the Covex index. This button stays off. This page does not submit.',
    });
  }
  const prepared = preparePageButton({
    entry,
    covenantId: id,
    index: { [id]: { covenantId: id, txId: id } },
  });
  return withCompile({
    enabled: prepared.enabled === true,
    publishes: false,
    broadcast: false,
    submitted: false,
    indexed: true,
    witnessHex: prepared.enabled === true ? prepared.witnessHex || '' : '',
    reason: prepared.enabled === true
      ? 'This id is indexed. This button builds an unsigned transaction. It does not send KAS. This page does not submit.'
      : prepared.reason,
  });
}

const COVENANT_ID_HEX = /^[0-9a-f]{64}$/;

/**
 * A caller-typed covenant id for the version-1 sighash.
 * Empty does not send covenant_id, so the route keeps the local simulation id.
 * This function does not submit and does not call covenant-submit.
 */
export function namedCovenantId(raw) {
  const text = String(raw ?? '').trim().toLowerCase();
  if (text === '') {
    return {
      ok: true,
      covenantId: '',
      send: false,
      reason: 'The field is empty. The route uses the local simulation id. This page does not submit.',
    };
  }
  if (!COVENANT_ID_HEX.test(text)) {
    return {
      ok: false,
      covenantId: '',
      send: false,
      reason: 'The covenant id must be 32 bytes. This page does not submit.',
    };
  }
  return {
    ok: true,
    covenantId: text,
    send: true,
    reason: 'This id is on the sighash request. There is no submit control. This page does not submit.',
  };
}

const OWNER_KEY_HEX = /^[0-9a-f]{64}$/;
const OWNER_SIG_HEX = /^[0-9a-f]{128}$/;
const SIMULATION_OUTPOINT = '04'.repeat(32);

function cleanHex(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

function ownerRefusal(reason) {
  return {
    ok: false,
    send: {},
    simulationOutpoint: true,
    nodeUrlSent: false,
    reason,
  };
}

/**
 * Fields the owner may attach to the sighash check.
 * The returned send object never includes a node url.
 * This function does not submit and does not call covenant-submit.
 */
export function ownerSpendAttachment({ pubkeyHex, signatureHex, outpointHex } = {}) {
  const pubkey = cleanHex(pubkeyHex);
  const signature = cleanHex(signatureHex);
  const outpoint = cleanHex(outpointHex);
  const send = {};
  if (pubkey !== '' || signature !== '') {
    if (!OWNER_KEY_HEX.test(pubkey) || !OWNER_SIG_HEX.test(signature)) {
      return ownerRefusal('The owner key must be 32 bytes and the signature must be 64 bytes. This page does not submit.');
    }
    send.pubkey_hex = pubkey;
    send.signature_hex = signature;
  }
  if (outpoint !== '') {
    if (!OWNER_KEY_HEX.test(outpoint)) {
      return ownerRefusal('The outpoint must be 32 bytes. This page does not submit.');
    }
    send.outpoint_hex = outpoint;
  }
  const simulationOutpoint = outpoint === '' || outpoint === SIMULATION_OUTPOINT;
  return {
    ok: true,
    send,
    simulationOutpoint,
    nodeUrlSent: false,
    reason: simulationOutpoint
      ? 'The signature is checked against the sighash on this page. The outpoint is the local simulation id. This page does not send a node url and does not submit.'
      : 'The sighash is recomputed for this outpoint. This page does not send a node url. The route does not submit.',
  };
}

function walletFieldsFail() {
  return { ok: false, pubkeyHex: '', signatureHex: '' };
}

function walletObject(signed) {
  if (typeof signed === 'string') {
    const text = signed.trim();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }
  return signed && typeof signed === 'object' ? signed : null;
}

function fieldsFromPair(pubkeyHex, signatureHex) {
  const attached = ownerSpendAttachment({ pubkeyHex, signatureHex, outpointHex: '' });
  if (!attached.ok || !attached.send.pubkey_hex) return walletFieldsFail();
  return {
    ok: true,
    pubkeyHex: attached.send.pubkey_hex,
    signatureHex: attached.send.signature_hex,
  };
}

function fieldsFromObject(obj) {
  if (!obj || typeof obj !== 'object') return walletFieldsFail();
  if (obj.xonlyHex && Array.isArray(obj.signatures)) {
    const row = obj.signatures.find((item) => item && item.index === 0) || obj.signatures[0];
    if (row && row.signatureHex) return fieldsFromPair(obj.xonlyHex, row.signatureHex);
  }
  const inputs = obj.inputs || (obj.transaction && obj.transaction.inputs);
  const partial = inputs && inputs[0] && (inputs[0].partialSigs || inputs[0].partial_sigs);
  if (!partial || typeof partial !== 'object' || Array.isArray(partial)) return walletFieldsFail();
  const entries = Object.entries(partial);
  if (entries.length !== 1) return walletFieldsFail();
  return fieldsFromPair(entries[0][0], entries[0][1]);
}

/**
 * Pull one owner key and signature out of a wallet answer.
 * Accepts partial signatures or the signer's { signedJson, signatures, xonlyHex } shape.
 * This function does not hold a key, send a node url, or call covenant-submit.
 */
export function walletOwnerFields(signed) {
  const obj = walletObject(signed);
  if (!obj) return walletFieldsFail();
  const direct = fieldsFromObject(obj);
  if (direct.ok) return direct;
  if (typeof obj.signedJson === 'string') return fieldsFromObject(walletObject(obj.signedJson));
  return walletFieldsFail();
}

function stateBytesOf(entry, row) {
  const raw = ['covenantState', 'state'].map((name) => (
    Object.prototype.hasOwnProperty.call(entry, name) ? entry[name]
      : Object.prototype.hasOwnProperty.call(row, name) ? row[name]
        : undefined
  )).find((value) => value !== undefined);
  const text = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return /^[0-9a-f]+$/.test(text) && text.length >= 2 && text.length % 2 === 0 ? text : '';
}

/**
 * What one address record from the node actually carries.
 * Covenant id, state, and binding are reported only when the record has them.
 * This function does not add those fields and does not submit.
 */
export function addressRecordFromUtxo(row) {
  if (!row || typeof row !== 'object') {
    return {
      ok: false,
      covenantField: false,
      fields: [],
      reason: 'This address has no coin, so there is no address record. This page does not invent a covenant field and does not submit.',
    };
  }
  const entry = row.utxoEntry && typeof row.utxoEntry === 'object' ? row.utxoEntry : {};
  const fields = [];
  if (row.outpoint && row.outpoint.transactionId) fields.push('transactionId');
  if (row.outpoint && Object.prototype.hasOwnProperty.call(row.outpoint, 'index')) fields.push('index');
  if (Object.prototype.hasOwnProperty.call(entry, 'amount')) fields.push('amount');
  if (entry.scriptPublicKey) fields.push('lockingScript');
  if (Object.prototype.hasOwnProperty.call(entry, 'blockDaaScore')) fields.push('blockDaaScore');
  if (Object.prototype.hasOwnProperty.call(entry, 'isCoinbase')) fields.push('isCoinbase');
  const names = ['covenant', 'covenantId', 'covenantState', 'state', 'binding', 'authorizingInput'];
  const covenantField = names.some((name) => (
    Object.prototype.hasOwnProperty.call(entry, name) || Object.prototype.hasOwnProperty.call(row, name)
  ));
  const rawId = typeof entry.covenantId === 'string' ? entry.covenantId.trim() : '';
  const covenantId = /^[0-9a-fA-F]{64}$/.test(rawId) ? rawId.toLowerCase() : '';
  const rawInput = entry.authorizingInput;
  const authorizingInput = Number.isInteger(rawInput) && rawInput >= 0 && rawInput <= 65535 ? rawInput : null;
  if (covenantId) fields.push('covenantId');
  if (authorizingInput !== null) fields.push('authorizingInput');
  const stateBytes = stateBytesOf(entry, row);
  if (stateBytes) fields.push('stateBytes');
  const stateNote = stateBytes
    ? 'The node entry included the state bytes it returned.'
    : 'The node entry has no state bytes.';
  const record = {
    ok: true,
    covenantField,
    fields,
    reason: covenantId && authorizingInput !== null
      ? `The address record includes the covenant id and the authorizing input the node returned. ${stateNote} This page does not invent them and does not submit.`
      : covenantId
        ? `The address record includes the covenant id the node returned. ${stateNote} This page does not invent one and does not submit.`
        : covenantField
          ? `The address record includes a covenant field. ${stateNote} This page does not submit.`
          : `The address record has the amount, the locking script, the DAA score, and whether the coin is a coinbase. It has no covenant field. ${stateNote} This page does not invent one and does not submit.`,
  };
  if (covenantId) record.covenantId = covenantId;
  if (authorizingInput !== null) record.authorizingInput = authorizingInput;
  if (stateBytes) record.stateBytes = stateBytes;
  return record;
}

/**
 * The P2SH address of a compiled redeem.
 * A coin is read from this address only. This function does not invent one.
 */
export function covenantLock(redeemHex) {
  const clean = String(redeemHex || '').trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(clean) || clean.length === 0 || clean.length % 2 !== 0) {
    return {
      ok: false,
      address: '',
      lockScript: '',
      reason: 'The covenant redeem is not ready. This page does not invent a coin and does not submit.',
    };
  }
  const bytes = hexToBytes(clean);
  return {
    ok: true,
    address: p2shAddress(bytes),
    lockScript: p2shScriptHex(bytes),
    reason: 'This is the covenant address. A coin is used only when its locking script matches. This page does not submit.',
  };
}

/**
 * Pick one coin that exists at outpoint index 0.
 * The engine sighash uses index 0. A coin at another index is not used.
 * This function does not invent a coin, hold a key, or call covenant-submit.
 */
export function selectLiveOutpoint(rows, lockScriptHex) {
  const coins = (Array.isArray(rows) ? rows : []).filter((row) => {
    const txid = String(row && row.txid || '').trim().toLowerCase();
    return /^[0-9a-f]{64}$/.test(txid) && txid !== '04'.repeat(32) && Number.isInteger(row.index) && row.index >= 0;
  });
  if (coins.length === 0) {
    return {
      ok: false,
      outpointHex: '',
      index: null,
      scriptMatches: false,
      reason: 'This address has no coin to read. This page does not invent one and does not submit.',
    };
  }
  const coin = coins.find((row) => row.index === 0);
  if (!coin) {
    return {
      ok: false,
      outpointHex: '',
      index: null,
      scriptMatches: false,
      reason: 'No coin sits at index 0. This page does not invent one and does not submit.',
    };
  }
  const script = String(coin.scriptHex || '').trim().toLowerCase();
  const lock = String(lockScriptHex || '').trim().toLowerCase();
  const scriptMatches = lock !== '' && script === lock;
  const rawAmount = String(coin.amountSompi ?? '').trim();
  return {
    ok: true,
    outpointHex: String(coin.txid).trim().toLowerCase(),
    index: 0,
    amountSompi: /^[0-9]+$/.test(rawAmount) ? rawAmount : '',
    scriptMatches,
    reason: scriptMatches
      ? 'This coin exists at index 0 and the locking script matches. The node url stays empty. This page does not submit.'
      : 'This coin exists at index 0. Its locking script is not this covenant. The node url stays empty. This page does not submit.',
  };
}

/**
 * An optional node url. Empty is not sent. Only ws:// and wss:// are sent.
 * This function does not submit and does not call covenant-submit.
 */
/** Amounts for a signature over one locked coin. A small preview stays at 1000. */
export function ownerCoinAmounts(amountSompi) {
  const text = String(amountSompi ?? '').trim();
  if (!/^[0-9]+$/.test(text)) return { ok: false, inputAmount: 1000, outputAmount: 1000 };
  const amount = Number(text);
  const fee = 1_000_000;
  if (!Number.isSafeInteger(amount) || amount <= fee) return { ok: false, inputAmount: 1000, outputAmount: 1000 };
  return { ok: true, inputAmount: amount, outputAmount: amount - fee };
}

export function ownerNodeUrl(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') {
    return {
      ok: true,
      send: false,
      nodeUrl: '',
      reason: 'The node url is empty. This page does not submit.',
    };
  }
  if (!(text.startsWith('ws://') || text.startsWith('wss://'))) {
    return {
      ok: false,
      send: false,
      nodeUrl: '',
      reason: 'The node url must start with ws:// or wss://. This page does not submit.',
    };
  }
  return {
    ok: true,
    send: true,
    nodeUrl: text,
    reason: 'A submit needs version 1, a matching signature, an outpoint other than the simulation id, and a covenant id other than 07 repeated 32 times.',
  };
}

export function agentLanguages() {
  const kcc = kcc20Status();
  return {
    ok: true,
    argentcInstalled: false,
    argentCommit: ARGENTC_COMMIT,
    fixtures: [
      { name: 'counter', bytes: 189, compiles: true },
      { name: 'account', bytes: 34, compiles: true },
      { name: 'target', bytes: 36, compiles: true },
    ],
    batch: {
      ok: false,
      compiles: false,
      reason: 'The Batch contract in the same file is not compiled on this page.',
    },
    arbitraryAg: {
      ok: false,
      compiles: false,
      reason: 'This page does not run argentc on other .ag files.',
    },
    hold: {
      engineAccepted: false,
      witnessHex: ARGENT_HOLD_WITNESS,
      reason: 'This is the hold dispatch tag. It is not an engine accept.',
    },
    kcc20: {
      reference: KCC20_REFERENCE,
      compiles: false,
      byteCompiles: true,
      intCompiles: false,
      bytesCompiles: false,
      offersTokenButton: false,
      errors: [KCC20_COMPILER_ERROR, KCC20_BYTES_ERROR],
      reason: kcc.sentence,
    },
    broadcast: false,
    fundable: false,
  };
}

export function agentScale() {
  return {
    ok: true,
    gameBuilt: false,
    paddedScriptPosted: false,
    machineFunded: false,
    refundDeleted: false,
    broadcast: false,
    chess: {
      sourceAccepted: true,
      moveEntry: 'move',
      engineAccepted: true,
      witnessHex: '',
      witnessSha256: 'e3a18412527327d9ac2f117d9e3751ed9f8b1d82c3b241c1763cb750eefc5871',
      timeoutCompiles: true,
      timeoutBytes: 82,
      reason: 'ChessMatch.sil compiles whiteTimeout, blackTimeout, resign, and draw. The local engine accepted one legal ply built by signatureScript and moveWitness. That witness sha256 is e3a18412527327d9ac2f117d9e3751ed9f8b1d82c3b241c1763cb750eefc5871. The live coin was not moved. Timeout, resign, and draw have no tested witness. This page does not hold a key.',
      machine: {
        codeBytes: CHESS_RAIL.codeBytes,
        elementLimit: CHESS_RAIL.pushLimit,
        posted: false,
        funded: false,
        reason: 'The 1024-byte machine is a size note. It is not a posted covenant. Its refund is not deleted. This page does not fund it.',
      },
    },
    pool: {
      pairIdentifiesLocks: true,
      pairRoutesLeague: false,
      routesPool: false,
      gateIdentifiesContract: false,
      reason: 'Pair and the input count do not route a pool. Pair names two locking scripts and does not route a league. The input count does not identify which contract sits on input 0. Those entries stay refused.',
    },
    amountProgram: {
      bytes: 710,
      entries: 1,
      staysOneEntry: true,
      split: false,
      workers: 0,
      reason: 'The 710-byte program stays one entry. This page does not split it and does not broadcast it.',
    },
  };
}

export function agentCall({ step, entry, toAmount } = {}) {
  if (step === 'compile') {
    return {
      step,
      ok: true,
      endpoint: apiUrl('/compile'),
      execVerified: false,
      fundable: false,
      broadcast: false,
      holdsKey: false,
      reason: `POST ${apiUrl('/compile')}. Success means the pinned compiler returned bytes. Verification is unchecked. This call does not fund and does not broadcast.`,
    };
  }
  if (step === 'witness') return { step, holdsKey: false, ...agentWitness(entry) };
  if (step === 'sign') return { step, ...agentSign(entry || (toAmount === 900 ? 'lower' : 'keep')) };
  if (step === 'post') return { step, ...agentPost() };
  if (step === 'studio') return { step, holdsKey: false, ...agentStudio(entry || 'keep') };
  if (step === 'languages') return { step, ...agentLanguages() };
  if (step === 'scale') return { step, ...agentScale() };
  return {
    step: String(step || ''),
    ok: false,
    broadcast: false,
    holdsKey: false,
    reason: 'Unknown step. Use compile, witness, sign, post, studio, languages, or scale.',
  };
}
