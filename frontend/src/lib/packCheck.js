// Pack the number 5 into 2 bytes. The witness is the compiler tag.
// This module does not fund or broadcast. A compile is not engine verification.

const SIMULATION_ID = '07'.repeat(32);
const WRONG_TAG = '00000000';

export const PACK_SOURCE = `pragma silverscript ^0.1.0;

contract Pack() {
    entry spend() {
        require(OpNum2Bin(5, 2).length == 2);
    }
}
`;

function covenantIdOf(raw) {
  const id = String(raw || '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(id) && id !== SIMULATION_ID ? id : '';
}

function responseId(row) {
  const id = row && typeof row.covenantId === 'string' ? row.covenantId.trim().toLowerCase() : '';
  return /^[0-9a-f]{64}$/.test(id) ? id : '';
}

export function packDispatchTag(compileRow) {
  const tag = compileRow?.abi?.contracts?.Pack?.entries?.spend?.dispatch_tag;
  const text = String(tag || '').trim().toLowerCase();
  return /^[0-9a-f]{8}$/.test(text) ? text : '';
}

function redeemBytes(data) {
  const hex = String((data && data.script_hex) || '').replace(/\s+/g, '');
  if (!(data && data.success === true) || data.exec_verified === true || hex.length === 0 || hex.length % 2 !== 0) return 0;
  return hex.length / 2;
}

/** One input. The witness is only the compiler tag. An absent tag is not a witness. */
export function packSpendBody(compileRow, covenantId, tag = packDispatchTag(compileRow)) {
  const text = String(tag || '').trim().toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(text)) return null;
  const body = {
    source: PACK_SOURCE,
    entry: 'spend',
    witness_hex: `04${text}`,
    constructor_args: [],
    tx_version: 0,
    input_amount: 1000,
    lock_time: 0,
  };
  const id = covenantIdOf(covenantId);
  if (id) body.covenant_id = id;
  return body;
}

export function packWrongTag() {
  return WRONG_TAG;
}

export function packReading(compileRow, matchRow, wrongRow, covenantId) {
  const bytes = redeemBytes(compileRow);
  const tag = packDispatchTag(compileRow);
  const posted = covenantIdOf(covenantId);
  const returned = responseId(matchRow);
  const indexed = posted !== '' && returned === posted && matchRow && matchRow.simulationCovenantId === false;
  const accepted = !!(matchRow && matchRow.engineAccepted === true);
  const wrongAccepted = !!(wrongRow && wrongRow.engineAccepted === true);
  let engineText = 'The pack engine was not checked.';
  if (matchRow) {
    const matchText = accepted
      ? 'The compiler tag was accepted. The number 5 packs into 2 bytes.'
      : `The compiler tag returned ${matchRow.reason || 'a refusal'}.`;
    const wrongText = !wrongRow
      ? 'A different tag was not checked.'
      : wrongAccepted
        ? 'A different tag was accepted.'
        : `A different tag returned ${wrongRow.reason || 'a refusal'}.`;
    const idText = indexed
      ? `The pack covenant id is ${returned}. This id is not the local simulation id.`
      : 'The pack covenant id on this call is the local simulation id.';
    engineText = `${matchText} ${wrongText} ${idText} The witness is 04 and then tag ${tag}.`;
  }
  const flagged = (key) => [matchRow, wrongRow].some((row) => row && row[key] === true);
  const sizeText = bytes > 0
    ? `Pack compiled to ${bytes} bytes.`
    : 'Pack did not return a redeem script.';
  return {
    packBytes: bytes,
    packTag: tag,
    packWitness: tag ? `04${tag}` : '',
    packAccepted: accepted,
    packWrongAccepted: wrongAccepted,
    packWrongVerify: !!(wrongRow && wrongRow.engineAccepted !== true),
    packCovenantId: returned,
    packSimulationCovenantId: !indexed,
    secondInputAdded: false,
    extraInputs: false,
    execVerified: false,
    fundable: false,
    broadcast: flagged('broadcast'),
    submitted: flagged('submitted'),
    reason: `${sizeText} ${engineText} Verification stays unchecked. This page does not fund this script and does not broadcast it.`,
  };
}
