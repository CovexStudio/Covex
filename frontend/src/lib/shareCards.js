export const SHARE_TITLE = 'Covex: Build, publish and play covenant events on Kaspa';
export const DEFAULT_DESC =
  'The studio for Kaspa covenants. Write the rules in SilverScript, build the event interface in Studio and publish both with one signature.';
export const EVENT_DESC = 'A live event on Kaspa. Its covenant holds the KAS, checks every move and pays out by its own rules.';
export const STUDIO_DESC =
  'Build the event interface for a covenant in the Studio workspace. Publishing takes one Covex Wallet signature and never changes the covenant itself.';

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

export const CARDS = {
  main: { file: '/og/v3/main.png', alt: 'Covex: build covenants on Kaspa. Write the rules, build the event interface and publish both with one signature.' },
  explore: { file: '/og/v3/explore.png', alt: 'Covex Explore: live covenant events on Kaspa.' },
  build: { file: '/og/v3/build.png', alt: 'Covex Build: write rules for Kaspa in SilverScript, compile and deploy with one signature.' },
  studio: { file: '/og/v3/studio.png', alt: 'Covex Studio: build the interface for your covenant with live phone and desktop previews.' },
  opcodes: { file: '/og/v3/opcodes.png', alt: 'Covex Opcodes: every Kaspa opcode, what it does and how to write it in SilverScript.' },
  events: { file: '/og/v3/events.png', alt: 'Covex events: play covenant events on Kaspa where every move is checked by its covenant.' },
};

const BUILD_DESC =
  'Write a Kaspa covenant in SilverScript, enter its starting values and compile it. Test every entry before any KAS moves, or claim a covenant you made elsewhere, then design its interface in Studio.';

