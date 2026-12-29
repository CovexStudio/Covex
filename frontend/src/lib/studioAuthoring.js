import { stripComments } from './platform/stripComments.js';
// Studio authoring bench. Worktree only.
//
// A starter kit is compileable SilverScript plus bindings plus a preview.
// Palette clicks do not change deploy flags. This module does not shell out,
// does not stamp an engine check, and does not collect a key.

import ATLAS from '../generated/covenant-atlas.json';
import { displayedOpcodeName } from './studioOpcodeKit.js';
import { SILVERC_REFUSED } from './silvercPolicy.js';
import { ZK_COMMENT_REFUSAL, sourceHasProofCheck } from './zkProofGate.js';
import { LABEL_UNCHECKED, LABEL_VERIFIED, isExecVerified, parseExecArgs } from './execVerify.js';
import { BUILD_FUNCTIONS, BUILD_GROUPS, applyBuildFunction } from './buildFunctions.js';
import { compilingOpcodeButtons } from './buildOpcodeButtons.js';
import PALETTE_OPCODES from './buildPaletteOpcodes.json';

const ROWS = Object.freeze(ATLAS?.opcodes?.table || []);

export const CONTROL_TYPES = Object.freeze(['Button', 'Input', 'Select', 'TimerDisplay']);
export const ACTIONS = Object.freeze([
  'insert opcode',
  'insert template',
  'compile',
  'simulate',
  'construct spend',
  'open Recover link',
  'copy redeem hex',
]);
export const FORM_FIELDS = Object.freeze(['hex', 'address', 'amount']);
export const SPEND_HINTS = Object.freeze(['claim', 'simulate', 'construct']);

const FORM_FIELD_SET = new Set(FORM_FIELDS);
const SPEND_HINT_SET = new Set(SPEND_HINTS);
const BINDING_KEYS = new Set([
  'id',
  'type',
  'label',
  'action',
  'opcode_or_fragment',
  'form_fields',
  'spend_hint',
  'placeholder',
]);
const REJECTED_KEY = /^(seed|wif|mnemonic|privatekey|private_key|privkey|xprv)$/i;

export const EMPTY_PREVIEW = 'Nothing is compiled yet. Open a ready lock or write the contract.';
export const COPY_NOTICE = 'Copied the redeem hex.';
export const CONSTRUCT_NOTE = 'Construct only. Signing stays in your wallet. This page has no broadcast control.';
export const ORACLE_MISSING_LABEL = 'Oracle missing. This page refuses simulation and does not claim an engine check.';

export const AUTHORING_OPEN = Object.freeze([
  'An opcode with no production silverc rule stays refused. The reason is on data-reason and in the agent directions.',
  'Simulate posts to the existing exec route and does not shell out. A missing oracle stays a refusal. Preflight off is not an engine check.',
  'The unsigned plan lists the redeem and the witness placeholders. It does not call prepare_spend, it does not submit a fund, and it does not broadcast.',
]);

export const OFF_LIST = Object.freeze({
  whitelist: 'This bench does not offer that lock.',
  parimutuel_bid: 'This kind is recovery-only. New locks, joins and settlement broadcasts are disabled. Locked holders keep the CSV refund path.',
  winner_bound: 'Pay one named key is unavailable in this editor.',
  escrow_bound: 'An escrow that pays one of two named keys is unavailable in this editor.',
  keep: 'This bench does not offer that lock.',
  conditional_pool: 'This bench does not offer that lock.',
  zk_market_escrow: 'Parked. This bench does not build a proof.',
  zk_chess_event: 'Parked. This bench does not build a proof.',
});

export const OFF_LIST_IDS = Object.freeze(Object.keys(OFF_LIST));

export const HASHLOCK_SOURCE = `pragma silverscript ^0.1.0;

contract HashLock(pubkey owner) {
    entry spend(sig s, byte[] pre) {
        require(blake2b(pre) == byte[32](0x00b16f05a7e38769d6b350982478d2cc6a1017c0f972b2a7944cbea9d55d37a1));
        require(checkSig(s, owner));
    }
}
`;

export const TIMELOCK_SOURCE = `pragma silverscript ^0.1.0;

contract Vault(pubkey owner) {
    entry withdraw(sig s) {
        require(tx.daa >= 1000000);
        require(checkSig(s, owner));
    }
}
`;

export const HTLC_SOURCE = `pragma silverscript ^0.1.0;

contract Swap(pubkey sender, pubkey receiver) {
    entry claim(sig s, byte[] pre) {
        require(blake2b(pre) == byte[32](0xaaeef18662837b0ece29884eb3ca95c29cc280932b4e57cf66c374a186bcae9f));
        require(checkSig(s, receiver));
    }
    entry refund(sig s) {
        require(tx.daa >= 2000000);
        require(checkSig(s, sender));
    }
}
`;

export const DEADMAN_SOURCE = `pragma silverscript ^0.1.0;

contract Quiet(pubkey owner, pubkey heir) {
    entry claim(sig s) {
        require(checkSig(s, owner));
    }
    entry inherit(sig s) {
        require(tx.daa >= 3000000);
        require(checkSig(s, heir));
    }
}
`;

