import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import BuildStepsRail from '../../components/BuildStepsRail.jsx';

// The iter-02 fold contract for the covenant page: the artifact header that leads
// EVERY covenant view must carry, in one panel, the covenant name, the
// enforcement-reality badge, the locked amount (mono tabular), the status, the
// indexed action count, the covenant address, the unlock-condition summary and
// the latest activity row - and the builder stepper chrome must never be visible
// on the visitor-facing /covenant/:id route.
//
// CovenantFactsHeader is exported as a pure component (covenant in, facts out),
// so the fold contract renders without the page's fetch effects.
//
// WalletContext transitively pulls bare kaspa-wasm (unresolvable under vitest's
// node env); mock it exactly like CovenantInteractive.test.jsx does.
vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({
    address: '',
    balance: null,
    sendPayment: vi.fn(),
    buildUri: vi.fn(),
    signMessage: vi.fn(),
    connecting: false,
  }),
  getCurrentNetwork: () => 'mainnet',
  NETWORK_LABELS: { mainnet: 'Mainnet', 'testnet-10': 'Testnet 10', 'testnet-12': 'Testnet 12' },
}));

const { CovenantFactsHeader, unlockConditionSummary, BUILDER_RAIL_HIDE_CSS } =
  await import('../CovenantInteractive.jsx');

const SRC = readFileSync(new URL('../CovenantInteractive.jsx', import.meta.url), 'utf8');

// Amounts below 1,000 on purpose: toLocaleString grouping is locale-dependent,
// and a groupless figure asserts the same bytes on every runner.
const cov = {
  tx_id: 'f00dfeedcafe1234',
  name: 'Team Treasury Vesting',
  covenant_type: 'timelock:daa',
  category: 'Vesting',
  network: 'mainnet',
  verified_tier: 'PRO',
  enforcement_reality: 'on-chain',
  redeem_kind: 'timelock:123456',
  address: 'kaspa:qqartifactheaderaddressfixture000000000000000000000000',
  block_daa_score: 987,
  timestamp: 1750000000,
  amount_kaspa: 750,
};

const actions = [
  { action: 'deployed', detail: 'funding tx accepted', amount_kaspa: 750, timestamp: 1750000000 },
  { action: 'tier_verified', detail: 'PRO tier payment confirmed', amount_kaspa: 0, timestamp: 1750086400 },
];

function renderHeader(props = {}) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={['/covenant/f00dfeedcafe1234']}>
      <CovenantFactsHeader
        covenant={cov}
        actions={actions}
        status="Active"
        lockedKas={750}
        covenantId="f00dfeedcafe1234"
        onShare={() => {}}
        onRecover={() => {}}
        {...props}
      />
    </MemoryRouter>
  );
}

