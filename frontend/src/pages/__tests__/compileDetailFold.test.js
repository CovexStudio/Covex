import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const SANDBOX = readFileSync(new URL('../../pages/Sandbox.jsx', import.meta.url), 'utf8');
const INDEX = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

describe('Compile detail fold', () => {
  it('is a real fold with a chevron and a compile-first empty state', () => {
    const start = SANDBOX.indexOf('data-testid="compile-detail-fold"');
    expect(start).toBeGreaterThan(-1);
    const window = SANDBOX.slice(start, start + 1600);
    expect(window).toContain('build-fold-title');
    expect(window).toContain('Compile detail');
    expect(window).toContain('build-fold-chevron');
    expect(window).toContain('ChevronDown');
    expect(window).toContain('data-testid="compile-detail-empty"');
    expect(window).toContain('Compile first.');
    expect(window).toContain('CovenantSiteRail');
    expect(window).toContain('BuildLockPanel');
  });

  it('Add a rule also has a chevron', () => {
    const start = SANDBOX.indexOf('<details id="add-a-rule"');
    expect(start).toBeGreaterThan(-1);
    const window = SANDBOX.slice(start, start + 800);
    expect(window).toContain('ChevronDown');
    expect(window).toContain('build-fold-chevron');
  });

  it('fold titles stay Kaspa green on the instrument sheet', () => {
    expect(INDEX).toMatch(
      /html\.dark \.instrument-page \.build-page \.build-fold-title[\s\S]{0,180}var\(--kaspa-green\)\s*!important/,
    );
  });
});
