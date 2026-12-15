// ideLint.js (design stream, owner t308u). Inline errors and Format for the Studio code editor,
// built on the editor's own parsers: every language CodeMirror parses marks the spots it cannot
// read, so the same code finds them in HTML, CSS, JavaScript, JSON and SVG. Pure over EditorState.
import { ensureSyntaxTree, indentRange, syntaxTree } from '@codemirror/language';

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

/** Format: JSON pretty printed; every language re-indented by its parser; trailing spaces gone; one final newline. Returns the new text. */
export function formatState(state, path = '') {
  let text = state.doc.toString();
  if (/\.json$/i.test(path)) {
    try { return `${JSON.stringify(JSON.parse(text), null, 2)}\n`; } catch { /* leave bad JSON to the error marks */ }
  }
  const changes = indentRange(state, 0, state.doc.length);
  text = state.update({ changes }).state.doc.toString();
  text = text.split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '\n');
  return text;
}
