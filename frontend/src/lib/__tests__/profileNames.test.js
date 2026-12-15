/*
 * The two-kinds-of-name reader, driven with literal bodies.
 *
 * Every branch below is one a running backend makes hard to produce on demand: a resolver
 * that is down, a domain that has been sold, a body that arrived truncated. That is the
 * point of grading a literal object rather than a live response.
 */
import { describe, it, expect } from 'vitest';
import {
  readProfileNames,
  emptyNamesView,
  hasAnythingToShow,
  KIND_SELF_CHOSEN,
  KIND_ATTESTED,
  NAME_STATE_PRESENT,
  NAME_STATE_NONE,
  NAME_STATE_UNAVAILABLE,
  NAME_STATE_UNKNOWN,
} from '../profileNames.js';

const ADDR = 'kaspa:qr6htccwtwm05c8mv7985rlqzrw85txgljdn7j2jlr7uxhv8c04ak78fhcrtj';

function body({ chosen = null, attested = null, reason = null, fresh = null } = {}) {
  return {
    ok: true,
    address: ADDR,
    self_chosen: {
      kind: 'self_chosen',
      name: chosen,
      vouched_by: 'nobody',
      label: 'chosen by this address',
    },
    attested: {
      kind: 'attested',
      name: attested,
      vouched_by: attested ? 'kns' : null,
      label: 'attested by the name service',
      fresh_for_secs: fresh,
      reason,
    },
  };
}

const EVERY_REFUSAL = [
  ['no_claim', 'This address has not claimed a .kas domain.'],
  ['resolver_unreachable', 'The name service could not be reached, so no attested name is shown.'],
  ['resolver_status', 'The name service answered with an error, so no attested name is shown.'],
  ['resolver_malformed', 'The name service answered in a shape this service does not recognise, so no attested name is shown.'],
  ['not_resolved', 'The name service has no owner record for this domain.'],
  ['owner_mismatch', 'The name service says this domain belongs to a different address.'],
  ['refused_label', 'The name service answered with something that is not a plain .kas domain, so it was refused.'],
];

describe('the two kinds are distinct', () => {
  it('never share a kind string', () => {
    expect(KIND_SELF_CHOSEN).not.toBe(KIND_ATTESTED);
  });

  it('carry their own kind through every combination of present and absent', () => {
    for (const chosen of [null, 'alice', 'alice.kas']) {
      for (const attested of [null, 'alice.kas']) {
        const v = readProfileNames(body({ chosen, attested, fresh: attested ? 300 : null }));
        expect(v.selfChosen.kind).toBe(KIND_SELF_CHOSEN);
        expect(v.attested.kind).toBe(KIND_ATTESTED);
        expect(v.selfChosen.kind).not.toBe(v.attested.kind);
      }
    }
  });

  /* The case a lookalike attack needs: a self-chosen name typed to be byte-identical to a
     real attested domain. The strings being equal must not make the two slots equal. */
  it('keeps the two apart when the strings are identical', () => {
    const v = readProfileNames(body({ chosen: 'alice.kas', attested: 'alice.kas', fresh: 300 }));
    expect(v.selfChosen.name).toBe(v.attested.name);
    expect(v.selfChosen.vouchedBy).toBe('nobody');
    expect(v.attested.vouchedBy).toBe('kns');
    expect(v.selfChosen.vouchedBy).not.toBe(v.attested.vouchedBy);
    expect(v.selfChosen.label).not.toBe(v.attested.label);
  });

  it('never lets a self-chosen name gain a voucher', () => {
    for (const [code, note] of EVERY_REFUSAL) {
      const v = readProfileNames(body({ chosen: 'alice', reason: { code, note } }));
      expect(v.selfChosen.vouchedBy).toBe('nobody');
      expect(v.selfChosen.name).toBe('alice');
    }
  });
});

