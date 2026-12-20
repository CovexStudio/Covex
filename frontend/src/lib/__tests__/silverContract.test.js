import { describe, it, expect } from 'vitest';
import {
  parseContractSignature,
  encodeArg,
  buildConstructorArgs,
  isDialectRejection,
  diagnosticLine,
  lineRange,
  highlightSegments,
  inputKindFor,
  isByteShaped,
} from '../silverContract.js';

// The Build editor could not compile any contract that declares constructor
// parameters, because it POSTed `{source}` and nothing else. These grade the
// pieces that fix that, plus the highlighter the same editor draws with.
//
// The fixtures are REAL. Every compiler message quoted below was produced on
// 2026-09-11, either by POST https://api.covex.studio/compile (the binary
// installed on the box) or by kaspanet/silverscript built at tag v1.0.0.

describe('reading a contract signature out of the source', () => {
  it('reads the name and every parameter, types with brackets included', () => {
    const sig = parseContractSignature(
      'pragma silverscript ^0.1.0;\n\ncontract Vault(int limit, bool enabled, byte[4] tag) {\n}\n'
    );
    expect(sig.name).toBe('Vault');
    expect(sig.params).toEqual([
      { type: 'int', name: 'limit' },
      { type: 'bool', name: 'enabled' },
      { type: 'byte[4]', name: 'tag' },
    ]);
  });

  it('reports a parameterless contract as parameterless, not as absent', () => {
    // The difference decides whether the panel appears at all, and "no contract
    // here" (the DSL path) must not look like "a contract taking nothing".
    const sig = parseContractSignature('contract Simple() {\n    entry go() {}\n}');
    expect(sig).not.toBeNull();
    expect(sig.name).toBe('Simple');
    expect(sig.params).toEqual([]);
  });

  it('returns null for a source that declares no contract', () => {
    expect(parseContractSignature('')).toBeNull();
    expect(parseContractSignature('Covenant MyVault {\n  fee: 0\n}')).toBeNull();
  });

  it('does not read a contract out of a comment', () => {
    // A commented-out signature would put the panel into a state the compiler
    // disagrees with, and the author would be asked for arguments nothing takes.
    const commented = '// contract Ghost(int x) {}\n/* contract Other(int y) {} */\n;; contract Third(int z)\n';
    expect(parseContractSignature(commented)).toBeNull();
    const real = `${commented}contract Real(bool flag) {}`;
    expect(parseContractSignature(real)).toMatchObject({
      name: 'Real',
      params: [{ type: 'bool', name: 'flag' }],
    });
  });

  it('collects identical arguments for the compact forms accepted by pinned silverc', () => {
    for (const header of [
      'pragma silverscript ^0.1.0; contract Event(int initial)',
      'pragma silverscript ^0.1.0;contract Event(int initial)',
      'pragma silverscript ^0.1.0;/* x, */ contract/**/Event(int/**/initial,)',
      '/* ignored */ contract\fEvent\t( /* not a parameter, */ int initial, // x,\n)',
      'contractEvent(int initial)',
    ]) {
      const source = header + ' { int value = initial; entry claim(int answer) { require(answer == value); } }';
      const parsed = parseContractSignature(source);
      expect(parsed).toEqual({ name: 'Event', params: [{ name: 'initial', type: 'int' }] });
      expect(buildConstructorArgs(parsed.params, { initial: '7' })).toEqual({
        args: [{ kind: 'int', value: 7, data: 7 }],
      });
      expect(highlightSegments(source).map(t => t.text).join('')).toBe(source);
    }
  });

  it('skips fake headers, reads array boundaries and preserves the original diagnostic line', () => {
    const source = '// /* contract Ghost(bool first) {}\r\npragma silverscript ^0.1.0; /* a,\r\n' +
      '界 */\tcontract C(byte[\n4]tag, // ignored,\n int b,) {}';
    expect(parseContractSignature(source)).toEqual({ name: 'C', params: [
      { name: 'tag', type: 'byte[4]' }, { name: 'b', type: 'int' },
    ] });
    const row = diagnosticLine('--> 3:16\nThis contract declares 2 constructor parameter(s) but 0 were supplied.');
    const { start } = lineRange(source, row);
    expect(source[start + 15]).toBe('(');
    expect(parseContractSignature('"a\\"; contract Ghost(int x) {}"')).toBeNull();
    expect(parseContractSignature('/* contract Hidden(int x) {}')).toBeNull();
    expect(parseContractSignature('contract C(int x, { entry go() {} }')).toBeNull();
    expect(parseContractSignature('contract C(int x,,int y) {}').unparsed).toBeTruthy();
  });

  it('does not mistake a longer word ending in "contract" for the keyword', () => {
    expect(parseContractSignature('int subcontract(int a) {}')).toBeNull();
  });
});

