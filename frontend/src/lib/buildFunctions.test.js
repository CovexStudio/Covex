import { describe, expect, it } from 'vitest';
import { BUILD_FUNCTIONS, BUILD_GROUPS, applyBuildFunction, paletteRuleInput, resolveBuildValues } from './buildFunctions.js';

describe('build functions', () => {
  it('fills an empty editor with a contract the compiler can read', () => {
    const next = applyBuildFunction('', 'signature');
    expect(next).toContain('pragma silverscript ^0.1.0;');
    expect(next).toContain('entry spend(sig s, pubkey owner)');
    expect(next).toContain('require(checkSig(s, owner));');
  });

  it('stacks a condition into the last entry instead of starting another contract', () => {
    const start = applyBuildFunction('', 'one-output');
    const next = applyBuildFunction(start, 'signature');
    expect(next.match(/contract /g)).toHaveLength(1);
    expect(next.match(/entry /g)).toHaveLength(1);
    expect(next).toContain('tx.outputs.length == 1');
    expect(next).toContain('require(checkSig(s, owner));');
    expect(next).toContain('entry spend(sig s, pubkey owner)');
  });

  it('adds a second entry for a second path, and a third gets its own name', () => {
    const start = applyBuildFunction('', 'one-output');
    const two = applyBuildFunction(start, 'second-path');
    const three = applyBuildFunction(two, 'second-path');
    expect(two.match(/entry /g)).toHaveLength(2);
    expect(two).toContain('entry later()');
    expect(three).toContain('entry later2()');
    expect(three.match(/entry /g)).toHaveLength(3);
  });

  it('bakes three shared keys into the contract arguments', () => {
    const any = applyBuildFunction('', 'any-of-3');
    expect(any).toContain('contract Circle(pubkey a, pubkey b, pubkey c)');
    expect(any).toContain('checkSig(s, a) || checkSig(s, b) || checkSig(s, c)');
    const all = applyBuildFunction('', 'all-of-3');
    expect(all).toContain('require(checkSig(sa, a));');
    expect(all).toContain('require(checkSig(sc, c));');
    const two = applyBuildFunction('', 'two-of-3');
    expect(two).toContain('which == 1');
    expect(two).toContain('checkSig(s2, c)');
  });

  it('writes the fee percent into the share', () => {
    expect(applyBuildFunction('', 'share')).toContain('* 98');
    expect(applyBuildFunction('', 'share', { fee: '5' })).toContain('* 95');
    expect(applyBuildFunction('keep', 'share', { fee: '1' })).toBe('keep');
    const share = BUILD_FUNCTIONS.find((item) => item.id === 'share');
    expect(resolveBuildValues(share, { fee: '2' }).values.keep).toBe('98');
  });

  it('writes the extra amount rules the compiler accepts', () => {
    expect(applyBuildFunction('', 'exact', { kas: '1' })).toContain('== 100000000');
    expect(applyBuildFunction('', 'pay-rest', { kas: '1' })).toContain('tx.outputs[0].value == 100000000');
    expect(applyBuildFunction('', 'pay-rest')).toContain('tx.outputs[0].value + tx.outputs[1].value');
    expect(applyBuildFunction('', 'at-most', { count: '3' })).toContain('length <= 3');
    expect(applyBuildFunction('', 'even')).toContain('tx.outputs[0].value == tx.outputs[1].value');
    expect(applyBuildFunction('', 'fee-room')).toContain('<= tx.inputs[this.activeInputIndex].value');
    expect(applyBuildFunction('', 'exact-fraction', { parts: '4' })).toContain('/ 4');
    expect(applyBuildFunction('', 'divisible', { parts: '5' })).toContain('% 5 == 0');
    expect(applyBuildFunction('', 'either-fixed')).toContain('contract EitherFixed(pubkey a, pubkey b)');
    expect(applyBuildFunction('', 'known-bytes', { image: 'ab'.repeat(32) })).toContain('shown == byte[32](0xab');
    expect(applyBuildFunction('', 'exact-at', { index: '1', kas: '1' })).toContain('tx.outputs[1].value == 100000000');
    expect(applyBuildFunction('', 'greater', { kas: '2' })).toContain('> 200000000');
    expect(applyBuildFunction('', 'not-this', { kas: '1' })).toContain('!= 100000000');
    expect(applyBuildFunction('', 'conserve')).toContain('tx.outputs[0].value + tx.outputs[1].value ==');
    expect(applyBuildFunction('', 'either-count', { first: '1', second: '2' })).toContain('length == 1 || tx.outputs.length == 2');
    expect(applyBuildFunction('', 'named-amount')).toContain('entry spend(int amount)');
    expect(applyBuildFunction('', 'bool-path')).toContain('entry spend(bool takeOne)');
    expect(applyBuildFunction('', 'byte-len', { length: '32' })).toContain('pre.length == 32');
    const aged = applyBuildFunction(applyBuildFunction('', 'signature'), 'aged-path');
    expect(aged).toContain('entry aged()');
    expect(aged).toContain('this.ageDaa >= 864000');
  });

  it('turns a KAS fill-in into sompi', () => {
    expect(applyBuildFunction('', 'minimum', { kas: '1' })).toContain('>= 100000000');
    expect(applyBuildFunction('', 'fee-left', { fee: '0.001' })).toContain('- 100000');
  });

  it('bakes an owner key into the contract arguments', () => {
    const next = applyBuildFunction('', 'owner');
    expect(next).toContain('contract Owned(pubkey owner)');
    expect(next).toContain('entry spend(sig s)');
    const stacked = applyBuildFunction(applyBuildFunction('', 'one-output'), 'owner');
    expect(stacked).toContain('contract SingleOutput(pubkey owner)');
    expect(stacked).toContain('require(checkSig(s, owner));');
  });

  it('bakes a hash image the compiler accepts as a byte array cast', () => {
    const image = 'ab'.repeat(32);
    const next = applyBuildFunction('', 'blake2b', { image });
    expect(next).toContain(`blake2b(pre) == byte[32](0x${image})`);
    expect(next).toContain('byte[] pre');
    expect(applyBuildFunction('', 'sha256', { image })).toContain('sha256(pre)');
    expect(applyBuildFunction('', 'blake3', { image })).toContain('blake3(pre)');
    expect(applyBuildFunction('', 'blake2b')).toBe('');
    expect(applyBuildFunction('', 'blake2b', { image: '1'.repeat(64) })).toBe('');
  });

  it('leaves an unknown id alone and does not repeat a condition already present', () => {
    expect(applyBuildFunction('keep', 'nope')).toBe('keep');
    const once = applyBuildFunction('', 'age');
    expect(applyBuildFunction(once, 'age')).toBe(once);
  });

  it('writes an oracle key into the contract', () => {
    const next = applyBuildFunction('', 'oracle');
    expect(next).toContain('contract Oracle(pubkey oracle)');
    expect(next).toContain('entry spend(sig oracleSig)');
    expect(next).toContain('require(checkSig(oracleSig, oracle));');
    const stacked = applyBuildFunction(applyBuildFunction('', 'signature'), 'oracle');
    expect(stacked).toContain('pubkey oracle');
    expect(stacked).toContain('sig oracleSig');
    expect(stacked).toContain('require(checkSig(s, owner));');
    expect(stacked).toContain('require(checkSig(oracleSig, oracle));');
  });

  it('covers every group and lists each construct once', () => {
    const ids = BUILD_FUNCTIONS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(BUILD_GROUPS.map((group) => group.id)).toEqual(['keys', 'together', 'tx', 'time', 'logic', 'data', 'paths']);
    for (const item of BUILD_FUNCTIONS) {
      expect(BUILD_GROUPS.some((group) => group.id === item.group)).toBe(true);
      const input = {};
      for (const field of item.fields || []) {
        if (field.kind === 'hex32') input[field.id] = 'ab'.repeat(32);
      }
      expect(applyBuildFunction('', item.id, input)).toContain('contract ');
      expect(applyBuildFunction('', item.id, input)).toContain('entry ');
    }
  });

  it('adds a signed entry and a several-coin sum the script can check', () => {
    const signed = applyBuildFunction(applyBuildFunction('', 'signature'), 'signed-path', { entry: 'move' });
    expect(signed).toContain('entry spend(');
    expect(signed).toContain('entry move(sig s, pubkey owner)');
    expect(signed).toContain('require(checkSig(s, owner));');
    const coins = applyBuildFunction('', 'several-coins', { count: '3', fee: '2' });
    expect(coins).toContain('tx.inputs.length == 3');
    expect(coins).toContain('tx.inputs[0].value + tx.inputs[1].value + tx.inputs[2].value');
    expect(coins).not.toContain('tx.inputs[3]');
    expect(coins).toContain('* 98');
    const whole = applyBuildFunction('', 'several-coins', { count: '2', fee: '0' });
    expect(whole).toContain('if (100 == 100)');
    expect(whole).toContain('tx.outputs.length == 1');
  });
});

