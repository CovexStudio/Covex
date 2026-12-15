// ruleFamilies.js (grokbot3, release 2, owner t235). Build shows a few families of rules instead
// of a hundred cards. A family holds a handful of rules; a rule has options, and each full set of
// options names exactly one Build function (buildFunctions.js), so what compiles is unchanged.
// Plain copy here; opcode names stay in an optional detail line read from the palette.
import { BUILD_FUNCTIONS } from './buildFunctions.js';

const o = (id, label) => ({ id, label });
const v = (fn, pick) => ({ fn, pick });

export const RULE_FAMILIES = Object.freeze([
  {
    id: 'signatures',
    label: 'Signatures',
    blurb: 'Who has to sign before the coin moves.',
    rules: [
      {
        id: 'signature',
        label: 'Signature',
        blurb: 'A key has to sign the spend. An oracle or attester is just a fixed outside key.',
        axes: [
          { id: 'who', label: 'Who signs', options: [o('given', 'A key given at the spend'), o('fixed', 'A fixed key'), o('outside', 'An oracle or attester'), o('either', 'Either of two keys'), o('either-fixed', 'Either of two fixed keys'), o('both', 'Both of two keys'), o('one-of-3', 'One of three fixed keys'), o('two-of-3', 'Two of three fixed keys'), o('all-3', 'All three fixed keys')] },
          { id: 'scheme', label: 'Scheme', options: [o('schnorr', 'Schnorr'), o('ecdsa', 'ECDSA')] },
          { id: 'signed', label: 'What is signed', options: [o('tx', 'The transaction'), o('msg', 'A fixed message')] },
        ],
        variants: [
          v('signature', { who: 'given', scheme: 'schnorr', signed: 'tx' }),
          v('ecdsa', { who: 'given', scheme: 'ecdsa', signed: 'tx' }),
          v('msg-sig', { who: 'given', scheme: 'schnorr', signed: 'msg' }),
          v('msg-sig-ecdsa', { who: 'given', scheme: 'ecdsa', signed: 'msg' }),
          v('owner', { who: 'fixed', scheme: 'schnorr', signed: 'tx' }),
          v('oracle', { who: 'outside', scheme: 'schnorr', signed: 'tx' }),
          v('either', { who: 'either', scheme: 'schnorr', signed: 'tx' }),
          v('either-fixed', { who: 'either-fixed', scheme: 'schnorr', signed: 'tx' }),
          v('both', { who: 'both', scheme: 'schnorr', signed: 'tx' }),
          v('any-of-3', { who: 'one-of-3', scheme: 'schnorr', signed: 'tx' }),
          v('two-of-3', { who: 'two-of-3', scheme: 'schnorr', signed: 'tx' }),
          v('all-of-3', { who: 'all-3', scheme: 'schnorr', signed: 'tx' }),
        ],
      },
    ],
  },
  {
    id: 'time',
    label: 'Time and ways out',
    blurb: 'When a path opens, and a second way to spend.',
    rules: [
      {
        id: 'opens',
        label: 'Opens later',
        blurb: 'This path only opens once enough time has passed.',
        axes: [{ id: 'when', label: 'When', options: [o('at', 'At a DAA score'), o('aged', 'After the coin has aged')] }],
        variants: [v('deadline', { when: 'at' }), v('age', { when: 'aged' })],
      },
      {
        id: 'way-out',
        label: 'Another way out',
        blurb: 'A second spend path, so the coin is never stuck.',
        axes: [{ id: 'how', label: 'Opens', options: [o('at', 'At a DAA score'), o('aged', 'After it ages'), o('signed', 'With one signature')] }],
        variants: [v('second-path', { how: 'at' }), v('aged-path', { how: 'aged' }), v('signed-path', { how: 'signed' })],
      },
      {
        id: 'read-time',
        label: 'Read a time field',
        blurb: 'Read a time value from the spend, to compare it yourself.',
        axes: [{ id: 'field', label: 'Field', options: [o('locktime', 'Lock time'), o('input-daa', 'Input DAA score')] }],
        variants: [v('tx-locktime', { field: 'locktime' }), v('input-daa', { field: 'input-daa' })],
      },
    ],
  },
  {
    id: 'amounts',
    label: 'Amounts and outputs',
    blurb: 'How much moves, and into how many outputs.',
    rules: [
      {
        id: 'output-count',
        label: 'Number of outputs',
        blurb: 'How many outputs the spend may have.',
        axes: [{ id: 'cmp', label: 'Rule', options: [o('exactly', 'Exactly'), o('at-most', 'At most'), o('at-least', 'At least'), o('one-of', 'One of two counts')] }],
        variants: [v('one-output', { cmp: 'exactly' }), v('at-most', { cmp: 'at-most' }), v('at-least', { cmp: 'at-least' }), v('either-count', { cmp: 'one-of' })],
      },
      {
        id: 'first-output',
        label: 'Amount of the first output',
        blurb: 'What the first output has to carry.',
        axes: [{ id: 'cmp', label: 'It must be', options: [o('exact', 'Exactly an amount'), o('min', 'At least an amount'), o('greater', 'More than an amount'), o('not', 'Anything but an amount'), o('same', 'The same as the input'), o('fee', 'The input minus a fee'), o('fraction', 'A fraction of the input'), o('at-most-fraction', 'At most a fraction'), o('divisible', 'Divisible by a number'), o('named', 'The number passed in')] }],
        variants: [
          v('exact', { cmp: 'exact' }), v('minimum', { cmp: 'min' }), v('greater', { cmp: 'greater' }), v('not-this', { cmp: 'not' }),
          v('same-value', { cmp: 'same' }), v('fee-left', { cmp: 'fee' }), v('exact-fraction', { cmp: 'fraction' }),
          v('arithmetic', { cmp: 'at-most-fraction' }), v('divisible', { cmp: 'divisible' }), v('named-amount', { cmp: 'named' }),
        ],
      },
      {
        id: 'output-at',
        label: 'Amount at an output number',
        blurb: 'Pick an output by number and set what it carries.',
        axes: [{ id: 'cmp', label: 'It must be', options: [o('exact', 'Exactly'), o('min', 'At least')] }],
        variants: [v('exact-at', { cmp: 'exact' }), v('output-at', { cmp: 'min' })],
      },
      {
        id: 'split',
        label: 'Split the coin',
        blurb: 'Divide the input across outputs.',
        axes: [{ id: 'how', label: 'How', options: [o('two', 'Two outputs'), o('three', 'Three outputs'), o('even', 'Two equal halves'), o('share', 'A fee share in the second'), o('pay-rest', 'An amount, then the rest'), o('room', 'Two, leaving room for a fee'), o('larger', 'Two, larger first'), o('keep', 'Two, keeping the full amount')] }],
        variants: [
          v('two-outputs', { how: 'two' }), v('three-outputs', { how: 'three' }), v('even', { how: 'even' }), v('share', { how: 'share' }),
          v('pay-rest', { how: 'pay-rest' }), v('fee-room', { how: 'room' }), v('larger-first', { how: 'larger' }), v('conserve', { how: 'keep' }),
        ],
      },
      {
        id: 'inputs',
        label: 'Inputs',
        blurb: 'What the spend takes in.',
        axes: [{ id: 'what', label: 'Rule', options: [o('count', 'Number of inputs'), o('index', 'This coin is input number'), o('min', 'Input carries at least'), o('several', 'Several coins merge'), o('no-coinbase', 'Not a coinbase input')] }],
        variants: [v('one-input', { what: 'count' }), v('input-index', { what: 'index' }), v('input-at-least', { what: 'min' }), v('several-coins', { what: 'several' }), v('coinbase-input', { what: 'no-coinbase' })],
      },
    ],
  },
  {
    id: 'choices',
    label: 'Choices and numbers',
    blurb: 'Let the spender pick a path, and limit the numbers they pass.',
    rules: [
      {
        id: 'choose',
        label: 'Choose a path',
        blurb: 'A value passed with the spend picks what happens.',
        axes: [{ id: 'by', label: 'Chosen by', options: [o('two', 'A number, two choices'), o('three', 'A number, three choices'), o('yes-no', 'Yes or no')] }],
        variants: [v('branch', { by: 'two' }), v('else-if', { by: 'three' }), v('bool-path', { by: 'yes-no' })],
      },
      {
        id: 'limit',
        label: 'Limit a number',
        blurb: 'Bound the number the spender passes.',
        axes: [{ id: 'how', label: 'Rule', options: [o('max', 'An upper limit'), o('between', 'Between two values'), o('false', 'Must be false'), o('negate', 'Negate it'), o('not', 'Logical not')] }],
        variants: [v('constant', { how: 'max' }), v('range', { how: 'between' }), v('bool-flag', { how: 'false' }), v('negate', { how: 'negate' }), v('logic-not', { how: 'not' })],
      },
      {
        id: 'reorder',
        label: 'Rearrange numbers',
        blurb: 'Rewrite a few numbers in place. For hand tuned scripts.',
        axes: [{ id: 'how', label: 'Move', options: [o('older', 'Replace the older of two'), o('buried', 'Replace the oldest of three'), o('pairs', 'Swap two pairs'), o('six', 'Rotate six'), o('park', 'Park one aside')] }],
        variants: [v('older-int', { how: 'older' }), v('buried-int', { how: 'buried' }), v('pair-swap', { how: 'pairs' }), v('six-rotate', { how: 'six' }), v('alt-stack', { how: 'park' })],
      },
    ],
  },
  {
    id: 'data',
    label: 'Secrets and bytes',
    blurb: 'Reveal a secret, or check the bytes passed in.',
    rules: [
      {
        id: 'reveal',
        label: 'Reveal a secret',
        blurb: 'The spend must reveal bytes that hash to a value you set.',
        axes: [
          { id: 'hash', label: 'Hash', options: [o('blake2b', 'BLAKE2b'), o('sha256', 'SHA-256'), o('blake3', 'BLAKE3')] },
          { id: 'keyed', label: 'Key', options: [o('no', 'No key'), o('yes', 'With a key')] },
        ],
        variants: [
          v('blake2b', { hash: 'blake2b', keyed: 'no' }), v('sha256', { hash: 'sha256', keyed: 'no' }), v('blake3', { hash: 'blake3', keyed: 'no' }),
          v('blake2b-keyed', { hash: 'blake2b', keyed: 'yes' }), v('blake3-keyed', { hash: 'blake3', keyed: 'yes' }),
        ],
      },
      {
        id: 'bytes',
        label: 'Check bytes',
        blurb: 'Rules on the bytes passed with the spend.',
        axes: [{ id: 'what', label: 'Rule', options: [o('equal', 'Two values match'), o('known', 'Exactly these 32 bytes'), o('length', 'Exact length'), o('slice', 'Keep a slice'), o('append', 'Append one item'), o('pack', 'Number to bytes'), o('unpack', 'Bytes to number')] }],
        variants: [v('equal-bytes', { what: 'equal' }), v('known-bytes', { what: 'known' }), v('byte-len', { what: 'length' }), v('slice', { what: 'slice' }), v('append-one', { what: 'append' }), v('pack-int', { what: 'pack' }), v('unpack-int', { what: 'unpack' })],
      },
      {
        id: 'bitwise',
        label: 'Combine bytes',
        blurb: 'Combine two byte strings bit by bit.',
        axes: [{ id: 'op', label: 'With', options: [o('and', 'AND'), o('or', 'OR'), o('xor', 'XOR')] }],
        variants: [v('byte-and', { op: 'and' }), v('byte-or', { op: 'or' }), v('byte-xor', { op: 'xor' })],
      },
    ],
  },
  {
    id: 'covenant',
    label: 'Covenant and state',
    blurb: 'Where the coin goes next, and what it may carry on.',
    rules: [
      {
        id: 'script',
        label: 'Read a locking script',
        blurb: 'Read where an output pays, or what an input was locked by.',
        axes: [
          { id: 'side', label: 'Of', options: [o('output', 'Output 0'), o('input', 'Input 0')] },
          { id: 'part', label: 'Part', options: [o('whole', 'The whole script'), o('length', 'Its length'), o('slice', 'A slice')] },
        ],
        variants: [
          v('output-script', { side: 'output', part: 'whole' }), v('output-script-len', { side: 'output', part: 'length' }), v('output-script-slice', { side: 'output', part: 'slice' }),
          v('input-script', { side: 'input', part: 'whole' }), v('input-script-len', { side: 'input', part: 'length' }), v('input-script-slice', { side: 'input', part: 'slice' }),
        ],
      },
      {
        id: 'authorized',
        label: 'Outputs this coin authorizes',
        blurb: 'Read which outputs the coin hands its rules to.',
        axes: [{ id: 'what', label: 'Read', options: [o('count', 'How many'), o('first', 'The first one')] }],
        variants: [v('auth-count', { what: 'count' }), v('auth-index', { what: 'first' })],
      },
      {
        id: 'commit',
        label: 'Commitments and proofs',
        blurb: 'Check a commitment or a proof. For advanced scripts.',
        axes: [{ id: 'what', label: 'Check', options: [o('pattern', 'A script pattern hash'), o('sequence', 'A sequence commitment'), o('groth16', 'A Groth16 proof')] }],
        variants: [v('template-hash', { what: 'pattern' }), v('seq-commit', { what: 'sequence' }), v('groth16-byte', { what: 'groth16' })],
      },
    ],
  },
  {
    id: 'fields',
    label: 'Transaction details',
    blurb: 'Read other fields of the spend.',
    rules: [
      {
        id: 'field',
        label: 'Read a field',
        blurb: 'Read one field of the spending transaction.',
        axes: [{ id: 'field', label: 'Field', options: [o('version', 'Version'), o('gas', 'Gas'), o('payload-len', 'Payload length'), o('payload', 'First payload byte'), o('subnet', 'Subnet id'), o('outpoint', 'Outpoint id'), o('outpoint-index', 'Outpoint index'), o('sigscript-len', 'Signature script length'), o('sigscript', 'Signature script slice'), o('sequence', 'Input sequence')] }],
        variants: [
          v('version', { field: 'version' }), v('tx-gas', { field: 'gas' }), v('payload-len', { field: 'payload-len' }), v('payload-slice', { field: 'payload' }),
          v('subnet-id', { field: 'subnet' }), v('outpoint-id', { field: 'outpoint' }), v('outpoint-index', { field: 'outpoint-index' }),
          v('sigscript-len', { field: 'sigscript-len' }), v('sigscript-slice', { field: 'sigscript' }), v('input-seq', { field: 'sequence' }),
        ],
      },
    ],
  },
]);

