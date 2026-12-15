import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = readFileSync(fileURLToPath(new URL('../LockRoom.jsx', import.meta.url)), 'utf8');
const ROOMS = readFileSync(fileURLToPath(new URL('../../lib/lockRooms.js', import.meta.url)), 'utf8');
const BAR = readFileSync(fileURLToPath(new URL('../../components/MassPlayBar.jsx', import.meta.url)), 'utf8');
const PAGE = readFileSync(fileURLToPath(new URL('../CovenantInteractive.jsx', import.meta.url)), 'utf8');

describe('lock room amount and time', () => {
  it('lets a visitor pick amount chips and a day window', () => {
    // Owner rule t55u: the house hall cards are gone; the room controls stay.
    expect(ROOMS).not.toContain('MAKER_STANDING');
    expect(ROOMS).not.toContain("name: 'Raffle King'");
    expect(ROOMS).toContain("AMOUNT_CHIPS = Object.freeze(['1', '5', '10', '25', '50'])");
    expect(ROOMS).toContain("DAY_CHIPS = Object.freeze(['1', '7', '14', '30', '90', '180'])");
    expect(SRC).toContain('data-lock-create="1"');
    expect(SRC).toContain('emptyLock && (');
    expect(SRC).toContain('publishLiveLock');
    expect(SRC).toContain('data-lock-amount="1"');
    expect(SRC).toContain('data-lock-days="1"');
    expect(SRC).toContain('ChipPick');
    expect(SRC).toContain('AMOUNT_CHIPS');
    expect(SRC).toContain('DAY_CHIPS');
    expect(SRC).not.toContain('window.confirm');
    expect(SRC).toContain('data-lock-receipt="1"');
    expect(SRC).toContain('Review in your wallet');
    expect(SRC).toContain('payerFromClick');
    expect(SRC).toContain('await readyWallet()');
  });

  it('keeps lock rooms off Explore Interactive', () => {
    const explorer = readFileSync(fileURLToPath(new URL('../Explorer.jsx', import.meta.url)), 'utf8');
    expect(explorer).toContain('hasStudioUI(c, studioCatalog)');
    expect(explorer).not.toContain('...makerStanding');
    expect(explorer).toContain('Lock rooms and overlay event routes are not events');
    expect(explorer).toContain('c.interactive && !isClosedPlayEvent(c)');
    expect(explorer).toContain("if (ct.startsWith('p2sh-') && ct !== 'p2sh-commitment') return false;");
  });

  it('lets current outcome events pick an amount on the live bar', () => {
    expect(BAR).toContain('data-mass-play="1"');
    expect(BAR).toContain('data-mass-chip="amount"');
    expect(BAR).toContain("ADD_CHIPS = ['1', '5', '10', '25']");
    expect(BAR).toContain('data-live-locked="1"');
    expect(BAR).toContain('data-live-daa="1"');
    expect(PAGE).toContain('outcomeLock ? null : lockActions');
    expect(PAGE).toContain('data-mass-play-note="1"');
    // No house hero on outcome locks (owner rule t55u).
    expect(PAGE).not.toContain('OUTCOME_STANDING');
    expect(PAGE).not.toContain('standingEvent.hook');
    expect(PAGE).toContain('tipDaa={tipDaa}');
  });
});
