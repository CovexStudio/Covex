// The other family programs. This module does not fund them, split the
// 710-byte program, or broadcast them.

import { CONSERVE_SOURCE, INPUT_BOUND_SOURCE, NAMED_SOURCE, OUTPUT_BOUND_SOURCE, SIBLING_SOURCE } from './covenantCatalog.js';
import { CONSERVE_ENTRY, INPUT_BOUND_ENTRY, NAMED_ENTRY, OUTPUT_BOUND_ENTRY } from './covenantFamily.js';

const AMOUNT_LOCK = '0000aa20be1d559d79f2df9040597055373c1ce8a70f0e2ad721d2985b36b60f732ce6db87';

function bytesOf(hex) {
  const value = String(hex).match(/../g).map((part) => Number.parseInt(part, 16));
  return { kind: 'bytes', value, data: value };
}

function intOf(value) {
  return { kind: 'int', value, data: value };
}

export function familyCompileBodies() {
  return {
    sibling: { source: SIBLING_SOURCE, constructor_args: [intOf(1)] },
    named: { source: NAMED_SOURCE, constructor_args: [bytesOf(AMOUNT_LOCK)] },
    outputBound: { source: OUTPUT_BOUND_SOURCE, constructor_args: [intOf(4)] },
    inputBound: { source: INPUT_BOUND_SOURCE, constructor_args: [intOf(4)] },
    conserve: { source: CONSERVE_SOURCE, constructor_args: [intOf(4), intOf(4)] },
  };
}

function scriptBytes(data) {
  const hex = String((data && data.script_hex) || '').replace(/\s+/g, '');
  if (!(data && data.success === true) || hex.length === 0 || hex.length % 2 !== 0) return 0;
  return hex.length / 2;
}

const SIMULATION_ID = '07'.repeat(32);

