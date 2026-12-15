import { describe, it, expect } from 'vitest';
import {
  DISCLOSURE_FIELDS, fieldsForKind, isAnswered, gradeDisclosure, nextQuestion, BAND_LABEL, SEVERITY,
} from '../covenantDisclosure.js';
import { KINDS } from '../covenantProfile.js';

// DISCLOSURE IS SCORED ON WHAT WAS SAID, NEVER ON HOW MUCH.
//
// The whole feature is worthless if the score can be gamed, because then a high score means
// "wrote a lot" rather than "told you what you needed", and a visitor reading it as the
// second is being misled by the very page that claims to be transparent.

const rec = (over = {}) => ({ tx_id: 'abc', funding_state: 'funded', spendable: true, ...over });
const ANSWER = 'A real sentence that actually explains the thing being asked about.';

describe('the questions follow the covenant, not a fixed list', () => {
  it('asks a hashlock about its secret', () => {
    const ids = fieldsForKind('hashlock').map((f) => f.id);
    expect(ids).toContain('secret_holder');
    expect(ids).toContain('never_revealed');
    expect(ids).not.toContain('wait_purpose');
  });

  it('asks a timelock what the wait is for, and never about a secret it does not have', () => {
    const ids = fieldsForKind('timelock').map((f) => f.id);
    expect(ids).toContain('wait_purpose');
    expect(ids).not.toContain('secret_holder');
  });

  it('asks a single-key covenant who holds the key', () => {
    expect(fieldsForKind('singlesig').map((f) => f.id)).toContain('key_holder');
  });

  it('asks an undisclosed covenant to publish its script', () => {
    expect(fieldsForKind('undisclosed').map((f) => f.id)).toContain('script_disclosure');
  });

  it('asks every covenant what it is for', () => {
    for (const kind of Object.keys(KINDS)) {
      expect(fieldsForKind(kind).map((f) => f.id), kind).toContain('purpose');
    }
  });

  it('gives Details a short visitor label for every question', () => {
    for (const f of DISCLOSURE_FIELDS) {
      expect(f.visitor, f.id).toMatch(/\S/);
      expect(f.visitor.length, f.id).toBeLessThan(f.question.length);
    }
  });

  it('every kind gets at least one critical question', () => {
    for (const kind of Object.keys(KINDS)) {
      const crit = fieldsForKind(kind).filter((f) => f.severity === SEVERITY.critical);
      expect(crit.length, kind).toBeGreaterThan(0);
    }
  });
});

describe('an answer has to say something', () => {
  it('rejects empty, short and placeholder answers', () => {
    for (const v of ['', '   ', undefined, null, 'yes', 'n/a', 'N/A', 'none', 'TBD', 'todo', '???', '---', '.....']) {
      expect(isAnswered(v), JSON.stringify(v)).toBe(false);
    }
  });

  it('accepts a substantive sentence', () => {
    expect(isAnswered(ANSWER)).toBe(true);
  });
});

