// Release 2 (owner t235): a few rule families with options instead of a hundred cards, and the
// same Build functions underneath, so compiling is unchanged.
import { describe, it, expect } from 'vitest';
import { BUILD_FUNCTIONS } from '../buildFunctions.js';
import { RULE_FAMILIES, resolveRule, optionOpen, choose, locate, plainDetail, defaultPick, searchRules } from '../ruleFamilies.js';

const listed = BUILD_FUNCTIONS.filter((fn) => fn.id !== 'ticket-draw').map((fn) => fn.id);
const variants = RULE_FAMILIES.flatMap((f) => f.rules.flatMap((r) => r.variants.map((x) => ({ r, x }))));

describe('rule families', () => {
  it('every Build function is reachable exactly once, and nothing else is', () => {
    const ids = variants.map(({ x }) => x.fn);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...listed].sort());
  });

  it('each variant names every axis with a real option, and no two share options', () => {
    for (const { r, x } of variants) {
      for (const a of r.axes) expect(a.options.map((op) => op.id)).toContain(x.pick[a.id]);
      expect(resolveRule(r, x.pick).id).toBe(x.fn);
    }
  });

  it('one Signature rule covers who signs, scheme and what is signed, oracle included', () => {
    const sig = RULE_FAMILIES.find((f) => f.id === 'signatures');
    expect(sig.rules).toHaveLength(1);
    const r = sig.rules[0];
    expect(r.axes.map((a) => a.id)).toEqual(['who', 'scheme', 'signed']);
    const at = (who, scheme, signed) => resolveRule(r, { who, scheme, signed })?.id;
    expect(at('given', 'schnorr', 'tx')).toBe('signature');
    expect(at('given', 'ecdsa', 'tx')).toBe('ecdsa');
    expect(at('given', 'schnorr', 'msg')).toBe('msg-sig');
    expect(at('given', 'ecdsa', 'msg')).toBe('msg-sig-ecdsa');
    expect(at('fixed', 'schnorr', 'tx')).toBe('owner');
    expect(at('outside', 'schnorr', 'tx')).toBe('oracle');
    expect(at('both', 'schnorr', 'tx')).toBe('both');
    expect(at('fixed', 'ecdsa', 'tx')).toBe(undefined);
    expect(optionOpen(r, { who: 'fixed', scheme: 'schnorr', signed: 'tx' }, 'scheme', 'ecdsa')).toBe(false);
    expect(choose(r, { who: 'given', scheme: 'ecdsa', signed: 'msg' }, 'who', 'both')).toEqual({ who: 'both', scheme: 'schnorr', signed: 'tx' });
  });

  it('there is no family or rule only for oracles or attesters', () => {
    const labels = RULE_FAMILIES.flatMap((f) => [f.label, ...f.rules.map((r) => r.label)]).join(' ').toLowerCase();
    expect(labels).not.toMatch(/oracle|attester/);
  });

  it('locate finds the rule for a function, and the default is the first variant', () => {
    expect(locate('two-of-3')).toMatchObject({ family: { id: 'signatures' }, pick: { who: 'two-of-3' } });
    for (const f of RULE_FAMILIES) for (const r of f.rules) expect(resolveRule(r, defaultPick(r))).toBeTruthy();
  });

  it('plain copy has no compiler wording, no dashes and no template word', () => {
    for (const fn of BUILD_FUNCTIONS) expect(plainDetail(fn)).not.toMatch(/compiler emits|This page does not/);
    const copy = RULE_FAMILIES.flatMap((f) => [f.label, f.blurb, ...f.rules.flatMap((r) => [r.label, r.blurb, ...r.axes.flatMap((a) => [a.label, ...a.options.map((op) => op.label)])])]).join(' ');
    expect(copy).not.toMatch(/[\u2013\u2014]|template/i);
  });

  it('search finds rules by plain words and by opcode name', () => {
    expect(searchRules('ecdsa').map((h) => h.fn.id)).toContain('ecdsa');
    expect(searchRules('OpCat', (id) => (id === 'append-one' ? ['OpCat'] : [])).map((h) => h.fn.id)).toEqual(['append-one']);
  });
});
