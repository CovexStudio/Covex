import { describe, it, expect } from 'vitest';
import {
  RESOLUTION_PREFIX,
  MINIMAL_COVENANT,
  hasCovenantBlock,
  declaredResolution,
  declaredKey,
  stripResolution,
  setResolution,
} from '../silverSource.js';

// The injector's contract is the backend's parser, byte for byte:
// backend/src/compiler.rs parse_dsl reads ';; ── Resolution: <Word>' (literal
// U+2500 box-drawing prefix, first word only) and ';; Key:'. The proof word and
// its ';; Verifier:' directive were deleted from both sides on 2026-09-07.
// These tests mirror that regex so a drift on either side goes red here.
const BACKEND_RESOLUTION_RE = /;; ── Resolution:\s*(.+?)(?:\s|$)/;

describe('the resolution directive grammar', () => {
  it('uses box-drawing characters, never em or en dashes', () => {
    expect(RESOLUTION_PREFIX).toContain('──');
    // Reference the dash code points (not the literal glyphs) so this test file
    // itself stays byte-clean under the strict em-dash gate.
    const EM_DASH = String.fromCharCode(0x2014);
    const EN_DASH = String.fromCharCode(0x2013);
    expect(RESOLUTION_PREFIX.includes(EM_DASH)).toBe(false);
    expect(RESOLUTION_PREFIX.includes(EN_DASH)).toBe(false);
  });

  it('oracle injection parses as oracle under the backend regex', () => {
    const out = setResolution(MINIMAL_COVENANT, 'oracle');
    const m = BACKEND_RESOLUTION_RE.exec(out);
    expect(m).toBeTruthy();
    const word = m[1].toLowerCase();
    expect(word.includes('zk')).toBe(false);
    expect(word.includes('custom')).toBe(false);
    expect(declaredResolution(out)).toBe('oracle');
  });

  it('has no proof mode left to inject, on either side of the parser', () => {
    // parse_dsl no longer recognises a proof word, so a source that declared one would
    // compile to plain oracle resolution while claiming otherwise. Asserted rather than
    // deleted: this is the drift the whole file exists to catch.
    const out = setResolution(MINIMAL_COVENANT, 'zk');
    expect(declaredResolution(out)).toBe('oracle');
    expect(out).not.toContain(';; Verifier:');
  });
});