describe('the score cannot be gamed by writing more', () => {
  it('a long essay in one field does not outscore a clear sentence', () => {
    const short = gradeDisclosure(rec({ covenant_type: 'p2sh-hashlock' }), { purpose: ANSWER });
    const essay = gradeDisclosure(rec({ covenant_type: 'p2sh-hashlock' }), { purpose: `${ANSWER} ${'padding. '.repeat(400)}` });
    expect(essay.score).toBe(short.score);
  });

  it('an unanswered CRITICAL question keeps it out of the top band no matter what else is filled in', () => {
    const fields = fieldsForKind('hashlock');
    const answers = {};
    for (const f of fields) if (f.severity !== SEVERITY.critical) answers[f.id] = ANSWER;
    const g = gradeDisclosure(rec({ covenant_type: 'p2sh-hashlock' }), answers);
    expect(g.criticalMissing.length).toBeGreaterThan(0);
    expect(g.band).not.toBe('thorough');
    expect(g.band).not.toBe('good');
  });

  it('answering everything reaches the top band', () => {
    const answers = {};
    for (const f of fieldsForKind('hashlock')) answers[f.id] = ANSWER;
    const g = gradeDisclosure(rec({ covenant_type: 'p2sh-hashlock' }), answers);
    expect(g.complete).toBe(true);
    expect(g.criticalMissing).toEqual([]);
    expect(g.score).toBe(100);
    expect(g.band).toBe('thorough');
  });

  it('disclosing nothing scores zero and is named as such', () => {
    const g = gradeDisclosure(rec({ covenant_type: 'p2sh-hashlock' }), {});
    expect(g.score).toBe(0);
    expect(g.band).toBe('thin');
    expect(BAND_LABEL[g.band]).toMatch(/barely/i);
  });

  it('a critical answer moves the score more than a helpful one', () => {
    const crit = gradeDisclosure(rec({ covenant_type: 'p2sh-timelock' }), { purpose: ANSWER });
    const help = gradeDisclosure(rec({ covenant_type: 'p2sh-timelock' }), { dispute: ANSWER });
    expect(crit.score).toBeGreaterThan(help.score);
  });
});

describe('what is missing is reported, never quietly dropped', () => {
  it('lists every unanswered question with its reason', () => {
    const g = gradeDisclosure(rec({ covenant_type: 'p2sh-hashlock' }), { purpose: ANSWER });
    expect(g.missing.length).toBeGreaterThan(0);
    for (const m of g.missing) {
      expect(m.question.length).toBeGreaterThan(10);
      expect(m.why.length).toBeGreaterThan(20);
    }
  });

  it('points at the most valuable thing to write next, criticals first', () => {
    const g = gradeDisclosure(rec({ covenant_type: 'p2sh-hashlock' }), {});
    expect(nextQuestion(g).severity).toBe(SEVERITY.critical);
  });

  it('returns nothing further to ask once everything is answered', () => {
    const answers = {};
    for (const f of fieldsForKind('singlesig')) answers[f.id] = ANSWER;
    expect(nextQuestion(gradeDisclosure(rec({ covenant_type: 'p2sh-singlesig' }), answers))).toBeNull();
  });
});

describe('the copy never invents an answer for the creator', () => {
  it('placeholders describe the SHAPE of an answer, never supply one', () => {
    for (const f of DISCLOSURE_FIELDS) {
      expect(f.placeholder.length, f.id).toBeGreaterThan(10);
      // A placeholder that reads as a finished answer is the fastest route to a page that
      // says something untrue, so each one has to be an instruction.
      expect(
        /^(say|name|describe|state|one|two|a name|for example|who signs|write)/i.test(f.placeholder),
        `${f.id}: ${f.placeholder}`
      ).toBe(true);
    }
  });

  it('every question explains what a visitor risks without it', () => {
    for (const f of DISCLOSURE_FIELDS) {
      expect(f.why.length, f.id).toBeGreaterThan(30);
      expect(f.question.trim().endsWith('?'), f.id).toBe(true);
    }
  });

  it('Covex never claims to be the resolver', () => {
    const r = DISCLOSURE_FIELDS.find((f) => f.id === 'resolver_identity');
    expect(r.why).toMatch(/Covex is not that resolver/i);
  });

  it('band labels are never congratulatory about a thin page', () => {
    expect(BAND_LABEL.thin.toLowerCase()).not.toMatch(/good|great|complete|thorough/);
  });
});

describe('robustness', () => {
  it('grades an unknown covenant without throwing', () => {
    for (const input of [null, undefined, {}, rec({ covenant_type: 'nonsense' })]) {
      const g = gradeDisclosure(input, {});
      expect(g.fields.length).toBeGreaterThan(0);
      expect(typeof g.score).toBe('number');
    }
  });

  it('accepts a profile as readily as a record', () => {
    const g = gradeDisclosure({ kind: 'hashlock', releaseCondition: 'a stated condition' }, {});
    expect(g.kind).toBe('hashlock');
    expect(g.fields.map((f) => f.id)).toContain('secret_holder');
  });
});
