#!/usr/bin/env node
/**
 * Republish The Year Gate Studio page. Does not spend KAS.
 * CSV on the live coin stays 315360000 (~1 year). allow_topups stays true.
 */
import { homePath } from './operator-paths.mjs';
import { readFileSync } from 'node:fs';
import { hexToBytes } from '../src/lib/redeemer/covenantRedeemer.js';
import { signPersonalMessage } from '../src/wallet/core/signMessage.js';

const API = 'https://covex.studio/api';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const WALLET_PATH = homePath('.kaspa-wallets/agent-mainnet.json');
const TX = 'f0e1daba64cd7101eb68beb12d685db164bd4f5b897b50fda71e56433631553f';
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
  return { type, props: { id: `yg2-${props.id || type}`, ...props } };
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
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function yearGatePuck() {
  return {
    root: {
      props: {
        title: 'The Year Gate',
        pageLogo: '',
        accentColor: '#49EACB',
        backgroundPreset: 'storm',
        fontFamily: 'inter',
        contentWidth: 'wide',
        pageGutter: 'generous',
        blockRhythm: 'generous',
        cornerRadius: 'refined',
        surfaceStyle: 'solid',
        shadowDepth: 'soft',
        borderWeight: 'subtle',
        motion: 'gentle',
      },
    },
    content: [
      block('AnnouncementBar', {
        id: 'ann',
        text: '{{total_locked}} locked on Kaspa. Any wallet can add KAS. Refund waits about one year of coin age.',
        tone: 'kaspa',
      }),
      block('HeroImage', {
        id: 'hero',
        backgroundImageUrl: '/event-photos/kas-storm.jpg',
        overlayOpacity: '0.7',
        title: 'The Year Gate',
        subtitle: 'A public Kaspa covenant. Unlimited wallets add KAS to the same coin. Two doors, YES and NO. If both stay sealed, refund opens after 315360000 blocks of age, about one year.',
        ctaLabel: 'Add KAS',
        ctaAction: 'deposit',
        accentColor: '#49EACB',
        alignment: 'left',
      }),
      block('Marquee', {
        id: 'tick',
        badge: 'LIVE',
        items: [
          { text: '{{total_locked}} locked' },
          { text: 'Any wallet can add KAS' },
          { text: 'YES, NO, or refund' },
          { text: '315360000 blocks of age' },
          { text: '{{status}} on Kaspa' },
        ],
      }),
      block('TypeBlock', {
        id: 'display',
        text: 'One coin. One year.',
        role: 'display',
        align: 'left',
      }),
      block('TypeBlock', {
        id: 'lead',
        text: '{{total_locked}} sits in this script right now. Connect Covex Wallet on this page to add more. The matching YES or NO key takes the whole amount. Adding KAS does not create a share.',
        role: 'lead',
        align: 'left',
      }),
      block('ChipRow', {
        id: 'chips',
        items: 'Kaspa\n{{status}}\n{{total_locked}}\nOpen to every wallet\nRefund in about one year',
      }),
      block('StatBanner', {
        id: 'big',
        statValue: '{{total_locked}}',
        statLabel: 'Locked on this coin',
        description: 'Every deposit from Covex Wallet lands on the same P2SH. The script pays the full locked amount to the matching key.',
        icon: 'Lock',
        highlightColor: 'kaspa-green',
      }),
      block('MetricGrid', {
        id: 'metrics',
        aLabel: 'Locked', aValue: '{{total_locked}}',
        bLabel: 'Status', bValue: '{{status}}',
        cLabel: 'Tip DAA', cValue: '{{tip_daa}}',
        dLabel: 'Refund age', dValue: '315360000',
      }),
      block('SectionBand', {
        id: 'doors',
        eyebrow: 'Three paths',
        title: 'YES, NO, or refund',
        lead: 'Each button opens Covex Wallet on this click. YES and NO need the matching secret plus that named key. Refund needs the refund key after the coin has aged.',
        tone: 'kaspa',
      }),
      block('OutcomeBoard', {
        id: 'board',
        title: 'Open a path',
        yesLabel: 'Open YES',
        noLabel: 'Open NO',
        refundLabel: 'Refund after the wait',
      }),
      block('OpcodeActionBar', {
        id: 'ops',
        heading: 'What this lock can do',
        emptyText: 'YES, NO, and refund appear when this lock records those spends.',
      }),
      block('ButtonRow', {
        id: 'row',
        aLabel: 'Add KAS', aAction: 'deposit',
        bLabel: 'Open the paths', bAction: 'interact',
        cLabel: '', cAction: 'interact',
      }),
      block('StakeCTA', {
        id: 'add1',
        label: 'Add 1 KAS',
        helper: 'Opens Covex Wallet on this click. Your KAS joins the same coin. Anyone can do this. The script still pays the full locked amount to one matching key.',
        action: 'deposit',
        outcome: 'yes',
        amount: '1',
        variant: 'kaspa',
      }),
      block('StakeCTA', {
        id: 'add5',
        label: 'Add 5 KAS',
        helper: 'A larger add from the same click. The amount field in the wallet can still be changed before you sign.',
        action: 'deposit',
        outcome: 'yes',
        amount: '5',
        variant: 'glass',
      }),
      block('SplitHero', {
        id: 'split',
        title: 'Built for many wallets',
        subtitle: 'This address stays open. Send from Covex Wallet, from another Kaspa wallet, from as many people as want to fund it. There is no roster and no split. The first valid spend takes the whole coin.',
        imageUrl: '/event-photos/vault-door.jpg',
        imageSide: 'right',
        ctaLabel: 'Add KAS now',
        ctaAction: 'deposit',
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
      block('Timeline', {
        id: 'time',
        title: 'Where this lock sits',
        steps: [
          { label: 'Funded', detail: '5 KAS locked on Kaspa as a public seed. The script is live.', state: 'done' },
          { label: 'Open', detail: 'Any number of wallets can add KAS to this same coin from Covex Wallet.', state: 'active' },
          { label: 'Reveal or refund', detail: 'A named key plus a secret spends now. Refund waits 315360000 blocks of coin age, about one year.', state: 'upcoming' },
        ],
      }),
      block('BentoGrid', {
        id: 'bento',
        aTitle: 'Anyone can add',
        aBody: 'Unlimited wallets fund this same P2SH. The page is the front door. Kaspa holds the coin.',
        bTitle: 'One coin',
        bBody: 'There is no split. The matching path pays the full locked amount.',
        cTitle: 'You sign',
        cBody: 'Covex Wallet asks you to approve. Nothing moves until that signature lands.',
        dTitle: 'About one year',
        dBody: 'Refund needs 315360000 blocks of age, about ten blocks per second.',
      }),
      block('ImageGallery', {
        id: 'gallery',
        columns: '3',
        images: [
          { url: '/event-photos/lisbon-dusk.jpg', caption: 'A year of coin age' },
          { url: '/event-photos/kas-lagoon.jpg', caption: 'Public lock on Kaspa' },
          { url: '/event-photos/rain-tower.jpg', caption: 'The script holds the coin' },
        ],
      }),
      block('Spotlight', {
        id: 'spot',
        quote: 'The page is how people meet the lock. Kaspa is what pays.',
        by: 'The Year Gate',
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
            icon: 'Layers',
            headline: 'Many wallets',
            description: 'Every visitor can add KAS. There is no cap on how many people fund this coin.',
          },
          {
            icon: 'Clock',
            headline: 'Coin age, not a clock',
            description: 'Kaspa waits on 315360000 blocks of age. The calendar date below is a hint only.',
          },
        ],
      }),
      block('Callout', {
        id: 'honest',
        title: 'Who holds the secrets',
        body: 'The publisher holds both outcome secrets. Revealing one opens that door for the named key. Visitors who add KAS are funding this same coin, knowing that fact. Covex does not hold the secrets or the coin.',
        tone: 'caution',
      }),
      block('SectionBand', {
        id: 'wait',
        eyebrow: 'The wait',
        title: 'Refund after about one year',
        lead: 'Kaspa does not read a wall clock. Refund needs 315360000 blocks of age on this coin. The date below is a calendar hint, not consensus.',
        tone: 'gold',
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
            q: 'Can many people add KAS?',
            a: 'Yes. There is no visitor cap. Every add lands on the same P2SH. The matching YES or NO key takes the whole amount. It is not a ticket book and it is not a split.',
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
      block('DisclosurePanel', {
        id: 'disc',
        title: 'What the publisher disclosed',
        showUnanswered: 'yes',
      }),
      block('EnforcementBadge', {
        id: 'enf',
        note: 'Kaspa runs the redeem. Covex never holds the key. The publisher holds both outcome secrets.',
      }),
      block('ReleaseCondition', { id: 'rel', title: 'What releases these funds', showEvidence: 'yes' }),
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
        description: 'Covex Wallet opens on this click. Your KAS joins the same coin. Any number of people can do this.',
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
  const priv = hexToBytes(wallet.keys.private_key_hex);
  const got = await api(`/terminal-config/${TX}`);
  if (!got.ok) throw new Error(`load ${got.status}: ${got.text}`);
  const cfg = got.json.config || {};
  const revision = Number(got.json.revision || 1);
  const payload = {
    name: 'The Year Gate',
    description: 'A public Kaspa covenant anyone can fund from Covex Wallet. Unlimited wallets add KAS to one coin. Two doors, refund after about one year of coin age. The script pays the full locked amount.',
    fee_percent: 0,
    pot_return_percent: 100,
    reusable: true,
    allow_topups: true,
    custom_ui_code: null,
    theme: {
      backgroundPreset: 'storm',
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
    resolution_mode: cfg.resolution_mode ?? null,
    custom_oracle_key: cfg.custom_oracle_key ?? null,
    game_type: cfg.game_type ?? null,
  };

  const digest = await digestOf(payload);
  let lastErr = '';
  for (let i = 0; i < 8; i += 1) {
    const challenge = await api(`/terminal-config-challenge/${TX}?digest=${digest}&revision=${revision}`);
    if (!challenge.ok) {
      lastErr = `challenge ${challenge.status}: ${challenge.json?.error || challenge.text}`;
      await sleep(1200 + i * 400);
      continue;
    }
    const nonce = challenge.json.nonce;
    const message = `covex-config-v2:${TX}:${revision}:${digest}:${nonce}`;
    if (!nonce || (challenge.json.message && challenge.json.message !== message)) {
      lastErr = `bad challenge ${JSON.stringify(challenge.json)}`;
      await sleep(800);
      continue;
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
    if (published.ok && (published.json?.success || published.json?.ok)) {
      console.log(JSON.stringify({
        ok: true,
        name: 'The Year Gate',
        txid: TX,
        page: `https://covex.studio/covenant/${TX}`,
        from_revision: revision,
        revision: published.json.revision ?? revision + 1,
        digest,
        allow_topups: true,
        lock_daa: 315360000,
      }, null, 2));
      return;
    }
    lastErr = `terminal-config ${published.status}: ${published.json?.error || published.text}`;
    await sleep(1500);
  }
  throw new Error(lastErr || 'publish failed');
}

main().catch((err) => {
  console.error(String(err && err.stack ? err.stack : err));
  process.exit(1);
});
