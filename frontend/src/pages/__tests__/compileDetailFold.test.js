import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const SANDBOX = readFileSync(new URL('../../pages/Sandbox.jsx', import.meta.url), 'utf8');
const INDEX = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

describe('Compile detail fold', () => {
  it('shows compile details only for a matching terminal revision', () => {
    expect(SANDBOX).toContain("const activeStage = ready ? (previewOnly && buildStage === 'fund' ? 'output' : buildStage) : 'script'");
    expect(SANDBOX).toContain('showResult && compiled.compiledFor===code && compiled.result.script_hex');
    expect(SANDBOX).toContain("id!=='script'&&!ready");
    const start = SANDBOX.indexOf("activeStage==='output'");
    expect(start).toBeGreaterThan(-1);
    const end = SANDBOX.indexOf('<details className="bd-tools"',start);
    expect(end).toBeGreaterThan(start);
    const panel = SANDBOX.slice(start,end);
    expect(panel).toContain('previewOnly ?');
    expect(panel).toContain('These bytes cannot be funded.');
    expect(panel).toContain('CovenantSiteRail');
    expect(panel).toContain('BuildLockPanel');
    expect(panel).toContain('BuildCompileReview');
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
