#!/usr/bin/env node
// Deploy Raffle King through Covex prepare-deploy / submit-deploy / terminal-config.
// Never prints wallet keys, mnemonic, or the creator secret.

import { homePath } from './operator-paths.mjs';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '/tmp/covex-sync/frontend/src/lib/redeemer/covenantRedeemer.js';
import { deployPlanSighashes } from '/tmp/covex-sync/frontend/src/lib/redeemer/spendSighash.js';
import { buildDeploySignatures } from '/tmp/covex-sync/frontend/src/lib/deploySignatures.js';
import { computeMassForShape, minStandardFeeSompi, P2PK_SIGSCRIPT_BYTES } from '/tmp/covex-sync/frontend/src/wallet/core/feeMass.js';
import {
  blake2b256,
  emptyBoard,
  p2shAddress,
  redeemRaffle,
  termsFrom,
  SEED_SOMPI,
} from '/tmp/covex-sync/frontend/src/lib/ticket10.js';
import { signPersonalMessage } from '/tmp/covex-sync/frontend/src/wallet/core/signMessage.js';

const API = 'https://covex.studio/api';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const WALLET_PATH = homePath('.kaspa-wallets/agent-mainnet.json');
const SECRET_PATH = homePath('.kaspa-wallets/raffle-king-studio.secret');
const KIT_PATH = homePath('.kaspa-wallets/raffle-king-studio.kit.json');
const RESULT_PATH = '/tmp/raffle-king-studio-result.json';
const SPARE_SOMPI = 5n * 100_000_000n;
const STAKE_KAS = 2;
const STAKE_SOMPI = 200_000_000n;
const REFUND_DAA_OFFSET = 864000n * 7n;

const TERMINAL_CONFIG_FIELDS = Object.freeze([
  'name', 'description', 'fee_percent', 'pot_return_percent', 'reusable', 'allow_topups',
  'custom_ui_code', 'theme', 'puck_data', 'disclosure', 'surface', 'resolution_mode',
  'custom_oracle_key', 'game_type',
]);

function jsonWireValue(value) {
  if (value === undefined) return null;
  const encoded = JSON.stringify(value);
  if (encoded === undefined) return null;
  return JSON.parse(encoded);
}

function normalizeTerminalConfigPayload(payload = {}) {
  return Object.fromEntries(
    TERMINAL_CONFIG_FIELDS.map((field) => [field, jsonWireValue(payload[field])]),
  );
}

