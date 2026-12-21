import { describe, expect, it } from 'vitest';
import {
  buildSiteTerminalContext,
  covenantBriefing,
  offeredActCommands,
  runSiteCommand,
} from '../siteTerminal.js';
import { covenantProfile } from '../covenantProfile.js';
import { expectedP2shScriptHex } from '../redeemer/covenantRedeemer.js';
import { lockHashFromScript } from '../lockHash.js';
import {
  redeemLeaf,
  redeemHtlc,
  redeemDeadman,
  redeemChannel,
  redeemTimedecay,
  redeemMultisig,
  redeemBinaryOracleSelect,
} from '../composer/redeem.js';

const KEY = '11'.repeat(32);
const KEY2 = '33'.repeat(32);
const HASH = '22'.repeat(32);
const HASH2 = '44'.repeat(32);

const toHex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
const hexToBytes = (h) => {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/** Shape GET /api/covenants/:id serves after a Covex Build fund. */
function newLock(kind, redeemBytes, extra = {}) {
  const redeem = typeof redeemBytes === 'string' ? redeemBytes : toHex(redeemBytes);
  const bytes = typeof redeemBytes === 'string' ? hexToBytes(redeemBytes) : redeemBytes;
  return {
    tx_id: 'ab'.repeat(32),
    network: 'mainnet',
    p2sh_address: 'kaspa:qqfittednewlock000000000000000000000000000000000000',
    redeem_script_hex: redeem,
    script_hex: expectedP2shScriptHex(bytes),
    redeem_kind: kind,
    covenant_type: `p2sh-${String(kind).split(':')[0]}`,
    creator_addr: 'kaspa:qzdeployer00000000000000000000000000000000000000000',
    current_balance_kas: 1,
    funding_state: 'funded',
    interactive: true,
    spendable: true,
    enforcement_reality: 'on-chain',
    block_daa_score: 501818410,
    classification_source: 'deploy-record',
    ...extra,
  };
}

function probe(cov) {
  const ctx = buildSiteTerminalContext({
    covenant: cov,
    lockedKas: cov.current_balance_kas,
    lockedVerified: true,
  });
  return {
    ctx,
    profile: covenantProfile(cov),
    brief: covenantBriefing(ctx),
    acts: offeredActCommands(ctx).map((row) => row.usage),
  };
}

function labels(brief) {
  return new Set((brief.parts || []).map((row) => row.label));
}

describe('Site Terminal gauntlet: every open product lock after a new fund', () => {
  it('singlesig: owner key, spend, honest fee', () => {
    const { profile, brief, acts, ctx } = probe(newLock(
      'singlesig',
      redeemLeaf('singlesig', { pubkey: KEY }),
    ));
    expect(profile.kind).toBe('singlesig');
    expect(profile.commitmentVerified).toBe(true);
    expect(brief.kindTitle).toBe('Single-key lock');
    expect(labels(brief).has('Owner key')).toBe(true);
    expect(acts).toContain('spend');
    expect(runSiteCommand('spend', ctx).type).toBe('receipt');
    expect(brief.fee[0].value).toMatch(/does not bake a protocol fee/);
    expect(runSiteCommand('join', ctx).type).toBe('refuse');
  });

  it('hashlock: secret hash plus owner key, reveal', () => {
    const { profile, brief, acts, ctx } = probe(newLock(
      'hashlock',
      redeemLeaf('hashlock', { hash32: HASH, pubkey: KEY }),
    ));
    expect(profile.kind).toBe('hashlock');
    expect(labels(brief).has('Secret hash')).toBe(true);
    expect(labels(brief).has('Owner key')).toBe(true);
    expect(acts).toContain('reveal');
    expect(runSiteCommand('reveal', ctx).receipt.needsSecret).toBe(true);
  });

  it('timelock: lock DAA and owner key, claim', () => {
    const { profile, brief, acts } = probe(newLock(
      'timelock',
      redeemLeaf('timelock', { lock_daa: 501900000, pubkey: KEY }),
    ));
    expect(profile.kind).toBe('timelock');
    expect(profile.params.lockDaa).toBe(501900000);
    expect(labels(brief).has('Lock DAA')).toBe(true);
    expect(labels(brief).has('Owner key')).toBe(true);
    expect(acts).toContain('claim');
  });

  it('relative timelock: block count and owner key', () => {
    const { profile, brief, acts } = probe(newLock(
      'relative_timelock',
      redeemLeaf('rcsv', { min_sequence: 100, pubkey: KEY }),
      { redeem_kind: 'rcsv:100' },
    ));
    expect(profile.kind).toBe('relative_timelock');
    expect(labels(brief).has('Relative blocks')).toBe(true);
    expect(labels(brief).has('Owner key')).toBe(true);
    expect(acts).toContain('claim');
  });

  it('HTLC: receiver secret path and sender timeout', () => {
    const { profile, brief, acts, ctx } = probe(newLock(
      'htlc',
      redeemHtlc({ hash32: HASH, receiver: KEY2, lock_daa: 502000000, sender: KEY }),
    ));
    expect(profile.kind).toBe('htlc');
    expect(labels(brief).has('Secret hash')).toBe(true);
    expect(labels(brief).has('Receiver key')).toBe(true);
    expect(labels(brief).has('Sender key')).toBe(true);
    expect(labels(brief).has('Lock DAA')).toBe(true);
    expect(acts).toEqual(expect.arrayContaining(['claim', 'refund']));
    expect(runSiteCommand('claim', ctx).type).toBe('receipt');
    expect(runSiteCommand('refund', ctx).type).toBe('receipt');
  });

  it('deadman: owner now and heir after DAA', () => {
    const { profile, brief, acts, ctx } = probe(newLock(
      'deadman',
      redeemDeadman({ owner: KEY, heir: KEY2, lock_daa: 502000000 }),
    ));
    expect(profile.kind).toBe('deadman');
    expect(brief.kindTitle).toBe('Dead-man switch');
    expect(labels(brief).has('Owner key')).toBe(true);
    expect(labels(brief).has('Heir key')).toBe(true);
    expect(labels(brief).has('Lock DAA')).toBe(true);
    expect(acts).toEqual(expect.arrayContaining(['owner', 'heir', 'arm']));
    expect(runSiteCommand('owner', ctx).type).toBe('receipt');
    expect(runSiteCommand('heir', ctx).type).toBe('receipt');
    expect(runSiteCommand('arm', ctx).type).toBe('receipt');
    expect(runSiteCommand('arm', ctx).receipt.pageAction).toBe('switch_arm');
  });

  it('channel: both keys now, party 1 after DAA', () => {
    const { profile, brief, acts, ctx } = probe(newLock(
      'channel',
      redeemChannel({ p1: KEY, p2: KEY2, lock_daa: 502000000 }),
    ));
    expect(profile.kind).toBe('channel');
    expect(brief.kindTitle).toBe('Two-key channel');
    expect(labels(brief).has('Party 1')).toBe(true);
    expect(labels(brief).has('Party 2')).toBe(true);
    expect(labels(brief).has('Lock DAA')).toBe(true);
    expect(acts).toEqual(expect.arrayContaining(['close', 'refund']));
    expect(runSiteCommand('close', ctx).type).toBe('receipt');
  });

  it('time decay: now and after quorums', () => {
    const { profile, brief, acts } = probe(newLock(
      'timedecay',
      redeemTimedecay({ pubkeys: [KEY, KEY2], reqNow: 2, reqAfter: 1, lock_daa: 502000000 }),
    ));
    expect(profile.kind).toBe('timedecay');
    expect(labels(brief).has('Lock DAA')).toBe(true);
    expect(labels(brief).has('Members')).toBe(true);
    expect(acts).toEqual(expect.arrayContaining(['now', 'after']));
  });

  it('conditional outcome: YES, NO, refund', () => {
    const { profile, brief, acts, ctx } = probe(newLock(
      'binary_oracle_select:120',
      redeemBinaryOracleSelect({
        hA: HASH,
        winnerA: KEY,
        hB: HASH2,
        winnerB: KEY2,
        minSequence: 120,
        refund: KEY,
      }),
    ));
    expect(profile.kind).toBe('conditional_outcome');
    expect(labels(brief).has('YES hash')).toBe(true);
    expect(labels(brief).has('NO hash')).toBe(true);
    expect(labels(brief).has('Relative age')).toBe(true);
    expect(acts).toEqual(expect.arrayContaining(['open yes', 'open no', 'refund']));
    expect(runSiteCommand('open yes', ctx).type).toBe('receipt');
  });

  it('multisig: collect signatures', () => {
    const { profile, brief, acts } = probe(newLock(
      'multisig',
      redeemMultisig([KEY, KEY2], 2),
    ));
    expect(profile.kind).toBe('multisig');
    expect(acts).toContain('cosign');
    expect(brief.kindTitle).toBe('Multisig');
  });

  it('a new lock still lists fee, parts, address, txid, and deployed DAA', () => {
    const { brief, ctx } = probe(newLock(
      'singlesig',
      redeemLeaf('singlesig', { pubkey: KEY }),
      { script_hash: 'ff'.repeat(20) },
    ));
    expect(brief.deployedDaa).toBe(501818410);
    expect(brief.address).toMatch(/^kaspa:/);
    expect(brief.txid).toHaveLength(64);
    expect(runSiteCommand('fee', ctx).type).toBe('lines');
    expect(runSiteCommand('parts', ctx).lines.some((row) => row.label === 'Owner key')).toBe(true);
    expect(runSiteCommand('parts', ctx).lines.some((row) => row.label === 'Deployed DAA')).toBe(true);
    expect(runSiteCommand('verify', ctx).lines[0].value).toMatch(/hashes to this P2SH/);
    expect(runSiteCommand('dump', ctx).lines.some((row) => row.label === 'Owner key')).toBe(true);
    expect(runSiteCommand('witness', ctx).lines[0].value).toMatch(/signature/i);
    const shownHash = runSiteCommand('hash', ctx).copy;
    expect(shownHash).toHaveLength(64);
    expect(shownHash).toBe(lockHashFromScript(ctx.covenant.script_hex));
    expect(shownHash).not.toBe('ff'.repeat(20));
    expect(runSiteCommand('outpoint', ctx).copy).toMatch(/:0$/);
    expect(runSiteCommand('coverage', ctx).type).toBe('lines');
    expect(runSiteCommand('explorer', ctx).lines[0].value).toContain('https://kaspa.stream/transactions/');
    const noted = probe(newLock(
      'singlesig',
      redeemLeaf('singlesig', { pubkey: KEY }),
      { description: 'Family vault note.' },
    ));
    expect(runSiteCommand('notes', noted.ctx).lines[0].value).toBe('Family vault note.');
    expect(runSiteCommand('activity', noted.ctx).lines[0].value).toMatch(/No indexed activity/);
  });

  it('wait reports remaining blocks when the tip is known', () => {
    const cov = newLock('timelock', redeemLeaf('timelock', { lock_daa: 502000000, pubkey: KEY }));
    const ctx = buildSiteTerminalContext({
      covenant: cov,
      lockedKas: 1,
      lockedVerified: true,
      tipDaa: 501900000,
    });
    const wait = runSiteCommand('wait', ctx);
    expect(wait.lines.some((row) => row.label === 'Blocks remaining' && row.value === '100000')).toBe(true);
  });

  it('indexed-only new page cannot spend', () => {
    const ctx = buildSiteTerminalContext({
      covenant: { name: 'Imported', network: 'mainnet', interactive: false },
      indexedOnly: true,
    });
    const spend = runSiteCommand('spend', ctx);
    expect(spend.type === 'refuse' || spend.type === 'unknown').toBe(true);
    expect(covenantBriefing(ctx).kindTitle).toBeTruthy();
  });
});
