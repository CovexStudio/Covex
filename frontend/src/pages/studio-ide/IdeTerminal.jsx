// IdeTerminal.jsx (owner 2026-12-09). The Studio terminal panel: a scrollback and one input line.
// Up and Down walk the history, Enter runs the line, Ctrl+L clears. The work is in ideTerminal.js.
import { useEffect, useRef, useState } from 'react';
import { runLine } from './ideTerminal.js';

const HISTORY_KEY = 'covex:studio-terminal-history';

function readHistory() {
  try { const h = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); return Array.isArray(h) ? h.filter((x) => typeof x === 'string').slice(-100) : []; } catch { return []; }
}

export default function IdeTerminal({ ctx, lines, setLines }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [hist, setHist] = useState(readHistory);
  const at = useRef(-1);
  const body = useRef(null);
  const input = useRef(null);

  useEffect(() => { const el = body.current; if (el) el.scrollTop = el.scrollHeight; }, [lines]);

  const push = (items) => setLines((l) => [...l, ...items.map((x) => ({ id: `${Date.now()}-${Math.random()}`, ...x }))].slice(-600));

  const submit = async (e) => {
    e?.preventDefault();
    const line = text.trim();
    if (!line || busy) return;
    setText('');
    at.current = -1;
    const nextHist = [...hist.filter((h) => h !== line), line].slice(-100);
    setHist(nextHist);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(nextHist)); } catch { /* private window */ }
    push([{ kind: 'in', text: line }]);
    setBusy(true);
    try {
      const out = await runLine(line, ctx);
      if (out.some((o) => o.kind === 'clear')) setLines([]);
      else push(out);
    } catch (x) {
      push([{ kind: 'err', text: String(x?.message || x) }]);
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  };

  const key = (e) => {
    if (e.key === 'ArrowUp' && hist.length) {
      e.preventDefault();
      at.current = at.current < 0 ? hist.length - 1 : Math.max(0, at.current - 1);
      setText(hist[at.current]);
    } else if (e.key === 'ArrowDown' && at.current >= 0) {
      e.preventDefault();
      at.current += 1;
      if (at.current >= hist.length) { at.current = -1; setText(''); } else setText(hist[at.current]);
    } else if (e.key === 'l' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      setLines([]);
    }
  };

  return (
    <div className="ide-term" onClick={(e) => { if (e.target === e.currentTarget || e.target === body.current) input.current?.focus(); }}>
      <div className="ide-term-body" ref={body} role="log" aria-live="polite" aria-label="Terminal output">
        {lines.length ? lines.map((l) => (
          <div key={l.id} className={`ide-term-line is-${l.kind}`}>
            {l.kind === 'in' ? <span className="ide-term-prompt" aria-hidden="true">&gt;</span> : null}
            <span className="ide-term-text">{l.text}</span>
          </div>
        )) : <p className="ide-fine ide-term-hint">Run JavaScript in your preview, or type help for the commands: pages, open, run, compile, test and sim.</p>}
      </div>
      <form className="ide-term-in" onSubmit={submit}>
        <span className="ide-term-prompt" aria-hidden="true">&gt;</span>
        <input
          ref={input}
          className="ide-term-input"
          aria-label="Terminal input"
          placeholder={busy ? 'Running' : 'document.title, test claim sig=key:alice, help'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={key}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
        />
        <button type="submit" className="ide-btn ide-btn-sm ide-btn-mint" disabled={busy || !text.trim()}>Run</button>
      </form>
    </div>
  );
}