describe('encoding one value per parameter', () => {
  it('writes BOTH content keys for the types the two compilers spell alike', () => {
    // This is the whole compatibility bridge: `data` is what the installed
    // binary reads, `value` what v1 reads, and serde ignores the other one.
    for (const [type, raw] of [['int', '100'], ['bool', 'true'], ['byte', '7']]) {
      const { arg } = encodeArg(type, raw);
      expect(arg, type).toBeDefined();
      expect(arg.value, `${type} value`).toEqual(arg.data);
      expect(Object.keys(arg).sort()).toEqual(['data', 'kind', 'value']);
    }
  });

  it('encodes an int as the compiler reads it', () => {
    expect(encodeArg('int', '100').arg).toEqual({ kind: 'int', value: 100, data: 100 });
    expect(encodeArg('int', '-42').arg).toEqual({ kind: 'int', value: -42, data: -42 });
    // underscores are how the tutorial writes large numbers
    expect(encodeArg('int', '2_592_000').arg.value).toBe(2592000);
  });

  it('refuses a number it cannot encode exactly rather than rounding it', () => {
    // A silently rounded amount is a wrong script on the money path.
    expect(encodeArg('int', '9007199254740993').error).toMatch(/exactly/);
    expect(encodeArg('int', '1.5').error).toMatch(/whole numbers/);
    expect(encodeArg('int', '').error).toMatch(/required/);
  });

  it('holds a byte to 0..255', () => {
    expect(encodeArg('byte', '255').arg.value).toBe(255);
    expect(encodeArg('byte', '256').error).toMatch(/0 to 255/);
  });

  it('spells a string differently per dialect, because the two compilers do', () => {
    expect(encodeArg('string', 'hi', 'portable').arg.kind).toBe('text');
    expect(encodeArg('string', 'hi', 'legacy').arg.kind).toBe('string');
  });

  it('encodes byte-shaped types from hex, and holds them to their exact length', () => {
    const pk = '03'.repeat(32);
    const { arg } = encodeArg('pubkey', pk);
    expect(arg.kind).toBe('bytes');
    expect(arg.value).toHaveLength(32);
    expect(arg.value[0]).toBe(3);
    expect(encodeArg('pubkey', '03'.repeat(31)).error).toMatch(/exactly 32 bytes/);
    expect(encodeArg('sig', '00'.repeat(65)).arg.value).toHaveLength(65);
    expect(encodeArg('byte[4]', '53494c56').arg.value).toEqual([83, 73, 76, 86]);
    // and a free-length byte[] takes whatever it is given
    expect(encodeArg('byte[]', 'aabb').arg.value).toEqual([170, 187]);
  });

  it('accepts hex with an 0x prefix or spaces, and rejects what is not hex', () => {
    expect(encodeArg('byte[2]', '0xaabb').arg.value).toEqual([170, 187]);
    expect(encodeArg('byte[2]', 'aa bb').arg.value).toEqual([170, 187]);
    expect(encodeArg('byte[2]', 'zzzz').error).toMatch(/hex/);
    expect(encodeArg('byte[2]', 'aab').error).toMatch(/even number/);
  });

  it('says plainly that the legacy compiler has no byte-shaped argument at all', () => {
    // Verified against the live compiler: `{"kind":"bytes",...}` comes back
    // "unknown variant `bytes`". Surfacing that raw would read as our bug.
    const { error } = encodeArg('pubkey', '03'.repeat(32), 'legacy');
    expect(error).toMatch(/cannot take a pubkey constructor argument/);
  });

  it('refuses a type it does not know rather than inventing an encoding', () => {
    expect(encodeArg('Config', 'x').error).toMatch(/cannot encode/);
    expect(inputKindFor('Config')).toBe('unsupported');
  });
});

