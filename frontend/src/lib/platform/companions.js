// companions.js (creator platform). Companion contracts of an event: extra contracts whose coins
// are made by another contract of the event and carry its covenant id (or point at it), such as
// per-person entry coins or tickets. A companion is compiled and shown with the event, and its
// compiled code is handed to the event's site through Covex.registry.companions(), but Covex never
// follows, roots, lists or steps its coins. The record marks one with companion_of: <contract>.

/** A compiled hash as lowercase hex, whether the compiler gave hex or a list of bytes. */
export function hashHex(v) {
  if (Array.isArray(v)) return v.every((b) => Number.isInteger(b) && b >= 0 && b < 256) ? v.map((b) => b.toString(16).padStart(2, '0')).join('') : '';
  return typeof v === 'string' && /^[0-9a-fA-F]*$/.test(v) ? v.toLowerCase() : '';
}

/** The record's contract rows that are companions. */
export function companionRows(rec) {
  return (rec?.contracts || []).filter((c) => c && typeof c.companion_of === 'string' && c.companion_of.trim());
}

/** True when `name` is a companion contract of the record. */
export function isCompanion(rec, name) {
  return companionRows(rec).some((c) => c.name === name);
}

/** Names of the contracts whose coins Covex follows (every contract that is not a companion). */
export function followedNames(rec) {
  return (rec?.contracts || []).filter((c) => !isCompanion(rec, c?.name)).map((c) => c.name);
}

/** Why a set of companion marks cannot be deployed, or '' when it can. Same rules as the server. */
export function companionProblem(contracts) {
  const list = contracts || [];
  const names = new Set(list.map((c) => c.name));
  const comps = new Set(list.filter((c) => c.companionOf).map((c) => c.name));
  for (const c of list) {
    if (!c.companionOf) continue;
    if (c.companionOf === c.name || !names.has(c.companionOf) || comps.has(c.companionOf)) return `${c.name} is a companion of ${c.companionOf}, which must be another contract of the event that is not a companion itself.`;
  }
  if (list.length && list.every((c) => comps.has(c.name))) return 'At least one contract holds its own coins, so not every contract can be a companion.';
  return '';
}

/**
 * What a site gets for each companion: everything it needs to build and read that contract's coins,
 * straight from the server's compile of the signed record. No site bundles a copy of the code.
 */
export function companionsOf(project) {
  const rec = project?.record || {};
  const compiled = project?.compiled || {};
  return companionRows(rec).map((c) => {
    const comp = compiled[c.name] || {};
    return {
      name: c.name,
      companion_of: c.companion_of,
      source: String(c.source || ''),
      ctor_args: Array.isArray(c.ctor_args) ? c.ctor_args : [],
      code_prefix_hex: comp.code_prefix_hex || '',
      code_suffix_hex: comp.code_suffix_hex || '',
      state_fields: comp.state_fields || [],
      state_len: Number(comp.state_len || 0),
      state_offset: Number(comp.state_offset || 0),
      entries: comp.entries || {},
      code_hash: hashHex(comp.template_hash),
      script_hash: comp.script_hash || '',
      script_hex: comp.script_hex || '',
      source_sha256: comp.source_sha256 || '',
      compiler_sha256: comp.compiler_sha256 || '',
    };
  });
}
