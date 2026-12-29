#!/usr/bin/env node
/**
 * Fund a new chess SEEKING table and a new tic-tac-toe SEEKING table from the
 * names-hall creator wallet, stamp redeem_kind, then publish distinct Studio pages.
 * Persists redeem/state/secret BEFORE broadcast. Does not print secrets.
 */
import { homePath } from './operator-paths.mjs';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { schnorr } from '@noble/curves/secp256k1';
import { hexToBytes, bytesToHex } from '../src/lib/redeemer/covenantRedeemer.js';
import { calcTxSighashHex } from '../src/lib/redeemer/spendSighash.js';
import { restTransaction } from '../src/lib/poolBuy.js';
import { broadcastTransaction } from '../src/wallet/core/broadcast.js';
import { planSendTransaction, signSendTransaction } from '../src/wallet/core/sendTx.js';
import { planFundSeeking as planChessOpen } from '../src/lib/chessPageSpend.js';
import { planFundSeeking as planTttOpen } from '../src/lib/tttPageSpend.js';
import { colorCommit, decodeState as decodeChessState, START_FEN } from '../src/lib/chessPacked.js';
import { redeemSeeking as tttRedeemSeeking } from '../src/lib/tttMachine.js';
import { signPersonalMessage } from '../src/wallet/core/signMessage.js';

const API = 'https://covex.studio/api';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const HOST_PATH = homePath('.kaspa-wallets/names-hall.json');
const STAKE = 100_000_000n;
const SAVE = homePath('.kaspa-wallets/studio-board-grid.meta.json');
const SECRET_PATH = homePath('.kaspa-wallets/studio-board-grid.secret');
const SSH_KEY = homePath('.ssh/covex_cutover');
const SSH_HOST = 'deploy@167.233.196.66';
const OLD_TTT = {
  txid: '9e0adfc4b674d88bc990266303d13402eb2c79dd3466be00f11878589fc3d92b',
  address: 'kaspa:pqrstlq9vkhe5qjqtytw4jkxvkyucyyqdy6j6pgjatzus3z0ngtvz9zrpy5kk',
  daaHint: 570334252,
};
const FIELDS = [
  'name', 'description', 'fee_percent', 'pot_return_percent', 'reusable', 'allow_topups',
  'custom_ui_code', 'theme', 'puck_data', 'disclosure', 'surface', 'resolution_mode',
  'custom_oracle_key', 'game_type',
];
const SWEEP = [
  { file: 'gauntlet-seat-a.json', nested: true },
  { file: 'gauntlet-seat-b.json', nested: true },
  { file: 'visitor-test.json', nested: false },
];

function loadWallet(file, nested) {
  const row = JSON.parse(readFileSync(homePath(`.kaspa-wallets/${file}`), 'utf8'));
  if (nested) {
    return {
      address: row.addresses.mainnet,
      xonly: row.keys.xonly_public_key_hex,
      priv: row.keys.private_key_hex,
    };
  }
  return {
    address: row.address || row.addresses?.mainnet,
    xonly: row.xonly || row.keys?.xonly_public_key_hex,
    priv: row.private_key_hex || row.keys?.private_key_hex,
  };
}

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