describe('building the whole argument list', () => {
  const params = [
    { type: 'int', name: 'limit' },
    { type: 'bool', name: 'enabled' },
  ];

  it('produces the list in declaration order, because the compiler is positional', () => {
    const { args } = buildConstructorArgs(params, { limit: '100', enabled: 'true' });
    expect(args).toEqual([
      { kind: 'int', value: 100, data: 100 },
      { kind: 'bool', value: true, data: true },
    ]);
  });

  it('reports every bad field at once, keyed by parameter name', () => {
    const { args, errors } = buildConstructorArgs(params, { limit: 'abc', enabled: 'true' });
    expect(args).toBeUndefined();
    expect(errors).toHaveProperty('limit');
    expect(errors.enabled).toBeUndefined();
  });
});

describe('knowing when to retry in the other dialect', () => {
  it('recognises the real rejections both compilers produce', () => {
    // Both strings below were produced by an actual compiler on 2026-09-11.
    expect(isDialectRejection('unknown variant `bytes`, expected one of `int`, `bool`')).toBe(true);
    expect(isDialectRejection('failed to parse constructor args legacy.json: missing field `value` at line 1 column 26')).toBe(true);
    expect(isDialectRejection('invalid type: sequence, expected struct variant ExprKind::Array')).toBe(true);
  });

  it('does not retry on a real compile error, which would just fail twice', () => {
    expect(isDialectRejection('compile error: undefined identifier: nope')).toBe(false);
    expect(isDialectRejection('compile error: unsupported feature: type mismatch')).toBe(false);
    expect(isDialectRejection('')).toBe(false);
  });
});

describe('pointing at the line the compiler named', () => {
  // The real message, verbatim, from the live compiler.
  const PARSE_ERROR = [
    'compile error: parse error:  --> 5:17',
    '  |',
    '5 |         require(;',
    '  |                 ^---',
    '  |',
    '  = error: expected unary or TxVar',
  ].join('\n');

  it('reads the line out of the span header', () => {
    expect(diagnosticLine(PARSE_ERROR)).toBe(5);
  });

  it('takes the line, not the column', () => {
    // 17 is the column. A jump to line 17 of a 7 line file is worse than none.
    expect(diagnosticLine(PARSE_ERROR)).not.toBe(17);
  });

  it('finds no line where the compiler named none', () => {
    expect(diagnosticLine('compile error: undefined identifier: nope')).toBeNull();
    // and does not scrape a number out of the message body
    expect(diagnosticLine('compile error: unsupported feature: byte[32] expected')).toBeNull();
    expect(diagnosticLine(null)).toBeNull();
  });

  it('turns a line number into the exact character range to select', () => {
    const src = 'aaa\nbb\nc';
    expect(lineRange(src, 1)).toEqual({ start: 0, end: 3 });
    expect(lineRange(src, 2)).toEqual({ start: 4, end: 6 });
    expect(lineRange(src, 3)).toEqual({ start: 7, end: 8 });
    expect(src.slice(4, 6)).toBe('bb');
  });

  it('returns nothing for a line the source does not have', () => {
    expect(lineRange('one line', 2)).toBeNull();
    expect(lineRange('one line', 0)).toBeNull();
  });
});