export const BINARY_SOURCE = `pragma silverscript ^0.1.0;

contract Binary(pubkey winnerA, pubkey winnerB, pubkey refundKey) {
    entry outcomeA(sig s, byte[] pre) {
        require(blake2b(pre) == byte[32](0xd3833d5d49d88111c1d734463e6f70cc7e13b81f54e4a78812a95a56998650d3));
        require(checkSig(s, winnerA));
    }
    entry outcomeB(sig s, byte[] pre) {
        require(blake2b(pre) == byte[32](0x96a349dbca35d9c643af3475a5bba7036459775494dda628d51182d5565ee761));
        require(checkSig(s, winnerB));
    }
    entry refund(sig s) {
        require(this.ageDaa >= 144);
        require(checkSig(s, refundKey));
    }
}
`;

const SINGLESIG_SOURCE = `pragma silverscript ^0.1.0;

contract Owned(pubkey owner) {
    entry spend(sig s) {
        require(checkSig(s, owner));
    }
}
`;

export const CHANNEL_SOURCE = `pragma silverscript ^0.1.0;

contract Channel(pubkey p1, pubkey p2) {
    entry coop(sig sa, sig sb) {
        require(checkSig(sa, p1));
        require(checkSig(sb, p2));
    }
    entry timeout(sig s) {
        require(tx.daa >= 5000);
        require(checkSig(s, p1));
    }
}
`;

export const RELATIVE_SOURCE = `pragma silverscript ^0.1.0;

contract Relative(pubkey owner) {
    entry withdraw(sig s) {
        require(this.ageDaa >= 100);
        require(checkSig(s, owner));
    }
}
`;

function rowOf(spec) {
  return Object.freeze({
    id: spec.id,
    type: spec.type,
    label: spec.label,
    action: spec.action,
    opcode_or_fragment: spec.opcode_or_fragment,
    form_fields: Object.freeze([...(spec.form_fields || [])]),
    spend_hint: spec.spend_hint,
    placeholder: spec.placeholder || '',
  });
}

function makeKit(spec) {
  return Object.freeze({
    id: spec.id,
    title: spec.title,
    plain: spec.plain,
    kind: spec.kind,
    source: spec.source,
    panelOrder: Object.freeze([...spec.panelOrder]),
    timerText: spec.timerText || '',
    selectOptions: Object.freeze([...(spec.selectOptions || [])]),
    bindings: Object.freeze(spec.bindings.map(rowOf)),
    primaryButtonId: spec.primaryButtonId,
  });
}

