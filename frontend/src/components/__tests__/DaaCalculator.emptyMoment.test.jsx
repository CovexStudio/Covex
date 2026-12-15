import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseWhen, secondsUntil, locktimeReading } from '../../lib/daa.js';

// THE "At" TAB'S EMPTY STATE WAS UNREACHABLE, SO THE PANEL GUESSED INSTEAD.
//
// On /sandbox, with the live score in hand, selecting "At" and leaving "Target
// moment" empty rendered an estimated DAA score of -17,354,202,381, a moment of
// 1970-01-01 00:00:00 UTC, the sentence "a millisecond timestamp, because it is
// at or above 500,000,000,000" about that negative number, and an ENABLED copy
// button holding it. Typing "next tuesday" did the same. The panel's own
// "Enter a moment to convert." branch could not render, because `result` was
// never null: parseWhen returned null, Number(null) was 0, and the epoch became
// the target moment.
//
// The arithmetic fix lives in lib/daa.js and is pinned in lib/__tests__/daa.test.js.
// This pins the surface: the component still routes through those two functions,
// so the empty state is reachable again, and the "Reads as" sentence is no longer
// a two-way ternary that describes anything it cannot classify as a timestamp.

const SRC = readFileSync(fileURLToPath(new URL('../DaaCalculator.jsx', import.meta.url)), 'utf8');

describe('the DAA calculator empty state is reachable again', () => {
  it('still computes the absolute mode distance from parseWhen + secondsUntil', () => {
    // If this pairing ever changes, the behavioural assertion below stops
    // describing the component and this test has to be rewritten on purpose.
    expect(SRC).toContain('? secondsUntil(parseWhen(absWhen), now)');
    expect(SRC).toContain('if (secs == null || !Number.isFinite(secs)) return null;');
  });

  it('produces no result for an empty or unparseable moment, which is what renders the empty state', () => {
    const now = Date.UTC(2026, 7, 15, 12, 0, 0);
    for (const typed of ['', '   ', 'next tuesday']) {
      const secs = secondsUntil(parseWhen(typed), now);
      expect(secs, `"${typed}" must not convert`).toBe(null);
    }
    // And a real moment still does convert, so the guard did not just switch the
    // panel off.
    expect(secondsUntil(parseWhen('2026-09-20T14:00:00Z'), now)).toBeGreaterThan(0);
  });

  it('keeps the empty-state branch it now depends on', () => {
    expect(SRC).toContain("Enter a moment to convert.");
  });

  it('renders the reading through locktimeReading instead of a two-way ternary', () => {
    expect(SRC).toContain('const reading = result ? locktimeReading(result.daa) : null;');
    expect(SRC).toContain('{reading.label}');
    expect(SRC).toContain('{reading.why}');
    // The shipped sentence that was false for every value the classifier rejects.
    expect(SRC).not.toContain('? <span className="text-kaspa-green light:text-teal-700 font-semibold">a DAA score</span>');
    expect(SRC).not.toContain('A DAA lock must stay below it.');
    // ... and the honest version of it for an out-of-range value.
    expect(locktimeReading(-17_354_202_381).label).toBe('not a usable locktime');
  });
});
