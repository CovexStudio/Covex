#!/usr/bin/env node
import { homePath } from './operator-paths.mjs';
import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '../src/lib/redeemer/covenantRedeemer.js';
import { deployPlanSighashes } from '../src/lib/redeemer/spendSighash.js';
import { buildDeploySignatures } from '../src/lib/deploySignatures.js';
import { computeMassForShape, minStandardFeeSompi, P2PK_SIGSCRIPT_BYTES } from '../src/wallet/core/feeMass.js';
import {
  blake2b256, emptyBoard, p2shAddress, redeemRaffle, termsFrom, SEED_SOMPI,
} from '../src/lib/luckyKaspian.js';
import { publicKit } from '../src/lib/luckyPlan.js';
import { signPersonalMessage } from '../src/wallet/core/signMessage.js';

const API = 'https://covex.studio/api';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const WALLET_PATH = homePath('.kaspa-wallets/agent-mainnet.json');
const SPARE = 5n * 100_000_000n;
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
function block(type, props) {
  return { type, props: { id: `${type}-${props.id || type}`, ...props } };
}
async function api(path, opts = {}) {
  const res = await fetch(`${API}${path}`, {
    ...opts,
    headers: { 'User-Agent': UA, Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* */ }
  return { ok: res.ok, status: res.status, json, text: text.slice(0, 600) };
}
function requiredFeeSompi(plan) {
  const inputs = (plan.inputs || []).map(() => ({ sigScriptLen: P2PK_SIGSCRIPT_BYTES, sigOps: 1n }));
  const outputs = (plan.outputs || []).map((o) => {
    const hex = String(o.script_public_key_hex || '').replace(/^0x/, '');
    return BigInt(Math.max(0, hex.length / 2 - 2) || 35);
  });
  const payloadLen = BigInt(String(plan.payload_hex || '').length / 2);
  return minStandardFeeSompi(computeMassForShape(inputs, outputs, payloadLen));
}

async function signAndSubmit(prep, redeemHex, address, xonly, priv, stakeSompi) {
  const plan = prep.json.deploy_plan;
  if (!plan) throw new Error('no deploy_plan');
  if (redeemHex && String(plan.redeem_hex).toLowerCase() !== redeemHex) throw new Error('redeem mismatch');
  const quoted = BigInt(plan.fee_sompi);
  const need = requiredFeeSompi(plan);
  if (quoted < need) throw new Error(`fee short quoted=${quoted} need=${need}`);
  const sighashes = deployPlanSighashes(plan, {
    signerXonly: xonly,
    intendedRedeemHex: redeemHex || plan.redeem_hex,
    deployerAddress: address,
    stakeSompi,
  });
  const signatures = buildDeploySignatures(
    sighashes.map((sighash, index) => ({ index, sighash })),
    (sh) => schnorr.sign(sh, priv),
  );
  const sub = await api('/covenant/p2sh/submit-deploy', {
    method: 'POST',
    body: JSON.stringify({ session_id: prep.json.session_id, signatures }),
  });
  if (!sub.ok || !sub.json?.success) throw new Error(`submit ${sub.status}: ${sub.json?.error || sub.text}`);
  return sub.json.deploy_tx_id;
}

async function publish(txid, address, priv, payload) {
  const digest = await digestOf(payload);
  const challenge = await api(`/terminal-config-challenge/${txid}?digest=${digest}&revision=0`);
  if (!challenge.ok) throw new Error(`challenge ${challenge.status}: ${challenge.json?.error || challenge.text}`);
  const nonce = challenge.json.nonce;
  const message = `covex-config-v2:${txid}:0:${digest}:${nonce}`;
  if (!nonce || (challenge.json.message && challenge.json.message !== message)) throw new Error('bad challenge');
  const signature = signPersonalMessage(message, priv);
  const published = await api(`/terminal-config/${txid}`, {
    method: 'POST',
    body: JSON.stringify({ ...payload, signer_address: address, signature, nonce, expected_revision: 0, content_digest: digest }),
  });
  if (!published.ok || !(published.json?.success || published.json?.ok)) {
    throw new Error(`terminal-config ${published.status}: ${published.json?.error || published.text}`);
  }
  return published.json.revision;
}

function luckyPuck() {
  return {
    root: { props: { title: 'Lucky Kaspian', accentColor: '#49EACB', backgroundPreset: 'kaspa-hero', fontFamily: 'display', contentWidth: 'wide', pageGutter: 'comfortable', blockRhythm: 'comfortable', cornerRadius: 'refined', surfaceStyle: 'solid', shadowDepth: 'soft', borderWeight: 'subtle', motion: 'gentle' } },
    content: [
      block('AnnouncementBar', { id: 'lk-ann', text: '{{total_locked}} locked. Fifty seats. 1 KAS a ticket.', tone: 'mint' }),
      block('HeroImage', { id: 'lk-hero', backgroundImageUrl: '/event-photos/lucky-kaspian-hero.jpg', overlayOpacity: '0.55', title: 'Lucky Kaspian', subtitle: 'Fifty tickets of 1 KAS. The script pays 49 KAS to the winning key and 1 KAS of fee. The 2 KAS seed returns. {{total_locked}} is on this lock.', ctaLabel: 'Buy a ticket', ctaAction: 'interact', accentColor: '#49EACB', alignment: 'left' }),
      block('StatsBand', { id: 'lk-band', aLabel: 'Locked', aValue: '{{total_locked}}', bLabel: 'Seats', bValue: '50', cLabel: 'Ticket', cValue: '1 KAS', dLabel: 'Winner', dValue: '49 KAS' }),
      block('ProcessFlow', { id: 'lk-flow', title: 'How this hall pays', steps: [
        { label: 'Seed', detail: '2 KAS locks the empty fifty-seat board.' },
        { label: 'Buy', detail: 'Each ticket adds 1 KAS and writes one owner onto the next seat.' },
        { label: 'Draw', detail: 'Opened secrets name one seat. 49 KAS to that key. 1 KAS fee. Seed returns.' },
        { label: 'Refund', detail: 'After the DAA score, each sold ticket returns 1 KAS and the seed returns.' },
      ] }),
      block('StakeCTA', { id: 'lk-cta', label: 'Open the ticket board', helper: 'Connect Covex Wallet and buy 1 KAS seats on this page.', action: 'interact', outcome: 'yes', amount: '', variant: 'primary' }),
      block('OpcodeActionBar', { id: 'lk-ops', heading: 'What this lock can do', emptyText: 'Buy, draw, and refund are the buttons on the hall.' }),
      block('Footer', { id: 'lk-foot', text: 'Lucky Kaspian · fifty 1 KAS seats on Kaspa', showNetwork: 'no' }),
    ],
  };
}

function switchPuck() {
  return {
    root: { props: { title: "Deadman's Switch", accentColor: '#FB923C', backgroundPreset: 'kaspa-hero', fontFamily: 'display', contentWidth: 'wide', pageGutter: 'comfortable', blockRhythm: 'comfortable', cornerRadius: 'refined', surfaceStyle: 'solid', shadowDepth: 'soft', borderWeight: 'subtle', motion: 'gentle' } },
    content: [
      block('AnnouncementBar', { id: 'dm-ann', text: 'Stay present, or the heir takes the coin. {{total_locked}} is on this switch.', tone: 'gold' }),
      block('HeroImage', { id: 'dm-hero', backgroundImageUrl: '/event-photos/deadman-switch-hero.jpg', overlayOpacity: '0.5', title: "Deadman's Switch", subtitle: 'You choose the amount, the wait, and the heir. Your key can move it any time. After the DAA score, the heir key can take it.', ctaLabel: 'Arm a switch', ctaAction: 'interact', accentColor: '#FB923C', alignment: 'left' }),
      block('ProcessFlow', { id: 'dm-flow', title: 'How the switch works', steps: [
        { label: 'Arm', detail: 'Pick an amount, a number of days, and the heir address. Your wallet funds the script.' },
        { label: 'Stay present', detail: 'I am still here spends the coin into a fresh switch with a new score. The heir does not receive it.' },
        { label: 'Heir', detail: 'After the score, the heir wallet can send the coin to itself. Your key still works until that spend lands.' },
      ] }),
      block('FeatureList', { id: 'dm-feat', items: 'Amount | You choose how much KAS to lock.\nWait | You choose the days. Kaspa waits on DAA, about ten blocks per second.\nHeir | You name a Kaspa address. That key can take the coin after the score.\nFee | Network fees come from a separate coin. The script pays the full lock to you or the heir.' }),
      block('StakeCTA', { id: 'dm-cta', label: 'Open the switch', helper: 'Connect Covex Wallet. Set amount, days, and heir, then arm it.', action: 'interact', outcome: 'yes', amount: '', variant: 'gold' }),
      block('OpcodeActionBar', { id: 'dm-ops', heading: 'What this lock can do', emptyText: 'Owner spend and heir spend are the buttons on this page.' }),
      block('DaaGuide', { id: 'dm-daa', title: 'The wait is a DAA score', caption: 'Kaspa does not read a clock. The heir path waits for the DAA written into this redeem.' }),
      block('AddressCard', { id: 'dm-addr' }),
      block('EnforcementBadge', { id: 'dm-enf', note: 'Kaspa runs the redeem. Covex never holds the key.' }),
      block('Footer', { id: 'dm-foot', text: "Deadman's Switch · owner or heir on Kaspa", showNetwork: 'no' }),
    ],
  };
}

async function main() {
  const wallet = JSON.parse(readFileSync(WALLET_PATH, 'utf8'));
  const address = wallet.addresses.mainnet;
  const xonly = String(wallet.keys.xonly_public_key_hex).toLowerCase();
  const heir = String(wallet.keys.change_public_key_compressed_hex).slice(2).toLowerCase();
  const priv = hexToBytes(wallet.keys.private_key_hex);
  const health = await api('/health');
  const status = await api('/status');
  const tipDaa = Number(status.json?.node_sync?.mainnet?.tip_daa || 0);
  if (!(tipDaa > 0)) throw new Error('no tip');
  const bal = await api(`/address/${encodeURIComponent(address)}/balance`);
  const balanceSompi = BigInt(bal.json?.balance || 0);
  console.log('tip', tipDaa, 'balance_kas', Number(balanceSompi) / 1e8);
  if (balanceSompi < 300_000_000n + SPARE) throw new Error('spare floor would not hold');

  if (process.env.SKIP_LUCKY === '1') {
    const lockDaaOnly = tipDaa + 864000 * 7;
    const dmPrepOnly = await api('/covenant/p2sh/prepare-deploy', {
      method: 'POST',
      body: JSON.stringify({
        network: 'mainnet',
        deployer_addr: address,
        stake_kas: 1,
        redeem: { kind: 'deadman', pubkeys_hex: [heir], lock_daa: lockDaaOnly },
      }),
    });
    if (!dmPrepOnly.ok || !dmPrepOnly.json?.success) throw new Error(`deadman prepare ${dmPrepOnly.status}: ${dmPrepOnly.json?.error || dmPrepOnly.text}`);
    const dmTxOnly = await signAndSubmit(dmPrepOnly, String(dmPrepOnly.json.deploy_plan.redeem_hex).toLowerCase(), address, xonly, priv, 100_000_000n);
    console.log('deadman_tx', dmTxOnly, 'lock_daa', lockDaaOnly);
    const dmRevOnly = await publish(dmTxOnly, address, priv, {
      name: "Deadman's Switch",
      description: 'You choose the amount, the wait, and the heir. Your key can move the coin at any time. After the DAA score, the heir key can take it. The script pays the full lock to you or the heir.',
      fee_percent: 2,
      pot_return_percent: 98,
      reusable: true,
      allow_topups: false,
      custom_ui_code: null,
      theme: { backgroundPreset: 'kaspa-hero', accentColor: '#FB923C', default_stake: 1 },
      puck_data: switchPuck(),
      disclosure: {
        purpose: 'Owner spends any time. Heir spends after the DAA score written into this redeem.',
        who_is_behind: 'Published from the Covex Studio deployer wallet. Covex hosts the page. Covex does not hold the coin.',
        visitor_action: 'Connect Covex Wallet. Set amount, days, and heir, then arm a switch, or spend this one.',
        script_disclosure: 'This is the Covex deadman redeem: owner signature now, or heir signature after the DAA lock.',
        fees: 'The script pays the full locked amount to you or the heir. Network fees come from a separate wallet coin.',
        dispute: 'If both of you try after the score, the first spend that lands wins.',
      },
      surface: 'puck',
      resolution_mode: null,
      custom_oracle_key: null,
      game_type: null,
    });
    console.log('deadman_rev', dmRevOnly);
    const only = { deadman: { txid: dmTxOnly, page: `https://covex.studio/covenant/${dmTxOnly}`, revision: dmRevOnly, lockDaa: lockDaaOnly } };
    writeFileSync('/tmp/lucky-switch-result.json', `${JSON.stringify(only, null, 2)}\n`);
    console.log('RESULT', JSON.stringify(only));
    return;
  }

  const secret = randomBytes(32);
  const terms = termsFrom(hexToBytes(xonly), hexToBytes(xonly), blake2b256(secret), BigInt(tipDaa) + 864000n * 7n, SEED_SOMPI);
  const board = emptyBoard();
  const redeem = redeemRaffle(board, terms);
  const redeemHex = bytesToHex(redeem);
  const kit = publicKit(terms, board);
  if (redeem.length > 10000) throw new Error(`lucky redeem ${redeem.length} too large`);
  writeFileSync(homePath('.kaspa-wallets/lucky-kaspian.secret'), `${bytesToHex(secret)}\n`, { mode: 0o600 });
  chmodSync(homePath('.kaspa-wallets/lucky-kaspian.secret'), 0o600);
  writeFileSync(homePath('.kaspa-wallets/lucky-kaspian.kit.json'), `${JSON.stringify({ kit, p2sh: p2shAddress(redeem), redeemBytes: redeem.length }, null, 2)}\n`, { mode: 0o600 });

  const luckyPrep = await api('/covenant/p2sh/prepare-deploy', {
    method: 'POST',
    body: JSON.stringify({ network: 'mainnet', deployer_addr: address, stake_kas: 2, redeem: { kind: 'silverscript', redeem_script_hex: redeemHex } }),
  });
  if (!luckyPrep.ok || !luckyPrep.json?.success) throw new Error(`lucky prepare ${luckyPrep.status}: ${luckyPrep.json?.error || luckyPrep.text}`);
  const luckyTx = await signAndSubmit(luckyPrep, redeemHex, address, xonly, priv, 200_000_000n);
  console.log('lucky_tx', luckyTx);

  const luckyPayload = {
    name: 'Lucky Kaspian',
    description: 'Fifty tickets of 1 KAS. The script pays 49 KAS to the winning key and 1 KAS of fee. The 2 KAS seed returns. A refund after the DAA score pays every sold ticket back.',
    fee_percent: 2,
    pot_return_percent: 98,
    reusable: true,
    allow_topups: false,
    custom_ui_code: null,
    theme: { backgroundPreset: 'kaspa-hero', accentColor: '#49EACB', raffle_kit: kit, default_stake: 2 },
    puck_data: luckyPuck(),
    disclosure: {
      purpose: 'Fifty tickets of 1 KAS. The script pays 49 KAS to the winning key and 1 KAS of fee. The 2 KAS seed returns.',
      who_is_behind: 'Published from the Covex Studio deployer wallet. Covex hosts the page. Covex does not hold the coin.',
      visitor_action: 'Connect Covex Wallet. Buy a 1 KAS ticket from the board on this page.',
      script_disclosure: 'This kit compiles the fifty-seat 1 KAS ticket redeem.',
      fees: 'The script pays 1 KAS to the fee key when a winner is drawn. A refund after DAA returns every sold ticket at 1 KAS and returns the 2 KAS seed.',
      dispute: 'The script names the winner from the creator secret and every ticket secret. If secrets are missing, wait for the refund DAA.',
    },
    surface: 'puck',
    resolution_mode: null,
    custom_oracle_key: null,
    game_type: null,
  };
  const luckyRev = await publish(luckyTx, address, priv, luckyPayload);
  console.log('lucky_rev', luckyRev);

  const lockDaa = tipDaa + 864000 * 7;
  const dmPrep = await api('/covenant/p2sh/prepare-deploy', {
    method: 'POST',
    body: JSON.stringify({
      network: 'mainnet',
      deployer_addr: address,
      stake_kas: 1,
      redeem: { kind: 'deadman', pubkeys_hex: [heir], lock_daa: lockDaa },
    }),
  });
  if (!dmPrep.ok || !dmPrep.json?.success) throw new Error(`deadman prepare ${dmPrep.status}: ${dmPrep.json?.error || dmPrep.text}`);
  const dmTx = await signAndSubmit(dmPrep, String(dmPrep.json.deploy_plan.redeem_hex).toLowerCase(), address, xonly, priv, 100_000_000n);
  console.log('deadman_tx', dmTx, 'lock_daa', lockDaa);

  const dmPayload = {
    name: "Deadman's Switch",
    description: 'You choose the amount, the wait, and the heir. Your key can move the coin at any time. After the DAA score, the heir key can take it. The script pays the full lock to you or the heir.',
    fee_percent: 2,
    pot_return_percent: 98,
    reusable: true,
    allow_topups: false,
    custom_ui_code: null,
    theme: { backgroundPreset: 'kaspa-hero', accentColor: '#FB923C', default_stake: 1 },
    puck_data: switchPuck(),
    disclosure: {
      purpose: 'Owner spends any time. Heir spends after the DAA score written into this redeem.',
      who_is_behind: 'Published from the Covex Studio deployer wallet. Covex hosts the page. Covex does not hold the coin.',
      visitor_action: 'Connect Covex Wallet. Set amount, days, and heir, then arm a switch, or spend this one.',
      script_disclosure: 'This is the Covex deadman redeem: owner signature now, or heir signature after the DAA lock.',
      fees: 'The script pays the full locked amount to you or the heir. Network fees come from a separate wallet coin.',
      dispute: 'If both of you try after the score, the first spend that lands wins.',
    },
    surface: 'puck',
    resolution_mode: null,
    custom_oracle_key: null,
    game_type: null,
  };
  const dmRev = await publish(dmTx, address, priv, dmPayload);
  console.log('deadman_rev', dmRev);

  const result = {
    lucky: { txid: luckyTx, page: `https://covex.studio/covenant/${luckyTx}`, revision: luckyRev, p2sh: p2shAddress(redeem), seats: 50, ticketKas: 1 },
    deadman: { txid: dmTx, page: `https://covex.studio/covenant/${dmTx}`, revision: dmRev, lockDaa },
  };
  writeFileSync('/tmp/lucky-switch-result.json', `${JSON.stringify(result, null, 2)}\n`);
  console.log('RESULT', JSON.stringify(result));
}

main().catch((err) => {
  console.error('FAIL', err.message || String(err));
  process.exit(1);
});
