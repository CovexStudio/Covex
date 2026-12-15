// deployLocks: the four-way agreement, and the refusals that protect real money.
//
// The membership rule in deployLocks.js is only worth writing down if something enforces it, so
// the first block below re-derives it from the OTHER lists rather than restating it. A lock added
// to the picker without a local rebuilder, without mainnet permission, or (the dangerous one)
// without a spend path, goes red here instead of in front of somebody who has typed an amount.
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  DEPLOY_LOCKS, DEFAULT_LOCK_ID, lockById, buildDeploySpec, generateSecretHex, generatedSecretValues,
  deployLockIdFromQuery, offeredLocksAreLocallyRebuildable, outcomeFundClosed, outputBindingClosed, preparedKindClosed, rosterFundClosed,
} from '../deployLocks';
import { LOCALLY_REBUILDABLE_DEPLOY_KINDS, intendedDeployRedeemHex } from '../redeemer/intendedDeployRedeem';
import { MAINNET_CAPABLE_KINDS } from '../multiparty/deployGating';
import { PRODUCT_DEPLOY_KINDS } from '../productDeployAvailability.js';

const OWNER = '71fb164d5bdfe0fb947a969d6a81abae083a456751fe797e4156a3cca02017aa';

describe('every offered lock is one Kaspa can enforce, this browser can rebuild, and a spend can open', () => {
  it('offers only kinds the browser can rebuild locally', () => {
    // Without a local rebuilder the deploy verifier refuses AFTER the user configured the lock.
    expect(offeredLocksAreLocallyRebuildable()).toBe(true);
    DEPLOY_LOCKS.forEach((l) => expect(LOCALLY_REBUILDABLE_DEPLOY_KINDS).toContain(l.id));
  });

  it('offers only kinds the mainnet deploy gate allows', () => {
    DEPLOY_LOCKS.forEach((l) => expect(MAINNET_CAPABLE_KINDS).toContain(l.id));
  });

  it('offers every kind with a complete product funding and recovery path', () => {
    expect([...DEPLOY_LOCKS.map((l) => l.id)].sort()).toEqual([...PRODUCT_DEPLOY_KINDS].sort());
  });

  it('keeps output-bound locks on the list and closes only the fund sentence', () => {
    expect(outputBindingClosed('winner_bound')).toBe('');
    expect(outputBindingClosed('escrow_bound')).toBe('');
    expect(outputBindingClosed('keep')).toBe('');
    expect(outputBindingClosed('singlesig')).toBe('');
    expect(preparedKindClosed('whitelist')).toBe('Pay list stays closed on mainnet until this lock is prepared and output binding is enabled.');
    expect(preparedKindClosed('keep')).toBe('Refreshing lock stays closed on mainnet until this lock is prepared and output binding is enabled.');
    expect(preparedKindClosed('winner_bound')).toBe('');
    expect(preparedKindClosed('singlesig')).toBe('');
    expect(rosterFundClosed('parimutuel_bid')).toBe('This kind is recovery-only. New locks, joins and settlement broadcasts are disabled. Locked holders keep the CSV refund path.');
    expect(rosterFundClosed('keep')).toBe('');
    expect(rosterFundClosed('whitelist')).toBe('');
    expect(rosterFundClosed('singlesig')).toBe('');
    // t14u: Conditional outcome is closed on Build (docs-drafts/NO_CREATOR_SABOTAGE.md).
    expect(outcomeFundClosed('binary_oracle_select')).toMatch(/stays closed/);
    expect(outcomeFundClosed('binary_oracle_select')).not.toMatch(/\b(bet|wager|odds|pot|jackpot|players|casino|predict(?:s|ed|ing|ion|ions)?)\b/i);
    expect(outcomeFundClosed('singlesig')).toBe('');
    expect(outcomeFundClosed('parimutuel_bid')).toBe('');
    expect(outcomeFundClosed('hashlock')).toBe('');
    expect(buildDeploySpec('parimutuel_bid', {
      hash_a_hex: '11'.repeat(32),
      hash_b_hex: '22'.repeat(32),
      side: 0,
      lock_daa: 864000,
      roster: `yes ${'aa'.repeat(32)} 50000000\nno ${'bb'.repeat(32)} 50000000`,
    }, {})).toMatchObject({ kind: 'parimutuel_bid' });
    expect(DEPLOY_LOCKS.map((l) => l.id)).toEqual(expect.arrayContaining(['winner_bound', 'escrow_bound', 'keep']));
    expect(buildDeploySpec('winner_bound', { winner_pubkey_hex: '' }, {})).toMatchObject({ kind: 'winner_bound' });
  });

  it('reads a deploy link kind and refuses a kind this page cannot fund', () => {
    expect(deployLockIdFromQuery('timelock')).toBe('timelock');
    expect(deployLockIdFromQuery('rcsv')).toBe('relative_timelock');
    expect(deployLockIdFromQuery('timelock:100')).toBe('timelock');
    expect(deployLockIdFromQuery('timedecay')).toBe('timedecay');
    expect(lockById('timedecay').summary).toContain('2 of 2 named keys can spend now.');
    expect(lockById('timedecay').condition).toContain('1 of 2 after the DAA score.');
    expect(deployLockIdFromQuery('conditional_pool')).toBe('');
    // R4-G4: retired kinds open no preset.
    expect(deployLockIdFromQuery('binary_oracle_select')).toBe('');
    expect(deployLockIdFromQuery('deadman')).toBe('');
    expect(deployLockIdFromQuery('deadman:100')).toBe('');
    expect(deployLockIdFromQuery('<script>')).toBe('');
    expect(deployLockIdFromQuery('')).toBe('');
  });

  it('defaults to the lock that needs no parameters', () => {
    const d = lockById(DEFAULT_LOCK_ID);
    expect(d).toBeTruthy();
    expect(d.params).toHaveLength(0);
  });

  it('produces a spec every lock can actually compile to script bytes', () => {
    // The real proof that the picker and the redeem builder speak the same language: each spec
    // goes straight into intendedDeployRedeemHex and must come out as a script.
    const values = {
      singlesig: {},
      timelock: { lock_daa: 900_000_000 },
      relative_timelock: { lock_daa: 1000 },
      hashlock: { preimage_hex: 'ab'.repeat(32) },
      htlc: { preimage_hex: 'ab'.repeat(32), receiver_pubkey_hex: 'cc'.repeat(32), lock_daa: 900_000_000 },
      channel: { p2_pubkey_hex: 'cc'.repeat(32), lock_daa: 900_000_000 },
      deadman: { heir_pubkey_hex: 'cc'.repeat(32), lock_daa: 900_000_000 },
      whitelist: { pubkeys_hex: 'cc'.repeat(32) },
      binary_oracle_select: {
        hash_a_hex: '11'.repeat(32),
        hash_b_hex: '22'.repeat(32),
        winner_a_hex: 'aa'.repeat(32),
        winner_b_hex: 'bb'.repeat(32),
        lock_daa: 864000,
      },
      parimutuel_bid: {
        hash_a_hex: '11'.repeat(32),
        hash_b_hex: '22'.repeat(32),
        side: 0,
        lock_daa: 864000,
        roster: `yes ${'aa'.repeat(32)} 50000000\nno ${'bb'.repeat(32)} 50000000`,
      },
      winner_bound: { winner_pubkey_hex: '' },
      escrow_bound: { party_a: 'aa'.repeat(32), party_b: 'bb'.repeat(32), lock_daa: 144 },
      multisig: { required: 2, pubkeys_hex: `${OWNER},${'cc'.repeat(32)}` },
      timedecay: { other_pubkey_hex: 'cc'.repeat(32), lock_daa: 900_000_000 },
    };
    DEPLOY_LOCKS.forEach((l) => {
      const spec = buildDeploySpec(l.id, values[l.id], { currentDaa: 500_000_000, ownerXonly: OWNER });
      const hex = intendedDeployRedeemHex(spec, OWNER);
      expect(hex).toMatch(/^[0-9a-f]+$/);
      expect(hex).toContain(OWNER); // every lock still needs the deployer's key
    });
  });

  it('builds DISTINCT locks, so choosing one actually changes the chain bytes', () => {
    // The defect this whole change exists to fix: every deploy produced the same script.
    const values = {
      singlesig: {},
      timelock: { lock_daa: 900_000_000 },
      relative_timelock: { lock_daa: 1000 },
      hashlock: { preimage_hex: 'ab'.repeat(32) },
      htlc: { preimage_hex: 'ab'.repeat(32), receiver_pubkey_hex: 'cc'.repeat(32), lock_daa: 900_000_000 },
      channel: { p2_pubkey_hex: 'cc'.repeat(32), lock_daa: 900_000_000 },
      deadman: { heir_pubkey_hex: 'cc'.repeat(32), lock_daa: 900_000_000 },
      whitelist: { pubkeys_hex: 'cc'.repeat(32) },
      binary_oracle_select: {
        hash_a_hex: '11'.repeat(32),
        hash_b_hex: '22'.repeat(32),
        winner_a_hex: 'aa'.repeat(32),
        winner_b_hex: 'bb'.repeat(32),
        lock_daa: 864000,
      },
      parimutuel_bid: {
        hash_a_hex: '11'.repeat(32),
        hash_b_hex: '22'.repeat(32),
        side: 0,
        lock_daa: 864000,
        roster: `yes ${'cc'.repeat(32)} 40000000\nno ${'dd'.repeat(32)} 60000000`,
      },
      winner_bound: { winner_pubkey_hex: 'ee'.repeat(32) },
      escrow_bound: { party_a: 'cc'.repeat(32), party_b: 'dd'.repeat(32), lock_daa: 288 },
      multisig: { required: 2, pubkeys_hex: `${OWNER},${'ee'.repeat(32)}` },
      timedecay: { other_pubkey_hex: 'dd'.repeat(32), lock_daa: 900_000_000 },
    };
    const scripts = DEPLOY_LOCKS.map((l) => intendedDeployRedeemHex(buildDeploySpec(l.id, values[l.id], { ownerXonly: OWNER }), OWNER));
    expect(new Set(scripts).size).toBe(DEPLOY_LOCKS.length);
  });
});

