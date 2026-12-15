// The six steps from a covenant source to a Studio page.
// A blocked step does not post the covenant and does not send KAS.

import { isCovenantTemplate } from './covenantRail.js';

const ENTRY = /\bentry\s+([A-Za-z_][A-Za-z0-9_]*)/g;

const WITNESS = Object.freeze({
  keep: 'Unsigned keep transaction. This page does not submit it.',
  lower: 'Unsigned lower transaction. This page does not submit it.',
  hold: 'Witness 04c5350aa3. This page does not submit it.',
});

export const CHESS_RAIL = Object.freeze({
  codeBytes: 1024,
  pushLimit: 1_000_000,
  onKaspa: false,
  phases: Object.freeze(['Seeking', 'Live', 'Settled']),
  detail: 'The chess machine code section is 1024 bytes before the state push. The element limit on this page is 1000000 bytes. The local engine accepted one legal ply and that hop was not broadcast. The game is not on Kaspa. The machine timeout witness was accepted. Claim flag sends KAS after the clock. Resign and draw stay off on this table. The compiled clock, resign, and draw entries accepted a witness on their own script.',
});

function entryNames(source) {
  const names = [];
  for (const match of String(source || '').matchAll(ENTRY)) {
    if (!names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

export function planCovenant(source) {
  const text = String(source || '');
  const names = entryNames(text);
  const named = /\b(?:contract|actor)\s+[A-Za-z_]/.test(text);
  const template = named && isCovenantTemplate(text);
  const tested = names.filter((name) => WITNESS[name]);
  const entries = names.map((name) => ({
    name,
    witness: WITNESS[name] || 'No tested witness.',
    sends: false,
  }));
  return {
    posts: false,
    fundable: false,
    onKaspa: false,
    publishes: false,
    template,
    entries,
    chess: CHESS_RAIL,
    steps: [
      {
        id: 'compile',
        title: 'Compile',
        state: named ? 'ready' : 'blocked',
        detail: named
          ? (template
            ? 'This source is a covenant pattern. The pinned compiler can compile SilverScript. The page does not show a lock address for it.'
            : 'The pinned compiler can compile this SilverScript. Fund it with Deploy on Kaspa.')
          : 'Paste a contract or an actor. Argent on this page lowers only the checked-in counter and the Account contract.',
      },
      {
        id: 'witness',
        title: 'Witness',
        state: tested.length ? 'ready' : 'blocked',
        detail: tested.length
          ? `Tested witnesses: ${tested.join(', ')}. Every other entry has no tested witness.`
          : 'No tested witness for these entries. Keep, lower, and hold are the ones this page can describe.',
      },
      {
        id: 'sign',
        title: 'Sign',
        state: 'blocked',
        detail: 'The wallet can be asked to sign the amount-state sighash. This page does not hold a key. The send form signs a hashlock or a single signature.',
      },
      {
        id: 'post',
        title: 'Post',
        state: 'blocked',
        detail: 'No node is connected. A signature is required. This page does not submit a transaction.',
      },
      {
        id: 'index',
        title: 'Index',
        state: 'blocked',
        detail: 'This id is not in the index. A page button stays off until the covenant is indexed.',
      },
      {
        id: 'studio',
        title: 'Studio',
        state: 'ready',
        detail: 'Studio can edit a script-free preview for the entries above. publishes is false. The preview rejects a page script. The buttons do not send KAS.',
      },
    ],
  };
}
