// A covenant family is several SilverScript sources kept together.
// This module classifies them. It does not deploy, fund, or sign.

import { CONSERVE_SOURCE, GATE_SOURCE, INPUT_BOUND_SOURCE, LINEAGE_SOURCE, NAMED_SOURCE, OUTPUT_BOUND_SOURCE, PAIR_SOURCE, SIBLING_SOURCE } from './covenantCatalog.js';
import { asksForProof, isCovenantTemplate } from './covenantRail.js';

export const SIBLING_PROGRAM_BYTES = 58;
export const GATE_PROGRAM_BYTES = 43;
export const NAMED_PROGRAM_BYTES = 65;
export const PAIR_PROGRAM_BYTES = 107;
export const OUTPUT_BOUND_BYTES = 23;
export const INPUT_BOUND_BYTES = 23;
export const CONSERVE_BYTES = 450;
export const INPUT_BOUND_ENTRY = Object.freeze({
  name: 'limit',
  tag: '0b044441',
  witness: '040b044441',
  note: 'The amount program has one entry, so the entry splitter does not divide it. This input-count check accepted one covenant input. Five inputs failed.',
});
export const CONSERVE_ENTRY = Object.freeze({
  name: 'keep',
  tag: '3b7ca0ba',
  witness: '088403000000000000043b7ca0ba',
  note: 'Witness for a named output of 900. The state amount is 1000. A named output of 1000 also passed. A named output of 1001 failed. This check does not write the next output.',
});
export const OUTPUT_BOUND_ENTRY = Object.freeze({
  name: 'bound',
  tag: '4d382b2c',
  witness: '044d382b2c',
  note: 'The amount program has one entry, so the entry splitter does not divide it. This 23-byte contract is that program\'s output-count check. A local engine run accepted one output and four outputs. Five outputs failed.',
});
export const PAIR_ENTRY = Object.freeze({
  name: 'both',
  tag: 'aee48a09',
  witness: '04aee48a09',
  note: 'Accepted locally when input 0 was the amount-state lock and input 1 was the touch worker. Two inputs failed. Swapping those locks failed.',
});
export const NAMED_ENTRY = Object.freeze({
  name: 'see',
  tag: '5374353e',
  witness: '045374353e',
  note: 'Accepted locally when input 0 was the amount-state lock. Rejected when this contract was input 0, when input 0 was a different lock, and when this contract was alone.',
});

/** One witness a local engine run accepted for the three-input check. */
export const GATE_ENTRY = Object.freeze({
  name: 'join',
  tag: '1057ce0e',
  witness: '041057ce0e',
  note: 'Accepted locally with three covenant inputs on the same id. One input failed, and two inputs failed. The same run accepted this entry when this contract was transaction input 0. The check is that index, not which contract sits there.',
});

/** Witnesses a local engine run accepted. The page does not submit them. */
export const SIBLING_ENTRIES = Object.freeze([
  Object.freeze({
    name: 'touch',
    tag: 'e84db6b0',
    witness: '04e84db6b0',
    note: 'Accepted locally only beside an amount-state input on the same covenant id. Alone, this entry failed.',
  }),
  Object.freeze({
    name: 'alone',
    tag: 'bbff5f2b',
    witness: '04bbff5f2b',
    note: 'Accepted locally only when this contract was the only input. Beside the amount-state input, this entry failed.',
  }),
]);

export const FAMILY_LIMITS = Object.freeze([
  ['Deploy the family', 'Closed. This page does not publish a covenant id or a lock address.'],
  ['Custom interface', 'The design on this bench is a preview. Studio is the interface for a covenant saved on this device. With none saved, it returns to Build. This page does not host a React or Next.js app.'],
  ['Wallets', 'Only the Covex wallet is in this plan. Its send form signs a hashlock or a single signature. It can sign the amount-state sighash on this page. It does not build the witness and it does not submit.'],
  ['State watch', 'Look up asks the Covex index. Read outputs matches a locking script to a program compiled on this page. Neither one is a covenant state field from the node.'],
  ['Networks', 'Mainnet funding from the editor stays closed. This page does not switch the compiler to testnet.'],
  ['Versions', 'This browser keeps up to 8 saves of the project file on this device. They are not a chain record.'],
  ['Keys', 'This page does not hold keys or funds. A spend is a Kaspa transaction signed by the visitor wallet, and that signer is not this family bench.'],
  ['Three contracts', 'The pair check requires input 0 to be the amount-state lock and input 1 to be the touch worker. It does not route a league, and this page does not build the transaction.'],
]);

