import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// POST /api/compile now answers for TWO languages, and the compile panel has to
// tell them apart or it repeats a true sentence in a place where it is false.
//
//   covex-dsl      parse_dsl scrapes the source and the backend EMITS its own
//                  SilverScript from a template. The bytes are metadata: the
//                  payload is the bare aa20 marker plus the script, there is no
//                  32-byte commitment, and no lock is ever built from them.
//   silverscript   the source went to silverc unaltered. The bytes ARE a redeem
//                  script: a P2SH lock exists over them and the payload carries
//                  the commitment followed by the script.
//
// The older sibling of this test (silverTerminalPayloadHonesty.fix.test.js)
// grades every payload byte-shape claim in the file against the DSL payload,
// which is what keeps the DSL sentence honest. This one grades the SPLIT: that
// the panel branches on the language the backend reports, and that the
// redeem-script framing and the lock row live only in the branch where they are
// true. Without the split, a compiled contract would be shown to its author
// under a note saying the bytes are metadata and nothing more.

const SRC = readFileSync(new URL('../SilverTerminal.jsx', import.meta.url), 'utf8');

const GUARD = "result.language === 'silverscript'";
// The JSX ternary separator between the true branch and the false branch.
const ELSE = ') : (';

/** Every index at which `needle` occurs in `haystack`. */
function indicesOf(haystack, needle) {
  const out = [];
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return out;
    out.push(at);
    from = at + needle.length;
  }
}

const GUARDS = indicesOf(SRC, GUARD);
const ELSES = indicesOf(SRC, ELSE);

/** The nearest index in `marks` at or before `pos`, or -1. */
function lastBefore(marks, pos) {
  let best = -1;
  for (const m of marks) if (m < pos && m > best) best = m;
  return best;
}

/**
 * Which branch of the language ternary `pos` sits in.
 *
 * Heuristic, and deliberately a cheap one: whichever of the two markers appears
 * more recently before the position wins. It is exact for the shape this file
 * uses (one guard, one else, no nesting between them) and the assertions below
 * check the markers were found at all, so a rewrite that removes the split fails
 * loudly here instead of silently grading nothing.
 */
function branchAt(pos) {
  const guard = lastBefore(GUARDS, pos);
  if (guard === -1) return 'none';
  return lastBefore(ELSES, pos) > guard ? 'covex-dsl' : 'silverscript';
}

describe('the compile panel splits the two compile languages', () => {
  it('grades something real: the guard and both branches exist', () => {
    expect(GUARDS.length).toBeGreaterThan(0);
    expect(ELSES.length).toBeGreaterThan(0);
    // The rows block and the note block each branch, so the guard appears twice.
    expect(GUARDS.length).toBeGreaterThanOrEqual(2);
  });

  it('shows the P2SH lock only where the bytes are a redeem script', () => {
    const occurrences = indicesOf(SRC, 'p2sh_script_hex');
    expect(occurrences.length).toBeGreaterThan(0);
    for (const at of occurrences) {
      expect(branchAt(at)).toBe('silverscript');
    }
  });

  it('keeps the metadata sentence in the DSL branch and out of the other', () => {
    const nothingMore = indicesOf(SRC, 'and nothing more');
    expect(nothingMore.length).toBeGreaterThan(0);
    for (const at of nothingMore) {
      expect(branchAt(at)).toBe('covex-dsl');
    }
  });

  it('says a rule block has no lock address, without the word template', () => {
    expect(SRC).toContain('data-covenant-template="1"');
    expect(SRC).toContain('so no lock address shows here.');
    expect(SRC).toContain('isCovenantTemplate(code)');
    expect(SRC).not.toContain('This is a covenant template.');
  });

  it('calls the compiled bytes a redeem script only in the SilverScript branch', () => {
    const redeemFraming = indicesOf(SRC, 'These bytes are a redeem script');
    expect(redeemFraming.length).toBe(1);
    expect(branchAt(redeemFraming[0])).toBe('silverscript');
  });

  it('points a SilverScript compile to the Fund step and never says it cannot fund', () => {
    expect(indicesOf(SRC, 'That deploy posts this redeem script')).toEqual([]);
    expect(indicesOf(SRC, 'funds this lock, not a built-in template')).toEqual([]);
    expect(indicesOf(SRC, 'to post the redeem script above')).toEqual([]);
    const fund = indicesOf(SRC, 'Fund it with Deploy on Kaspa. Your wallet signs, and the script enforces what you wrote.');
    expect(fund).toHaveLength(1);
    expect(branchAt(fund[0])).toBe('silverscript');
    const next = indicesOf(SRC, 'Check the details, then deploy it on Kaspa.');
    expect(next).toHaveLength(1);
    expect(branchAt(next[0])).toBe('silverscript');
    for (const old of ['does not fund this lock when This compiled SilverScript is selected', 'does not fund this compiled lock', 'stays closed for this compiled choice', 'That selection does not post that script.', 'Deploy on Kaspa does not fund this script from this page']) {
      expect(indicesOf(SRC, old)).toEqual([]);
    }
  });

  it('keeps a DSL sketch from claiming a SilverScript redeem fund', () => {
    expect(indicesOf(SRC, 'funded as its own redeem script')).toEqual([]);
    expect(indicesOf(SRC, 'This sketch does not post a redeem script')).toEqual([]);
    expect(indicesOf(SRC, 'This compiled SilverScript stays closed')).toEqual([]);
    const pick = indicesOf(SRC, 'Deploy funds the release condition you select there.');
    expect(pick).toHaveLength(1);
    expect(branchAt(pick[0])).toBe('covex-dsl');
  });

  it('surfaces the compiler diagnostic the backend now returns', () => {
    // A rejected SilverScript source is the author's own, and silverc already
    // said which line. The panel must render that message, not swallow it.
    expect(SRC).toMatch(/compiler_message/);
    expect(SRC).toMatch(/formatCompileError\(diagnostic/);
  });
});
