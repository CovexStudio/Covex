import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { covenantOpcodeBoard, opcodePlacement, opcodesInScript, entryOpcodeSets, COMPILE_FIRST } from '../covenantOpcodes.js';
import { opcodeButtonDraft } from '../opcodeSpend.js';
import { partHtml, partsJs, newPart } from '../../pages/studio-ide/ideParts.js';

const raffle = JSON.parse(fs.readFileSync(new URL('./fixtures-raffle-compiled.json', import.meta.url), 'utf8'));
const entries = Object.fromEntries(Object.entries(raffle.entries).map(([n, e]) => [n, { name: n, tag: e.dispatch_tag }]));
const board = () => covenantOpcodeBoard([{ id: 'Raffle', name: 'Raffle', scriptHex: raffle.script_hex, entries }]).locks[0];

describe('opcodes a creator can place are only those in the covenant', () => {
  it('lists only opcodes that are in the compiled raffle script', () => {
    const names = board().opcodes.map((o) => o.name);
    const all = opcodesInScript(raffle.script_hex);
    expect(names).toEqual(all);
    expect(names).toContain('OpCheckSigFromStack');
    expect(names).not.toContain('OpCheckSig');
    expect(names.some((n) => n.startsWith('Push'))).toBe(false);
  });

  it('maps each entry body from the dispatch tags in the script bytes', () => {
    const sets = entryOpcodeSets(raffle.script_hex, entries);
    expect([...sets.keys()].sort()).toEqual(Object.keys(entries).sort());
    expect([...sets.get('propose')]).toContain('OpCheckSigFromStack');
    expect([...sets.get('buy')]).not.toContain('OpCheckSigFromStack');
  });

  it('a signature opcode on one spend path is a button wired to that path', () => {
    const op = board().opcodes.find((o) => o.name === 'OpCheckSigFromStack');
    expect(opcodePlacement(op)).toBe('button');
    expect(op.paths.map((p) => p.name)).toEqual(['propose']);
  });

  it('a signature opcode on several spend paths asks which spend', () => {
    const op = { name: 'OpCheckSig', spend: true, paths: [{ name: 'claim', label: 'claim' }, { name: 'refund', label: 'refund' }] };
    expect(opcodePlacement(op)).toBe('pick');
  });

  it('non signature opcodes are labels only', () => {
    for (const o of board().opcodes) if (o.name !== 'OpCheckSigFromStack') expect(opcodePlacement(o), o.name).toBe('label');
  });

  it('no compiled script gives no locks, and the empty text says compile first', () => {
    expect(covenantOpcodeBoard([{ id: 'x', scriptHex: '' }]).locks).toEqual([]);
    expect(COMPILE_FIRST).toMatch(/Compile it first/);
    const parts = fs.readFileSync(new URL('../../pages/studio-ide/IdeParts.jsx', import.meta.url), 'utf8');
    expect(parts).toContain('COMPILE_FIRST');
    expect(parts).toContain('ide-opcodes-lock');
  });

  it('scopes to the chosen lock when there are several', () => {
    const b = covenantOpcodeBoard([
      { id: 'a', name: 'A', scriptHex: '20' + '11'.repeat(32) + 'ac', entries: { spend: { name: 'spend', tag: '' } } },
      { id: 'b', name: 'B', scriptHex: raffle.script_hex, entries },
    ]);
    expect(b.locks.map((l) => l.id)).toEqual(['a', 'b']);
    expect(b.locks[0].opcodes.map((o) => o.name)).toEqual(['OpCheckSig']);
    expect(b.locks[0].opcodes[0].paths.map((p) => p.name)).toEqual(['spend']);
    expect(b.locks[1].opcodes.map((o) => o.name)).not.toContain('OpCheckSig');
  });
});

describe('placed opcode parts', () => {
  const contract = { entries: { propose: { name: 'propose', params: [{ name: 'price', type: { kind: 'int' } }] } } };
  it('a label opcode renders a span, not a button', () => {
    const html = partHtml({ id: 'op-drop', kind: 'opcode', opcode: 'OpDrop', entry: '' }, contract);
    expect(html).toContain('<span');
    expect(html).not.toContain('<button');
    expect(html).toContain('OpDrop');
  });
  it('a spend opcode with a chosen entry renders that entry form and wires it', () => {
    const html = partHtml({ id: 'op-sig', kind: 'opcode', opcode: 'OpCheckSigFromStack', entry: 'propose', label: 'OpCheckSigFromStack' }, contract);
    expect(html).toContain('<form class="part-action"');
    expect(html).toContain('name="price"');
    expect(html).toContain('data-opcode="OpCheckSigFromStack"');
    const js = partsJs([{ id: 'op-sig', kind: 'opcode', opcode: 'OpCheckSigFromStack', entry: 'propose' }]);
    expect(js).toContain("x.kind === 'opcode' && x.entry");
    expect(js).toContain('call(p.entry');
  });
  it('new opcode part starts unset', () => {
    expect(newPart('opcode', contract, [])).toMatchObject({ kind: 'opcode', opcode: '', entry: '' });
  });
});

describe('opcode drafts on host pages', () => {
  const tools = [
    { id: 'claim', action: 'claim', chipOpcodes: ['OpCheckSig'] },
    { id: 'refund', action: 'refund', chipOpcodes: ['OpCheckSig'] },
  ];
  it('a multi path spend opcode uses the saved choice', () => {
    const none = opcodeButtonDraft({ name: 'OpCheckSig', push: false, wiresButton: true }, tools);
    expect(none.props.honest).toBe('label');
    const picked = opcodeButtonDraft({ name: 'OpCheckSig', push: false, wiresButton: true }, tools, 'refund');
    expect(picked.props.honest).toBe('auto');
    expect(picked.props.spendPath).toBe('refund');
  });
  it('a non spend opcode is a label draft', () => {
    expect(opcodeButtonDraft({ name: 'OpDup', push: false, wiresButton: true }, tools).props.honest).toBe('label');
  });
});
