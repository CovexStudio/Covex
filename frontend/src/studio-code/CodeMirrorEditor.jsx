// Lazy-loaded CodeMirror 6 surface for the Code tab. This module is only
// imported when the workspace mounts, so the editor is not on other routes.
import { useEffect, useRef } from 'react';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { foldGutter, foldKeymap, indentOnInput, bracketMatching } from '@codemirror/language';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { autocompletion, completionKeymap, completeFromList } from '@codemirror/autocomplete';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { oneDark } from '@codemirror/theme-one-dark';
import { languageForPath } from './codeCompile.js';

const COVEX_COMPLETIONS = completeFromList([
  { label: 'covex.locks', type: 'function', info: 'Every covenant attached to the page. No cap.' },
  { label: 'covex.entries', type: 'function', info: 'Entry names, argument types, and opcodes for one lock.' },
  { label: 'covex.read', type: 'function', info: 'State and coin values from the parent read path.' },
  { label: 'covex.request', type: 'function', info: 'Hand a request, or a combined list, to your wallet. Never signs.' },
  { label: 'covex.on', type: 'function', info: 'Subscribe to state updates from Studio.' },
  { label: 'covex.ready', type: 'property', info: 'Resolves once Studio has sent the first lock list.' },
  { label: 'covex.h', type: 'function', info: 'JSX factory. JSX and TSX compile to covex.h.' },
  { label: 'covex.Fragment', type: 'property', info: 'JSX fragment.' },
]);

function languageExtension(path) {
  const lang = languageForPath(path);
  if (lang === 'html') return html();
  if (lang === 'css') return css();
  if (lang === 'json') return json();
  if (lang === 'markdown') return markdown();
  if (lang === 'tsx') return javascript({ jsx: true, typescript: true });
  if (lang === 'jsx') return javascript({ jsx: true });
  if (lang === 'typescript') return javascript({ typescript: true });
  return javascript();
}

const studioTheme = EditorView.theme({
  '&': { backgroundColor: '#07080c', color: '#f7f8fa', height: '100%' },
  '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', lineHeight: '1.55' },
  '.cm-gutters': { backgroundColor: '#0a0a0f', color: '#8b919a', borderRight: '1px solid rgba(255,255,255,0.08)' },
  '.cm-activeLine': { backgroundColor: 'rgba(73, 234, 203, 0.06)' },
  '.cm-content': { caretColor: '#49eacb' },
}, { dark: true });

function extensionsFor(path, onChange) {
  return [
    lineNumbers(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    drawSelection(),
    history(),
    foldGutter(),
    indentOnInput(),
    bracketMatching(),
    highlightSelectionMatches(),
    oneDark,
    studioTheme,
    languageExtension(path),
    autocompletion({ override: [COVEX_COMPLETIONS] }),
    keymap.of([...defaultKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...searchKeymap, indentWithTab]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && typeof onChange === 'function') onChange(update.state.doc.toString());
    }),
  ];
}

export default function CodeMirrorEditor({ path, value, onChange }) {
  const hostRef = useRef(null);
  const viewRef = useRef(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const pathRef = useRef(path);
  pathRef.current = path;

  useEffect(() => {
    if (!hostRef.current) return undefined;
    const state = EditorState.create({
      doc: value ?? '',
      extensions: extensionsFor(path, (text) => onChangeRef.current?.(text)),
    });
    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [path]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (value !== current) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value ?? '' } });
    }
  }, [value]);

  return <div ref={hostRef} className="cvx-code-editor-host" data-code-path={path} />;
}
