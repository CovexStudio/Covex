// studioExamples.js (grokbot3 gb3studio2, CC-55). Helpers for constructor values in the Build editor.
// Values marked '@wallet' fill from the connected wallet's key. Build ships no starter code
// (owner t220u), so STUDIO_EXAMPLES is empty and the editor opens blank.

export const WALLET_VALUE = '@wallet';

// grokbot3 CC-55 (owner t220u): Build ships no starter code. The editor opens blank.
export const STUDIO_EXAMPLES = Object.freeze([]);

export const exampleById = (id) => STUDIO_EXAMPLES.find((e) => e.id === id) || null;

/** Constructor values for an example, with '@wallet' replaced by the wallet key (or left blank). */
export function exampleValues(example, walletXonly = '') {
  const out = {};
  for (const [name, value] of Object.entries(example?.values || {})) {
    out[name] = value === WALLET_VALUE ? String(walletXonly || '') : value;
  }
  return out;
}

/** Fill only the blank wallet slots, so a wallet that connects later completes the form. */
export function fillWalletSlots(example, current, walletXonly) {
  if (!example || !walletXonly) return current;
  let changed = false;
  const next = { ...current };
  for (const [name, value] of Object.entries(example.values || {})) {
    if (value === WALLET_VALUE && !String(next[name] || '').trim()) { next[name] = walletXonly; changed = true; }
  }
  return changed ? next : current;
}
