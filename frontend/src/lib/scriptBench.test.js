import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ScriptBench from '../pages/ScriptBench.jsx';
import { palette, compileProject, example, simulationKeys } from './logicProject.js';
import { resolveKaspaScript } from './opcodeScript.js';
import { disassemble, editProgram, findOpcodes, inspectProgram, instructionHex, literalHex } from './scriptBench.js';

describe('Advanced editor / exact literal encoding', () => {
  it.each([
    ['0','00'], ['1','51'], ['16','60'], ['17','0111'], ['-1','4f'], ['-2','0182'],
    ['127','017f'], ['128','028000'], ['-128','028080'], ['-255','02ff80'],
    ['9223372036854775807','08ffffffffffffff7f'], ['-9223372036854775807','08ffffffffffffffff'],
  ])('encodes signed magnitude %s', (n, hex) => {
    expect(literalHex('integer', n)).toBe(hex);
    expect(resolveKaspaScript('OpDrop ' + n).hex).toBe('75' + hex);
  });
  it('rejects fractional, ambiguous and out-of-range numbers', () => {
    for (const n of ['-0', '01', '0x10', '1e4', '4.1', '+2', '', 1, '9223372036854775808', '-9223372036854775808']) {
      expect(() => literalHex('integer', n)).toThrow();
    }
  });
  it('keeps literal byte contents distinct from numeric contents', () => {
    for (const [data, hex] of [['00','0100'],['01','51'],['81','4f'],['0x00 FF','0200ff'],['ff80','02ff80']]) {
      expect(literalHex('bytes', data)).toBe(hex);
    }
    for (const bad of ['', 'fff', 'xx', '00 0xff', '0x']) expect(() => literalHex('bytes', bad)).toThrow();
  });
  it('encodes length boundaries and checks final script size including prefix', () => {
    for (const [n, prefix] of [[75,'4b'],[76,'4c4c'],[255,'4cff'],[256,'4d0001'],[9997,'4d0d27']]) {
      expect(literalHex('bytes', 'ff'.repeat(n))).toBe(prefix + 'ff'.repeat(n));
    }
    expect(() => literalHex('bytes', 'ff'.repeat(9998))).toThrow(/10,000/);
  });
});

