// Constructs the live SilverScript compiler accepts, checked against
// covex.studio /api/compile on 2026-09-25 (silverc v1.0.0). Each one is a
// whole contract when the editor is empty, so it compiles on its own. When a
// contract is already open, the condition is added to the last entry and any
// missing arguments are added to that entry, so the conditions stack into one
// covenant instead of becoming a second file.
//
// The ++ token, checkDataSig, lockingBytecode, scriptPublicKey, and zkVerify
// are rejected by this compiler. Array append emits OpCat. checkMsgSig emits
// OpCheckSigFromStack. scriptPubKey emits OpTxOutputSpk. g16.verify emits
// opcode 0xa6. A compile is not a checked proof, and this page does not build
// one and does not send KAS. OpInputCovenantId, OpOutputCovenantId, and the
// OpCov* calls compile, and they stay off this list: a P2SH of those bytes is
// not a covenant state output. Replacing an older local emits OpRot or OpRoll. An if
// whose paths leave locals in different order emits Op2Swap, Op2Rot,
// OpToAltStack, or OpFromAltStack. A bool compared with == emits Op0NotEqual. Array append compiles and emits OpCat. The refusal
// text lives in silvercPolicy.js. Multiply, divide, and substring stay,
// because this compiler emits them. The Atlas lists every Kaspa opcode. The
// executable flag is a status, not the catalog.

import { DRAW_SOURCE } from './continuationCompile.js';
import { applyResolution } from './resolutionRule.js';

const PRAGMA = 'pragma silverscript ^0.1.0;\n\n';

function hashLine(fnName) {
  return `require(${fnName}(pre) == byte[32](0x{{image}}));`;
}

const HASH_FIELD = Object.freeze({
  id: 'image',
  label: 'Hash image',
  default: '',
  kind: 'hex32',
  help: '64 hex characters. The spend must reveal bytes that hash to this.',
});

// The palette records this image. A click with an empty image still writes nothing.
export const PALETTE_SAMPLE_IMAGE = 'ab'.repeat(32);

export function paletteRuleInput(fn) {
  const input = {};
  for (const field of fn.fields || []) {
    if (field.kind === 'hex32') input[field.id] = PALETTE_SAMPLE_IMAGE;
  }
  return input;
}

export const BUILD_GROUPS = Object.freeze([
  { id: 'keys', label: 'Who signs' },
  { id: 'together', label: 'Shared keys' },
  { id: 'tx', label: 'Amounts' },
  { id: 'time', label: 'Time' },
  { id: 'logic', label: 'Choices' },
  { id: 'data', label: 'Hashes' },
  { id: 'paths', label: 'Another way out' },
]);