export const STARTER_KITS = Object.freeze([
  makeKit({
    id: 'hashlock',
    title: 'Hashlock claim page',
    plain: 'A secret and one signature open it.',
    kind: 'hashlock',
    source: HASHLOCK_SOURCE,
    panelOrder: ['preimage', 'claim', 'copy'],
    primaryButtonId: 'claim',
    bindings: [
      rowOf({
        id: 'preimage',
        type: 'Input',
        label: 'Preimage',
        action: 'construct spend',
        opcode_or_fragment: 'hashlock',
        form_fields: ['hex'],
        spend_hint: 'construct',
        placeholder: '<preimage>',
      }),
      rowOf({
        id: 'claim',
        type: 'Button',
        label: 'Construct the claim',
        action: 'construct spend',
        opcode_or_fragment: 'hashlock',
        form_fields: ['hex'],
        spend_hint: 'construct',
      }),
      rowOf({
        id: 'copy',
        type: 'Button',
        label: 'Copy redeem hex',
        action: 'copy redeem hex',
        opcode_or_fragment: 'hashlock',
        form_fields: [],
        spend_hint: 'claim',
      }),
    ],
  }),
  makeKit({
    id: 'timelock',
    title: 'Timelock unlock',
    plain: 'It opens after a score, with one signature.',
    kind: 'timelock',
    source: TIMELOCK_SOURCE,
    panelOrder: ['clock', 'unlock'],
    timerText: 'Sample lock in the script: tx.daa >= 1000000.',
    primaryButtonId: 'unlock',
    bindings: [
      rowOf({
        id: 'clock',
        type: 'TimerDisplay',
        label: 'Lock time',
        action: 'simulate',
        opcode_or_fragment: 'timelock',
        form_fields: [],
        spend_hint: 'simulate',
        placeholder: '<locktime>',
      }),
      rowOf({
        id: 'unlock',
        type: 'Button',
        label: 'Construct the spend',
        action: 'construct spend',
        opcode_or_fragment: 'timelock',
        form_fields: [],
        spend_hint: 'construct',
      }),
    ],
  }),
  makeKit({
    id: 'htlc',
    title: 'HTLC claim or refund',
    plain: 'A secret claims it. After a score, the sender can take it back.',
    kind: 'htlc',
    source: HTLC_SOURCE,
    panelOrder: ['preimage', 'amount', 'claim', 'refund'],
    primaryButtonId: 'claim',
    bindings: [
      rowOf({
        id: 'preimage',
        type: 'Input',
        label: 'Preimage',
        action: 'construct spend',
        opcode_or_fragment: 'htlc',
        form_fields: ['hex'],
        spend_hint: 'construct',
        placeholder: '<preimage>',
      }),
      rowOf({
        id: 'amount',
        type: 'Input',
        label: 'Amount',
        action: 'construct spend',
        opcode_or_fragment: 'htlc',
        form_fields: ['amount'],
        spend_hint: 'construct',
        placeholder: '<amount>',
      }),
      rowOf({
        id: 'claim',
        type: 'Button',
        label: 'Construct the claim',
        action: 'construct spend',
        opcode_or_fragment: 'htlc',
        form_fields: ['hex', 'amount'],
        spend_hint: 'construct',
      }),
      rowOf({
        id: 'refund',
        type: 'Button',
        label: 'Construct the refund',
        action: 'construct spend',
        opcode_or_fragment: 'htlc',
        form_fields: ['amount'],
        spend_hint: 'construct',
      }),
    ],
  }),
  makeKit({
    id: 'deadman',
    title: 'Deadman heir path',
    plain: 'The owner can take it. After a score, the heir can.',
    kind: 'deadman',
    source: DEADMAN_SOURCE,
    panelOrder: ['clock', 'heir', 'recover'],
    timerText: 'Sample quiet period in the script: tx.daa >= 3000000.',
    primaryButtonId: 'heir',
    bindings: [
      rowOf({
        id: 'clock',
        type: 'TimerDisplay',
        label: 'Quiet period',
        action: 'simulate',
        opcode_or_fragment: 'deadman',
        form_fields: [],
        spend_hint: 'simulate',
        placeholder: '<locktime>',
      }),
      rowOf({
        id: 'heir',
        type: 'Button',
        label: 'Construct the heir spend',
        action: 'construct spend',
        opcode_or_fragment: 'deadman',
        form_fields: [],
        spend_hint: 'construct',
      }),
      rowOf({
        id: 'recover',
        type: 'Button',
        label: 'Open Recover',
        action: 'open Recover link',
        opcode_or_fragment: 'deadman',
        form_fields: [],
        spend_hint: 'claim',
      }),
    ],
  }),
  makeKit({
    id: 'binary_oracle_select',
    title: 'Binary oracle select',
    plain: 'Two named outcomes. A third key can take it back after the lock ages.',
    kind: 'binary_oracle_select',
    source: BINARY_SOURCE,
    panelOrder: ['branch', 'preimage', 'spend'],
    selectOptions: ['Yes', 'No'],
    primaryButtonId: 'spend',
    bindings: [
      rowOf({
        id: 'branch',
        type: 'Select',
        label: 'Branch',
        action: 'construct spend',
        opcode_or_fragment: 'binary_oracle_select',
        form_fields: [],
        spend_hint: 'construct',
      }),
      rowOf({
        id: 'preimage',
        type: 'Input',
        label: 'Preimage',
        action: 'construct spend',
        opcode_or_fragment: 'binary_oracle_select',
        form_fields: ['hex'],
        spend_hint: 'construct',
        placeholder: '<preimage>',
      }),
      rowOf({
        id: 'spend',
        type: 'Button',
        label: 'Construct the chosen branch',
        action: 'construct spend',
        opcode_or_fragment: 'binary_oracle_select',
        form_fields: ['hex'],
        spend_hint: 'construct',
      }),
    ],
  }),
]);

export const TEMPLATES = Object.freeze({
  singlesig: Object.freeze({ kind: 'singlesig', title: 'Singlesig sample', source: SINGLESIG_SOURCE }),
  hashlock: Object.freeze({ kind: 'hashlock', title: 'Hashlock sample', source: HASHLOCK_SOURCE }),
  timelock: Object.freeze({ kind: 'timelock', title: 'Timelock sample', source: TIMELOCK_SOURCE }),
  relative_timelock: Object.freeze({ kind: 'relative_timelock', title: 'Relative timelock sample', source: RELATIVE_SOURCE }),
  htlc: Object.freeze({ kind: 'htlc', title: 'HTLC sample', source: HTLC_SOURCE }),
  channel: Object.freeze({ kind: 'channel', title: 'Channel sample', source: CHANNEL_SOURCE }),
  deadman: Object.freeze({ kind: 'deadman', title: 'Deadman sample', source: DEADMAN_SOURCE }),
  binary_oracle_select: Object.freeze({ kind: 'binary_oracle_select', title: 'Binary oracle sample', source: BINARY_SOURCE }),
});

export const TEMPLATE_KINDS = Object.freeze(Object.keys(TEMPLATES));

function refusedItem(name) {
  if (name === 'OpZkPrecompile') return SILVERC_REFUSED.find(item => item.id === 'zk-precompile');
  const direct = SILVERC_REFUSED.find((item) => item.opcode === name);
  if (direct) return direct;
  if (name === 'checkDataSig') return SILVERC_REFUSED.find((item) => item.id === 'check-data-sig') || null;
  return null;
}

function sampleValuesFor(id) {
  const fn = BUILD_FUNCTIONS.find((item) => item.id === id);
  const values = {};
  for (const field of fn?.fields || []) {
    if (field.kind === 'hex32') values[field.id] = 'ab'.repeat(32);
    else if (field.default != null && field.default !== '') values[field.id] = field.default;
  }
  return values;
}

