import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// Owner t27u, t39u and t42u: Build has no preset programs or templates. The editor
// opens empty, the terminal and the opcode side are the tools, and a redeem you
// already have is pasted on the Opcodes tab. These used to pin the preset list as
// product behavior; they now pin its absence.
const SANDBOX = readFileSync(new URL('../../pages/Sandbox.jsx', import.meta.url), 'utf8');

describe('Build has no preset programs', () => {
  it('does not mount the program list or a separate redeem paste', () => {
    expect(SANDBOX).not.toContain('<CovenantArchitecture');
    expect(SANDBOX).not.toContain('Load a program');
    expect(SANDBOX).not.toContain('Winner payout');
    expect(SANDBOX).not.toContain('Paste a Kaspa redeem script');
    expect(SANDBOX).not.toContain('Use this script');
  });

  it('puts the editor, then the lock, then the site rail', () => {
    const editor = SANDBOX.indexOf('<SilverTerminal');
    const lock = SANDBOX.indexOf('id="build-lock-result"');
    const rail = SANDBOX.indexOf('<CovenantSiteRail');
    expect(editor).toBeGreaterThan(-1);
    expect(editor).toBeLessThan(lock);
    expect(lock).toBeLessThan(rail);
    expect(SANDBOX).toContain('id="build-fund"');
    expect(SANDBOX).not.toContain('WitnessDock'); // owner t59u: Oracle lives only as a rule card
    // The fund step opens from the compile review and the Fund this covenant button (Review the deploy step was retired).
    expect(SANDBOX).toContain('<BuildCompileReview');
    expect(SANDBOX).toContain('Deploy on Kaspa');
    expect(SANDBOX).not.toContain('Review the deploy step');
    expect(SANDBOX).not.toContain('Continue to fund');
  });
});
