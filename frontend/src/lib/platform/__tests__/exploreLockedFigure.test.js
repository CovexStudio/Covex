import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { looksUnread } from '../useCreatorEvents.js';
import { readEventHoldings } from '../eventCoins.js';
import { ownAddressCoins, extraAddressSompi, extraAddressCount, addressTargets } from '../eventAddressCoins.js';
import { payloadStates, descendantInstances } from '../descendantCoins.js';
import { redeemFor, p2shSpkHex, bytesToHex } from '../codec.js';
import { listingCount } from '../../eventDiscovery.js';

const h = (c) => c.repeat(64);
const root = h('a');
const spentRoot = { txid: h('1'), index: 0, unspent: false, covenant_id: root, contract: 'Isles', value: 100000000 };

describe('Explore read of an event whose followed coins are all spent', () => {
  const children = { checked_at: 200, complete: true, count: 2, sompi: '200000000', coins: [
    { txid: h('2'), index: 0, address: 'kaspa:x', value: 100000000 },
    { txid: h('2'), index: 1, address: 'kaspa:y', value: 100000000 },
  ] };
  it('is a real answer when live child coins hold KAS, so the card shows their sum', () => {
    const got = { project: 'p', instances: [spentRoot], children };
    expect(looksUnread(got)).toBe(false);
    const holdings = readEventHoldings(got, 200000, { id: 'p', record: { roots: [{ covenant_id: root }] } });
    expect(holdings.complete).toBe(true);
    expect(holdings.value).toBe(200000000n);
  });
  it('still looks unread when nothing is unspent and no child coin holds KAS', () => {
    expect(looksUnread({ instances: [spentRoot], children: { ...children, count: 0, coins: [], sompi: '0' } })).toBe(true);
    expect(looksUnread({ instances: [spentRoot], children: { ...children, complete: false } })).toBe(true);
    expect(looksUnread({ instances: [spentRoot] })).toBe(true);
  });
});

describe('coins at a contract address belong to one event only', () => {
  const shared = 'kaspa:shared';
  const mk = (id, cid, vault) => ({ id, record: { contracts: [{ name: 'Price' }, { name: 'Vault' }, { name: 'Stub', companion_of: 'Price' }], roots: [{ contract: 'Price', covenant_id: cid }] },
    compiled: { Price: { address: shared }, Vault: { address: vault }, Stub: { address: 'kaspa:stub' } } });
  const newer = mk('newer', h('b'), 'kaspa:vault-newer');
  const older = mk('older', h('c'), 'kaspa:vault-older');
  const projects = [newer, older];
  const olderCoin = { txid: h('3'), index: 0, amount: '300000000', covenant_id: h('c') };
  const vaultCoin = { txid: h('4'), index: 0, amount: '50000000', covenant_id: null };

  it('never counts the older event coin at the shared address for the newer event', () => {
    const at = { Price: [olderCoin], Vault: [] };
    const own = ownAddressCoins(newer, at, [], projects);
    expect(own).toEqual({ Price: [], Vault: [] });
    expect(extraAddressSompi(own, [])).toBe(0n);
  });
  it('counts the older event coin for the older event, once', () => {
    const own = ownAddressCoins(older, { Price: [olderCoin], Vault: [] }, [{ covenant_id: h('c') }], projects);
    expect(own.Price).toHaveLength(1);
    expect(extraAddressSompi(own, [{ txid: h('3'), index: 0 }])).toBe(0n);
  });
  it('counts a fee vault coin with no covenant id at the event own vault address', () => {
    const followed = [{ txid: h('5'), index: 1, covenant_id: h('b') }];
    const own = ownAddressCoins(newer, { Price: [olderCoin], Vault: [vaultCoin] }, followed, projects);
    expect(extraAddressSompi(own, followed)).toBe(50000000n);
    expect(extraAddressCount(own, followed)).toBe(1);
  });
  it('does not guess a coin with no covenant id at an address two events share', () => {
    const twin = { ...older, compiled: { ...older.compiled, Vault: { address: 'kaspa:vault-newer' } } };
    const own = ownAddressCoins(newer, { Price: [], Vault: [vaultCoin] }, [], [newer, twin]);
    expect(own.Vault).toEqual([]);
  });
  it('skips companion contracts and waits for every read', () => {
    expect(addressTargets(newer).map(([n]) => n)).toEqual(['Price', 'Vault']);
    expect(ownAddressCoins(newer, { Price: null, Vault: [] }, [], projects)).toBeNull();
    expect(ownAddressCoins(newer, { Price: [], Vault: [] }, [], null)).toBeNull();
  });
});

