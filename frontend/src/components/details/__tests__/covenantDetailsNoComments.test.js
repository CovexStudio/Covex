import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stripComments } from '../../../lib/platform/stripComments.js';

const srcDir = resolve(import.meta.dirname, '..');

describe('Details covenant source never shows comments (inline or fetched)', () => {
  it('CovenantDetails.jsx always strips comments regardless of c.inline', () => {
    const src = readFileSync(resolve(srcDir, 'CovenantDetails.jsx'), 'utf8');
    expect(src).not.toMatch(/c\.inline\s*!=\s*null\s*\?\s*stripComments\(text\)\s*:\s*text/);
    expect(src).toContain("const shown = text ? stripComments(text) : '';");
  });

  it('EventDetails.jsx always strips comments', () => {
    const src = readFileSync(resolve(srcDir, 'EventDetails.jsx'), 'utf8');
    expect(src).toContain('stripComments(c.source)');
  });

  it('stripComments removes // and /* */ comments from fetched SilverScript while keeping code', () => {
    const fetched = [
      '// Top-level contract note',
      'pragma silverscript ^0.1.0;',
      'contract Raffle(int ticket) {',
      '  /* block comment */',
      '  entrypoint function join(int n) {',
      '    require(n > 0); // inline comment',
      '  }',
      '}',
    ].join('\n');
    const clean = stripComments(fetched);
    expect(clean).not.toContain('//');
    expect(clean).not.toContain('/*');
    expect(clean).not.toContain('Top-level contract note');
    expect(clean).not.toContain('inline comment');
    expect(clean).toContain('pragma silverscript ^0.1.0;');
    expect(clean).toContain('require(n > 0);');
  });
});
