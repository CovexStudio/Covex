import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { communityReadinessLead, communityReadinessPercent } from '../communityReadiness.js';

const sandbox = readFileSync(new URL('../../pages/Sandbox.jsx', import.meta.url), 'utf8');

describe('community readiness percent', () => {
  it('floors the percent and does not round up', () => {
    expect(communityReadinessPercent(57)).toBe(63);
    expect(communityReadinessPercent(58)).toBe(64);
    expect(communityReadinessPercent(59)).toBe(65);
    expect(communityReadinessPercent(60)).toBe(66);
    expect(communityReadinessPercent(61)).toBe(67);
    expect(communityReadinessPercent(62)).toBe(68);
    expect(communityReadinessPercent(63)).toBe(70);
    expect(communityReadinessPercent(64)).toBe(71);
    expect(communityReadinessPercent(65)).toBe(72);
    expect(communityReadinessPercent(66)).toBe(73);
    expect(communityReadinessPercent(67)).toBe(74);
    expect(communityReadinessPercent(68)).toBe(75);
    expect(communityReadinessPercent(69)).toBe(76);
    expect(communityReadinessPercent(89)).toBe(98);
    expect(communityReadinessPercent(90)).toBe(100);
    expect(communityReadinessLead(61)).toBe('Community readiness is 67 percent, 61 of 90.');
    expect(communityReadinessLead(62)).toBe('Community readiness is 68 percent, 62 of 90.');
    expect(communityReadinessLead(63)).toBe('Community readiness is 70 percent, 63 of 90.');
    expect(communityReadinessLead(64)).toBe('Community readiness is 71 percent, 64 of 90.');
    expect(communityReadinessLead(65)).toBe('Community readiness is 72 percent, 65 of 90.');
    expect(communityReadinessLead(66)).toBe('Community readiness is 73 percent, 66 of 90.');
    expect(communityReadinessLead(67)).toBe('Community readiness is 74 percent, 67 of 90.');
    expect(communityReadinessLead(68)).toBe('Community readiness is 75 percent, 68 of 90.');
    expect(communityReadinessLead(69)).toBe('Community readiness is 76 percent, 69 of 90.');
    expect(communityReadinessPercent(70)).toBe(77);
    expect(communityReadinessLead(70)).toBe('Community readiness is 77 percent, 70 of 90.');
    expect(communityReadinessPercent(71)).toBe(78);
    expect(communityReadinessLead(71)).toBe('Community readiness is 78 percent, 71 of 90.');
    expect(communityReadinessPercent(72)).toBe(80);
    expect(communityReadinessLead(72)).toBe('Community readiness is 80 percent, 72 of 90.');
  });

  it('the public Build page does not print the measurement wall', () => {
    expect(sandbox).not.toContain('communityReadinessLead');
    expect(sandbox).not.toContain('AgentCovenant');
    expect(sandbox).not.toContain('What a check does');
    expect(sandbox).not.toContain('Covenant family');
    expect(sandbox).not.toContain('Argent tester');
    expect(sandbox).not.toContain('Entry binding');
    expect(sandbox).not.toContain('Community readiness is');
    expect(sandbox).not.toContain('A compiled script on this page does not fund.');
    expect(sandbox).not.toContain('Details and a site preview appear after you compile.');
  });
});
