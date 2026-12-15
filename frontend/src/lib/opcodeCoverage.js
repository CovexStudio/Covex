// Each engine-executable opcode is either a SilverScript rule on this page
// or a Kaspa script spelling. The 46 bytes Kaspa will not run are absent.
// A script-lane row is still a real opcode. It is not a second compiler,
// and selecting it does not fund the address.

import ATLAS from '../generated/covenant-atlas.json';
import { compilingOpcodeButtons } from './buildOpcodeButtons.js';
import { EXECUTABLE_OPCODES, opcodeLabel } from './opcodeScript.js';

const SCRIPT_PUBKEY_SPELLING = new Set([
  'OpTxOutputSpk',
  'OpTxInputSpk',
  'OpTxOutputSpkLen',
  'OpTxOutputSpkSubstr',
  'OpTxInputSpkLen',
  'OpTxInputSpkSubstr',
]);

export function opcodeCoverage() {
  const chips = new Set(compilingOpcodeButtons().map((button) => button.name));
  const rows = EXECUTABLE_OPCODES.map((row) => {
    const silver = chips.has(row.name);
    return {
      byte: row.byte,
      hex: row.hex,
      name: row.name,
      surface: silver ? 'silver' : 'script',
      spelling: row.name,
      note: silver
        ? 'SilverScript rule'
        : 'Opcode name. Kaspa runs this byte. It is not a SilverScript rule.',
    };
  });
  return {
    rows,
    executable: rows.length,
    silver: rows.filter((row) => row.surface === 'silver').length,
    script: rows.filter((row) => row.surface === 'script').length,
    refused: 46,
  };
}

function spellingBucket(row) {
  if (row.class === 'data-push-fixed' || row.class === 'data-push-prefixed' || row.class === 'small-int-push') return 'push';
  if (row.name === 'OpFalse' || row.name === 'Op1Negate' || row.name === 'OpTrue') return 'push';
  if (SCRIPT_PUBKEY_SPELLING.has(row.name)) return 'locking';
  if (row.name.startsWith('OpCov') || row.name.includes('Covenant') || row.name === 'OpOutputAuthorizingInput') return 'covenant';
  return 'rest';
}

/** Kaspa script spellings. None of these names are chips. */
export function scriptSpellingGroups() {
  const chips = new Set(compilingOpcodeButtons().map((button) => button.name));
  const pushes = [];
  const locking = [];
  const covenant = [];
  const rest = [];
  for (const row of EXECUTABLE_OPCODES) {
    if (chips.has(row.name)) continue;
    const bucket = spellingBucket(row);
    if (bucket === 'push') pushes.push(row.name);
    else if (bucket === 'locking') locking.push(row.name);
    else if (bucket === 'covenant') covenant.push(row.name);
    else rest.push(row.name);
  }
  return { pushes, locking, covenant, rest };
}

/** Bytes Kaspa will not run. They stay off the chip list. */
export function unwiredOpcodeGroups() {
  const disabled = [];
  const reserved = [];
  const illegal = [];
  for (const row of ATLAS.opcodes?.table || []) {
    if (row.engine_executable === true) continue;
    const name = opcodeLabel(row);
    if (row.class === 'disabled') disabled.push(name);
    else if (row.class === 'always-illegal') illegal.push(name);
    else if (row.class === 'reserved-unknown') reserved.push(name);
  }
  return { disabled, reserved, illegal };
}

const HELD_OFF_CHIPS = [
  'OpAbs',
  'OpMin',
  'OpMax',
  'OpNop',
  'OpInputCovenantId',
  'OpCovInputCount',
  'OpCovInputIdx',
  'OpCovOutputCount',
  'OpCovOutputIdx',
  'OpOutputCovenantId',
  'OpOutputAuthorizingInput',
];

/** Chips are opcodes this compiler emits. The 46 rejected bytes stay off. */
export function chipListGuard() {
  const chips = compilingOpcodeButtons().map((button) => button.name);
  const chipSet = new Set(chips);
  const unwired = unwiredOpcodeGroups();
  const held = [
    ...HELD_OFF_CHIPS,
    ...unwired.disabled,
    ...unwired.reserved,
    ...unwired.illegal,
  ];
  const seen = new Set();
  const overlap = [];
  for (const name of held) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (chipSet.has(name)) overlap.push(name);
  }
  return {
    chips: chips.length,
    held: seen.size,
    overlap,
    fundable: false,
    submitted: false,
    reason: overlap.length === 0
      ? `${chips.length} chips are opcodes this compiler emits. A script spelling becomes a chip only when the pinned compiler emits its byte. Disabled, reserved, and illegal bytes stay off the list. This page does not fund an address from this check.`
      : 'A chip is a byte Kaspa rejects, or a covenant opcode this page does not compile. This page does not fund an address from this check.',
  };
}
