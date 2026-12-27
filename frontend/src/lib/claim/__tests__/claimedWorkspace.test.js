// Build, Claim it, Open Studio: a claimed funded covenant is kept on this device for its claimer,
// and Studio opens /studio/w/<id> for that wallet from the claim Covex recorded or this tab's handoff.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import counter from './fixtures/compile-counter.json';
import { buildStateFromClaim } from '../claimToBuild.js';
import { saveHandoff } from '../publishHandoff.js';
import { readMine, listMine } from '../../platform/myCovenants.js';
import { fundedIdentity } from '../../../pages/studio-ide/fundedWorkspace.js';
import {
  mineFromClaim, mineFromClaimedHandoff, rememberClaimedInBuild, hydrateClaimedWorkspace, isClaimer,
} from '../claimedWorkspace.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(HERE, rel), 'utf8');
function mem() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; }

const SRC = 'pragma silverscript ^0.1.0;\ncontract Counter(int init_count) { int count = init_count; entry bump(int step) { validateOutputState(0, State { count: count + step }); } }';
const SCRIPT_HASH = counter.p2sh_script_hex.slice(4, 68);
const CID = 'abcd1ad8b61c9d0ebcd896ce78293d4eb7c9bcbe894a2e70dda8baf816f92071';
const TX = '38f6a33d9108c1bb5deece229c97323ec4e991c393928655f038fa2f7d69bf69';
const CLAIMER = 'kaspa:qre5hxvcfskg5k3yukvz0n35frcz0m5fj74529cl9fc8sf4hz532cgxa5ue2q';
const OTHER = 'kaspa:qsomeoneelse000000000000000000000000000000000000000000000000';

// GET /claims/:key for Rally Fund, as Covex returns it.
const claimBody = (over = {}, top = {}) => ({
  ok: true, key: SCRIPT_HASH, covenant_id: CID, latest_script_hex: counter.script_hex,
  coins: [{ tx_id: TX, index: 0, value_sompi: 100000000 }],
  claim: {
    script_hash: SCRIPT_HASH, address: 'kaspa:pzmx3nw8pdhkphac28zsgxxcv4jdlypjd8rwuy8npm7td4qj2j4rqpdnnmzl6',
    redeem_hex: counter.script_hex, proof: 'key', source: SRC, constructor_args: [{ kind: 'int', value: 0, data: 0 }],
    source_compile: { contract: 'RallyHub' }, covenant_id: CID, genesis_tx_id: null,
    latest_coin: { tx_id: TX, index: 0 }, coin_at_claim: { tx_id: TX, index: 0, value_sompi: 100000000 },
    claimer_address: CLAIMER, ...over,
  },
  ...top,
});

describe('Build saves a claimed covenant for Studio', () => {
  it('BuildClaim keeps the claimed covenant with saveMine and names its claimer in the handoff', () => {
    const src = read('../../../components/BuildClaim.jsx');
    expect(src).toContain("import { rememberClaimedInBuild } from '../lib/claim/claimedWorkspace.js';");
    const onClaimed = src.slice(src.indexOf('const onClaimed'), src.indexOf('const h = state.handoff'));
    expect(onClaimed).toContain('saveHandoff(handoff)');
    expect(onClaimed).toContain('claimer_address: claimer');
    expect(onClaimed.indexOf('rememberClaimedInBuild(')).toBeGreaterThan(onClaimed.indexOf('saveHandoff(handoff)'));
    expect(onClaimed.indexOf('rememberClaimedInBuild(')).toBeLessThan(onClaimed.indexOf('onLoad?.('));
  });

  it('rememberClaimedInBuild stores an editable, owned, claimed workspace under the covenant id', () => {
    const mine = mem();
    const entry = rememberClaimedInBuild(claimBody(), null, mine);
    expect(entry).toMatchObject({ covenant_id: CID, txid: TX, index: 0, owner: CLAIMER, claimed: true, contract: 'RallyHub', source: SRC, sompi: '100000000' });
    expect(entry.artifact.script_hex).toBe(counter.script_hex);
    const saved = readMine(CID, mine);
    expect(saved).toMatchObject({ owner: CLAIMER, claimed: true, txid: TX });
    expect(fundedIdentity(saved)).toBe(CID);
    expect(listMine(mine)).toHaveLength(1);
  });

  it('does not save a claim with no claimer, no coin, or no source', () => {
    for (const body of [claimBody({ claimer_address: '' }), claimBody({ latest_coin: null, coin_at_claim: null }, { coins: [] }), claimBody({ source: null })]) {
      const mine = mem();
      expect(rememberClaimedInBuild(body, null, mine)).toBeNull();
      expect(listMine(mine)).toHaveLength(0);
    }
  });
});