it('describes literal public bytes separately from hash images in Build', () => {
  const known = BUILD_FUNCTIONS.find(rule => rule.id === 'known-bytes');
  const hash = BUILD_FUNCTIONS.find(rule => rule.id === 'blake2b');
  expect(known.fields[0].label).toBe('Public bytes');
  expect(known.fields[0].help).toContain('exact bytes');
  expect(known.fields[0].help).not.toMatch(/hash/i);
  expect(hash.fields[0].label).toBe('Hash image');
  for (const rule of [known, hash]) {
    expect(resolveBuildValues(rule, {}).ok).toBe(false);
    expect(resolveBuildValues(rule, {image:'1'.repeat(64)}).ok).toBe(false);
    expect(resolveBuildValues(rule, {image:'ab'.repeat(32)}).ok).toBe(true);
  }
});

describe('inserting into an existing entry', () => {
  const age = (source) => applyBuildFunction(source, 'age', { age: '123' });
  const condition = 'require(this.ageDaa >= 123);';

  it('starts a new line in a compact entry and does not add the same condition twice', () => {
    const compact = 'contract Pine() {\n    entry spend(int limit) { require(limit > 5); }\n}';
    const once = age(compact);
    expect(once).toBe('contract Pine() {\n    entry spend(int limit) {\n        require(limit > 5);\n' +
      '        ' + condition + '\n    }\n}');
    expect(age(once)).toBe(once);
    const already = compact.replace('5);', '5); ' + condition);
    expect(age(already)).toBe(already);
  });

  it('retains line endings and the existing indentation of a multiline entry', () => {
    const start = 'contract Pine() {\r\n\tentry spend(int limit) {\r\n\t\trequire(limit > 5); // note\r\n';
    const end = '\t}\r\n}';
    const once = age(start + end);
    expect(once).toBe(start + '\t\t' + condition + '\r\n' + end);
    expect(age(once)).toBe(once);
  });

  it('ignores braces, apparent declarations and conditions inside comments and quoted text', () => {
    const start = 'contract Pine() {\n    entry spend() {\n' +
      '        // }\n        /*\n        ' + condition + '\n        */\n' +
      '        string text = "entry quoted() { } // }";\n';
    const end = '    }\n}\n// entry fake() { }';
    const once = age(start + end);
    expect(once).toBe(start + '        ' + condition + '\n' + end);
    expect(age(once)).toBe(once);
  });

  it('keeps an existing top-level condition with its trailing comment', () => {
    const source = 'contract Pine() {\n    entry spend() {\n        ' + condition + ' // already checked\n    }\n}';
    expect(age(source)).toBe(source);
  });

  it('still adds an unconditional requirement if only one branch checked it', () => {
    const start = 'contract Pine() {\n    entry spend(bool guard) {\n        if (guard) {\n' +
      '            ' + condition + '\n        }\n';
    const end = '    }\n}';
    expect(age(start + end)).toBe(start + '        ' + condition + '\n' + end);
  });
});

