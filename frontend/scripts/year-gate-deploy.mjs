#!/usr/bin/env node
/**
 * Fund The Year Gate: a many-person binary_oracle_select on Kaspa.
 * CSV refund age is 315360000 blocks (~1 year at 10 blocks/s).
 * Signs locally with the agent wallet. Does not SSH to the box.
 */
import { homePath } from './operator-paths.mjs';
import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { blake2b } from '@noble/hashes/blake2b';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '../src/lib/redeemer/covenantRedeemer.js';
import { redeemBinaryOracleSelect } from '../src/lib/composer/redeem.js';
import { deployPlanSighashes } from '../src/lib/redeemer/spendSighash.js';
import { buildDeploySignatures } from '../src/lib/deploySignatures.js';
import { signPersonalMessage } from '../src/wallet/core/signMessage.js';
import { computeMassForShape, minStandardFeeSompi, P2PK_SIGSCRIPT_BYTES } from '../src/wallet/core/feeMass.js';

const API = 'https://covex.studio/api';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const WALLET_PATH = homePath('.kaspa-wallets/agent-mainnet.json');
const SPARE = 5n * 100_000_000n;
const STAKE_KAS = 5;
const STAKE_SOMPI = BigInt(STAKE_KAS) * 100_000_000n;
const YEAR_CSV = 864000 * 365; // 315360000 DAA of coin age, about one year
const FIELDS = [
  'name', 'description', 'fee_percent', 'pot_return_percent', 'reusable', 'allow_topups',
  'custom_ui_code', 'theme', 'puck_data', 'disclosure', 'surface', 'resolution_mode',
  'custom_oracle_key', 'game_type',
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
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonicalJson(normalize(payload))),
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
function block(type, props) {
  return { type, props: { id: `yg-${props.id || type}`, ...props } };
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
  return { ok: res.ok, status: res.status, json, text: text.slice(0, 800) };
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
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function signAndSubmit(prep, redeemHex, address, xonly, priv, stakeSompi) {
  const plan = prep.json.deploy_plan;
  if (!plan) throw new Error('no deploy_plan');
  if (redeemHex && String(plan.redeem_hex).toLowerCase() !== redeemHex) {
    throw new Error('redeem mismatch');
  }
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
  if (!sub.ok || !sub.json?.success) {
    throw new Error(`submit ${sub.status}: ${sub.json?.error || sub.text}`);
  }
  return { txid: sub.json.deploy_tx_id, p2sh: prep.json.p2sh_address || plan.p2sh_address };
}

async function publish(txid, address, priv, payload) {
  const digest = await digestOf(payload);
  let lastErr = '';
  for (let i = 0; i < 8; i += 1) {
    const challenge = await api(`/terminal-config-challenge/${txid}?digest=${digest}&revision=0`);
    if (!challenge.ok) {
      lastErr = `challenge ${challenge.status}: ${challenge.json?.error || challenge.text}`;
      await sleep(1500 + i * 500);
      continue;
    }
    const nonce = challenge.json.nonce;
    const message = `covex-config-v2:${txid}:0:${digest}:${nonce}`;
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
        expected_revision: 0,
        content_digest: digest,
      }),
    });
    if (published.ok && (published.json?.success || published.json?.ok)) {
      return published.json.revision ?? 1;
    }
    lastErr = `terminal-config ${published.status}: ${published.json?.error || published.text}`;
    await sleep(1500);
  }
  throw new Error(lastErr || 'publish failed');
}