describe('buildDeploySpec refuses rather than deploying a lock that does not mean what it says', () => {
  it('refuses an unknown lock id', () => {
    expect(() => buildDeploySpec('oracle_enforced', {})).toThrow(/not a lock Covex can deploy/i);
  });

  it('refuses a conditional-outcome lock missing a resolver hash', () => {
    expect(() => buildDeploySpec('binary_oracle_select', {
      hash_a_hex: '11'.repeat(32),
      winner_a_hex: 'aa'.repeat(32),
      winner_b_hex: 'bb'.repeat(32),
      lock_daa: 100,
    })).toThrow(/NO hash/i);
  });

  it('refuses a timelock already behind the chain tip', () => {
    // Spendable the moment it is funded: legal, but not the covenant the label promises.
    expect(() => buildDeploySpec('timelock', { lock_daa: 100 }, { currentDaa: 513_000_000 }))
      .toThrow(/already behind the chain/i);
  });

  it('accepts a timelock ahead of the tip', () => {
    expect(buildDeploySpec('timelock', { lock_daa: 600_000_000 }, { currentDaa: 513_000_000 }))
      .toEqual({ kind: 'timelock', lock_daa: 600_000_000 });
  });

  it('still accepts a timelock when the tip is unknown, rather than blocking on a failed poll', () => {
    expect(buildDeploySpec('timelock', { lock_daa: 42 }, { currentDaa: null }))
      .toEqual({ kind: 'timelock', lock_daa: 42 });
  });

  it.each([['', 'empty'], ['0', 'zero'], ['-5', 'negative'], ['abc', 'not a number'], ['1e40', 'past safe integers']])(
    'refuses a timelock DAA of %s (%s)',
    (value) => {
      expect(() => buildDeploySpec('timelock', { lock_daa: value }, {})).toThrow();
    },
  );

  it.each([['', 'empty'], ['0', 'zero'], ['-1', 'negative']])(
    'refuses a relative lock of %s (%s)',
    (value) => {
      expect(() => buildDeploySpec('relative_timelock', { lock_daa: value }, {})).toThrow();
    },
  );

  it.each([
    ['', 'empty'],
    ['ab', 'too short'],
    ['ab'.repeat(33), 'too long'],
    ['zz'.repeat(32), 'not hex'],
  ])('refuses a hashlock secret that is %s (%s)', (value) => {
    expect(() => buildDeploySpec('hashlock', { preimage_hex: value }, {})).toThrow(/32 bytes of hex/i);
  });

  it('refuses a multisig quorum above the number of listed keys', () => {
    expect(() => buildDeploySpec('multisig', {
      required: 3,
      pubkeys_hex: `${'aa'.repeat(32)},${'bb'.repeat(32)}`,
    }, {})).toThrow(/from 1 up to the number/i);
  });

  it('sends deadman and channel as pubkeys_hex', () => {
    const owner = 'aa'.repeat(32);
    const other = 'cc'.repeat(32);
    const deadman = buildDeploySpec('deadman', { heir_pubkey_hex: other, lock_daa: 900_000_000 }, { ownerXonly: owner });
    expect(deadman).toEqual({ kind: 'deadman', pubkeys_hex: [other], lock_daa: 900_000_000 });
    const channel = buildDeploySpec('channel', { p2_pubkey_hex: other, lock_daa: 900_000_000 }, { ownerXonly: owner });
    expect(channel).toEqual({ kind: 'channel', pubkeys_hex: [owner, other], lock_daa: 900_000_000 });
    const htlc = buildDeploySpec('htlc', {
      preimage_hex: 'ab'.repeat(32),
      receiver_pubkey_hex: other,
      lock_daa: 900_000_000,
    }, { ownerXonly: owner });
    expect(htlc.sender_pubkey_hex).toBe(owner);
    expect(htlc).not.toHaveProperty('preimage_hex');
    expect(htlc.hash_hex).toMatch(/^[0-9a-f]{64}$/);
    expect(htlc).not.toHaveProperty('heir_pubkey_hex');
    expect(channel).not.toHaveProperty('p2_pubkey_hex');
  });

  it('normalises a well-formed secret to lowercase before committing to its hash', () => {
    // The backend hashes the bytes it is sent and the browser hashes the same string, so a case
    // difference between the two would commit to a hash whose preimage the user does not have.
    const spec = buildDeploySpec('hashlock', { preimage_hex: 'AB'.repeat(32) }, {});
    expect(spec).not.toHaveProperty('preimage_hex');
    expect(spec.hash_hex).toMatch(/^[0-9a-f]{64}$/);
    expect(spec.hash_hex).not.toBe('ab'.repeat(32));
  });
});