describe('comments and existing rule blocks', () => {
  it('does not mistake a heading in documentation for the rule it describes', () => {
    const source = 'contract Pine() {\n    entry spend() {\n        // Pay an amount\n    }\n}';
    const once = applyBuildFunction(source, 'pay-rest');
    expect(once).toContain('require(tx.outputs[0].value == 100000000);');
    expect(applyBuildFunction(once, 'pay-rest')).toBe(once);
  });

  it('uses the real constructor and retains annotated entry parameters', () => {
    const source = '// contract Example() {}\ncontract Pine() {\n' +
      '    entry spend(int limit /* keep ) */) { require(limit > 5); }\n}';
    const next = applyBuildFunction(source, 'owner');
    expect(next).toContain('// contract Example() {}\ncontract Pine(pubkey owner)');
    expect(next).toContain('entry spend(int limit /* keep ) */, sig s)');
    expect(next).toContain('require(checkSig(s, owner));');
    expect(applyBuildFunction(next, 'owner')).toBe(next);
  });

  it('inserts a new path before the closing brace and preserves trailing comments', () => {
    const source = 'contract Pine() { entry spend() { require(true); } }\n// entry later() { }';
    const next = applyBuildFunction(source, 'second-path');
    expect(next).toContain('    entry later()');
    expect(next.endsWith('}\n// entry later() { }')).toBe(true);
  });
});

it('applies each palette condition only once to a compact entry', () => {
  const source = 'pragma silverscript ^0.1.0;\ncontract Pine() {\n    entry spend() { require(true); }\n}';
  for (const rule of BUILD_FUNCTIONS) {
    // Additional paths intentionally receive new names on each insertion.
    if (rule.mode === 'entry') continue;
    const input = paletteRuleInput(rule);
    const once = applyBuildFunction(source, rule.id, input);
    expect(once, rule.id).not.toBe(source);
    expect(applyBuildFunction(once, rule.id, input), rule.id).toBe(once);
  }
});

it('does not count a generated block inside a branch as a top-level requirement', () => {
  const block = '        // Pay an amount\n' +
    '        require(tx.outputs.length == 2);\n' +
    '        require(tx.outputs[0].value == 100000000);\n' +
    '        require(tx.outputs[0].value + tx.outputs[1].value == tx.inputs[this.activeInputIndex].value);\n';
  const start = 'contract Pine() {\n    entry spend(bool guard) {\n        if (guard) {\n' + block + '        }\n';
  const end = '    }\n}';
  const once = applyBuildFunction(start + end, 'pay-rest');
  expect(once).toBe(start + block + end);
  expect(applyBuildFunction(once, 'pay-rest')).toBe(once);
});
