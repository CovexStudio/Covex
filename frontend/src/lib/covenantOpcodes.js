
// Opcodes a creator may place on an event site: only the opcodes that are in the
// open covenant's compiled script. Each opcode is tied to the spend paths (entries)
// whose compiled bytes contain it, read from the entry dispatch in the script.
import { listOpcodes } from './opcodeListing.js';

export const SPEND_OPCODES = Object.freeze([
  'OpCheckSig', 'OpCheckSigVerify', 'OpCheckSigECDSA',
  'OpCheckMultiSig', 'OpCheckMultiSigVerify', 'OpCheckMultiSigECDSA',
  'OpCheckDataSig', 'OpCheckDataSigVerify',
  'OpCheckSigFromStack', 'OpCheckSigFromStackECDSA',
]);

export const COMPILE_FIRST = 'This covenant has no compiled script yet. Compile it first under Covenant, then its opcodes show here.';

const words = (s) => String(s || '').replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();

/** Split a compiled SilverScript into entry bodies by its dispatch: OpDup, 4-byte tag, OpEqual, OpIf.
 * Returns a Map entry name to Set of opcode names in that entry body. */
export function entryOpcodeSets(scriptHex, entries) {
  const listing = listOpcodes(scriptHex);
  const list = Object.values(entries || {});
  const out = new Map();
  if (!listing) return out;
  const rows = listing.rows;
  const byTag = new Map();
  for (const e of list) if (e?.tag) byTag.set(String(e.tag).toLowerCase(), e.name);
  const starts = [];
  for (let i = 0; i + 3 < rows.length; i += 1) {
    if (rows[i].byte === 0x76 && rows[i + 1].kind === 'push' && rows[i + 1].size === 4 && rows[i + 2].byte === 0x87 && (rows[i + 3].byte === 0x63 || rows[i + 3].byte === 0x64)) {
      starts.push({ ifRow: i + 3, tag: String(rows[i + 1].data || '').toLowerCase() });
    }
  }
  const tagged = starts.filter((s) => byTag.has(s.tag));
  if (tagged.length) {
    for (const s of tagged) {
      const name = byTag.get(s.tag);
      let depth = 1;
      const set = out.get(name) || new Set();
      for (let j = s.ifRow + 1; j < rows.length; j += 1) {
        const r = rows[j];
        if (r.kind === 'push') continue;
        if (r.byte === 0x63 || r.byte === 0x64) depth += 1;
        else if (r.byte === 0x68) { depth -= 1; if (depth === 0) break; }
        else if (r.byte === 0x67 && depth === 1) break;
        set.add(r.name);
      }
      out.set(name, set);
    }
    return out;
  }
  // No dispatch found. One entry means the whole script is that entry. Several
  // entries with no dispatch cannot be told apart, so every entry is a candidate.
  const all = new Set(rows.filter((r) => r.kind !== 'push').map((r) => r.name));
  for (const e of list) out.set(e.name, new Set(all));
  return out;
}

/** Every opcode in the script, once each, in first appearance order. Pushes are data, not listed. */
export function opcodesInScript(scriptHex) {
  const listing = listOpcodes(scriptHex);
  if (!listing) return [];
  const seen = [];
  for (const r of listing.rows) if (r.kind !== 'push' && r.name && !seen.includes(r.name)) seen.push(r.name);
  return seen;
}

/**
 * locks: [{ id, name, scriptHex, entries }] for the open covenant.
 * Returns { locks: [{ id, name, opcodes: [{ name, spend, paths: [{ name, label }] }] }] }.
 */
export function covenantOpcodeBoard(locks) {
  const out = [];
  for (const lock of Array.isArray(locks) ? locks : []) {
    const hex = String(lock?.scriptHex || '');
    if (!hex) continue;
    const sets = entryOpcodeSets(hex, lock.entries);
    const opcodes = opcodesInScript(hex).map((name) => {
      const paths = [...sets.entries()].filter(([, set]) => set.has(name)).map(([n]) => ({ name: n, label: words(n) }));
      const spend = SPEND_OPCODES.includes(name) && paths.length > 0;
      return { name, spend, paths: spend ? paths : [] };
    });
    out.push({ id: lock.id || lock.name || 'lock', name: lock.name || 'Lock', opcodes });
  }
  return { locks: out };
}

/** How placing this opcode behaves: 'button' (one path, auto wired), 'pick' (several paths), 'label'. */
export function opcodePlacement(op) {
  if (!op?.spend || !op.paths?.length) return 'label';
  return op.paths.length === 1 ? 'button' : 'pick';
}