const byId = new Map(BUILD_FUNCTIONS.map((fn) => [fn.id, fn]));

/** The first variant's options: what a rule starts with. */
export function defaultPick(rule) {
  return { ...rule.variants[0].pick };
}

/** The Build function for a full set of options, or null when that combination does not exist. */
export function resolveRule(rule, pick) {
  const hit = rule.variants.find((x) => rule.axes.every((a) => x.pick[a.id] === pick[a.id]));
  return hit ? byId.get(hit.fn) || null : null;
}

/** Whether an option can be chosen next to the other current options. */
export function optionOpen(rule, pick, axisId, optionId) {
  return rule.variants.some((x) => x.pick[axisId] === optionId && rule.axes.every((a) => a.id === axisId || x.pick[a.id] === pick[a.id]));
}

/** Change one option, then move the others to the nearest combination that exists. */
export function choose(rule, pick, axisId, optionId) {
  const next = { ...pick, [axisId]: optionId };
  if (resolveRule(rule, next)) return next;
  const fit = rule.variants.find((x) => x.pick[axisId] === optionId);
  return fit ? { ...fit.pick } : pick;
}

/** The family and rule and options that write a given Build function. */
export function locate(fnId) {
  for (const family of RULE_FAMILIES) {
    for (const rule of family.rules) {
      const hit = rule.variants.find((x) => x.fn === fnId);
      if (hit) return { family, rule, pick: { ...hit.pick } };
    }
  }
  return null;
}

/** Plain copy: the function's detail without compiler wording. Opcodes go to the detail line. */
export function plainDetail(fn) {
  return String(fn?.detail || '')
    .replace(/\s*The compiler emits [^.]*\.(?:\s*This page [^.]*\.)?/g, '')
    .replace(/\s*This page does not [^.]*\./g, '')
    .replace(/\s*A compile is not a checked proof\./g, ' A compile does not check a proof.')
    .trim();
}

/** Search across families by plain words, labels and opcode names. */
export function searchRules(query, opcodesOf = () => []) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const out = [];
  for (const family of RULE_FAMILIES) {
    for (const rule of family.rules) {
      for (const x of rule.variants) {
        const fn = byId.get(x.fn);
        if (!fn) continue;
        const words = [rule.label, rule.blurb, fn.label, fn.detail, ...rule.axes.map((a) => a.options.find((op) => op.id === x.pick[a.id])?.label || ''), ...opcodesOf(fn.id)].join(' ').toLowerCase();
        if (words.includes(q)) { out.push({ family, rule, pick: { ...x.pick }, fn }); }
      }
    }
  }
  return out;
}