describe('Studio hydrates a claimed covenant only for its claimer', () => {
  it('opens from the claim Covex recorded when the connected wallet is the claimer', async () => {
    const mine = mem();
    const got = await hydrateClaimedWorkspace(CID, CLAIMER, { fetchClaim: async () => claimBody(), mine, handoff: mem() });
    expect(got).toMatchObject({ covenant_id: CID, txid: TX, owner: CLAIMER, claimed: true, source: SRC });
    expect(readMine(CID, mine)?.owner).toBe(CLAIMER);
  });

  it('refuses another wallet, no wallet, and a claim without a claimer', async () => {
    for (const me of [OTHER, '', null]) {
      const mine = mem();
      expect(await hydrateClaimedWorkspace(CID, me, { fetchClaim: async () => claimBody(), mine, handoff: mem() })).toBeNull();
      expect(listMine(mine)).toHaveLength(0);
    }
    const mine = mem();
    expect(await hydrateClaimedWorkspace(CID, CLAIMER, { fetchClaim: async () => claimBody({ claimer_address: '' }), mine, handoff: mem() })).toBeNull();
    expect(mineFromClaim(claimBody(), { me: OTHER, cid: CID })).toBeNull();
    expect(isClaimer(CLAIMER, CLAIMER)).toBe(true);
  });

  it('refuses a claim that is not this covenant, has no coin, or is not found', async () => {
    const mine = mem();
    expect(await hydrateClaimedWorkspace('ee'.repeat(32), CLAIMER, { fetchClaim: async () => claimBody(), mine, handoff: mem() })).toBeNull();
    expect(await hydrateClaimedWorkspace(CID, CLAIMER, { fetchClaim: async () => claimBody({ latest_coin: null, coin_at_claim: null }, { coins: [] }), mine, handoff: mem() })).toBeNull();
    expect(await hydrateClaimedWorkspace(CID, CLAIMER, { fetchClaim: async () => ({ ok: false, notFound: true }), mine, handoff: mem() })).toBeNull();
    expect(listMine(mine)).toHaveLength(0);
  });

  it("opens from this tab's claimed handoff for its claimer when Covex has no claim, and refuses another wallet", async () => {
    const got = buildStateFromClaim(claimBody());
    const handoff = mem();
    saveHandoff({ ...got.handoff, claimer_address: CLAIMER }, handoff);
    const mine = mem();
    const entry = await hydrateClaimedWorkspace(CID, CLAIMER, { fetchClaim: async () => ({ ok: false, notFound: true }), mine, handoff });
    expect(entry).toMatchObject({ covenant_id: CID, txid: TX, owner: CLAIMER, claimed: true });
    const other = mem();
    expect(await hydrateClaimedWorkspace(CID, OTHER, { fetchClaim: async () => ({ ok: false, notFound: true }), mine: other, handoff })).toBeNull();
    expect(listMine(other)).toHaveLength(0);
    // A handoff that does not name its claimer never opens Studio by itself.
    expect(mineFromClaimedHandoff(got.handoff, { me: CLAIMER, cid: CID })).toBeNull();
  });

  it('lets the recorded claim win over a stale handoff naming another claimer', async () => {
    const got = buildStateFromClaim(claimBody());
    const handoff = mem();
    saveHandoff({ ...got.handoff, claimer_address: OTHER }, handoff);
    const mine = mem();
    expect(await hydrateClaimedWorkspace(CID, OTHER, { fetchClaim: async () => claimBody(), mine, handoff })).toBeNull();
    expect((await hydrateClaimedWorkspace(CID, CLAIMER, { fetchClaim: async () => claimBody(), mine, handoff }))?.owner).toBe(CLAIMER);
  });

  it('uses the handoff for its claimer only when the claim lookup fails', async () => {
    const got = buildStateFromClaim(claimBody());
    const handoff = mem();
    saveHandoff({ ...got.handoff, claimer_address: CLAIMER }, handoff);
    const mine = mem();
    const entry = await hydrateClaimedWorkspace(CID, CLAIMER, { fetchClaim: async () => { throw new Error('offline'); }, mine, handoff });
    expect(entry?.owner).toBe(CLAIMER);
  });

  it('leaves a workspace already saved in this browser alone', async () => {
    const mine = mem();
    rememberClaimedInBuild(claimBody(), null, mine);
    let calls = 0;
    expect(await hydrateClaimedWorkspace(CID, CLAIMER, { fetchClaim: async () => { calls += 1; return claimBody(); }, mine, handoff: mem() })).toBeNull();
    expect(calls).toBe(0);
  });

  it('StudioIDE asks for the claimed workspace before looking among published events', () => {
    const src = read('../../../pages/studio-ide/StudioIDE.jsx');
    expect(src).toContain("import { hydrateClaimedWorkspace } from '../../lib/claim/claimedWorkspace.js';");
    const effect = src.slice(src.indexOf("if (liveLookup !== 'pending') return undefined;"));
    const at = effect.indexOf('hydrateClaimedWorkspace(cid, me, { fetchClaim: getClaim })');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(effect.indexOf('listProjects('));
    expect(effect).toContain("if (claimed) { setEntry(claimed); setLiveLookup('done'); return; }");
  });
});

