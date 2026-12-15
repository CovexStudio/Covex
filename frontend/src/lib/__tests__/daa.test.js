import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  DAA_PER_SECOND,
  LOCKTIME_THRESHOLD,
  isDaaLocktime,
  locktimeKind,
  locktimeReading,
  daaFromSeconds,
  extrapolateDaa,
  monotonicDaa,
  secondsBetweenDaa,
  timestampForDaa,
  secondsUntil,
  parseWhen,
  formatNumber,
  formatDuration,
  formatUtc,
  formatUtcEstimate,
  formatDaaTarget,
  formatDaaDeadline,
  getDaaRate,
  setMeasuredDaaRate,
  observeDaa,
  tickDaa,
  DEFAULT_MEASURED_DAA_PER_SECOND,
  msOfDaa,
  spanText,
  silverScriptSnippet,
  PRESETS,
} from '../daa.js';

// The numbers this module produces end up inside covenant locktimes, so the
// tests pin the consensus constants and the round trip rather than the wording.

describe('the consensus constants', () => {
  it('uses the 10 BPS target and the 500 billion locktime discriminator', () => {
    expect(DAA_PER_SECOND).toBe(10);
    expect(LOCKTIME_THRESHOLD).toBe(500_000_000_000);
  });

  it('classifies a locktime the way the script engine would', () => {
    expect(locktimeKind(511_896_661)).toBe('daa');          // a real mainnet DAA score
    expect(isDaaLocktime(511_896_661)).toBe(true);
    expect(locktimeKind(LOCKTIME_THRESHOLD - 1)).toBe('daa');
    // The boundary itself is a TIMESTAMP: the rule is >= threshold.
    expect(locktimeKind(LOCKTIME_THRESHOLD)).toBe('timestamp');
    expect(isDaaLocktime(LOCKTIME_THRESHOLD)).toBe(false);
    expect(locktimeKind(1_786_600_000_000)).toBe('timestamp'); // a Unix ms timestamp
    expect(locktimeKind(-1)).toBe(null);
    expect(locktimeKind('nonsense')).toBe(null);
  });

  it('catches the classic mistake: a millisecond timestamp pasted as a DAA score', () => {
    expect(isDaaLocktime(Date.UTC(2026, 7, 20))).toBe(false);
  });
});

describe('the core formula', () => {
  it('estimated_DAA = current_DAA + seconds * 10', () => {
    expect(daaFromSeconds(511_896_661, 0)).toBe(511_896_661);
    expect(daaFromSeconds(511_896_661, 1)).toBe(511_896_671);
    expect(daaFromSeconds(511_896_661, 86_400)).toBe(511_896_661 + 864_000);
    expect(daaFromSeconds(1_000, 0.5)).toBe(1_005);
  });

  it('floors fractional blocks instead of inventing one', () => {
    // 0.05s is half a block: the honest reading is "no whole block yet".
    expect(daaFromSeconds(1_000, 0.05)).toBe(1_000);
  });

  it('round-trips: seconds -> DAA -> seconds', () => {
    const current = 511_896_661;
    for (const secs of [1, 60, 3600, 86_400, 2_592_000]) {
      const target = daaFromSeconds(current, secs);
      expect(secondsBetweenDaa(current, target)).toBe(secs);
    }
  });

  it('reports a past target as negative seconds rather than clamping', () => {
    expect(secondsBetweenDaa(1_000, 900)).toBe(-10);
  });

  it('converts a DAA score back to a wall-clock instant', () => {
    const now = Date.UTC(2026, 7, 13, 12, 0, 0);
    const current = 511_896_661;
    const target = daaFromSeconds(current, 3_600);
    expect(timestampForDaa(current, target, now)).toBe(now + 3_600_000);
  });

  it('returns null for unusable input rather than NaN', () => {
    expect(daaFromSeconds('x', 10)).toBe(null);
    expect(secondsBetweenDaa(1, 'x')).toBe(null);
    expect(timestampForDaa(1, 2, 'x')).toBe(null);
    expect(secondsUntil('x', 1)).toBe(null);
  });
});