describe('CovenantFactsHeader - the above-the-fold fact contract', () => {
  it('renders every required fact in one panel: name, badge, locked amount, status, action count, address, unlock condition, latest activity', () => {
    const html = renderHeader();
    // GreenWord wraps the last word, so the title is not one contiguous string.
    expect(html).toContain('Team Treasury');
    expect(html).toContain('>Vesting</span>');
    expect(html).toMatch(/ON-CHAIN/i);                          // enforcement-reality badge
    expect(html).toContain('Locked now');                       // locked amount, verified
    expect(html).toContain('750');
    expect(html).toContain('KAS');
    expect(html).toContain('Active');                           // status
    expect(html).toContain('Indexed actions');                  // action count fact
    expect(html).toContain('>2<');
    expect(html).toContain(cov.address);                        // covenant address
    expect(html).toContain('absolute timelock');                // unlock condition summary
    expect(html).toContain('Latest activity');                  // latest activity row
    expect(html).toContain('Tier verified');                    // the newest indexed action
    expect(html).toContain('Covenant address');
    expect(html).not.toContain('record-holding-address');
  });

  it('puts a continuation lock beside the address that holds it', () => {
    const hop = 'kaspa:qqhopaddressfixture0000000000000000000000000000';
    const html = renderHeader({ holdingAddress: hop, lockedKas: 6 });
    const holdingAt = html.indexOf('record-holding-address');
    const indexedAt = html.indexOf('record-first-output');
    expect(html).toContain('Lock address');
    expect(html).toContain('Indexed address');
    expect(holdingAt).toBeGreaterThan(-1);
    expect(indexedAt).toBeGreaterThan(holdingAt);
    expect(html.slice(holdingAt, indexedAt)).toContain(hop);
    expect(html.slice(holdingAt, indexedAt)).not.toContain(cov.address);
    expect(html.slice(indexedAt)).toContain(cov.address);
  });

  it('points the public lock token at that continuation address', () => {
    expect(SRC).toContain("p2sh_address: holdingAddress || covenant.p2sh_address || covenant.address || ''");
  });

  it('does not call the indexed script verified against a continuation lock', () => {
    expect(SRC).toContain('releaseProfileForHolding(covenant, holdingAddress)');
    const profileSrc = readFileSync(new URL('../../lib/covenantProfile.js', import.meta.url), 'utf8');
    expect(profileSrc).toContain('The coin at the lock address is a continuation. The script on the indexed record does not open that coin.');
    expect(profileSrc).toContain("confidence: profile.confidence === 'verified' ? 'script' : profile.confidence");
  });

  it('keeps the strong on-chain sentence only when the indexed lock opens the coin', () => {
    expect(SRC).toContain('indexedLockOpensHolding(covenant, holdingAddress)');
    expect(SRC).toContain('Kaspa still enforces the lock that holds the coin. This indexed record is not that lock.');
    expect(SRC).toContain('The coin at the lock address is a continuation. The script on the indexed record does not open that coin.');
    expect(SRC).toContain('Kaspa consensus enforces this covenant, the strongest guarantee.');
    expect(SRC).not.toContain('KIP-10 is not on');
    expect(SRC).toContain('This script does not enforce the individual payout amounts.');
    expect(SRC).not.toContain('Output binding stays off.');
  });

  it('puts the first fact within one small margin of the identity row (no decorative band)', () => {
    const html = renderHeader();
    // mt-5 is 20px, far inside the 120px ceiling the fold contract allows between
    // the header row and the first fact. A decorative band would have to land here.
    expect(html).toMatch(/class="[^"]*\bmt-5 grid/);
    expect(html).not.toContain('covex-aurora');
    expect(html).not.toContain('radial-gradient');
  });

  it('sets mono tabular numerals on the amount and count', () => {
    const html = renderHeader();
    expect(html).toContain('tabular-nums');
    expect(html).toContain('font-mono');
  });

  it('runs no infinite glow loop (no animate-ping, no bare animate-pulse)', () => {
    const html = renderHeader();
    expect(html).not.toContain('animate-ping');
    expect(html).not.toContain('animate-pulse');
  });

  it('labels an unverified balance as the deploy-time value, never as locked', () => {
    const html = renderHeader({ status: 'Unverified', lockedKas: null });
    expect(html).toContain('Value at deploy');
    expect(html).toContain('balance not verified');
    expect(html).not.toContain('Locked now');
  });

  it('states the honest empty state when no actions are indexed', () => {
    const html = renderHeader({ actions: [] });
    expect(html).toContain('No on-chain actions indexed yet.');
    expect(html).toContain('>0<'); // the action count is a true zero, not blank
  });

  it('never prints a raw indexer identifier in the fact card', () => {
    // The defect this pins, verbatim from the canonical shots: the header row
    // read "LATEST ACTIVITY  game_update  Studio page published by the creator".
    // `game_update` is a free-form value from the events table (see
    // backend/src/main.rs, covenant_actions_handler), so historical rows written
    // by removed modules are reachable today and the card has to be safe against
    // ALL of them, not just the one that shipped.
    const legacy = [
      { action: 'game_update', detail: 'Studio page published by the creator', amount_kaspa: 0, timestamp: 1750172800 },
    ];
    const html = renderHeader({ actions: legacy });
    expect(html).toContain('Latest activity');           // non-vacuity: the row rendered
    expect(html).toContain('Covenant record updated');   // it got a human label
    expect(html).not.toContain('game_update');

    // And the property, over an identifier nobody has a label for at all. The
    // fact card is everything from the panel open to the latest-activity row, so
    // scan the whole rendered header for a lowercase_underscore token. The
    // fixture's own strings are checked first, so a match can only come from the
    // action value.
    const unknown = [{ action: 'some_retired_module_event', detail: 'indexed', amount_kaspa: 0, timestamp: 1750172800 }];
    const html2 = renderHeader({ actions: unknown });
    expect(html2).toContain('Indexed activity');
    expect(html2).not.toContain('some_retired_module_event');
    expect(html2).not.toMatch(/>[^<>]*\b[a-z0-9]+_[a-z0-9]+\b[^<>]*</);
  });

  it('picks the latest activity by timestamp, not by array position', () => {
    // /covenants/:id/actions carries no ordering contract, so a newest-first
    // payload must not make the OLDEST row read as "Latest activity".
    const html = renderHeader({ actions: actions.slice().reverse() });
    expect(html).toContain('Tier verified');
    expect(html).not.toContain('Deployed on-chain');
  });

  it('links a list-valued receiving_addresses by its first entry, never a joined array', () => {
    const html = renderHeader({
      covenant: { ...cov, address: '', receiving_addresses: ['kaspa:qqfirstpayout', 'kaspa:qqsecondpayout'] },
    });
    expect(html).toContain('kaspa:qqfirstpayout');
    expect(html).not.toContain('kaspa:qqfirstpayout,');
  });
});