function covenantIdOf(raw) {
  const id = String(raw || '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(id) && id !== SIMULATION_ID ? id : '';
}

function responseId(row) {
  const id = row && typeof row.covenantId === 'string' ? row.covenantId.trim().toLowerCase() : '';
  return /^[0-9a-f]{64}$/.test(id) ? id : '';
}

/** One-input OutputBound spend. outputCount 1 uses the route's single output. */
export function outputBoundSpendBody(outputCount, covenantId) {
  const count = Number(outputCount);
  const body = {
    source: OUTPUT_BOUND_SOURCE,
    entry: 'bound',
    witness_hex: OUTPUT_BOUND_ENTRY.witness,
    constructor_args: [intOf(4)],
    tx_version: 0,
    input_amount: 1000,
    lock_time: 0,
  };
  const id = covenantIdOf(covenantId);
  if (id) body.covenant_id = id;
  if (count > 1) {
    body.outputs = Array.from({ length: count }, () => ({ amount: 1000 }));
  }
  return body;
}

function accepted(row) {
  return !!(row && row.engineAccepted === true);
}

/** Engine answers for one, four, and five outputs. This does not add an input. */
export function outputBoundEngineReading(one, four, five, covenantId) {
  const posted = covenantIdOf(covenantId);
  const returned = responseId(one);
  const indexed = posted !== '' && accepted(one) && returned === posted && one.simulationCovenantId === false;
  const fiveReason = five && typeof five.reason === 'string' ? five.reason : '';
  const bytes = one && Number.isInteger(one.redeemBytes) ? one.redeemBytes : 0;
  const submitted = [one, four, five].some((row) => row && row.submitted === true);
  const broadcast = [one, four, five].some((row) => row && row.broadcast === true);
  const execVerified = [one, four, five].some((row) => row && row.exec_verified === true);
  let boundReason = 'The output-bound engine did not answer. This page does not submit.';
  if (one || four || five) {
    const oneText = accepted(one) ? 'One output was accepted.' : 'One output was not accepted.';
    const fourText = accepted(four) ? 'Four outputs were accepted.' : 'Four outputs were not accepted.';
    const fiveText = !five
      ? 'Five outputs were not checked.'
      : accepted(five)
        ? 'Five outputs were accepted.'
        : `Five outputs returned ${fiveReason || 'a refusal'}.`;
    const idText = indexed
      ? `The covenant id is ${returned}. This id is not the local simulation id.`
      : 'The covenant id on an accept is the local simulation id.';
    boundReason = `${oneText} ${fourText} ${fiveText} ${idText} The witness is ${OUTPUT_BOUND_ENTRY.witness}. This page does not add a second covenant input. These calls do not submit or broadcast. The 710-byte program is not split.`;
  }
  return {
    boundWitness: OUTPUT_BOUND_ENTRY.witness,
    boundRedeemBytes: bytes,
    oneOutputAccepted: accepted(one),
    fourOutputsAccepted: accepted(four),
    fiveOutputsAccepted: accepted(five),
    fiveVerifyError: !!(five && five.engineAccepted !== true),
    fiveReason,
    covenantId: returned,
    simulationCovenantId: !indexed,
    secondInputAdded: false,
    extraInputs: false,
    execVerified,
    fundable: false,
    broadcast,
    submitted,
    splitAmountProgram: false,
    routesPool: false,
    reason: boundReason,
  };
}

/** One-input InputBound spend. extra asks the route to refuse another covenant input. */
export function inputBoundSpendBody(covenantId, extra = false) {
  const body = {
    source: INPUT_BOUND_SOURCE,
    entry: 'limit',
    witness_hex: INPUT_BOUND_ENTRY.witness,
    constructor_args: [intOf(4)],
    tx_version: 0,
    input_amount: 1000,
    lock_time: 0,
  };
  const id = covenantIdOf(covenantId);
  if (id) body.covenant_id = id;
  if (extra) body.extra_inputs = true;
  return body;
}

/** One covenant input, plus the route's refusal of extra inputs. Five inputs are not built. */
export function inputBoundEngineReading(one, extra, covenantId) {
  const posted = covenantIdOf(covenantId);
  const returned = responseId(one);
  const indexed = posted !== '' && accepted(one) && returned === posted && one.simulationCovenantId === false;
  const extraReason = extra && typeof extra.reason === 'string' ? extra.reason : '';
  const bytes = one && Number.isInteger(one.redeemBytes) ? one.redeemBytes : 0;
  const refused = !!(extra && extra.engineAccepted !== true && /extra covenant inputs are refused/i.test(extraReason));
  let limitReason = 'The input-bound engine was not checked. This page does not add a second covenant input.';
  if (one || extra) {
    const oneText = accepted(one)
      ? 'InputBound limit was accepted for one covenant input.'
      : 'InputBound limit was not accepted for one covenant input.';
    const extraText = !extra
      ? 'Extra covenant inputs were not requested.'
      : refused
        ? 'A request for extra covenant inputs was refused before the engine.'
        : 'A request for extra covenant inputs was not refused.';
    const idText = indexed
      ? `The limit covenant id is ${returned}. This id is not the local simulation id.`
      : 'The limit covenant id on an accept is the local simulation id.';
    limitReason = `${oneText} ${extraText} ${idText} The witness is ${INPUT_BOUND_ENTRY.witness}. This page does not add a second covenant input. These calls do not submit or broadcast.`;
  }
  return {
    limitWitness: INPUT_BOUND_ENTRY.witness,
    limitRedeemBytes: bytes,
    limitAccepted: accepted(one),
    limitCovenantId: returned,
    limitSimulationCovenantId: !indexed,
    extraInputsRefused: refused,
    extraInputsReason: extraReason,
    limitSubmitted: !!(one && one.submitted === true) || !!(extra && extra.submitted === true),
    limitBroadcast: !!(one && one.broadcast === true) || !!(extra && extra.broadcast === true),
    limitExecVerified: !!(one && one.exec_verified === true) || !!(extra && extra.exec_verified === true),
    reason: limitReason,
  };
}

function conserveWitness(amount) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigInt64(0, BigInt(amount), true);
  const payload = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `08${payload}04${CONSERVE_ENTRY.tag}`;
}