describe('the highlight overlay', () => {
  const SOURCE = [
    'pragma silverscript ^0.1.0;',
    '',
    '// a comment with "quotes" and 123',
    'contract Vault(int limit) {',
    '    entry spend(sig s, pubkey pk) {',
    '        require(this.activeInputIndex >= 0);',
    '        require(tx.outputs.length == 2);',
    '        string label = "hello";',
    '    }',
    '}',
  ].join('\n');

  it('LOSES NOTHING: joining the segments reproduces the source exactly', () => {
    // The invariant that keeps the overlay aligned with the textarea under it.
    // A highlighter that drops one character shifts every following line and
    // the colours stop describing the code the caret is in.
    const segments = highlightSegments(SOURCE);
    expect(segments.map((s) => s.text).join('')).toBe(SOURCE);
  });

  it('loses nothing on sources built to break a tokeniser', () => {
    for (const awkward of [
      '',
      '\n\n\n',
      'unterminated "string',
      '/* unterminated comment',
      '   trailing spaces   ',
      'ünïcödé identifiers and emoji',
      '0x1f 1_000 999',
      '}}}{{{',
    ]) {
      expect(highlightSegments(awkward).map((s) => s.text).join(''), awkward).toBe(awkward);
    }
  });

  it('colours a comment as a comment even when it contains code and quotes', () => {
    const seg = highlightSegments(SOURCE).find((s) => s.text.startsWith('// a comment'));
    expect(seg).toBeDefined();
    expect(seg.cls).toBe('sv-comment');
    // the whole line is one comment segment, not a comment plus a stray string
    expect(seg.text).toContain('"quotes"');
    expect(seg.text).toContain('123');
  });

  it('colours introspection as one token, dots included', () => {
    const segs = highlightSegments(SOURCE);
    const intro = segs.filter((s) => s.cls === 'sv-builtin').map((s) => s.text);
    expect(intro).toContain('this.activeInputIndex');
    expect(intro).toContain('tx.outputs.length');
  });

  it('separates keywords from type names, so they can be coloured apart', () => {
    const segs = highlightSegments(SOURCE);
    const byClass = (c) => segs.filter((s) => s.cls === c).map((s) => s.text);
    expect(byClass('sv-keyword')).toContain('contract');
    expect(byClass('sv-keyword')).toContain('require');
    expect(byClass('sv-type')).toContain('int');
    expect(byClass('sv-type')).toContain('pubkey');
    expect(byClass('sv-type')).not.toContain('contract');
  });

  it('colours a string and a number', () => {
    const segs = highlightSegments(SOURCE);
    expect(segs.some((s) => s.cls === 'sv-string' && s.text === '"hello"')).toBe(true);
    expect(segs.some((s) => s.cls === 'sv-number')).toBe(true);
  });

  it('is re-runnable: the same input gives the same answer every time', () => {
    // A module-level regex with the /g flag carries lastIndex between calls, and
    // forgetting to reset it makes the SECOND render of the same buffer wrong.
    const first = highlightSegments(SOURCE);
    const second = highlightSegments(SOURCE);
    expect(second).toEqual(first);
  });
});

describe('the input affordance each type deserves', () => {
  it('routes each type to a field a person can actually fill', () => {
    expect(inputKindFor('bool')).toBe('bool');
    expect(inputKindFor('int')).toBe('number');
    expect(inputKindFor('temporal')).toBe('number');
    expect(inputKindFor('byte')).toBe('number');
    expect(inputKindFor('string')).toBe('text');
    expect(inputKindFor('pubkey')).toBe('hex');
    expect(inputKindFor('byte[32]')).toBe('hex');
  });

  it('knows which types are carried as bytes', () => {
    expect(isByteShaped('pubkey')).toBe(true);
    expect(isByteShaped('sig')).toBe(true);
    expect(isByteShaped('datasig')).toBe(true);
    expect(isByteShaped('byte[8]')).toBe(true);
    expect(isByteShaped('byte[]')).toBe(true);
    expect(isByteShaped('byte')).toBe(false);
    expect(isByteShaped('int')).toBe(false);
  });
});