// AN EMPTY FIELD MUST NOT PRODUCE A CONFIDENT ANSWER.
//
// Measured on /sandbox with the live score in hand (514,125,395 from the node):
// clicking the "At" tab and leaving "Target moment" empty rendered
// "ESTIMATED DAA SCORE -17,354,202,381", "Distance: 20680 days 22 hours in the
// past", "Moment: 1970-01-01 00:00:00 UTC", the sentence "a millisecond
// timestamp, because it is at or above 500,000,000,000" about a NEGATIVE number,
// and an ENABLED "Copy the estimated DAA score" button holding -17354202381. The
// panel's own "Enter a moment to convert." empty state could never render.
//
// One coercion did all of it: parseWhen('') is null, Number(null) is 0, and 0 is
// finite, so the guard passed and the epoch became the target moment.
describe('secondsUntil refuses the empty shapes instead of reading them as the epoch', () => {
  const now = Date.UTC(2026, 7, 15, 12, 0, 0);

  it('returns null for the exact value parseWhen hands it for an empty field', () => {
    expect(secondsUntil(parseWhen(''), now)).toBe(null);
    expect(secondsUntil(parseWhen('   '), now)).toBe(null);
    expect(secondsUntil(parseWhen('next tuesday'), now)).toBe(null);
  });

  it('returns null for null, empty string and booleans directly', () => {
    for (const v of [null, undefined, '', false, true]) {
      expect(secondsUntil(v, now), `secondsUntil(${String(v)})`).toBe(null);
    }
    expect(secondsUntil(now, null)).toBe(null);
    expect(secondsUntil(now, '')).toBe(null);
  });

  it('never answers with the whole Unix epoch as a distance', () => {
    // The shipped number: (0 - now) / 1000, about 1.79 billion seconds "in the past".
    expect(secondsUntil(null, now)).not.toBe((0 - now) / 1000);
  });

  it('still converts a real moment', () => {
    expect(secondsUntil(now + 3_600_000, now)).toBe(3600);
    expect(secondsUntil(parseWhen('2026-09-20T14:00:00Z'), now)).toBeGreaterThan(0);
  });
});

// A value the classifier REJECTS was explained as a timestamp, which is a claim
// that is arithmetically false about a negative number, printed in the panel
// people copy locktimes out of.
describe('locktimeReading explains a value it cannot classify as exactly that', () => {
  it('describes a DAA score and says why', () => {
    const r = locktimeReading(514_125_395);
    expect(r.kind).toBe('daa');
    expect(r.label).toBe('a DAA score');
    expect(r.why).toContain('under 500,000,000,000');
  });

  it('describes a millisecond timestamp and says why', () => {
    const r = locktimeReading(1_786_600_000_000);
    expect(r.kind).toBe('timestamp');
    expect(r.label).toBe('a millisecond timestamp');
    expect(r.why).toContain('at or above 500,000,000,000');
  });

  it('refuses to call an out-of-range value a timestamp', () => {
    for (const bad of [-17_354_202_381, -1, NaN, 'nonsense']) {
      const r = locktimeReading(bad);
      expect(r.kind).toBe(null);
      expect(r.label).not.toContain('timestamp');
      // The false sentence: a negative number is not "at or above 500,000,000,000".
      expect(r.why).not.toContain('at or above 500,000,000,000');
      expect(r.why).not.toContain('500,000,000,000');
    }
  });
});

describe('parsing what a developer actually pastes', () => {
  it('reads an ISO datetime', () => {
    expect(parseWhen('2026-08-20T14:00:00Z')).toBe(Date.UTC(2026, 7, 20, 14, 0, 0));
  });

  it('tells Unix seconds from Unix milliseconds by magnitude', () => {
    const ms = Date.UTC(2026, 7, 20, 14, 0, 0);
    const secs = Math.floor(ms / 1000);
    expect(parseWhen(String(secs))).toBe(secs * 1000);
    expect(parseWhen(String(ms))).toBe(ms);
  });

  it('returns null for empty or unparseable input', () => {
    expect(parseWhen('')).toBe(null);
    expect(parseWhen('   ')).toBe(null);
    expect(parseWhen('not a date')).toBe(null);
    expect(parseWhen(null)).toBe(null);
  });
});

describe('formatting', () => {
  it('groups thousands so a ten-digit score is readable', () => {
    expect(formatNumber(511896661)).toBe('511,896,661');
    expect(formatNumber('x')).toBe('');
  });

  it('says durations in words, largest two units', () => {
    expect(formatDuration(0)).toBe('0 seconds');
    expect(formatDuration(90)).toBe('1 minute 30 seconds');
    expect(formatDuration(86_400 + 3_600)).toBe('1 day 1 hour');
    expect(formatDuration(-5)).toBe('in the past');
  });

  it('renders instants in UTC, never local time', () => {
    expect(formatUtc(Date.UTC(2026, 7, 20, 14, 0, 0))).toBe('2026-08-20 14:00:00 UTC');
  });

  it('drops the millisecond part even when it is not zero', () => {
    // A moment derived from Date.now() almost never lands on a whole second;
    // the first cut only stripped a literal '.000Z' and leaked '.758Z' into
    // rendered deadlines.
    expect(formatUtc(Date.UTC(2026, 7, 20, 14, 0, 0) + 758)).toBe('2026-08-20 14:00:00 UTC');
  });
});

