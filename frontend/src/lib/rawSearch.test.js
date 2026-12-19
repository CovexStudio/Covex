import {describe,it,expect} from 'vitest';
import {findText,replaceText,scriptDiagnostic} from './rawSearch.js';
import {resolveKaspaScript} from './opcodeScript.js';

describe('Script editor literal search',()=>{
  it('uses non-overlapping exact-case offsets and no regex syntax',()=>{
    expect(findText('OpAdd opadd OpAdd','OpAdd')).toEqual([0,12]);
    expect(findText('aaaaa','aa')).toEqual([0,2]);
    expect(findText('# .+ .+','.+')).toEqual([2,5]);
    expect(findText('51','')).toEqual([]);
  });
  it('preserves line endings, comments and literal replacement characters',()=>{
    const source='Op1\r\n# $& Op1\n"Op1"\rOp1';
    expect(replaceText(source,'Op1','$&',1)).toBe('Op1\r\n# $& $&\n"Op1"\rOp1');
    expect(replaceText(source,'Op1','$$','all')).toBe('$$\r\n# $& $$\n"$$"\r$$');
    expect(replaceText('AABBCC','BB','',0)).toEqual('AACC');
  });
  it('rejects invalid offsets and oversized expansions before allocation',()=>{
    expect(()=>replaceText('Op1','Op1','Op2',1)).toThrow(/match/);
    expect(()=>replaceText('0'.repeat(40000),'0','1'.repeat(40000),'all')).toThrow(/40,000/);
    expect(replaceText('0'.repeat(40000),'0','1','all')).toHaveLength(40000);
  });
  it('selects only the token at the assembler’s actual error location',()=>{
    const source='Op1 # abc\n  OpNotAnInstruction\nOp2';
    const result=resolveKaspaScript(source);
    expect(result.ok).toBe(false);
    const d=scriptDiagnostic(source,result.error);
    expect(source.slice(d.at,d.at+d.length)).toBe('OpNotAnInstruction');
    expect(scriptDiagnostic('Op2',result.error)).toBeNull();
    expect(scriptDiagnostic('Op2','No location')).toBeNull();
    expect(scriptDiagnostic('🚦','Line 1, column 1. Unexpected character.')).toMatchObject({length:2});
  });
});
