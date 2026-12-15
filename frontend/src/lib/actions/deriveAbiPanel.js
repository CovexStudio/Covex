// deriveAbiPanel - tier B of the Atlas honesty model (phase 4).
//
// Wherever the FULL compiler output for a covenant is in hand (a Studio or Sandbox compile,
// or a deploy-through-covex record that stored it), a generic panel derives from the abi
// with zero hand-written descriptors: entrypoint functions become actions, typed arguments
// become validated fields. This module is the pure derivation; the golden test pins the
// fixture document (captured byte-true from the real toolchain) to the expected model, so
// the mapping cannot drift silently.
//
// HONESTY RULES BOUND HERE:
// - Tier B is DECLARED logic. The exact wording every tier B surface must carry is
//   exported from here so the renderer and the strings-level test read one constant.
// - Unknown or future abi types degrade to an inert display, never a guessed field: an
//   argument whose type this build does not speak makes its whole action non-composable.
// - Nothing here invents enforcement claims; the wrapper commitment is the only thing the
//   chain checks, and the wording says so.

export const DECLARED_LOGIC_WORDING =
  'The payload is declared logic; what the chain enforces is the wrapper commitment.';

// The abi argument types this build can render as typed fields. Anything else is unknown
// BY DESIGN: a new compiler type must be added here consciously, with its field kind.
export const KNOWN_ABI_FIELDS = {
  int: 'number',
  bool: 'checkbox',
  bytes: 'hex',
};

function typeNameOf(type) {
  if (typeof type === 'string' && type.trim()) return type.trim();
  if (type && typeof type === 'object' && typeof type.kind === 'string' && type.kind.trim()) {
    return type.kind.trim();
  }
  return '';
}

/**
 * Read entrypoint arguments from either silverc schema.
 * Flat documents carry `abi[]` with `inputs[].type_name`.
 * Portable v1 documents carry one contract under `contracts` and `entries.*.params`.
 * More than one contract is refused: this reader does not pick a contract.
 * Returns null when neither schema is present.
 */
export function readAbiActions(doc) {
  if (!doc || typeof doc !== 'object') return null;
  if (Array.isArray(doc.abi)) {
    return {
      entries: doc.abi,
      contract_name: typeof doc.contract_name === 'string' ? doc.contract_name : null,
      compiler_version: typeof doc.compiler_version === 'string' ? doc.compiler_version : null,
      state_layout: doc.state_layout && typeof doc.state_layout === 'object' ? doc.state_layout : null,
    };
  }
  const contracts = doc.contracts;
  if (!contracts || typeof contracts !== 'object' || Array.isArray(contracts)) return null;
  const names = Object.keys(contracts);
  if (names.length !== 1) return null;
  const entriesObj = contracts[names[0]]?.entries;
  if (!entriesObj || typeof entriesObj !== 'object' || Array.isArray(entriesObj)) return null;
  const entries = Object.entries(entriesObj).map(([name, entry]) => ({
    name,
    inputs: (Array.isArray(entry?.params) ? entry.params : []).map((inp) => ({
      name: inp?.name,
      type_name: typeNameOf(inp?.type),
    })),
  }));
  return {
    entries,
    contract_name: names[0],
    compiler_version: typeof doc.compiler_version === 'string' ? doc.compiler_version : null,
    state_layout: null,
  };
}

/**
 * Derive the tier B panel model from a silverc output document.
 * Accepts the flat `{abi, contract_name, ...}` document and the portable v1
 * document production silverc writes. Returns null when neither schema is present.
 * A signature argument stays an unknown type: this panel does not collect one.
 */
export function deriveAbiPanel(silvercDoc) {
  const read = readAbiActions(silvercDoc);
  if (!read) return null;
  const unknownTypes = new Set();
  const actions = read.entries.map((entry) => {
    const args = (entry.inputs || []).map((inp) => {
      const typeName = String(inp.type_name);
      const field = Object.prototype.hasOwnProperty.call(KNOWN_ABI_FIELDS, typeName)
        ? KNOWN_ABI_FIELDS[typeName]
        : null;
      if (field === null) unknownTypes.add(typeName);
      return { name: String(inp.name), type_name: typeName, field };
    });
    return {
      name: String(entry.name),
      args,
      composable: args.every((a) => a.field !== null),
    };
  });
  const stateLayout = read.state_layout && typeof read.state_layout === 'object'
    ? read.state_layout
    : null;
  return {
    contract_name: read.contract_name,
    compiler_version: read.compiler_version,
    actions,
    state_layout: stateLayout && Object.keys(stateLayout).length > 0 ? stateLayout : null,
    unknown_types: [...unknownTypes].sort(),
  };
}