function buildFragments() {
  const byName = new Map();
  for (const button of compilingOpcodeButtons()) {
    const source = applyBuildFunction('', button.fn.id, sampleValuesFor(button.fn.id));
    if (!String(source).includes('pragma silverscript')) continue;
    if (sourceProblems(source).length) continue;
    byName.set(button.name, { kind: button.fn.id, ruleId: button.fn.id, source });
  }
  // Phase 1 samples stay the inserts for the two opcodes whose spends are already proven.
  byName.set('OpCheckSig', { kind: 'singlesig', ruleId: 'singlesig', source: SINGLESIG_SOURCE });
  byName.set('OpBlake2b', { kind: 'hashlock', ruleId: 'hashlock', source: HASHLOCK_SOURCE });
  return byName;
}

const FRAGMENTS = buildFragments();

const EXEC_MODE_BY_KIND = Object.freeze({
  singlesig: 'singlesig',
  hashlock: 'hashlock',
  timelock: 'timelock',
  relative_timelock: 'csv',
  htlc: 'htlc',
  channel: 'channel',
  deadman: 'deadman',
  binary_oracle_select: 'binary',
});

export function execModeFor(kind) {
  return EXEC_MODE_BY_KIND[kind] || 'standalone';
}

export function starterById(id) {
  return STARTER_KITS.find((kit) => kit.id === id) || null;
}

export function atlasCounts() {
  let executable = 0;
  let disabled = 0;
  let reserved = 0;
  let illegal = 0;
  for (const row of ROWS) {
    if (row.engine_executable === true) executable += 1;
    if (row.class === 'disabled') disabled += 1;
    else if (row.class === 'reserved-unknown') reserved += 1;
    else if (row.class === 'always-illegal') illegal += 1;
  }
  return { total: ROWS.length, executable, disabled, reserved, illegal };
}

export function opcodeStatus(row) {
  if (!row) return 'reserved';
  if (row.class === 'disabled') return 'disabled';
  if (row.class === 'always-illegal') return 'always-illegal';
  if (row.class === 'reserved-unknown') return 'reserved';
  if (row.engine_executable === true) return 'executable';
  return 'reserved';
}

function findRow(name) {
  return ROWS.find((row) => row.name === name || displayedOpcodeName(row) === name) || null;
}

export function paletteEntry(name) {
  const row = name === 'checkDataSig' ? null : findRow(name);
  const shown = row ? displayedOpcodeName(row) : name;
  const refused = refusedItem(shown);
  const status = name === 'checkDataSig' ? 'blocked' : opcodeStatus(row);
  const snippet = FRAGMENTS.get(shown) || null;
  let insertable = false;
  let reason = '';
  if (!row && name !== 'checkDataSig') {
    reason = 'This name is not an Atlas opcode on this bench, so it is not inserted.';
  } else if (refused) {
    reason = refused.sentence;
  } else if (status === 'disabled') {
    reason = `Disabled in the engine classifiers. ${shown} is not selectable.`;
  } else if (status === 'always-illegal') {
    reason = `Always illegal in the engine classifiers. ${shown} is not selectable.`;
  } else if (status === 'reserved') {
    reason = `Reserved in the engine classifiers. ${shown} is not selectable.`;
  } else if (snippet) {
    insertable = true;
  } else if (shown === 'OpCheckLockTimeVerify') {
    reason = 'The timelock sample compares tx.daa. It does not use OpCheckLockTimeVerify, so this button does not insert that sample.';
  } else if (shown === 'OpCheckSequenceVerify') {
    reason = 'The relative timelock sample compares this.ageDaa. It does not use OpCheckSequenceVerify, so this button does not insert that sample.';
  } else {
    reason = `Production silverc does not emit ${shown} in the compiling rules. Insert refused.`;
  }
  const line = insertable
    ? (shown === 'OpCheckSig'
      ? 'Checks one signature against the key in the contract.'
      : shown === 'OpBlake2b'
        ? 'Hashes a preimage. The hashlock sample uses this.'
        : `Production silverc emits this opcode in the ${snippet.ruleId} rule. The button inserts that contract.`)
    : reason;
  return {
    name: shown,
    byteName: row?.name || name,
    status,
    insertable,
    reason,
    line,
    source: insertable ? snippet.source : '',
    kind: insertable ? snippet.kind : '',
    ruleId: insertable ? snippet.ruleId : '',
  };
}

export function paletteGroups() {
  const inserts = [];
  const disabled = [];
  const blocked = [];
  const parked = [];
  const rest = [];
  const seen = new Set();
  for (const row of ROWS) {
    const name = displayedOpcodeName(row);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const entry = paletteEntry(name);
    if (entry.insertable) inserts.push(entry);
    else if (refusedItem(name)) blocked.push(entry);
    else if (entry.status === 'disabled') disabled.push(entry);
    else if (entry.status === 'reserved' || entry.status === 'always-illegal') parked.push(entry);
    else rest.push(entry);
  }
  blocked.push(paletteEntry('checkDataSig'));
  return { inserts, disabled, blocked, parked, rest, counts: atlasCounts() };
}

function buildRule(id) {
  return BUILD_FUNCTIONS.find((fn) => fn.id === id) || null;
}