export const ROUTES = [
  { p: '/', t: 'Explore', d: DEFAULT_DESC, card: 'main', s: SHARE_TITLE },
  { p: '/explore', t: 'Explore', d: 'Browse live covenant events on Kaspa. Each one holds real KAS under rules enforced by Kaspa consensus, never by Covex.', card: 'explore', s: 'Live covenant events on Kaspa, Covex' },
  { p: '/design', t: 'Logic Studio', s: 'Logic Studio for Kaspa covenants, Covex', d: 'Explore Kaspa covenant rules in Guided, Visual and Advanced modes. Simulate scenarios in isolation and import or export a project.', card: 'studio' },
  { p: '/activity', private: true, t: 'My activity', d: 'Review your balance, events, co-signing requests and drafts on this device.' },
  { p: '/studio/manage', private: true, t: 'Manage covenant', d: 'Review covenant actions with your connected wallet.' },
  { p: '/studio/my-covenants', private: true, t: 'My covenants', d: 'Review the covenants associated with your connected wallet.' },
  { p: '/studio/publish', private: true, t: 'Publish', d: 'Review your project and publication settings.' },
  { p: '/studio', t: 'Studio', d: 'The Covex Studio workspace: code editor, live phone and desktop previews, terminal, test bench, covers and checks. Build the interface for your covenant and publish it with one Covex Wallet signature.', card: 'studio', s: 'Covex Studio: build the interface for your covenant' },
  { p: '/build', alias: '/sandbox', t: 'Build', d: BUILD_DESC, card: 'build', s: 'Build covenants in SilverScript, Covex' },
  { p: '/pricing', t: 'Pricing', d: 'Building and publishing on Covex is free. A paid tier is one payment that lists your events above lower tiers on Explore for a fixed validity period, then lapses. Within a tier, more locked KAS ranks higher.' },
  { p: '/about', t: 'About Covex', d: 'Covex is a studio and showcase for Kaspa covenants. Creators write the rules, build an event interface around them and publish with one signature. Kaspa enforces the rules.' },
  { p: '/whitepaper', t: 'Whitepaper', d: 'The Covex whitepaper: Kaspa covenants after Toccata, the compiler, Studio and the sandboxed event interface, Covex Wallet, placement, and who is trusted for what.' },
  { p: '/atlas', alias: '/opcodes', t: 'Covenant kinds', d: 'Which covenant kinds the live network accepts today, what each is made of, and the script bytes the engine executes.' },
  { p: '/opcodes', t: 'Opcodes', d: 'Every opcode the Kaspa engine executes, what it does, and how to write it in SilverScript on Covex.', card: 'opcodes', s: 'Every Kaspa opcode, explained, Covex' },
  { p: '/readme', t: 'How Covex works', d: 'How a Covex event works from start to finish: the one publish path, placement, Details, results and signers, co-signing, live data, chat, fees and what happens when a covenant is spent.' },
  { p: '/kaspa', t: 'What is Kaspa', d: 'Kaspa is a proof-of-work blockDAG ordered by GHOSTDAG at 10 blocks per second. Toccata made covenants valid on 30 June 2026.' },
  { p: '/treasury', t: 'Placement payments', d: 'The Covex treasury address, its balance and every confirmed tier payment. A paid tier is one payment for a fixed validity period of placement, then lapses.' },
  { p: '/developers', t: 'Developer API', d: 'The public Covex API. Reads need no key. Every covenant action is reviewed and signed in Covex Wallet, and no API token can sign for a covenant.' },
  { p: '/terms', t: 'Terms', d: 'Covex is non-custodial software for Kaspa covenants. You sign with your own wallet, creators are responsible for their events, and confirmed transactions are final.' },
  { p: '/privacy', t: 'Privacy', d: 'Covex has no accounts, no cookies of its own and no third-party analytics. What Covex stores, what stays in your browser and what is public on Kaspa.' },
  { p: '/risk', t: 'Risk disclosure', d: 'Covenants can lose funds. Code can have bugs, signers can fail or lie, and confirmed transactions are final. Read the Details of an event before you put KAS in.' },
  { p: '/recover', private: true, t: 'Recover funds', d: 'Spend a coin you hold under a covenant without the event interface, as long as you have its script and the keys or secrets it asks for.' },
  { p: '/sandbox', t: 'Build', d: BUILD_DESC, card: 'build', s: 'Build covenants in SilverScript, Covex' },
  { p: '/cosign', private: true, t: 'Co-sign', d: 'Add your signature to a spend that needs several signers. Covex Wallet shows what the spend does before you sign.' },
  { p: '/studio/s/', t: 'Claimed covenant', d: 'A covenant on Kaspa claimed by its owner with a signed proof. Its actions and readouts come from its own code.', card: 'studio' },
  { p: '/composer', alias: '/studio', t: 'Composer', d: 'The visual covenant composer is switched off. Nothing on this page can move funds.' },
  { p: '/covenant/', t: 'Covenant', d: 'A live Kaspa covenant on Covex: its coin, its rules and the event interface its creator built.', card: 'events' },
  { p: '/embed/covenant/', t: 'Covenant', d: 'A live Kaspa covenant on Covex: its coin, its rules and the event interface its creator built.', card: 'events' },
  { p: '/address/', t: 'Address', d: 'A Kaspa address on Covex: the covenants it created and used.' },
];

export const EVENT_SHELLS = { title: 'Play covenant events on Kaspa, Covex', desc: EVENT_DESC, card: 'events' };

export function shareTitleOf(route) {
  if (route && route.s) return route.s;
  if (route && route.t) return route.t + ', Covex';
  return SHARE_TITLE;
}

export function cardOf(key) {
  return CARDS[key] || CARDS.main;
}

// Only publish known paths. A project key, wallet address, draft or signing
// context must never be copied into canonical URLs, share tags or a sitemap.
export function routeMetadata(input) {
  const path = String(input).split(/[?#]/, 1)[0].replace(/\/+$/, '') || '/';
  const route = ROUTES.find(r => r.p === path && !r.p.endsWith('/')) ||
    (path === '/' ? ROUTES.find(r => r.p === '/') : null);
  if (route) {
    const card = route.alias ? ROUTES.find(r => r.p === route.alias) : route;
    return { route: card, canonical: route.private ? null : card.p, index: !route.private && !route.alias };
  }
  // Public immutable transaction identifiers, including a possible output index.
  const publicId = /^\/covenant\/[a-f0-9]{64}(?::[0-9]{1,10})?$/i.test(path) ||
    /^\/(?:studio\/)?c\/[a-z0-9_-]{1,48}\/[a-f0-9]{64}(?::[0-9]{1,10})?$/i.test(path) ||
    /^\/studio\/games\/chess\/[a-f0-9]{64}\/[a-f0-9]{64}$/i.test(path);
  return { route: null, canonical: publicId ? path : null, index: publicId };
}