describe('the paste-ready snippet', () => {
  // tx.daa, not tx.locktime: silverc v1.0.0 renamed the field, and the box was upgraded
  // to it on 2026-09-11. Checked against the live compiler that day: tx.daa compiles (29
  // bytes) and tx.locktime answers "unsupported feature: field access on transaction
  // introspection". No spelling satisfies both compilers, so this snippet is COUPLED to
  // the installed binary. Roll one back and you must roll back the other, or the
  // calculator hands every visitor a line that cannot compile.
  it('emits a require line with a raw (unseparated) score', () => {
    const line = silverScriptSnippet(487_234_567, '2026-08-20 14:00 UTC');
    expect(line).toBe('require(tx.daa >= 487234567);   // estimated DAA for 2026-08-20 14:00 UTC');
    expect(line).not.toContain(',');
  });

  it('omits the comment when there is no label, and cannot be broken by newlines', () => {
    expect(silverScriptSnippet(1234)).toBe('require(tx.daa >= 1234);');
    const injected = silverScriptSnippet(1234, 'a\nrequire(false);');
    expect(injected.split('\n')).toHaveLength(1);
  });
});

describe('carrying a node reading forward to now', () => {
  const ANCHOR = 512_231_665;
  const AT = 1_760_000_000_000;

  it('advances the reading at the block rate, so the live field is never frozen', () => {
    expect(extrapolateDaa(ANCHOR, AT, AT)).toBe(ANCHOR);
    expect(extrapolateDaa(ANCHOR, AT, AT + 1000)).toBe(ANCHOR + DAA_PER_SECOND);
    expect(extrapolateDaa(ANCHOR, AT, AT + 60_000)).toBe(ANCHOR + 60 * DAA_PER_SECOND);
  });

  it('floors a part-second rather than inventing a fractional block', () => {
    expect(extrapolateDaa(ANCHOR, AT, AT + 1500)).toBe(ANCHOR + 15);
    expect(Number.isInteger(extrapolateDaa(ANCHOR, AT, AT + 137))).toBe(true);
  });

  it('never walks the score BACKWARDS when the clock jumps back', () => {
    // A system time correction or a resume-from-sleep must not make a block
    // count decrease: it would silently move a lock the author already read.
    expect(extrapolateDaa(ANCHOR, AT, AT - 60_000)).toBe(ANCHOR);
  });

  it('returns null on unusable input instead of a plausible wrong number', () => {
    expect(extrapolateDaa(undefined, AT, AT)).toBeNull();
    expect(extrapolateDaa(ANCHOR, null, AT)).toBeNull();
    expect(extrapolateDaa(ANCHOR, AT, NaN)).toBeNull();
  });

  it('re-anchoring wins over extrapolation, so drift cannot accumulate', () => {
    // An hour of extrapolation from an old anchor vs the same instant computed
    // from a fresh reading: the fresh anchor is authoritative and the function
    // is a pure function of whichever anchor it is handed.
    const stale = extrapolateDaa(ANCHOR, AT, AT + 3_600_000);
    const freshAnchor = ANCHOR + 35_000; // node actually produced fewer blocks
    expect(extrapolateDaa(freshAnchor, AT + 3_600_000, AT + 3_600_000)).toBe(freshAnchor);
    expect(stale).not.toBe(freshAnchor);
  });
});

describe('the displayed score never counts down', () => {
  // Found by measuring the live site: the 10 BPS estimate out-runs the real
  // chain, so every 15s re-anchor snapped the number BACKWARDS by 60 to 140.
  it('accepts an upward correction immediately', () => {
    expect(monotonicDaa(512_000_000, 512_000_140)).toBe(512_000_140);
  });

  it('HOLDS instead of jumping backwards when the estimate over-ran', () => {
    expect(monotonicDaa(512_000_140, 512_000_000)).toBe(512_000_140);
  });

  it('resumes ticking once the chain passes the held value', () => {
    let shown = monotonicDaa(512_000_140, 512_000_000); // held
    shown = monotonicDaa(shown, 512_000_139);           // still behind, still held
    expect(shown).toBe(512_000_140);
    shown = monotonicDaa(shown, 512_000_141);           // caught up
    expect(shown).toBe(512_000_141);
  });

  it('takes the first real value when nothing is shown yet', () => {
    expect(monotonicDaa(null, 512_000_000)).toBe(512_000_000);
    expect(monotonicDaa(undefined, 512_000_000)).toBe(512_000_000);
  });

  it('keeps what is shown when the new value is unusable', () => {
    expect(monotonicDaa(512_000_000, null)).toBe(512_000_000);
    expect(monotonicDaa(512_000_000, NaN)).toBe(512_000_000);
  });
});