export function humanRuleLabel(ruleId) {
  if (ruleId === 'singlesig') return buildRule('signature')?.label || '';
  if (ruleId === 'hashlock') return STARTER_KITS.find((kit) => kit.id === 'hashlock')?.title || '';
  return buildRule(ruleId)?.label || '';
}

export function humanRuleGroup(ruleId) {
  if (ruleId === 'singlesig') return 'keys';
  if (ruleId === 'hashlock') return 'data';
  return buildRule(ruleId)?.group || '';
}

const EXTRA_TEMPLATE_PLAIN = Object.freeze({
  singlesig: 'Opens for one key. The signature and the key arrive with the spend.',
  relative_timelock: 'It opens after the output ages, with one signature.',
  channel: 'Both signatures spend it. One signature can spend it after a score.',
});

export function authoringBoard() {
  const groups = paletteGroups();
  const byRule = new Map();
  for (const entry of groups.inserts) {
    if (entry.ruleId === 'hashlock' || entry.ruleId === 'singlesig') continue;
    let card = byRule.get(entry.ruleId);
    if (!card) {
      card = {
        ruleId: entry.ruleId,
        label: humanRuleLabel(entry.ruleId),
        group: humanRuleGroup(entry.ruleId),
        opcodes: [],
      };
      byRule.set(entry.ruleId, card);
    }
    card.opcodes.push(entry);
  }
  const extras = [
    { kind: 'singlesig', group: 'keys' },
    { kind: 'channel', group: 'together' },
    { kind: 'relative_timelock', group: 'time' },
  ].map((row) => ({
    kind: row.kind,
    group: row.group,
    label: row.kind === 'singlesig' ? humanRuleLabel('singlesig') : TEMPLATES[row.kind].title,
    plain: EXTRA_TEMPLATE_PLAIN[row.kind],
  }));
  const sections = [];
  for (const group of BUILD_GROUPS) {
    const rules = [...byRule.values()]
      .filter((card) => card.group === group.id)
      .sort((a, b) => a.label.localeCompare(b.label));
    const templates = extras.filter((card) => card.group === group.id);
    if (!rules.length && !templates.length) continue;
    sections.push({ id: group.id, label: group.label, rules, templates });
  }
  return {
    sections,
    linkOpcodes: {
      OpBlake2b: groups.inserts.find((entry) => entry.name === 'OpBlake2b') || null,
      OpCheckSig: groups.inserts.find((entry) => entry.name === 'OpCheckSig') || null,
    },
    holds: {
      blocked: groups.blocked,
      disabled: groups.disabled,
      parked: groups.parked,
      rest: groups.rest,
    },
  };
}

export function agentCovenantDirections() {
  const groups = paletteGroups();
  const counts = groups.counts;
  const board = authoringBoard();
  return {
    id: 'covex-agent-covenant-directions',
    version: 1,
    surface: 'studio-authoring',
    goal: 'Place the best covenant this bench can compile.',
    atlasLine: `Kaspa names ${counts.total} opcodes. The engine executes ${counts.executable}. ${counts.disabled} are disabled, ${counts.reserved} are reserved-unknown and Kaspa rejects them, and ${counts.illegal} are always-illegal.`,
    limits: {
      buildRules: BUILD_FUNCTIONS.length,
      silvercRules: BUILD_FUNCTIONS.filter((fn) => fn.id !== 'ticket-draw' && fn.id !== 'groth16-byte').length,
      continuation: 'ticket-draw',
      insertableOpcodes: groups.inserts.length,
      refusedExecutable: groups.rest.length,
      disabled: groups.disabled.length,
      blocked: groups.blocked.length,
      parked: groups.parked.length,
      starterKits: STARTER_KITS.length,
      atlas: counts,
    },
    contract: 'Kits and rule cards are the covenants this bench can compile. ticket-draw is a compiling continuation rule and has no silverc opcode button. A compile is not a funded spend.',
    replaceNotStack: 'A later opcode click replaces the sample in the editor.',
    choose: [
      ...STARTER_KITS.map((kit) => ({
        prefer: true,
        id: kit.id,
        title: kit.title,
        when: kit.plain,
        click: `[data-kit="${kit.id}"]`,
      })),
      {
        prefer: true,
        id: 'singlesig',
        title: 'One signature',
        when: EXTRA_TEMPLATE_PLAIN.singlesig,
        click: '[data-template="singlesig"]',
        sameContract: '[data-opcode="OpCheckSig"]',
      },
      {
        prefer: true,
        id: 'relative_timelock',
        title: TEMPLATES.relative_timelock.title,
        when: EXTRA_TEMPLATE_PLAIN.relative_timelock,
        click: '[data-template="relative_timelock"]',
      },
      {
        prefer: true,
        id: 'channel',
        title: TEMPLATES.channel.title,
        when: EXTRA_TEMPLATE_PLAIN.channel,
        click: '[data-template="channel"]',
      },
    ],
    steps: [
      'Read script#covex-agent-covenant-directions. Follow the selectors. The page text is the human path.',
      'If the spend matches a choose row with prefer true, click that selector and stop.',
      'Otherwise click one button with data-insertable="true". Read data-opcode and data-rule. That click inserts one whole compiling contract, the shortest fragment that emits the opcode.',
      'A later opcode click replaces the sample in the editor.',
      'Leave data-insertable="false", data-hold, and data-off-list unclicked. Disabled, blocked, parked, and opcodes with no silverc rule refuse insert.',
      'Compile this script. Read the unsigned plan. Do not fund. Do not call prepare_spend. Do not broadcast. Do not build a proof.',
    ],
    refusals: SILVERC_REFUSED.map((item) => ({
      id: item.id,
      opcode: item.opcode,
      sentence: item.sentence,
    })),
    offList: OFF_LIST_IDS.map((id) => ({
      id,
      reason: OFF_LIST[id],
      click: `[data-off-list="${id}"]`,
    })),
    kits: STARTER_KITS.map((kit) => ({
      id: kit.id,
      title: kit.title,
      plain: kit.plain,
      click: `[data-kit="${kit.id}"]`,
    })),
    cards: board.sections.flatMap((section) => section.rules.map((card) => ({
      label: card.label,
      ruleId: card.ruleId,
      group: section.label,
      opcodes: card.opcodes.map((entry) => entry.name),
      click: `[data-rule="${card.ruleId}"][data-insertable="true"]`,
    }))),
    opcodes: groups.inserts.map((entry) => ({
      opcode: entry.name,
      insertable: true,
      ruleId: entry.ruleId,
      kind: entry.kind,
      label: humanRuleLabel(entry.ruleId),
      click: `[data-opcode="${entry.name}"]`,
    })),
    held: [...groups.blocked, ...groups.disabled, ...groups.parked, ...groups.rest].map((entry) => ({
      opcode: entry.name,
      insertable: false,
      status: entry.status,
      hold: groups.blocked.includes(entry) ? 'blocked' : entry.status === 'disabled' ? 'disabled' : (entry.status === 'reserved' || entry.status === 'always-illegal') ? 'parked' : 'rest',
      reason: entry.reason,
      click: `[data-opcode="${entry.name}"]`,
    })),
    open: [...AUTHORING_OPEN],
  };
}