function yearGatePuck() {
  return {
    root: {
      props: {
        title: 'The Year Gate',
        pageLogo: '',
        accentColor: '#49EACB',
        backgroundPreset: 'horizon',
        fontFamily: 'inter',
        contentWidth: 'wide',
        pageGutter: 'generous',
        blockRhythm: 'comfortable',
        cornerRadius: 'refined',
        surfaceStyle: 'solid',
        shadowDepth: 'flat',
        borderWeight: 'subtle',
        motion: 'gentle',
      },
    },
    content: [
      block('AnnouncementBar', {
        id: 'ann',
        text: '{{total_locked}} locked on Kaspa. Anyone can add KAS from Covex Wallet. Refund waits about one year.',
        tone: 'kaspa',
      }),
      block('Marquee', {
        id: 'tick',
        badge: 'LIVE',
        items: [
          { text: '{{total_locked}} locked' },
          { text: 'Add KAS from Covex Wallet' },
          { text: 'YES, NO, or refund' },
          { text: 'One year of coin age' },
          { text: '{{status}} on {{network}}' },
        ],
      }),
      block('HeroImage', {
        id: 'hero',
        backgroundImageUrl: '/event-photos/lisbon-dusk.jpg',
        overlayOpacity: '0.7',
        title: 'The Year Gate',
        subtitle: 'A public Kaspa covenant anyone can fund. One coin. Two doors. If both stay sealed, the refund key opens after about one year of coin age.',
        ctaLabel: 'Add KAS',
        ctaAction: 'deposit',
        accentColor: '#49EACB',
        alignment: 'left',
      }),
      block('GradientHeading', {
        id: 'grad',
        eyebrow: 'Public lock on Kaspa',
        title: 'One coin. A year on Kaspa.',
        lead: '{{total_locked}} sits in this script. Connect Covex Wallet to add KAS, or to open YES, NO, or refund when that path is live.',
      }),
      block('StatsBand', {
        id: 'stats',
        aLabel: 'Locked', aValue: '{{total_locked}}',
        bLabel: 'Status', bValue: '{{status}}',
        cLabel: 'Tip DAA', cValue: '{{tip_daa}}',
        dLabel: 'Wait', dValue: '315360000 blocks',
      }),
      block('OutcomeBoard', {
        id: 'board',
        title: 'Choose a path',
        yesLabel: 'Open YES',
        noLabel: 'Open NO',
        refundLabel: 'Refund after the wait',
      }),
      block('OpcodeActionBar', {
        id: 'ops',
        heading: 'What this lock can do',
        emptyText: 'YES, NO, and refund appear when this lock records those spends.',
      }),
      block('StakeCTA', {
        id: 'add',
        label: 'Add 1 KAS',
        helper: 'Opens Covex Wallet on this click. Your KAS joins the same coin. The script pays the full locked amount to the matching key.',
        action: 'deposit',
        outcome: 'yes',
        amount: '1',
        variant: 'kaspa',
      }),
      block('ButtonRow', {
        id: 'row',
        aLabel: 'Add KAS', aAction: 'deposit',
        bLabel: 'Open the paths', bAction: 'interact',
        cLabel: '', cAction: 'interact',
      }),
      block('ProcessFlow', {
        id: 'flow',
        title: 'How this gate pays',
        steps: [
          { label: 'Add', detail: 'Any wallet can send KAS into this same P2SH. The page opens Covex Wallet on that click.' },
          { label: 'YES', detail: 'The YES secret plus the YES key spends the whole coin to that key.' },
          { label: 'NO', detail: 'The NO secret plus the NO key spends the whole coin to that key.' },
          { label: 'Refund', detail: 'If both secrets stay sealed, the refund key takes the coin after 315360000 blocks of age.' },
        ],
      }),
      block('FeatureGrid', {
        id: 'feat',
        columns: '3',
        features: [
          {
            icon: 'Wallet',
            headline: 'Covex Wallet',
            description: 'Connect, add KAS, and sign from this page. Keys stay on your device. The site never signs for you.',
          },
          {
            icon: 'Lock',
            headline: 'One coin',
            description: 'Unlimited wallets can add KAS. There is no split. The matching path pays the whole locked amount.',
          },
          {
            icon: 'Clock',
            headline: 'About one year',
            description: 'Kaspa waits on coin age, about ten blocks per second. The refund path is 315360000 blocks after funding.',
          },
        ],
      }),
      block('GlowCard', {
        id: 'cards',
        columns: '3',
        accentColor: '#49EACB',
        cards: [
          { icon: 'ShieldCheck', headline: 'You sign', description: 'Covex Wallet asks you to approve. Nothing moves until that signature lands.' },
          { icon: 'Key', headline: 'Named keys', description: 'YES, NO, and refund are keys written into the redeem. A visitor without that key cannot take that path.' },
          { icon: 'Eye', headline: 'Public script', description: 'Anyone can hash the redeem and check it against this address. The page is not the lock.' },
        ],
      }),
      block('Callout', {
        id: 'honest',
        title: 'Who holds the secrets',
        body: 'The publisher holds both outcome secrets. Revealing one opens that door for the named key. Visitors who add KAS are funding this same coin, knowing that fact. Covex does not hold the secrets or the coin.',
        tone: 'caution',
      }),
      block('Countdown', {
        id: 'count',
        title: 'Calendar hint',
        targetDate: '2027-10-15T00:00:00Z',
        endedText: 'The calendar hint has passed. The script still waits on coin age, not on this clock.',
        accentColor: '#49EACB',
      }),
      block('DaaGuide', {
        id: 'daa',
        title: 'The wait is coin age',
        caption: 'Kaspa does not read a wall clock. Refund needs 315360000 blocks of age on this coin, about one year at ten blocks per second. The date above is a hint only.',
      }),
      block('ImageBlock', {
        id: 'harbor',
        url: '/event-photos/kas-harbor.jpg',
        caption: 'One coin on Kaspa. Many wallets can add. The script decides who can take it.',
        rounded: 'yes',
      }),
      block('Accordion', {
        id: 'faq',
        title: 'How this lock works',
        items: [
          {
            q: 'What can a visitor do?',
            a: 'Connect Covex Wallet and add KAS to this address. Anyone can fund this same coin. YES, NO, and refund are spends the script already records. Those three still need the matching secret or the refund wait, plus the named key.',
          },
          {
            q: 'Does adding KAS give me a share?',
            a: 'No. This is one coin. The matching YES or NO key takes the whole amount. It is not a ticket book and it is not a split.',
          },
          {
            q: 'When can refund run?',
            a: 'After this coin has aged 315360000 blocks, about one year at ten blocks per second. The refund key signs. Network fees come from a separate coin.',
          },
          {
            q: 'Who can open YES or NO?',
            a: 'The wallet that holds the named key for that side, plus the matching secret. The publisher holds both secrets for this demonstration lock.',
          },
          {
            q: 'Does Covex hold the funds?',
            a: 'No. The KAS sits in the P2SH script on Kaspa. This page hosts buttons that open Covex Wallet. Covex never holds the key.',
          },
        ],
      }),
      block('EnforcementBadge', {
        id: 'enf',
        note: 'Kaspa runs the redeem. Covex never holds the key. The publisher holds both outcome secrets.',
      }),
      block('ReleaseCondition', { id: 'rel', title: 'What releases these funds', showEvidence: 'yes' }),
      block('KindHeader', { id: 'kind' }),
      block('BranchList', { id: 'branches' }),
      block('AddressCard', { id: 'addr' }),
      block('ActivityFeed', {
        id: 'act',
        title: 'On Kaspa',
        emptyText: 'No spends yet. Add KAS from Covex Wallet to join this coin.',
        maxRows: '5',
        accentColor: '#49EACB',
      }),
      block('VerifyIt', { id: 'verify', title: 'Do not trust this page. Check it.' }),
      block('CTABanner', {
        id: 'cta',
        headline: 'Add KAS to the year gate',
        description: 'Covex Wallet opens on this click. Your KAS joins the same coin. The script pays the full locked amount.',
        buttonLabel: 'Add KAS',
        buttonAction: 'deposit',
        backgroundGradient: 'kaspa',
      }),
      block('Footer', {
        id: 'foot',
        text: 'The Year Gate · public lock on Kaspa · Covex Wallet',
        showNetwork: 'no',
      }),
    ],
  };
}

