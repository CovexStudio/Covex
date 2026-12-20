import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Old rule-specific links retain their controls. The default opens directly on code.
const SRC = readFileSync(fileURLToPath(new URL('../Sandbox.jsx', import.meta.url)), 'utf8');

describe('Build workspace', () => {
  it('uses the editor dock instead of numbered steps and opens only a matching compile', () => {
    expect(SRC).toContain('aria-label="Build workspace"');
    expect(SRC).toContain("script: ['Code', Code2], output: ['Output', Terminal], logic: ['Logic', GitBranch]");
    expect(SRC).toContain("test: ['Simulate', Activity], fund: ['Review & Fund', Wallet]");
    expect(SRC).toContain('ready && !previewOnly && activeStage');
    expect(SRC).toContain('<BuildCompileReview');
    expect(SRC).toContain('<BuildCustomFund compiled={compiled} source={code}');
    expect(SRC).not.toContain('Start with a rule');
    expect(SRC).not.toContain('<BuildProgress');
    expect(SRC).not.toContain('<UiStudio');
    expect(SRC).not.toContain('window.scrollTo(');
    expect(SRC).toContain("work.current?.scrollIntoView({block:'nearest'})");
  });
  it('keeps edits on a legacy rule link separate from the ordinary workspace', () => {
    expect(SRC).toContain("const legacyRule=new URLSearchParams(location.search).get('rule')");
    expect(SRC).toContain('{legacyRule && <>');
    expect(SRC).toContain('data-added-rule={rule.id}');
    expect(SRC).toContain('Remove');
    expect(SRC).toContain("behavior: reduce ? 'auto' : 'smooth'");
    expect(SRC).toContain('Each button writes a rule this compiler emits.');
  });
});
