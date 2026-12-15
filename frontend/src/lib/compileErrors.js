// compileErrors.js (grokbot3 gb3studio2). Turns a silverc diagnostic into a line, a column, one plain
// sentence and an optional hint. The raw compiler text is kept so it can sit behind a disclosure.
//
// Verified against the live compiler:
//   compile error: parse error:  --> 5:27 ... = error: expected unary ... help: statements must end with ';'
//   compile error: unsupported feature: checkSig() argument 'publicKey' expects pubkey, got unknown

const PLAIN = [
  [/^expected unary$/i, 'An expression is missing here.'],
  [/^parsing error occurred\.?$/i, 'The compiler cannot read this line.'],
  [/^expected (.+)$/i, (m) => `The compiler expected ${m[1]} here.`],
];

function plainParse(text) {
  const t = String(text || '').trim();
  for (const [re, out] of PLAIN) {
    const m = re.exec(t);
    if (m) return typeof out === 'function' ? out(m) : out;
  }
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * @param {string} raw the compiler message
 * @returns {{kind: 'parse'|'semantic'|'args'|'other', line: number|null, column: number|null, message: string, hint: string, raw: string}}
 */
export function formatCompileError(raw) {
  const text = String(raw || '').trim();
  const base = { line: null, column: null, hint: '', raw: text };
  if (!text) return { kind: 'other', ...base, message: 'The compile failed.' };

  const span = /-->\s*(\d+):(\d+)/.exec(text);
  if (/parse error/i.test(text) || span) {
    const err = /=\s*error:\s*([^\n]+)/i.exec(text);
    const help = /help:\s*([^\n]+)/i.exec(text);
    return {
      kind: 'parse',
      line: span ? Number(span[1]) : null,
      column: span ? Number(span[2]) : null,
      message: plainParse(err ? err[1] : 'parse error'),
      hint: help ? help[1].trim().replace(/^./, (c) => c.toUpperCase()).replace(/\.?$/, '.') : '',
      raw: text,
    };
  }

  const unsupported = /compile error:\s*unsupported feature:\s*([^\n]+)/i.exec(text);
  if (unsupported) {
    const body = unsupported[1].trim();
    const arg = /^(\w+)\(\) argument '(\w+)' expects (\w+), got (\w+)/.exec(body);
    if (arg) {
      const [, fn, name, want, got] = arg;
      return { kind: 'semantic', ...base, message: `${fn}() needs a ${want} for ${name}, but it got ${got === 'unknown' ? 'a name the contract does not define' : `a ${got}`}.`, hint: got === 'unknown' ? 'Check the spelling of the name you passed.' : '' };
    }
    return { kind: 'semantic', ...base, message: plainParse(body.replace(/\.$/, '')) + '.' };
  }

  const args = /declares (\d+) constructor parameter\(s\) but (\d+) were supplied/i.exec(text);
  if (args) {
    return { kind: 'args', ...base, message: `The contract takes ${args[1]} constructor value${args[1] === '1' ? '' : 's'}, ${args[2]} given.`, hint: 'Fill every value under the editor, then compile.' };
  }

  const generic = /compile error:\s*([^\n]+)/i.exec(text);
  return { kind: 'other', ...base, message: plainParse((generic ? generic[1] : text.split('\n')[0]).replace(/\.$/, '')) + '.' };
}

/** One line for a status strip or a screen reader: "Line 5, column 27: An expression is missing here." */
export function compileErrorSummary(raw) {
  const f = formatCompileError(raw);
  const where = f.line ? `Line ${f.line}${f.column ? `, column ${f.column}` : ''}: ` : '';
  return `${where}${f.message}`;
}
