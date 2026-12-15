// Details explainer regression (details stream, owner t298u t300u, 2026-12-10). The 16 ideas from
// the Studio gap audit (gap-audit-1210/contracts), each compiled on the pinned silverc. For every
// one the Details words must state the key facts the code really enforces, read from the parsed
// source and checked against the compiled script, and never claim "anyone" where a signature,
// signed message or proof is needed.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { extractSpec, summarize, creatorNote } from '../extract.js';
import { analyze } from '../analyze.js';
import { entryGates, decodeScript } from '../scriptOps.js';
import { parse } from '../silverParse.js';
import { buildEventDetails, ctorText } from '../../platform/eventDetails.js';

const FIX = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/gapContracts1210.json'), 'utf8'));
const spec = (k) => extractSpec(FIX[k].source, { compiled: FIX[k].compiled });
const entry = (k, n) => spec(k).entries.find((e) => e.name === n);
const ANYONE = /Anyone can send this\. No key is needed/;

describe('every gap contract parses and its compiled script splits by entry', () => {
  for (const [k, f] of Object.entries(FIX)) {
    it(k, () => {
      const c = parse(f.source);
      expect(c.errors).toEqual([]);
      expect(decodeScript(f.compiled.script_hex)).not.toBeNull();
      const g = entryGates(f.compiled.script_hex, f.compiled.entries);
      expect(Object.keys(g).sort()).toEqual(Object.keys(f.compiled.entries).sort());
      const a = analyze(f.source, { gates: g });
      for (const e of Object.values(a.entries)) expect(e.script.agrees).toBe(true);
    });
  }
});

