import { describe, it, expect } from 'vitest';
import { checkVisitorCopy, copyStrings, problemsIn } from '../../scripts/check-visitor-copy.mjs';

// grokbot2 CC-AUDIT-COPY (owner t44u, t45u): the RULES.md copy rules as a gate on every file the
// site bundles. Also run by scripts/check-no-premade.mjs on every publish.
describe('visitor copy gate', () => {
  it('finds no dash, banned word or outside service name in site copy', () => {
    const r = checkVisitorCopy();
    expect(r.problems.map((x) => `src/${x.file}:${x.line}: ${x.problems.join(', ')}: ${x.text}`)).toEqual([]);
    expect(r.files).toBeGreaterThan(100);
  });

  it('flags each rule and leaves code alone', () => {
    expect(problemsIn('Put in a stake below')).toEqual(['word "stake"']);
    expect(problemsIn('One ticket takes the pot')).toEqual(['word "pot"']);
    expect(problemsIn('Covex runs this event')).toEqual(['says Covex built or runs']);
    expect(problemsIn('a fair draw \u2014 on chain')).toEqual(['dash']);
    expect(problemsIn('settled by a signed Koracle round')).toEqual(['names an outside service']);
    expect(problemsIn('an oracle at koracle.xyz')).toEqual(['names an outside service']);
    expect(problemsIn('Cloudflare sits in front of the app')).toEqual(['names an outside service']);
    expect(problemsIn('Build your website in Studio')).toEqual(['says site or website']);
    expect(problemsIn('Every site file is checked')).toEqual(['says site or website']);
    expect(problemsIn('Load /site-sdk/v1.js before app.js')).toEqual([]);
    expect(problemsIn('koracle-price:v2:KAS-USD:1:2:3:4')).toEqual([]);
    expect(problemsIn('constructor koracle_pk is checked')).toEqual([]);
    expect(problemsIn('Put in a deposit below')).toEqual([]);
    const found = copyStrings("const k = 'fixed_stake'; const u = `/events/templates/${kind}/instances`; export const X = () => <p className=\"pot gate\">Join with the same stake</p>;").map((s) => s.text);
    expect(found).toEqual(['Join with the same stake']);
  });
});
