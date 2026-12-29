import { describe, expect, it } from 'vitest';
import { hasCrowd, potEntries, readCrowd, removeCrowd, stateFields, writeCrowd } from '../crowdEntry.js';
import { parse } from '../covenantSpec/silverParse.js';

const settings = { entryKas: '2.00000001', counter: 'entries' };
const contribution = 'entry enter(int amount) { require(tx.outputs[0].value == tx.inputs[0].value + amount); ' +
  'validateOutputState(0, State { entries: entries + 1 }); }';
const inline = 'contract Event(int initial) { int entries = initial; ' + contribution + ' }\n';
const legacy = 'contract Event(int initial) {\n    int entries = initial;\n    ' + contribution + '\n}\n';
const field = (type, name) => ({ type, name });
const state = src => src.slice(src.indexOf('entry crowd_merge(')).match(/validateOutputState\(0, State \{ (.*) \}\);/)?.[1];

describe('Studio crowd entry state', () => {
  it('carries the existing guidance fixture field when no incrementing counter is requested', () => {
    const source = inline.replaceAll('entries', 'participants');
    const result = writeCrowd(source, { entryKas: '1.5' });
    expect(result.ok).toBe(true);
    expect(state(result.source)).toBe('participants: participants');
    expect(readCrowd(result.source)).toEqual({ entryKas: '1.5', counter: '' });
  });

  it.each(['', ' ', '  ', '    ', '        ', '\t', ' \t '])('extracts contract fields in declaration order with indent %j', indent => {
    const source = [
      'contract Event(int initial, byte[32] first) {',
      indent + 'int entries = initial; bool open = true;',
      indent + 'byte [ 32 ]owner = first;',
      indent + 'int constant LIMIT = 7;',
      '    struct Receipt { int serial; }',
      '    function helper(int arg) : int {',
      '    int local = arg;',
      '    return local;',
      '    }',
      contribution,
      '}',
    ].join('\n');
    const fields = [field('int', 'entries'), field('bool', 'open'), field('byte[32]', 'owner')];
    expect(stateFields(source)).toEqual(fields);
    const result = writeCrowd(source, settings);
    expect(result.ok).toBe(true);
    expect(state(result.source)).toBe('entries: entries + n, open: open, owner: owner');
    expect(stateFields(result.source)).toEqual(fields);
    expect(removeCrowd(result.source)).toBe(source);
  });

  it('skips fake contracts, delimiters and assignments inside comments and quoted values', () => {
    const source = [
      '// contract Decoy() { int bogus = 1; }',
      ';; contract More() { bool wrong = true; }',
      '/* contract Ghost() { int notReal = 0; } */',
      'pragma silverscript ^0.1.0;contract/**/Event(int initial) {',
      '  /* } ; */ int /* first */ entries =',
      '    initial; // }',
      '  string label = "not a } or ; // \\" or /* token */";',
      '  /*',
      '    int fake = 3;',
      '  */',
      '  entry nested() { if (true) {',
      '    int ignored = 9;',
      '  } }',
      '  int also = (initial == 1) ? 2 : 3;',
      '} // contract Other() {}',
    ].join('\n');
    expect(stateFields(source)).toEqual([field('int', 'entries'), field('string', 'label'), field('int', 'also')]);
    const result = writeCrowd(source, settings);
    expect(result.ok).toBe(true);
    expect(state(result.source)).toBe('entries: entries + n, label: label, also: also');
    expect(removeCrowd(result.source)).toBe(source);
  });

  it('retains constants as constants, including when arrays and struct initializers occur in the same scope', () => {
    const source = [
      'contractEvent(int initial, byte[4] first) {',
      '  int constant SIZE = 4;',
      '  struct Pair { int left; int right; }',
      '  Pair pair = Pair { left: initial, right: 3 };',
      '  byte[SIZE] tag = first;',
      '  int entries = initial;',
      '  int[] counts = int[]{2, 1};',
      '}',
    ].join('\n');
    expect(stateFields(source)).toEqual([
      field('Pair', 'pair'), field('byte[SIZE]', 'tag'), field('int', 'entries'), field('int[]', 'counts'),
    ]);
    const result = writeCrowd(source, settings);
    expect(state(result.source)).toBe('pair: pair, tag: tag, entries: entries + n, counts: counts');
    expect(parse(result.source.replace('contractEvent(', 'contract Event(')).errors).toEqual([]);
    for (const counter of ['SIZE', 'tag', 'counts', 'pair']) expect(writeCrowd(source, { ...settings, counter }).ok).toBe(false);
  });

  it.each([inline, legacy, legacy.replaceAll('\n', '\r\n'), legacy.replace('\n}\n', '   \n\n\t}\n\n')])(
    'preserves source bytes over write, replace and remove, including line endings and trailing whitespace [%#]', source => {
      const first = writeCrowd(source, settings);
      expect(first.ok).toBe(true);
      expect(potEntries(first.source)).toEqual(['enter']);
      expect(readCrowd(first.source)).toEqual(settings);
      expect(writeCrowd(first.source, settings).source).toBe(first.source);
      const next = writeCrowd(first.source, { entryKas: '4.3' });
      expect(next.ok).toBe(true);
      expect(readCrowd(next.source)).toEqual({ entryKas: '4.3', counter: '' });
      expect(state(next.source)).toBe('entries: entries');
      expect(next.source.match(/entry crowd_merge\(/g)).toHaveLength(1);
      expect(removeCrowd(next.source)).toBe(source);
      if (source.includes('\r\n')) expect(next.source).not.toMatch(/(?<!\r)\n/);
    });

  it('repairs a previously generated empty state only from the actual source fields', () => {
    const generated = writeCrowd(legacy, { entryKas: '1' }).source;
    const broken = generated.replace('State { entries: entries }', 'State {  }');
    const repaired = writeCrowd(broken, settings);
    expect(repaired.ok).toBe(true);
    expect(state(repaired.source)).toBe('entries: entries + n');
    expect(removeCrowd(repaired.source)).toBe(legacy);
  });

  it.each([
    'int entries = 0; bool missing = ;',
    'int entries = 0; int entries = 1;',
    'int entries = 0; Mystery lost = initial;',
    'int entries = 0; byte[32 owner = first;',
    'int entries = 0 bool ready = true;',
    'int entries = 0; int missing = 2',
    'int entries = 0; string bad = "never closed;',
    'int entries = 0; /* unfinished',
    'int entries = 0; entry incomplete() { require(true);',
    'int entries = 0; } contract Extra() { bool other = false;',
  ])('refuses to write a partial field list for %s', body => {
    const source = 'contract Event(int initial) { ' + body + ' }';
    expect(stateFields(source)).toEqual([]);
    const result = writeCrowd(source, { entryKas: '1' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/contract|field|source/i);
    expect(result.source).toBeUndefined();
    expect(removeCrowd(source)).toBe(source);
  });

  it('ignores a misleading constant outside the owned block when reading the selected contribution', () => {
    const source = '// int constant CROWD_ENTRY = 99;\n' + legacy;
    const result = writeCrowd(source, settings);
    expect(readCrowd(result.source)).toEqual(settings);
    expect(removeCrowd(result.source)).toBe(source);
  });

  it('does not erase code on a broken, duplicated or hand-edited block', () => {
    const generated = writeCrowd(legacy, settings).source;
    const begin = generated.split('\n').find(line => line.includes('Studio. Begin.'));
    const end = generated.split('\n').find(line => line.includes('Studio. End.'));
    for (const source of [
      generated.replace(end, ''), generated.replace(begin, ''),
      generated.replace(end, end + '\n' + end),
      generated.replace(end, '    int manual = 7;\n' + end),
      generated.replace(end, '    // My source note must survive.\n' + end),
      generated.replace('require(n >= 1 && n <= CROWD_MAX);', 'require(n > 2);'),
    ]) {
      expect(writeCrowd(source, settings).ok).toBe(false);
      expect(removeCrowd(source)).toBe(source);
      expect(readCrowd(source)).toBeNull();
    }
    const quoted = '/*\n' + begin + '\n' + end + '\n*/\n' + legacy;
    expect(hasCrowd(quoted)).toBe(false);
    expect(removeCrowd(quoted)).toBe(quoted);
  });

  it('agrees with the project parser on attributes, parameters, helpers and generated State fields', () => {
    const source = [
      'contract Event(int initial) {',
      '   int entries = initial;',
      '   #[covenant(binding = cov)]',
      '   function update(int delta) : (int) { int inner = delta; return inner; }',
      '   int round = 9;',
      contribution,
      '}',
    ].join('\n');
    const contract = parse(source);
    expect(contract.errors).toEqual([]);
    expect(stateFields(source)).toEqual(contract.fields.map(({ type, name }) => ({ type, name })));
    const result = writeCrowd(source, settings);
    expect(result.ok).toBe(true);
    const after = parse(result.source);
    expect(after.errors).toEqual([]);
    expect(after.fields).toEqual(contract.fields);
    expect(state(result.source)).toBe('entries: entries + n, round: round');
  });

  it.each(['n', 'cid', 'value_in', 'receipt_prefix'])('refuses to shadow %s with a generated binding', name => {
    const source = legacy.replace('    int entries', '    int ' + name + ' = 1;\n    int entries');
    expect(stateFields(source)[0]).toEqual(field('int', name));
    const result = writeCrowd(source, settings);
    expect(result.ok).toBe(false);
    expect(result.error).toContain(name);
    expect(result.source).toBeUndefined();
  });

  it('does not duplicate declarations after both ownership markers are lost', () => {
    const src = writeCrowd(legacy, settings).source.replaceAll('written by Studio.', 'edited locally.');
    expect(removeCrowd(src)).toBe(src);
    expect(writeCrowd(src, settings).ok).toBe(false);
  });

  it('does not join a line comment to a later state field when the block has moved', () => {
    const generated = writeCrowd(legacy, settings).source;
    const moved = generated.replace('\n\n    // Crowd entry', ' // keep this note\n    // Crowd entry')
      .replace('Studio. End.\n}', 'Studio. End.\n    bool active = true;\n}');
    const expected = legacy.replace('\n}\n', ' // keep this note\n    bool active = true;\n}\n');
    expect(removeCrowd(moved)).toBe(expected);
    const result = writeCrowd(moved, settings);
    expect(result.ok).toBe(true);
    expect(state(result.source)).toBe('entries: entries + n, active: active');
    expect(removeCrowd(result.source)).toBe(expected);
  });

  it('leaves a generated section alone if it has been copied outside a contract', () => {
    const foreign = writeCrowd(legacy, settings).source.replace('contract Event(int initial)', 'function wrong()');
    expect(readCrowd(foreign)).toBeNull();
    expect(removeCrowd(foreign)).toBe(foreign);
    expect(writeCrowd(foreign, settings).ok).toBe(false);
  });
});
