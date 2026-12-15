// One button per opcode the compiling Build rules emit.
// The button opens the shortest rule that contains that opcode.
// ticket-draw stays off this list. A chip exists when this compiler emits the byte.
// The 46 bytes Kaspa rejects are not invented here.

import ATLAS from '../generated/covenant-atlas.json';
import { BUILD_FUNCTIONS, BUILD_GROUPS } from './buildFunctions.js';
import PALETTE from './buildPaletteOpcodes.json';
import { SILVERC_REFUSED } from './silvercPolicy.js';

// CS-17 (2026-12-07): the atlas, the rules and the palette are static, so every lookup here is
// indexed once. Before this, opcodeGroupId rebuilt the whole button list (rules x opcodes x a
// linear atlas scan) for EVERY opcode of a compiled script, and Build calls it on every render.
// A 7.6 KB script then held the page's main thread for tens of seconds after Compile, long
// enough that the wallet handshake timed out ("Covex Wallet did not respond").
let atlasIndex = null;
function atlasRow(name) {
  if (!atlasIndex) {
    atlasIndex = new Map();
    for (const row of ATLAS.opcodes?.table || []) {
      if (row.name != null && !atlasIndex.has(row.name)) atlasIndex.set(row.name, row);
      const alias = row.covenant_era_overlay?.name;
      if (alias != null && !atlasIndex.has(alias)) atlasIndex.set(alias, row);
    }
  }
  return atlasIndex.get(name);
}

export function opcodeIsEngineExecutable(name) {
  return atlasRow(name)?.engine_executable === true;
}

const REFUSED_OPCODES = new Set(SILVERC_REFUSED.map((item) => item.opcode).filter(Boolean));

/** Prefer a compile-ready rule over the shortest ctor-only or second-entry sample. */
const OPCODE_RULE_OVERRIDE = Object.freeze({
  OpCheckSig: 'signature',
});

function ruleIndex(fn) {
  return BUILD_FUNCTIONS.findIndex((item) => item.id === fn.id);
}

function betterRule(fn, weight, prev) {
  if (!prev) return true;
  if (weight !== prev.weight) return weight < prev.weight;
  const entry = fn.mode === 'entry' ? 1 : 0;
  const prevEntry = prev.fn.mode === 'entry' ? 1 : 0;
  if (entry !== prevEntry) return entry < prevEntry;
  const ctor = Array.isArray(fn.ctor) && fn.ctor.length ? 1 : 0;
  const prevCtor = Array.isArray(prev.fn.ctor) && prev.fn.ctor.length ? 1 : 0;
  if (ctor !== prevCtor) return ctor < prevCtor;
  const hex32 = (fn.fields || []).some((field) => field.kind === 'hex32') ? 1 : 0;
  const prevHex = (prev.fn.fields || []).some((field) => field.kind === 'hex32') ? 1 : 0;
  if (hex32 !== prevHex) return hex32 < prevHex;
  return ruleIndex(fn) < ruleIndex(prev.fn);
}

let buttonsCache = null;
let groupIdCache = null;

export function compilingOpcodeButtons() {
  if (!buttonsCache) buttonsCache = computeCompilingOpcodeButtons();
  return buttonsCache.slice();
}

function computeCompilingOpcodeButtons() {
  const byName = new Map();
  for (const fn of BUILD_FUNCTIONS) {
    if (fn.id === 'ticket-draw') continue;
    const names = PALETTE.rules[fn.id]?.opcodes || [];
    if (names.length === 0) continue;
    for (const name of names) {
      if (!opcodeIsEngineExecutable(name)) continue;
      if (REFUSED_OPCODES.has(name)) continue;
      const prev = byName.get(name);
      if (betterRule(fn, names.length, prev)) byName.set(name, { name, fn, weight: names.length });
    }
  }
  for (const [name, id] of Object.entries(OPCODE_RULE_OVERRIDE)) {
    const fn = BUILD_FUNCTIONS.find((item) => item.id === id);
    const names = fn ? (PALETTE.rules[fn.id]?.opcodes || []) : [];
    if (!fn || !names.includes(name) || !opcodeIsEngineExecutable(name)) continue;
    byName.set(name, { name, fn, weight: names.length });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function opcodeGroupId(name) {
  if (!groupIdCache) {
    groupIdCache = new Map();
    for (const button of compilingOpcodeButtons()) {
      if (!groupIdCache.has(button.name)) groupIdCache.set(button.name, button.fn.group || '');
    }
  }
  return groupIdCache.get(name) || '';
}

export function opcodeGroupLabel(name) {
  const id = opcodeGroupId(name);
  return BUILD_GROUPS.find((group) => group.id === id)?.label || 'In this script';
}

export function groupOpcodes(ops) {
  const groups = new Map();
  for (const group of BUILD_GROUPS) groups.set(group.id, { id: group.id, label: group.label, opcodes: [] });
  groups.set('other', { id: 'other', label: 'In this script', opcodes: [] });
  for (const op of ops || []) {
    if (!op || op.push) continue;
    const id = opcodeGroupId(op.name) || 'other';
    if (!groups.has(id)) groups.set(id, { id, label: opcodeGroupLabel(op.name), opcodes: [] });
    groups.get(id).opcodes.push(op);
  }
  return [...groups.values()].filter((group) => group.opcodes.length > 0);
}
