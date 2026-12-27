import { useEffect, useId, useRef } from 'react';
import { EditorView, ViewPlugin, Decoration, hoverTooltip, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, rectangularSelection, crosshairCursor, dropCursor } from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import { reopenEditor } from './editorState.js';
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo } from '@codemirror/commands';
import { foldGutter, foldKeymap, indentOnInput, bracketMatching, syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { shown, glsl, silver } from './ideLang.js';
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { searchKeymap, highlightSelectionMatches, search } from '@codemirror/search';
import { syntaxProblems, formatState } from './ideLint.js';

// Inline errors (design stream): a wavy underline where the parser could not read the
// code, a hover note that says what is wrong, and the list sent to the Problems panel.
function errorMarks(path, report) {
  const mark = Decoration.mark({ class: 'cm-ide-err' });
  const build = (state) => {
    const list = syntaxProblems(state, path);
    report?.(list);
    return { list, deco: Decoration.set(list.filter((p) => p.to > p.from).map((p) => mark.range(p.from, Math.min(state.doc.length, p.to))), true) };
  };
  const plugin = ViewPlugin.fromClass(class {
    constructor(view) { this.v = build(view.state); this.t = null; }
    update(u) {
      if (!u.docChanged) return;
      // Keep the old marks in step with the edit until the parser has looked again.
      this.v = { list: this.v.list.map((p) => ({ ...p, from: u.changes.mapPos(p.from), to: u.changes.mapPos(p.to, 1) })), deco: this.v.deco.map(u.changes) };
      clearTimeout(this.t);
      const view = u.view;
      this.t = setTimeout(() => { this.v = build(view.state); view.dispatch({}); }, 350);
    }
    destroy() { clearTimeout(this.t); }
    get decorations() { return this.v.deco; }
  }, { decorations: (p) => p.decorations });
  const tip = hoverTooltip((view, pos) => {
    const p = view.plugin(plugin);
    const hit = p?.v.list.find((x) => pos >= x.from - 1 && pos <= x.to + 1);
    if (!hit) return null;
    return { pos: hit.from, end: hit.to, above: true, create: () => { const dom = document.createElement('div'); dom.className = 'cm-ide-err-tip'; dom.textContent = `Line ${hit.line}: ${hit.text}`; return { dom }; } };
  });
  return [plugin, tip];
}

function langFor(path) {
  const ext = shown(path).split('.').pop().toLowerCase();
  if (ext === 'ts' || ext === 'tsx' || ext === 'jsx') return javascript({ typescript: ext !== 'jsx', jsx: ext !== 'ts' });
  if (ext === 'md') return markdown();
  if (ext === 'glsl' || ext === 'vert' || ext === 'frag' || ext === 'wgsl') return glsl();
  if (ext === 'sil') return silver();
  if (ext === 'html') return html({ autoCloseTags: true });
  if (ext === 'css') return css();
  if (ext === 'json') return json();
  if (ext === 'svg') return html();
  if (ext === 'js' || ext === 'mjs') return javascript();
  return [];
}

const theme = EditorView.theme({
  '&': { backgroundColor: 'transparent', color: '#e8edf2', height: '100%', fontSize: '0.8438rem' },
  '.cm-scroller': { fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", lineHeight: '1.65' },
  '.cm-content': { caretColor: '#49eacb', padding: '0.625rem 0 40vh' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#49eacb', borderLeftWidth: '2px' },
  '.cm-gutters': { backgroundColor: 'transparent', color: '#7e92a6', border: 'none', paddingLeft: '0.375rem' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 0.75rem 0 0.375rem', minWidth: '2.125rem' },
  '.cm-activeLine': { backgroundColor: 'rgba(73,234,203,0.045)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#49eacb' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'rgba(73,234,203,0.22) !important' },
  '.cm-selectionMatch': { backgroundColor: 'rgba(112,199,255,0.16)' },
  '.cm-matchingBracket': { backgroundColor: 'rgba(73,234,203,0.18)', outline: '1px solid rgba(73,234,203,0.45)' },
  '.cm-foldGutter .cm-gutterElement': { color: '#7e92a6' },
  '.cm-tooltip': { backgroundColor: '#0b1116', border: '1px solid rgba(73,234,203,0.28)', borderRadius: '0.625rem', color: '#e8edf2', overflow: 'hidden' },
  '.cm-tooltip-autocomplete > ul': { fontFamily: "'JetBrains Mono', monospace", maxHeight: '17.5rem' },
  '.cm-tooltip-autocomplete > ul > li': { padding: '0.25rem 0.625rem' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'rgba(73,234,203,0.16)', color: '#ffffff' },
  '.cm-completionDetail': { color: '#7fa3b8', marginLeft: '0.625rem', fontStyle: 'normal' },
  '.cm-completionInfo': { backgroundColor: '#0b1116', border: '1px solid rgba(73,234,203,0.28)', padding: '0.5rem 0.625rem', maxWidth: '20rem' },
  '.cm-panels': { backgroundColor: '#070b0f', color: '#e8edf2', borderColor: 'rgba(255,255,255,0.08)' },
  '.cm-panel.cm-search input, .cm-panel.cm-search button': { fontSize: '0.8125rem' },
  '.cm-searchMatch': { backgroundColor: 'rgba(255,200,87,0.22)' },
}, { dark: true });

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword], color: '#ff7ab6' },
  { tag: [t.definitionKeyword, t.modifier], color: '#ff7ab6' },
  { tag: [t.string, t.special(t.string), t.regexp], color: '#9cf2a6' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#ffc857' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#70c7ff' },
  { tag: [t.propertyName], color: '#c9d7e3' },
  { tag: [t.variableName], color: '#e8edf2' },
  { tag: [t.definition(t.variableName)], color: '#ffffff' },
  { tag: [t.typeName, t.className], color: '#49eacb' },
  { tag: [t.tagName], color: '#49eacb' },
  { tag: [t.attributeName], color: '#ffc857' },
  { tag: [t.attributeValue], color: '#9cf2a6' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#7e92a6', fontStyle: 'italic' },
  { tag: [t.operator, t.punctuation, t.bracket], color: '#93a4b4' },
  { tag: [t.heading], color: '#ffffff', fontWeight: '700' },
  { tag: [t.unit], color: '#ffc857' },
  { tag: [t.color], color: '#ffc857' },
]);

export default function IdeEditor({ path, value, onChange, completions, states, fontSize, apiRef, onCursor, onProblems }) {
  const tabHint = useId();
  const hostRef = useRef(null);
  const viewRef = useRef(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onCursorRef = useRef(onCursor);
  onCursorRef.current = onCursor;
  const compRef = useRef(completions);
  compRef.current = completions;
  const fontComp = useRef(new Compartment());
  const onProblemsRef = useRef(onProblems);
  onProblemsRef.current = onProblems;

  useEffect(() => {
    if (!hostRef.current) return undefined;
    const source = (ctx) => {
      const word = ctx.matchBefore(/[\w.$]+/);
      if (!word || (word.from === word.to && !ctx.explicit)) return null;
      return { from: word.from, options: compRef.current || [], validFor: /^[\w.$]*$/ };
    };
    const state = reopenEditor(states.current.get(path), value ?? '', [
      lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), drawSelection(), dropCursor(),
      rectangularSelection(), crosshairCursor(), history(), foldGutter(), indentOnInput(), bracketMatching(), closeBrackets(),
      highlightSelectionMatches(), search({ top: true }), theme, syntaxHighlighting(highlight), langFor(path),
      EditorState.tabSize.of(2),
      errorMarks(path, (list) => onProblemsRef.current?.(path, list)),
      fontComp.current.of(EditorView.theme({ '&': { fontSize: `${(fontSize || 13.5) / 16}rem` } })),
      autocompletion({ override: String(path).match(/\.(m?js|html)$/) || (path === 'paths.json' && completions?.length) ? [source] : undefined, icons: false }),
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...searchKeymap, indentWithTab]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) onChangeRef.current?.(u.state.doc.toString());
        if (u.selectionSet || u.docChanged) {
          const head = u.state.selection.main.head;
          const line = u.state.doc.lineAt(head);
          onCursorRef.current?.({ line: line.number, col: head - line.from + 1, lines: u.state.doc.lines });
        }
      }),
      EditorView.contentAttributes.of({ 'aria-label': `Code of ${path}`, 'aria-describedby': tabHint }),
    ]);
    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    // Format keeps the cursor on the same line and is one undo step.
    const format = () => {
      const next = formatState(view.state, path);
      const cur = view.state.doc.toString();
      if (next === cur) return false;
      const line = view.state.doc.lineAt(view.state.selection.main.head).number;
      view.dispatch({ changes: { from: 0, to: cur.length, insert: next } });
      const l = view.state.doc.line(Math.min(line, view.state.doc.lines));
      view.dispatch({ selection: { anchor: l.from + (l.text.length - l.text.trimStart().length) } });
      return true;
    };
    if (apiRef) apiRef.current = { undo: () => undo(view), redo: () => redo(view), focus: () => view.focus(), format, view };
    const head = state.selection.main.head;
    const line = state.doc.lineAt(head);
    onCursorRef.current?.({ line: line.number, col: head - line.from + 1, lines: state.doc.lines });
    return () => {
      states.current.set(path, view.state);
      view.destroy();
      viewRef.current = null;
    };
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if ((value ?? '') !== cur) view.dispatch({ changes: { from: 0, to: cur.length, insert: value ?? '' } });
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (view) view.dispatch({ effects: fontComp.current.reconfigure(EditorView.theme({ '&': { fontSize: `${(fontSize || 13.5) / 16}rem` } })) });
  }, [fontSize]);

  return <>
    <span id={tabHint} hidden>Tab indents. Press Escape, then Tab to leave the editor or Escape, then Shift+Tab to move back.</span>
    <div ref={hostRef} className="ide-cm" data-path={path} />
  </>;
}