describe('unlockConditionSummary - derived only from the record', () => {
  it('summarizes the consensus-enforced kinds', () => {
    expect(unlockConditionSummary({ redeem_kind: 'hashlock' })).toMatch(/preimage/);
    expect(unlockConditionSummary({ redeem_kind: 'timelock:99' })).toMatch(/absolute timelock/);
    expect(unlockConditionSummary({ redeem_kind: 'rcsv:10' })).toMatch(/relative timelock/);
    expect(unlockConditionSummary({ redeem_kind: 'multisig:3' })).toMatch(/co-signatures/);
  });

  it('describes signature-based provider kinds from the exact redeem condition', () => {
    for (const k of ['oracle_escrow', 'oracle_enforced:abcd']) {
      const s = unlockConditionSummary({ redeem_kind: k });
      expect(s).toMatch(/configured signature condition/);
      expect(s).toMatch(/recovery-only/);
      expect(s).toMatch(/bound key and timeout/);
    }
  });

  it('describes binary outcome selection as a committed-secret reveal, not a co-signature', () => {
    const s = unlockConditionSummary({ redeem_kind: 'binary_oracle_select' });
    expect(s).toMatch(/preimage matching one of the committed outcome hashes/);
    expect(s).toMatch(/refund key spends after the delay/);
    expect(s).not.toMatch(/recovery-only/);
    expect(s).not.toMatch(/co-signature|configured signature/);
    expect(unlockConditionSummary({ redeem_kind: 'deadman:10' })).toMatch(/heir key spends after the time lock/);
    expect(unlockConditionSummary({ redeem_kind: 'relative_timelock:30' })).toMatch(/relative timelock/);
    expect(unlockConditionSummary({ redeem_kind: 'parimutuel_bid:40' })).toMatch(/does not settle a roster/);
    expect(unlockConditionSummary({ redeem_kind: 'timedecay:3:2:1:100' })).toMatch(/higher signature count/);
    expect(unlockConditionSummary({ redeem_kind: 'timedecay:3:2:1:100' })).not.toMatch(/does not spend that lock yet/);
  });

  it('is honest about opaque commitments and metadata-only covenants', () => {
    expect(unlockConditionSummary({ script_hex: 'aa20abcd' })).toMatch(/not yet disclosed/);
    expect(unlockConditionSummary({ enforcement_reality: 'decorative' })).toMatch(/Metadata only/);
  });

  it('lets metadata-only win over a redeem_kind, so nothing reads as enforced', () => {
    // A decorative record can still carry a kind; printing the kind's sentence
    // would imply the chain enforces terms it does not enforce.
    const s = unlockConditionSummary({ enforcement_reality: 'decorative', redeem_kind: 'singlesig' });
    expect(s).toMatch(/Metadata only/);
    expect(s).not.toMatch(/satisfies the redeem script/);
  });
});

