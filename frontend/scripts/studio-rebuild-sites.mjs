#!/usr/bin/env node
// Republish every site this wallet created, using Studio puck blocks only.
import { homePath } from './operator-paths.mjs';
import { readFileSync } from 'node:fs';
import { bytesToHex, hexToBytes } from '../src/lib/redeemer/covenantRedeemer.js';
import { buyBoard as luckyBuy, decodeRaffleRedeem as luckyDecode, redeemRaffle as luckyRedeem } from '../src/lib/luckyKaspian.js';
import { buyBoard as tenBuy, decodeRaffleRedeem as tenDecode, redeemRaffle as tenRedeem } from '../src/lib/ticket10.js';
import { dataPushesHex, pickContinuationOutput, redeemHexFromP2shSignatureScript } from '../src/lib/liveP2shFollow.js';
import { signPersonalMessage } from '../src/wallet/core/signMessage.js';

const API = 'https://covex.studio/api';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const WALLET_PATH = homePath('.kaspa-wallets/agent-mainnet.json');
const FIELDS = ['name','description','fee_percent','pot_return_percent','reusable','allow_topups','custom_ui_code','theme','puck_data','disclosure','surface','resolution_mode','custom_oracle_key','game_type'];

const SITES = [
  { id: 'd294126399a145e3d21281f85e8af1d42457fb735ed889320077fe7c27c4fcf1', kind: 'lucky' },
  { id: '2a351f689231b3d4895ec7af8cce5eaa52b9fdd250f5f1f65b96438a1743d026', kind: 'ten' },
  { id: 'f010c76cf04ac928cfcaa3d359c52047fd53b42c203a1a521a1698586166cd2c', kind: 'deadman' },
  { id: '6fedfc58cd64d7147af887cd481958bd3f97c4be5d4f0d965ac944936e2f3779', kind: 'chess' },
  { id: '02fa8e5d680dedeead3d00b6b8a838057c5b8d91f266de451fefdd47deaabc6c', kind: 'checkers' },
  { id: 'b296139e539a298736131ca983470af44fdaca5c2af4a43e71eb203d67058237', kind: 'ath' },
  { id: '026c8d708704f40ff5b02bb155d32d30433e07c49842c87ead26189628670679', kind: 'ath' },
  { id: 'db9dfe76b4270411f47bb03d7da2107f5890b6cb4c9fa92a4b2ec9970fe75ba6', kind: 'paths', look: 'public' },
  { id: '41e94b872c9bab17aadc4f2c9abba248f123709144902c5c1da05014ab811737', kind: 'paths', look: 'night' },
  { id: '100b20f93b35900a1acd37c331f78d1fd015b404c4d67671b046bf98922794be', kind: 'paths', look: 'twopaths' },
  { id: '7dcf49a0fef9c4ab545ef14d4d0eafc4fee0d202f027c318127007979d346636', kind: 'paths', look: 'kas' },
  { id: '06989b50cb9e0b1ebadd87820ed375dc610cab63eaa5466588ca412ecc64bf78', kind: 'paths', look: 'eth' },
  { id: '75cd72554f9fe55560fe7a547d6cd8fef23ce3a03540e5f3d723fee069cf411c', kind: 'paths', look: 'btc' },
  { id: 'c758dc803c3689c08603aa6dcf72a71ae80b9576e35f9dfdf4842596dbdc935d', kind: 'courier' },
  { id: '25e200bd041340aaa2b7c2f05ac74e749b2670635135e9c68a1355ead0c13991', kind: 'lucky_seed' },
  { id: 'f0e1daba64cd7101eb68beb12d685db164bd4f5b897b50fda71e56433631553f', kind: 'year' },
];

