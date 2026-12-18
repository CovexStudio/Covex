import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Build is three steps. Desktop keeps the script beside the step you are on.
const SRC = readFileSync(fileURLToPath(new URL('../Sandbox.jsx', import.meta.url)), 'utf8');

describe('Build workspace', () => {
  it('keeps Add a rule, Script, and Fund as steps', () => {
    expect(SRC).toContain('id="add-a-rule"');
    expect(SRC).toContain('id="build-fund"');
    expect(SRC).not.toContain('of 3</span>');
    expect(SRC).toContain('Deploy on Kaspa');
    expect(SRC).toContain('<BuildCompileReview');
    expect(SRC).not.toContain('Continue to fund');
    expect(SRC).not.toContain('Continue to the script');
    expect(SRC).not.toContain('Review the deploy step');
    expect(SRC).toContain('<BuildProgress');
    expect(SRC).not.toContain('build-stage-scrim');
    expect(SRC).toContain('build-rule-on');
    expect(SRC).not.toContain('bg-[#49eacb]/[0.08]');
    expect(SRC).toContain("label: 'Add a rule'");
    expect(SRC).toContain("label: 'Script'");
    expect(SRC).toContain("label: 'Fund'");
    expect(SRC).toContain('stage={buildStage}');
    expect(SRC).not.toContain('max-sm:hidden');
    expect(SRC).toContain('lg:block');
    expect(SRC).not.toContain('lg:grid-cols-3');
    expect(SRC).toContain('data-added-rule={rule.id}');
    expect(SRC).toContain('Remove');
    expect(SRC).not.toContain('Or fund a built-in lock'); //  no built-in locks in Build
    expect(SRC).toContain("document.getElementById('build-editor')?.scrollIntoView({");
    expect(SRC).toContain("document.getElementById('add-a-rule')");
    expect(SRC).toContain("node.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })");
    expect(SRC).toContain("if (stage === 'rules') setRuleGroup('')");
    expect(SRC).toContain("node.querySelector('input')?.focus");
    expect(SRC).toContain("buildStage === 'rules' ? 'lg:grid-cols-[minmax(0,1fr)_minmax(320px,440px)]'");
    expect(SRC).not.toContain('window.scrollTo(');
    expect(SRC).toContain("behavior: reduce ? 'auto' : 'smooth'");
    expect(SRC).toContain('Each button writes a rule this compiler emits.');
  });
});
