// gb3fix (owner t167u, t168u): clean terminals with no line gutter, and ids that cannot leave their card.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
const here = path.dirname(new URL(import.meta.url).pathname);
const read = (p) => fs.readFileSync(path.join(here, '..', p), 'utf8');
const argent = read('components/ArgentPanel.jsx');
const silver = read('components/SilverTerminal.jsx');
const argentCss = read('components/argentTerminal.css');
const buildCss = read('pages/buildTerminal.css');
const chainId = read('components/ChainId.jsx');
const chainCss = read('components/ChainId.css');

describe('terminals have no line gutter', () => {
  it('Argent and SilverScript render no line number column', () => {
    expect(argent).not.toContain('argent-editor-lines');
    expect(argent).not.toContain('argent-gutter');
    expect(silver).not.toContain('data-testid="build-editor-lines"');
  });
  it('the warning has no space before its period', () => {
    expect(argent).toContain('{`${ARGENT_WARNING_TITLE}.`}');
  });
  it('Compile is mint in both, with a calm disabled state', () => {
    expect(argentCss).toMatch(/\.argent-compile \{[^}]*background: #49eacb/);
    expect(argentCss).toMatch(/\.argent-compile:disabled \{[^}]*rgba\(73, 234, 203/);
    expect(buildCss).toMatch(/\.silver-compile:disabled \{[^}]*rgba\(73, 234, 203/);
  });
});

describe('ChainId shortens with CSS', () => {
  it('splits the value into a shrinking head and a fixed tail', () => {
    expect(chainId).toContain('className="cvx-id-head"');
    expect(chainId).toContain('className="cvx-id-tail"');
    expect(chainCss).toMatch(/\.cvx-id-head \{[^}]*text-overflow: ellipsis/);
    expect(chainCss).toMatch(/\.cvx-id-tail \{[^}]*flex: 0 0 auto/);
    expect(chainCss).toContain('.cx-treasury .cx-addr-well { grid-template-columns: minmax(0, 1fr); }');
  });
});
