import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  absoluteLockTimeNote,
  absoluteProgress,
  cltvScoresFromRedeem,
  csvBlocksFromCovenant,
  csvProgress,
  projectedTipDaa,
  refundAgeBlocks,
  refundPathAgeNote,
  secondsForBlocks,
} from '../liveTrackers.js';

const page = readFileSync(new URL('../../pages/CovenantInteractive.jsx', import.meta.url), 'utf8');
const puck = readFileSync(new URL('../puckConfig.jsx', import.meta.url), 'utf8');
const bar = readFileSync(new URL('../../components/LiveTrackersBar.jsx', import.meta.url), 'utf8');
const bridge = readFileSync(new URL('../../../public/custom-ui-bridge.js', import.meta.url), 'utf8');

describe('live number trackers', () => {
  it('projects Kaspa DAA at ten blocks per second and caps drift', () => {
    expect(projectedTipDaa(1000, 0, 1000)).toBe(1010);
    expect(projectedTipDaa(1000, 0, 10_000)).toBe(1100);
    expect(projectedTipDaa(1000, 0, 20_000)).toBe(1120);
    expect(projectedTipDaa(null, 0, 1000)).toBeNull();
  });

  it('ages a relative lock against the live tip', () => {
    const p = csvProgress({ tipDaa: 520, utxoDaa: 400, csvBlocks: 120 });
    expect(p.aged).toBe(120);
    expect(p.remaining).toBe(0);
    expect(p.elapsed).toBe(true);
    expect(csvBlocksFromCovenant({ redeem_kind: 'rcsv:120' })).toBe(120);
    expect(secondsForBlocks(120)).toBe(12);
  });

  it('states the refund path age only when that script opens the coin', () => {
    const year = {
      kind: 'conditional_outcome',
      confidence: 'verified',
      minSequence: 315360000,
      tipDaa: 596891430,
      utxoDaa: 566521388,
    };
    const note = refundPathAgeNote(year);
    expect(note).toContain('The refund path waits 315,360,000 blocks of coin age.');
    expect(note).toContain('The other paths do not wait.');
    expect(note).toContain('The oldest coin at this address has aged 30,370,042 of those blocks.');
    expect(note).toContain('284,989,958 blocks are still left on the refund path.');
    expect(refundPathAgeNote({ ...year, tipDaa: '', utxoDaa: '' })).toBe(
      'The refund path waits 315,360,000 blocks of coin age. The other paths do not wait.',
    );
    expect(refundPathAgeNote({ ...year, confidence: 'script' })).toBe('');
    expect(refundPathAgeNote({ ...year, kind: 'relative_timelock' })).toBe('');
    expect(refundPathAgeNote({ ...year, tipDaa: 566521388 + 315360000, utxoDaa: 566521388 })).toContain(
      'has aged enough for the refund path.',
    );
  });

  it('names absolute lock times a plain timelock bar does not already show', () => {
    const score = (n) => {
      let x = n;
      const b = [];
      for (let i = 0; i < 4; i += 1) {
        b.push(x % 256);
        x = Math.floor(x / 256);
      }
      return `04${b.map((byte) => byte.toString(16).padStart(2, '0')).join('')}7600050088526a74a569b0`;
    };
    const hex = `${score(627366316)}${score(633414316)}${score(660198316)}04${[100, 0, 0, 0].map((x) => x.toString(16).padStart(2, '0')).join('')}b0`;
    expect(cltvScoresFromRedeem(hex)).toEqual([627366316, 633414316, 660198316]);
    expect(cltvScoresFromRedeem('04e8030000b020' + 'ab'.repeat(32) + 'ac')).toEqual([]);
    const note = absoluteLockTimeNote({
      scores: [660198316, 627366316, 633414316, 627366316],
      tipDaa: 596903827,
    });
    expect(note).toContain('This script opens this lock.');
    expect(note).toContain('It checks absolute lock time at DAA 627,366,316, DAA 633,414,316, and DAA 660,198,316.');
    expect(note).toContain('The tip has not reached those scores.');
    expect(note).toContain('30,462,489 blocks are still left before DAA 627,366,316.');
    expect(note).toContain('36,510,489 blocks are still left before DAA 633,414,316.');
    expect(note).toContain('63,294,489 blocks are still left before DAA 660,198,316.');
    expect(absoluteLockTimeNote({ scores: [627366316], tipDaa: 0 })).toBe(
      'This script opens this lock. It checks absolute lock time at DAA 627,366,316.',
    );
    expect(absoluteLockTimeNote({ scores: [100], tipDaa: 100 })).toContain('The tip has reached that score.');
    expect(absoluteLockTimeNote({ scores: [] })).toBe('');
  });

  it('counts down an absolute DAA lock', () => {
    const p = absoluteProgress({ tipDaa: 90, lockDaa: 100, deployedDaa: 50 });
    expect(p.remaining).toBe(10);
    expect(p.elapsed).toBe(false);
    expect(p.pct).toBe(80);
  });

  it('wires live DAA, remaining blocks, and hosted-site updates', () => {
    expect(page).toContain('data-live-trackers');
    expect(page).toContain('opensHolding ? refundAgeBlocks(liveProfile) : null');
    expect(refundAgeBlocks({ kind: 'conditional_outcome', params: { minSequence: 315360000 } })).toBe(315360000);
    expect(refundAgeBlocks({ kind: 'raffle_lucky', params: { minSequence: 120 } })).toBeNull();
    expect(page).toContain('COVENANT_LIVE');
    expect(page).toContain('fetchNowDaa');
    expect(puck).toContain('live.blocks_remaining');
    expect(bar).toContain('data-live-trackers');
    expect(bridge).toContain('COVENANT_LIVE');
    expect(bridge).toContain('data-covex-live');
  });
});