describe('setResolution', () => {
  it('injects directly under the covenant opening brace', () => {
    const out = setResolution(MINIMAL_COVENANT, 'oracle', 'aabbcc');
    const lines = out.split('\n');
    expect(lines[0]).toMatch(/Covenant \w+ \{/);
    expect(lines[1]).toContain(RESOLUTION_PREFIX);
    expect(lines[2]).toBe('  ;; Key: aabbcc');
  });

  it('scaffolds an empty editor so the result always compiles', () => {
    const out = setResolution('', 'oracle');
    expect(hasCovenantBlock(out)).toBe(true);
    // parse_outcomes bails on zero Outcome branches; the scaffold carries one.
    expect(out).toMatch(/Outcome::\w+\s*=>/);
    expect(out).toMatch(/VerifyPayout\(\s*\w+\s*,\s*\w+\s*,\s*\w+\s*\)/);
  });

  it('replaces an existing directive instead of stacking a second one', () => {
    const once = setResolution(MINIMAL_COVENANT, 'oracle', 'k1');
    const twice = setResolution(once, 'oracle', 'k2');
    expect(twice.match(/;; ── Resolution:/g)).toHaveLength(1);
    expect(twice.match(/;; Key:/g)).toHaveLength(1);
    expect(declaredResolution(twice)).toBe('oracle');
    expect(declaredKey(twice)).toBe('k2');
  });

  it('mode null removes every managed directive line', () => {
    const on = setResolution(MINIMAL_COVENANT, 'oracle', 'k1');
    const off = setResolution(on, null);
    expect(declaredResolution(off)).toBe(null);
    expect(off).not.toContain(';; Key:');
    expect(off).not.toContain(RESOLUTION_PREFIX);
    // The covenant itself survives the removal.
    expect(off).toContain('Covenant MyCovenant {');
    expect(off).toMatch(/Outcome::Released/);
  });

  it('omits the Key line when no key is given', () => {
    expect(setResolution(MINIMAL_COVENANT, 'oracle')).not.toContain(';; Key:');
  });

  it('preserves user code outside the managed lines', () => {
    const custom = `Covenant Escrow2 {
  fee: 1
  Outcome::Delivered => { VerifyPayout(treasury, seller, locked) }
  Outcome::Refunded => { VerifyPayout(treasury, buyer, locked) }
}`;
    const roundTripped = setResolution(setResolution(custom, 'oracle', 'k'), null);
    expect(roundTripped.replace(/\s+/g, ' ')).toBe(custom.replace(/\s+/g, ' '));
  });
});

describe('stripResolution and readers', () => {
  it('reads back the key verbatim', () => {
    expect(declaredKey(setResolution('', 'oracle', 'deadbeef'))).toBe('deadbeef');
  });

  it('stripResolution is a no-op on a source without directives', () => {
    expect(stripResolution(MINIMAL_COVENANT)).toBe(MINIMAL_COVENANT);
  });
});

describe('the scaffold', () => {
  it('passes VerifyPayout three distinct identifiers (compiler argument order)', () => {
    const calls = [...MINIMAL_COVENANT.matchAll(/VerifyPayout\(\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*\)/g)];
    expect(calls.length).toBeGreaterThan(0);
    for (const [, src, recipient, amount] of calls) {
      expect(src).not.toBe(amount);
      expect(src).not.toBe(recipient);
      expect(recipient).not.toBe(amount);
    }
  });

  it('carries no chance-cluster vocabulary', () => {
    const CHANCE_NOUN = new RegExp(`\\b${'po' + 't'}s?\\b`, 'i');
    expect(MINIMAL_COVENANT).not.toMatch(CHANCE_NOUN);
  });
});

describe('Add Oracle refuses to write into a source it cannot write into', () => {
  // THE PATH A VISITOR ACTUALLY TAKES. The language reference is the first card in the
  // sidebar, so they copy a SilverScript snippet into the editor and then reach for the
  // switch directly below it. hasCovenantBlock only matches `Covenant <Name> {`, so a
  // SilverScript buffer never matched, and setResolution PREPENDED the whole DSL scaffold
  // above the author's own contract. The result parsed as neither language, and
  // declaredResolution then found the directive and painted the switch ON: the page
  // reported a resolver its author never wrote, on a covenant that could no longer compile.
  const SILVERSCRIPT = [
    'pragma silverscript ^0.1.0;',
    '',
    'contract Vault() {',
    '    entry release() {',
    '        require(tx.outputs.length == 1);',
    '    }',
    '}',
    '',
  ].join('\n');

  it('returns a SilverScript buffer byte for byte unchanged', () => {
    const out = setResolution(SILVERSCRIPT, 'oracle', { keys: ['abc'], threshold: 1 });
    expect(out).toBe(SILVERSCRIPT);
  });

  it('staples no DSL scaffold above the author source', () => {
    const out = setResolution(SILVERSCRIPT, 'oracle', { keys: ['abc'], threshold: 1 });
    expect(out).not.toContain('Covenant MyCovenant');
    expect(out).not.toContain(RESOLUTION_PREFIX);
  });

  it('leaves the switch reading OFF, because nothing was declared', () => {
    const out = setResolution(SILVERSCRIPT, 'oracle', { keys: ['abc'], threshold: 1 });
    expect(declaredResolution(out)).toBeNull();
  });

  it('still scaffolds an EMPTY editor, which is what that branch is for', () => {
    // Non-vacuity for the three above: the refusal must be about having nowhere to write,
    // not about having stopped writing at all.
    const out = setResolution('', 'oracle', { keys: ['abc'], threshold: 1 });
    expect(out).toContain('Covenant MyCovenant');
    expect(declaredResolution(out)).toBe('oracle');
  });

  it('still writes the directive into a real Covex DSL buffer', () => {
    const dsl = 'Covenant X {\n  fee: 0\n}';
    const out = setResolution(dsl, 'oracle', { keys: ['abc'] });
    expect(declaredResolution(out)).toBe('oracle');
    expect(out).toContain('abc');
  });
});

describe('Oracle metadata edits preserve the rest of the draft', () => {
  it('retains the original blank lines, indentation and CRLF', () => {
    const source = ';; Game: custom\r\n\r\n  Covenant Name {\r\n \r\n    fee: 0\r\n  }\r\n';
    const changed = setResolution(source, 'oracle', '01'.repeat(32));
    expect(changed).toContain('  Covenant Name {\r\n    ;; ── Resolution: Oracle (metadata only)\r\n');
    expect(setResolution(changed, null)).toBe(source);
  });
  it('cannot turn the rest of a one-line body into a comment', () => {
    const out = setResolution('Covenant Draft { fee: 0 }','oracle');
    expect(out).toMatch(/\n fee: 0 }$/);
  });
  it('does not edit a comment, foreign contract or multiple blocks', () => {
    for (const draft of ['// Covenant X {', 'pragma silverscript ^0.1.0;\n// Covenant X {\n;; Key: untouched', 'Covenant X {}\nCovenant Y {}']) {
      expect(setResolution(draft, 'oracle')).toBe(draft);
      expect(setResolution(draft, null)).toBe(draft);
    }
  });
});