/** One-input Conserve spend. The JSON entry is conserve so the route does not run the 710-byte keep path. */
export function conserveSpendBody(amount, covenantId) {
  const body = {
    source: CONSERVE_SOURCE,
    entry: 'conserve',
    witness_hex: conserveWitness(amount),
    constructor_args: [intOf(4), intOf(4)],
    tx_version: 0,
    input_amount: 1000,
    lock_time: 0,
  };
  const id = covenantIdOf(covenantId);
  if (id) body.covenant_id = id;
  return body;
}

/** Named outputs 900 and 1000 accept. 1001 is a VerifyError. This does not write the next output. */
export function conserveEngineReading(nine, thousand, over, covenantId) {
  const posted = covenantIdOf(covenantId);
  const returned = responseId(nine);
  const indexed = posted !== '' && accepted(nine) && returned === posted && nine.simulationCovenantId === false;
  const overReason = over && typeof over.reason === 'string' ? over.reason : '';
  const bytes = nine && Number.isInteger(nine.redeemBytes) ? nine.redeemBytes : 0;
  let conserveReason = 'The conserve engine was not checked. This page does not add a second covenant input.';
  if (nine || thousand || over) {
    const nineText = accepted(nine)
      ? 'A named output of 900 was accepted.'
      : 'A named output of 900 was not accepted.';
    const thousandText = accepted(thousand)
      ? 'A named output of 1000 was accepted.'
      : 'A named output of 1000 was not accepted.';
    const overText = !over
      ? 'A named output of 1001 was not checked.'
      : accepted(over)
        ? 'A named output of 1001 was accepted.'
        : `A named output of 1001 returned ${overReason || 'a refusal'}.`;
    const idText = indexed
      ? `The conserve covenant id is ${returned}. This id is not the local simulation id.`
      : 'The conserve covenant id on an accept is the local simulation id.';
    conserveReason = `${nineText} ${thousandText} ${overText} ${idText} The JSON entry is conserve, so this is not the 710-byte keep path. The witness for 900 is ${CONSERVE_ENTRY.witness}. This page does not add a second covenant input. These calls do not submit or broadcast. The 710-byte program is not split.`;
  }
  return {
    conserveWitness900: conserveWitness(900),
    conserveWitness1000: conserveWitness(1000),
    conserveWitness1001: conserveWitness(1001),
    conserveRedeemBytes: bytes,
    conserve900Accepted: accepted(nine),
    conserve1000Accepted: accepted(thousand),
    conserve1001Accepted: accepted(over),
    conserve1001VerifyError: !!(over && over.engineAccepted !== true),
    conserve1001Reason: overReason,
    conserveCovenantId: returned,
    conserve1001CovenantId: responseId(over),
    conserveSimulationCovenantId: !indexed,
    conserveSubmitted: [nine, thousand, over].some((row) => row && row.submitted === true),
    conserveBroadcast: [nine, thousand, over].some((row) => row && row.broadcast === true),
    conserveExecVerified: [nine, thousand, over].some((row) => row && row.exec_verified === true),
    reason: conserveReason,
  };
}

/** Named see beside the amount-state lock. This does not set extra_inputs. */
export function namedSeeSpendBody(covenantId) {
  const body = {
    source: NAMED_SOURCE,
    entry: 'see',
    witness_hex: NAMED_ENTRY.witness,
    constructor_args: [bytesOf(AMOUNT_LOCK)],
    tx_version: 0,
    input_amount: 1000,
    lock_time: 0,
    amount_pair: true,
  };
  const id = covenantIdOf(covenantId);
  if (id) body.covenant_id = id;
  return body;
}

