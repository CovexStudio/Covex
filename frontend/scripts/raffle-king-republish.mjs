import { homePath } from './operator-paths.mjs';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1';
import { hexToBytes } from '/tmp/covex-sync/frontend/src/lib/redeemer/covenantRedeemer.js';
import { signPersonalMessage } from '/tmp/covex-sync/frontend/src/wallet/core/signMessage.js';

const API = 'https://covex.studio/api';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const TX = '2a351f689231b3d4895ec7af8cce5eaa52b9fdd250f5f1f65b96438a1743d026';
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
  return { ok: res.ok, status: res.status, json: await res.json().catch(() => ({})) };
}

const wallet = JSON.parse(readFileSync(homePath('.kaspa-wallets/agent-mainnet.json'), 'utf8'));
const address = wallet.addresses.mainnet;
const priv = hexToBytes(wallet.keys.private_key_hex);
const got = await api(`/terminal-config/${TX}`);
const cfg = got.json.config || {};
const revision = Number(got.json.revision || 1);
const puck = JSON.parse(JSON.stringify(cfg.puck_data));
for (const block of puck.content || []) {
  if (block.type === 'MetricGrid' && block.props?.cLabel === 'Network') block.props.cValue = 'Kaspa';
  if (block.type === 'Footer') {
    block.props.text = 'Raffle King · ten-seat ticket board on Kaspa';
    block.props.showNetwork = 'no';
  }
}
const payload = {
  name: cfg.name,
  description: cfg.description,
  fee_percent: cfg.fee_percent,
  pot_return_percent: cfg.pot_return_percent,
  reusable: cfg.reusable,
  allow_topups: cfg.allow_topups,
  custom_ui_code: null,
  theme: cfg.theme,
  puck_data: puck,
  disclosure: cfg.disclosure,
  surface: 'puck',
  resolution_mode: cfg.resolution_mode ?? null,
  custom_oracle_key: cfg.custom_oracle_key ?? null,
  game_type: cfg.game_type ?? null,
};
const digest = await digestOf(payload);
const challenge = await api(`/terminal-config-challenge/${TX}?digest=${digest}&revision=${revision}`);
const nonce = challenge.json.nonce;
const message = `covex-config-v2:${TX}:${revision}:${digest}:${nonce}`;
if (!nonce || (challenge.json.message && challenge.json.message !== message)) {
  throw new Error(`bad challenge ${JSON.stringify(challenge.json)}`);
}
const signature = signPersonalMessage(message, priv);
const published = await api(`/terminal-config/${TX}`, {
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
if (!published.ok || !(published.json.success || published.json.ok)) {
  throw new Error(`publish ${published.status} ${JSON.stringify(published.json)}`);
}
console.log(JSON.stringify({ ok: true, revision: published.json.revision }));