describe('the covenant secret is real randomness or nothing at all', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns 32 bytes of hex', () => {
    const s = generateSecretHex();
    expect(s).toMatch(/^[0-9a-f]{64}$/);
  });

  it('prepares a secret for hashlock and htlc only', () => {
    expect(generatedSecretValues('hashlock').preimage_hex).toMatch(/^[0-9a-f]{64}$/);
    expect(generatedSecretValues('htlc').preimage_hex).toMatch(/^[0-9a-f]{64}$/);
    expect(generatedSecretValues('hashlock').preimage_hex).not.toBe(generatedSecretValues('htlc').preimage_hex);
    expect(generatedSecretValues('singlesig')).toBeNull();
    expect(generatedSecretValues('timelock')).toBeNull();
  });

  it('does not repeat', () => {
    const seen = new Set(Array.from({ length: 25 }, () => generateSecretHex()));
    expect(seen.size).toBe(25);
  });

  it('refuses to invent a secret when there is no secure random source', () => {
    // Degrading to Math.random here would produce a secret an attacker can re-derive, and the
    // covenant would look identical to a sound one.
    vi.stubGlobal('crypto', {});
    expect(() => generateSecretHex()).toThrow(/no secure random source/i);
  });
});

describe('a secret lock tells the visitor the prepare request sends the hash', () => {
  const sentence = 'This device hashes the secret. The prepare request sends the hash. The script stores that hash.';

  it('says so on the hashlock and HTLC secret fields', () => {
    const hashHelp = lockById('hashlock').params.find((p) => p.name === 'preimage_hex').help;
    const htlcHelp = lockById('htlc').params.find((p) => p.name === 'preimage_hex').help;
    expect(hashHelp).toBe(`${sentence} Without this secret the coin cannot be opened.`);
    expect(htlcHelp).toBe(`${sentence} The receiver must learn the secret to claim.`);
    expect(htlcHelp).not.toContain('Hashed on this device');
    expect(hashHelp).not.toContain('Funding sends this secret');
  });

  it('uses the same fact on the save checkbox', () => {
    const src = readFileSync(new URL('../../components/BuildDeploy.jsx', import.meta.url), 'utf8');
    expect(src).toContain('I have saved this secret. This device hashes it. The prepare request sends the hash.');
    expect(src).toContain('The script stores the hash. Without the secret the locked KAS cannot be moved.');
    expect(src).not.toContain('Funding sends it in the prepare request');
    expect(src).not.toContain('Covex cannot recover it');
  });
});
