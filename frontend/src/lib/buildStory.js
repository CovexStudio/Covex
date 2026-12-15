// English reading of a SilverScript buffer from the Build rules that wrote it.
// The script remains the source of truth. This is a map, not a second compiler.

import { BUILD_FUNCTIONS } from './buildFunctions.js';
import { compilingOpcodeButtons } from './buildOpcodeButtons.js';
import PALETTE_OPCODES from './buildPaletteOpcodes.json';
import { DAA_PER_SECOND } from './daa.js';

const SKIP = new Set(['ticket-draw']);

export function daaToApproxDuration(daaCount) {
  const n = Number(daaCount);
  if (!Number.isFinite(n) || n <= 0) return '';
  const seconds = n / DAA_PER_SECOND;
  const units = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  if (seconds < 90) return `about ${units(Math.max(1, Math.round(seconds)), 'second', 'seconds')} at 10 blocks per second`;
  if (seconds < 5400) return `about ${units(Math.round(seconds / 60), 'minute', 'minutes')} at 10 blocks per second`;
  if (seconds < 86400) return `about ${units(Math.round(seconds / 3600), 'hour', 'hours')} at 10 blocks per second`;
  return `about ${units(Math.round(seconds / 86400), 'day', 'days')} at 10 blocks per second`;
}

export function rulesInSource(source) {
  const text = String(source || '');
  const listed = BUILD_FUNCTIONS.filter((fn) => !SKIP.has(fn.id));
  const hits = [];
  for (const fn of listed) {
    if (fn.contractName && text.includes(`contract ${fn.contractName}(`)) {
      hits.push(fn);
      continue;
    }
    if (fn.mode === 'entry' && fn.entryName && fn.entryName !== 'spend' && text.includes(`entry ${fn.entryName}(`)) {
      hits.push(fn);
    }
  }
  return hits;
}

export function lockStory(source) {
  const rules = rulesInSource(source);
  if (rules.length === 0) {
    return {
      rules,
      headline: 'No rule in the editor yet.',
      lines: ['Press a compiling chip. It writes SilverScript this compiler accepts.'],
    };
  }
  const lines = rules.map((fn) => fn.detail);
  const headline = rules.length === 1
    ? rules[0].label
    : `${rules[0].label}, then ${rules.slice(1).map((fn) => fn.label.toLowerCase()).join(', ')}`;
  return { rules, headline, lines };
}

const STUDIO_HINT = {
  OpCheckSig: 'Sign',
  OpCheckSigECDSA: 'Sign (ECDSA)',
  OpCheckMultiSig: 'Cosign',
  OpBlake2b: 'Reveal a secret',
  OpBlake2bWithKey: 'Reveal a keyed hash',
  OpSha256: 'Reveal a SHA-256 secret',
  OpBlake3: 'Reveal a Blake3 secret',
  OpCheckLockTimeVerify: 'Wait for a DAA score',
  OpCheckSequenceVerify: 'Wait for age',
  OpIf: 'Choose a path',
  OpNotIf: 'Choose a path',
  OpCat: 'Remember bytes',
  OpEqual: 'Match bytes',
  OpEqualVerify: 'Match bytes',
};

export function opcodeStudioMap(source) {
  const rules = rulesInSource(source);
  const wanted = new Set();
  for (const fn of rules) {
    for (const name of PALETTE_OPCODES.rules[fn.id]?.opcodes || []) wanted.add(name);
  }
  return compilingOpcodeButtons()
    .filter((button) => wanted.has(button.name))
    .map((button) => ({
      opcode: button.name,
      rule: button.fn.label,
      studio: STUDIO_HINT[button.name] || 'Spend',
    }));
}

export function encodeBuildShare(source) {
  const raw = String(source || '').trim();
  if (!raw) return '';
  try {
    return btoa(unescape(encodeURIComponent(raw))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  } catch {
    return '';
  }
}

export function decodeBuildShare(token) {
  const packed = String(token || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!packed) return '';
  const pad = packed.length % 4 === 0 ? '' : '='.repeat(4 - (packed.length % 4));
  try {
    return decodeURIComponent(escape(atob(packed + pad)));
  } catch {
    return '';
  }
}