describe('the coin a claim hands to Build', () => {
  const sibling = { tx_id: TX, index: 0, value_sompi: 100000000 };
  const actual = { tx_id: TX, index: 7, value_sompi: '9007199254740993' };
  const live = (coins, extra = {}) => claimBody({ latest_coin: { tx_id: TX, index: 7 } },
    { live_status: 'node', node_error: null, coins, ...extra });
  it('carries the newest exact outpoint and its own amount regardless of address order', () => {
    for (const coins of [[sibling, actual], [actual, sibling]]) {
      expect(mineFromClaim(live(coins), { me: CLAIMER, cid: CID }))
        .toMatchObject({ txid: TX, index: 7, sompi: '9007199254740993' });
    }
  });
  it('never creates a workspace alias from an unrelated deposit at the same address', () => {
    const otherTx = 'ef'.repeat(32);
    expect(mineFromClaim(live([actual, { ...sibling, tx_id: otherTx }]), { me: CLAIMER, cid: otherTx })).toBeNull();
  });
  it('stops on a missing, repeated, inconsistent or uncertain output', () => {
    for (const body of [live([]), live([sibling]), live([actual, actual]),
      live([actual], { live_status: 'unavailable' }), live([actual], { node_error: 'offline' }),
      live([actual], { covenant_id: '55'.repeat(32) }), live([actual], { latest_script_hex: '51' }),
      live([actual], { latest_script_hash: '55'.repeat(32) }), live([actual], { latest_address: 'kaspa:other' }),
      live([actual], { balance_sompi: '9007199254740994' }),
      live([{ ...actual, index: undefined }]), live([{ ...actual, outpoint_index: 0 }]),
      live([{ ...actual, value_sompi: Number.MAX_SAFE_INTEGER + 2 }]),
      live([{ ...actual, value_sompi: '18446744073709551616' }]),
      live([{ ...actual, value_sompi: '1.0' }]), live([{ ...actual, value_sompi: '0' }])]) {
      expect(mineFromClaim(body, { me: CLAIMER, cid: CID })).toBeNull();
      expect(buildStateFromClaim(body).ok).toBe(false);
    }
  });
  it('refuses to default absent, fractional or overflowing saved indices to an output', () => {
    const h = buildStateFromClaim(claimBody()).handoff;
    for (const index of [null, undefined, -1, 0.5, '0', 4294967296]) {
      expect(mineFromClaimedHandoff({ ...h, claimer_address: CLAIMER, coin: { ...h.coin, index } },
        { me: CLAIMER, cid: CID })).toBeNull();
    }
  });
});