describe('visitor-facing covenant chrome', () => {
  // The rail's route table (lib/build-steps.js) belongs to the build flow, so the
  // visitor page cannot unmount it. It suppresses it instead, and this pair of
  // assertions keeps that suppression honest: the selector is rebuilt from the
  // attributes the rail ACTUALLY renders on this route, so renaming the rail's
  // aria-label (or dropping the role) turns this red instead of silently
  // restoring builder chrome to the public page.
  const railHtml = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/covenant/f00dfeedcafe1234']}>
      <BuildStepsRail />
    </MemoryRouter>
  );

  it('suppresses the exact element the builder rail renders on this route', () => {
    expect(railHtml.length).toBeGreaterThan(0); // non-vacuity: the rail does mount here
    const role = railHtml.match(/role="([^"]+)"/)?.[1];
    const label = railHtml.match(/aria-label="([^"]+)"/)?.[1];
    expect(role).toBe('navigation');
    expect(label).toBeTruthy();
    expect(BUILDER_RAIL_HIDE_CSS).toContain(`[role="${role}"][aria-label="${label}"]`);
    expect(BUILDER_RAIL_HIDE_CSS).toMatch(/display:\s*none/);
  });

  it('ships that rule on every state of the visitor route', () => {
    // Three render sites: loading skeleton, covenant-not-found, and the artifact page.
    const sites = SRC.match(/<style>\{BUILDER_RAIL_HIDE_CSS\}<\/style>/g) || [];
    expect(sites.length).toBe(3);
    // No `precedence` prop anywhere near it: that is what would make React hoist
    // the rule into <head>, where it would outlive the page and blank the rail
    // inside the builder flow too.
    expect(SRC).not.toMatch(/<style[^>]*precedence/);
  });

  it('the covenant page carries no rounded-3xl container (the 24px size is retired)', () => {
    // The radius scale is 4 / 12 / 16 / full (owner decision 2026-09-06). The fact header
    // used to be the one allowed 24px corner on the page; it now sits at rounded-2xl with
    // every other card, and nothing on the page may bring the retired size back.
    const classHits = SRC.match(/className="[^"]*rounded-3xl/g) || [];
    expect(classHits.length).toBe(0);
    expect(SRC).toMatch(/className="[^"]*glass-panel detail-hero-enhanced rounded-2xl /);
  });

  it('keeps the unlock sentence on a short phone without changing the desktop stack', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const start = css.indexOf('@media (max-width: 639px) and (max-height: 720px)');
    expect(start).toBeGreaterThan(-1);
    const slice = css.slice(start, start + 3200);
    expect(slice).toContain('.covenant-page');
    expect(slice).toContain('.covenant-facts');
    expect(slice).toContain('.covenant-facts-grid');
    expect(slice).toContain('.covenant-fact');
    expect(SRC).toContain('covenant-page max-w-7xl');
    expect(SRC).toContain('pt-8 sm:pt-10');
    expect(SRC).toContain('covenant-facts glass-panel detail-hero-enhanced rounded-2xl p-5 sm:p-6');
    expect(SRC).toContain('covenant-fact p-3.5 sm:p-4');
    expect(SRC).toContain("The holder's signature satisfies the redeem script.");
  });

  it('tells a visitor the public page is designed in Studio', () => {
    expect(SRC).toContain('The creator can design a public page for this covenant in Studio.');
    expect(SRC).not.toContain('directly below');
    expect(SRC).not.toContain('Covex Page Studio');
  });

  it('closes a new lock when the page already shows a spend card', () => {
    expect(SRC).toContain('const redeemPath = !!(');
    expect(SRC).toContain(') : redeemPath && !ownLockKind(covenant.redeem_kind) && !(hasCustomSurface && isLocallySignableRedeem(covenant.redeem_kind)) && (() => {');
    expect(SRC).toContain('data-new-lock="closed"');
    expect(SRC).toContain('New lock stays closed');
    expect(SRC).toContain('This page does not lock more KAS into this covenant. Use the action above for the KAS already locked here.');
    const closedAt = SRC.indexOf('data-new-lock="closed"');
    const formAt = SRC.indexOf('Amount to Lock (KAS)');
    expect(closedAt).toBeGreaterThan(-1);
    expect(formAt).toBeGreaterThan(closedAt);
  });

  it('shows each activity detail and its time without clipping the detail', () => {
    const start = SRC.indexOf('>Activity</p>');
    const end = SRC.indexOf('BADGE_TEXT[\'on-chain\']', start);
    const block = SRC.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(block).toContain('break-all');
    expect(block).not.toContain('truncate');
    expect(block).not.toContain('hidden sm:inline');
  });

  it('replaces the sticky interact button when a spend card already closes a new lock', () => {
    const start = SRC.indexOf('primaryNote={indexedOnly');
    const end = SRC.indexOf('/>', start);
    const block = SRC.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(block).toContain('redeemPath');
    expect(block).toContain('New lock stays closed. This page does not lock more KAS into this covenant.');
    expect(SRC).toContain('const railSpend = !covenant?.spent_tx_id && !emptyCoin && lockTools.length === 1 ? lockTools[0] : null');
    expect(SRC).toContain('openSpend(railSpend)');
    expect(SRC).toContain('railSpend ? railSpend.label');
    expect(SRC).toContain('data-new-lock="closed"');
  });

  it('shows the creator portfolio address whole', () => {
    const marker = SRC.indexOf('Creator portfolio:');
    const start = SRC.lastIndexOf('<Link', marker);
    const end = SRC.indexOf('Publisher not recorded', marker);
    const block = SRC.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(block).toContain('recordedDeployerAddr(covenant)');
    expect(block).not.toContain('slice(0, 22)');
    expect(block).toContain('break-all');
  });

  it('does not label a decoded lock as a limited protocol description', () => {
    expect(SRC).not.toContain('Protocol Description (Limited)');
    expect(SRC).not.toContain('Limited information available. Only tx_id, script_hash, and amount are disclosed.');
    expect(SRC).toContain('On-chain record');
  });

  it('names the creator address without a fee claim and shows the script hash whole', () => {
    expect(SRC).not.toContain('fee cut / sustain');
    expect(SRC).toContain('>Creator address</div>');
    const start = SRC.indexOf("['Script Hash'");
    const end = SRC.indexOf('Classification provenance', start);
    const block = SRC.slice(start, end);
    expect(block).toContain("recordLockHash(covenant) || 'on-chain'");
    expect(block).not.toContain('covenant.script_hash');
    expect(block).not.toContain('slice(0, 20)');
    expect(block).toContain('break-all');
    expect(block).not.toContain('truncate');
  });
});

it('distinguishes missing indexed activity from a complete empty history', () => {
  for (const [historyState,text] of [['loading','Checking activity'],['unavailable','Activity unavailable']]) {
    const html = renderHeader({ actions:[],historyState });
    expect(html).toContain(text);
    expect(html).not.toContain('No on-chain actions indexed yet.');
    expect(html).not.toContain('>0<');
  }
  const clipped = renderHeader({ historyState:'partial' });
  expect(clipped).toContain('latest 200 indexed events');
  expect(clipped).toContain('>2+<');
});