async function api(path, opts = {}) {
  const res = await fetch(`${API}${path}`, {
    ...opts,
    headers: {
      'User-Agent': UA,
      Accept: 'application/json',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* */ }
  return { ok: res.ok, status: res.status, json, text: text.slice(0, 1200) };
}

async function utxos(address) {
  const rows = await getJson(`https://api.kaspa.org/addresses/${encodeURIComponent(address)}/utxos`);
  return (rows || []).map((row) => ({
    txid: String(row.outpoint.transactionId).toLowerCase(),
    index: Number(row.outpoint.index),
    amountSompi: BigInt(row.utxoEntry.amount),
    scriptHex: String(row.utxoEntry.scriptPublicKey?.scriptPublicKey || '').toLowerCase().replace(/^0x/, ''),
  }));
}

function totalSompi(list) {
  return list.reduce((sum, row) => sum + row.amountSompi, 0n);
}

async function tipDaa() {
  try {
    const d = await getJson(`${API}/status`);
    const n = Number(d?.node_sync?.mainnet?.tip_daa);
    if (Number.isFinite(n) && n > 0) return n;
  } catch { /* public */ }
  const info = await getJson('https://api.kaspa.org/info/blockdag');
  return Number(info.virtualDaaScore);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUtxo(address, pred, tries = 24) {
  for (let i = 0; i < tries; i += 1) {
    const list = await utxos(address);
    if (pred(list)) return list;
    await sleep(2500);
  }
  throw new Error(`utxo wait failed for ${address.slice(0, 22)}`);
}

function signPlan(plan, privHex) {
  const priv = hexToBytes(privHex);
  const indexes = [...new Set([
    ...(plan.buyerIndexes || []),
    ...(plan.p2shCheckSigIndex == null ? [] : [plan.p2shCheckSigIndex]),
  ].map((i) => Number(i)))];
  const signatures = indexes.map((index) => {
    const digest = calcTxSighashHex({
      version: 0,
      inputs: plan.inputs,
      outputs: plan.outputs,
      lockTime: plan.lockTime || 0n,
      payloadHex: plan.payloadHex || '',
      inputIndex: index,
    });
    return { index, signature_hex: bytesToHex(schnorr.sign(hexToBytes(digest), priv)) };
  });
  return restTransaction(plan, signatures);
}

async function sendPlan(plan, privHex, label) {
  const rest = signPlan(plan, privHex);
  const id = await broadcastTransaction(rest);
  console.log(label, id);
  return id;
}

function loadMeta() {
  if (!existsSync(SAVE)) return {};
  try { return JSON.parse(readFileSync(SAVE, 'utf8')); } catch { return {}; }
}

function persistMeta(patch) {
  const prev = loadMeta();
  const next = {
    ...prev,
    ...patch,
    created_at: prev.created_at || new Date().toISOString(),
  };
  writeFileSync(SAVE, `${JSON.stringify(next, null, 2)}\n`);
  chmodSync(SAVE, 0o600);
  return next;
}

function kitOf(plan, extra = {}) {
  return {
    address: plan.address,
    scriptHex: plan.scriptHex,
    redeemHex: bytesToHex(plan.redeem),
    stateHex: bytesToHex(plan.state),
    ...extra,
  };
}

async function sweepInto(host) {
  for (const item of SWEEP) {
    try {
      const w = loadWallet(item.file, item.nested);
      if (w.address === host.address) continue;
      const coins = await utxos(w.address);
      const total = totalSompi(coins);
      if (total < 200_000n) {
        console.log('skip-sweep', item.file, Number(total) / 1e8);
        continue;
      }
      const biggest = [...coins].sort((a, b) => (a.amountSompi === b.amountSompi ? 0 : (a.amountSompi > b.amountSompi ? -1 : 1))).slice(0, 4);
      const totalPick = totalSompi(biggest);
      const feeGuess = 500_000n;
      const amount = totalPick > feeGuess + 10_000n ? totalPick - feeGuess : 0n;
      if (amount <= 0n) {
        console.log('skip-sweep', item.file, 'dust-utxos');
        continue;
      }
      const built = planSendTransaction({
        utxos: biggest.map((row) => ({ txid: row.txid, index: row.index, amountSompi: row.amountSompi.toString() })),
        toAddress: host.address,
        amountSompi: amount.toString(),
        changeAddress: w.address,
        senderXonlyHex: w.xonly,
      });
      const signed = signSendTransaction(built, hexToBytes(w.priv), {
        network: 'mainnet',
        amountSompi: amount,
        feeSompi: built.feeSompi,
        toAddress: host.address,
        changeAddress: w.address,
      });
      const id = await broadcastTransaction(signed.restTransaction);
      console.log('sweep', item.file, Number(amount) / 1e8, id);
      await waitUtxo(host.address, (list) => list.some((row) => row.txid === id));
    } catch (error) {
      console.log('skip-sweep', item.file, String(error?.message || error).slice(0, 180));
    }
  }
}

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
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonicalJson(normalize(payload))),
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

let fallbackId = 0;
function block(type, overrides = {}) {
  fallbackId += 1;
  return { type, props: { ...overrides, id: `${type}-${fallbackId}` } };
}

function chessTablePuck() {
  return {
    root: {
      props: {
        title: 'Chess Table',
        accentColor: '#49EACB',
        backgroundPreset: 'forest',
        fontFamily: 'display',
        contentWidth: 'full',
        pageGutter: 'native',
        blockRhythm: 'native',
        cornerRadius: 'refined',
        surfaceStyle: 'solid',
        shadowDepth: 'soft',
        borderWeight: 'none',
        motion: 'gentle',
      },
    },
    content: [
      block('CoverStage', {
        kicker: 'Pick stake and clock',
        title: 'Chess Table',
        subtitle: 'You pick the stake and the clock. The second seat matches it. Mate or a flagged clock pays 98 percent. Claim is one click.',
        imageUrl: '/event-photos/chess-table.jpg',
        ctaLabel: 'Sit a seat',
        ctaAction: 'interact',
        aLabel: 'Stake',
        aValue: 'Yours',
        bLabel: 'Clock',
        bValue: 'Yours',
        cLabel: 'Winner',
        cValue: '98%',
      }),
      block('ChipRow', { items: 'Your stake\nYour clock\nEqual seats' }),
      block('StatsBand', {
        aLabel: 'Stake', aValue: 'You pick',
        bLabel: 'Clock', bValue: 'You pick',
        cLabel: 'Winner', cValue: '98%',
        dLabel: 'House', dValue: '2%',
      }),
      block('BentoGrid', {
        aTitle: 'Your table', aBody: 'Choose KAS and minutes. The second seat matches that stake and clock.',
        bTitle: 'A move hops', bBody: 'Each legal move hops the P2SH. Only the side to move can hop. A zeroed clock cannot hop.',
        cTitle: 'Claim is open', cBody: 'Mate zeros the loser clock. Anyone can broadcast the unsigned claim. The loser cannot block it.',
        dTitle: 'Play again', dBody: 'A new game is a new P2SH. This coin does not recycle into the next table.',
      }),
      block('ProcessFlow', {
        title: 'How this table pays',
        steps: [
          { label: 'Set', detail: 'Pick the stake and the clock. Covex Wallet signs the open seat.' },
          { label: 'Play', detail: 'The second wallet matches. Each move hops the lock.' },
          { label: 'Claim', detail: 'Winner takes 98 percent. Two percent pays the treasury key.' },
        ],
      }),
      block('ChessLobby', { title: 'Stake and clock', openHall: 'yes' }),
      block('ChessBoard', { title: 'The table', helper: 'Legal moves hop the lock. Covex Wallet signs on the same click.' }),
      block('ChessClaim', { title: 'Claim' }),
      block('ReleaseCondition', { title: 'What this lock pays', showEvidence: 'no' }),
      block('Footer', { text: 'Chess Table · pick the stake and the clock', showNetwork: 'no' }),
    ],
  };
}

function chessPuck() {
  return {
    root: {
      props: {
        title: 'Chess',
        accentColor: '#49EACB',
        backgroundPreset: 'forest',
        fontFamily: 'display',
        contentWidth: 'full',
        pageGutter: 'native',
        blockRhythm: 'native',
        cornerRadius: 'refined',
        surfaceStyle: 'solid',
        shadowDepth: 'soft',
        borderWeight: 'none',
        motion: 'gentle',
      },
    },
    content: [
      block('CoverStage', {
        kicker: 'Equal seats',
        title: 'Chess',
        subtitle: 'Lock 1 KAS as White. Sit as Black. Thirty minutes a side. Mate or a flagged clock pays 1.96 KAS. The loser cannot block the claim.',
        imageUrl: '/event-photos/chess-cover.jpg',
        ctaLabel: 'Sit and lock 1 KAS',
        ctaAction: 'interact',
        aLabel: 'Seat',
        aValue: '1 KAS',
        bLabel: 'Clock',
        bValue: '30 min',
        cLabel: 'Winner',
        cValue: '1.96 KAS',
      }),
      block('ChipRow', { items: '1 KAS a seat\n30 minutes\nWinner 98%' }),
      block('StatsBand', {
        aLabel: 'Seat', aValue: '1 KAS',
        bLabel: 'Clock', bValue: '30 min',
        cLabel: 'Winner', cValue: '98%',
        dLabel: 'House', dValue: '2%',
      }),
      block('BentoGrid', {
        aTitle: 'Two seats', aBody: 'You lock 1 KAS as White. The second wallet locks 1 KAS as Black on the same P2SH.',
        bTitle: 'Thirty minutes', bBody: 'Each side has 18,000 DAA. About thirty minutes at 10 blocks per second.',
        cTitle: 'A move hops', cBody: 'Each legal move hops the lock. Only the side to move can hop. A zeroed clock cannot hop.',
        dTitle: 'Claim is open', dBody: 'Mate zeros the loser clock. Anyone can broadcast the unsigned claim. Kaspa pays the waiting seat 1.96 KAS.',
      }),
      block('ProcessFlow', {
        title: 'How this table pays',
        steps: [
          { label: 'Sit', detail: 'Lock 1 KAS as White. Share the page. Wait for Black.' },
          { label: 'Play', detail: 'Each move hops the P2SH. Thirty minutes a side.' },
          { label: 'Claim', detail: 'Winner takes 1.96 KAS. 0.04 KAS pays the treasury key.' },
        ],
      }),
      block('ChessLobby', { title: 'The open seat' }),
      block('ChessBoard', {
        title: 'The board',
        helper: 'Legal moves hop the lock. Covex Wallet signs on the same click.',
      }),
      block('ChessClaim', { title: 'Claim' }),
      block('ReleaseCondition', { title: 'What this lock pays', showEvidence: 'no' }),
      block('Footer', { text: 'Chess · on Kaspa', showNetwork: 'no' }),
    ],
  };
}

function gridPuck() {
  return {
    root: {
      props: {
        title: 'Tic-Tac-Toe',
        accentColor: '#49EACB',
        backgroundPreset: 'horizon',
        fontFamily: 'display',
        contentWidth: 'full',
        pageGutter: 'native',
        blockRhythm: 'native',
        cornerRadius: 'refined',
        surfaceStyle: 'solid',
        shadowDepth: 'soft',
        borderWeight: 'none',
        motion: 'gentle',
      },
    },
    content: [
      block('CoverStage', {
        kicker: 'Two seats',
        title: 'Tic-Tac-Toe',
        subtitle: 'Lock 1 KAS as X. Sit as O. Three in a row pays 1.96 KAS. The loser cannot block the claim.',
        imageUrl: '/event-photos/ttt-cover.jpg',
        ctaLabel: 'Sit and lock 1 KAS',
        ctaAction: 'interact',
        aLabel: 'Seat',
        aValue: '1 KAS',
        bLabel: 'Marks',
        bValue: '3 in a row',
        cLabel: 'Winner',
        cValue: '1.96 KAS',
      }),
      block('ChipRow', { items: '1 KAS a seat\nThree in a row\nWinner 98%' }),
      block('StatsBand', {
        aLabel: 'Seat', aValue: '1 KAS',
        bLabel: 'Clock', bValue: '10 min',
        cLabel: 'Winner', cValue: '98%',
        dLabel: 'House', dValue: '2%',
      }),
      block('BentoGrid', {
        aTitle: 'Two seats', aBody: 'You lock 1 KAS as X. The second wallet locks 1 KAS as O on the same P2SH.',
        bTitle: 'Ten minutes', bBody: 'Each side has 6,000 DAA. About ten minutes at 10 blocks per second.',
        cTitle: 'A mark hops', cBody: 'Each square hops the lock. Only the side to mark can hop. A zeroed clock cannot hop.',
        dTitle: 'Claim is open', dBody: 'Three in a row zeros the loser clock. Anyone can broadcast the unsigned claim. Kaspa pays the waiting seat 1.96 KAS.',
      }),
      block('ProcessFlow', {
        title: 'How this grid pays',
        steps: [
          { label: 'Sit', detail: 'Lock 1 KAS as X. Share the page. Wait for O.' },
          { label: 'Mark', detail: 'Each mark hops the P2SH. Ten minutes a side.' },
          { label: 'Claim', detail: 'Winner takes 1.96 KAS. 0.04 KAS stays in the house P2SH.' },
        ],
      }),
      block('TicTacToeLobby', { title: 'The open seat' }),
      block('TicTacToeBoard', {
        title: 'The grid',
        helper: 'Three in a row hops the lock. Covex Wallet signs on the same click.',
      }),
      block('TicTacToeClaim', { title: 'Claim' }),
      block('ReleaseCondition', { title: 'What this lock pays', showEvidence: 'no' }),
      block('Footer', { text: 'Tic-Tac-Toe · on Kaspa', showNetwork: 'no' }),
    ],
  };
}

async function currentRevision(txid) {
  const row = await api(`/terminal-config/${txid}`);
  const rev = Number(row.json?.revision);
  return Number.isFinite(rev) && rev > 0 ? rev : 0;
}

async function publish(txid, address, priv, payload, expectedRevision = 0) {
  const digest = await digestOf(payload);
  let lastErr = '';
  for (let i = 0; i < 12; i += 1) {
    const challenge = await api(`/terminal-config-challenge/${txid}?digest=${digest}&revision=${expectedRevision}`);
    if (!challenge.ok) {
      lastErr = `challenge ${challenge.status}: ${challenge.json?.error || challenge.text}`;
      await sleep(2000 + i * 400);
      continue;
    }
    const nonce = challenge.json.nonce;
    const message = `covex-config-v2:${txid}:${expectedRevision}:${digest}:${nonce}`;
    if (!nonce || (challenge.json.message && challenge.json.message !== message)) {
      lastErr = 'bad challenge message';
      await sleep(1000);
      continue;
    }
    const signature = signPersonalMessage(message, priv);
    const published = await api(`/terminal-config/${txid}`, {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        signer_address: address,
        signature,
        nonce,
        expected_revision: expectedRevision,
        content_digest: digest,
      }),
    });
    if (published.ok && (published.json?.success || published.json?.ok)) {
      return published.json.revision ?? expectedRevision + 1;
    }
    lastErr = `terminal-config ${published.status}: ${published.json?.error || published.text}`;
    await sleep(2000);
  }
  throw new Error(lastErr || 'publish failed');
}