describe('Advanced editor / lossless instructions', () => {
  it('decodes every byte and only inserts the 205 permitted instructions', () => {
    let count = 0;
    for (const ref of palette) {
      const n = ref.byte;
      const data = n >= 1 && n <= 75 ? 'ff'.repeat(n) : '';
      const width = n >= 76 && n <= 78 ? 2 ** (n - 76) : 0;
      const fragment = ref.hex + '00'.repeat(width) + data;
      expect(disassemble(fragment)).toMatchObject([{ hex: fragment, ref, index: 0, offset: 0 }]);
      if (ref.usable) {
        expect(instructionHex(n, data)).toBe(fragment);
        expect(editProgram('', 0, 'append', fragment).hex).toBe(fragment);
        count++;
      } else {
        expect(() => instructionHex(n)).toThrow();
        expect(() => editProgram('', 0, 'append', fragment)).toThrow();
      }
    }
    expect(count).toBe(205);
  });
  it('lets the user choose a specific push prefix and requires an exact length', () => {
    expect(instructionHex(1, '01')).toBe('0101');
    expect(instructionHex(76, '01')).toBe('4c0101');
    expect(instructionHex(77, '01')).toBe('4d010001');
    expect(instructionHex(78, '01')).toBe('4e0100000001');
    expect(() => instructionHex(3, 'ff')).toThrow(/3 bytes/);
    expect(() => instructionHex(76, 'ff'.repeat(256))).toThrow(/255/);
    expect(() => instructionHex(0x51, '01')).toThrow(/carry data/);
  });
  it('retains explicit push prefixes, payloads, and unsupported bytes across structural edits', () => {
    const a = '4c01ff', b = '4d010051', c = '4e0200000001ff';
    const hex = a + b + c + 'ff';
    const rows = disassemble(hex);
    expect(rows.map(r => [r.offset, r.length, r.data])).toEqual([[0,3,'ff'],[3,4,'51'],[7,7,'01ff'],[14,1,'']]);
    expect(rows.map(r => r.hex).join('')).toBe(hex);
    expect(editProgram(hex,1,'up')).toEqual({ hex:b+a+c+'ff', index:0 });
    expect(editProgram(hex,1,'down')).toEqual({ hex:a+c+b+'ff', index:2 });
    expect(editProgram(hex,1,'duplicate')).toEqual({ hex:a+b+b+c+'ff', index:2 });
    expect(editProgram(hex,1,'before','52')).toEqual({ hex:a+'52'+b+c+'ff', index:1 });
    expect(editProgram(hex,1,'after','52')).toEqual({ hex:a+b+'52'+c+'ff', index:2 });
    expect(editProgram(hex,3,'replace','51')).toEqual({ hex:a+b+c+'51', index:3 });
    expect(editProgram(hex,3,'remove')).toEqual({ hex:a+b+c, index:2 });
    expect(editProgram(a,0,'remove')).toEqual({ hex:'', index:0 });
    expect(() => editProgram(hex,3,'duplicate')).toThrow();
  });
  it('rejects truncated pushes and prevents invalid edits', () => {
    for (const bad of ['4c','4d01','4effffffff','02aa','51ff4c01','xyz']) {
      expect(() => disassemble(bad)).toThrow();
      expect(() => editProgram(bad,0,'append','51')).toThrow();
    }
    expect(() => editProgram('51',1,'remove')).toThrow();
    expect(() => editProgram('51',0,'up')).toThrow();
    expect(() => editProgram('51',0,'down')).toThrow();
    expect(() => editProgram('51',0,'append','5151')).toThrow();
    expect(() => editProgram('51'.repeat(10000),0,'append','51')).toThrow(/10,000/);
  });
  it('filters by semantic category, name, alias, byte and availability', () => {
    expect(findOpcodes('')).toHaveLength(256);
    expect(findOpcodes('', '', true)).toHaveLength(205);
    expect(findOpcodes('OP_CHECKSIG', 'crypto')).toContain(palette[0xac]);
    expect(findOpcodes('OP_1')).toContain(palette[0x51]);
    expect(findOpcodes('0xFF')).toEqual([palette[255]]);
    expect(findOpcodes('ff','',true)).toEqual([]);
    expect(findOpcodes('0x76','arithmetic')).toEqual([]);
  });
});

describe('Advanced editor / source isolation', () => {
  const view = compileProject(example('savings','mainnet'), 'mainnet', simulationKeys().pub);
  const markup = raw => renderToStaticMarkup(createElement(ScriptBench, { raw, view }));
  it('previews generated rules without turning them into a raw script', () => {
    expect(inspectProgram('',view)).toMatchObject({ source:'rules', hex:view.redeem });
    expect(inspectProgram('',{ error:'missing' }).error).toMatch(/visual rules/);
    const html = markup('');
    expect(html).toContain('Load generated bytes');
    expect(html).toContain('sample public keys');
    expect(html).not.toContain('Move up');
  });
  it('requires explicit assembly conversion and retains malformed raw input for correction', () => {
    const asm = 'Op2 Op3 OpAdd Op5 OpEqual';
    expect(inspectProgram(asm,view)).toMatchObject({source:'assembly',hex:'5253935587'});
    expect(markup(asm)).toContain('Convert assembly to hex');
    expect(inspectProgram('4c',view)).toMatchObject({source:'hex',hex:'',rows:[]});
    expect(inspectProgram('OpNotARealOp',view).error).toBeTruthy();
    expect(inspectProgram('63',{error:'Missing ENDIF'}).rows).toHaveLength(1);
    expect(markup('63')).toContain('Move up');
    expect(markup('ff')).toContain('Reference only');
  });
});