export const BUILD_FUNCTIONS = Object.freeze([
  {
    id: 'signature',
    group: 'keys',
    label: 'One signature',
    detail: 'Opens for one key. The signature and the key arrive with the spend.',
    contractName: 'Signed',
    entryName: 'spend',
    params: [{ type: 'sig', name: 's' }, { type: 'pubkey', name: 'owner' }],
    lines: ['require(checkSig(s, owner));'],
  },
  {
    id: 'owner',
    group: 'keys',
    label: 'Fixed owner',
    detail: 'The owner key is fixed when you compile. After you add this, fill that key under the editor.',
    contractName: 'Owned',
    entryName: 'spend',
    ctor: [{ type: 'pubkey', name: 'owner' }],
    params: [{ type: 'sig', name: 's' }],
    lines: ['require(checkSig(s, owner));'],
  },
  {
    id: 'oracle',
    group: 'keys',
    label: 'Oracle',
    detail: 'The oracle key is fixed when you compile. The spend must carry that key\'s signature. Fill the key under the editor. Its settings can instead have several signers attest to a value, with a threshold, a challenge window and a refund.',
    settings: 'resolution',
    contractName: 'Oracle',
    entryName: 'spend',
    ctor: [{ type: 'pubkey', name: 'oracle' }],
    params: [{ type: 'sig', name: 'oracleSig' }],
    lines: ['require(checkSig(oracleSig, oracle));'],
  },
  {
    id: 'either',
    group: 'keys',
    label: 'One of two keys',
    detail: 'One signature must match either key. Both keys arrive with the spend.',
    contractName: 'Either',
    entryName: 'spend',
    params: [{ type: 'sig', name: 's' }, { type: 'pubkey', name: 'a' }, { type: 'pubkey', name: 'b' }],
    lines: ['require(checkSig(s, a) || checkSig(s, b));'],
  },
  {
    id: 'either-fixed',
    group: 'keys',
    label: 'One of two fixed keys',
    detail: 'Either key can open it. Both keys are fixed when you compile. Fill them under the editor.',
    contractName: 'EitherFixed',
    entryName: 'spend',
    ctor: [{ type: 'pubkey', name: 'a' }, { type: 'pubkey', name: 'b' }],
    params: [{ type: 'sig', name: 's' }],
    lines: ['require(checkSig(s, a) || checkSig(s, b));'],
  },
  {
    id: 'both',
    group: 'keys',
    label: 'Both signatures',
    detail: 'Both signatures are required. Each key arrives with the spend.',
    contractName: 'Both',
    entryName: 'spend',
    params: [
      { type: 'sig', name: 'a' },
      { type: 'sig', name: 'b' },
      { type: 'pubkey', name: 'ka' },
      { type: 'pubkey', name: 'kb' },
    ],
    lines: ['require(checkSig(a, ka));', 'require(checkSig(b, kb));'],
  },
  {
    id: 'any-of-3',
    group: 'together',
    label: 'Any one of three',
    detail: 'Three keys are fixed when you compile. Any one signature opens it. Fill the three keys under the editor. One spend still happens at a time.',
    contractName: 'Circle',
    entryName: 'spend',
    ctor: [
      { type: 'pubkey', name: 'a' },
      { type: 'pubkey', name: 'b' },
      { type: 'pubkey', name: 'c' },
    ],
    params: [{ type: 'sig', name: 's' }],
    lines: ['require(checkSig(s, a) || checkSig(s, b) || checkSig(s, c));'],
  },
  {
    id: 'all-of-3',
    group: 'together',
    label: 'All three keys',
    detail: 'Three keys are fixed when you compile. The spend needs every signature. Fill the three keys under the editor.',
    contractName: 'Council',
    entryName: 'spend',
    ctor: [
      { type: 'pubkey', name: 'a' },
      { type: 'pubkey', name: 'b' },
      { type: 'pubkey', name: 'c' },
    ],
    params: [
      { type: 'sig', name: 'sa' },
      { type: 'sig', name: 'sb' },
      { type: 'sig', name: 'sc' },
    ],
    lines: ['require(checkSig(sa, a));', 'require(checkSig(sb, b));', 'require(checkSig(sc, c));'],
  },
  {
    id: 'two-of-3',
    group: 'together',
    label: 'Any two of three',
    detail: 'Three keys are fixed when you compile. Any two signatures open it. Fill the three keys under the editor.',
    contractName: 'Quorum',
    entryName: 'spend',
    ctor: [
      { type: 'pubkey', name: 'a' },
      { type: 'pubkey', name: 'b' },
      { type: 'pubkey', name: 'c' },
    ],
    params: [
      { type: 'sig', name: 's1' },
      { type: 'sig', name: 's2' },
      { type: 'int', name: 'which' },
    ],
    lines: [
      '// Two of 3',
      'if (which == 1) {',
      '    require(checkSig(s1, a));',
      '    require(checkSig(s2, b));',
      '} else if (which == 2) {',
      '    require(checkSig(s1, a));',
      '    require(checkSig(s2, c));',
      '} else {',
      '    require(checkSig(s1, b));',
      '    require(checkSig(s2, c));',
      '}',
    ],
  },
  {
    id: 'one-output',
    group: 'tx',
    label: 'Output count',
    detail: 'The spend must have this many outputs.',
    contractName: 'SingleOutput',
    entryName: 'spend',
    fields: [{ id: 'count', label: 'Outputs', default: '1', kind: 'int', min: 1, max: 8 }],
    lines: ['require(tx.outputs.length == {{count}});'],
  },
  {
    id: 'one-input',
    group: 'tx',
    label: 'Input count',
    detail: 'The spending transaction must have this many inputs.',
    contractName: 'SingleInput',
    entryName: 'spend',
    fields: [{ id: 'count', label: 'Inputs', default: '1', kind: 'int', min: 1, max: 8 }],
    lines: ['require(tx.inputs.length == {{count}});'],
  },
  {
    id: 'same-value',
    group: 'tx',
    label: 'Same amount',
    detail: 'One output, carrying the same amount as the input being spent. A fee makes this fail. Use Subtract a fee when a fee has to be paid.',
    contractName: 'SameValue',
    entryName: 'spend',
    lines: [
      'require(tx.outputs.length == 1);',
      'require(tx.outputs[0].value == tx.inputs[this.activeInputIndex].value);',
    ],
  },
  {
    id: 'two-outputs',
    group: 'tx',
    label: 'Two outputs',
    detail: 'Two outputs whose amounts add up to the input being spent. This does not choose who receives them.',
    contractName: 'TwoOutputs',
    entryName: 'spend',
    lines: [
      'require(tx.outputs.length == 2);',
      'require(tx.outputs[0].value + tx.outputs[1].value == tx.inputs[this.activeInputIndex].value);',
    ],
  },
  {
    id: 'three-outputs',
    group: 'tx',
    label: 'Three outputs',
    detail: 'Three outputs whose amounts add up to the input being spent.',
    contractName: 'ThreeOutputs',
    entryName: 'spend',
    lines: [
      'require(tx.outputs.length == 3);',
      'require(tx.outputs[0].value + tx.outputs[1].value + tx.outputs[2].value == tx.inputs[this.activeInputIndex].value);',
    ],
  },
  {
    id: 'share',
    group: 'tx',
    label: 'Fee share',
    detail: 'Two outputs. The fee percent you type stays in the second output. The first keeps the rest, and together they equal the input. The input amount must divide by 100. This does not choose who receives them.',
    contractName: 'Share',
    entryName: 'spend',
    fields: [{
      id: 'fee',
      label: 'Fee percent',
      default: '2',
      kind: 'int',
      min: 2,
      max: 99,
      help: '2 or more. The first output keeps 100 minus this number.',
    }],
    derive(values) {
      return { keep: String(100 - Number(values.fee)) };
    },
    lines: [
      'require(tx.outputs.length == 2);',
      'require(tx.outputs[0].value * 100 == tx.inputs[this.activeInputIndex].value * {{keep}});',
      'require(tx.outputs[0].value + tx.outputs[1].value == tx.inputs[this.activeInputIndex].value);',
    ],
  },
  {
    id: 'minimum',
    group: 'tx',
    label: 'Minimum amount',
    detail: 'One output of at least the amount you type.',
    contractName: 'Minimum',
    entryName: 'spend',
    fields: [{ id: 'kas', label: 'At least (KAS)', default: '1', kind: 'kas', help: 'Up to 8 decimal places.' }],
    lines: [
      'require(tx.outputs.length == 1);',
      'require(tx.outputs[0].value >= {{kas}});',
    ],
  },
  {
    id: 'fee-left',
    group: 'tx',
    label: 'Subtract a fee',
    detail: 'One output. Its amount is the input minus the fee you type. This does not force the output locking script. The refreshing lock does.',
    contractName: 'FeeLeft',
    entryName: 'spend',
    fields: [{ id: 'fee', label: 'Fee (KAS)', default: '0.001', kind: 'kas', help: '0.001 KAS is 100000 sompi.' }],
    lines: [
      'require(tx.outputs.length == 1);',
      'require(tx.outputs[0].value == tx.inputs[this.activeInputIndex].value - {{fee}});',
    ],
  },
  {
    id: 'exact',
    group: 'tx',
    label: 'Exact amount',
    detail: 'One output of exactly the amount you type.',
    contractName: 'Exact',
    entryName: 'spend',
    fields: [{ id: 'kas', label: 'Amount (KAS)', default: '1', kind: 'kas', help: 'Up to 8 decimal places.' }],
    lines: [
      'require(tx.outputs.length == 1);',
      'require(tx.outputs[0].value == {{kas}});',
    ],
  },
  {
    id: 'pay-rest',
    group: 'tx',
    label: 'Pay an amount',
    detail: 'Two outputs. The first is the amount you type. The second is what remains of the input. This does not choose who receives them.',
    contractName: 'PayRest',
    entryName: 'spend',
    fields: [{ id: 'kas', label: 'Pay (KAS)', default: '1', kind: 'kas', help: 'The second output receives the rest of the input.' }],
    lines: [
      '// Pay an amount',
      'require(tx.outputs.length == 2);',
      'require(tx.outputs[0].value == {{kas}});',
      'require(tx.outputs[0].value + tx.outputs[1].value == tx.inputs[this.activeInputIndex].value);',
    ],
  },
  {
    id: 'at-most',
    group: 'tx',
    label: 'At most',
    detail: 'The spend may have this many outputs, or fewer.',
    contractName: 'AtMost',
    entryName: 'spend',
    fields: [{ id: 'count', label: 'Outputs', default: '2', kind: 'int', min: 1, max: 8 }],
    lines: ['require(tx.outputs.length <= {{count}});'],
  },
  {
    id: 'at-least',
    group: 'tx',
    label: 'At least',
    detail: 'The spend must have at least this many outputs.',
    contractName: 'AtLeast',
    entryName: 'spend',
    fields: [{ id: 'count', label: 'Outputs', default: '1', kind: 'int', min: 1, max: 8 }],
    lines: ['require(tx.outputs.length >= {{count}});'],
  },
  {
    id: 'input-at-least',
    group: 'tx',
    label: 'Input at least',
    detail: 'The input being spent must carry at least the amount you type.',
    contractName: 'InputFloor',
    entryName: 'spend',
    fields: [{ id: 'kas', label: 'At least (KAS)', default: '1', kind: 'kas', help: 'Up to 8 decimal places.' }],
    lines: ['require(tx.inputs[this.activeInputIndex].value >= {{kas}});'],
  },
  {
    id: 'even',
    group: 'tx',
    label: 'Even split',
    detail: 'Two outputs of the same amount, together equal to the input.',
    contractName: 'Even',
    entryName: 'spend',
    lines: [
      '// Even split',
      'require(tx.outputs.length == 2);',
      'require(tx.outputs[0].value == tx.outputs[1].value);',
      'require(tx.outputs[0].value + tx.outputs[1].value == tx.inputs[this.activeInputIndex].value);',
    ],
  },
  {
    id: 'output-at',
    group: 'tx',
    label: 'Output number',
    detail: 'The output number you type must carry at least the amount you type. 0 is the first output.',
    contractName: 'OutputAt',
    entryName: 'spend',
    fields: [
      { id: 'index', label: 'Output number', default: '0', kind: 'int', min: 0, max: 7 },
      { id: 'kas', label: 'At least (KAS)', default: '1', kind: 'kas', help: 'Up to 8 decimal places.' },
    ],
    lines: ['require(tx.outputs[{{index}}].value >= {{kas}});'],
  },
  {
    id: 'fee-room',
    group: 'tx',
    label: 'Room for a fee',
    detail: 'Two outputs. Together they may be less than the input, so a fee can be paid. This does not set the fee.',
    contractName: 'FeeRoom',
    entryName: 'spend',
    lines: [
      '// Room for a fee',
      'require(tx.outputs.length == 2);',
      'require(tx.outputs[0].value + tx.outputs[1].value <= tx.inputs[this.activeInputIndex].value);',
    ],
  },
  {
    id: 'exact-fraction',
    group: 'tx',
    label: 'Exact fraction',
    detail: 'One output equal to the input divided by the number you type. 2 means exactly half. The input must divide evenly.',
    contractName: 'Fraction',
    entryName: 'spend',
    fields: [{ id: 'parts', label: 'Divide by', default: '2', kind: 'int', min: 2, max: 1000 }],
    lines: [
      'require(tx.outputs.length == 1);',
      'require(tx.inputs[this.activeInputIndex].value / {{parts}} == tx.outputs[0].value);',
    ],
  },
  {
    id: 'larger-first',
    group: 'tx',
    label: 'Larger first',
    detail: 'Two outputs. The first amount is greater than the second.',
    contractName: 'Larger',
    entryName: 'spend',
    lines: [
      '// Larger first',
      'require(tx.outputs.length == 2);',
      'require(tx.outputs[0].value > tx.outputs[1].value);',
    ],
  },
  {
    id: 'input-index',
    group: 'tx',
    label: 'Input number',
    detail: 'This covenant must be the input number you type. 0 is the first input.',
    contractName: 'FirstInput',
    entryName: 'spend',
    fields: [{ id: 'index', label: 'Input number', default: '0', kind: 'int', min: 0, max: 20 }],
    lines: ['require(this.activeInputIndex == {{index}});'],
  },
  {
    id: 'version',
    group: 'tx',
    label: 'Transaction version',
    detail: 'The spending transaction must use this version.',
    contractName: 'Versioned',
    entryName: 'spend',
    fields: [{ id: 'version', label: 'Version', default: '0', kind: 'int', min: 0, max: 255 }],
    lines: ['require(tx.version == {{version}});'],
  },
  {
    id: 'age',
    group: 'time',
    label: 'Wait to age',
    detail: 'This way out opens after the covenant has aged by the DAA score you type. About 864000 is one day.',
    contractName: 'Wait',
    entryName: 'withdraw',
    fields: [{ id: 'age', label: 'Age in DAA', default: '864000', kind: 'int', min: 1, max: 4294967295, help: 'About 864000 is one day at 10 blocks per second.' }],
    lines: ['require(this.ageDaa >= {{age}});'],
  },
  {
    id: 'deadline',
    group: 'time',
    label: 'Spend at a DAA score',
    detail: 'This way out opens at the DAA score you type. Use OpCheckLockTimeVerify to estimate a score.',
    contractName: 'Deadline',
    entryName: 'withdraw',
    fields: [{ id: 'score', label: 'DAA score', default: '520000000', kind: 'int', min: 1, max: 499999999999, help: 'Use an absolute score below 500000000000.' }],
    lines: ['require(tx.daa >= {{score}});'],
  },
  {
    id: 'branch',
    group: 'logic',
    label: 'Two choices',
    detail: 'One number chooses between two output counts.',
    contractName: 'Branch',
    entryName: 'spend',
    params: [{ type: 'int', name: 'choice' }],
    fields: [
      { id: 'when', label: 'When the number is', default: '1', kind: 'int', min: 0, max: 255 },
      { id: 'thenCount', label: 'Output count', default: '1', kind: 'int', min: 1, max: 8 },
      { id: 'elseCount', label: 'Otherwise', default: '2', kind: 'int', min: 1, max: 8 },
    ],
    lines: [
      '// Two choices',
      'if (choice == {{when}}) {',
      '    require(tx.outputs.length == {{thenCount}});',
      '} else {',
      '    require(tx.outputs.length == {{elseCount}});',
      '}',
    ],
  },
  {
    id: 'else-if',
    group: 'logic',
    label: 'Three choices',
    detail: 'One number chooses among three output counts.',
    contractName: 'Choice',
    entryName: 'spend',
    params: [{ type: 'int', name: 'choice' }],
    fields: [
      { id: 'first', label: 'First number', default: '1', kind: 'int', min: 0, max: 255 },
      { id: 'firstCount', label: 'Then outputs', default: '1', kind: 'int', min: 1, max: 8 },
      { id: 'second', label: 'Second number', default: '2', kind: 'int', min: 0, max: 255 },
      { id: 'secondCount', label: 'Then outputs', default: '2', kind: 'int', min: 1, max: 8 },
      { id: 'elseCount', label: 'Otherwise', default: '3', kind: 'int', min: 1, max: 8 },
    ],
    lines: [
      '// Three choices',
      'if (choice == {{first}}) {',
      '    require(tx.outputs.length == {{firstCount}});',
      '} else if (choice == {{second}}) {',
      '    require(tx.outputs.length == {{secondCount}});',
      '} else {',
      '    require(tx.outputs.length == {{elseCount}});',
      '}',
    ],
  },
  {
    id: 'constant',
    group: 'logic',
    label: 'Upper limit',
    detail: 'A number baked into the script. The spend cannot pass a larger amount.',
    contractName: 'Limit',
    entryName: 'spend',
    fields: [{ id: 'limit', label: 'Limit', default: '1000', kind: 'int', min: 0, max: 4999999999990000 }],
    prelude: '    int constant LIMIT = {{limit}};\n\n',
    params: [{ type: 'int', name: 'amount' }],
    lines: ['require(amount <= LIMIT);'],
  },
  {
    id: 'range',
    group: 'logic',
    label: 'Between',
    detail: 'The number must be greater than the low end and less than the high end.',
    contractName: 'Range',
    entryName: 'spend',
    params: [{ type: 'int', name: 'n' }],
    fields: [
      { id: 'low', label: 'Greater than', default: '0', kind: 'int', min: 0, max: 4999999999990000 },
      { id: 'high', label: 'Less than', default: '10', kind: 'int', min: 1, max: 4999999999990000 },
    ],
    lines: ['require(n > {{low}} && n < {{high}});'],
  },
  {
    id: 'arithmetic',
    group: 'logic',
    label: 'At most a fraction',
    detail: 'One output, at most 1 divided by the number you type of the input. 2 means at most half.',
    contractName: 'Half',
    entryName: 'spend',
    fields: [{ id: 'parts', label: 'Divide by', default: '2', kind: 'int', min: 2, max: 1000 }],
    lines: [
      'require(tx.outputs.length == 1);',
      'require(tx.outputs[0].value * {{parts}} <= tx.inputs[this.activeInputIndex].value);',
    ],
  },
  {
    id: 'divisible',
    group: 'logic',
    label: 'Divisible amount',
    detail: 'The first output must divide evenly by the number you type.',
    contractName: 'Divisible',
    entryName: 'spend',
    fields: [{ id: 'parts', label: 'Divide by', default: '2', kind: 'int', min: 2, max: 1000 }],
    lines: ['require(tx.outputs[0].value % {{parts}} == 0);'],
  },
  {
    id: 'blake2b',
    group: 'data',
    label: 'BLAKE2b image',
    detail: 'The spend must reveal bytes whose BLAKE2b image is the 32 bytes you type.',
    contractName: 'BlakeImage',
    entryName: 'spend',
    params: [{ type: 'byte[]', name: 'pre' }],
    fields: [HASH_FIELD],
    lines: [hashLine('blake2b')],
  },
  {
    id: 'sha256',
    group: 'data',
    label: 'SHA-256 image',
    detail: 'The spend must reveal bytes whose SHA-256 image is the 32 bytes you type.',
    contractName: 'ShaImage',
    entryName: 'spend',
    params: [{ type: 'byte[]', name: 'pre' }],
    fields: [HASH_FIELD],
    lines: [hashLine('sha256')],
  },
  {
    id: 'blake3',
    group: 'data',
    label: 'BLAKE3 image',
    detail: 'The spend must reveal bytes whose BLAKE3 image is the 32 bytes you type.',
    contractName: 'Blake3Image',
    entryName: 'spend',
    params: [{ type: 'byte[]', name: 'pre' }],
    fields: [HASH_FIELD],
    lines: [hashLine('blake3')],
  },
  {
    id: 'slice',
    group: 'data',
    label: 'Keep a slice',
    detail: 'Keeps a slice of a byte array. The length must match the bounds you type.',
    contractName: 'Slice',
    entryName: 'spend',
    params: [{ type: 'byte[]', name: 'raw' }],
    fields: [
      { id: 'start', label: 'Start at', default: '0', kind: 'int', min: 0, max: 64 },
      { id: 'length', label: 'Length', default: '4', kind: 'int', min: 1, max: 64 },
    ],
    derive(values) {
      return { end: String(Number(values.start) + Number(values.length)) };
    },
    lines: ['require(raw.slice({{start}}, {{end}}).length == {{length}});'],
  },
  {
    id: 'equal-bytes',
    group: 'data',
    label: 'Matching bytes',
    detail: 'The two byte arrays in the spend must be equal.',
    contractName: 'EqualBytes',
    entryName: 'spend',
    params: [{ type: 'byte[]', name: 'left' }, { type: 'byte[]', name: 'right' }],
    lines: ['require(left == right);'],
  },
  {
    id: 'exact-at',
    group: 'tx',
    label: 'Exact output',
    detail: 'The output number you type must carry exactly the amount you type. 0 is the first output.',
    contractName: 'ExactAt',
    entryName: 'spend',
    fields: [
      { id: 'index', label: 'Output number', default: '0', kind: 'int', min: 0, max: 7 },
      { id: 'kas', label: 'Amount (KAS)', default: '1', kind: 'kas', help: 'Up to 8 decimal places.' },
    ],
    lines: ['require(tx.outputs[{{index}}].value == {{kas}});'],
  },
  {
    id: 'greater',
    group: 'tx',
    label: 'Greater than',
    detail: 'The first output must be greater than the amount you type.',
    contractName: 'Greater',
    entryName: 'spend',
    fields: [{ id: 'kas', label: 'Greater than (KAS)', default: '1', kind: 'kas', help: 'Up to 8 decimal places.' }],
    lines: ['require(tx.outputs[0].value > {{kas}});'],
  },
  {
    id: 'not-this',
    group: 'tx',
    label: 'Not this amount',
    detail: 'The first output must not be the amount you type.',
    contractName: 'NotThis',
    entryName: 'spend',
    fields: [{ id: 'kas', label: 'Not (KAS)', default: '1', kind: 'kas', help: 'Up to 8 decimal places.' }],
    lines: ['require(tx.outputs[0].value != {{kas}});'],
  },
  {
    id: 'conserve',
    group: 'tx',
    label: 'Keep the full amount',
    detail: 'Two outputs. Together they must equal the input, so the covenant amount is not reduced.',
    contractName: 'Conserve',
    entryName: 'spend',
    lines: [
      '// Keep the full amount',
      'require(tx.outputs.length == 2);',
      'require(tx.outputs[0].value + tx.outputs[1].value == tx.inputs[this.activeInputIndex].value);',
    ],
  },
  {
    id: 'either-count',
    group: 'tx',
    label: 'One count or the other',
    detail: 'The spend may have either of the two output counts you type.',
    contractName: 'EitherCount',
    entryName: 'spend',
    fields: [
      { id: 'first', label: 'Output count', default: '1', kind: 'int', min: 1, max: 8 },
      { id: 'second', label: 'Or', default: '2', kind: 'int', min: 1, max: 8 },
    ],
    lines: ['require(tx.outputs.length == {{first}} || tx.outputs.length == {{second}});'],
  },
  {
    id: 'named-amount',
    group: 'logic',
    label: 'Named amount',
    detail: 'The number passed with the spend must equal the first output.',
    contractName: 'Named',
    entryName: 'spend',
    params: [{ type: 'int', name: 'amount' }],
    lines: ['require(tx.outputs[0].value == amount);'],
  },
  {
    id: 'bool-path',
    group: 'logic',
    label: 'Yes or no',
    detail: 'A yes or no passed with the spend chooses one output or two.',
    contractName: 'YesNo',
    entryName: 'spend',
    params: [{ type: 'bool', name: 'takeOne' }],
    lines: [
      '// Yes or no',
      'if (takeOne) {',
      '    require(tx.outputs.length == 1);',
      '} else {',
      '    require(tx.outputs.length == 2);',
      '}',
    ],
  },
  {
    id: 'byte-len',
    group: 'data',
    label: 'Exact byte length',
    detail: 'The revealed bytes must be exactly the length you type.',
    contractName: 'ByteLen',
    entryName: 'spend',
    params: [{ type: 'byte[]', name: 'pre' }],
    fields: [{ id: 'length', label: 'Length', default: '32', kind: 'int', min: 1, max: 520 }],
    lines: ['require(pre.length == {{length}});'],
  },
  {
    id: 'known-bytes',
    group: 'data',
    label: 'Known 32 bytes',
    detail: 'The spend must present these exact 32 bytes.',
    contractName: 'Known',
    entryName: 'spend',
    params: [{ type: 'byte[32]', name: 'shown' }],
    fields: [{
      ...HASH_FIELD,
      label: 'Public bytes',
      help: '64 hex characters. The spend must present these exact bytes. Use public data only.',
    }],
    lines: ['require(shown == byte[32](0x{{image}}));'],
  },
  {
    id: 'append-one',
    group: 'data',
    label: 'Append one item',
    detail: 'Start an empty list and append one number. The compiler emits OpCat for that append.',
    contractName: 'AppendOne',
    entryName: 'spend',
    lines: [
      'int[] x;',
      'x = x.append(7);',
      'require(x.length == 1);',
    ],
  },
  {
    id: 'byte-and',
    group: 'data',
    label: 'Byte AND',
    detail: 'AND two byte strings. The compiler emits OpAnd.',
    contractName: 'BytesAnd',
    entryName: 'spend',
    params: [{ type: 'byte[]', name: 'a' }, { type: 'byte[]', name: 'b' }],
    lines: ['require((a & b).length == a.length);'],
  },
  {
    id: 'blake2b-keyed',
    group: 'data',
    label: 'Keyed BLAKE2b',
    detail: 'BLAKE2b of the revealed bytes with a key. The compiler emits OpBlake2bWithKey.',
    contractName: 'Keyed',
    entryName: 'spend',
    params: [{ type: 'byte[]', name: 'data' }, { type: 'byte[]', name: 'key' }],
    lines: ['require(blake2bWithKey(data, key).length == 32);'],
  },
  {
    id: 'blake3-keyed',
    group: 'data',
    label: 'Keyed BLAKE3',
    detail: 'BLAKE3 of the revealed bytes with a 32-byte key. The compiler emits OpBlake3WithKey.',
    contractName: 'Keyed3',
    entryName: 'spend',
    params: [{ type: 'byte[]', name: 'data' }, { type: 'byte[32]', name: 'key' }],
    lines: ['require(blake3WithKey(data, key).length == 32);'],
  },
  {
    id: 'ecdsa',
    group: 'keys',
    label: 'ECDSA signature',
    detail: 'An ECDSA signature over a 33-byte key. The compiler emits OpCheckSigECDSA.',
    contractName: 'Ecdsa',
    entryName: 'spend',
    params: [{ type: 'sig', name: 'signature' }, { type: 'byte[33]', name: 'publicKey' }],
    lines: ['require(checkSigEcdsa(signature, publicKey));'],
  },
  {
    id: 'negate',
    group: 'logic',
    label: 'Negate',
    detail: 'Negate a number. The compiler emits OpNegate.',
    contractName: 'Neg',
    entryName: 'spend',
    lines: ['require(-1 == -1);'],
  },
  {
    id: 'pack-int',
    group: 'data',
    label: 'Pack an integer',
    detail: 'Pack the number 5 into 2 bytes. The compiler emits OpNum2Bin.',
    contractName: 'Pack',
    entryName: 'spend',
    lines: ['require(OpNum2Bin(5, 2).length == 2);'],
  },
  {
    id: 'outpoint-id',
    group: 'tx',
    label: 'Outpoint id',
    detail: 'The first input outpoint id is 32 bytes. The compiler emits OpOutpointTxId.',
    contractName: 'Outpoint',
    entryName: 'spend',
    lines: ['require(OpOutpointTxId(0).length == 32);'],
  },
  {
    id: 'second-path',
    group: 'paths',
    label: 'Another way out',
    mode: 'entry',
    detail: 'A second spend path that opens at a DAA score.',
    contractName: 'Paths',
    entryName: 'later',
    fields: [{ id: 'score', label: 'Opens at DAA', default: '520000000', kind: 'int', min: 1, max: 499999999999, help: '864000 DAA is about one day at 10 blocks per second.' }],
    lines: ['require(tx.daa >= {{score}});'],
  },
  {
    id: 'aged-path',
    group: 'paths',
    label: 'After it ages',
    mode: 'entry',
    detail: 'A second spend path that opens after this many DAA.',
    contractName: 'Aged',
    entryName: 'aged',
    fields: [{ id: 'age', label: 'Age in DAA', default: '864000', kind: 'int', min: 1, max: 4294967295, help: 'About 864000 is one day.' }],
    lines: ['require(this.ageDaa >= {{age}});'],
  },
  {
    id: 'signed-path',
    group: 'paths',
    label: 'A signed path',
    mode: 'entry',
    detail: 'Another entry. One signature opens it. Pair it with a time path when the coin should also open later.',
    contractName: 'SignedPath',
    entryName: 'move',
    fields: [{ id: 'entry', label: 'Entry name', default: 'move', kind: 'name' }],
    params: [{ type: 'sig', name: 's' }, { type: 'pubkey', name: 'owner' }],
    lines: ['require(checkSig(s, owner));'],
  },
  {
    id: 'several-coins',
    group: 'tx',
    label: 'Several coins',
    detail: 'This many inputs, and outputs that add up to those inputs. A fee percent stays in the second output. The first output keeps the rest. This checks those amounts. It does not divide the first output among a list of winners. A miner fee needs an input this count does not include.',
    contractName: 'Several',
    entryName: 'spend',
    fields: [
      { id: 'count', label: 'Inputs', default: '2', kind: 'int', min: 2, max: 8 },
      { id: 'fee', label: 'Fee percent', default: '2', kind: 'int', min: 0, max: 99, help: '0 keeps the whole sum in one output. 2 leaves 2 percent in the second output.' },
    ],
    derive(values) {
      const n = Number(values.count);
      const parts = [];
      for (let i = 0; i < n; i += 1) parts.push(`tx.inputs[${i}].value`);
      return { sum: parts.join(' + '), keep: String(100 - Number(values.fee)) };
    },
    lines: [
      'require(tx.inputs.length == {{count}});',
      'if ({{keep}} == 100) {',
      '    require(tx.outputs.length == 1);',
      '    require(tx.outputs[0].value == ({{sum}}));',
      '} else {',
      '    require(tx.outputs.length == 2);',
      '    require(tx.outputs[0].value * 100 == ({{sum}}) * {{keep}});',
      '    require(tx.outputs[0].value + tx.outputs[1].value == ({{sum}}));',
      '}',
    ],
  },
  {
    id: 'logic-not',
    group: 'logic',
    label: 'Not',
    detail: 'Require that 1 is not 0. The compiler emits OpNot.',
    contractName: 'NotBool',
    entryName: 'spend',
    lines: ['require(!(1 == 0));'],
  },
  {
    id: 'tx-locktime',
    group: 'time',
    label: 'Lock time',
    detail: 'Read the transaction lock time. The compiler emits OpTxLockTime.',
    contractName: 'LockTime',
    entryName: 'spend',
    lines: ['require(OpTxLockTime() >= 0);'],
  },
  {
    id: 'tx-gas',
    group: 'tx',
    label: 'Transaction gas',
    detail: 'Read the transaction gas field. The compiler emits OpTxGas.',
    contractName: 'TxGas',
    entryName: 'spend',
    lines: ['require(OpTxGas() >= 0);'],
  },
  {
    id: 'payload-len',
    group: 'tx',
    label: 'Payload length',
    detail: 'Read how many bytes the payload carries. The compiler emits OpTxPayloadLen.',
    contractName: 'PayloadLen',
    entryName: 'spend',
    lines: ['require(OpTxPayloadLen() >= 0);'],
  },
  {
    id: 'subnet-id',
    group: 'tx',
    label: 'Subnet id',
    detail: 'The subnet id is 20 bytes. The compiler emits OpTxSubnetId.',
    contractName: 'SubnetId',
    entryName: 'spend',
    lines: ['require(OpTxSubnetId().length == 20);'],
  },
  {
    id: 'outpoint-index',
    group: 'tx',
    label: 'Outpoint index',
    detail: 'Read input 0 outpoint index. The compiler emits OpOutpointIndex.',
    contractName: 'OutpointIndex',
    entryName: 'spend',
    lines: ['require(OpOutpointIndex(0) >= 0);'],
  },
  {
    id: 'sigscript-len',
    group: 'tx',
    label: 'Signature script length',
    detail: 'Read the length of input 0 signature script. The compiler emits OpTxInputScriptSigLen.',
    contractName: 'SigScriptLen',
    entryName: 'spend',
    lines: ['require(OpTxInputScriptSigLen(0) >= 0);'],
  },
  {
    id: 'input-seq',
    group: 'tx',
    label: 'Input sequence',
    detail: 'Input 0 sequence is 8 bytes. The compiler emits OpTxInputSeq.',
    contractName: 'InputSeq',
    entryName: 'spend',
    lines: ['require(OpTxInputSeq(0).length == 8);'],
  },
  {
    id: 'input-daa',
    group: 'time',
    label: 'Input DAA score',
    detail: 'Read the DAA score stored on input 0. The compiler emits OpTxInputDaaScore.',
    contractName: 'InputDaa',
    entryName: 'spend',
    lines: ['require(OpTxInputDaaScore(0) >= 0);'],
  },
  {
    id: 'coinbase-input',
    group: 'tx',
    label: 'Not a coinbase',
    detail: 'A coinbase input fails this entry. Any other input passes. The compiler emits OpTxInputIsCoinbase.',
    contractName: 'NotCoinbase',
    entryName: 'spend',
    lines: [
      'if (OpTxInputIsCoinbase(0)) {',
      '    require(1 == 0);',
      '} else {',
      '    require(1 == 1);',
      '}',
    ],
  },
  {
    id: 'auth-count',
    group: 'tx',
    label: 'Authorized output count',
    detail: 'Read how many outputs input 0 authorizes. The compiler emits OpAuthOutputCount.',
    contractName: 'AuthCount',
    entryName: 'spend',
    lines: ['require(OpAuthOutputCount(0) >= 0);'],
  },
  {
    id: 'auth-index',
    group: 'tx',
    label: 'Authorized output',
    detail: 'Read the first output index that input 0 authorizes. The compiler emits OpAuthOutputIdx.',
    contractName: 'AuthIndex',
    entryName: 'spend',
    lines: ['require(OpAuthOutputIdx(0, 0) >= 0);'],
  },
  {
    id: 'payload-slice',
    group: 'tx',
    label: 'Payload slice',
    detail: 'Read the first payload byte. The compiler emits OpTxPayloadSubstr.',
    contractName: 'PayloadSlice',
    entryName: 'spend',
    lines: ['require(OpTxPayloadSubstr(0, 1).length == 1);'],
  },
  {
    id: 'sigscript-slice',
    group: 'tx',
    label: 'Signature script slice',
    detail: 'Read an empty slice of input 0 signature script. The compiler emits OpTxInputScriptSigSubstr.',
    contractName: 'SigScriptSlice',
    entryName: 'spend',
    lines: ['require(OpTxInputScriptSigSubstr(0, 0, 0).length == 0);'],
  },
  {
    id: 'byte-or',
    group: 'data',
    label: 'Byte OR',
    detail: 'OR two byte strings. The compiler emits OpOr.',
    contractName: 'BytesOr',
    entryName: 'spend',
    params: [{ type: 'byte[]', name: 'a' }, { type: 'byte[]', name: 'b' }],
    lines: ['require((a | b).length == a.length);'],
  },
  {
    id: 'byte-xor',
    group: 'data',
    label: 'Byte XOR',
    detail: 'XOR two byte strings. The compiler emits OpXor.',
    contractName: 'BytesXor',
    entryName: 'spend',
    params: [{ type: 'byte[]', name: 'a' }, { type: 'byte[]', name: 'b' }],
    lines: ['require((a ^ b).length == a.length);'],
  },
  {
    id: 'unpack-int',
    group: 'data',
    label: 'Unpack an integer',
    detail: 'Read an integer from the revealed bytes. The compiler emits OpBin2Num.',
    contractName: 'Unpack',
    entryName: 'spend',
    params: [{ type: 'byte[]', name: 'raw' }],
    lines: ['require(OpBin2Num(raw) >= 0);'],
  },
  {
    id: 'seq-commit',
    group: 'data',
    label: 'Sequence commitment',
    detail: 'Commit to one 32-byte block id. The compiler emits OpChainblockSeqCommit. This page does not fund the address.',
    contractName: 'SeqCommit',
    entryName: 'spend',
    lines: [
      'byte[32] block = byte[32](0x1111111111111111111111111111111111111111111111111111111111111111);',
      'require(OpChainblockSeqCommit(block).length == 32);',
    ],
  },
  {
    id: 'msg-sig',
    group: 'keys',
    label: 'Signature over a message',
    detail: 'A data signature over a fixed 32-byte message. The compiler emits OpCheckSigFromStack.',
    contractName: 'MsgSig',
    entryName: 'spend',
    params: [{ type: 'datasig', name: 'signature' }, { type: 'pubkey', name: 'owner' }],
    lines: ['require(checkMsgSig(signature, byte[32](0x1111111111111111111111111111111111111111111111111111111111111111), owner));'],
  },
  {
    id: 'msg-sig-ecdsa',
    group: 'keys',
    label: 'ECDSA over a message',
    detail: 'An ECDSA data signature over a fixed 32-byte message and a 33-byte key. The compiler emits OpCheckSigFromStackECDSA.',
    contractName: 'MsgSigEcdsa',
    entryName: 'spend',
    params: [{ type: 'datasig', name: 'signature' }, { type: 'byte[33]', name: 'publicKey' }],
    lines: ['require(checkMsgSigEcdsa(signature, byte[32](0x1111111111111111111111111111111111111111111111111111111111111111), publicKey));'],
  },
  {
    id: 'bool-flag',
    group: 'logic',
    label: 'Must be false',
    detail: 'The spend must pass false. The compiler emits Op0NotEqual.',
    contractName: 'BoolFlag',
    entryName: 'spend',
    params: [{ type: 'bool', name: 'flag' }],
    lines: ['require(flag == false);'],
  },
  {
    id: 'template-hash',
    group: 'data',
    label: 'Script pattern hash',
    detail: 'Hash a script prefix and a script suffix. The compiler emits OpBlake3. This page does not fund the address.',
    contractName: 'TemplateHash',
    entryName: 'spend',
    params: [{ type: 'byte[]', name: 'prefix' }, { type: 'byte[]', name: 'suffix' }],
    lines: ['require(templateHash(prefix, suffix).length == 32);'],
  },
  {
    id: 'older-int',
    group: 'logic',
    label: 'Replace the older number',
    detail: 'Set two numbers, then replace the older one. The compiler emits OpRot.',
    contractName: 'OlderInt',
    entryName: 'spend',
    lines: [
      'int a = 1;',
      'int b = 2;',
      'a = 3;',
      'require(a == 3);',
    ],
  },
  {
    id: 'buried-int',
    group: 'logic',
    label: 'Replace a buried number',
    detail: 'Set three numbers, then replace the oldest. The compiler emits OpRoll.',
    contractName: 'BuriedInt',
    entryName: 'spend',
    lines: [
      'int a = 1;',
      'int b = 2;',
      'int c = 3;',
      'a = 4;',
      'require(a == 4);',
    ],
  },
  {
    id: 'pair-swap',
    group: 'logic',
    label: 'Swap two pairs',
    detail: 'Four numbers take one path that rewrites the first two. The compiler emits Op2Swap to line the paths back up.',
    contractName: 'PairSwap',
    entryName: 'spend',
    lines: [
      'int a = 1;',
      'int b = 2;',
      'int c = 3;',
      'int d = 4;',
      'if (a == 1) {',
      '    a = 5;',
      '    b = 6;',
      '}',
      'require(b > 0);',
    ],
  },
  {
    id: 'six-rotate',
    group: 'logic',
    label: 'Rotate six numbers',
    detail: 'Six numbers take one path that rewrites the first two. The compiler emits Op2Rot to line the paths back up.',
    contractName: 'SixRotate',
    entryName: 'spend',
    lines: [
      'int a = 1;',
      'int b = 2;',
      'int c = 3;',
      'int d = 4;',
      'int e = 5;',
      'int f = 6;',
      'if (a == 1) {',
      '    a = 7;',
      '    b = 8;',
      '}',
      'require(a > 0);',
    ],
  },
  {
    id: 'alt-stack',
    group: 'logic',
    label: 'Park one number',
    detail: 'Four numbers take one path that rewrites the oldest. The other path keeps declaration order. The compiler emits OpToAltStack and OpFromAltStack.',
    contractName: 'AltStack',
    entryName: 'spend',
    lines: [
      'int a = 1;',
      'int b = 2;',
      'int c = 3;',
      'int d = 4;',
      'if (a == 1) {',
      '    a = 5;',
      '} else {',
      '    // Declaration order stays.',
      '}',
      'require(a > 0);',
    ],
  },
  {
    id: 'output-script',
    group: 'tx',
    label: 'Output script',
    detail: 'Read output 0 locking script. The compiler emits OpTxOutputSpk. This page does not send KAS.',
    contractName: 'OutputScript',
    entryName: 'spend',
    lines: [
      'byte[] lock = tx.outputs[0].scriptPubKey;',
      'require(lock.length == 0);',
    ],
  },
  {
    id: 'input-script',
    group: 'tx',
    label: 'Input script',
    detail: 'Read input 0 locking script. The compiler emits OpTxInputSpk. This page does not send KAS.',
    contractName: 'InputScript',
    entryName: 'spend',
    lines: [
      'byte[] lock = tx.inputs[0].scriptPubKey;',
      'require(lock.length == 0);',
    ],
  },
  {
    id: 'output-script-len',
    group: 'tx',
    label: 'Output script length',
    detail: 'Read the length of output 0 locking script. The compiler emits OpTxOutputSpkLen. This page does not send KAS.',
    contractName: 'OutputScriptLen',
    entryName: 'spend',
    lines: ['require(OpTxOutputSpkLen(0) >= 0);'],
  },
  {
    id: 'input-script-len',
    group: 'tx',
    label: 'Input script length',
    detail: 'Read the length of input 0 locking script. The compiler emits OpTxInputSpkLen. This page does not send KAS.',
    contractName: 'InputScriptLen',
    entryName: 'spend',
    lines: ['require(OpTxInputSpkLen(0) >= 0);'],
  },
  {
    id: 'output-script-slice',
    group: 'tx',
    label: 'Output script slice',
    detail: 'Read an empty slice of output 0 locking script. The compiler emits OpTxOutputSpkSubstr. This page does not send KAS.',
    contractName: 'OutputScriptSlice',
    entryName: 'spend',
    lines: ['require(OpTxOutputSpkSubstr(0, 0, 0).length == 0);'],
  },
  {
    id: 'input-script-slice',
    group: 'tx',
    label: 'Input script slice',
    detail: 'Read an empty slice of input 0 locking script. The compiler emits OpTxInputSpkSubstr. This page does not send KAS.',
    contractName: 'InputScriptSlice',
    entryName: 'spend',
    lines: ['require(OpTxInputSpkSubstr(0, 0, 0).length == 0);'],
  },
  {
    id: 'groth16-byte',
    group: 'data',
    label: 'Historical Groth16 byte',
    detail: 'Historical inspection only. Kaspa discourages new use of OpZkPrecompile. A compile is not a checked proof. This page does not build one and does not send KAS.',
    contractName: 'Groth16Byte',
    entryName: 'spend',
    params: [
      { type: 'byte[]', name: 'verifyingKey' },
      { type: 'byte[]', name: 'proof' },
      { type: 'byte[32]', name: 'publicInput' },
    ],
    lines: ['g16.verify(verifyingKey, proof, publicInput);'],
  },
  {
    id: 'ticket-draw',
    group: 'paths',
    label: '1,000 ticket draw',
    detail: 'Closed. This compiler cannot emit this script, and this page does not take a ticket.',
    contractName: 'TicketDraw',
    entryName: 'spend',
    lines: [],
  },
]);