describe('a refusal is not an absence', () => {
  /* Rule 1. The backend's refusal body carries NO name keys, so a reader that pulled
     body.attested?.name from it would get undefined and could render that as "no name",
     which is a claim about the address nothing checked. */
  it('grades an ok:false body unavailable, not empty', () => {
    const v = readProfileNames({ ok: false, error: 'That is not a Kaspa address.' });
    expect(v.selfChosen.state).toBe(NAME_STATE_UNAVAILABLE);
    expect(v.attested.state).toBe(NAME_STATE_UNAVAILABLE);
    expect(v.selfChosen.name).toBeNull();
    expect(v.attested.name).toBeNull();
  });

  it('grades anything that is not the documented shape unavailable', () => {
    for (const junk of [null, undefined, 0, '', 'a string', [], [1, 2], { ok: true }, { ok: true, self_chosen: {} }]) {
      const v = readProfileNames(junk);
      expect(v.attested.state, JSON.stringify(junk)).toBe(NAME_STATE_UNAVAILABLE);
      expect(v.selfChosen.name).toBeNull();
      expect(v.attested.name).toBeNull();
    }
  });

  it('separates unknown from none, so "not asked" is never "asked and there is none"', () => {
    const nothing = emptyNamesView();
    expect(nothing.selfChosen.state).toBe(NAME_STATE_UNKNOWN);
    expect(nothing.attested.state).toBe(NAME_STATE_UNKNOWN);
    expect(hasAnythingToShow(nothing)).toBe(false);

    const asked = readProfileNames(body({ reason: { code: 'no_claim', note: 'n' } }));
    expect(asked.attested.state).toBe(NAME_STATE_NONE);
    expect(hasAnythingToShow(asked)).toBe(true);
  });
});

describe('every refusal renders no name and keeps its reason', () => {
  it.each(EVERY_REFUSAL)('%s shows no name and carries the note', (code, note) => {
    const v = readProfileNames(body({ chosen: 'alice', reason: { code, note } }));
    expect(v.attested.state).toBe(NAME_STATE_NONE);
    expect(v.attested.name).toBeNull();
    expect(v.attested.vouchedBy).toBeNull();
    expect(v.attested.freshForSecs).toBeNull();
    expect(v.attested.reasonCode).toBe(code);
    expect(v.attested.reasonNote).toBe(note);
  });

  /* A voucher or a freshness beside no name would say the resolver confirmed something. */
  it('never states a voucher or a freshness when there is no name', () => {
    const v = readProfileNames({
      ...body({ reason: { code: 'not_resolved', note: 'n' } }),
      attested: {
        kind: 'attested',
        name: null,
        vouched_by: 'kns',
        label: 'attested by the name service',
        fresh_for_secs: 300,
        reason: { code: 'not_resolved', note: 'n' },
      },
    });
    expect(v.attested.vouchedBy).toBeNull();
    expect(v.attested.freshForSecs).toBeNull();
  });
});

describe('a name is text, and a blank is not a name', () => {
  it('refuses a whitespace-only or non-string name in either slot', () => {
    for (const junk of ['', '   ', '\n', 0, 1, true, null, {}, []]) {
      const v = readProfileNames(body({ chosen: junk, attested: junk }));
      expect(v.selfChosen.name, JSON.stringify(junk)).toBeNull();
      expect(v.attested.name, JSON.stringify(junk)).toBeNull();
      expect(v.selfChosen.state).toBe(NAME_STATE_NONE);
    }
  });

  /* A hostile name is stored and served as bytes; this reader hands it on unchanged and the
     renderer puts it in a text node, where React escapes it. Nothing here rewrites it into
     something that looks acceptable. */
  it('passes a hostile string through unchanged rather than cleaning it', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const v = readProfileNames(body({ chosen: hostile }));
    expect(v.selfChosen.name).toBe(hostile);
    expect(v.selfChosen.state).toBe(NAME_STATE_PRESENT);
  });

  it('states the freshness only alongside a real attested name', () => {
    const v = readProfileNames(body({ attested: 'alice.kas', fresh: 271 }));
    expect(v.attested.state).toBe(NAME_STATE_PRESENT);
    expect(v.attested.freshForSecs).toBe(271);
    expect(v.attested.vouchedBy).toBe('kns');
  });
});
