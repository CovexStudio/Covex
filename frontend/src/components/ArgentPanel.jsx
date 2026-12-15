// ArgentPanel.jsx (grokbot3 gb3build, gb3fix, gb3term2: same header as SilverScript). The Argent terminal on Build: one big editor with the shared bar (language,
// byte count, examples, clear, Compile), a short plain warning, and a result line with the actor picker.
// Compile asks the server to run argentc, then hands the SilverScript of one actor to the Build page,
// which compiles it with the pinned silverc and shows Details and the site preview. This panel sends
// nothing that spends.
import { useRef, useState } from 'react';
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

export default function ArgentPanel({ active = true, source = '', onSource, onLoaded, onReset }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [diagnostic, setDiagnostic] = useState('');
  const [lowered, setLowered] = useState(null);
  const [exampleId, setExampleId] = useState('');
  const [cleared, setCleared] = useState(null);
  const taRef = useRef(null);
  const tabIndents = useRef(true);

  const exampleFor = () => null; // CC-55: no starter code ships, so nothing was loaded from one.

  const clearResult = () => {
    setLowered(null);
    setError('');
    setDiagnostic('');
    onReset?.();
  };

  const pickExample = (ex) => {
    setExampleId(ex.id);
    clearResult();
    onSource?.(ex.source);
    taRef.current?.focus();
  };

  const load = (answer, actor, ex) => {
    setLowered({ app: answer.app, actors: answer.actors, selected: actor.name });
    onLoaded?.(terminalExample(ex, actor), actor, { autoCompile: !needsOtherActor(actor) });
  };

  const compile = async () => {
    if (busy || !source.trim()) return;
    setBusy(true);
    setError('');
    setDiagnostic('');
    let answer;
    try {
      const r = await fetch(apiUrl('/compile'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(argentRequest(source)),
      });
      let data = null;
      try { data = await r.json(); } catch { data = null; }
      answer = readArgentAnswer(r.status, data);
    } catch {
      answer = readArgentAnswer(0, null);
    }
    setBusy(false);
    if (!answer.ok) {
      setLowered(null);
      onReset?.();
      setError(answer.error);
      setDiagnostic(answer.diagnostic);
      return;
    }
    load(answer, answer.selected, exampleFor(exampleId));
  };

  const pickActor = (actor) => {
    if (!lowered) return;
    load({ app: lowered.app, actors: lowered.actors }, actor, exampleFor(exampleId));
  };


  const onKeyDown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      compile();
      return;
    }
    if (e.key === 'Escape') { tabIndents.current = false; return; }
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!tabIndents.current) { tabIndents.current = true; return; }
      e.preventDefault();
      const ta = e.currentTarget;
      ta.setRangeText('    ', ta.selectionStart, ta.selectionEnd, 'end');
      onSource?.(ta.value);
    }
  };

  const selectedActor = lowered ? lowered.actors.find((a) => a.name === lowered.selected) : null;
  const blank = !source.trim();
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
          {cleared && blank ? (
            <button
              type="button"
              data-testid="argent-undo-clear"
              onClick={() => { onSource?.(cleared.source); setExampleId(cleared.exampleId || ''); setCleared(null); clearResult(); taRef.current?.focus(); }}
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
              onClick={() => { if (source.trim()) setCleared({ source, exampleId }); setExampleId(''); clearResult(); onSource?.(''); taRef.current?.focus(); }}
              className="silver-clear silver-act inline-flex items-center"
            >
              Clear
            </button>
          )}
          <Button
            shimmer
            data-compile="1"
            data-testid="argent-compile"
            aria-label="Compile Argent source"
            disabled={busy || blank}
            onClick={compile}
            className="covex-btn-mint silver-act silver-compile"
          >
            {busy ? 'Compiling' : 'Compile'}
          </Button>
        </TerminalBar>

        <div className="argent-scroll">
          {blank ? <span className="silver-prompt-caret argent-caret" data-testid="argent-caret" aria-hidden="true" /> : null}
          <textarea
            ref={taRef}
            id="argent-source"
            className="argent-editor"
            data-testid="argent-editor"
            aria-label="Argent source"
            aria-describedby="argent-hint"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            wrap="off"
            value={source}
            onChange={(e) => onSource?.(e.target.value)}
            onKeyDown={onKeyDown}
            onFocus={() => { tabIndents.current = true; }}
          />
        </div>

        <div className="argent-foot" role="status" aria-live="polite">
          {busy ? <span className="argent-status">Compiling</span> : null}
          {!busy && lowered ? (
            <span className="argent-status" data-testid="argent-result">
              Compiled <strong>{lowered.app || 'your app'}</strong>, {lowered.actors.length} {lowered.actors.length === 1 ? 'actor' : 'actors'}. SilverScript for <strong>{lowered.selected}</strong> is ready below.
            </span>
          ) : null}
          {!busy && !lowered && !error ? <span className="argent-status argent-status-quiet" id="argent-hint">Ctrl or Cmd + Enter compiles.<span className="argent-hint-more"> Tab indents. Escape, then Tab, leaves the editor.</span></span> : <span id="argent-hint" className="sr-only">Ctrl or Cmd + Enter compiles.</span>}
        </div>

        {error ? (
          <div className="argent-error" role="alert" data-testid="argent-error">
            <p className="argent-error-text">{error}</p>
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