function renderEntry(fn, entryName = fn.entryName) {
  const params = (fn.params || []).map((p) => `${p.type} ${p.name}`).join(', ');
  const lines = (fn.lines || []).map((line) => `        ${line}`).join('\n');
  return `    entry ${entryName}(${params}) {\n${lines}\n    }`;
}

export function renderContract(fn) {
  const ctor = (fn.ctor || []).map((p) => `${p.type} ${p.name}`).join(', ');
  const pre = fn.prelude || '';
  return `${PRAGMA}contract ${fn.contractName}(${ctor}) {\n${pre}${renderEntry(fn)}\n}\n`;
}

function parseParams(list) {
  return String(list || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = part.match(/^(.*\S)\s+(\w+)$/);
      return match ? { type: match[1], name: match[2] } : null;
    })
    .filter(Boolean);
}

function mergeParamList(existingText, needed) {
  const have = parseParams(existingText);
  const names = new Set(have.map((p) => p.name));
  const rename = {};
  const add = [];
  for (const param of needed || []) {
    const current = have.find((item) => item.name === param.name);
    if (current && current.type === param.type) continue;
    if (current) {
      let name = `${param.name}2`;
      while (names.has(name)) name += 'x';
      rename[param.name] = name;
      add.push({ type: param.type, name });
      names.add(name);
      continue;
    }
    add.push(param);
    names.add(param.name);
  }
  return {
    suffix: add.length ? (existingText.trim() ? ', ' : '') + add.map((p) => `${p.type} ${p.name}`).join(', ') : '',
    rename,
  };
}