function covenantBody(json) {
  if (!json || typeof json !== 'object') return null;
  if (json.tx_id || json.address || json.covenant_id) return json;
  const inner = json.covenant;
  if (inner && (inner.tx_id || inner.address || inner.covenant_id)) return inner;
  return null;
}

async function waitIndexed(txid) {
  for (let i = 0; i < 40; i += 1) {
    const row = await api(`/covenants/${txid}`);
    const body = covenantBody(row.json);
    if (row.ok && body) return body;
    await sleep(2500);
  }
  throw new Error(`not indexed ${txid}`);
}

function assertHex(value, label) {
  const hex = String(value || '').toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]+$/.test(hex) || hex.length % 2) throw new Error(`bad ${label}`);
  return hex;
}
function assertTx(value) {
  const hex = assertHex(value, 'txid');
  if (hex.length !== 64) throw new Error('bad txid length');
  return hex;
}
function assertKaspa(value) {
  const addr = String(value || '').trim().toLowerCase();
  if (!/^kaspa:[a-z0-9]{20,80}$/.test(addr)) throw new Error('bad kaspa address');
  return addr;
}

function stampDb(rows) {
  const lines = ['BEGIN;'];
  for (const row of rows) {
    const txid = assertTx(row.txid);
    const redeem = assertHex(row.redeemHex, 'redeem');
    const address = assertKaspa(row.address);
    const owner = assertKaspa(row.owner);
    const kind = String(row.kind || '');
    if (!/^[a-z0-9_]+$/.test(kind)) throw new Error('bad kind');
    const amount = Number(row.amount);
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('bad amount');
    lines.push(`UPDATE app.covenants SET creator_addr = '${owner}' WHERE tx_id = '${txid}';`);
    lines.push(`INSERT INTO app.p2sh_covenants
      (tx_id, network, p2sh_address, redeem_script_hex, redeem_kind, amount_sompi, outpoint_index, owner_addr, spent_tx_id, created_at)
      VALUES ('${txid}', 'mainnet', '${address}', '${redeem}', '${kind}', ${amount}, 0, '${owner}', NULL, extract(epoch from now())::bigint)
      ON CONFLICT (tx_id) DO UPDATE SET
        p2sh_address = EXCLUDED.p2sh_address,
        redeem_script_hex = EXCLUDED.redeem_script_hex,
        redeem_kind = EXCLUDED.redeem_kind,
        amount_sompi = EXCLUDED.amount_sompi,
        owner_addr = EXCLUDED.owner_addr,
        spent_tx_id = NULL;`);
  }
  lines.push('COMMIT;');
  const sqlPath = '/tmp/covex-stamp-boards.sql';
  writeFileSync(sqlPath, `${lines.join('\n')}\n`);
  execFileSync('scp', ['-i', SSH_KEY, '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=20', sqlPath, `${SSH_HOST}:/tmp/covex-stamp-boards.sql`], { stdio: 'inherit' });
  execFileSync('ssh', [
    '-i', SSH_KEY, '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=20', SSH_HOST,
    'sudo -n -u postgres psql -d covex_app -v ON_ERROR_STOP=1 -f /tmp/covex-stamp-boards.sql && rm -f /tmp/covex-stamp-boards.sql',
  ], { stdio: 'inherit' });
}

