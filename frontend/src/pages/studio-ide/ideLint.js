// ideLint.js (design stream). Inline errors and Format for the Studio code editor,
// built on the editor's own parsers: every language CodeMirror parses marks the spots it cannot
// read, so the same code finds them in HTML, CSS, JavaScript, JSON and SVG. Pure over EditorState.
import { ensureSyntaxTree, indentRange, syntaxTree } from '@codemirror/language';
import { LIMITS } from '../../lib/platform/bundle.js';

/** Syntax problems: [{from, to, line, col, text}]. JSON also gets JSON.parse's own message. */
export function syntaxProblems(state, path = '', budgetMs = 120) {
  const tree = ensureSyntaxTree(state, state.doc.length, budgetMs) || syntaxTree(state);
  const out = [];
  const seen = new Set();
  tree.iterate({
    enter: (n) => {
      if (!n.type.isError) return undefined;
      const line = state.doc.lineAt(n.from);
      if (seen.has(line.number)) return false;
      seen.add(line.number);
      const near = state.doc.sliceString(n.from, Math.min(n.to, n.from + 24)).trim();
      out.push({ from: n.from, to: Math.max(n.to, Math.min(line.to, n.from + 1)), line: line.number, col: n.from - line.from + 1, text: near ? `This code does not read here: ${near}` : 'Something is missing here, such as a bracket, quote or semicolon.' });
      return false;
    },
  });
  if (/\.json$/i.test(path) && state.doc.length) {
    try { JSON.parse(state.doc.toString()); } catch (e) {
      const m = String(e.message).match(/position (\d+)/);
      const at = m ? Math.min(state.doc.length, Number(m[1])) : 0;
      const line = state.doc.lineAt(at);
      if (!seen.has(line.number)) out.push({ from: at, to: Math.min(state.doc.length, at + 1), line: line.number, col: at - line.from + 1, text: `JSON: ${String(e.message).replace(/^JSON\.parse: /, '')}` });
    }
  }
  return out.sort((a, b) => a.from - b.from).slice(0, 50);
}

// Use the parser for validation only. The original tokens retain the exact
// number spelling, object order, escapes and even repeated object keys.
function formatJson(text) {
  try { JSON.parse(text); } catch { return text; }
  const tokens = /"(?:[^"\\]|\\.)*"|[{}[\],:]|[\w+.-]+/g;
  let out = '', previous = '', depth = 0;
  for (const [token] of text.matchAll(tokens)) {
    const closing = token === '}' || token === ']';
    const opened = previous === '{' || previous === '[';
    if (closing) depth--;
    if (previous === ':') out += ' ';
    else if (opened !== closing || previous === ',') {
      // Avoid quadratic output on deeply nested input.
      if (out.length + depth * 2 + 2 > LIMITS.file) return text;
      out += '\n' + '  '.repeat(depth);
    }
    out += token;
    if (token === '{' || token === '[') depth++;
    previous = token;
  }
  return new TextEncoder().encode(out).length < LIMITS.file ? out + '\n' : text;
}

// Keep entire lines that belong to multiline literals. Indentation can be
// part of the content, including the spaces before a closing backtick.
const verbatim = new Set(['TemplateString', 'TemplateType', 'String', 'StringLiteral', 'JSXElement', 'BlockComment', 'Comment']);

export function formatState(state, path = '') {
  const text = state.doc.toString();
  if (/\.json$/i.test(path)) return formatJson(text);
  // Whitespace in markup, Markdown and raw data may itself be user content.
  // Only reindent complete programs and style sheets with a reliable parse.
  const tree = ensureSyntaxTree(state, state.doc.length, 120);
  if (!tree || !['Script', 'StyleSheet'].includes(tree.topNode.name)) return text;
  const keep = new Set();
  let invalid = false;
  tree.iterate({
    enter(node) {
      if (node.type.isError) invalid = true;
      if (!verbatim.has(node.name)) return;
      const start = state.doc.lineAt(node.from).number;
      const end = state.doc.lineAt(node.to).number;
      if (end > start) for (let i = start; i <= end; i++) keep.add(i);
    },
  });
  if (invalid) return text;
  const changes = indentRange(state, 0, state.doc.length);
  const lines = changes.apply(state.doc).toString().split('\n');
  for (let i = 0; i < lines.length; i++) {
    lines[i] = keep.has(i + 1) ? state.doc.line(i + 1).text : lines[i].replace(/[ \t]+$/, '');
  }
  while (lines.length && !lines.at(-1)) lines.pop();
  return lines.length ? lines.join('\n') + '\n' : text;
}