function applyRename(line, rename) {
  return Object.entries(rename).reduce(
    (text, [from, to]) => text.replace(new RegExp(`\\b${from}\\b`, 'g'), to),
    line,
  );
}

// Keep source offsets exact. A brace, declaration or example inside a
// comment or a quoted literal must never become the target of an edit.
function codeOnly(source) {
  const hidden = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\\r\n])*(?:"|(?=[\r\n]|$))/g;
  return source.replace(hidden, (part) => part.replace(/[^\r\n]/g, ' '));
}

function findEntries(source) {
  const code = codeOnly(source);
  const re = /(?<![\w])entry\s+(\w+)\s*\(([^)]*)\)\s*\{/g;
  const found = [];
  let match = re.exec(code);
  while (match) {
    const open = match.index + match[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let i = open; i < source.length; i += 1) {
      if (code[i] === '{') depth += 1;
      else if (code[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close >= 0) {
      found.push({
        name: match[1],
        params: match[2],
        paramsEnd: match.index + match[0].indexOf(')'),
        headerStart: match.index,
        headerEnd: match.index + match[0].length,
        close,
      });
    }
    match = re.exec(code);
  }
  return found;
}

function mergeCtor(source, ctor) {
  if (!ctor || !ctor.length) return source;
  const match = codeOnly(source).match(/\bcontract\s+\w+\s*\(([^)]*)\)/);
  if (!match) return source;
  const { suffix } = mergeParamList(match[1], ctor);
  const end = match.index + match[0].length - 1;
  return source.slice(0, end) + suffix + source.slice(end);
}

function mergePrelude(source, prelude) {
  if (!prelude) return source;
  const token = prelude.trim();
  const code = codeOnly(source);
  if (!token || code.includes(token)) return source;
  const match = code.match(/(?<![\w])entry\s+\w+\s*\(/);
  if (!match) return source;
  return source.slice(0, match.index) + prelude + source.slice(match.index);
}

// Only an unconditional statement at entry depth can satisfy a rule.
// A similar line inside a branch may never run.
function missingLines(body, lines) {
  const statements = new Set();
  const normalize = (text) => codeOnly(text).replace(/\s+/g, ' ').trim();
  const code = normalize(body);
  const block = lines.some((line) => !line.endsWith(';')) ? normalize(lines.join('\n')) : '';
  let start = 0;
  let depth = 0;
  for (let i = 0; i < code.length; i += 1) {
    if (block && !depth && i === start && code.startsWith(block, i)) return [];
    if (code[i] === '{') depth += 1;
    if (code[i] === '}') {
      depth -= 1;
      if (depth === 0) start = i + (code[i + 1] === ' ' ? 2 : 1);
    }
    if (!depth && code[i] === ';') {
      statements.add(code.slice(start, i + 1).trim());
      start = i + (code[i + 1] === ' ' ? 2 : 1);
    }
  }
  // Treat generated branches as a unit. A heading alone is not a rule.
  return block ? lines : lines.filter((line) => !statements.has(line.trim()));
}

function insertLines(source, entry, lines) {
  const body = source.slice(entry.headerEnd, entry.close);
  const fresh = missingLines(body, lines);
  if (!fresh.length) return source;
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const header = source.slice(source.lastIndexOf('\n', entry.headerStart) + 1, entry.headerStart);
  const indent = header.trim() ? '    ' : header;
  const inner = body.match(/\n([ \t]+)\S/)?.[1] || indent + (indent.endsWith('\t') ? '\t' : '    ');
  const chunk = fresh.map((line) => inner + line).join(newline);
  const close = body.match(/\n([ \t]*)$/);
  if (close) {
    const at = entry.close - close[1].length;
    return source.slice(0, at) + chunk + newline + source.slice(at);
  }
  const compact = body.trim() ? newline + inner + body.trim() : '';
  const before = body.includes('\n') ? body.trimEnd() : compact;
  return source.slice(0, entry.headerEnd) + before + newline + chunk + newline + indent + source.slice(entry.close);
}

function addToLastEntry(source, fn) {
  let next = mergeCtor(source, fn.ctor);
  next = mergePrelude(next, fn.prelude);
  const entries = findEntries(next);
  const entry = entries[entries.length - 1];
  if (!entry) return `${next.trimEnd()}\n\n${renderContract(fn)}`;
  const merged = mergeParamList(entry.params, fn.params);
  // Splice additions into the original header to preserve parameter comments.
  const { suffix } = merged;
  next = next.slice(0, entry.paramsEnd) + suffix + next.slice(entry.paramsEnd);
  const target = { ...entry, headerEnd: entry.headerEnd + suffix.length, close: entry.close + suffix.length };
  const lines = (fn.lines || []).map((line) => applyRename(line, merged.rename));
  return insertLines(next, target, lines);
}

function freshEntryName(source, base) {
  const taken = (name) => new RegExp(`(?<![\\w])entry\\s+${name}\\s*\\(`).test(source);
  if (!taken(base)) return base;
  for (let n = 2; n < 8; n += 1) {
    if (!taken(`${base}${n}`)) return `${base}${n}`;
  }
  return '';
}

function addEntry(source, fn) {
  const code = codeOnly(source);
  const name = freshEntryName(code, fn.entryName);
  if (!name) return source;
  const block = renderEntry(fn, name);
  const close = code.lastIndexOf('}');
  if (close < 0) return `${source.trimEnd()}\n\n${renderContract(fn)}`;
  return `${source.slice(0, close)}\n${block}\n${source.slice(close)}`;
}

function kasToSompi(text) {
  if (!/^\d+(?:\.\d{1,8})?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  if (whole.length > 10) return null;
  const sompi = BigInt(whole) * 100000000n + BigInt(frac.padEnd(8, '0'));
  if (sompi <= 0n || sompi > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return sompi.toString();
}

/** Check the fill-in values for a rule. Missing values use the defaults. */
export function resolveBuildValues(fn, input) {
  const values = {};
  for (const field of fn.fields || []) {
    const typed = input && input[field.id] != null ? String(input[field.id]).trim() : '';
    const raw = typed === '' ? String(field.default) : typed;
    if (field.kind === 'hex32') {
      const hex = raw.replace(/^0x/i, '').toLowerCase();
      if (/^1{64}$/.test(hex)) {
        return { ok: false, error: `${field.label} must be the real 32-byte image, not a placeholder of ones.` };
      }
      if (!/^[0-9a-f]{64}$/.test(hex)) {
        return { ok: false, error: `${field.label} must be 64 hex characters.` };
      }
      values[field.id] = hex;
      continue;
    }
    if (field.kind === 'name') {
      const name = raw.trim();
      if (!/^[A-Za-z][A-Za-z0-9]{0,16}$/.test(name)) {
        return { ok: false, error: `${field.label} must be a name of letters and digits.` };
      }
      values[field.id] = name;
      continue;
    }
    if (field.kind === 'kas') {
      const sompi = kasToSompi(raw);
      if (sompi == null) {
        return { ok: false, error: `${field.label} must be a KAS amount with at most 8 decimal places.` };
      }
      values[field.id] = sompi;
      continue;
    }
    if (!/^\d+$/.test(raw)) {
      return { ok: false, error: `${field.label} must be a whole number.` };
    }
    const n = Number(raw);
    const low = field.min != null && n < field.min;
    const high = field.max != null && n > field.max;
    if (!Number.isSafeInteger(n) || low || high) {
      const bounds = field.min != null && field.max != null ? ` from ${field.min} to ${field.max}` : '';
      return { ok: false, error: `${field.label} must be a whole number${bounds}.` };
    }
    values[field.id] = String(n);
  }
  if (typeof fn.derive === 'function') Object.assign(values, fn.derive(values));
  if (values.low != null && values.high != null && Number(values.high) <= Number(values.low)) {
    return { ok: false, error: 'Less than must be above Greater than.' };
  }
  return { ok: true, values };
}

function substitute(text, values) {
  return String(text || '').replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (token, key) => (
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : token
  ));
}

export function fillFunction(fn, input) {
  const resolved = resolveBuildValues(fn, input);
  if (!resolved.ok) return resolved;
  const next = {
    ...fn,
    lines: (fn.lines || []).map((line) => substitute(line, resolved.values)),
    prelude: fn.prelude ? substitute(fn.prelude, resolved.values) : fn.prelude,
  };
  if (resolved.values.entry) next.entryName = resolved.values.entry;
  return { ok: true, fn: next };
}

/** Put `id` into `source`. An empty buffer becomes that contract. */
export function applyBuildFunction(source, id, input) {
  if (id === 'ticket-draw') return DRAW_SOURCE;
  // The signature rule's result settings: signers attest to a value the covenant reads.
  if (id === 'oracle' && input?.resolution?.attest === 'value') {
    const r = applyResolution(source, input.resolution);
    return r.ok ? r.source : String(source || '');
  }
  const raw = BUILD_FUNCTIONS.find((item) => item.id === id);
  if (!raw) return String(source || '');
  const filled = fillFunction(raw, input);
  if (!filled.ok) return String(source || '');
  const fn = filled.fn;
  const src = String(source || '');
  if (!src.trim()) return renderContract(fn);
  const code = codeOnly(src);
  const hasContract = /\bcontract\s+\w+\s*\(/.test(code);
  const hasEntry = /(?<![\w])entry\s+\w+\s*\(/.test(code);
  if (!hasContract || !hasEntry) return `${src.trimEnd()}\n\n${renderContract(fn)}`;
  if (fn.mode === 'entry') return addEntry(src, fn);
  return addToLastEntry(src, fn);
}
