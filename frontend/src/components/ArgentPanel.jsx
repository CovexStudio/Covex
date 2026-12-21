import TerminalSource, { TerminalInk } from './TerminalSource.jsx';
import { diagnosticLine, lineRange } from '../lib/silverContract.js';
import { useSourceEdits } from './SourceEditTools.jsx';
// Argent converts one actor at a time into SilverScript. An answer belongs
// only to the exact editor request that started it, even after a retry.
import { sourceEditRange } from '../lib/sourceEditRange.js';
import { useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { apiUrl } from '../lib/apiBase';
import TerminalBar from './TerminalBar.jsx';
import { Button } from './ui/Button';
import {
  ARGENT_WARNING_TEXT,
  ARGENT_WARNING_TITLE,
  COMPILERS,
  argentRequest,
  needsOtherActor,
  readArgentAnswer,
  terminalExample,
} from '../lib/argentStudio.js';
import './argentTerminal.css';

export function CompilerToggle({ value = 'silverscript', onChange }) {
  return (
    <div className="argent-toggle" role="group" aria-label="Compiler" data-testid="compiler-toggle">
      {COMPILERS.map((c) => (
        <button
          key={c.id}
          type="button"
          className="argent-toggle-btn"
          data-testid={c.testid}
          data-compiler={c.id}
          aria-label={c.id === 'argent' ? 'Write with Argent' : 'Write with SilverScript'}
          aria-pressed={value === c.id}
          onClick={() => onChange?.(c.id)}
        >
          {c.label}
        </button>
      ))}
    </div>
  );
}

function usableActors(answer, selectedName) {
  const names = new Set();
  return typeof answer.app === 'string' && (!selectedName || selectedName === answer.selected.name)
    && answer.actors.every(actor => {
      if (typeof actor?.name !== 'string' || !actor.name.trim() || names.has(actor.name)) return false;
      names.add(actor.name);
      return typeof actor.silverscript_source === 'string' && actor.silverscript_source.trim()
        && (actor.constructor_params == null || (Array.isArray(actor.constructor_params)
          && actor.constructor_params.every(p => typeof p?.name === 'string')));
    });
}

// The timer releases the UI even if cancellation never settles the fetch.
// The wall-clock check also covers tabs suspended across the deadline.
function startCompile(request, onTimeout) {
  const controller = new globalThis.AbortController();
  const deadline = Date.now() + 30000;
  let timer;
  const job = {
    signal: controller.signal, expire,
    stop() {
      if (request.current !== job) return;
      request.current = null;
      clearTimeout(timer);
      window.removeEventListener('pageshow', expire);
      window.removeEventListener('focus', expire);
      document.removeEventListener('visibilitychange', expire);
      controller.abort();
    },
  };
  function expire(force) {
    if (request.current !== job || (force !== true && Date.now() < deadline)) return;
    job.stop();
    onTimeout();
  }
  request.current = job;
  timer = setTimeout(() => expire(true), 30000);
  window.addEventListener('pageshow', expire);
  window.addEventListener('focus', expire);
  document.addEventListener('visibilitychange', expire);
  return job;
}

export default function ArgentPanel({ authorRef, active = true, source = '', onSource, onLoaded, onReset }) {
  const [result, setResult] = useState(null);
  const [cleared, setCleared] = useState('');
  const taRef = useRef(null);
  const tabIndents = useRef(true);
  const request = useRef(null);
  const listeners = useRef({ onLoaded, onReset });
  const current = active && result?.source === source ? result : null;
  const { busy, lowered, error, diagnostic, cancelled } = current || {};

  // Parent renders can change callbacks while a compile is running.
  useLayoutEffect(() => { listeners.current = { onLoaded, onReset }; });
  useLayoutEffect(() => () => request.current?.stop(), [active, source]);
  const hadOutput = useRef(false);
  useLayoutEffect(() => {
    if (hadOutput.current && !lowered) listeners.current.onReset?.();
    hadOutput.current = !!lowered;
  }, [lowered]);

  // A controlled source can also be replaced without a textarea event.
  // Discard the old result even if the previous source is later restored.
  if (result && !current) setResult(null);

  const invalidate = () => {
    request.current?.stop();
    setResult(null);
  };

  const changeSource = next => {
    if (next === source) return;
    invalidate();
    onSource?.(next);
  };

  const load = (answer, actor) => {
    setResult({ source, lowered: { app: answer.app, actors: answer.actors, selected: actor.name } });
    listeners.current.onLoaded?.(terminalExample(null, actor), actor, { autoCompile: !needsOtherActor(actor) });
  };

  const cancel = () => {
    if (!request.current) return;
    request.current.stop();
    setResult({ source, cancelled: true });
    taRef.current?.focus();
  };

  const compile = async () => {
    if (!active || request.current || !source.trim()) return;
    invalidate();
    const job = startCompile(request, () => {
      setResult({ source, error: 'Argent took longer than 30 seconds. Your source is still here. Check your connection and retry.' });
    });
    setResult({ source, busy: true });
    let answer;
    try {
      const r = await fetch(apiUrl('/compile'), {
        method: 'POST',
        signal: job.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(argentRequest(source)),
      });
      const data = await r.json().catch(() => null);
      answer = readArgentAnswer(r.status, data);
      if (answer.ok && (!r.ok || !usableActors(answer, data.argent.selected_actor))) {
        answer = { ok: false, error: 'Argent returned an incomplete result. Retry before using the generated code.' };
      }
    } catch {
      answer = readArgentAnswer(0, null);
    }
    // A backgrounded tab can process the response before the overdue timer.
    job.expire();
    if (request.current !== job) return;
    job.stop();
    if (!answer.ok) {
      setResult({ source, error: answer.error, diagnostic: answer.diagnostic });
      return;
    }
    load(answer, answer.selected);
  };

  const pickActor = actor => {
    if (!lowered || request.current || lowered.selected === actor.name) return;
    listeners.current.onReset?.();
    load(lowered, actor);
  };

  const edits = useSourceEdits(taRef,source,changeSource,'argent');
  useImperativeHandle(authorRef,()=>({
    cursor:()=>taRef.current?.selectionStart??null,
    updateSource(next,expected){
      if(!active||source!==expected)return false;
      const range=sourceEditRange(taRef.current,source,next);
      if(!range)return false;
      edits.edit(...range);
      return true;
    },
  }));
  const onKeyDown = (e) => {
    if (edits.key(e)) return;
    if (e.nativeEvent.isComposing || e.repeat && e.key === 'Enter') return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      compile();
      return;
    }
    if (e.key === 'Escape') { if (busy) cancel(); tabIndents.current = false; return; }
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!tabIndents.current) { tabIndents.current = true; return; }
      e.preventDefault();
      const ta = e.currentTarget;
      const block = ta.value.slice(ta.selectionStart,ta.selectionEnd);
      const next = '    ' + block.replace(/\n(?!$)/g,'\n    ');
      edits.edit(ta.selectionStart,ta.selectionEnd,next,block ? 0 : next.length,block ? next.length : 0);
    }
  };

  const selectedActor = lowered ? lowered.actors.find((a) => a.name === lowered.selected) : null;
  const blank = !source.trim();
  const issue = lineRange(source.replace(/\r\n?/g,'\n'),diagnosticLine(diagnostic));
  const sourceBytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(source || '').length : (source || '').length;
  const sourceBytesHint = <span className="silver-bytes-long"> source</span>;

  if (!active) return null;

  return (
    <div className="argent-panel" role="region" aria-label="Argent terminal" data-testid="argent-terminal">
      <div className="argent-warning" role="note" data-testid="argent-test-warning" aria-label={ARGENT_WARNING_TITLE}>
        <p className="argent-warning-text"><strong>{`${ARGENT_WARNING_TITLE}.`}</strong>{` ${ARGENT_WARNING_TEXT}`}</p>
      </div>

      <div className="argent-shell">
        <TerminalBar
          lead={(
            <div className="silver-lane-tabs inline-flex max-w-full gap-2" role="group" aria-label="Language">
              <span className="silver-lane-btn is-on" data-testid="argent-lang">Argent</span>
            </div>
          )}
          bytes={`${sourceBytes} ${sourceBytes === 1 ? 'byte' : 'bytes'}`}
          bytesHint={sourceBytesHint}
          bytesTestid="argent-live-bytes"
          starter={null}
        >
          {edits.trigger}
          {cleared && blank ? (
            <button
              type="button"
              data-testid="argent-undo-clear"
              onClick={() => { changeSource(cleared); setCleared(''); taRef.current?.focus(); }}
              className="silver-clear silver-act inline-flex items-center"
            >
              Undo clear
            </button>
          ) : (
            <button
              type="button"
              aria-label="Clear the editor"
              title="Clear the editor"
              data-testid="argent-clear"
              disabled={blank}
              onClick={() => { setCleared(source); changeSource(''); taRef.current?.focus(); }}
              className="silver-clear silver-act inline-flex items-center"
            >
              Clear
            </button>
          )}
          <Button
            shimmer
            data-compile="1"
            data-testid="argent-compile"
            aria-label={error || cancelled ? 'Retry Argent compilation' : 'Compile Argent source'}
            disabled={busy || blank}
            onClick={compile}
            className="covex-btn-mint silver-act silver-compile"
          >
            {busy ? 'Compiling' : error || cancelled ? 'Retry' : 'Compile'}
          </Button>
        </TerminalBar>
        {edits.bar}

        <div className="argent-scroll silver-scroll">
          <TerminalSource source={source} field={taRef} language="argent" errorLine={diagnosticLine(diagnostic)}>
            <pre aria-hidden="true" className="silver-code silver-editor-floor">
              {source ? <TerminalInk source={source} language="argent" /> : (
                <>
                  <span className="silver-prompt-caret argent-caret" data-testid="argent-caret" aria-hidden="true" />
                  <span className="silver-empty-hint">Write or paste code</span>
                </>
              )}
            </pre>
            <textarea
              ref={taRef}
              id="argent-source"
              className="silver-code argent-editor"
              data-testid="argent-editor"
              aria-label="Argent source"
              aria-describedby="argent-hint"
              aria-invalid={!!error}
              aria-errormessage={error ? 'argent-error' : undefined}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              wrap="off"
              value={source}
              onChange={(e) => { setCleared(''); changeSource(e.target.value); }}
              onKeyDown={onKeyDown}
              onFocus={() => { tabIndents.current = true; }}
            />
          </TerminalSource>
        </div>

        <div className="argent-foot" role="status" aria-live="polite">
          {busy ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <span className="argent-status">Generating SilverScript</span>
              <button type="button" className="silver-clear silver-act min-h-11" data-testid="argent-cancel" onClick={cancel}>Cancel</button>
            </div>
          ) : null}
          {cancelled && <span className="argent-status">Compilation cancelled. Retry when ready.</span>}
          {!busy && lowered ? (
            <span className="argent-status" data-testid="argent-result">
              Generated SilverScript for <strong>{lowered.app || 'your app'}</strong>, {lowered.actors.length} {lowered.actors.length === 1 ? 'actor' : 'actors'}. Review <strong>{lowered.selected}</strong> below.
            </span>
          ) : null}
          {!busy && !cancelled && !lowered && !error ? <span className="argent-status argent-status-quiet" id="argent-hint">Ctrl or Cmd + Enter compiles.<span className="argent-hint-more"> Tab indents. Escape, then Tab, leaves the editor.</span></span> : <span id="argent-hint" className="sr-only">Ctrl or Cmd + Enter compiles.</span>}
        </div>

        {error ? (
          <div id="argent-error" className="argent-error" role="alert" data-testid="argent-error">
            <p className="argent-error-text">{error}</p>
            {issue && <button className="studio-error-jump" type="button" onClick={()=>edits.select(issue.start,issue.end)}>Go to line {diagnosticLine(diagnostic)}</button>}
            {diagnostic ? <pre className="argent-error-diag" data-testid="argent-error-diagnostic">{diagnostic}</pre> : null}
          </div>
        ) : null}

        {lowered && lowered.actors.length > 1 ? (
          <div className="argent-actors-row">
            <span className="argent-actors-label" id="argent-actors-label">Actor</span>
            <div className="argent-actors" role="group" aria-labelledby="argent-actors-label" data-testid="argent-actors">
              {lowered.actors.map((a) => (
                <button
                  key={a.name}
                  type="button"
                  className="argent-actor"
                  data-testid={`argent-actor-${a.name}`}
                  aria-pressed={lowered.selected === a.name}
                  aria-label={`Use actor ${a.name}`}
                  onClick={() => pickActor(a)}
                >
                  {a.name}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {needsOtherActor(selectedActor) ? (
          <p className="argent-actor-note" data-testid="argent-needs-actor">
            {lowered.selected} needs the hash of another actor in this app as a constructor value. Studio cannot fund it on its own yet. Pick an actor that stands alone, or deploy the whole app with argent-runtime.
          </p>
        ) : null}
      </div>
    </div>
  );
}
