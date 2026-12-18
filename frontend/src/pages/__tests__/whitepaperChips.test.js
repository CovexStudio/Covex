import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = readFileSync(fileURLToPath(new URL('../Whitepaper.jsx', import.meta.url)), 'utf8');

describe('whitepaper contents', () => {
  it('keeps the section links at a 44px row and reads as a paper contents list', () => {
    expect(SRC).not.toContain('aria-label="Contents"');
    expect(SRC).not.toContain('STEP');
    expect(SRC).not.toContain('sticky top-16');
    expect(SRC).not.toContain('rounded-full px-3 py-1');
    for (const name of [
      'Abstract',
      'Kaspa covenants',
      'The product',
      'Spend',
      'Trust',
      'Limits',
      'What comes next',
    ]) {
      expect(SRC).toContain(name);
    }
  });

  it('keeps the two figures in the paper', () => {
    expect(SRC).not.toContain('Figure 1.');
    expect(SRC).not.toContain('Figure 2.');
    expect(SRC).toContain('function Sequence');
    expect(SRC).toContain('function Roles');
    expect(SRC).toContain('Updated 18 December 2026.');
    expect(SRC).toContain('A successful compilation alone cannot establish');
    expect(SRC).not.toContain('signs every signature type');
    expect(SRC).not.toContain('text-[#f7f8fa]/70');
    expect(SRC).not.toContain('kas-storm');
    expect(SRC).not.toContain('cvx-paper-cover');
    expect(SRC).toContain('GHOSTDAG');
    expect(SRC).toContain('pragma silverscript');
    expect(SRC).toContain('eprint.iacr.org/2018/104');
    expect(SRC).toContain('eprint.iacr.org/2022/1494');
  });

  it('is a protocol paper, not an Open-on-Build catalog or a list of community events', () => {
    expect(SRC).not.toContain('Open on Build');
    expect(SRC).not.toContain('const OPEN');
    expect(SRC).not.toContain('50-seat');
    expect(SRC).not.toContain('10-ticket');
    expect(SRC).not.toContain('Lucky Kaspian');
    expect(SRC).not.toContain('Raffle King');
    expect(SRC).not.toContain('1,000-ticket');
    expect(SRC).not.toContain('Frozen-roster');
    expect(SRC).not.toContain('parimutuel settlement');
    expect(SRC).not.toContain('ticket owner');
    expect(SRC).toContain('<Link to="/opcodes">Opcodes</Link>');
    expect(SRC).toContain('A spend is a Kaspa transaction');
    expect(SRC.replace(/\s+/g, ' ')).toContain('Covex never broadcasts a settlement on its own');
  });
});

describe('whitepaper source rows', () => {
  it('keeps the five source links at a 44px row', () => {
    const start = SRC.indexOf('kicker">Sources');
    const end = SRC.indexOf('Keys stay in your wallet');
    const block = SRC.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(block).toContain('inline-flex min-h-11 items-center gap-1.5');
    expect(block).not.toContain('items-start');
    expect(block).toContain('{label}');
    for (const name of [
      'Kaspa covenants design overview (Michael Sutton)',
      'Kaspa Improvement Proposals (KIPs)',
      'Crescendo / 10 BPS roadmap',
      'SilverScript',
      'rusty-kaspa node & SDK',
    ]) {
      expect(SRC).toContain(name);
    }
  });
});
