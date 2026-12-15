import { describe, it, expect } from 'vitest';
import {
  covenantIdArg,
  covenantIdCandidates,
  normalizeSearchTerm,
  looksLikeCovenantId,
  isBareTxHash,
  isScriptAddress,
} from '../covenantId.js';

// THE INDEX STORES COVENANT IDS IN TWO SHAPES AND /covenants/<id> IS AN EXACT MATCH.
// Guessing one shape is a 404 for whichever covenants use the other, and two surfaces
// guessed in OPPOSITE directions:
//
//   - Explorer search rewrote every bare 64-hex paste to '<hash>:0'. Measured on the
//     live index, 96 to 98 of every 100 funded rows carry the BARE id, so searching a
//     covenant's own txid failed for nearly all of them while pasting that covenant's
//     URL worked, because the URL path returned the id unmodified.
//   - RecoveryKitModal STRIPPED ':0' before linking to /recover, so the break-glass
//     page said "Covenant not found" for a covenant whose kit was open on screen.
//
// These tests pin the shared answer: never rewrite, enumerate.

const BARE = 'c23935a160c343032cf209c7e07ee6e3c5211ed56919e479b34c07d149989c08';
const SUFFIXED = '19af318729e54aa9da3cdac7998daa99702f8131bf8bd0a793bf608c60672dd5';

describe('normalizeSearchTerm', () => {
  it('NEVER appends an outpoint suffix to a bare tx hash', () => {
    // The single line that broke txid search. A regression here is invisible in the
    // UI until someone pastes a hash, so it is pinned by value, not by shape.
    expect(normalizeSearchTerm(BARE)).toBe(BARE);
    expect(normalizeSearchTerm(BARE)).not.toContain(':');
  });

  it('lowercases a bare hash so a copied uppercase id still matches', () => {
    expect(normalizeSearchTerm(BARE.toUpperCase())).toBe(BARE);
  });

  it('pulls the covenant id out of a pasted covenant URL, suffix intact', () => {
    expect(normalizeSearchTerm(`https://covex.studio/covenant/${SUFFIXED}%3A0`)).toBe(`${SUFFIXED}:0`);
    expect(normalizeSearchTerm(`https://covex.studio/covenant/${BARE}`)).toBe(BARE);
  });

  it('pulls a keyword out of a pasted search URL', () => {
    expect(normalizeSearchTerm('https://covex.studio/?search=vesting')).toBe('vesting');
    expect(normalizeSearchTerm('https://covex.studio/?q=escrow')).toBe('escrow');
  });

  it('passes an address, a name and a keyword through untouched', () => {
    expect(normalizeSearchTerm('  kaspa:qpz2abc  ')).toBe('kaspa:qpz2abc');
    expect(normalizeSearchTerm('covenant.kas')).toBe('covenant.kas');
    expect(normalizeSearchTerm('vesting')).toBe('vesting');
  });

  it('survives junk without throwing', () => {
    expect(normalizeSearchTerm(null)).toBe('');
    expect(normalizeSearchTerm(undefined)).toBe('');
    expect(normalizeSearchTerm('http://[not a url')).toBe('http://[not a url');
  });
});

describe('covenantIdCandidates', () => {
  it('tries a bare hash FIRST, then the outpoint shape', () => {
    // Order matters: the bare id is what the overwhelming majority of rows use, so
    // it must not cost a wasted round trip on the common case.
    expect(covenantIdCandidates(BARE)).toEqual([BARE, `${BARE}:0`]);
  });

  it('tries an explicit :0 outpoint FIRST, then the bare hash', () => {
    expect(covenantIdCandidates(`${SUFFIXED}:0`)).toEqual([`${SUFFIXED}:0`, SUFFIXED]);
  });

  it('always offers both shapes, whichever way the caller spelled it', () => {
    for (const term of [BARE, `${BARE}:0`]) {
      const got = covenantIdCandidates(term);
      expect(got).toContain(BARE);
      expect(got).toContain(`${BARE}:0`);
    }
  });

  it('NEVER strips a non-zero output index', () => {
    // Dropping ':3' would address a different outpoint entirely, which is a wrong
    // answer rather than a miss. A miss is recoverable; a wrong covenant is not.
    expect(covenantIdCandidates(`${BARE}:3`)).toEqual([`${BARE}:3`]);
    expect(covenantIdCandidates(`${BARE}:12`)).toEqual([`${BARE}:12`]);
  });

  it('lowercases hex so an uppercase paste resolves', () => {
    expect(covenantIdCandidates(BARE.toUpperCase())).toEqual([BARE, `${BARE}:0`]);
  });

  it('leaves anything that is not a tx reference alone', () => {
    expect(covenantIdCandidates('kaspa:qpz2abc')).toEqual(['kaspa:qpz2abc']);
    expect(covenantIdCandidates('not-a-hash')).toEqual(['not-a-hash']);
    expect(covenantIdCandidates('')).toEqual([]);
    expect(covenantIdCandidates(null)).toEqual([]);
  });
});

