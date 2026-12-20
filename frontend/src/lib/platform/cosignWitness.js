// Expand ordered public arguments into the existing P2SH plan format before
// validation. The same bytes then go through fee, lock, wallet and VM checks.
import { bytesToHex, hexToBytes, push } from './codec.js';
import { MAX_INPUTS } from './txSign.js';

const signatureFields = ['signer', 'scheme', 'param', 'optional', 'sighash'];

function dataPush(value, label) {
  if (typeof value !== 'string' || value.length > 131070 || !/^(?:[0-9a-f]{2})*$/i.test(value)) {
    throw new Error(label + ' must be even-length hex of at most 65,535 bytes.');
  }
  return bytesToHex(push(hexToBytes(value)));
}

function expand(input, index) {
  if (input?.unlocking_args === undefined) return input;
  const label = 'Input ' + (index + 1);
  if (input.signature_script_hex !== undefined || input.sig_slots !== undefined) {
    throw new Error(label + ' must use either unlocking_args or a complete witness with signature slots.');
  }
  if (!input.redeem_hex || !Array.isArray(input.unlocking_args) || input.unlocking_args.length > 1000) {
    throw new Error(label + ' needs a redeem script and an ordered array of up to 1,000 unlocking arguments.');
  }
  let script = '';
  const slots = [];
  for (const arg of input.unlocking_args) {
    if (typeof arg === 'string') {
      script += dataPush(arg, label + ' public argument');
    } else {
      if (!arg || typeof arg !== 'object' || Array.isArray(arg) ||
          !Object.keys(arg).every(k => signatureFields.includes(k)) ||
          typeof arg.signer !== 'string' || !arg.signer.trim() ||
          (arg.optional !== undefined && typeof arg.optional !== 'boolean') ||
          (arg.param !== undefined && typeof arg.param !== 'string')) {
        throw new Error(label + ' needs a public hex argument or an explicit signature slot with a public signer key.');
      }
      slots.push({ ...arg, witness_offset:script.length / 2 + 1 });
      script += '41' + '00'.repeat(65);
    }
    if (script.length > 500000) throw new Error(label + ' has too much witness data.');
  }
  script += dataPush(input.redeem_hex, label + ' redeem script');
  return { ...input, signature_script_hex:script, sig_slots:slots };
}

export function withCosignWitnesses(plan) {
  if (!Array.isArray(plan?.inputs) || plan.inputs.length > MAX_INPUTS) return plan;
  return { ...plan, inputs:plan.inputs.map(expand) };
}
