import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// The Build page's compile panel prints POST /api/compile verbatim (script_hex,
// payload_hex) and then explains those bytes underneath. The explanation drifted
// off the bytes: it called the value "the aa20...87 the payload begins with",
// which is the P2SH LOCK, while the payload printed two rows above it is the
// bare aa20 metadata marker followed by the compiled script and nothing else
// (backend/src/compiler.rs builds exactly that; signer.rs calls the deploy it
// feeds DECORATIVE for the same reason). So the panel told a visitor that 16
// bytes ending in 7551 were a 35-byte commitment: the 20 announces a 32-byte
// push that never arrives, and there is no 87 anywhere in the string. Reading a
// commitment onto metadata that commits to nothing is the one claim this surface
// must never make.
//
// The rule graded here is the bytes, not the sentence: every aa20-shaped byte
// string the note attributes to the payload must actually be a prefix of a
// payload the compiler returns. Pinning the old wording would rot at the next
// rewrite (AGENTS.md rule 6b); this survives one.

const TERMINAL_SRC = readFileSync(new URL('../SilverTerminal.jsx', import.meta.url), 'utf8');

// A real POST https://covex.studio/api/compile response (2026-08-15) for the
// editor's own placeholder covenant. payload_hex is 'aa20' + script_hex.
const COMPILED = {
  script_hex: '00009c6900009c697600a2697551',
  payload_hex: 'aa2000009c6900009c697600a2697551',
};

/** Rendered copy only: comments are not a trust surface, so drop them, then
 *  take the <p> blocks and reduce each to the text a visitor actually reads. */
function renderedParagraphs(src) {
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, ' ');
  return [...noComments.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map((m) =>
    m[1]
      .replace(/\{'([^']*)'\}/g, '$1') // {' '} and other JSX string literals
      .replace(/<[^>]*>/g, ' ') // <span> chrome
      .replace(/\{[^}]*\}/g, ' ') // any remaining JSX expression
      .replace(/\s+/g, ' ')
      .trim()
  );
}

const PARAGRAPHS = renderedParagraphs(TERMINAL_SRC);

// Sentence granularity, because attribution is what makes the claim true or
// false: 'aa20...87' is honest about the lock and a lie about the payload.
// '...' is never followed by whitespace, so it never splits a byte shape.
const PAYLOAD_SENTENCES = PARAGRAPHS.flatMap((p) => p.split(/(?<=\.)\s+/)).filter((s) =>
  /payload/i.test(s)
);

const BYTE_SHAPE = /aa2[0-3](?:\.\.\.|[0-9a-f])*/gi;

/** 'aa20' and 'aa20...87' as the byte claims they are: a prefix, with '...'
 *  standing for any run of hex. */
function shapeMatchesPayload(shape, payloadHex) {
  const parts = shape.toLowerCase().split('...'); // hex only, nothing to escape
  return new RegExp(`^${parts.join('[0-9a-f]*')}`).test(payloadHex);
}

describe('the compile panel note vs the payload it explains', () => {
  it('grades something real: the note is still there and still names the lock', () => {
    expect(PAYLOAD_SENTENCES.length).toBeGreaterThan(0);
    const prose = PARAGRAPHS.join(' ');
    expect(prose).toMatch(/P2SH commitment/);
    expect(prose).toMatch(/Kaspa consensus/);
    // and it still shows the reader a byte shape, so the rule below has input
    expect(PAYLOAD_SENTENCES.join(' ').match(BYTE_SHAPE)?.length ?? 0).toBeGreaterThan(0);
  });

  it('states the shape the compiler actually returns', () => {
    expect(COMPILED.payload_hex).toBe(`aa20${COMPILED.script_hex}`);
    expect(COMPILED.payload_hex.endsWith('87')).toBe(false);
    // the 20 asks for 32 bytes of hash; what follows the marker is the script
    expect(COMPILED.script_hex.length / 2).not.toBe(32);
  });

  it('claims no byte shape for the payload that the payload does not have', () => {
    const lies = [];
    for (const sentence of PAYLOAD_SENTENCES) {
      for (const shape of sentence.match(BYTE_SHAPE) ?? []) {
        if (!shapeMatchesPayload(shape, COMPILED.payload_hex)) {
          lies.push(`"${shape}" is not the payload (${COMPILED.payload_hex}): ${sentence}`);
        }
      }
    }
    expect(lies).toEqual([]);
  });
});