export function agentDirectionsScript() {
  return JSON.stringify(agentCovenantDirections())
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function opcodeBinding(entry) {
  return rowOf({
    id: `btn-${entry.name}`,
    type: 'Button',
    label: humanRuleLabel(entry.ruleId) || entry.name,
    action: 'insert opcode',
    opcode_or_fragment: entry.name,
    form_fields: [],
    spend_hint: 'construct',
  });
}

export function insertOpcode(name) {
  const entry = paletteEntry(name);
  if (!entry.insertable) {
    return { ok: false, reason: entry.reason || 'Insert refused.', binding: null, source: '', kind: '' };
  }
  const binding = opcodeBinding(entry);
  const checked = validateBinding(binding);
  if (!checked.ok) {
    return { ok: false, reason: 'The binding for this opcode is not valid.', binding: null, source: '', kind: '' };
  }
  return { ok: true, reason: '', binding, source: entry.source, kind: entry.kind };
}

function templateBindings(kind, template) {
  if (kind === 'singlesig') {
    return [rowOf({
      id: 'tpl-singlesig-spend',
      type: 'Button',
      label: 'Construct the spend',
      action: 'construct spend',
      opcode_or_fragment: 'singlesig',
      form_fields: [],
      spend_hint: 'construct',
    })];
  }
  return [rowOf({
    id: `tpl-${kind}`,
    type: 'Button',
    label: template.title,
    action: 'insert template',
    opcode_or_fragment: kind,
    form_fields: [],
    spend_hint: 'construct',
  })];
}

export function insertTemplate(kind) {
  if (Object.hasOwn(OFF_LIST, kind)) {
    return { ok: false, reason: OFF_LIST[kind], binding: null, bindings: [], source: '', kind };
  }
  const template = TEMPLATES[kind];
  if (!template) {
    return { ok: false, reason: 'This bench has no sample for that kind.', binding: null, bindings: [], source: '', kind: kind || '' };
  }
  const bindings = templateBindings(kind, template);
  return { ok: true, reason: '', binding: bindings[0], bindings, source: template.source, kind };
}

/** Bench model for one Phase 1 sample. Null when that kind stays off this list. */
export function templateModel(kind) {
  const placed = insertTemplate(kind);
  if (!placed.ok) return null;
  const template = TEMPLATES[kind];
  const primary = placed.bindings.find((row) => row.action === 'construct spend') || placed.bindings[0];
  return {
    id: `tpl-${kind}`,
    title: template.title,
    kind,
    source: placed.source,
    bindings: placed.bindings,
    panelOrder: placed.bindings.map((row) => row.id),
    timerText: '',
    selectOptions: [],
    primaryButtonId: primary.id,
  };
}

export function validateBinding(row) {
  const errors = [];
  if (!row || typeof row !== 'object') return { ok: false, errors: ['binding'] };
  for (const key of Object.keys(row)) {
    if (REJECTED_KEY.test(key) || !BINDING_KEYS.has(key)) errors.push(`key:${key}`);
  }
  if (typeof row.id !== 'string' || !row.id.trim()) errors.push('id');
  if (!CONTROL_TYPES.includes(row.type)) errors.push('type');
  if (!ACTIONS.includes(row.action)) errors.push('action');
  if (typeof row.label !== 'string' || !row.label.trim()) errors.push('label');
  if (typeof row.opcode_or_fragment !== 'string' || !row.opcode_or_fragment.trim()) errors.push('opcode_or_fragment');
  if (!Array.isArray(row.form_fields) || row.form_fields.some((field) => !FORM_FIELD_SET.has(field))) errors.push('form_fields');
  if (!SPEND_HINT_SET.has(row.spend_hint)) errors.push('spend_hint');
  if (row.placeholder != null && typeof row.placeholder !== 'string') errors.push('placeholder');
  return { ok: errors.length === 0, errors };
}

export function presentKit(kit, label) {
  if (!kit) return null;
  const nextLabel = typeof label === 'string' ? label.trim() : '';
  const bindings = kit.bindings.map((row) => (
    nextLabel && row.id === kit.primaryButtonId ? { ...row, label: nextLabel } : { ...row }
  ));
  return { ...kit, bindings };
}

export function exportAuthoring(kit) {
  const bindings = (kit?.bindings || []).map((row) => ({
    id: row.id,
    type: row.type,
    label: row.label,
    action: row.action,
    opcode_or_fragment: row.opcode_or_fragment,
    form_fields: [...(row.form_fields || [])],
    spend_hint: row.spend_hint,
    placeholder: row.placeholder || '',
  }));
  const preview = {
    title: kit?.title || '',
    panelOrder: [...(kit?.panelOrder || bindings.map((row) => row.id))],
    ctaLabels: bindings.filter((row) => row.type === 'Button').map((row) => row.label),
  };
  if (kit?.timerText) preview.timerText = kit.timerText;
  if (kit?.selectOptions?.length) preview.selectOptions = [...kit.selectOptions];
  return { silverScript: kit?.source || '', bindings, preview };
}

const PREVIEW_KEYS = new Set(['title', 'panelOrder', 'ctaLabels', 'timerText', 'selectOptions']);
const PACKAGE_KEYS = new Set(['silverScript', 'bindings', 'preview']);

export function importAuthoring(pkg) {
  if (!pkg || typeof pkg !== 'object') return { ok: false, error: 'Re-import failed. The package is empty.', kit: null };
  for (const key of Object.keys(pkg)) {
    if (REJECTED_KEY.test(key) || !PACKAGE_KEYS.has(key)) {
      return { ok: false, error: 'Re-import refused a field this page does not use.', kit: null };
    }
  }
  if (typeof pkg.silverScript !== 'string' || !pkg.silverScript.trim()) {
    return { ok: false, error: 'Re-import failed. SilverScript is missing.', kit: null };
  }
  if (!Array.isArray(pkg.bindings) || pkg.bindings.length === 0) {
    return { ok: false, error: 'Re-import failed. Bindings are missing.', kit: null };
  }
  const bindings = [];
  for (const row of pkg.bindings) {
    const checked = validateBinding(row);
    if (!checked.ok) return { ok: false, error: 'Re-import refused a binding.', kit: null };
    bindings.push(rowOf(row));
  }
  const preview = pkg.preview && typeof pkg.preview === 'object' ? pkg.preview : null;
  if (!preview || typeof preview.title !== 'string' || !preview.title.trim()) {
    return { ok: false, error: 'Re-import failed. The preview title is missing.', kit: null };
  }
  for (const key of Object.keys(preview)) {
    if (REJECTED_KEY.test(key) || !PREVIEW_KEYS.has(key)) {
      return { ok: false, error: 'Re-import refused a preview field.', kit: null };
    }
  }
  if (!Array.isArray(preview.panelOrder) || preview.panelOrder.some((id) => typeof id !== 'string')) {
    return { ok: false, error: 'Re-import failed. Panel order is not a list of ids.', kit: null };
  }
  const kit = {
    id: 'imported',
    title: preview.title,
    kind: 'imported',
    source: pkg.silverScript,
    bindings,
    panelOrder: [...preview.panelOrder],
    timerText: typeof preview.timerText === 'string' ? preview.timerText : '',
    selectOptions: Array.isArray(preview.selectOptions) ? preview.selectOptions.filter((item) => typeof item === 'string') : [],
    primaryButtonId: bindings.find((row) => row.type === 'Button')?.id || bindings[0].id,
  };
  return { ok: true, error: '', kit };
}

export function sourceProblems(source) {
  const text = String(source || '');
  const problems = [];
  if (sourceHasProofCheck(text)) problems.push(ZK_COMMENT_REFUSAL);
  for (const item of SILVERC_REFUSED) {
    if (item.surface === '0xa6') {
      // A literal byte in data or a comment is not an instruction.
      const code = stripComments(text).replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g,' ');
      if (/\bg16\s*\.\s*verify\s*\(/.test(code)) problems.push(item.sentence);
      continue;
    }
    if (text.includes(item.surface)) problems.push(item.sentence);
  }
  if (text.includes('scriptPublicKey') || text.includes('zkVerify')) {
    problems.push('This compiler rejects that surface, so compile stays closed.');
  }
  return [...new Set(problems)];
}

export function compileLine(compiled, problems = []) {
  if (problems.length > 0) {
    return { state: 'refused', label: problems[0], execVerified: false };
  }
  if (compiled) return { state: 'compiled unchecked', label: LABEL_UNCHECKED, execVerified: false };
  return { state: 'not compiled', label: 'Not compiled.', execVerified: false };
}

export function simulatePanel({
  oraclePresent = false,
  compiled = false,
  witness = 'missing',
  engineResult = null,
} = {}) {
  if (!oraclePresent) {
    return { state: 'oracle missing', ok: false, execVerified: false, label: ORACLE_MISSING_LABEL };
  }
  if (witness === 'bad' || witness === 'missing' || engineResult?.success === false) {
    const detail = typeof engineResult?.detail === 'string' && engineResult.detail.trim()
      ? engineResult.detail.trim()
      : 'The witness is missing or the engine rejected the run.';
    return { state: 'exec failed', ok: false, execVerified: false, label: `Exec failed. ${detail}` };
  }
  if (isExecVerified(engineResult)) {
    return { state: 'exec-verified', ok: true, execVerified: true, label: LABEL_VERIFIED };
  }
  if (compiled || engineResult) {
    return { state: 'compiled unchecked', ok: false, execVerified: false, label: LABEL_UNCHECKED };
  }
  return { state: 'compiled unchecked', ok: false, execVerified: false, label: LABEL_UNCHECKED };
}

export function execRequestFor(model, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const source = String(model?.source || '');
  if (!source.trim()) return { ok: false, error: 'Nothing is compiled yet.', body: null };
  const problems = sourceProblems(source);
  if (problems.length) return { ok: false, error: problems[0], body: null };
  const needsCtor = /contract\s+\w+\([^)]+\)/.test(source);
  const constructorArgs = Array.isArray(opts.constructorArgs) ? opts.constructorArgs : null;
  if (needsCtor && (!constructorArgs || constructorArgs.length === 0)) {
    return {
      ok: false,
      error: 'This sample needs constructor values. Simulate stays closed until those values are supplied. This page does not invent them.',
      body: null,
    };
  }
  const mode = execModeFor(model?.kind);
  let args = [];
  if (mode !== 'standalone') {
    const parsed = parseExecArgs(mode, opts.witnessText || '');
    if (parsed.error) return { ok: false, error: parsed.error, body: null };
    args = parsed.args;
  }
  const body = { source, mode, args };
  if (needsCtor) body.constructor_args = constructorArgs;
  return { ok: true, error: '', body };
}