describe('presets', () => {
  it('offers the windows a covenant deposit phase actually uses', () => {
    expect(PRESETS.map((p) => p.seconds)).toEqual([3600, 86400, 259200, 604800, 2592000]);
    for (const p of PRESETS) expect(typeof p.label).toBe('string');
  });
});


describe('formatUtcEstimate and formatDaaDeadline', () => {
  it('renders a short UTC estimate, never a visitor zone or a city', () => {
    const line = formatUtcEstimate(Date.parse('2026-12-31T22:00:00Z'));
    expect(line).toBe('about 31 Dec 2026, 22:00 UTC');
    expect(line).not.toMatch(/Vilnius|EET|EEST|your time|Europe\//);
  });
  it('labels the on-chain DAA target and estimates UTC from the live score', () => {
    expect(formatDaaTarget(633309413)).toBe('DAA score 633,309,413');
    // 10 DAA per second: 1000 DAA is 100 seconds after now.
    const now = Date.parse('2026-12-31T22:00:00Z');
    const cur = 633308413;
    const f = formatDaaDeadline(633309413, cur, now, 10);
    expect(f.daa).toBe('DAA score 633,309,413');
    expect(f.utc).toBe('about 31 Dec 2026, 22:01 UTC');
    expect(f.line).toContain('DAA score 633,309,413');
    expect(f.line).toContain('UTC');
    expect(f.line).not.toMatch(/your time|Vilnius/);
  });
});

describe('the one display DAA rate', () => {
  beforeEach(() => setMeasuredDaaRate(null));
  afterEach(() => setMeasuredDaaRate(null));

  it('starts at the mainnet long run rate, not the nominal 10', () => {
    expect(DEFAULT_MEASURED_DAA_PER_SECOND).toBe(9.9975);
    expect(getDaaRate()).toBe(9.9975);
  });

  it('keeps the UTC estimate and the countdown on the same rate', () => {
    const now = Date.parse('2026-12-31T21:11:00Z');
    const current = 633_000_000;
    const seconds = 35 * 86400 + 13 * 3600 + 49 * 60; // 35d 13h 49m
    const target = current + seconds * 9.9975;
    const f = formatDaaDeadline(target, current, now);
    const fromCountdown = formatUtcEstimate(timestampForDaa(current, target, now, getDaaRate()));
    expect(f.utc).toBe(fromCountdown);
    expect(f.utc).toBe('about 5 Feb 2027, 11:00 UTC');
    expect(f.utc).toContain('UTC');
    expect(f.utc).not.toMatch(/your time|Vilnius/);
    const nominal = formatUtcEstimate(timestampForDaa(current, target, now, 10));
    expect(nominal).not.toBe(f.utc);
  });

  it('does not move the rate on live samples taken seconds apart', () => {
    const t0 = Date.parse('2026-11-26T10:00:00Z');
    observeDaa(600_000_000, t0);
    // 30 seconds later the chain advanced 297, which would read as 9.9 /s.
    expect(observeDaa(600_000_297, t0 + 30_000)).toBe(9.9975);
    expect(getDaaRate()).toBe(9.9975);
    expect(tickDaa(600_000_000, t0, t0 + 10_000)).toBe(Math.floor(600_000_000 + 10 * 9.9975));
  });

  it('places the same DAA score at the same moment from any later reading of the tip', () => {
    const t0 = Date.parse('2026-12-05T03:44:42Z');
    const target = 610_216_189 + 25_920_000;
    observeDaa(610_216_189, t0);
    const a = formatDaaDeadline(target, 610_216_189, t0).utc;
    // A page loaded 40 minutes later ticks its own tip forward at the same rate.
    const later = t0 + 40 * 60_000;
    const b = formatDaaDeadline(target, tickDaa(610_216_189, t0, later), later).utc;
    expect(b).toBe(a);
    expect(formatUtcEstimate(msOfDaa(target))).toBe(a);
    expect(spanText(25_920_000)).toBe('30 days');
  });

  it('ignores a backwards or duplicate sample', () => {
    const t0 = Date.parse('2026-11-26T10:00:00Z');
    observeDaa(600_000_000, t0);
    expect(observeDaa(599_999_000, t0 + 30_000)).toBe(9.9975);
    expect(observeDaa(600_000_000, t0 + 30_000)).toBe(9.9975);
  });
});
