// atlas.js - the derivations the /atlas page renders from.
//
// THE SOURCE OF TRUTH IS docs/covenant-lab/covenant-atlas.json. It is generated from eight
// backend and frontend sources by scripts/generate-covenant-atlas.mjs and byte-compared on
// every gate run by scripts/check-covenant-atlas-drift.sh. The frontend reads a byte-for-byte
// copy of it at src/generated/covenant-atlas.json (plus the same document minus its opcode
// table at src/generated/covenant-atlas.core.json), produced by the build's prebuild step,
// frontend/scripts/generate-atlas-data.mjs. HAND-EDITING EITHER COPY IS WHAT
// scripts/check-atlas-frontend-copy.sh CATCHES.
//
// NOTHING IN THIS FILE DECIDES A FACT. Every function here reads the document and reshapes it;
// none of them carries a covenant kind, an opcode, a count, or a status verdict of its own.
// scripts/check-atlas-frontend-copy.sh greps this file for every registry name the Atlas
// carries and fails if one appears as a quoted literal, so "generated, not transcribed" is a
// checked property rather than a promise.

/** snake_case a PascalCase variant name. This mirrors, exactly, the `snake` helper in
 *  scripts/generate-covenant-atlas.mjs, which is what turned a builder variant into the token
 *  the deploy pin is written in. The two have to agree or a roster kind could not be matched
 *  back to its pin entry; kindAliases below is the only caller. */
function snakeCase(value) {
  return String(value).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

/** Every token a roster kind is known by: its own id, and the snake_case of its builder
 *  variant. The Atlas generator resolves the deploy pin through exactly this pair (see
 *  `tokenAliases`), which is why a kind whose id and whose pin token differ still lands on the
 *  right side of the mainnet line. */
export function kindAliases(kind) {
  return [...new Set([kind?.id, snakeCase(kind?.variant), ...(kind?.aliases ?? [])].filter(Boolean))];
}

/** The kinds the Atlas marks mainnet-capable, in roster order. */
export function mainnetKinds(atlas) {
  return (atlas?.kind_roster?.kinds ?? []).filter((k) => k?.status?.mainnet_capable === true);
}

/** The kinds the Atlas does NOT mark mainnet-capable, in roster order. */
export function gatedKinds(atlas) {
  return (atlas?.kind_roster?.kinds ?? []).filter((k) => k?.status?.mainnet_capable !== true);
}

/**
 * Reconcile the roster against the deploy pin, both directions, and report the gaps instead of
 * hiding them.
 *
 *   covered    the pin entries a mainnet-capable roster kind claims, in pin order
 *   unlisted   pin entries no roster kind claims (a kind the live network allows that this page
 *              would not show: the page says so out loud rather than rendering a short list)
 *   unpinned   mainnet-capable roster kinds whose aliases are on no pin entry (impossible while
 *              the Atlas derives the flag FROM the pin, which is exactly why it is worth
 *              asserting: it is the shape a future generator change would break)
 *
 * The page's mainnet list is `covered`, so a test can compare it with mainnet_pin.kinds and the
 * comparison means something.
 */
export function mainnetPinReconciliation(atlas) {
  const pin = atlas?.mainnet_pin?.kinds ?? [];
  const capable = mainnetKinds(atlas);
  const claimed = new Set();
  const unpinned = [];
  for (const kind of capable) {
    const aliases = kindAliases(kind);
    const hit = pin.filter((entry) => aliases.includes(entry));
    if (hit.length === 0) unpinned.push(kind.id);
    for (const entry of hit) claimed.add(entry);
  }
  return {
    covered: pin.filter((entry) => claimed.has(entry)),
    unlisted: pin.filter((entry) => !claimed.has(entry)),
    unpinned,
  };
}

/** The status column keys, taken from the document's own rule block so a new column appears on
 *  the page without anyone editing it. Falls back to the keys on the first kind if the rule
 *  block is ever absent, because a page with no status row is worse than one with unexplained
 *  headings. */
export function statusColumns(atlas) {
  const rules = atlas?.kind_roster?.status_column_rules;
  if (rules && Object.keys(rules).length > 0) return Object.keys(rules);
  const first = atlas?.kind_roster?.kinds?.[0]?.status;
  return first ? Object.keys(first) : [];
}

/** A machine key turned into a heading. Derived, never a lookup table: a column the Atlas grows
 *  gets a readable heading with no edit here. */
export function humanizeKey(key) {
  const words = String(key).split('_').filter(Boolean);
  if (words.length === 0) return '';
  return words.map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ');
}

/** One kind's status row: the column key, its heading, the yes/no the Atlas records, and the
 *  document's own explanation of what that column means. A "no" is returned as false and the
 *  page renders it as a no; nothing here softens one. */
export function statusRow(atlas, kind) {
  const rules = atlas?.kind_roster?.status_column_rules ?? {};
  return statusColumns(atlas).map((key) => ({
    key,
    label: humanizeKey(key),
    value: kind?.status?.[key] === true,
    rule: rules[key] == null ? null : String(rules[key]).replace(/fixed template/g, 'fixed script pattern'),
  }));
}

/** How many of `kinds` answer yes in each status column. Used for the honest summary over the
 *  kinds the live network refuses: every number on that band is counted here, never typed. */
export function statusTally(atlas, kinds) {
  return statusColumns(atlas).map((key) => ({
    key,
    label: humanizeKey(key),
    yes: kinds.filter((k) => k?.status?.[key] === true).length,
    total: kinds.length,
    rule: atlas?.kind_roster?.status_column_rules?.[key] == null ? null : String(atlas.kind_roster.status_column_rules[key]).replace(/fixed template/g, 'fixed script pattern'),
  }));
}

/** A parameter's displayed name. Fixed-arity params carry a role; a variable-arity param
 *  carries a role_format with a brace placeholder instead, and that format IS the honest name
 *  (the count is not known until a covenant is decompiled). */
export function paramName(param) {
  return param?.role ?? param?.role_format ?? '';
}

/** The distinct opcode classes present in a table, in first-seen order. The filter chips are
 *  built from this, so a new class from the disassembler appears as a chip on its own. */
export function opcodeClasses(rows) {
  const seen = [];
  for (const row of rows ?? []) {
    if (row?.class && !seen.includes(row.class)) seen.push(row.class);
  }
  return seen;
}

/**
 * Filter the opcode table.
 *   query          matched against the byte (decimal), the hex, the name, the class and the
 *                  covenant-era overlay name, case-insensitively
 *   klass          exact class match, or null for every class
 *   executableOnly only rows the pinned engine can execute
 */
export function filterOpcodes(rows, { query = '', klass = null, executableOnly = false } = {}) {
  const q = query.trim().toLowerCase();
  return (rows ?? []).filter((row) => {
    if (executableOnly && row.engine_executable !== true) return false;
    if (klass && row.class !== klass) return false;
    if (!q) return true;
    const haystack = [
      String(row.byte),
      row.hex,
      row.name,
      row.class,
      row.covenant_era_overlay?.name,
      row.covenant_era_overlay?.kip,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

/** A stable, readable anchor id for a roster kind, so every kind on the page is linkable and
 *  the in-page jump list is generated with it. Derived from the id the Atlas carries. */
export function kindAnchor(kind) {
  return `kind-${String(kind?.id ?? '').replace(/[^a-z0-9_-]/gi, '-')}`;
}
