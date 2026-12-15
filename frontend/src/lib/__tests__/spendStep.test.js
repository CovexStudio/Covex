import { describe, expect, it } from 'vitest';
import { lockCount, spendStep } from '../spendStep.js';

describe('spend step copy', () => {
  it('keeps the singlesig button', () => {
    const step = spendStep({ redeem_kind: 'singlesig', tx: 'ff5c56fa0ac1' });
    expect(step.button).toBe('Spend with your wallet');
    expect(step.needsPreimage).toBe(false);
    expect(step.detail).toMatch(/One signature from the key that can spend this output/);
    expect(step.detail).toMatch(/your wallet|a wallet|Covex Wallet/i);
    expect(step.ready).toContain('ff5c56fa0ac1');
  });

  it('names the deadman path the claim link selected', () => {
    expect(spendStep({ kind: 'deadman', branch: 'heir' }).detail).toContain('heir signature');
    expect(spendStep({ kind: 'deadman', branch: 'owner' }).detail).toContain('owner signature');
    expect(spendStep({ kind: 'relative_timelock' }).detail).toContain('on the next page');
    const here = spendStep({ kind: 'relative_timelock', surface: 'claim' });
    expect(here.detail).toContain('relative time lock');
    expect(here.detail).toContain('Connect Covex Wallet from the header. It signs in this browser.');
    expect(here.detail).not.toMatch(/next page/);
    const ready = spendStep({ kind: 'singlesig', surface: 'claim', wallet: 'ready', address: 'kaspa:qqshortaddr' });
    expect(ready.detail).toContain('The connected wallet kaspa:qqshortaddr signs this in this browser.');
    expect(ready.detail).not.toMatch(/from the header/);
    expect(ready.ready).toContain('The connected wallet is ready. Press the button.');
    const unable = spendStep({ kind: 'singlesig', surface: 'claim', wallet: 'unable', address: 'kaspa:qqshortaddr' });
    expect(unable.detail).toContain('This wallet cannot sign the spend here. Use Recover.');
    expect(unable.detail).not.toMatch(/It signs in this browser/);
    expect(unable.ready).toContain('Use Recover.');
    const secret = spendStep({ kind: 'hashlock', surface: 'claim' }).detail;
    expect(secret).toContain('preimage field');
    expect(secret).not.toMatch(/next page/);
    expect(spendStep({ kind: 'hashlock' }).detail).toMatch(/Enter it here/);
  });

  it('asks a hashlock for the secret and refuses an empty one', () => {
    const step = spendStep({ redeem_kind: 'hashlock' });
    expect(step.button).toBe('Spend with the preimage');
    expect(step.needsPreimage).toBe(true);
    expect(step.detail).toMatch(/does not store that secret/);
    expect(step.missingPreimage).toMatch(/preimage/);
  });

  it('names the timelock DAA and the blocks still left', () => {
    const waiting = spendStep({ redeem_kind: 'timelock', lock_daa: 474200000, tip_daa: 474165565 });
    expect(waiting.button).toBe('Spend after the time lock');
    expect(waiting.detail).toContain('DAA 474,200,000');
    expect(waiting.detail).toContain('34,435 blocks remain');
    const open = spendStep({ kind: 'timelock:100', tip_daa: 150 });
    expect(open.detail).toContain('DAA 100 has passed');
    expect(lockCount('timelock:100', null)).toBe(100);
  });

  it('names the relative age for rcsv', () => {
    const step = spendStep({ redeem_kind: 'rcsv:64' });
    expect(step.button).toBe('Spend after the output ages');
    expect(step.detail).toContain('aged 64 blocks');
  });

  it('requires a preimage on an HTLC claim and not on the refund', () => {
    expect(spendStep({ redeem_kind: 'htlc:10' }).needsPreimage).toBe(true);
    expect(spendStep({ redeem_kind: 'htlc:10', branch: 'refund' }).needsPreimage).toBe(false);
  });

  it('names YES, NO, and the refund for a conditional outcome', () => {
    const yes = spendStep({ kind: 'binary_oracle_select', branch: 'reveal_a', surface: 'claim' });
    expect(yes.needsPreimage).toBe(true);
    expect(yes.button).toBe('Spend this outcome');
    expect(yes.detail).toContain('YES secret');
    const no = spendStep({ kind: 'binary_oracle_select', branch: 'reveal_b', surface: 'claim' });
    expect(no.detail).toContain('NO secret');
    const refund = spendStep({ kind: 'binary_oracle_select', branch: 'refund', surface: 'claim' });
    expect(refund.needsPreimage).toBe(false);
    expect(refund.detail).toContain('refund key');
    expect(spendStep({ kind: 'binary_oracle_select' }).detail).toContain('Choose YES, NO, or the refund.');
  });

  it('names the product quorums when the timedecay suffix is missing', () => {
    const now = spendStep({ kind: 'timedecay', branch: 'now', surface: 'claim' });
    expect(now.detail).toContain('2 of 2 named keys can spend at any time.');
    const after = spendStep({ kind: 'timedecay', branch: 'after', surface: 'claim' });
    expect(after.detail).toContain('After the lock DAA, 1 of 2 named keys can spend.');
  });

  it('names both time-decay rungs', () => {
    const now = spendStep({ kind: 'timedecay:2:2:1:1', branch: 'now', surface: 'claim' });
    expect(now.needsPreimage).toBe(false);
    expect(now.button).toBe('Spend the anytime quorum');
    expect(now.detail).toContain('2 of 2 named keys can spend at any time.');
    const after = spendStep({ kind: 'timedecay:2:2:1:560400000', branch: 'after', surface: 'claim' });
    expect(after.button).toBe('Spend the after-lock rung');
    expect(after.detail).toContain('After DAA score 560,400,000, 1 of 2 named keys can spend.');
  });

  it('refunds a ticket and does not settle a roster', () => {
    const step = spendStep({ kind: 'parimutuel_bid:40', surface: 'claim' });
    expect(step.needsPreimage).toBe(false);
    expect(step.button).toBe('Return this ticket');
    expect(step.detail).toContain('does not settle a roster');
  });

  it('does not use dash punctuation', () => {
    const blob = JSON.stringify([
      spendStep({ redeem_kind: 'hashlock' }),
      spendStep({ redeem_kind: 'timelock', lock_daa: 10, tip_daa: 3 }),
      spendStep({ redeem_kind: 'rcsv:8' }),
      spendStep({ redeem_kind: 'multisig:2' }),
      spendStep({ kind: 'singlesig', tx: 'ff5c56fa0ac1' }),
      spendStep({ kind: 'deadman', branch: 'heir' }),
      spendStep({ kind: 'deadman', branch: 'owner' }),
      spendStep({ kind: 'relative_timelock' }),
      spendStep({ kind: 'relative_timelock', surface: 'claim' }),
      spendStep({ kind: 'hashlock', surface: 'claim' }),
      spendStep({ kind: 'multisig:2', surface: 'claim' }),
      spendStep({ kind: 'deadman', branch: 'heir', surface: 'claim' }),
      spendStep({ kind: 'singlesig', surface: 'claim', wallet: 'ready', address: 'kaspa:qqshortaddr' }),
      spendStep({ kind: 'singlesig', surface: 'claim', wallet: 'unable' }),
      spendStep({ kind: 'binary_oracle_select', surface: 'claim' }),
      spendStep({ kind: 'binary_oracle_select', branch: 'refund' }),
      spendStep({ kind: 'parimutuel_bid:40', surface: 'claim' }),
      spendStep({ kind: 'timedecay:2:2:1:1', branch: 'now', surface: 'claim' }),
      spendStep({ kind: 'timedecay:2:2:1:1', branch: 'after', surface: 'claim' }),
    ]);
    expect(blob).not.toMatch(/[\u2013\u2014]/);
  });
});
