// The custom covenant lifecycle as data. The same steps are on the Developers page.

import { SITE_ORIGIN } from './siteOrigin.js';

export const AGENT_API_BASE = `${SITE_ORIGIN}/api`;

export const AGENT_STEPS = Object.freeze([
  Object.freeze({
    id: 'compile', n: 1, method: 'POST', path: '/compile', title: 'Compile',
    text: 'Send the SilverScript source and one constructor_args value per parameter. Check the returned script and address. Save the compiler version and arguments with the source.',
  }),
  Object.freeze({
    id: 'test', n: 2, method: 'POST', path: '/covenant/exec', title: 'Test an entry',
    text: 'For simulation, use test data and omit node_url and outpoint_hex. Try a valid witness and a failing one. An engine result does not guarantee network acceptance.',
  }),
  Object.freeze({
    id: 'fund', n: 3, method: 'WEB', path: '/build', title: 'Review and fund',
    text: 'Compile the same source with the same settings. Save the recovery files. Check the network, lock, amount, fee and change before approving funding in your wallet.',
  }),
  Object.freeze({
    id: 'studio', n: 4, method: 'WEB', path: '/studio', title: 'Review and publish',
    text: 'Build opens the funded workspace after the node accepts funding. Verify the funding output, check the page files and review the publication record before signing it separately.',
  }),
  Object.freeze({
    id: 'read', n: 5, method: 'GET', path: '/platform/projects/{project_id}', title: 'Read an event',
    text: 'Use the published project ID to read its record. Check the relevant output on Kaspa before relying on its balance or preparing a spend.',
  }),
  Object.freeze({
    id: 'relay', n: 6, method: 'POST', path: '/covenant/broadcast', title: 'Check a covenant spend',
    text: 'Set check_only to true to check the completed transaction without submitting it. Omitting that flag can submit the transaction. Submit only after explicit approval. If the result is uncertain, check the transaction ID before any retry.',
  }),
]);

export const AGENT_RULES = Object.freeze([
  'A standard P2PK output in script introspection uses 36 bytes including the two-byte version. Other scripts can have different lengths.',
  'Check the transaction lockTime and input sequences when testing a timelock.',
  'Only /covenant/broadcast supports this check_only preflight. Never use /broadcast for testing. It can submit a signed transaction.',
  'Test each spending path before funding. A missing recovery path can lock funds permanently.',
  'For deadlines set by DAA score, show the score and label any UTC conversion as an estimate.',
]);

export const SILVERLATEST_NOTE = 'SilverScript v1.0.2 (compiler silverscript-latest): POST /compile with {"compiler":"silverscript-latest","source":"<SilverScript>","constructor_args":[...]}. It compiles with the newer SilverScript v1.0.2 compiler installed beside the pinned one. Leave compiler out, or send "silverscript", to keep the pinned compiler that source verification of earlier covenants uses. The answer names the compiler in compiler, compiler_id, compiler_release and compiler_sha256.';

export const ARGENT_NOTE = 'Argent (a test environment that might not be fully finished yet): POST /compile with {"compiler":"argent","source":"<.ag source>"}. argentc writes SilverScript for each actor and the pinned silverc compiles the one you pick. Use the silverscript_source in the answer for every later step.';

export const SITE_DESIGN_NOTE = 'Draft a page in Studio without a wallet or funding. Check the layout in the static preview and export the project as JSON. Open copy in Build transfers only the source to Build. Page files and input values stay in the local draft. For an interactive page, use /site-sdk/v1.js for supported requests. Page code cannot change the spending rules of a funded output.';

/** Plain text of the build path. */
export function agentBrief() {
  const lines = [
    'Covex Studio build path',
    '',
    'You can design a page locally in Studio before committing KAS. Compile and test the covenant in Build. Review funding and publication separately.',
    `API base: ${AGENT_API_BASE}`,
    '',
    'Steps',
    ...AGENT_STEPS.map((s) => `${s.n}. ${s.method} ${s.path}. ${s.text}`),
    '',
    'Rules',
    ...AGENT_RULES.map((r) => `- ${r}`),
    '',
    SILVERLATEST_NOTE,
    ARGENT_NOTE,
    '',
    SITE_DESIGN_NOTE,
    '',
    'Never ask for a private key or recovery words. Get explicit approval before signing or submitting any transaction.',
  ];
  return lines.join('\n');
}