export function interpretExecResponse(input) {
  if (!input || input.networkError) {
    return { state: 'oracle missing', ok: false, execVerified: false, label: ORACLE_MISSING_LABEL };
  }
  const body = input.body || {};
  const error = typeof body.error === 'string' ? body.error : '';
  if (isExecVerified(body)) {
    return { state: 'exec-verified', ok: true, execVerified: true, label: LABEL_VERIFIED };
  }
  if (/did not start|execution oracle unavailable|timed out/i.test(error)) {
    return { state: 'oracle missing', ok: false, execVerified: false, label: error || ORACLE_MISSING_LABEL };
  }
  if (body.preflight === 'off' || /PREFLIGHT is off/i.test(error)) {
    return {
      state: 'compiled unchecked',
      ok: false,
      execVerified: false,
      label: error || LABEL_UNCHECKED,
    };
  }
  if (body.verification === 'rejected' || error) {
    const detail = error || 'The engine rejected this run.';
    return { state: 'exec failed', ok: false, execVerified: false, label: `Exec failed. ${detail}` };
  }
  return { state: 'compiled unchecked', ok: false, execVerified: false, label: LABEL_UNCHECKED };
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function previewDocument(kit) {
  if (!kit) return '';
  const parts = [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><style>',
    'body{margin:0;padding:16px;background:#07080c;color:#f7f8fa;font-family:sans-serif;}',
    'button,input,select{font:inherit;color:#f7f8fa;background:#111;border:1px solid #345;border-radius:8px;padding:8px;}',
    '</style></head><body>',
    `<h1>${escapeHtml(kit.title)}</h1>`,
  ];
  for (const row of kit.bindings || []) {
    if (row.type === 'Button') {
      parts.push(`<p><button type="button">${escapeHtml(row.label)}</button></p>`);
    } else if (row.type === 'Input') {
      parts.push(`<p><label>${escapeHtml(row.label)} <input placeholder="${escapeHtml(row.placeholder)}" /></label></p>`);
    } else if (row.type === 'Select') {
      const options = (kit.selectOptions || []).map((option) => `<option>${escapeHtml(option)}</option>`).join('');
      parts.push(`<p><label>${escapeHtml(row.label)} <select>${options}</select></label></p>`);
    } else if (row.type === 'TimerDisplay') {
      parts.push(`<p>${escapeHtml(row.label)}. ${escapeHtml(row.placeholder)} ${escapeHtml(kit.timerText || '')}</p>`);
    }
  }
  parts.push('</body></html>');
  const html = parts.join('');
  if (/<script|javascript:|onerror=/i.test(html)) {
    return `<!DOCTYPE html><html><body><p>${escapeHtml(EMPTY_PREVIEW)}</p></body></html>`;
  }
  return html;
}