async function recoverOldTtt(host) {
  try {
    const coins = await utxos(OLD_TTT.address);
    if (!coins.some((row) => row.txid === OLD_TTT.txid && Number(row.amountSompi) >= Number(STAKE))) {
      console.log('old-ttt-spent-or-missing');
      return null;
    }
    const xKey = hexToBytes(host.xonly);
    const lo = OLD_TTT.daaHint - 4000;
    const hi = OLD_TTT.daaHint + 400;
    for (let daa = lo; daa <= hi; daa += 1) {
      const opened = tttRedeemSeeking({ xKey, stakeSompi: STAKE, nowDaa: daa, rakeSompi: 0n });
      if (opened.address === OLD_TTT.address) {
        console.log('recovered-ttt', daa);
        return { ...opened, txid: OLD_TTT.txid, daa, recovered: true };
      }
    }
    console.log('old-ttt-not-reconstructed');
    return null;
  } catch (error) {
    console.log('old-ttt-skip', String(error?.message || error).slice(0, 160));
    return null;
  }
}

function startRevealWatch() {
  const child = spawn(
    process.execPath,
    ['--import', './scripts/register-esm-loader.mjs', 'scripts/studio-chess-reveal-watch.mjs'],
    {
      cwd: '/tmp/covex-sync/frontend',
      detached: true,
      stdio: 'ignore',
    },
  );
  child.unref();
  console.log('reveal-watch-pid', child.pid);
}

