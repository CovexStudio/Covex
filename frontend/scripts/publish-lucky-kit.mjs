#!/usr/bin/env node
import { homePath } from './operator-paths.mjs';
import { readFileSync } from 'node:fs';
import { bytesToHex, hexToBytes } from '../src/lib/redeemer/covenantRedeemer.js';
import { buyBoard, decodeRaffleRedeem, redeemRaffle } from '../src/lib/luckyKaspian.js';
import { dataPushesHex, pickContinuationOutput, redeemHexFromP2shSignatureScript } from '../src/lib/liveP2shFollow.js';
import { signPersonalMessage } from '../src/wallet/core/signMessage.js';

const API = 'https://covex.studio/api';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const WALLET_PATH = homePath('.kaspa-wallets/agent-mainnet.json');
const PAGE = 'd294126399a145e3d21281f85e8af1d42457fb735ed889320077fe7c27c4fcf1';
const FIELDS = ['name','description','fee_percent','pot_return_percent','reusable','allow_topups','custom_ui_code','theme','puck_data','disclosure','surface','resolution_mode','custom_oracle_key','game_type'];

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

async function kaspa(path) {
  const res = await fetch(`https://api.kaspa.org${path}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`kaspa ${path} ${res.status}`);
  return res.json();
}

function parseUtxos(arr) {
  return (Array.isArray(arr) ? arr : []).map((u) => ({
    txid: u?.outpoint?.transactionId || '',
    index: u?.outpoint?.index ?? 0,
    amountSompi: String(u?.utxoEntry?.amount || '0'),
    scriptHex: '',
  }));
}

function block(type, props) {
  return { type, props: { ...props, id: props.id || `${type}-lk` } };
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

function luckyPuck() {
  return {
    root: {
      props: {
        title: 'Lucky Kaspian',
        accentColor: '#49EACB',
        backgroundPreset: 'kaspa-hero',
        fontFamily: 'display',
        contentWidth: 'wide',
        pageGutter: 'comfortable',
        blockRhythm: 'comfortable',
        cornerRadius: 'refined',
        surfaceStyle: 'solid',
        shadowDepth: 'soft',
        borderWeight: 'subtle',
        motion: 'gentle',
      },
    },
    content: [
      block('AnnouncementBar', {
        id: 'lk-ann',
        text: '{{total_locked}} locked · {{raffle_filled}} of {{raffle_tickets}} seats taken',
        tone: 'kaspa',
      }),
      block('HeroImage', {
        id: 'lk-hero',
        backgroundImageUrl: '/event-photos/lucky-kaspian-hero.jpg',
        overlayOpacity: '0.55',
        title: 'Lucky Kaspian',
        subtitle: 'Fifty seats of 1 KAS. The board below is the live lock. Connect Covex Wallet to see seats you hold, then buy an open one.',
        ctaLabel: 'Buy 1 ticket',
        ctaAction: 'interact',
        accentColor: '#49EACB',
        alignment: 'left',
      }),
      block('StatsBand', {
        id: 'lk-band',
        aLabel: 'Locked', aValue: '{{total_locked}}',
        bLabel: 'Taken', bValue: '{{raffle_filled}} / {{raffle_tickets}}',
        cLabel: 'A seat', cValue: '1 KAS',
        dLabel: 'Opened seat', dValue: '49 KAS',
      }),
      block('TicketBoard', {
        id: 'lk-board',
        title: 'The hall',
        emptyText: 'The board fills as tickets lock. Connect Covex Wallet to see seats you already hold.',
        ctaLabel: 'Buy',
      }),
      block('ProcessFlow', {
        id: 'lk-flow',
        title: 'How a ticket works',
        steps: [
          { label: 'Buy', detail: 'Each seat adds 1 KAS and writes your key onto the next open seat.' },
          { label: 'Hold', detail: 'The board names every owner. Connect Covex Wallet to highlight seats you hold.' },
          { label: 'Open', detail: 'Opened secrets name one seat. That key receives 49 KAS. 1 KAS is the fee. The seed returns.' },
          { label: 'Return', detail: 'After the DAA score, each sold ticket returns 1 KAS and the seed returns.' },
        ],
      }),
      block('ReleaseCondition', { id: 'lk-release', title: 'What releases these funds', showEvidence: 'yes' }),
      block('StakeCTA', {
        id: 'lk-cta',
        label: 'Buy 1 ticket',
        helper: 'Connect Covex Wallet. Approve the spend in the wallet window. 1 KAS plus the network fee.',
        action: 'interact',
        outcome: 'yes',
        amount: '',
        variant: 'kaspa',
      }),
      block('OpcodeActionBar', {
        id: 'lk-ops',
        heading: 'Buy a seat',
        emptyText: 'Buy appears when this lock records a ticket spend.',
      }),
      block('VerifyIt', { id: 'lk-verify' }),
      block('Footer', { id: 'lk-foot', text: 'Lucky Kaspian · fifty 1 KAS seats on Kaspa', showNetwork: 'no' }),
    ],
  };
}

const wallet = JSON.parse(readFileSync(WALLET_PATH, 'utf8'));
const address = wallet.addresses.mainnet;
const priv = hexToBytes(wallet.keys.private_key_hex);
const listed = await api(`/covenants/${PAGE}`);
if (!listed.ok || !listed.json?.covenant) throw new Error(`covenant ${listed.status}`);
const origin = listed.json.covenant;
const originHex = String(origin.redeem_script_hex || '').toLowerCase().replace(/^0x/, '');
if (!originHex.startsWith('4d880c')) throw new Error('origin redeem is not the fifty-seat board');
const spent = decodeRaffleRedeem(originHex);
let terms = spent.terms;
let board = spent.board;
let txId = PAGE;
let p2sh = origin.address;
let hop = 0;
let coin = null;
for (let step = 0; step < 64; step += 1) {
  const rows = parseUtxos(await kaspa(`/addresses/${encodeURIComponent(p2sh)}/utxos`));
  let total = 0n;
  coin = null;
  for (const row of rows) {
    const amount = BigInt(row.amountSompi || 0);
    if (amount > 0n) {
      total += amount;
      if (!coin) coin = { ...row, amount };
    }
  }
  if (total > 0n && coin) break;
  const body = await kaspa(`/addresses/${encodeURIComponent(p2sh)}/full-transactions?limit=20`);
  const txs = Array.isArray(body) ? body : (body?.transactions || []);
  let next = null;
  let spendTx = null;
  for (const tx of txs) {
    const hopOut = pickContinuationOutput(tx, txId);
    if (hopOut) {
      next = hopOut;
      spendTx = tx;
      break;
    }
  }
  if (!next) throw new Error(`no funded hop from ${p2sh}`);
  let sig = spendTx?.inputs?.[0]?.signature_script || spendTx?.inputs?.[0]?.signatureScript || '';
  if (!sig) {
    const detail = await kaspa(`/transactions/${next.txId}?inputs=true&outputs=true`);
    sig = detail?.inputs?.[0]?.signature_script || detail?.inputs?.[0]?.signatureScript || '';
  }
  const spentHex = redeemHexFromP2shSignatureScript(sig);
  if (spentHex && !spentHex.startsWith('4d880c')) throw new Error('spent redeem is not the fifty-seat board');
  const pushes = dataPushesHex(sig);
  if (pushes[0]?.length === 64 && pushes[1]?.length === 64) {
    board = buyBoard(board, hexToBytes(pushes[0]), hexToBytes(pushes[1]));
  }
  txId = next.txId;
  p2sh = next.address;
  hop += 1;
}
if (!coin) throw new Error('Kaspa does not list a coin on this board yet.');
const kit = publicKit(terms, board);
const redeemHex = bytesToHex(redeemRaffle(board, terms));
const filled = kit.slots.filter(Boolean).length;
console.log('filled', filled, 'p2sh', p2sh, 'value', coin.amount.toString(), 'hop', hop, 'tx', txId);
const current = await api(`/terminal-config/${PAGE}`);
if (!current.ok) throw new Error(`config ${current.status}`);
const revision = Number(current.json.revision || 0);
const payload = {
  ...current.json.config,
  name: current.json.config?.name || 'Lucky Kaspian',
  description: current.json.config?.description
    || 'Fifty seats of 1 KAS. The board shows every ticket, including the ones you hold.',
  surface: 'puck',
  puck_data: luckyPuck(),
  theme: {
    ...(current.json.config.theme || {}),
    raffle_kit: kit,
    live_lock: {
      tx_id: coin.txid || txId,
      address: p2sh,
      redeem_script_hex: redeemHex,
      redeem_kind: 'raffle_lucky',
      kit,
    },
  },
};
const digest = await digestOf(payload);
const challenge = await api(`/terminal-config-challenge/${PAGE}?digest=${digest}&revision=${revision}`);
if (!challenge.ok) throw new Error(`challenge ${challenge.status}: ${challenge.json?.error || challenge.text}`);
const nonce = challenge.json.nonce;
const message = `covex-config-v2:${PAGE}:${revision}:${digest}:${nonce}`;
const signature = signPersonalMessage(message, priv);
const published = await api(`/terminal-config/${PAGE}`, {
  method: 'POST',
  body: JSON.stringify({
    ...payload,
    signer_address: address,
    signature,
    nonce,
    expected_revision: revision,
    content_digest: digest,
  }),
});
if (!published.ok || !(published.json?.success || published.json?.ok)) {
  throw new Error(`terminal-config ${published.status}: ${published.json?.error || published.text}`);
}
console.log('revision', published.json.revision);
console.log('STUDIO_OK');