async function main() {
  const wallet = JSON.parse(readFileSync(WALLET_PATH, 'utf8'));
  const address = wallet.addresses.mainnet;
  const xonly = String(wallet.keys.xonly_public_key_hex).toLowerCase();
  const changeXonly = String(wallet.keys.change_xonly_public_key_hex).toLowerCase();
  const priv = hexToBytes(wallet.keys.private_key_hex);
  if (xonly === changeXonly) throw new Error('YES and NO keys must differ');

  const health = await api('/health');
  const status = await api('/status');
  const tipDaa = Number(status.json?.node_sync?.mainnet?.tip_daa || 0);
  if (!(tipDaa > 0)) throw new Error('no tip');
  const bal = await api(`/address/${encodeURIComponent(address)}/balance`);
  const balanceSompi = BigInt(bal.json?.balance || 0);
  if (balanceSompi < STAKE_SOMPI + SPARE + 1_000_000n) {
    throw new Error(`spare floor would not hold balance=${balanceSompi}`);
  }

  const secretA = randomBytes(32);
  const secretB = randomBytes(32);
  const hashA = bytesToHex(blake2b(secretA, { dkLen: 32 }));
  const hashB = bytesToHex(blake2b(secretB, { dkLen: 32 }));
  const redeem = redeemBinaryOracleSelect({
    hA: hashA,
    winnerA: xonly,
    hB: hashB,
    winnerB: changeXonly,
    minSequence: YEAR_CSV,
    refund: xonly,
  });
  const redeemHex = bytesToHex(redeem);

  writeFileSync(
    homePath('.kaspa-wallets/year-gate.secret'),
    `${bytesToHex(secretA)}\n${bytesToHex(secretB)}\n`,
    { mode: 0o600 },
  );
  chmodSync(homePath('.kaspa-wallets/year-gate.secret'), 0o600);

  const spec = {
    kind: 'binary_oracle_select',
    hash_a_hex: hashA,
    hash_b_hex: hashB,
    pubkeys_hex: [xonly, changeXonly],
    refund_pubkey_hex: xonly,
    lock_daa: YEAR_CSV,
  };

  const prep = await api('/covenant/p2sh/prepare-deploy', {
    method: 'POST',
    body: JSON.stringify({
      network: 'mainnet',
      deployer_addr: address,
      stake_kas: STAKE_KAS,
      redeem: spec,
    }),
  });
  if (!prep.ok || !prep.json?.success) {
    throw new Error(`prepare ${prep.status}: ${prep.json?.error || prep.text}`);
  }
  const planRedeem = String(prep.json.deploy_plan?.redeem_hex || '').toLowerCase();
  if (planRedeem !== redeemHex) {
    throw new Error('local redeem does not match prepare-deploy');
  }

  const { txid, p2sh } = await signAndSubmit(prep, redeemHex, address, xonly, priv, STAKE_SOMPI);

  const meta = {
    name: 'The Year Gate',
    deploy_tx_id: txid,
    p2sh,
    hash_a_hex: hashA,
    hash_b_hex: hashB,
    yes_xonly: xonly,
    no_xonly: changeXonly,
    refund_xonly: xonly,
    lock_daa: YEAR_CSV,
    stake_kas: STAKE_KAS,
    tip_daa_at_deploy: tipDaa,
    calendar_hint: '2027-10-15T00:00:00Z',
  };
  writeFileSync(
    homePath('.kaspa-wallets/year-gate.meta.json'),
    `${JSON.stringify(meta, null, 2)}\n`,
    { mode: 0o600 },
  );

  const payload = {
    name: 'The Year Gate',
    description: 'A public Kaspa covenant anyone can fund from Covex Wallet. One coin, two doors, refund after about one year of coin age. The script pays the full locked amount.',
    fee_percent: 0,
    pot_return_percent: 100,
    reusable: true,
    allow_topups: true,
    custom_ui_code: null,
    theme: {
      backgroundPreset: 'horizon',
      accentColor: '#49EACB',
      default_stake: 1,
    },
    puck_data: yearGatePuck(),
    disclosure: {
      purpose: 'A public year-long Kaspa lock. Anyone can add KAS to the same coin from Covex Wallet. YES, NO, or refund spends that whole coin.',
      who_is_behind: 'Published from the Covex Studio deployer wallet. Reach the publisher through covex.studio. Covex hosts the page. Covex does not hold the coin.',
      visitor_action: 'Connect Covex Wallet on this page. Add KAS to join the coin. Open YES or NO only if you hold that named key and the matching secret. Refund waits for the scripted coin age.',
      resolver_identity: 'The publisher holds both outcome secrets and is the resolver for this demonstration lock. Covex attests nothing. Kaspa checks blake2b of the revealed secret plus the named key.',
      resolver_fails: 'If neither secret is revealed, the refund key can take the whole coin after 315360000 blocks of age, about one year at ten blocks per second.',
      fees: 'The script pays the full locked amount to the matching key. There is no protocol cut in the redeem. Network fees come from a separate wallet coin.',
      dispute: 'There is no off-chain dispute. The first valid spend that lands wins. Adding KAS does not create a share of the coin.',
    },
    surface: 'puck',
    resolution_mode: null,
    custom_oracle_key: null,
    game_type: null,
  };

  const revision = await publish(txid, address, priv, payload);
  const remaining = Number(balanceSompi - STAKE_SOMPI) / 1e8;
  console.log(JSON.stringify({
    ok: true,
    name: 'The Year Gate',
    txid,
    p2sh,
    page: `https://covex.studio/covenant/${txid}`,
    revision,
    stake_kas: STAKE_KAS,
    lock_daa: YEAR_CSV,
    hash_a_hex: hashA,
    hash_b_hex: hashB,
    tip_daa: tipDaa,
    health: health.json?.git_commit,
    wallet_kas_before: Number(balanceSompi) / 1e8,
    wallet_kas_after_estimate: remaining,
  }, null, 2));
}

main().catch((err) => {
  console.error(String(err && err.stack ? err.stack : err));
  process.exit(1);
});
