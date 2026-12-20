import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { highlightSegments } from '../lib/silverContract.js';
import { highlightKaspaScript, isRawRedeemHex } from '../lib/opcodeScript.js';
import { editorLineStarts, editorPosition } from '../lib/sourceCursor.js';
import './terminalSource.css';

// Never alter, execute or parse the text in the input. The final newline
// paints an empty line when the author's last character was a line break.
export const TerminalInk = memo(function TerminalInk({ source, language }) {
  const tokens = language !== 'script' ? highlightSegments(source, language)
    : isRawRedeemHex(source) ? [{ text: source, cls: 'sv-number' }]
    : highlightKaspaScript(source, { families: true });
  return <>{tokens.map(({text, cls}, i) => cls
    ? <span key={i} data-syntax={cls}>{text}</span> : text)}{'\n'}</>;
});

// One physical scrollport contains the input, highlight layer and sticky
// numbers. The line and column track the moving end of a native selection.
// Selection changes update the margin directly so they don't re-render the
// source or trigger compilation and draft writes.
export default function TerminalSource({ field, language, source, errorLine, children }) {
  const frame = useRef(null);
  const margin = useRef(null);
  const starts = useMemo(() => editorLineStarts(source), [source]);
  const count = starts.length;
  const numbers = useMemo(() => Array.from({ length: count }, (_, i) => i + 1).join('\n'), [count]);
  const problem = errorLine > 0 && errorLine <= count ? errorLine : undefined;

  useLayoutEffect(() => {
    const input = field.current;
    const root = frame.current;
    const labels = margin.current;
    function cursor() {
      const offset = input.selectionDirection === 'backward' ? input.selectionStart : input.selectionEnd;
      const {line, column} = editorPosition(starts, offset);
      root.style.setProperty('--current-row', line - 1);
      root.dataset.line = labels.dataset.line = line;
      root.dataset.column = column;
      if (root.closest('[hidden]')) return;
      root.dispatchEvent(new CustomEvent('covex:cursor', { bubbles: true, detail: { line, column, language } }));
    }
    // WebKit can restore a textarea selection after focus without sending
    // a selectionchange to the field. Read it again on the next frame.
    let sync;
    function focused() {
      cursor();
      cancelAnimationFrame(sync);
      sync = requestAnimationFrame(cursor);
    }
    cursor();
    input.addEventListener('focus', focused);
    input.addEventListener('keyup', cursor);
    input.addEventListener('select', cursor);
    input.addEventListener('selectionchange', cursor);
    return () => {
      cancelAnimationFrame(sync);
      input.removeEventListener('focus', focused);
      input.removeEventListener('keyup', cursor);
      input.removeEventListener('select', cursor);
      input.removeEventListener('selectionchange', cursor);
    };
  }, [field, language, starts]);

  return <div ref={frame} className="terminal-source" data-language={language}
    data-error-line={problem} style={{'--rows': count, '--problem-row': problem ? problem - 1 : undefined}}>
    <pre className="silver-code cx-source-lines" aria-hidden="true">
      <span ref={margin} className="terminal-numbers" data-error-line={problem}>{numbers}</span>
    </pre>
    <div className="terminal-page">{children}</div>
  </div>;
}