describe('key facts per contract', () => {
  it('01 escrow: release needs both buyer and seller, arbitrate pays one of them, reclaim waits', () => {
    const r = entry('01_escrow', 'release');
    expect(r.gate).toBe('sig');
    expect(r.who).toBe('Needs signatures from the buyer key and the seller key.');
    expect(r.signer_keys).toEqual(['buyer', 'seller']);
    expect(r.script.sig).toBe(2);
    const a = entry('01_escrow', 'arbitrate');
    expect(a.who).toBe('Needs a signature from the arbiter key.');
    expect(a.effect.join('; ')).toMatch(/output 0 pays the seller key or the buyer key, depending on to seller/);
    const c = entry('01_escrow', 'reclaim');
    expect(c.who).toBe('Needs a signature from the buyer key.');
    expect(c.when.join(' ')).toMatch(/network clock reaches timeout/);
    expect(c.script.locktime).toBe(1);
  });
  it('02 vesting: the beneficiary signs and the rest continues the covenant', () => {
    const c = entry('02_vesting', 'claim');
    expect(c.who).toBe('Needs a signature from the beneficiary key.');
    expect(c.effect.join('; ')).toMatch(/output 1 continues the covenant with taken = taken \+ amount/);
    expect(c.effect.join('; ')).toMatch(/output 0 pays the beneficiary/);
  });
  it('03 subscription: pull is keyless behind a coin age lock and relocks the same script', () => {
    const p = entry('03_subscription', 'pull');
    expect(p.gate).toBe('open');
    expect(p.when.join(' ')).toMatch(/waited period/);
    expect(p.effect.join('; ')).toMatch(/output 1 is locked by this same script again/);
    expect(p.script.sequence).toBe(1);
    expect(entry('03_subscription', 'cancel').who).toBe('Needs a signature from the subscriber key.');
  });
  it('04 treasury: a threshold of signatures, never anyone', () => {
    const s = entry('04_treasury', 'spend');
    expect(s.gate).toBe('threshold');
    expect(s.keyless).toBe(false);
    expect(s.who).not.toMatch(/Anyone/);
    expect(s.who).toBe('Needs valid signatures from at least as many of the 5 keys in the keys list as the value needed sets.');
    expect(s.threshold).toMatchObject({ need: null, need_code: 'needed', total: 5, list: 'keys' });
    expect(s.script.sig).toBe(5);
    expect(summarize(spec('04_treasury')).join(' ')).toMatch(/1 needs several signatures \(spend\)/);
  });
  it('04 treasury in an event: the deployed threshold value is filled in, and each key shows on its own', () => {
    const f = FIX['04_treasury'];
    const keys = Array.from({ length: 5 }, (_, i) => ({ kind: 'bytes', value: String(i + 1).repeat(64) }));
    const project = { id: 'e', record: { name: 'T', contracts: [{ name: 'Treasury', source: f.source, ctor_args: [{ kind: 'array', value: keys }, { kind: 'int', value: 3 }] }] }, compiled: { Treasury: f.compiled } };
    const d = buildEventDetails(project);
    const c = d.contracts[0];
    expect(c.entries[0].who).toBe('Needs valid signatures from at least 3 of the 5 keys in the keys list (needed is 3).');
    expect(c.entries[0].label).toBe('Needs several signatures');
    expect(c.ctor[0].items).toHaveLength(5);
    expect(c.ctor[0].items[0]).toMatchObject({ text: '1'.repeat(64), hex: true });
    expect(c.entries[0].script).toBe('The compiled script of this entry makes 5 signature checks.');
  });
  it('05 bracket: the referee signs a message about the game, not a price', () => {
    const r = entry('05_bracket', 'report');
    expect(r.gate).toBe('signed-data');
    expect(r.who).toMatch(/must carry a message signed by the referee key, covering game, winner slot and alive/);
    expect(r.oracle_keys).toEqual(['referee']);
    expect(summarize(spec('05_bracket')).join(' ')).not.toMatch(/price/i);
    expect(entry('05_bracket', 'payout').gate).toBe('open');
  });
  it('06 collectible: only the holder moves it, burn ends it', () => {
    expect(entry('06_nft', 'transfer').who).toBe('Needs a signature from the owner key.');
    const b = entry('06_nft', 'burn');
    expect(b.ends).toBe(true);
    expect(b.signer_keys).toEqual(['owner']);
  });
  it('07 crowdfund and pledge: pot paths are keyless with a deadline, a pledge refund needs the backer', () => {
    expect(entry('07_crowdfund', 'pledge').gate).toBe('open');
    expect(entry('07_crowdfund', 'success').when.join(' ')).toMatch(/network clock reaches deadline/);
    const r = entry('07b_pledge', 'refund');
    expect(r.who).toBe('Needs a signature from the backer key.');
    expect(r.when.join(' ')).toMatch(/deadline/);
  });
  it('08 lottery: a commit the sender supplies is not a gate', () => {
    expect(entry('08_lottery', 'reveal').gate).toBe('open');
    expect(entry('08_lottery', 'draw').when.join(' ')).toMatch(/network clock reaches reveal/);
  });
  it('09 English auction: an outbid refunds the previous bidder', () => {
    const o = entry('09_english', 'outbid');
    expect(o.gate).toBe('open');
    expect(o.effect.join('; ')).toMatch(/output 1 pays the bidder/);
  });
  it('10 sealed bid: the bidder signs and shows data matching the sealed hash', () => {
    expect(entry('10_sealed', 'reveal').who).toBe('Needs a signature from the bidder key. It must also show data whose hash equals the stored sealed.');
  });
  it('11 market: two signed messages from the three signers, never a price round', () => {
    const r = entry('11_market', 'resolve');
    expect(r.gate).toBe('signed-data');
    expect(r.who).toMatch(/2 messages, each signed by the o1 key, the o2 key or the o3 key \(the sender picks which key\), covering outcome/);
    expect(r.script.msgsig).toBe(2);
    expect(summarize(spec('11_market')).join(' ')).not.toMatch(/price round/);
  });
  it('12 hidden state: whose turn it is decides the key, and a Merkle path is checked', () => {
    expect(entry('12_hidden', 'answer').who).toBe('Needs a signature from the p2 key or the p1 key, depending on turn. It must also carry a Merkle proof against the stored b2 or the stored b1, depending on turn.');
  });
  it('13 DAO: a key the sender names counts only with a Merkle proof of membership', () => {
    const v = entry('13_dao', 'vote');
    expect(v.gate).toBe('member');
    expect(v.keyless).toBe(false);
    expect(v.who).toBe('Needs a signature from a key the sender names, and a Merkle proof that this key belongs to the set committed in members root.');
    expect(entry('13_dao', 'execute').gate).toBe('open');
  });
  it('14 rain cover: the station signs rainfall data, and the payee depends on it', () => {
    const c = entry('14_insurance', 'claim');
    expect(c.who).toMatch(/message signed by the station key, covering day and mm/);
    expect(c.who).not.toMatch(/price/i);
    expect(c.effect.join('; ')).toMatch(/output 0 pays the insurer key or the farmer key, depending on mm and threshold mm/);
    expect(entry('14_insurance', 'expire').who).toBe('Needs a signature from the insurer key.');
  });
  it('15 spawner: one spend makes two coins of the same covenant', () => {
    const s = entry('15_spawner', 'split');
    expect(s.effect.join('; ')).toMatch(/makes 2 coins of this same covenant \(outputs a and b\)/);
  });
  it('16 Groth16 gate: a proof is required, not anyone', () => {
    const p = entry('16_zk', 'prove');
    expect(p.gate).toBe('proof');
    expect(p.who).toBe('Anyone can send this, but only with a valid Groth16 zero knowledge proof that the chain checks against input0.');
    expect(p.who).not.toMatch(ANYONE);
    expect(p.script.proof).toBe(1);
  });
  it('18 mixed: ECDSA with a coin age lock, a sha256 preimage, and a tx.time lock', () => {
    const a = entry('18_ecdsa_seq', 'a');
    expect(a.who).toBe('Needs a signature from the ecdsa key (ECDSA).');
    expect(a.when.join(' ')).toMatch(/waited rel/);
    expect(entry('18_ecdsa_seq', 'b').who).toBe('Anyone can send this if they show data whose sha256 hash equals the stored h.');
    expect(entry('18_ecdsa_seq', 'c').when).toContain('only once the network time reaches 2027-01-01 00:00 UTC');
  });
});

