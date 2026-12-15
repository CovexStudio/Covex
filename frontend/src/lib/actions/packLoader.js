// packLoader - the owner-controlled covenant pack loader (Atlas phase 5b).
//
// Packs are data-only families recognized by SCRIPT COMMITMENT, never by product name,
// validated by scripts/check-covenant-packs.mjs before they can ever be committed. This
// loader is FEATURE-FLAGGED OFF by default (the owner's standing policy: packs are
// owner-loaded only, off in production until decided otherwise): with the flag unset the
// loader returns nothing, and a test pins that default.
//
// Defense in depth even behind the flag: a pack whose strings carry markup or whose shape
// is not the minimal contract is dropped here too - the renderer must never see a string
// the gate would have refused. Enforcement reality stays with the decompiler pipeline; a
// pack cannot restyle it because nothing here reads or forwards such keys.

export const PACKS_ENABLED = import.meta.env?.VITE_COVEX_PACKS_ENABLED === '1';

// Owner-loaded pack files, bundled only when present in the tree.
const modules = import.meta.glob('../../packs/*.json', { eager: true });

function clean(pack) {
  if (!pack || typeof pack !== 'object') return null;
  if (pack.version !== 1) return null;
  const commitments = pack.recognition?.script_commitments;
  if (!Array.isArray(commitments) || commitments.length === 0) return null;
  const hexOk = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
  if (!commitments.every(hexOk)) return null;
  const plain = (s) => typeof s === 'string' && !/[<>]/.test(s) && !/kaspa:[a-z0-9]{6,}/i.test(s);
  if (!plain(pack.pack_name)) return null;
  const covenants = (pack.covenants || []).filter(
    (c) => c && hexOk(c.script_commitment) && commitments.includes(c.script_commitment)
      && plain(c.display_label) && typeof c.descriptor_kind === 'string',
  );
  if (covenants.length === 0) return null;
  return { pack_name: pack.pack_name, covenants };
}

/** Every loaded, cleaned pack - or nothing at all while the owner flag is off. */
export function loadPacks() {
  if (!PACKS_ENABLED) return [];
  return Object.values(modules)
    .map((m) => clean(m?.default ?? m))
    .filter(Boolean);
}

/** The pack covenant recognized by this exact script commitment, if any. */
export function findPackCovenant(commitmentHex) {
  const needle = String(commitmentHex || '').toLowerCase();
  for (const pack of loadPacks()) {
    const hit = pack.covenants.find((c) => c.script_commitment === needle);
    if (hit) return { pack_name: pack.pack_name, ...hit };
  }
  return null;
}
