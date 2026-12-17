// No comment of any kind shows on Details for any event, now or later.
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { stripComments, hasComments } from '../stripComments.js';
import { buildEventDetails, tokenizeLine } from '../eventDetails.js';
import { detailsFixture as project, SRC } from './eventDetailsFixture.js';
import { feeRows, timingRows, settlementRows } from '../detailsCategories.js';
import EventDetails from '../../../components/details/EventDetails.jsx';

const CHESS_TABLES = [
  '// Chess: a table of the new Wallet 3 chess event (staged 2026-12-16). Colours are set at open (pick 1 or 2,',
  '// no hidden draw); only the owner adds tables, all with the same owner, so the owner can close every one.',
  'pragma silverscript ^0.1.0;',
  '',
  '/// doc comment',
  'contract ChessTable(pubkey init_owner, byte[32] init_parent, int init_depth) {',
  '    int depth = init_depth; // trailing note',
  '    /* block',
  '       comment */',
  '    entry open() {',
  '        require(depth >= 0);',
  '    }',
  '    entry close(sig s) {',
  '        require(checkSig(s, init_owner));',
  '    }',
  '}',
  '',
].join('\n');

const visible = (html) => html.replace(/<[^>]*>/g, '');

describe('stripComments', () => {
  it('removes Chess Tables style comment lines, trailing comments, doc comments and block comments', () => {
    const out = stripComments(CHESS_TABLES);
    expect(out).not.toMatch(/\/\//);
    expect(out).not.toMatch(/\/\*/);
    expect(out).not.toMatch(/staged 2026|trailing note|doc comment|block/);
    expect(out).toContain('contract ChessTable(pubkey init_owner, byte[32] init_parent, int init_depth) {');
    expect(out).toContain('    int depth = init_depth;');
    expect(out).not.toMatch(/\n\s*\n\s*\n/);
  });
  it('keeps // and /* inside string literals', () => {
    expect(stripComments('byte[] u = "https://covex.studio//x"; // gone\n')).toBe('byte[] u = "https://covex.studio//x";\n');
    expect(stripComments('byte[] u = "a/*b*/c";\n')).toBe('byte[] u = "a/*b*/c";\n');
    expect(stripComments("byte[] u = 'x//y';\n")).toBe("byte[] u = 'x//y';\n");
    expect(hasComments('byte[] u = "a//b";\n')).toBe(false);
    expect(hasComments('a; // b\n')).toBe(true);
  });
  it('is stable when run twice and leaves code without comments as it is', () => {
    const once = stripComments(CHESS_TABLES);
    expect(stripComments(once)).toBe(once);
    const code = 'pragma silverscript ^0.1.0;\ncontract A() {\n}\n';
    expect(stripComments(code)).toBe(code);
  });
  it('highlighting treats // inside a string as part of the string', () => {
    const toks = tokenizeLine('byte[] u = "a//b";');
    expect(toks.map((t) => t.t).join('')).toBe('byte[] u = "a//b";');
    expect(toks.some((t) => t.c === 'com')).toBe(false);
  });
});

describe('Details never shows comments, for any creator', () => {
  const owners = ['kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm', 'kaspa:qre5hxvcfskg5k3yukvz0n35frcz0m5fj74529cl9fc8sf4hz532cgxa5ue2q', 'kaspa:qqsomeone'];
  for (const owner of owners) {
    it('strips the displayed source for owner ' + owner.slice(0, 14), () => {
      const p = project();
      p.owner_address = owner;
      p.record.contracts[0].source = CHESS_TABLES;
      const c = buildEventDetails(p).contracts[0];
      expect(c.source).not.toMatch(/\/\/|\/\*/);
      expect(c.recordSource).toBe(CHESS_TABLES);
    });
    it('renders Details with no // and no creator note for owner ' + owner.slice(0, 14), () => {
      const p = project();
      p.owner_address = owner;
      p.record.contracts[0].source = CHESS_TABLES;
      const html = renderToStaticMarkup(h(EventDetails, { project: p, embedded: true }));
      const text = visible(html);
      expect(text).not.toContain('//');
      expect(text).not.toContain('/*');
      expect(text).not.toContain('staged 2026');
      expect(text).not.toContain('Creator note in the source');
      expect(html).toContain('contract');
    });
  }
  it('keeps the fixture comment out of the rendered code', () => {
    const html = renderToStaticMarkup(h(EventDetails, { project: project(), defaultOpen: true }));
    expect(visible(html)).not.toContain('//');
    expect(SRC).toContain('//');
  });
});

describe('Details categories', () => {
  it('shows the sections in the fixed order', () => {
    const html = renderToStaticMarkup(h(EventDetails, { project: project(), embedded: true }));
    const order = ['Overview', 'Value', 'How it works', 'Identity', 'Source code'].map((t) => html.indexOf('>' + t + '</h3>'));
    expect(order.every((x) => x >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it('sorts fee, timing and settlement facts from constructor values', () => {
    const d = buildEventDetails(project());
    d.contracts[0].ctor = [
      { name: 'fee_bps', type: 'int', text: '200', hex: false },
      { name: 'close_daa', type: 'int', text: '632542584', hex: false },
      { name: 'oracle_pk', type: 'byte[32]', text: '57'.repeat(32), hex: true },
    ];
    expect(feeRows(d).some((r) => r.label === 'Fee rate' && r.value.startsWith('2 percent'))).toBe(true);
    expect(timingRows(d, null).some((r) => r.value.startsWith('DAA 632542584'))).toBe(true);
    expect(settlementRows(d).some((r) => /Oracle key/.test(r.label))).toBe(true);
  });
  it('uses plain copy: no dashes, no banned word', () => {
    const html = renderToStaticMarkup(h(EventDetails, { project: project(), embedded: true }));
    expect(html).not.toMatch(/[\u2013\u2014]/);
    expect(visible(html).toLowerCase()).not.toContain('template');
  });
});
