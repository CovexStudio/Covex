// IdeTerminal.jsx (owner 2026-12-09). The Studio terminal panel: a scrollback and one input line.
// Up and Down walk the history, Enter runs the line, Ctrl+L clears. The work is in ideTerminal.js.
import { useEffect, useRef, useState } from 'react';
import { runLine, COMMAND_NAMES } from './ideTerminal.js';

const QUICK = ['help', 'ls', 'state', 'paths', 'compile', 'checks'];
// A line written as two columns (a name, two or more spaces, its text) shows as an aligned row.
const COLS = /^(\S(?:.*?\S)?) {2,}(\S.*)$/;
const MORE = /^ {8,}(\S.*)$/;
function Text({ l }) {
  if (l.kind !== 'in' && typeof l.text === 'string' && !l.text.includes('\n')) {
    const m = COLS.exec(l.text);
    if (m && m[1].length <= 36) return <span className="ide-term-row"><span className="ide-term-k">{m[1]}</span><span className={`ide-term-v${/^\S{24,}$/.test(m[2]) ? ' is-token' : ''}`} title={m[2]}>{m[2]}</span></span>;
    const c = MORE.exec(l.text);
    if (c) return <span className="ide-term-row"><span className="ide-term-k" /><span className="ide-term-v">{c[1]}</span></span>;
  }
  return <span className="ide-term-text">{l.text}</span>;
}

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
    } else if (e.key === 'Tab' && text && !/\s/.test(text)) {
      const hits = COMMAND_NAMES.filter((c) => c.startsWith(text));
      if (hits.length) { e.preventDefault(); if (hits.length === 1) setText(hits[0] + ' '); else push([{ kind: 'note', text: hits.join('   ') }]); }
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
            <Text l={l} />
          </div>
        )) : <div className="ide-term-hint"><p className="ide-term-hello"><span className="ide-term-prompt" aria-hidden="true">&gt;</span> Covex Studio terminal</p><p className="ide-fine">Type a command, or JavaScript. JavaScript runs here in Studio until the preview starts, then in your preview. Tab completes a command, Up and Down walk your history, Ctrl L clears.</p></div>}
      </div>
      <div className="ide-term-quick" role="group" aria-label="Quick commands">
        {QUICK.map((q) => <button key={q} type="button" className="ide-term-chip" onClick={() => { setText(q); setTimeout(() => input.current?.form?.requestSubmit?.(), 0); }}>{q}</button>)}
        <span className="ide-term-grow" />
        {lines.length ? <button type="button" className="ide-term-chip is-quiet" onClick={() => setLines([])}>Clear</button> : null}
      </div>
      <form className="ide-term-in" onSubmit={submit}>
        <span className="ide-term-prompt" aria-hidden="true">&gt;</span>
        <input
          ref={input}
          className="ide-term-input"
          aria-label="Terminal input"
          placeholder={busy ? 'Running' : 'Command or JavaScript'}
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
