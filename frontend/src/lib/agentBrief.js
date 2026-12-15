// agentBrief.js (grokbot3 gb3studio2). The custom covenant lifecycle as data, and the plain text brief an
// owner can paste into any AI agent. public/llms.txt and public/agent-guide.json say the same thing;
// a test keeps the three in step.

import { SITE_ORIGIN } from './siteOrigin.js';

export const AGENT_API_BASE = `${SITE_ORIGIN}/api`;

export const AGENT_STEPS = Object.freeze([
  Object.freeze({
    id: 'compile', n: 1, method: 'POST', path: '/compile', title: 'Compile',
    text: 'Send the SilverScript and one constructor_args entry per parameter. You get the script, its address, the entries and the state layout, or a line and column for the error.',
  }),
  Object.freeze({
    id: 'test', n: 2, method: 'POST', path: '/covenant/exec', title: 'Test an entry',
    text: 'Run one entry of the compiled covenant on the Kaspa engine with a witness and outputs. Nothing is broadcast. The answer says whether the engine accepts it.',
  }),
  Object.freeze({
    id: 'studio', n: 3, method: 'WEB', path: '/sandbox', title: 'Publish through Studio',
    text: 'A person opens Build in a browser, compiles the same source, builds the event interface in Studio and publishes it with one Covex Wallet signature. Covex has no API that publishes an event, and an agent never signs.',
  }),
  Object.freeze({
    id: 'read', n: 4, method: 'GET', path: '/covenants/{covenant_id}', title: 'Read an event',
    text: 'Read a covenant, its coin and its state. GET /covenants lists every live event; GET /openapi.json has every read path.',
  }),
  Object.freeze({
    id: 'relay', n: 5, method: 'POST', path: '/broadcast', title: 'Relay a signed spend',
    text: 'Relay a transaction a person already signed in Covex Wallet to the Covex node. Send it with check_only true first, then again without check_only. The server holds no key and signs nothing.',
  }),
]);

export const AGENT_RULES = Object.freeze([
  'Introspection output scripts are 36 bytes: a 2 byte version prefix plus the 34 byte script. Use byte[36] and new ScriptPubKeyP2PK(pubkey).',
  'tx.daa >= N only passes when the transaction lockTime is at least N.',
  'Test every entry before anyone funds a covenant, and send every relay with check_only true first. A bad script can lock funds for good.',
  'Event text must not contain en or em dashes.',
  'Deadlines are DAA scores. Show a DAA score plus the estimated UTC time.',
]);

export const SILVERLATEST_NOTE = 'SilverScript v1.0.2 (compiler silverscript-latest): POST /compile with {"compiler":"silverscript-latest","source":"<SilverScript>","constructor_args":[...]}. It compiles with the newer SilverScript v1.0.2 compiler installed beside the pinned one. Leave compiler out, or send "silverscript", to keep the pinned compiler that source verification of earlier covenants uses. The answer names the compiler in compiler, compiler_id, compiler_release and compiler_sha256.';

export const ARGENT_NOTE = 'Argent (a test environment that might not be fully finished yet): POST /compile with {"compiler":"argent","source":"<.ag source>"}. argentc writes SilverScript for each actor and the pinned silverc compiles the one you pick. Use the silverscript_source in the answer for every later step.';

export const SITE_DESIGN_NOTE = 'Event interfaces are built in Studio from your own HTML, CSS, script and media, with the toolkit at /site-sdk/v1.js. Studio offers tools only, never ready made designs. Every toolkit call and limit is listed in the Studio toolkit panel.';

export const AGENT_LINKS = Object.freeze({
  llms: '/llms.txt',
  guide: '/agent-guide.json',
});

/** Plain text, no markup, short enough to paste into a chat. */
export function agentBrief() {
  const lines = [
    'Covex Studio brief for an AI agent',
    '',
    'Goal: help a person write, compile and test a SilverScript covenant and its event interface, then publish it themselves through Covex Studio with Covex Wallet.',
    `API base: ${AGENT_API_BASE}`,
    'Full spec: https://covex.studio/agent-guide.json (JSON) and https://covex.studio/llms.txt (text)',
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
    'Never ask for a private key or recovery words. Only the person signs, in Covex Wallet. Test before anything is funded.',
  ];
  return lines.join('\n');
}
