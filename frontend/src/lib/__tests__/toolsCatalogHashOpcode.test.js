import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LOGIC_PRIMITIVES } from '../tools-catalog.js';

// THE PALETTE COPY AND THE REDEEM BUILDER MUST NAME THE SAME HASH.
//
// The hashlock one-liner said "Reveal a SHA256 preimage" while
// backend/src/covenant_builder.rs redeem_hashlock emits OpBlake2b, the decompiler states the
// condition as blake2b256(P) == hash, and covenantProfile.js reads the same opcode. The catalog
// was the only surface claiming SHA256, and it is public copy on a money surface: a reader who
// trusts it hashes their secret with the wrong function, commits a hash nothing will ever match,
// and cannot spend their own covenant. Nobody notices until a real claim fails.
//
// The trap is that SHA256 is not wrong everywhere. redeem_routed_htlc genuinely emits OpSHA256,
// deliberately, so the same preimage can gate hops on chains whose scripting hashes with SHA256.
// So this cannot be a repo-wide grep for the string; it has to compare each palette entry against
// the specific builder it describes.
//
// Read from source rather than restated here: a constant copied into this file would drift with
// the copy it is supposed to grade.

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const exists = (rel) => existsSync(fileURLToPath(new URL(rel, import.meta.url)));

const BUILDER_REL = '../../../../backend/src/covenant_builder.rs';

// Which builder each hash-gated palette entry actually deploys.
const HASH_GATED = [
  { id: 'hashlock', fn: 'redeem_hashlock' },
  { id: 'htlc', fn: 'redeem_htlc' },
];

// The one-liner may say nothing about the hash. If it says something, it must be this.
const VOCABULARY = {
  OpBlake2b: { name: 'blake2b', wrong: /sha[-\s]?256/i },
  OpSHA256: { name: 'SHA256', wrong: /blake2b/i },
};

const HASH_OP = /^Op(Blake2b|SHA256)$/;
const NAMES_A_HASH = /blake2b|sha[-\s]?256/i;

/** Slice one `pub fn` out of the builder source, up to its column-zero closing brace. */
function builderBody(src, fnName) {
  const start = src.indexOf(`pub fn ${fnName}(`);
  if (start < 0) return null;
  const end = src.indexOf('\n}\n', start);
  return end < 0 ? null : src.slice(start, end + 2);
}

/** The hash opcodes that body pushes into the redeem script, in emission order. */
function hashOpsEmitted(body) {
  return [...body.matchAll(/\.add_op\((Op[A-Za-z0-9]+)\)/g)]
    .map((m) => m[1])
    .filter((op) => HASH_OP.test(op));
}

const primitive = (id) => LOGIC_PRIMITIVES.find((p) => p.id === id);

describe('tools palette copy vs the opcode the redeem builder emits', () => {
  it('can read the builder source, so an unreadable file cannot read as agreement', () => {
    // Rule 7 shape: a comparison missing one of its two sides has proven nothing, and "proved
    // nothing" must never look like "the copy is accurate".
    expect(
      exists(BUILDER_REL),
      'CANNOT VERIFY: backend/src/covenant_builder.rs was not found, so the hash the palette ' +
        'tells a customer to use cannot be compared with the hash the redeem script enforces.'
    ).toBe(true);
    expect(read(BUILDER_REL).length).toBeGreaterThan(1000);
  });

  it('extracts a hash opcode it can see, including SHA256, so a blind matcher cannot pass', () => {
    // Non-vacuity with teeth. redeem_routed_htlc is the one builder here that emits OpSHA256 on
    // purpose; if the extractor could not see SHA256 at all, every assertion below would pass by
    // being unable to look, which is exactly how the SHA256 claim survived in the first place.
    const src = read(BUILDER_REL).replace(/\r\n/g, '\n');
    const routed = builderBody(src, 'redeem_routed_htlc');
    expect(routed, 'redeem_routed_htlc not found in the builder source').not.toBeNull();
    expect(hashOpsEmitted(routed)).toEqual(['OpSHA256']);

    const hashlock = builderBody(src, 'redeem_hashlock');
    expect(hashlock, 'redeem_hashlock not found in the builder source').not.toBeNull();
    // A slice that ran past its own function would swallow neighbouring builders and see their
    // opcodes too, so bound it: this is one function, and it builds a script.
    expect(hashlock).toContain('ScriptBuilder::new()');
    expect(hashlock.length).toBeLessThan(4000);
  });

  it.each(HASH_GATED)('$id: the builder emits exactly one hash opcode', ({ fn }) => {
    const src = read(BUILDER_REL).replace(/\r\n/g, '\n');
    const body = builderBody(src, fn);
    expect(body, `${fn} not found in the builder source`).not.toBeNull();
    // Exactly one: a builder with two hash opcodes, or none, means the mapping in HASH_GATED has
    // gone stale and the copy below is being graded against the wrong script.
    expect(hashOpsEmitted(body).length, `${fn} hash opcodes: ${hashOpsEmitted(body).join(', ')}`)
      .toBe(1);
  });

  it.each(HASH_GATED)('$id: the palette never names a hash the script does not use', ({ id, fn }) => {
    const src = read(BUILDER_REL).replace(/\r\n/g, '\n');
    const [op] = hashOpsEmitted(builderBody(src, fn));
    const entry = primitive(id);
    expect(entry, `LOGIC_PRIMITIVES has no ${id} entry`).toBeTruthy();

    const { name, wrong } = VOCABULARY[op];
    expect(
      entry.oneLiner,
      `HASH MISMATCH: the ${id} palette copy names a hash that ${fn} does not emit. The script ` +
        `runs ${op}, so the preimage a customer must reveal is the ${name} one. The copy reads: ` +
        `"${entry.oneLiner}". Copy that names the wrong hash is unspendable-funds copy.`
    ).not.toMatch(wrong);
  });

  it('hashlock states the algorithm, because a preimage cannot be computed without it', () => {
    // Silence is tolerable for htlc, whose one-liner talks about branches rather than hashing.
    // It is not tolerable here: hashlock's whole spend condition IS the hash, and the palette is
    // where a creator meets it first.
    expect(primitive('hashlock').oneLiner).toMatch(/blake2b/i);
  });

  it('no other primitive names a hash algorithm without being pinned to a builder', () => {
    // A new palette entry that describes a hash is only safe once HASH_GATED names the builder it
    // deploys. Until then this fails rather than letting unchecked copy onto a money surface.
    const pinned = new Set(HASH_GATED.map((h) => h.id));
    const unpinned = LOGIC_PRIMITIVES.filter(
      (p) => NAMES_A_HASH.test(p.oneLiner) && !pinned.has(p.id)
    ).map((p) => p.id);
    expect(
      unpinned,
      `these primitives name a hash algorithm with no builder pinned in HASH_GATED: ` +
        `${unpinned.join(', ')}`
    ).toEqual([]);
  });
});