export function contractName(source) {
  const found = /contract\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(String(source || ''));
  return found ? found[1] : 'Untitled';
}

export function inspectContract(source, artifact) {
  const text = String(source || '');
  const hex = typeof artifact?.script_hex === 'string' ? artifact.script_hex.replace(/\s+/g, '') : '';
  const bytes = hex && hex.length % 2 === 0 ? hex.length / 2 : 0;
  const state = isCovenantTemplate(text);
  const known = text === LINEAGE_SOURCE;
  return {
    name: contractName(text),
    state,
    proof: asksForProof(text),
    bytes,
    knownLineage: known,
    knownSibling: text === SIBLING_SOURCE,
    knownGate: text === GATE_SOURCE,
    knownNamed: text === NAMED_SOURCE,
    knownPair: text === PAIR_SOURCE,
    knownBound: text === OUTPUT_BOUND_SOURCE,
    knownInput: text === INPUT_BOUND_SOURCE,
    knownConserve: text === CONSERVE_SOURCE,
    fundable: false,
    role: state ? 'State program' : 'Spending script',
    note: known
      ? 'A local engine run accepted a continuation of this 710-byte program. The Script checks can post keep, lower, and fan-out for it. Those calls do not submit. This row does not fund it. That run is not a broadcast.'
      : text === SIBLING_SOURCE
        ? `A local engine run accepted touch on this ${SIBLING_PROGRAM_BYTES}-byte program only when an amount-state input shared the covenant id. The same run accepted alone when this contract was the only input. The other shape failed. That run is not a broadcast.`
      : text === GATE_SOURCE
        ? `A local engine run accepted join on this ${GATE_PROGRAM_BYTES}-byte program when an amount-state input and a sibling input shared the covenant id. Two inputs failed, and that contract alone failed. The amount-state script did not accept that three-input transaction. That run is not a broadcast.`
      : text === NAMED_SOURCE
        ? 'A local engine run accepted see on this 65-byte program when input 0 carried the amount-state lock with its version, 0000aa20be1d559d79f2df9040597055373c1ce8a70f0e2ad721d2985b36b60f732ce6db87. That accept used two covenant inputs. The Script check posts one input, and that input lock is this contract\'s redeem, so it does not add the second. That run is not a broadcast.'
      : text === PAIR_SOURCE
        ? `A local engine run accepted both on this ${PAIR_PROGRAM_BYTES}-byte program when input 0 was the amount-state lock and input 1 was the touch-worker lock 0000aa20f3790521c673f393780ba7e9616b45f593055d95d5d765b8edf3849f5b2ae6b487. Two inputs failed. Swapping those locks failed. That run is not a broadcast.`
      : text === OUTPUT_BOUND_SOURCE
        ? `A local engine run accepted bound on this ${OUTPUT_BOUND_BYTES}-byte program for one output and for four outputs. Five outputs failed. The 710-byte amount program is unchanged. That run is not a broadcast.`
      : text === INPUT_BOUND_SOURCE
        ? `A local engine run accepted limit on this ${INPUT_BOUND_BYTES}-byte program for one covenant input. Five inputs failed. The 710-byte amount program is unchanged. That run is not a broadcast.`
      : text === CONSERVE_SOURCE
        ? `A local engine run accepted the keep entry on this ${CONSERVE_BYTES}-byte program when the state amount is 1000 and the named output is 1000 or 900. A named output of 1001 failed. The JSON entry for that check is conserve, not the 710-byte keep path. This check does not write the next output. That run is not a broadcast.`
      : state
        ? 'This source reads or writes covenant state. This page does not build the next output and does not fund it.'
        : 'This source is a spending script. Fund it with Deploy on Kaspa.',
  };
}

export function inspectFamily(contracts) {
  const rows = (contracts || []).map((row) => inspectContract(row.source, row.artifact));
  return {
    contracts: rows,
    fundable: false,
    deploys: false,
  };
}