function chessPayload() {
  return {
    name: 'Chess',
    description: 'Two seats of 1 KAS. Thirty minutes a side. Mate or a flagged clock pays 1.96 KAS. The loser cannot block the claim.',
    fee_percent: 2,
    pot_return_percent: 98,
    reusable: false,
    allow_topups: false,
    custom_ui_code: '',
    theme: JSON.stringify({ accent: '#49EACB', background: 'midnight' }),
    puck_data: chessPuck(),
    disclosure: 'Equal seats. Covex Wallet signs every hop. Winner 98 percent. Two percent pays the treasury P2PK.',
    surface: 'puck',
    resolution_mode: 'script',
    custom_oracle_key: '',
    game_type: 'chess',
  };
}

function tttPayload() {
  return {
    name: 'Tic-Tac-Toe',
    description: 'Two seats of 1 KAS. Three in a row pays 1.96 KAS. The loser cannot block the claim.',
    fee_percent: 2,
    pot_return_percent: 98,
    reusable: true,
    allow_topups: false,
    custom_ui_code: '',
    theme: JSON.stringify({ accent: '#49EACB', background: 'horizon' }),
    puck_data: gridPuck(),
    disclosure: 'Equal seats. Covex Wallet signs every mark. Winner 98 percent. Two percent stays in the house P2SH.',
    surface: 'puck',
    resolution_mode: 'script',
    custom_oracle_key: '',
    game_type: 'tictactoe',
  };
}