describe('live descendant coins reach registry.instances(contract)', () => {
  // Synthetic compiled contract: prefix 51, suffix 68, 3 byte state.
  const compiled = { Isles: { code_prefix_hex: '51', code_suffix_hex: '68', state_len: 3 }, Vault: { code_prefix_hex: '52', code_suffix_hex: '68', state_len: 1 } };
  const project = { id: 'p', record: { contracts: [{ name: 'Isles' }, { name: 'Vault', companion_of: 'Isles' }] }, compiled };
  const spk = (name, st) => p2shSpkHex(redeemFor(compiled[name], st));
  const txid = h('7');
  const versioned = '43565831' + '01' + '02' + '0000' + '0300' + '000001' + '0100' + '0300' + '010001';
  const full = { project: 'p', instances: [spentRoot], children: { complete: true, count: 2, sompi: '2', coins: [
    { txid, index: 0, address: 'kaspa:x', value: 1 }, { txid, index: 1, address: 'kaspa:y', value: 1 },
  ] } };
  const tx = { payload: versioned, outputs: [
    { script: spk('Isles', '000001'), covenant_id: root }, { script: spk('Isles', '010001'), covenant_id: root },
  ] };
  it('reads the versioned CVX1 payload', () => {
    expect(payloadStates(versioned)).toEqual([{ output: 0, contract: null, stateHex: '000001' }, { output: 1, contract: null, stateHex: '010001' }]);
  });
  it('returns the child coins as unspent instances of their contract with state and redeem', async () => {
    const rows = await descendantInstances(full, project, 'Isles', async () => tx);
    expect(rows.map((r) => [r.contract, r.index, r.unspent, r.state_hex, r.covenant_id])).toEqual([
      ['Isles', 0, true, '000001', root], ['Isles', 1, true, '010001', root],
    ]);
    expect(rows[0].redeem_hex).toBe(bytesToHex(redeemFor(compiled.Isles, '000001')));
    expect(await descendantInstances(full, project, 'Vault', async () => tx)).toEqual([]);
  });
  it('never labels a coin whose script does not match the rebuilt redeem', async () => {
    const bad = { ...tx, outputs: [{ script: spk('Isles', '020002'), covenant_id: root }, tx.outputs[1]] };
    const rows = await descendantInstances(full, project, 'Isles', async () => bad);
    expect(rows.map((r) => r.index)).toEqual([1]);
  });
  it('reads the standard CVX1 payload with a contract index too', async () => {
    const std = '43565831' + '01' + '0000' + '0000' + '0300' + '000001';
    const rows = await descendantInstances(full, project, 'Isles', async () => ({ ...tx, payload: std }));
    expect(rows.map((r) => r.state_hex)).toEqual(['000001']);
  });
});

describe('Explore count', () => {
  it('counts live events and follows the search', () => {
    expect(listingCount(19, 19, false)).toBe('19 live events');
    expect(listingCount(19, 4, true)).toBe('4 of 19 live events');
  });
});

describe('Explore cards', () => {
  it('never render the replaced or spent note paragraph', () => {
    const src = readFileSync(new URL('../../../sites/CreatorEventCard.jsx', import.meta.url), 'utf8');
    expect(src).not.toMatch(/data-event-list-note/);
    expect(src).not.toMatch(/row\.listNote \?/);
  });
});