/** The one-input call stays a refusal. This does not add the second covenant input. */
export function namedSeeEngineReading(row, covenantId) {
  const posted = covenantIdOf(covenantId);
  const returned = responseId(row);
  const indexed = posted !== '' && returned === posted && row && row.simulationCovenantId === false;
  const reasonText = row && typeof row.reason === 'string' ? row.reason : '';
  const bytes = row && Number.isInteger(row.redeemBytes) ? row.redeemBytes : 0;
  const amountPair = !!(row && row.amountPair === true && accepted(row));
  let namedReason = 'Named see was not checked. This page does not add a second covenant input.';
  if (row) {
    const idText = indexed
      ? `The see covenant id is ${returned}. This id is not the local simulation id.`
      : 'The see covenant id on this call is the local simulation id.';
    if (amountPair) {
      namedReason = `Named see accepted beside the amount-state lock. Input 0 is that lock. ${idText} The witness is ${NAMED_ENTRY.witness}. This call does not submit or broadcast.`;
    } else {
      const result = accepted(row)
        ? 'Named see was accepted on one covenant input.'
        : `Named see returned ${reasonText || 'a refusal'} on one covenant input.`;
      namedReason = `${result} See needs two covenant inputs, and input 0 must be the amount-state lock. This call posts one input, and that input lock is this contract's redeem. ${idText} The witness is ${NAMED_ENTRY.witness}. This page does not add a second covenant input. This call does not submit or broadcast.`;
    }
  }
  return {
    seeWitness: NAMED_ENTRY.witness,
    seeRedeemBytes: bytes,
    seeAccepted: accepted(row),
    seeVerifyError: !!(row && row.engineAccepted !== true),
    seeReason: reasonText,
    seeCovenantId: returned,
    seeSimulationCovenantId: !indexed,
    seeSubmitted: !!(row && row.submitted === true),
    seeBroadcast: !!(row && row.broadcast === true),
    seeExecVerified: !!(row && row.exec_verified === true),
    reason: namedReason,
  };
}

/** Compiler sizes. Funding stays closed. The 710-byte program is not in this set. */
export function familyProgramReading(results) {
  const row = results || {};
  return {
    siblingBytes: scriptBytes(row.sibling),
    namedBytes: scriptBytes(row.named),
    outputBoundBytes: scriptBytes(row.outputBound),
    inputBoundBytes: scriptBytes(row.inputBound),
    conserveBytes: scriptBytes(row.conserve),
    fundable: false,
    broadcast: false,
    submitted: false,
    splitAmountProgram: false,
    reason: 'These programs compiled. None of them is funded. The 710-byte program is not split. This page does not broadcast them.',
  };
}

/** Compile sizes plus the output-bound and input-bound engine answers. Funding stays closed. */
export function familyCheckReading(compiles, one, four, five, covenantId, limitOne, limitExtra, nine, thousand, over, seeRow) {
  const sizes = familyProgramReading(compiles);
  const engine = outputBoundEngineReading(one, four, five, covenantId);
  const limit = inputBoundEngineReading(limitOne, limitExtra, covenantId);
  const conserve = conserveEngineReading(nine, thousand, over, covenantId);
  const see = namedSeeEngineReading(seeRow, covenantId);
  return {
    ...sizes,
    ...engine,
    ...limit,
    ...conserve,
    ...see,
    fundable: false,
    splitAmountProgram: false,
    routesPool: false,
    secondInputAdded: !!(seeRow && seeRow.amountPair === true && seeRow.engineAccepted === true),
    extraInputs: false,
    submitted: engine.submitted === true || limit.limitSubmitted === true || conserve.conserveSubmitted === true || see.seeSubmitted === true,
    broadcast: engine.broadcast === true || limit.limitBroadcast === true || conserve.conserveBroadcast === true || see.seeBroadcast === true,
    execVerified: engine.execVerified === true || limit.limitExecVerified === true || conserve.conserveExecVerified === true || see.seeExecVerified === true,
    reason: `${sizes.reason} ${engine.reason} ${limit.reason} ${conserve.reason} ${see.reason}`,
  };
}