function canonicalJson(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => (
      `${JSON.stringify(key)}:${canonicalJson(value[key])}`
    )).join(',')}}`;
  }
  return JSON.stringify(value);
}

async function terminalConfigDigest(payload) {
  const canonical = canonicalJson(normalizeTerminalConfigPayload(payload));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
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

function block(type, props) {
  return { type, props: { id: `${type}-${props.id || type}`, ...props } };
}

function buildPuck(kit) {
  return {
    root: {
      props: {
        title: 'Raffle King',
        pageLogo: '',
        accentColor: '#E8AF34',
        backgroundPreset: 'gold-prestige',
        backgroundImage: '',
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
        id: 'rk-ann',
        text: '{{total_locked}} locked on Kaspa. Ten seats. 10 KAS a ticket. Live DAA on this page.',
        tone: 'gold',
      }),
      block('HeroImage', {
        id: 'rk-hero',
        backgroundImageUrl: '/event-photos/raffle-king-hero.jpg',
        overlayOpacity: '0.7',
        title: 'Raffle King',
        subtitle: 'Ten tickets of 10 KAS. The script pays 98 KAS to the winning key and 2 KAS of fee. The 2 KAS seed returns. {{total_locked}} is on this lock right now.',
        ctaLabel: 'Open the hall',
        ctaAction: 'interact',
        accentColor: '#E8AF34',
        alignment: 'left',
      }),
      block('Marquee', {
        id: 'rk-marquee',
        badge: 'HALL',
        items: [
          { text: 'Ten seats open' },
          { text: '10 KAS a ticket' },
          { text: '98 KAS to the winning key' },
          { text: '2 KAS fee, seed returns' },
          { text: '{{total_locked}} locked' },
          { text: 'Status {{status}}' },
        ],
      }),
      block('GradientHeading', {
        id: 'rk-grad',
        eyebrow: 'A live Kaspa covenant',
        title: 'The hall that pays from the script.',
        lead: 'Buy a seat from the board below. Fill all ten. Open every ticket secret with the creator secret. The script names one seat and pays it. If the board never fills, wait for the refund DAA.',
      }),
      block('StatsBand', {
        id: 'rk-band',
        aLabel: 'Locked',
        aValue: '{{total_locked}}',
        bLabel: 'Seats',
        bValue: '10',
        cLabel: 'Ticket',
        cValue: '10 KAS',
        dLabel: 'Winner',
        dValue: '98 KAS',
      }),
      block('ChipRow', {
        id: 'rk-chips',
        items: 'Ten seats\n10 KAS a ticket\n2 KAS seed\n98 KAS winner\n2 KAS fee\nRefund after DAA',
      }),
      block('Callout', {
        id: 'rk-honest',
        title: 'This is the live ten-seat machine',
        body: 'A 10,000-seat 1 KAS board cannot fit in one Kaspa P2SH. This hall is ten tickets of 10 KAS. Kaspa pays the winning key. Covex does not hold the coin.',
        tone: 'info',
      }),
      block('ImageBlock', {
        id: 'rk-drum',
        url: '/event-photos/raffle-king-drum.jpg',
        caption: 'The drum is a picture. The board below is the script.',
        rounded: 'yes',
      }),
      block('ProcessFlow', {
        id: 'rk-flow',
        title: 'How this hall pays',
        steps: [
          { label: 'Seed', detail: '2 KAS locks the empty ten-seat board to this P2SH.' },
          { label: 'Buy', detail: 'Each ticket adds 10 KAS and writes one owner plus a secret hash onto the next seat.' },
          { label: 'Fill', detail: 'The draw waits until every seat is sold.' },
          { label: 'Draw', detail: 'Creator secret plus every ticket secret, in sale order, names one seat. 98 KAS goes to that key. 2 KAS fee. Seed returns.' },
          { label: 'Refund', detail: 'After the committed DAA score, each sold ticket returns 10 KAS and the seed returns.' },
        ],
      }),
      block('GlowCard', {
        id: 'rk-glow',
        columns: '3',
        accentColor: '#E8AF34',
        cards: [
          { icon: 'Ticket', headline: 'Your seat', description: 'Connect Covex Wallet and buy from the board on this page. Your ticket secret is hashed onto the next open seat.' },
          { icon: 'Trophy', headline: 'The winning key', description: 'When all ten seats are sold, the opened secrets name one seat. That key receives 98 KAS from the script.' },
          { icon: 'ShieldCheck', headline: 'Kaspa holds the coin', description: 'Covex hosts the page. The seed, tickets, draw, and refund are spends of this P2SH. Keys stay in your wallet.' },
        ],
      }),
      block('BentoGrid', {
        id: 'rk-bento',
        aTitle: 'The lock',
        aBody: 'Ten tickets of 10 KAS. Seed 2 KAS. Winner 98 KAS. Fee 2 KAS. Refund after the DAA written into this redeem.',
        bTitle: 'The page',
        bBody: 'This Studio page is the hall. The ticket board under it is the live machine.',
        cTitle: 'The spend',
        cBody: 'Buy, draw, and refund are the buttons on this page. Your wallet still has to approve.',
        dTitle: 'The wait',
        dBody: 'If the board never fills, wait for the refund DAA. Then every sold ticket and the seed can return.',
      }),
      block('ImageBlock', {
        id: 'rk-ticket',
        url: '/event-photos/raffle-king-ticket.jpg',
        caption: 'A ticket is 10 KAS and a secret you keep until draw time.',
        rounded: 'yes',
      }),
      block('NumberedList', {
        id: 'rk-steps',
        items: 'Connect Covex Wallet on this page.\nBuy a 10 KAS ticket from the board. Save the ticket secret.\nShare the public kit, never the secrets.\nWhen all ten seats sell, open every ticket secret in sale order with the creator secret.\nIf the board never fills, wait for the refund DAA.',
      }),
      block('Leaderboard', {
        id: 'rk-board',
        title: 'On-chain seats',
        rankBy: 'amount',
        maxRows: '10',
        emptyText: 'No tickets on chain yet. The first 10 KAS buy writes seat 01.',
        accentColor: '#E8AF34',
      }),
      block('MetricGrid', {
        id: 'rk-metrics',
        aLabel: 'Locked now',
        aValue: '{{total_locked}}',
        bLabel: 'Status',
        bValue: '{{status}}',
        cLabel: 'Network',
        cValue: '{{network}}',
        dLabel: 'Actions',
        dValue: '{{tx_count}}',
      }),
      block('ProgressBar', {
        id: 'rk-fill',
        label: 'Board fill toward 102 KAS (2 seed + 100 tickets)',
        value: '{{amount_kaspa}}',
        max: '102',
      }),
      block('DefinitionList', {
        id: 'rk-defs',
        items: 'Ticket | 10 KAS, hashed onto the next open seat.\nWinner | 98 KAS to the named seat key.\nFee | 2 KAS to the fee key written in this redeem.\nSeed | 2 KAS returns to the creator at draw or refund.\nRefund | After the committed DAA, each sold ticket returns 10 KAS.\nKit refund DAA | ' + String(kit.refundAfter),
      }),
      block('FeatureList', {
        id: 'rk-features',
        items: 'Script-enforced | Buy, draw, and refund are checked by this redeem, not by Covex.\nReusable hall | A new seed can open another ten-seat board from the same page kit.\nLive figures | Locked amount, status, and DAA update on this page.\nWallet approval | Nothing moves until Covex Wallet signs.',
      }),
      block('StakeCTA', {
        id: 'rk-cta',
        label: 'Open the ticket board',
        helper: 'Scroll to the hall on this page. Buy, draw, and refund are there. Your wallet still has to approve.',
        action: 'interact',
        outcome: 'yes',
        amount: '',
        variant: 'gold',
      }),
      block('CTABanner', {
        id: 'rk-banner',
        headline: 'Take a seat.',
        description: 'Ten tickets. 10 KAS each. The script pays 98 KAS to the winning key. Connect Covex Wallet and use the board on this page.',
        buttonLabel: 'Open interact',
        buttonAction: 'interact',
        backgroundGradient: 'gold',
      }),
      block('ImageBlock', {
        id: 'rk-stage',
        url: '/event-photos/raffle-king-stage.jpg',
        caption: 'The stage photo. The covenant is the P2SH address on this page.',
        rounded: 'yes',
      }),
      block('DaaGuide', {
        id: 'rk-daa',
        title: 'Refund DAA on this lock',
        caption: 'Kaspa does not read a clock. The refund path waits for the DAA written into this redeem. About ten blocks per second.',
      }),
      block('AddressCard', { id: 'rk-addr' }),
      block('ReleaseCondition', {
        id: 'rk-release',
        title: 'What this script pays',
        showEvidence: 'yes',
      }),
      block('EnforcementBadge', {
        id: 'rk-enf',
        note: 'Kaspa runs the redeem. Covex never holds the key.',
      }),
      block('Spotlight', {
        id: 'rk-spot',
        quote: 'The hall is a website. The board is a script. The coin stays in the P2SH until buy, draw, or refund.',
        by: 'Raffle King',
      }),
      block('OpcodeActionBar', {
        id: 'rk-ops',
        heading: 'What this lock can do',
        emptyText: 'Lock, buy, draw, and refund are the buttons on the hall below. Opcode chips are not extra pay buttons.',
      }),
      block('Footer', {
        id: 'rk-foot',
        text: 'Raffle King · ten-seat ticket board on Kaspa',
        showNetwork: 'yes',
      }),
    ],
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
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { ok: res.ok, status: res.status, json, text: text.slice(0, 800) };
}

function requiredFeeSompi(plan) {
  const inputs = (plan.inputs || []).map(() => ({ sigScriptLen: P2PK_SIGSCRIPT_BYTES, sigOps: 1n }));
  const outputs = (plan.outputs || []).map((o) => {
    const hex = String(o.script_public_key_hex || '').replace(/^0x/, '');
    const scriptLen = Math.max(0, hex.length / 2 - 2);
    return BigInt(scriptLen || 35);
  });
  const payloadLen = BigInt(String(plan.payload_hex || '').length / 2);
  return minStandardFeeSompi(computeMassForShape(inputs, outputs, payloadLen));
}

async function main() {
  const wallet = JSON.parse(readFileSync(WALLET_PATH, 'utf8'));
  const address = wallet.addresses.mainnet;
  const xonly = String(wallet.keys.xonly_public_key_hex).toLowerCase();
  const priv = hexToBytes(wallet.keys.private_key_hex);
  if (priv.length !== 32) throw new Error('wallet key is not 32 bytes');

  const health = await api('/health');
  if (!health.ok) throw new Error(`health ${health.status}`);
  const liveSha = health.json.git_commit_full;
  console.log('health', health.json.git_commit, health.json.network);

  const status = await api('/status');
  const tipDaa = Number(status.json?.node_sync?.mainnet?.tip_daa || 0);
  if (!(tipDaa > 0)) throw new Error('no live DAA tip');
  console.log('tip_daa', tipDaa);

  const enc = encodeURIComponent(address);
  const bal = await api(`/address/${enc}/balance`);
  const balanceSompi = BigInt(bal.json?.balance || 0);
  console.log('agent_balance_kas', Number(balanceSompi) / 1e8);
  if (balanceSompi < STAKE_SOMPI + SPARE_SOMPI + 1_000_000n) {
    throw new Error('agent spare floor would not hold after a 2 KAS seed');
  }

  const creator = hexToBytes(xonly);
  const secret = randomBytes(32);
  const commitment = blake2b256(secret);
  const refundAfter = BigInt(tipDaa) + REFUND_DAA_OFFSET;
  const terms = termsFrom(creator, creator, commitment, refundAfter, SEED_SOMPI);
  const board = emptyBoard();
  const redeem = redeemRaffle(board, terms);
  const redeemHex = bytesToHex(redeem);
  const p2sh = p2shAddress(redeem);
  const kit = publicKit(terms, board);
  if (redeem.length > 10000) throw new Error('redeem too large for silverscript deploy');
  console.log('redeem_bytes', redeem.length);
  console.log('p2sh', p2sh);
  console.log('refund_after', String(refundAfter));

  writeFileSync(SECRET_PATH, `${bytesToHex(secret)}\n`, { mode: 0o600 });
  chmodSync(SECRET_PATH, 0o600);
  writeFileSync(KIT_PATH, `${JSON.stringify({ kit, address: p2sh, refundAfter: String(refundAfter), seedSompi: String(SEED_SOMPI), redeemBytes: redeem.length }, null, 2)}\n`, { mode: 0o600 });
  chmodSync(KIT_PATH, 0o600);

  const redeemSpec = { kind: 'silverscript', redeem_script_hex: redeemHex };
  const prep = await api('/covenant/p2sh/prepare-deploy', {
    method: 'POST',
    body: JSON.stringify({
      network: 'mainnet',
      deployer_addr: address,
      stake_kas: STAKE_KAS,
      redeem: redeemSpec,
    }),
  });
  if (!prep.ok || !prep.json?.success) {
    throw new Error(`prepare-deploy ${prep.status}: ${prep.json?.error || prep.text}`);
  }
  const plan = prep.json.deploy_plan;
  if (!plan) throw new Error('prepare-deploy returned no deploy_plan');
  if (String(plan.redeem_hex).toLowerCase() !== redeemHex) {
    throw new Error('prepare-deploy redeem does not match the locally compiled raffle');
  }
  if (prep.json.p2sh_address !== p2sh) {
    throw new Error(`prepare p2sh ${prep.json.p2sh_address} != local ${p2sh}`);
  }
  const quotedFee = BigInt(plan.fee_sompi);
  const needFee = requiredFeeSompi(plan);
  console.log('session', prep.json.session_id);
  console.log('quoted_fee_sompi', String(quotedFee));
  console.log('required_fee_sompi', String(needFee));
  console.log('payload_bytes', String(plan.payload_hex).length / 2);
  console.log('inputs', (plan.inputs || []).length);
  if (quotedFee < needFee) {
    writeFileSync(RESULT_PATH, JSON.stringify({
      ok: false,
      reason: 'fee_underpriced',
      quotedFee: String(quotedFee),
      requiredFee: String(needFee),
      payloadBytes: String(plan.payload_hex).length / 2,
      redeemBytes: redeem.length,
      p2sh,
      liveSha,
    }, null, 2));
    console.log('FEE_SHORT');
    process.exit(2);
  }

  const verifyOpts = {
    signerXonly: xonly,
    intendedRedeemHex: redeemHex,
    deployerAddress: address,
    stakeSompi: STAKE_SOMPI,
  };
  const sighashes = deployPlanSighashes(plan, verifyOpts);
  const advertised = Array.isArray(prep.json.inputs) ? prep.json.inputs : [];
  advertised.forEach((entry, position) => {
    const i = Number(entry.index !== undefined ? entry.index : position);
    if (String(entry.sighash || '').toLowerCase() !== sighashes[i]) {
      throw new Error(`advertised sighash mismatch at ${i}`);
    }
  });
  const signatures = buildDeploySignatures(
    sighashes.map((sighash, index) => ({ index, sighash })),
    (sh) => schnorr.sign(sh, priv),
  );
  for (const sig of signatures) {
    if (!schnorr.verify(sig.signature_hex, sighashes[sig.index], xonly)) {
      throw new Error(`signature ${sig.index} failed local verify`);
    }
  }

  const sub = await api('/covenant/p2sh/submit-deploy', {
    method: 'POST',
    body: JSON.stringify({
      session_id: prep.json.session_id,
      signatures,
    }),
  });
  if (!sub.ok || !sub.json?.success) {
    writeFileSync(RESULT_PATH, JSON.stringify({
      ok: false,
      reason: 'submit_failed',
      status: sub.status,
      error: sub.json?.error || sub.text,
      quotedFee: String(quotedFee),
      requiredFee: String(needFee),
      p2sh,
    }, null, 2));
    throw new Error(`submit-deploy ${sub.status}: ${sub.json?.error || sub.text}`);
  }
  const txid = sub.json.deploy_tx_id;
  console.log('deploy_tx_id', txid);
  console.log('locked_kas', sub.json.locked_kas);
  console.log('redeem_kind', sub.json.redeem_kind);

  let indexed = null;
  for (let i = 0; i < 12; i += 1) {
    const row = await api(`/covenants/${txid}`);
    const cov = row.json?.covenant || row.json;
    if (row.ok && cov && (cov.creator_addr || cov.tx_id)) {
      indexed = cov;
      if (cov.creator_addr) break;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  const creatorAddr = indexed?.creator_addr || indexed?.covenant?.creator_addr || '';
  console.log('creator_addr_set', !!creatorAddr);
  if (!creatorAddr) throw new Error('indexed covenant has empty creator_addr; Studio publish would be refused');
  if (creatorAddr !== address) throw new Error('creator_addr is not the deployer');

  const puck_data = buildPuck(kit);
  const payload = {
    name: 'Raffle King',
    description: 'Ten tickets of 10 KAS. The script pays 98 KAS to the winning key and 2 KAS of fee. The 2 KAS seed returns to the creator. A refund after the DAA score pays every sold ticket back.',
    fee_percent: 2,
    pot_return_percent: 98,
    reusable: true,
    allow_topups: false,
    custom_ui_code: null,
    theme: {
      backgroundPreset: 'gold-prestige',
      accentColor: '#E8AF34',
      raffle_kit: kit,
      default_stake: 2,
    },
    puck_data,
    disclosure: {
      purpose: 'Ten tickets of 10 KAS. The script pays 98 KAS to the winning key and 2 KAS of fee. The 2 KAS seed returns to the creator.',
      who_is_behind: 'Published from the Covex Studio deployer wallet. Covex hosts the page. Covex does not hold the coin or keep the creator secret.',
      visitor_action: 'Connect Covex Wallet. Buy a 10 KAS ticket from the board on this page, or wait for the refund DAA if the board never fills.',
      script_disclosure: 'This kit compiles the ten-seat ticket redeem. Buy, draw, and refund are the buttons on this page.',
      fees: 'The script pays 2 KAS to the fee key when a winner is drawn. A refund after DAA returns every sold ticket at 10 KAS and returns the 2 KAS seed. Network fees come from a separate wallet coin.',
      dispute: 'The script names the winner from the creator secret and every ticket secret. Kaspa does not pick a random seat. If secrets are missing, wait for the refund DAA.',
    },
    surface: 'puck',
    resolution_mode: null,
    custom_oracle_key: null,
    game_type: null,
  };
  const digest = await terminalConfigDigest(payload);
  const challenge = await api(`/terminal-config-challenge/${txid}?digest=${digest}&revision=0`);
  if (!challenge.ok) throw new Error(`challenge ${challenge.status}: ${challenge.json?.error || challenge.text}`);
  const nonce = challenge.json.nonce;
  const expectedMessage = `covex-config-v2:${txid}:0:${digest}:${nonce}`;
  const message = challenge.json.message || expectedMessage;
  if (!nonce || message !== expectedMessage) throw new Error('invalid ownership challenge');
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
  if (!published.ok || !(published.json?.success || published.json?.ok)) {
    throw new Error(`terminal-config ${published.status}: ${published.json?.error || published.text}`);
  }
  console.log('studio_revision', published.json.revision);

  const detail = await api(`/covenants/${txid}`);
  const cov = detail.json?.covenant || detail.json;
  const list = await api('/covenants?network=mainnet&limit=30');
  const rows = list.json?.covenants || list.json?.items || [];
  const hit = Array.isArray(rows) ? rows.find((r) => String(r.tx_id || '').startsWith(txid)) : null;

  const result = {
    ok: true,
    liveSha,
    txid,
    p2sh,
    redeemBytes: redeem.length,
    redeemKind: sub.json.redeem_kind,
    lockedKas: sub.json.locked_kas,
    creatorAddr: creatorAddr ? 'set' : '',
    customUiSource: cov?.custom_ui_source,
    hasCustomUi: cov?.has_custom_ui,
    listHasCustomUi: hit?.has_custom_ui,
    studioRevision: published.json.revision,
    refundAfter: String(refundAfter),
    page: `https://covex.studio/covenant/${txid}`,
  };
  writeFileSync(RESULT_PATH, `${JSON.stringify(result, null, 2)}\n`);
  console.log('RESULT', JSON.stringify(result));
}

main().catch((err) => {
  console.error('FAIL', err.message || String(err));
  process.exit(1);
});