// THE ARGUMENT A HANDLER WAS ACTUALLY GIVEN.
//
// /recover's "Look up" button was bound as onClick={lookup}, so the handler's first
// argument was the React synthetic click event. String(event) is "[object Object]",
// which is a perfectly good non-empty string, so the guard `String(idArg ?? txid)`
// accepted it, the page requested /covenants/%5Bobject%20Object%5D and answered
// "Covenant not found" for a covenant holding real KAS. Pressing Enter in the same
// field with the same value worked, which is what made it look like a dead button
// rather than a broken one.
describe('covenantIdArg', () => {
  // Anything shaped like the event a bare-bound handler receives. The real synthetic
  // event has dozens of fields; every one of them stringifies to "[object Object]".
  const clickEvent = { type: 'click', target: {}, preventDefault() {}, nativeEvent: {} };

  it('ignores a click event and falls back to the field value', () => {
    expect(covenantIdArg(clickEvent, BARE)).toBe(BARE);
    // The exact failure the live page shipped, spelled out so it cannot come back.
    expect(covenantIdArg(clickEvent, BARE)).not.toContain('[object');
  });

  it('ignores every other non-id argument shape', () => {
    for (const junk of [undefined, null, {}, [], true, false, () => {}]) {
      expect(covenantIdArg(junk, BARE)).toBe(BARE);
    }
  });

  it('uses a real id argument when it is given one', () => {
    expect(covenantIdArg(BARE, 'ignored')).toBe(BARE);
    expect(covenantIdArg(`  ${SUFFIXED}:0  `, 'ignored')).toBe(`${SUFFIXED}:0`);
  });

  it('is empty when neither the argument nor the fallback is usable', () => {
    expect(covenantIdArg(clickEvent, '')).toBe('');
    expect(covenantIdArg(undefined, null)).toBe('');
    expect(covenantIdArg(clickEvent, '   ')).toBe('');
  });
});

// A COVENANT'S OWN ADDRESS IS A SCRIPT ADDRESS, AND THE EXPLORER HANDS IT OUT.
//
// The copy button on an explorer card copies the covenant's P2SH address
// (kaspa:ppwn9mz7...drppm5 on the first card, holding 125,558,932.28 KAS). Pasting
// that back into the search box beside it answered "No covenants found for wallet:
// kaspa:ppwn9mz7ht2p...drppm5" and advised searching by an address instead, which is
// exactly what had just been done. The search sent it as creator=, and creator_addr
// only ever holds a P2PK wallet (crawler_creator_addr writes "" for anything else),
// so the query could not match one row. The same covenant resolved by txid at once.
describe('isScriptAddress', () => {
  // Verbatim from the clipboard, so a regression is caught on the real string.
  const COVENANT = 'kaspa:ppwn9mz7ht2p8w8mqtafvuw0sslqff7svk0e5j5vterutxwd3gmygnqdrppm5';
  const WALLET = 'kaspa:qwdv6p9m3x2c7v8b4n5k6j7h8g9f0d1s2a3z4x5c6v7b8n9m0jrhjs5s8e';

  it('separates a covenant script address from a wallet address', () => {
    // The version byte rides in the leading bech32 character: ScriptHash starts 'p',
    // PubKey and PubKeyECDSA both start 'q'.
    expect(isScriptAddress(COVENANT)).toBe(true);
    expect(isScriptAddress(WALLET)).toBe(false);
    expect(isScriptAddress('kaspa:qpz2abc')).toBe(false);
  });

  it('reads the same shape on the other network prefixes', () => {
    expect(isScriptAddress('kaspatest:ppwn9mz7ht2p8w8mq')).toBe(true);
    expect(isScriptAddress('kaspatest:qpz2abc')).toBe(false);
  });

  it('says no to everything that is not a Kaspa address', () => {
    for (const other of [BARE, `${BARE}:0`, 'covenant.kas', 'vesting', '', null, undefined, {}]) {
      expect(isScriptAddress(other)).toBe(false);
    }
  });

  it('tolerates the whitespace a paste carries', () => {
    expect(isScriptAddress(`  ${COVENANT}  `)).toBe(true);
  });
});

describe('looksLikeCovenantId / isBareTxHash', () => {
  it('recognises both stored shapes as ids', () => {
    expect(looksLikeCovenantId(BARE)).toBe(true);
    expect(looksLikeCovenantId(`${BARE}:0`)).toBe(true);
  });

  it('does not treat a plain keyword as an id', () => {
    expect(looksLikeCovenantId('vesting')).toBe(false);
    expect(looksLikeCovenantId('covenant.kas')).toBe(false);
  });

  it('rejects a hash of the wrong length', () => {
    expect(isBareTxHash(BARE.slice(0, 63))).toBe(false);
    expect(isBareTxHash(`${BARE}aa`)).toBe(false);
    expect(isBareTxHash('zz'.repeat(32))).toBe(false);
  });
});
