import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { flowSteps } from '../StudioPublish.jsx';

// Publish update is a short step flow: a stepper, one hint per step, long rules behind
// Details, optional parts folded, a Deploy button with a one line reason.
const src = readFileSync(join(process.cwd(), 'src/pages/StudioPublish.jsx'), 'utf8');
const css = readFileSync(join(process.cwd(), 'src/pages/studioPublish.css'), 'utf8');

describe('Publish update layout', () => {
  it('has five main steps with plain labels', () => {
    expect(flowSteps().map((s) => s.label)).toEqual(['Covenant', 'Coins', 'Interface', 'About', 'Publish']);
  });
  it('shows a stepper instead of a numbered nav, with the numbers drawn by CSS', () => {
    expect(src).toContain('<Stepper items={stepItems} />');
    expect(src).not.toContain('sp-rail');
    expect(src).not.toContain('sp-step-n');
    expect(css).toContain('counter-increment: spst');
  });
  it('has no glued number and label, and no old wall of text', () => {
    for (const s of ['Start from a covenant compiled in Build', 'Not yet', 'Ready</span>', 'Test your UI against your covenant', 'Pick the whole folder, all its files at once, or one .zip of the folder. A zip is unpacked in your browser.</p>']) expect(src).not.toContain(s);
    expect(src).not.toMatch(/<span className="sp-step-n">/);
  });
  it('folds the optional parts and keeps the long rules behind Details', () => {
    for (const id of ['sp-cover', 'sp-oracles', 'sp-steps', 'sp-kind']) expect(src).toContain(`<Fold id="${id}"`);
    expect(src).toContain('<summary>Details</summary>');
    expect(src).toContain('animated with CSS or SMIL');
    expect(src).toContain("{'{{pot}}'}");
  });
  it('keeps every field and the SVG card image path', () => {
    for (const s of ['aria-label="Choose a card image"', 'image/svg+xml', 'aria-label="Choose a folder"', 'aria-label="Upload a .zip"', 'aria-label="Steps anyone can run, as a JSON list"', 'Show its open coins as instances people can join', 'Event name', 'One line about it', 'Verify and link output', 'Output index', 'Transaction ID', 'Covenant ID, empty for a plain script']) expect(src).toContain(s);
  });
  it('disables Publish until the checks pass and says why in one line', () => {
    expect(src).toContain('disabled={busy === \'deploy\' || !allReady || !checks?.ok}');
    expect(src).toContain('Still needed: ');
    expect(src).toContain('Run the checks, then publish.');
  });
  it('uses no dash like separators in the page copy', () => {
    expect(src).not.toMatch(/ \u2014 | \u2013 | - (?=[A-Z])/);
  });
});