function chessTablePayload() {
  return {
    name: 'Chess Table',
    description: 'You pick the stake and the clock. The second seat matches it. Mate or a flagged clock pays 98 percent. Claim is one click. Play again on a new lock.',
    fee_percent: 2,
    pot_return_percent: 98,
    reusable: false,
    allow_topups: false,
    custom_ui_code: '',
    theme: JSON.stringify({ accent: '#49EACB', background: 'midnight' }),
    puck_data: chessTablePuck(),
    disclosure: 'Equal seats. You choose KAS and minutes. Covex Wallet signs every hop. Winner 98 percent.',
    surface: 'puck',
    resolution_mode: 'script',
    custom_oracle_key: '',
    game_type: 'chess',
  };
}

async function deployOpenTable() {
  const host = loadWallet('names-hall.json', true);
  const coins = await utxos(host.address);
  const have = totalSompi(coins);
  console.log('host', host.address, Number(have) / 1e8);
  if (have < STAKE + 2_000_000n) throw new Error(`need 1.02 KAS on names-hall, have ${Number(have) / 1e8}`);
  const daa = await tipDaa();
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const tableSecret = homePath('.kaspa-wallets/studio-chess-table.secret');
  writeFileSync(tableSecret, `${bytesToHex(secret)}\n`);
  chmodSync(tableSecret, 0o600);
  const plan = planChessOpen({
    utxos: coins,
    fromAddress: host.address,
    whiteKey: hexToBytes(host.xonly),
    stakeSompi: STAKE,
    nowDaa: daa,
    colorCommit: colorCommit(secret),
    clockDaa: 6000,
  });
  persistMeta({ table: kitOf(plan, { daa }) });
  const id = await sendPlan(plan, host.priv, 'chess-table-open');
  persistMeta({ table: { ...kitOf(plan), txid: id, daa } });
  await waitUtxo(plan.address, (list) => list.some((row) => row.txid === id));
  await waitIndexed(id);
  stampDb([{
    txid: id,
    address: plan.address,
    redeemHex: bytesToHex(plan.redeem),
    kind: 'chess_clock',
    amount: Number(STAKE),
    owner: host.address,
  }]);
  fallbackId = 0;
  const rev = await publish(id, host.address, hexToBytes(host.priv), chessTablePayload(), 0);
  const table = {
    hostTx: id,
    status: 'seeking',
    host: host.address.toLowerCase(),
    owner: host.address.toLowerCase(),
    hostXonly: host.xonly.toLowerCase(),
    joiner: null,
    joinerXonly: null,
    white: null,
    black: null,
    stakeKas: 1,
    clockDaa: 6000,
    feeBps: 200,
    redeemKind: 'chess_clock',
    fen: START_FEN,
    turn: 'w',
    moves: [],
    ready: {},
    hostP2sh: plan.address,
    deployTx: id,
    redeemHex: bytesToHex(plan.redeem),
    scriptHex: plan.scriptHex,
    stateHex: bytesToHex(plan.state),
    lockDaa: daa,
    joinerFunded: false,
  };
  const saved = await api(`/chess-table/${id}`, { method: 'POST', body: JSON.stringify(table) });
  console.log('chess-table-saved', saved.ok);
  persistMeta({ table: { ...kitOf(plan), txid: id, daa, revision: rev, url: `https://covex.studio/covenant/${id}` } });
  console.log(JSON.stringify({
    table: { txid: id, address: plan.address, revision: rev, url: `https://covex.studio/covenant/${id}` },
  }, null, 2));
}

