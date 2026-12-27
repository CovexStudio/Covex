#!/usr/bin/env node
/**
 * Compile and fund a singlesig lock from names-hall for Studio screenshots.
 * Does not print secrets. Stake 0.25 KAS.
 */
import { homePath } from './operator-paths.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '../src/lib/redeemer/covenantRedeemer.js';
import { deployPlanSighashes } from '../src/lib/redeemer/spendSighash.js';
import { buildDeploySignatures } from '../src/lib/deploySignatures.js';
import { fundingKeyXonly } from '../src/lib/redeemer/intendedDeployRedeem.js';
import { intendedDeployRedeemHex } from '../src/lib/redeemer/intendedDeployRedeem.js';

const API = 'https://covex.studio/api';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const HOST_PATH = homePath('.kaspa-wallets/names-hall.json');
const STAKE_KAS = 0.25;
const STAKE_SOMPI = BigInt(Math.round(STAKE_KAS * 1e8));
const META = homePath('.kaspa-wallets/studio-compile-singlesig.meta.json');

function loadHost() {
  const row = JSON.parse(readFileSync(HOST_PATH, 'utf8'));
  return {
    address: row.addresses.mainnet,
    xonly: row.keys.xonly_public_key_hex,
    priv: row.keys.private_key_hex,
  };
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

async function waitIndexed(txid) {
  for (let i = 0; i < 40; i += 1) {
    const row = await api(`/covenants/${txid}`);
    const body = row.json?.covenant && typeof row.json.covenant === 'object' ? row.json.covenant : row.json;
    if (row.ok && body && (body.tx_id || body.address)) return body;
    await new Promise((r) => setTimeout(r, 2500));
  }
  throw new Error(`not indexed ${txid}`);
}

const host = loadHost();
const xonly = fundingKeyXonly(host.address);
const redeem = { kind: 'singlesig' };
const localHex = intendedDeployRedeemHex(redeem, xonly);
const prep = await api('/covenant/p2sh/prepare-deploy', {
  method: 'POST',
  body: JSON.stringify({
    network: 'mainnet',
    deployer_addr: host.address,
    stake_kas: STAKE_KAS,
    redeem,
  }),
});
if (!prep.ok) {
  console.error('prepare-deploy', prep.status, prep.json?.error || prep.text);
  process.exit(1);
}
const plan = prep.json.deploy_plan;
if (!plan) {
  console.error('no deploy_plan', Object.keys(prep.json || {}));
  process.exit(1);
}
const redeemHex = String(plan.redeem_hex || '').toLowerCase();
if (localHex && redeemHex && localHex !== redeemHex) {
  console.error('redeem mismatch');
  process.exit(1);
}
const sighashes = deployPlanSighashes(plan, {
  signerXonly: xonly,
  intendedRedeemHex: redeemHex,
  deployerAddress: host.address,
  stakeSompi: STAKE_SOMPI,
});
const priv = hexToBytes(host.priv);
const signatures = buildDeploySignatures(
  sighashes.map((sighash, index) => ({ index, sighash: hexToBytes(sighash) })),
  (sh) => schnorr.sign(sh, priv),
);
const sub = await api('/covenant/p2sh/submit-deploy', {
  method: 'POST',
  body: JSON.stringify({ session_id: prep.json.session_id, signatures }),
});
if (!sub.ok || !sub.json?.success) {
  console.error('submit-deploy', sub.status, sub.json?.error || sub.text);
  process.exit(1);
}
const txid = String(sub.json.deploy_tx_id || '').toLowerCase();
const p2sh = prep.json.p2sh_address || plan.p2sh_address;
console.log('deployed', txid);
console.log('p2sh', p2sh);
const indexed = await waitIndexed(txid);
writeFileSync(META, `${JSON.stringify({
  txid,
  p2sh,
  stakeKas: STAKE_KAS,
  kind: 'singlesig',
  creator: host.address,
  url: `https://covex.studio/covenant/${txid}`,
  studio: `https://covex.studio/covenant/${txid}/studio`,
  indexedType: indexed?.covenant_type || indexed?.redeem_kind || null,
}, null, 2)}\n`);
console.log('studio', `https://covex.studio/covenant/${txid}/studio`);