function jsonWireValue(value) {
  if (value === undefined) return null;
  const encoded = JSON.stringify(value);
  if (encoded === undefined) return null;
  return JSON.parse(encoded);
}
function normalize(payload = {}) {
  return Object.fromEntries(FIELDS.map((field) => [field, jsonWireValue(payload[field])]));
}
function canonicalJson(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
async function digestOf(payload) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(normalize(payload))));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
async function api(path, opts = {}) {
  const res = await fetch(`${API}${path}`, {
    ...opts,
    headers: { 'User-Agent': UA, Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* */ }
  return { ok: res.ok, status: res.status, json, text: text.slice(0, 800) };
}
function block(type, props) {
  return { type, props: { ...props, id: props.id || `${type}-s` } };
}
function root(title, extra = {}) {
  return {
    props: {
      title,
      accentColor: extra.accent || '#49EACB',
      backgroundPreset: extra.bg || 'kaspa-hero',
      fontFamily: extra.font || 'display',
      contentWidth: 'full',
      pageGutter: 'native',
      blockRhythm: 'native',
      cornerRadius: 'refined',
      surfaceStyle: 'solid',
      shadowDepth: 'flat',
      borderWeight: 'none',
      motion: 'gentle',
    },
  };
}

function cover(name, sentence, image, cta, extra = {}) {
  return block('CoverStage', {
    id: extra.id || 'cv-cover',
    kicker: extra.kicker || 'On Kaspa',
    title: name,
    subtitle: sentence,
    imageUrl: image,
    ctaLabel: cta.label,
    ctaAction: cta.action,
    aLabel: 'Locked', aValue: '{{total_locked}}',
    bLabel: 'Status', bValue: '{{status}}',
    cLabel: 'DAA', cValue: '{{tip_daa}}',
  });
}
function flow(id, title, steps) {
  return block('ProcessFlow', { id, title, steps });
}
function proof(id, caption) {
  return block('ProofBar', { id, caption });
}
function chips(id, items) {
  return block('ChipRow', { id, items: Array.isArray(items) ? items.join('\n') : items });
}
function bento(id, cells) {
  const [a, b, c, d] = cells;
  return block('BentoGrid', {
    id,
    aTitle: a?.title || '',
    aBody: a?.body || '',
    bTitle: b?.title || '',
    bBody: b?.body || '',
    cTitle: c?.title || '',
    cBody: c?.body || '',
    dTitle: d?.title || '',
    dBody: d?.body || '',
  });
}

function luckyPuck() {
  return {
    root: root('Lucky Kaspian', { bg: 'kaspa-hero', accent: '#49EACB' }),
    content: [
      cover('Lucky Kaspian', 'Fifty seats of 1 KAS. The board is the live lock. Connect Covex Wallet to see seats you hold, then buy an open one.', '/event-photos/lucky-kaspian-hero.jpg', { label: 'Buy 1 ticket', action: 'interact' }, { id: 'lk-cover', kicker: 'Fifty mint seats' }),
      chips('lk-chips', ['Fifty mint seats', '1 KAS a seat', 'Script names every owner']),
      block('StatsBand', { id: 'lk-band', aLabel: 'Locked', aValue: '{{total_locked}}', bLabel: 'Taken', bValue: '{{raffle_filled}} / {{raffle_tickets}}', cLabel: 'A seat', cValue: '1 KAS', dLabel: 'Opened seat', dValue: '49 KAS' }),
      bento('lk-bento', [
        { title: 'The board', body: 'Fifty named seats. A buy hops this P2SH. This page cannot rewrite a taken seat.' },
        { title: 'Your key', body: 'Covex Wallet opens on Buy. The script records the sitting key.' },
        { title: 'Draw', body: 'When the board is full, Draw names a seat from script secrets.' },
        { title: 'Refund', body: 'If a draw never happens, Refund opens after the encoded DAA.' },
      ]),
      flow('lk-flow', 'How a seat works', [
        { label: 'Connect', detail: 'Covex Wallet opens on the same click as Buy.' },
        { label: 'Sit', detail: '1 KAS locks into this P2SH. The board names your key.' },
        { label: 'Hold', detail: 'The script names every owner. This page cannot rewrite a seat.' },
      ]),
      block('TicketBoard', { id: 'lk-board', title: 'The hall', emptyText: 'The board fills as tickets lock. Connect Covex Wallet to see seats you already hold.', ctaLabel: 'Buy' }),
      proof('lk-proof', 'P2SH on Kaspa. Compare this address with an explorer you trust.'),
      block('ReleaseCondition', { id: 'lk-rel', title: 'What releases these funds', showEvidence: 'yes' }),
      block('Footer', { id: 'lk-foot', text: 'Lucky Kaspian · fifty 1 KAS seats on Kaspa', showNetwork: 'no' }),
    ],
  };
}

function tenPuck() {
  return {
    root: root('Raffle King', { bg: 'gold-prestige', accent: '#E8AF34' }),
    content: [
      cover('Raffle King', 'Ten seats of 10 KAS. Gold hall. The board is the live lock. Connect Covex Wallet to buy an open seat.', '/event-photos/raffle-king-stage.jpg', { label: 'Buy 1 ticket', action: 'interact' }, { id: 'rk-cover', kicker: 'Ten gold seats' }),
      chips('rk-chips', ['Ten gold seats', '10 KAS a seat', 'Gold hall on Kaspa']),
      block('StatsBand', { id: 'rk-band', aLabel: 'Locked', aValue: '{{total_locked}}', bLabel: 'Taken', bValue: '{{raffle_filled}} / {{raffle_tickets}}', cLabel: 'A seat', cValue: '10 KAS', dLabel: 'Opened seat', dValue: '98 KAS' }),
      bento('rk-bento', [
        { title: 'The gold hall', body: 'Ten named seats. A buy hops this P2SH. This page cannot move a taken seat.' },
        { title: 'Ten KAS', body: 'Covex Wallet opens on Buy. The script records the sitting key.' },
        { title: 'Draw', body: 'When ten seats are taken, Draw names a seat from script secrets.' },
        { title: 'Refund', body: 'If a draw never happens, Refund opens after the encoded DAA.' },
      ]),
      flow('rk-flow', 'How a gold seat works', [
        { label: 'Connect', detail: 'Covex Wallet opens on Buy.' },
        { label: 'Lock 10 KAS', detail: 'The script names your key on that seat.' },
        { label: 'Hold', detail: 'This page cannot move a taken seat.' },
      ]),
      block('TicketBoard', { id: 'rk-board', title: 'The gold hall', emptyText: 'The board fills as tickets lock. Connect Covex Wallet to see seats you already hold.', ctaLabel: 'Buy' }),
      proof('rk-proof', 'P2SH on Kaspa. Compare this address with an explorer you trust.'),
      block('ReleaseCondition', { id: 'rk-rel', title: 'What releases these funds', showEvidence: 'yes' }),
      block('Footer', { id: 'rk-foot', text: 'Raffle King · ten 10 KAS seats on Kaspa', showNetwork: 'no' }),
    ],
  };
}

function deadmanPuck() {
  return {
    root: root("Deadman's Switch", { bg: 'dusk', accent: '#FB923C', font: 'display' }),
    content: [
      cover("Deadman's Switch", 'You choose the amount, the wait, and the heir. Your key can move it any time. After the DAA score, the heir key can take it.', '/event-photos/quiet-chair.jpg', { label: 'Arm a switch', action: 'interact' }, { id: 'dm-cover', kicker: 'Silence window' }),
      chips('dm-chips', ['Owner key', 'Heir key', 'Silence window']),
      bento('dm-bento', [
        { title: 'Arm', body: 'Set amount, wait, and heir. Covex Wallet signs the lock on the same click.' },
        { title: 'Stay present', body: 'The owner key can move the coin before the window closes.' },
        { title: 'Heir', body: 'After the DAA score, the heir key can take it. The owner cannot block a valid heir spend.' },
        { title: 'On Kaspa', body: 'Amount, wait, and heir live in the redeem. This page cannot rewrite them.' },
      ]),
      flow('dm-flow', 'Owner or heir', [
        { label: 'Arm', detail: 'Set amount, wait, and heir. Covex Wallet signs the lock.' },
        { label: 'Stay present', detail: 'The owner key can move the coin before the window closes.' },
        { label: 'Heir', detail: 'After the DAA score, the heir key can take it.' },
      ]),
      block('SwitchBoard', { id: 'dm-board', title: 'The switch', helper: 'Amount, wait, and heir are yours. Arm a new switch, stay present on this one, or take the coin.' }),
      proof('dm-proof', 'P2SH on Kaspa. Compare this address with an explorer you trust.'),
      block('ReleaseCondition', { id: 'dm-rel', title: 'What releases these funds', showEvidence: 'yes' }),
      block('Footer', { id: 'dm-foot', text: "Deadman's Switch · owner or heir on Kaspa", showNetwork: 'no' }),
    ],
  };
}

const PATH_LOOK = {
  public: { bg: 'horizon', accent: '#49EACB', hero: '/event-photos/kas-coin.jpg', topup: true },
  night: { bg: 'dusk', accent: '#C084FC', hero: '/event-photos/night-reveal-door.jpg', topup: false },
  twopaths: { bg: 'purple-mystic', accent: '#A855F7', hero: '/event-photos/site-twopaths.jpg', topup: false },
  kas: { bg: 'forest', accent: '#4ADE80', hero: '/event-photos/kas-lagoon.jpg', topup: false },
  eth: { bg: 'aurora', accent: '#A855F7', hero: '/event-photos/eth-glass.jpg', topup: false },
  btc: { bg: 'gold-prestige', accent: '#E8AF34', hero: '/event-photos/btc-highway.jpg', topup: false },
};

function pathsPuck(name, sentence, look = 'twopaths') {
  const skin = PATH_LOOK[look] || PATH_LOOK.twopaths;
  const content = [
    cover(name, sentence, skin.hero, { label: 'Choose a path', action: 'interact' }, { id: 'pt-cover', kicker: 'YES · NO · refund' }),
    chips('pt-chips', ['YES', 'NO', 'Refund after delay']),
    bento('pt-bento', [
      { title: 'YES', body: 'The matching preimage plus that side\'s key spends it.' },
      { title: 'NO', body: 'The other preimage plus its key spends it.' },
      { title: 'Refund', body: 'If both stay silent, the funder returns after the encoded delay.' },
      { title: 'Settlement', body: 'This site will not broadcast a market settlement. Kaspa pays the matching key.' },
    ]),
    flow('pt-flow', 'Three doors, one coin', [
      { label: 'YES', detail: 'The matching preimage plus that side\'s key spends it.' },
      { label: 'NO', detail: 'The other preimage plus its key spends it.' },
      { label: 'Refund', detail: 'If both stay silent, the funder returns after the encoded delay.' },
    ]),
    block('OutcomeBoard', { id: 'pt-out', title: 'Choose a path', yesLabel: 'YES', noLabel: 'NO', refundLabel: 'Refund' }),
  ];
  content.push(
    proof('pt-proof', 'P2SH on Kaspa. This site will not broadcast a market settlement.'),
    block('ReleaseCondition', { id: 'pt-rel', title: 'What releases these funds', showEvidence: 'yes' }),
    block('Footer', { id: 'pt-foot', text: `${name} · two paths on Kaspa`, showNetwork: 'no' }),
  );
  return { root: root(name, { bg: skin.bg, accent: skin.accent }), content };
}

function boardPuck(name, sentence, preset) {
  const chess = preset === 'chess';
  const hero = chess ? '/event-photos/chess-night.jpg' : '/bg-checkers.jpg';
  const accent = chess ? '#4ADE80' : '#F472B6';
  const bg = chess ? 'forest' : 'midnight';
  const kicker = chess ? 'Illustration' : 'Spent record';
  const lead = sentence
    || (chess
      ? 'A chess illustration on a hashlock. Playable tables open on /chess. This page does not start a match.'
      : 'This coin is spent. There is no checkers match on this lock.');
  const note = chess
    ? 'Playable Kaspa Chess is the /chess hall. This coin is a hashlock record. Spend tools below come from the redeem bytes on this coin.'
    : 'This address does not open a board, assign a seat, or pay a winner. Spend tools below come from the redeem bytes on this coin.';
  return {
    root: root(name, { bg, accent }),
    content: [
      cover(name, lead, hero, { label: '', action: 'interact' }, { id: 'bd-cover', kicker }),
      chips('bd-chips', chess ? ['Illustration', 'Hashlock record', 'Play on /chess'] : ['Spent record', 'No board', 'No seats']),
      block('Callout', { id: 'bd-note', title: chess ? 'This page does not start a match' : 'There is no checkers match here', body: note, tone: 'info' }),
      block('StatsBand', { id: 'bd-band', aLabel: 'Locked', aValue: '{{total_locked}}', bLabel: 'Status', bValue: '{{status}}', cLabel: 'DAA', cValue: '{{tip_daa}}', dLabel: 'Network', dValue: '{{network}}' }),
      block('OpcodeActionBar', { id: 'bd-ops', heading: 'What this lock can do', emptyText: 'Spend tools come from the redeem bytes on this page.' }),
      block('ReleaseCondition', { id: 'bd-rel', title: 'What releases these funds', showEvidence: 'yes' }),
      block('Footer', { id: 'bd-foot', text: `${name} · Kaspa`, showNetwork: 'no' }),
    ],
  };
}

function secretPuck(name, sentence) {
  return {
    root: root(name, { bg: 'midnight' }),
    content: [
      cover(name, sentence, '/ath-bg.jpg', { label: 'Review this lock', action: 'interact' }, { id: 'sc-cover', kicker: 'Hashlock' }),
      block('Callout', { id: 'sc-note', title: 'The secret is not enough', body: 'The script checks the preimage and a signature. A leaked secret alone cannot move the coin. New tickets stay closed on this page.', tone: 'info' }),
      block('SignedPrice', { id: 'sc-px' }),
      block('StatsBand', { id: 'sc-band', aLabel: 'Locked', aValue: '{{total_locked}}', bLabel: 'Status', bValue: '{{status}}', cLabel: 'DAA', cValue: '{{tip_daa}}', dLabel: 'Network', dValue: '{{network}}' }),
      block('OpcodeActionBar', { id: 'sc-ops', heading: 'What this lock can do', emptyText: 'Reveal appears when this lock records a hashlock spend.' }),
      block('ReleaseCondition', { id: 'sc-rel', title: 'What releases these funds', showEvidence: 'yes' }),
      block('Footer', { id: 'sc-foot', text: `${name} · Kaspa`, showNetwork: 'no' }),
    ],
  };
}

function courierPuck(name, sentence) {
  return {
    root: root(name || 'Courier Seal', { bg: 'ocean', accent: '#38BDF8' }),
    content: [
      cover(name || 'Courier Seal', sentence || 'The receiver opens it with a secret. If they never do, you can take it back after the window.', '/event-photos/sealed-envelope.jpg', { label: 'Open with the secret', action: 'interact' }, { id: 'cs-cover', kicker: 'Sealed letter' }),
      chips('cs-chips', ['Secret', 'Receiver key', 'Sender refund']),
      bento('cs-bento', [
        { title: 'Secret', body: 'The receiver reveals the preimage. A leaked secret alone cannot move the coin.' },
        { title: 'Signature', body: 'The same spend still needs the receiver key.' },
        { title: 'Refund', body: 'If they never open it, the sender returns after the window.' },
        { title: 'On Kaspa', body: 'Hash, keys, and delay live in the redeem. This page cannot rewrite them.' },
      ]),
      flow('cs-flow', 'How the seal opens', [
        { label: 'Secret', detail: 'The receiver reveals the preimage.' },
        { label: 'Signature', detail: 'The same spend still needs the receiver key.' },
        { label: 'Refund', detail: 'If they never open it, the sender returns after the window.' },
      ]),
      block('Callout', { id: 'cs-note', title: 'The secret is not enough', body: 'The script checks the preimage and a signature. A leaked secret alone cannot move the coin.', tone: 'info' }),
      block('OpcodeActionBar', { id: 'cs-ops', heading: 'What this lock can do', emptyText: 'Reveal appears when this lock records a hashlock spend.' }),
      proof('cs-proof', 'P2SH on Kaspa. Compare this address with an explorer you trust.'),
      block('ReleaseCondition', { id: 'cs-rel', title: 'What releases these funds', showEvidence: 'yes' }),
      block('Footer', { id: 'cs-foot', text: `${name || 'Courier Seal'} · sealed payment on Kaspa`, showNetwork: 'no' }),
    ],
  };
}

function seedPuck() {
  return {
    root: root('Lucky Kaspian', { bg: 'midnight' }),
    content: [
      cover('Lucky Kaspian seed', 'This is the first Lucky Kaspian seed. Ticket buys stay on the live fifty-seat hall.', '/event-photos/lucky-kaspian-hero.jpg', { label: '', action: 'interact' }, { id: 'ls-cover', kicker: 'Seed record' }),
      block('Callout', { id: 'ls-note', title: 'First Lucky seed', body: 'This is the first Lucky Kaspian seed. Ticket buys stay on the live fifty-seat hall. This coin stays on its own script.', tone: 'info' }),
      block('StatsBand', { id: 'ls-band', aLabel: 'Locked', aValue: '{{total_locked}}', bLabel: 'Status', bValue: '{{status}}', cLabel: 'DAA', cValue: '{{tip_daa}}', dLabel: 'Network', dValue: '{{network}}' }),
      block('ReleaseCondition', { id: 'ls-rel', title: 'What releases these funds', showEvidence: 'yes' }),
      block('Footer', { id: 'ls-foot', text: 'Lucky Kaspian first seed · Kaspa', showNetwork: 'no' }),
    ],
  };
}

function yearPuck() {
  return {
    root: root('The Year Gate', { bg: 'horizon', accent: '#49EACB' }),
    content: [
      cover('The Year Gate', 'One coin. About one year of coin age. Any wallet can add KAS. YES, NO, or refund.', '/event-photos/kas-storm.jpg', { label: 'Add KAS', action: 'deposit' }, { id: 'yg-cover', kicker: 'A year of coin age' }),
      chips('yg-chips', ['Public lock', 'Coin age', 'YES · NO · refund']),
      bento('yg-bento', [
        { title: 'Add', body: 'Any wallet can lock more KAS into this same script.' },
        { title: 'Wait', body: 'The coin has to age. The DAA is in the redeem.' },
        { title: 'Path', body: 'YES, NO, or refund. Kaspa pays the matching key.' },
        { title: 'Settlement', body: 'This site will not broadcast a market settlement.' },
      ]),
      flow('yg-flow', 'How the gate opens', [
        { label: 'Add', detail: 'Any wallet can lock more KAS into this same script.' },
        { label: 'Wait', detail: 'The coin has to age. The DAA is in the redeem.' },
        { label: 'Path', detail: 'YES, NO, or refund. This site will not broadcast a settlement.' },
      ]),
      block('OutcomeBoard', { id: 'yg-out', title: 'Open a path', yesLabel: 'Open YES', noLabel: 'Open NO', refundLabel: 'Refund after the wait' }),
      proof('yg-proof', 'P2SH on Kaspa. This site will not broadcast a market settlement.'),
      block('ReleaseCondition', { id: 'yg-rel', title: 'What releases these funds', showEvidence: 'yes' }),
      block('Footer', { id: 'yg-foot', text: 'The Year Gate · public lock on Kaspa', showNetwork: 'no' }),
    ],
  };
}

function puckFor(kind, name, sentence, look) {
  if (kind === 'lucky') return luckyPuck();
  if (kind === 'ten') return tenPuck();
  if (kind === 'deadman') return deadmanPuck();
  if (kind === 'paths') return pathsPuck(name, sentence, look);
  if (kind === 'chess') return boardPuck(name, sentence, 'chess');
  if (kind === 'checkers') return boardPuck(name, sentence, 'checkers');
  if (kind === 'ath') return secretPuck(name, sentence);
  if (kind === 'courier') return courierPuck(name, sentence);
  if (kind === 'lucky_seed') return seedPuck();
  if (kind === 'year') return yearPuck();
  throw new Error(`unknown kind ${kind}`);
}

function publicKit(terms, board) {
  return {
    creator: bytesToHex(terms.creator),
    feeKey: bytesToHex(terms.feeKey),
    commitment: bytesToHex(terms.commitment),
    refundAfter: String(terms.refundAfter),
    seedSompi: String(terms.seedSompi),
    slots: board.slots.map((slot) => (slot ? {
      owner: bytesToHex(slot.owner),
      secretHash: bytesToHex(slot.secretHash),
    } : null)),
  };
}

async function walkBoard(id, origin, family) {
  const decode = family === 'lucky' ? luckyDecode : tenDecode;
  const buy = family === 'lucky' ? luckyBuy : tenBuy;
  const redeem = family === 'lucky' ? luckyRedeem : tenRedeem;
  const prefix = family === 'lucky' ? '4d880c' : '4d8802';
  const originHex = String(origin.redeem_script_hex || '').toLowerCase().replace(/^0x/, '');
  if (!originHex.startsWith(prefix)) return null;
  const spent = decode(originHex);
  let terms = spent.terms;
  let board = spent.board;
  let txId = id;
  let p2sh = origin.address;
  let coin = null;
  for (let step = 0; step < 64; step += 1) {
    const utxos = await (await fetch(`https://api.kaspa.org/addresses/${encodeURIComponent(p2sh)}/utxos`, { headers: { 'User-Agent': UA } })).json();
    const rows = Array.isArray(utxos) ? utxos : [];
    coin = null;
    let total = 0n;
    for (const u of rows) {
      const amount = BigInt(u?.utxoEntry?.amount || 0);
      if (amount > 0n) {
        total += amount;
        if (!coin) coin = { txid: u?.outpoint?.transactionId || txId, amount };
      }
    }
    if (total > 0n && coin) break;
    const body = await (await fetch(`https://api.kaspa.org/addresses/${encodeURIComponent(p2sh)}/full-transactions?limit=20`, { headers: { 'User-Agent': UA } })).json();
    const txs = Array.isArray(body) ? body : (body?.transactions || []);
    let next = null;
    let spendTx = null;
    for (const tx of txs) {
      const hopOut = pickContinuationOutput(tx, txId);
      if (hopOut) { next = hopOut; spendTx = tx; break; }
    }
    if (!next) break;
    let sig = spendTx?.inputs?.[0]?.signature_script || spendTx?.inputs?.[0]?.signatureScript || '';
    if (!sig) {
      const detail = await (await fetch(`https://api.kaspa.org/transactions/${next.txId}?inputs=true&outputs=true`, { headers: { 'User-Agent': UA } })).json();
      sig = detail?.inputs?.[0]?.signature_script || '';
    }
    const pushes = dataPushesHex(sig);
    if (pushes[0]?.length === 64 && pushes[1]?.length === 64) {
      board = buy(board, hexToBytes(pushes[0]), hexToBytes(pushes[1]));
    }
    txId = next.txId;
    p2sh = next.address;
  }
  if (!coin) return null;
  const kit = publicKit(terms, board);
  return {
    kit,
    redeemHex: bytesToHex(redeem(board, terms)),
    address: p2sh,
    txId: coin.txid || txId,
    filled: kit.slots.filter(Boolean).length,
  };
}

const FORCED_NAME = {
  lucky: 'Lucky Kaspian',
  ten: 'Raffle King',
  deadman: "Deadman's Switch",
  courier: 'Courier Seal',
  year: 'The Year Gate',
  lucky_seed: 'Lucky Kaspian',
  chess: 'Kaspa Chess',
  checkers: 'Kaspa Checkers',
};
const LOOK_NAME = {
  public: 'The Public Lock',
  night: 'The Night Reveal',
  twopaths: 'Two Paths',
  kas: 'Kaspa 4 cents',
  eth: 'Ethereum $2,600',
  btc: 'Bitcoin $78,000 after FOMC',
};
const FORCED_HOOK = {
  lucky: 'Fifty seats of 1 KAS. The board is the live lock. Connect Covex Wallet to see seats you hold, then buy an open one.',
  ten: 'Ten seats of 10 KAS. The board is the live lock. Connect Covex Wallet to see seats you hold, then buy an open one.',
  deadman: 'You choose the amount, the wait, and the heir. Your key can move it any time. After the DAA score, the heir key can take it.',
  courier: 'The receiver opens it with a secret. If they never do, you can take it back after the window.',
  year: 'One coin. About one year of coin age. Any wallet can add KAS. YES, NO, or refund.',
  lucky_seed: 'This is the first Lucky Kaspian seed. Ticket buys stay on the live fifty-seat hall.',
  chess: 'A chess illustration on a hashlock. Playable tables open on /chess. This page does not start a match.',
  checkers: 'This coin is spent. There is no checkers match on this lock.',
  public: 'One script. Your amount. Kaspa pays the matching key.',
  night: 'One coin. Two doors. Kaspa pays the matching key.',
  twopaths: 'Two envelopes. Two named winner keys. Silence of 120 blocks returns the coin.',
  kas: 'One coin. Two doors. Kaspa pays the matching key.',
  eth: 'One coin. Two doors. Kaspa pays the matching key.',
  btc: 'One coin. Two doors. Kaspa pays the matching key.',
};

async function publishOne(site, wallet) {
  const listed = await api(`/covenants/${site.id}`);
  if (!listed.ok || !listed.json?.covenant) throw new Error(`covenant ${listed.status}`);
  const origin = listed.json.covenant;
  const current = await api(`/terminal-config/${site.id}`);
  if (!current.ok) throw new Error(`config ${current.status}`);
  const revision = Number(current.json.revision || 0);
  const prev = current.json.config || {};
  const name = FORCED_NAME[site.kind] || LOOK_NAME[site.look] || prev.name || origin.name || site.kind;
  const sentence = FORCED_HOOK[site.kind] || FORCED_HOOK[site.look] || prev.description || origin.description || '';
  const puck = puckFor(site.kind, name, sentence, site.look);
  if (origin.spendable === false) {
    puck.content = [
      puck.content[0],
      block('Callout', {
        id: 'spent-note',
        title: 'This coin is spent',
        body: 'The script on this page is the record. There is no locked KAS left to move.',
        tone: 'info',
      }),
      ...puck.content.slice(1),
    ];
  }
  const payload = {
    ...prev,
    name,
    description: sentence,
    surface: 'puck',
    puck_data: puck,
    theme: { ...(prev.theme || {}) },
  };
  if (site.kind === 'lucky' || site.kind === 'ten') {
    const walked = await walkBoard(site.id, origin, site.kind === 'lucky' ? 'lucky' : 'ten');
    if (walked) {
      payload.theme = {
        ...payload.theme,
        raffle_kit: walked.kit,
        live_lock: {
          tx_id: walked.txId,
          address: walked.address,
          redeem_script_hex: walked.redeemHex,
          redeem_kind: site.kind === 'lucky' ? 'raffle_lucky' : 'raffle_ten',
          kit: walked.kit,
        },
      };
      console.log(site.id.slice(0, 16), 'walked filled', walked.filled, walked.address);
    }
  }
  const digest = await digestOf(payload);
  const challenge = await api(`/terminal-config-challenge/${site.id}?digest=${digest}&revision=${revision}`);
  if (!challenge.ok) throw new Error(`challenge ${challenge.status}: ${challenge.json?.error || challenge.text}`);
  const nonce = challenge.json.nonce;
  const message = `covex-config-v2:${site.id}:${revision}:${digest}:${nonce}`;
  const signature = signPersonalMessage(message, hexToBytes(wallet.keys.private_key_hex));
  let published = await api(`/terminal-config/${site.id}`, {
    method: 'POST',
    body: JSON.stringify({
      ...payload,
      signer_address: wallet.addresses.mainnet,
      signature,
      nonce,
      expected_revision: revision,
      content_digest: digest,
    }),
  });
  if (published.status === 409) {
    const again = await api(`/terminal-config/${site.id}`);
    const nextRev = Number(again.json?.revision || 0);
    const digest2 = await digestOf(payload);
    const challenge2 = await api(`/terminal-config-challenge/${site.id}?digest=${digest2}&revision=${nextRev}`);
    if (!challenge2.ok) throw new Error(`challenge retry ${challenge2.status}: ${challenge2.json?.error || challenge2.text}`);
    const nonce2 = challenge2.json.nonce;
    const message2 = `covex-config-v2:${site.id}:${nextRev}:${digest2}:${nonce2}`;
    const signature2 = signPersonalMessage(message2, hexToBytes(wallet.keys.private_key_hex));
    published = await api(`/terminal-config/${site.id}`, {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        signer_address: wallet.addresses.mainnet,
        signature: signature2,
        nonce: nonce2,
        expected_revision: nextRev,
        content_digest: digest2,
      }),
    });
  }
  if (!published.ok || !(published.json?.success || published.json?.ok)) {
    throw new Error(`terminal-config ${published.status}: ${published.json?.error || published.text}`);
  }
  console.log(site.id.slice(0, 16), site.kind, 'rev', published.json.revision, name);
}

const wallet = JSON.parse(readFileSync(WALLET_PATH, 'utf8'));
const pick = process.argv.slice(2);
const queue = pick.length
  ? SITES.filter((site) => pick.includes(site.kind) || pick.some((token) => site.id.startsWith(token)))
  : SITES;
if (pick.length && !queue.length) throw new Error(`no site matches ${pick.join(' ')}`);
for (const site of queue) {
  try {
    await publishOne(site, wallet);
  } catch (error) {
    console.error('FAIL', site.id.slice(0, 16), error.message);
    process.exitCode = 1;
  }
}
console.log('STUDIO_REBUILD_DONE');
