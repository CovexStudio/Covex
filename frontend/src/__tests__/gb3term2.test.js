// gb3term2 (owner t172u, t173u): Argent and SilverScript share one terminal bar, and the picker is labelled as examples.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
const here = path.dirname(new URL(import.meta.url).pathname);
const read = (p) => fs.readFileSync(path.join(here, '..', p), 'utf8');
const argent = read('components/ArgentPanel.jsx');
const silver = read('components/SilverTerminal.jsx');
const bar = read('components/TerminalBar.jsx');
const starter = read('components/StarterSelect.jsx');
const css = read('pages/buildTerminal.css');

describe('both terminals share one header', () => {
  it('SilverScript and Argent render TerminalBar', () => {
    expect(silver).toContain("import TerminalBar from './TerminalBar.jsx'");
    expect(argent).toContain("import TerminalBar from './TerminalBar.jsx'");
    expect(bar).toContain('className="silver-title');
    expect(bar).toContain('className="silver-bytes"');
    expect(bar).toContain('className="silver-actions');
  });
  it('Argent uses the same language pill, byte count, Clear and Compile classes', () => {
    expect(argent).toContain('className="silver-lane-btn is-on"');
    expect(argent).toContain('data-testid="argent-lang"');
    expect(argent).toContain('>Argent</span>');
    expect(argent).toContain('bytesTestid="argent-live-bytes"');
    expect(bar).toContain('data-testid={bytesTestid}');
    expect(argent).toContain('className="silver-clear silver-act');
    expect(argent).toContain('className="covex-btn-mint silver-act silver-compile"');
    expect(css).toContain('.argent-shell .silver-compile');
  });
});

describe('the picker is clearly a set of examples', () => {
  it('the empty option and the label say they are examples', () => {
    expect(starter).toContain("label = 'Examples'");
    expect(starter).toContain('Load an example');
    expect(starter).not.toContain('Choose one');
    expect(starter).not.toMatch(/[\u2013\u2014]/);
    expect(starter.replace(/grid-template/g, '')).not.toMatch(/template/i);
  });
});