async function publishFromMeta() {
  const host = loadWallet('names-hall.json', true);
  const meta = loadMeta();
  const chess = meta.chess;
  const ttt = meta.ttt;
  if (!chess?.txid || !chess?.redeemHex || !ttt?.txid || !ttt?.redeemHex) {
    throw new Error('meta kit incomplete');
  }
  await waitIndexed(chess.txid);
  await waitIndexed(ttt.txid);
  stampDb([
    {
      txid: chess.txid,
      address: chess.address,
      redeemHex: chess.redeemHex,
      kind: 'chess_clock',
      amount: Number(STAKE),
      owner: host.address,
    },
    {
      txid: ttt.txid,
      address: ttt.address,
      redeemHex: ttt.redeemHex,
      kind: 'tictactoe_grid',
      amount: Number(STAKE),
      owner: host.address,
    },
  ]);
  const chessRev = await publish(chess.txid, host.address, hexToBytes(host.priv), chessPayload());
  const tttRev = await publish(ttt.txid, host.address, hexToBytes(host.priv), tttPayload());
  console.log('published-chess', chessRev);
  console.log('published-ttt', tttRev);
  const chessTable = {
    hostTx: chess.txid,
    status: 'seeking',
    host: host.address.toLowerCase(),
    owner: host.address.toLowerCase(),
    hostXonly: host.xonly.toLowerCase(),
    joiner: null,
    joinerXonly: null,
    white: null,
    black: null,
    stakeKas: 1,
    feeBps: 200,
    redeemKind: 'chess_clock',
    fen: START_FEN,
    turn: 'w',
    moves: [],
    ready: {},
    hostP2sh: chess.address,
    deployTx: chess.txid,
    redeemHex: chess.redeemHex,
    scriptHex: chess.scriptHex,
    stateHex: chess.stateHex,
    lockDaa: Number(chess.daa || 0),
    joinerFunded: false,
  };
  const savedTable = await api(`/chess-table/${chess.txid}`, {
    method: 'POST',
    body: JSON.stringify(chessTable),
  });
  if (!savedTable.ok || savedTable.json?.success !== true) {
    throw new Error(`chess-table ${savedTable.status}: ${savedTable.json?.error || savedTable.text}`);
  }
  console.log('chess-table-saved');
  persistMeta({
    chess: { ...chess, url: `https://covex.studio/covenant/${chess.txid}`, revision: chessRev },
    ttt: { ...ttt, url: `https://covex.studio/covenant/${ttt.txid}`, revision: tttRev },
  });
  startRevealWatch();
  console.log(JSON.stringify({
    creator: host.address,
    chess: { txid: chess.txid, address: chess.address, url: `https://covex.studio/covenant/${chess.txid}`, revision: chessRev },
    ttt: { txid: ttt.txid, address: ttt.address, url: `https://covex.studio/covenant/${ttt.txid}`, revision: tttRev, recovered: Boolean(ttt.recovered) },
  }, null, 2));
}

async function republishSites() {
  const host = loadWallet('names-hall.json', true);
  const meta = loadMeta();
  if (!meta.chess?.txid || !meta.ttt?.txid) throw new Error('meta kit incomplete');
  fallbackId = 0;
  const chessNow = await currentRevision(meta.chess.txid);
  const chessRev = await publish(meta.chess.txid, host.address, hexToBytes(host.priv), chessPayload(), chessNow);
  fallbackId = 0;
  const tttNow = await currentRevision(meta.ttt.txid);
  const tttRev = await publish(meta.ttt.txid, host.address, hexToBytes(host.priv), tttPayload(), tttNow);
  let tableRev = meta.table?.revision || 0;
  if (meta.table?.txid) {
    fallbackId = 0;
    const tableNow = await currentRevision(meta.table.txid);
    tableRev = await publish(meta.table.txid, host.address, hexToBytes(host.priv), chessTablePayload(), tableNow);
  }
  persistMeta({
    chess: { ...meta.chess, revision: chessRev, url: `https://covex.studio/covenant/${meta.chess.txid}` },
    ttt: { ...meta.ttt, revision: tttRev, url: `https://covex.studio/covenant/${meta.ttt.txid}` },
    ...(meta.table?.txid ? { table: { ...meta.table, revision: tableRev, url: `https://covex.studio/covenant/${meta.table.txid}` } } : {}),
  });
  console.log(JSON.stringify({
    chess: { txid: meta.chess.txid, revision: chessRev, url: `https://covex.studio/covenant/${meta.chess.txid}` },
    ttt: { txid: meta.ttt.txid, revision: tttRev, url: `https://covex.studio/covenant/${meta.ttt.txid}` },
    ...(meta.table?.txid ? { table: { txid: meta.table.txid, revision: tableRev, url: `https://covex.studio/covenant/${meta.table.txid}` } } : {}),
  }, null, 2));
}

