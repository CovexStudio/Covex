import { it, expect } from 'vitest';
import { resolveKaspaScript } from './opcodeScript.js';
import { completions, declarations, inspectSource, partner, reindent } from './sourceTools.js';

const source = 'contract Vault(byte[32] key) {\n// entry fake() {}\nentry pay(sig proof) { require(checkSig(proof, key)); }\nentry refund() {}\n}';
const suggestions=(text,language='silver',at=text.length)=>completions(text,language,at).map(o=>o.name);

it('only navigates genuine names and distinguishes actor and contract syntax',()=>{
  const rows=declarations(source,'silver');
  expect(rows.map(r=>r.name)).toEqual(['Vault','key','pay','proof','refund']);
  for (const row of rows) expect(source.slice(row.start,row.end)).toBe(row.name);
  expect(declarations('actor Vault owns State { entry hold() emits none {} }','argent').map(r=>r.name)).toEqual(['Vault','hold']);
  expect(declarations('actor Vault owns State {}','silver')).toEqual([]);
  expect(inspectSource(source,'silver',source.lastIndexOf('proof')).links[0]).toMatchObject({name:'proof',line:3});
  expect(inspectSource(source,'silver',source.lastIndexOf('key')).links[0]).toMatchObject({name:'key',line:1});
  expect(inspectSource(source,'silver',source.indexOf('checkSig')).note).toContain('signature');
});
it('keeps completions local to the language, selected scope and complete editor token',()=>{
  expect(suggestions('req')).toContain('require');
  expect(suggestions('act','argent')).toContain('actor');
  expect(suggestions('act')).not.toContain('actor');
  expect(suggestions('con','argent')).not.toContain('contract');
  expect(suggestions('tx.')).toContain('tx.daa');
  expect(suggestions('OP_CHECKS','script')).toContain('OpCheckSig');
  expect(suggestions('OpData','script')).toEqual([]);
  expect(suggestions('OpPushData','script')).toEqual([]);
  expect(suggestions('aa20','script')).toEqual([]);
  expect(suggestions('/* req')).toEqual([]);
  expect(suggestions('"req')).toEqual([]);
  expect(suggestions('// check')).toEqual([]);
  expect(suggestions('# OP_EQ','script')).toEqual([]);
  expect(completions('reqbad','silver',3)[0]).toEqual({name:'require',start:0,end:6});
  const pr=source.replace('refund() {}','refund() { pro }');
  expect(suggestions(pr,'silver',pr.lastIndexOf('pro')+3)).not.toContain('proof');
});
it('shows only round-tripped assembly locations and respects comment markers',()=>{
  const a='Op2\nOp3 OpAdd # OpDup';
  expect(inspectSource(a,'script',a.indexOf('OpAdd')).bytes).toBe('93');
  expect(inspectSource(a,'script',a.indexOf('OpDup')).bytes).toBeUndefined();
  expect(inspectSource('525393','script',4).bytes).toBe('93');
  expect(partner('(# )\n)',0,'script')).toBe(5);
});
it('formats indentation without changing comments, strings or assembled bytes',()=>{
  const text='contract C() {\nentry spend() {\n/* { */\nstring s = "}";\n}\n}\n';
  expect(reindent(text,'silver').text).toBe('contract C() {\n  entry spend() {\n/* { */\n    string s = "}";\n  }\n}\n');
  expect(reindent('contract C() {','silver')).toMatchObject({at:13});
  expect(reindent('actor A owns State {\nentry check() {}\n}','argent').text).toContain('    entry');
  const raw='OpIf\nOp1\nOpElse\nOp0\nOpEndIf';
  const after=reindent(raw,'script').text;
  expect(after).toContain('  Op1');
  expect(resolveKaspaScript(after).hex).toBe(resolveKaspaScript(raw).hex);
});

it('keeps the archived proof byte inspectable without suggesting it as new code',()=>{
  expect(suggestions('OpZk','script')).not.toContain('OpZkPrecompile');
  expect(inspectSource('OpZkPrecompile','script',0).bytes).toBe('a6');
  expect(inspectSource('a6','script',0).bytes).toBe('a6');
});