describe('Covex never guesses', () => {
  it('the creator comment is never the lead of Covex words, only a labelled note', () => {
    for (const k of Object.keys(FIX)) {
      const s = spec(k);
      const note = creatorNote(s);
      expect(note.length).toBeGreaterThan(5);
      expect(summarize(s).join(' ')).not.toContain(note.slice(0, 24));
    }
  });
  it('a script that checks a signature the source reader missed makes the entry unknown', () => {
    const f = FIX['03_subscription'];
    const g = entryGates(f.compiled.script_hex, f.compiled.entries);
    g.pull = { ...g.pull, sig: 1 };
    const e = extractSpec(f.source, { gates: g }).entries.find((x) => x.name === 'pull');
    expect(e.gate).toBe('unknown');
    expect(e.keyless).toBe(false);
    expect(e.who).toMatch(/Covex could not work out/);
  });
  it('a signature check in a shape the reader does not follow is unknown, never anyone', () => {
    const src = 'pragma silverscript ^0.1.0;\ncontract W(pubkey k) {\n  entry go(sig s) { int x = foo(checkSig(s, k)); require(x == 1); }\n}\n';
    const e = extractSpec(src).entries[0];
    expect(e.gate).toBe('unknown');
    expect(e.who).not.toMatch(/Anyone/);
  });
  it('an entry with no readable source is unknown in the panel', () => {
    const project = { id: 'e', record: { contracts: [{ name: 'X', source: '' }] }, compiled: { X: { entries: { go: { dispatch_tag: '00000000', params: [] } } } } };
    const e = buildEventDetails(project).contracts[0].entries[0];
    expect(e.keyless).toBe(false);
    expect(e.who).toMatch(/could not read/);
  });
  it('ctorText keeps struct fields by name', () => {
    const t = ctorText({ kind: 'struct', value: { a: { kind: 'int', value: 2 }, b: { kind: 'bool', value: true } } });
    expect(t.items.map((x) => x.name)).toEqual(['a', 'b']);
    expect(t.text).toBe('a: 2, b: true');
  });
  it('no dashes in any words', () => {
    for (const k of Object.keys(FIX)) for (const l of [...summarize(spec(k)), ...spec(k).entries.map((e) => e.who)]) expect(l).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('the explainer agrees with the result settings card', () => {
  it('a posted result names the signer keys the card lists, as signed data', () => {
    const d = JSON.parse(readFileSync(resolve(__dirname, '../../__tests__/resolution.fixture.json'), 'utf8'));
    const s = extractSpec(d.source, { compiled: d.compiled });
    const post = s.entries.find((e) => e.name === 'res_post');
    expect(post.gate).toBe('signed-data');
    expect(post.who).toMatch(/2 messages, each signed by the res signer 1 key, the res signer 2 key or the res signer 3 key/);
    expect(post.script.agrees).toBe(true);
    expect(s.entries.find((e) => e.name === 'res_backup').who).toMatch(/res backup 1 key/);
  });
});