async function main() {
  if (process.argv.includes('--finish')) {
    await publishFromMeta();
    return;
  }
  if (process.argv.includes('--republish')) {
    await republishSites();
    return;
  }
  if (process.argv.includes('--open-table')) {
    await deployOpenTable();
    return;
  }
  const host = loadWallet('names-hall.json', true);
  console.log('host', host.address);
  await sweepInto(host);
  const afterSweep = totalSompi(await utxos(host.address));
  console.log('host-balance', Number(afterSweep) / 1e8);

  const recoveredTtt = await recoverOldTtt(host);
  const need = recoveredTtt ? STAKE + 2_000_000n : STAKE * 2n + 2_000_000n;
  if (afterSweep < need) {
    throw new Error(`need ${Number(need) / 1e8} KAS on names-hall, have ${Number(afterSweep) / 1e8}`);
  }

  const daa = await tipDaa();
  console.log('daa', daa);
  const secret = crypto.getRandomValues(new Uint8Array(32));
  writeFileSync(SECRET_PATH, `${bytesToHex(secret)}\n`);
  chmodSync(SECRET_PATH, 0o600);

  persistMeta({
    creator: host.address,
    chess: null,
    ttt: recoveredTtt ? kitOf(recoveredTtt, { txid: recoveredTtt.txid, recovered: true, daa: recoveredTtt.daa }) : null,
  });

  let coins = await utxos(host.address);
  const chess = planChessOpen({
    utxos: coins,
    fromAddress: host.address,
    whiteKey: hexToBytes(host.xonly),
    stakeSompi: STAKE,
    nowDaa: daa,
    colorCommit: colorCommit(secret),
  });
  persistMeta({
    creator: host.address,
    chess: kitOf(chess, { daa, colorCommit: bytesToHex(colorCommit(secret)) }),
  });
  const chessId = await sendPlan(chess, host.priv, 'chess-open');
  persistMeta({ chess: { ...kitOf(chess, { daa, colorCommit: bytesToHex(colorCommit(secret)) }), txid: chessId } });
  await waitUtxo(chess.address, (list) => list.some((row) => row.txid === chessId));

  let tttPlan = recoveredTtt;
  let tttId = recoveredTtt?.txid || '';
  if (!recoveredTtt) {
    coins = await utxos(host.address);
    tttPlan = planTttOpen({
      utxos: coins,
      fromAddress: host.address,
      xKey: hexToBytes(host.xonly),
      stakeSompi: STAKE,
      nowDaa: await tipDaa(),
    });
    persistMeta({ ttt: kitOf(tttPlan, { daa: Number(decodeChessState(chess.state).lastDaa) }) });
    tttId = await sendPlan(tttPlan, host.priv, 'ttt-open');
    persistMeta({ ttt: { ...kitOf(tttPlan), txid: tttId } });
    await waitUtxo(tttPlan.address, (list) => list.some((row) => row.txid === tttId));
  } else {
    persistMeta({ ttt: { ...kitOf(recoveredTtt), txid: tttId, recovered: true } });
  }

  console.log('indexed-chess', Boolean(await waitIndexed(chessId)));
  console.log('indexed-ttt', Boolean(await waitIndexed(tttId)));

  stampDb([
    {
      txid: chessId,
      address: chess.address,
      redeemHex: bytesToHex(chess.redeem),
      kind: 'chess_clock',
      amount: Number(STAKE),
      owner: host.address,
    },
    {
      txid: tttId,
      address: tttPlan.address,
      redeemHex: bytesToHex(tttPlan.redeem),
      kind: 'tictactoe_grid',
      amount: Number(STAKE),
      owner: host.address,
    },
  ]);

  const chessRev = await publish(chessId, host.address, hexToBytes(host.priv), chessPayload());
  const tttRev = await publish(tttId, host.address, hexToBytes(host.priv), tttPayload());
  console.log('published-chess', chessRev);
  console.log('published-ttt', tttRev);

  const chessState = decodeChessState(chess.state);
  const chessTable = {
    hostTx: chessId,
    status: 'seeking',
    host: host.address.toLowerCase(),
    owner: host.address.toLowerCase(),
    hostXonly: host.xonly.toLowerCase(),
    joiner: null,
    joinerXonly: null,
    white: null,
    black: null,
    stakeKas: 1,
    feeBps: 200,
    redeemKind: 'chess_clock',
    fen: START_FEN,
    turn: 'w',
    moves: [],
    ready: {},
    hostP2sh: chess.address,
    deployTx: chessId,
    redeemHex: bytesToHex(chess.redeem),
    scriptHex: chess.scriptHex,
    stateHex: bytesToHex(chess.state),
    lockDaa: Number(chessState.lastDaa || daa),
    joinerFunded: false,
  };
  const savedTable = await api(`/chess-table/${chessId}`, {
    method: 'POST',
    body: JSON.stringify(chessTable),
  });
  if (!savedTable.ok || savedTable.json?.success !== true) {
    throw new Error(`chess-table ${savedTable.status}: ${savedTable.json?.error || savedTable.text}`);
  }
  console.log('chess-table-saved');

  const meta = persistMeta({
    creator: host.address,
    chess: {
      ...kitOf(chess),
      txid: chessId,
      url: `https://covex.studio/covenant/${chessId}`,
      revision: chessRev,
    },
    ttt: {
      ...kitOf(tttPlan),
      txid: tttId,
      url: `https://covex.studio/covenant/${tttId}`,
      revision: tttRev,
      recovered: Boolean(recoveredTtt),
    },
  });
  startRevealWatch();
  console.log(JSON.stringify({
    creator: meta.creator,
    chess: { txid: chessId, address: chess.address, url: `https://covex.studio/covenant/${chessId}`, revision: chessRev },
    ttt: { txid: tttId, address: tttPlan.address, url: `https://covex.studio/covenant/${tttId}`, revision: tttRev, recovered: Boolean(recoveredTtt) },
  }, null, 2));
}

main().catch((err) => {
  console.error(err?.stack || err);
  process.exit(1);
});
