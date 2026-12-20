import { flushSync } from 'react-dom';
import TerminalSource, { TerminalInk } from './TerminalSource.jsx';
import { scriptDiagnostic } from '../lib/rawSearch.js';
import { useSourceEdits } from './SourceEditTools.jsx';
import SecretCommit from './SecretCommit.jsx';
import CtorValueField from './CtorValueField.jsx';
import CompilerCrossCheck from './CompilerCrossCheck.jsx';
import { isComposite, isBlank } from '../lib/ctorValues.js';
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from './ui/Button';
import {
  Copy,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  AlertTriangle,
  ShieldCheck,
} from '../lib/routeIcons.js';
import { apiUrl } from '../lib/apiBase';
import { copyToClipboard, COPY_DWELL_MS } from '../lib/copy';
import OpcodeListing from './OpcodeListing.jsx';
import { middleTruncate } from '../lib/opcodeListing.js';
import { valuesFromJson, valuesToJson } from '../lib/ctorJson.js';
import { rememberCompile } from '../lib/platform/compileHistory.js';
import { entriesFromCompile } from '../lib/studioEntries.js';
import DeclaredLogicPanel from './DeclaredLogicPanel';
import UnsignedLoopPanel from './UnsignedLoopPanel';
import { STALE_PLAN_REASON } from '../lib/unsignedLoop.js';
import { p0RuleIdForSource } from '../lib/p0RuleRow.js';
import {
  parseContractSignature,
  buildConstructorArgs,
  constructorArgsReady,
  isDialectRejection,
  diagnosticLine,
  lineRange,
  inputKindFor,
  hintFor,
  encodeArg,
  DIALECTS,
} from '../lib/silverContract.js';
import { formatCompileError } from '../lib/compileErrors.js';
import TerminalBar from './TerminalBar.jsx';
import { exampleValues, fillWalletSlots } from '../lib/studioExamples.js';
import { compileContinuation, isContinuationSource } from '../lib/continuationCompile.js';
import { R0_SUCCINCT_CLOSED, compilerTransportError, presentCompileResult, usesR0Succinct } from '../lib/compileClient.js';
import { classifyRail, isCovenantTemplate } from '../lib/covenantRail.js';
import {
  LABEL_SCRIPT_ACCEPTED,
  compileStatusLabel,
  execModeHint,
  isExecVerified,
  isScriptExecVerified,
  parseExecArgs,
  parseScriptSatisfier,
  witnessTextFromValues,
} from '../lib/execVerify.js';

import { scriptExecutesZkPrecompile, zkSuccessRefusal } from '../lib/zkProofGate.js';
import { kaspaScriptArtifact } from '../lib/kaspaScript.js';
import { acceptScriptDeploy } from '../lib/scriptDeploy.js';
import ScriptDeployRecord from './ScriptDeployRecord.jsx';
import { opcodeSuffix } from '../lib/opcodeChoices.js';
import { resolveKaspaScript } from '../lib/opcodeScript.js';
import OpcodeCatalog from './OpcodeCatalog';
import { witnessReport } from '../lib/scriptWitness.js';
import { useWallet } from './WalletContext';
import { schnorrXonlyHexFromAddress } from '../lib/multiparty/kaspaAddress.js';

/**
 * SilverTerminal - the Build page's covenant editor: you write the covenant
 * yourself and Covex compiles it, with NO templates, NO examples menu and NO
 * auto-generated SilverScript (owner directive 2026-08-13: examples return
 * later, one by one, as reference material, never as pre-filled buffers).
 *
 * Honesty: Covex compiles the covenant DSL via /api/compile (the real silverc
 * pipeline) and shows the genuine output. That compiled script is the DECLARED
 * logic carried as a metadata payload; on-chain the covenant locks to its P2SH
 * commitment (aa20<hash>87), which is what Kaspa consensus enforces.
 *
 * Controlled component: the Build page owns the source (`code`/`onCodeChange`),
 * because its Add Oracle section rewrites the buffer in place.
 *
 * THEMING (owner directive 2026-08-13: "make it look amazing in both modes").
 * The editor is a real code surface in each theme rather than one palette with
 * a white fallback: a deep blue-black well with a brand top rule in dark, a
 * paper-white well on a tinted chrome in light. Every token below carries an
 * explicit light: pair, so nothing inherits its way to an unreadable grey.
 *
 * WHAT THIS EDITOR COULD NOT DO UNTIL 2026-09-11, and why the two additions
 * below are not decoration:
 *
 *   1. It POSTed `{source}` and nothing else, so a contract declaring
 *      constructor parameters answered "declares 1 constructor parameter(s) but
 *      0 were supplied" and could not be compiled here by any route. That is
 * most real covenants: a vault has an owner, an escrow has two parties.
 *      The API has accepted `constructor_args` throughout; only this editor had
 *      no way to send them. The Parameters panel is that way.
 *   2. It was a bare textarea, so a 60 line covenant was 60 lines of one colour
 *      and a misplaced brace was invisible until the compiler said so. The
 *      overlay under the caret colours the language the CONNECTED compiler
 *      accepts (the token list came out of silverc's own parse error, not out
 *      of documentation).
 */

/**
 * One copyable output value.
 *
 * WHY THIS GOES THROUGH lib/copy AND NOT navigator.clipboard. It used to be
 * `navigator.clipboard?.writeText(value).then(...)`, which has two failure modes and
 * gave no feedback for either:
 *
 *   - where navigator.clipboard is undefined the optional chain short-circuits the
 * WHOLE chain, `.then` included, so the click is a no-op: nothing is copied and
 *     nothing on screen changes. Non-secure contexts, which includes a plain http
 *     preview, land here.
 * - where the write is REJECTED there is no.catch, so it is an unhandled rejection
 *     and again the button just sits there looking like it worked.
 *
 * copyToClipboard never throws, falls back to a hidden textarea, and returns a boolean,
 * which is the difference between "copied" and "looked like it copied". CopyButton on
 * this same page already used it; these rows were the holdout.
 *
 * The accessible name was the PAYLOAD. With no aria-label the button's computed name is
 * its content, so a screen reader announced 64 characters of hex one group at a time
 * instead of saying what the thing is.
 */
function OutRow({ label, value }) {
  const [done, setDone] = useState(false);
  // Declared above the early return so hook order cannot depend on `value`.
  const [failed, setFailed] = useState(false);
  const [full, setFull] = useState(false);
  if (!value) return null;
  // Long hex is shortened in the middle; Copy always takes the whole value.
  const long = String(value).length > 140;
  const shown = long && !full ? middleTruncate(value, 48) : value;
  const copy = async () => {
    const ok = await copyToClipboard(value);
    setFailed(!ok);
    if (ok) setDone(true);
    setTimeout(() => (ok ? setDone(false) : setFailed(false)), COPY_DWELL_MS.inline);
  };
  return (
    <div>
      <div className="text-[12px] font-semibold uppercase tracking-wider text-white light:text-slate-700 mb-1">{label}</div>
      <button
        type="button"
        onClick={copy}
        aria-label={`Copy ${label}`}
        title={`Copy ${label}`}
        className="group inline-flex items-start gap-1.5 max-w-full rounded-xl border border-white/20 light:border-slate-300 bg-transparent light:bg-slate-50 px-2.5 py-1.5 text-left hover:border-white/50 transition-colors"
      >
        <span className="build-hex font-mono text-[13px] text-white light:text-slate-900 break-all leading-snug">{shown}</span>
        {done ? <Check size={12} aria-hidden="true" className="text-kaspa-green shrink-0 mt-0.5" /> : failed ? <span className="text-[12px] font-semibold text-amber-300 light:text-amber-700 shrink-0 mt-0.5 whitespace-nowrap">Copy failed</span> : <Copy size={12} aria-hidden="true" className="text-[#f7f8fa] light:text-slate-500 group-hover:text-kaspa-green shrink-0 mt-0.5" />}
      </button>
      {long ? (
        <button type="button" className="ml-1 inline-flex min-h-11 items-center px-2 font-mono text-[12px] text-[#49eacb]" aria-expanded={full} onClick={() => setFull((v) => !v)}>
          {full ? 'Shorten' : `Show all ${Math.floor(String(value).length / 2)} bytes`}
        </button>
      ) : null}
      {/* A SIBLING of the button, not a child: a live region nested inside an
          aria-label-ed control is not reliably announced. */}
      <span role="status" aria-live="polite" className="sr-only">{done ? `Copied ${label}` : ''}</span>
    </div>
  );
}

const LAST_COMPILE_KEY = 'covex:build:last-compile:v1';

/** All constructor values at once: write or paste JSON, load a.json file, or copy the current values. */
function CtorJson({ params, args, onApply }) {
  const [text, setText] = useState('');
  const [note, setNote] = useState({ ok: true, msg: '' });
  const apply = (raw) => {
    const r = valuesFromJson(params, raw);
    const n = Object.keys(r.values).length;
    if (n) onApply(r.values);
    setNote(r.errors.length ? { ok: false, msg: `${n ? `Set ${n} of ${params.length}. ` : ''}${r.errors.join(' ')}` } : { ok: true, msg: `Set ${n} of ${params.length} values.` });
  };
  const load = (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 256 * 1024) { setNote({ ok: false, msg: 'That file is over 256 KB.' }); return; }
    f.text().then((t) => { setText(t); apply(t); }).catch(() => setNote({ ok: false, msg: 'That file could not be read.' }));
  };
  return (
    <details className="ctor-json mt-3" data-testid="ctor-json">
      <summary className="cursor-pointer text-[13px] font-semibold text-white light:text-slate-900">Write the values as JSON</summary>
      <p className="mt-1 text-[12px] leading-5 text-[#f7f8fa] light:text-slate-600">An object by name, such as {'{'}"{params[0]?.name || 'name'}": value{'}'}, or a list in the contract order. Byte values can be hex or a list of numbers. A list is a JSON list, a struct is an object of its fields, and the compiler's own kind and value form works too.</p>
      <textarea
        className="mt-2 h-32 w-full rounded-lg border border-white/10 bg-transparent p-3 font-mono text-[13px] text-white outline-none focus-visible:ring-2 focus-visible:ring-white/70 light:border-slate-300 light:text-slate-900"
        aria-label="Constructor values as JSON"
        data-testid="ctor-json-text"
        spellCheck={false}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="ctor-use-wallet inline-flex min-h-10 items-center rounded-lg px-3 text-[13px] font-semibold" data-testid="ctor-json-apply" onClick={() => apply(text)} disabled={!text.trim()}>Fill the values</button>
        <label className="ctor-use-wallet inline-flex min-h-10 cursor-pointer items-center rounded-lg px-3 text-[13px] font-semibold">Load a JSON file<input type="file" accept=".json,application/json" className="sr-only" onChange={load} /></label>
        <button type="button" className="ctor-use-wallet inline-flex min-h-10 items-center rounded-lg px-3 text-[13px] font-semibold" data-testid="ctor-json-current" onClick={() => setText(valuesToJson(params, args))}>Show current values</button>
      </div>
      {note.msg ? <p role="status" className={`mt-1 text-[12px] leading-5 ${note.ok ? 'text-[#49eacb] light:text-teal-700' : 'text-amber-300 light:text-amber-700'}`}>{note.msg}</p> : null}
    </details>
  );
}

/** One constructor parameter: its name, its declared type, and a field for it. */
function ParamField({ param, value, error, onChange, walletXonly = '' }) {
  const kind = inputKindFor(param.type);
  const id = `ctor-${param.name}`;
  const field = 'h-11 w-full rounded-lg border bg-transparent px-3 font-mono text-[14px] text-white outline-none transition-colors placeholder:text-[#f7f8fa]/60 focus-visible:ring-2 focus-visible:ring-white/70 light:bg-white light:text-slate-900 light:placeholder:text-slate-500';
  const border = error ? 'border-amber-500/60 light:border-amber-500' : 'border-white/10 light:border-slate-300';
  // A key shaped value (pubkey, or 32 bytes, the size of an x-only key) can take the wallet key.
  const keyShaped = param.type === 'pubkey' || /^byte\s*\[\s*32\s*\]$/.test(String(param.type || ''));
  const canUseWallet = keyShaped;

  return (
    <div className="min-w-0">
      <label htmlFor={id} className="covex-field-label mb-1.5 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="min-w-0 font-mono text-[14px] font-semibold text-white light:text-slate-900 [overflow-wrap:anywhere]">{param.name}</span>
        <span className="min-w-0 font-mono text-[13px] text-[#49eacb] light:text-teal-700 [overflow-wrap:anywhere]">{param.type}</span>
      </label>
      {kind === 'bool' ? (
        <select
          id={id}
          data-testid={`ctor-${param.name}`}
          aria-label={`Constructor value ${param.name}, ${param.type}`}
          value={value === 'true' ? 'true' : 'false'}
          onChange={(e) => onChange(e.target.value)}
          className={`${field} ${border}`}
        >
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      ) : (
        <input
          id={id}
          data-testid={`ctor-${param.name}`}
          aria-label={`Constructor value ${param.name}, ${param.type}`}
          type="text"
          inputMode={kind === 'number' ? 'numeric' : 'text'}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          placeholder={kind === 'hex' ? 'hex characters' : param.type}
          spellCheck={false}
          autoComplete="off"
          className={`${field} ${border}`}
        />
      )}
      {canUseWallet ? (
        <button
          type="button"
          onClick={() => { if (walletXonly) onChange(walletXonly); else window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); }}
          data-testid={`ctor-use-wallet-${param.name}`}
          className="ctor-use-wallet mt-1.5 inline-flex min-h-11 max-w-full items-center rounded-lg px-3 text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50"
        >
          {walletXonly ? 'Use my Covex Wallet key' : 'Connect Covex Wallet to use its key'}
        </button>
      ) : null}
      <div className={`ctor-hint mt-1 min-w-0 max-w-full whitespace-normal text-[12px] leading-snug [overflow-wrap:anywhere] ${error ? 'text-amber-300 light:text-amber-700' : 'text-[#f7f8fa] light:text-slate-500'}`}>
        {error || hintFor(param.type)}
      </div>
    </div>
  );
}

/**
 * Replace [from, to) in a textarea AS IF THE USER HAD TYPED IT, so the browser's own
 * undo stack survives. Returns false when the platform refuses, and the caller falls
 * back to the controlled-value path.
 *
 * execCommand is deprecated and is still the only edit path that CAN preserve undo.
 * The alternative is assigning `value`, which is what React does whenever its controlled
 * value and the DOM value disagree, and that definitely resets the undo stack. This fires
 * a real input event, which this textarea's own onChange already turns into onCodeChange,
 * so the controlled contract and the prop shape are unchanged.
 *
 * HONEST LIMIT: undo was NOT confirmed working end to end. In a browser here execCommand
 * returns true and the edit lands, but Ctrl+Z after a Tab did not restore the previous
 * text, and the harness cannot separate "React reassigned value on the next render" from
 * "a synthetic Ctrl+Z does not drive native undo". So this is the right mechanism and a
 * strict improvement on assigning value, and undo across a Tab is still unproven. The two
 * defects that ARE verified fixed are the keyboard trap and the destroyed selection.
 */
function acceptKaspaScript(code) {
  const resolved = resolveKaspaScript(code);
  if (!resolved.ok) return resolved;
  return kaspaScriptArtifact(resolved.hex);
}

function insertAsUserEdit(ta, from, to, text) {
  try {
    ta.setSelectionRange(from, to);
    return document.execCommand('insertText', false, text) === true;
  } catch {
    return false;
  }
}

export default function SilverTerminal({
  code = '',
  onCodeChange = () => {},
  onCompiled = () => {},
  compiledFundClosed = false,
  compiledSelected = false,
  lane = 'silver',
  onLaneChange = () => {},
  scriptAssembleKey = 0,
  example = null,
  exampleKey = 0,
  autoCompileKey = 0,
  loweredMode = false,
  barLead = null,
  workspaceNavigation = null,
  blankTools = null,
  draftIssue = '',
  isolated = false,
  navigationRef,
  opcodeRef,
}) {
  const { address, appNetwork, networkMismatch } = useWallet();
  const compileOwner = useRef(null);
  const walletXonly = useMemo(() => schnorrXonlyHexFromAddress(address || ''), [address]);
  // Restore one immutable source + arguments snapshot on mount only.
  const [initial] = useState(() => {
    if (isolated || example || loweredMode || draftIssue || scriptAssembleKey) return null;
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(LAST_COMPILE_KEY) || 'null');
      if (!saved || saved.lane !== lane || saved.code !== code || !saved.result) return null;
      if (!saved.args || typeof saved.args !== 'object' || Array.isArray(saved.args)) return null;
      return saved;
    } catch { return null; }
  });
  const [compiled, setState] = useState({ loading: false, result: initial?.result ?? null, error: null });
  // The source that Clear removed, so one click brings it back.
  const [clearedSource, setClearedSource] = useState('');
  const [showAbi, setShowAbi] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [execMode, setExecMode] = useState('singlesig');
  const [witnessValues, setWitnessValues] = useState({});
  const [running, setRunning] = useState(null);
  const [runReport, setRunReport] = useState(null);
  const [scriptSatisfier, setScriptSatisfier] = useState('');
  const [entryNames, setEntryNames] = useState('');
  const [args, setArgs] = useState(initial?.args ?? {});
  // The token changes even on undo. A late cancellation must never clear
  // a result from a new compile that happens to use the same source.
  const input = useMemo(() => ({ code, args, lane, draftIssue, exampleKey }),
    [code, args, lane, draftIssue, exampleKey]);
  const state = compiled.loading && compiled.input !== input
    ? { loading: false, result: null, error: null } : compiled;
  const execRunning = running === input;
  const execReport = runReport?.input === input ? runReport.value : null;
  const setExecRunning = value => setRunning(value ? input : null);
  const setExecReport = value => setRunReport(value ? { input, value } : null);
  const [argErrors, setArgErrors] = useState({});
  // An example loads its constructor values. A wallet that connects afterwards fills the key slots.
  useEffect(() => {
    if (!example || !exampleKey) return;
    setArgs(exampleValues(example, walletXonly));
    setArgErrors({});
    setState({ loading: false, result: null, error: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exampleKey]);
  useEffect(() => {
    if (!example || !walletXonly) return;
    setArgs((prev) => fillWalletSlots(example, prev, walletXonly));
  }, [example, walletXonly]);
  // The source this result was compiled FROM. Without it nothing invalidates the
  // panel when the buffer changes, so an author could delete the whole covenant
  // and the panel would keep showing bytes derived from source that no longer
  // exists, each with a Copy button one click from pasting them somewhere real.
  const [compiledFor, setCompiledFor] = useState(initial?.code ?? null);
  // Constructor inputs are immutable snapshots. A late reply for the same
  // source with different values must not authorize the current draft.
  const [compiledArgs, setCompiledArgs] = useState(initial?.args ?? null);
  const previousLane = useRef(lane);
  useEffect(() => {
    if (previousLane.current === lane) return;
    previousLane.current = lane;
    setState({ loading: false, result: null, error: null });
    setCompiledFor(null);
    setRunReport(null);
    setScriptSatisfier('');
    setEntryNames('');
  }, [lane]);
  // An opcode chip writes the redeem and asks for a script compile in the same
  // click. This runs after the lane reset above, so the result survives the
  // switch from SilverScript to script hex.
  const seenAssemble = useRef(0);
  useEffect(() => {
    if (!scriptAssembleKey || scriptAssembleKey === seenAssemble.current) return;
    seenAssemble.current = scriptAssembleKey;
    if (lane !== 'script' || !code.trim()) return;
    const accepted = acceptKaspaScript(code);
    setCompiledFor(code);
    setRunReport(null);
    setArgErrors({});
    if (!accepted.ok) {
      setState({ loading: false, result: null, error: accepted.error });
      return;
    }
    setState({ loading: false, result: presentCompileResult(code, accepted.result, null), error: null });
  }, [scriptAssembleKey, lane, code]);
  const taRef = useRef(null);
  // The one scroll box, held so a compiler diagnostic can move it. Nothing reads
  // this during render; see jumpToLine.
  const scrollRef = useRef(null);
  const edits = useSourceEdits(taRef,code,onCodeChange,lane);
  useImperativeHandle(navigationRef, () => ({
    cursor() { return taRef.current?.selectionStart ?? null; },
    updateSource(next, expected = code) {
      if (expected !== code) return false;
      const field = taRef.current;
      const before = code.replace(/\r\n?/g, '\n');
      if (!field || field.value !== before || loweredMode || lane !== 'silver') return false;
      const after = next.replace(/\r\n?/g, '\n');
      if (before === after) { field.focus({preventScroll:true}); return true; }
      // Replace only the changed range, preserving the selection in the body
      // and the browser's native undo stack, including after closing a dialog.
      let from = 0, end = before.length, to = after.length;
      while (from < end && before[from] === after[from]) from++;
      while (end > from && to > from && before[end-1] === after[to-1]) { end--; to--; }
      const map = i => i < from ? i : i >= end ? i + to - end : to;
      const start = map(field.selectionStart);
      edits.edit(from,end,after.slice(from,to),start-from,map(field.selectionEnd)-start);
      return true;
    },
    selected() {
      const field=taRef.current;
      if (!field || field.selectionStart===field.selectionEnd) return null;
      return {from:field.selectionStart,to:field.selectionEnd};
    },
    reveal(text, range) {
      const field=taRef.current;
      if (!field || field.value!==text || range.start<0 || range.end>text.length || range.end<=range.start) return false;
      field.focus({preventScroll:true});
      field.setSelectionRange(range.start,range.end);
      const box=scrollRef.current;
      if(box){
        const css=window.getComputedStyle(field);
        const lineHeight=parseFloat(css.lineHeight)||20.8;
        const pad=parseFloat(css.paddingTop)||16;
        box.scrollTop=Math.max(0,pad+(range.line-1)*lineHeight-(box.clientHeight-lineHeight)/2);
        // Measure the real code font. Tabs advance to the next tab stop.
        const m=document.createElement('span');
        Object.assign(m.style,{position:'absolute',visibility:'hidden',whiteSpace:'pre',
          font:css.font,letterSpacing:css.letterSpacing,tabSize:css.tabSize});
        m.textContent=text.slice(text.lastIndexOf('\n',range.start-1)+1,range.start);
        document.body.appendChild(m);
        const left=m.getBoundingClientRect().width;
        m.remove();
        box.scrollLeft=Math.max(0,left-box.clientWidth/4);
        box.scrollIntoView({block:'nearest'});
      }
      return true;
    },
  }));
  // WCAG 2.1.2. Tab indents because this is a code surface; Escape disarms it for exactly
  // one Tab so focus can leave. A ref and not state: nothing renders from it, and a
  // keystroke must not force a render.
  const tabIndentsRef = useRef(true);

  // The signature the source declares right now. Recomputed as you type, so the
  // panel appears the moment a constructor parameter is written and disappears
  // the moment it is deleted: no Refresh button to forget to press.
  const signature = useMemo(() => parseContractSignature(code), [code]);
  const params = signature?.params ?? [];
  const argsReady = constructorArgsReady(params, args);

  // A parameter this editor could not split into a type and a name. When that
  // happens parseContractSignature returns params: [] deliberately, because a
  // POSITIONAL argument list with a hole in it must never be half-sent. But three
  // silences used to follow and none of them said so: the Parameters panel is
  // gated on params.length so it vanished, the chip rendered an empty `()` which
  // means "declares none", and compile() sent no constructor_args at all, while
  // the backend counts the SAME list by splitting on commas
  // (silverscript_constructor_arity) and answers "declares 2 constructor
  // parameter(s) but 0 were supplied", a message with no line to jump to.
  const unparsed = signature?.unparsed ?? null;

  // Values are keyed by parameter NAME, not by position, so renaming a
  // parameter does not silently hand its value to the one beside it.
  const setArg = (name, v) => {
    setArgs((prev) => ({ ...prev, [name]: v }));
    setArgErrors((prev) => (prev[name] ? { ...prev, [name]: undefined } : prev));
  };

  const [appendError, setAppendError] = useState('');
  useLayoutEffect(() => setAppendError(''), [code, lane]);
  const insertOpcode = (row) => {
    const { suffix, error: refusal } = opcodeSuffix(code, row);
    if (refusal) {
      setAppendError(refusal);
      return false;
    }
    const next = code + suffix;
    const ta = taRef.current;
    ta?.focus({ preventScroll: true });
    if (!ta || !insertAsUserEdit(ta, code.length, code.length, suffix)) onCodeChange(next);
    const accepted = acceptKaspaScript(next);
    setCompiledFor(next);
    setExecReport(null);
    setScriptSatisfier('');
    setEntryNames('');
    setArgErrors({});
    if (!accepted.ok) {
      setState({ loading: false, result: null, error: accepted.error });
      return;
    }
    setState({ loading: false, result: presentCompileResult(next, accepted.result, null), error: null });
    requestAnimationFrame(() => taRef.current?.focus());
  };

  useImperativeHandle(opcodeRef, () => insertOpcode);

  const editSelection = (open, close) => {
    const ta = taRef.current;
    if (!ta) return;
    ta.focus({ preventScroll: true });
    const from = ta.selectionStart;
    const to = ta.selectionEnd;
    const inserted = open + code.slice(from, to) + close;
    if (!insertAsUserEdit(ta, from, to, inserted)) {
      flushSync(() => onCodeChange(code.slice(0, from) + inserted + code.slice(to)));
    }
    if (taRef.current === ta) ta.setSelectionRange(from + open.length, to + open.length);
  };

  const onKeyDown = (e) => {
    if (edits.key(e)) return;
    // The shortcut every code surface has. Without it the only way to compile is
    // to leave the keyboard, which on a long source means leaving the caret too.
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      compile();
      return;
    }

    // ESCAPE DISARMS TAB FOR EXACTLY ONE PRESS. Not prevented, so every other Escape
    // listener on the page keeps its behaviour. This is the WCAG 2.1.2 exit: Tab has to
    // indent here because this is a code surface, so there must be some keystroke that
    // gives focus back, or Compile, Go to line, the calculator, Add Oracle and Deploy on
    // Kaspa are all unreachable without a pointer.
    if (e.key === 'Escape') {
      tabIndentsRef.current = false;
      return;
    }

    if (e.key === 'Tab') {
      if (!tabIndentsRef.current) {
        // Released: let the browser move focus, in whichever direction Shift asks for.
        tabIndentsRef.current = true;
        return;
      }
      e.preventDefault();
      const ta = e.target;
      const s = ta.selectionStart;
      const en = ta.selectionEnd;

      // A collapsed caret and no Shift is the simple case: insert one indent.
      if (s === en && !e.shiftKey) {
        if (!insertAsUserEdit(ta, s, en, '  ')) {
          flushSync(() => onCodeChange(code.slice(0, s) + '  ' + code.slice(en)));
          if (taRef.current === ta) ta.setSelectionRange(s + 2, s + 2);
        }
        return;
      }

      // A SELECTION, OR SHIFT, MOVES WHOLE LINES. The old handler replaced
      // [selectionStart, selectionEnd) with two spaces, so selecting thirty lines and
      // pressing Tab deleted them. Line-wise indent is also what Tab means in every
      // editor a covenant author already uses.
      const firstLine = code.slice(0, s).split('\n').length;
      const endsAtColumnZero = en > s && code[en - 1] === '\n';
      const lastLine = code.slice(0, en).split('\n').length - (endsAtColumnZero ? 1 : 0);
      const head = lineRange(code, firstLine);
      const tail = lineRange(code, lastLine);
      if (!head || !tail) return;
      const block = code.slice(head.start, tail.end);
      const next = block
        .split('\n')
        .map((l) => (e.shiftKey ? l.replace(/^ {1,2}/, '') : `  ${l}`))
        .join('\n');
      if (next === block) return;
      if (!insertAsUserEdit(ta, head.start, tail.end, next)) {
        flushSync(() => onCodeChange(code.slice(0, head.start) + next + code.slice(tail.end)));
      }
      if (taRef.current === ta) ta.setSelectionRange(head.start, head.start + next.length);
      return;
    }

    // Re-arm on any real keystroke. The modifier exclusion is load-bearing: Shift+Tab
    // sends a Shift keydown FIRST, so re-arming on it would leave the backward direction
    // trapped, which is the half of this defect easiest to reintroduce.
    if (e.key !== 'Shift' && e.key !== 'Control' && e.key !== 'Alt' && e.key !== 'Meta') {
      tabIndentsRef.current = true;
    }
  };

  // Invalidate before paint, including an edit followed rapidly by undo.
  // An old engine answer must never verify bytes from a newer compile.
  const revision = useRef(0);
  const activeCompiler = useRef(new Set());
  const supersede = () => {
    revision.current++;
    for (const controller of activeCompiler.current) controller.abort();
  };
  useLayoutEffect(() => supersede, [input]);
  const compilerFetch = async (url, init) => {
    const controller = new AbortController();
    activeCompiler.current.add(controller);
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      // Keep the deadline through the body read. Preserve the existing
      // gateway-error path for a response that was not JSON.
      const body = await response.json().then(data => ({ data }), error => ({ error }));
      if (controller.signal.aborted) throw controller.signal.reason;
      return { status: response.status, ok: response.ok, json: async () => {
        if (body.error) throw body.error;
        return body.data;
      } };
    } catch (error) {
      if (controller.signal.aborted) throw new Error('The compiler took too long. Your source is still here. Try again.');
      throw error;
    } finally {
      clearTimeout(timer);
      activeCompiler.current.delete(controller);
    }
  };
  const postCompile = async (constructorArgs) => {
    const body = constructorArgs ? { source: code, constructor_args: constructorArgs } : { source: code };
    const r = await compilerFetch(apiUrl('/compile'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    // A gateway error answers with an empty or HTML body; r.json() then throws a
    // raw SyntaxError ("Unexpected end of JSON input") that reads like a compiler
    // bug when the truth is "the compiler did not answer". Say the truth.
    try {
      return { data: await r.json(), status: r.status };
    } catch {
      return { unreachable: r.status };
    }
  };

  const compileRef = useRef(null);
  const compile = async () => {
    if (draftIssue) return;
    // THE SAME CONDITION THE COMPILE BUTTON IS DISABLED ON, at the one choke point both
    // entry points pass through. Ctrl+Enter reached this function unguarded, so the empty
    // buffer this editor opens with by directive POSTed an empty source and answered the
    // first shortcut a developer tries with an amber compile error. It also stops a second
    // request starting over one in flight, where whichever finished last would win the panel.
    if (loading || !code.trim()) return;
    compileOwner.current = networkMismatch ? null : {address,appNetwork};
    supersede();
    setExecRunning(false);
    const request = revision.current;
    if (lane === 'script') {
      const accepted = acceptKaspaScript(code);
      setCompiledFor(code);
      setExecReport(null);
      setArgErrors({});
      if (!accepted.ok) {
        setState({ loading: false, result: null, error: accepted.error });
        return;
      }
      setState({
        loading: false,
        result: presentCompileResult(code, accepted.result, null),
        error: null,
      });
      return;
    }
    // RISC Zero advisory GHSA-g6qg-9j8p-7j87: refused before the request, see compileClient.js.
    if (usesR0Succinct(code)) {
      setCompiledFor(code);
      setExecReport(null);
      setArgErrors({});
      setState({ loading: false, result: null, error: R0_SUCCINCT_CLOSED });
      return;
    }
    if (!constructorArgsReady(params, args)) {
      const built = buildConstructorArgs(params, args, 'portable');
      setArgErrors(built.errors || {});
      setState({ loading: false, result: null, error: 'Check the parameters below the editor.' });
      return;
    }
    setState({ loading: true, result: null, error: null, input });
    setExecReport(null);
    setArgErrors({});
    // Stamped ONCE here, not per branch: postCompile builds its body from this same
    // `code` closure, so the captured value is exactly the source that every terminal
    // state of this run describes.
    setCompiledFor(code);
    setCompiledArgs(args);

    const continuation = compileContinuation(code);
    if (continuation) {
      // Local bytes for the live draw. This button does not call toccata-exec.
      // The rejection in the result panel is a recorded engine result.
      setState({
        loading: false,
        result: presentCompileResult(code, { ...continuation, exec_verified: false, verification: 'unchecked' }, null),
        error: null,
      });
      return;
    }

    try {
      // THE TWO DIALECTS ARE TRIED IN ORDER, NOT GUESSED BETWEEN. silverc reads
      // constructor arguments one way in the binary installed on the box and
      // another way from v1 onward, and nothing in the response says which is
      // answering. A retry on a shape rejection costs one request in the case
      // that would otherwise simply fail, and it keeps working in BOTH
      // directions when the box's compiler is upgraded or rolled back.
      let last = null;
      for (const dialect of params.length > 0 ? DIALECTS : [null]) {
        let constructorArgs = null;
        if (dialect) {
          const built = buildConstructorArgs(params, args, dialect);
          if (built.errors) {
            // A field the person has to fix. Only report it from the FIRST
            // dialect: the second would relabel a bad hex string as a
            // compiler-compatibility problem, which it is not.
            if (dialect === DIALECTS[0]) {
              setArgErrors(built.errors);
              setState({ loading: false, result: null, error: 'Check the parameters below the editor.' });
              return;
            }
            continue;
          }
          constructorArgs = built.args;
        }

        const attempt = await postCompile(constructorArgs);
        if (revision.current !== request) return;
        const transportStatus = attempt.unreachable !== undefined ? attempt.unreachable : attempt.status;
        if (attempt.unreachable !== undefined || Number(transportStatus) === 429) {
          setState({ loading: false, result: null, error: compilerTransportError(transportStatus) });
          return;
        }
        const d = attempt.data;
        if (d?.success === true && attempt.status >= 200 && attempt.status < 300) {
          // A compiler body is unchecked even if a caller stamps it verified.
          // The engine route is the only place that may set those fields.
          setState({
            loading: false,
            result: presentCompileResult(code, d, constructorArgs),
            error: null,
          });
          return;
        }
        last = d;
        // Only a rejection of the ARGUMENT SHAPE is worth another request. A
        // real compile error would fail identically the second time.
        if (!isDialectRejection(d.compiler_message)) break;
      }

      setState({
        loading: false,
        result: null,
        error: last?.error || 'compile failed',
        // compiler_message is present only on the SilverScript path, where the
        // source that failed is the author's own and silverc has already said
        // which line. Without it the panel repeats "check your covenant source"
        // at someone whose source the compiler pinpointed.
        diagnostic: last?.compiler_message || null,
      });
    } catch (e) {
      if (revision.current !== request) return;
      setState({ loading: false, result: null, error: String(e) });
    }
  };
  useLayoutEffect(() => { compileRef.current = compile; });
  // The Argent panel loads generated SilverScript and asks for one compile, after the constructor
  // values of the starter have been set. A blank wallet slot stops it with the usual message.
  useEffect(() => {
    if (!autoCompileKey) return undefined;
    const t = setTimeout(() => compileRef.current && compileRef.current(), 150);
    return () => clearTimeout(t);
  }, [autoCompileKey]);

  const { loading, result } = state;
  // A result describes the source it was compiled from. When the buffer moves on, the
  // panel must say so rather than keep claiming these bytes are what the editor shows.
  const changedArgs = lane === 'silver' && compiledArgs !== null && args !== compiledArgs;
  const stale = Boolean(draftIssue) || (compiledFor !== null && (code !== compiledFor || changedArgs));
  const error = stale ? null : state.error;
  const diagnostic = stale ? null : state.diagnostic;
  const badLine = lane === 'script' ? scriptDiagnostic(code, error)?.line ?? null : diagnosticLine(diagnostic);
  const scriptDeploy = useMemo(() => {
    if (!result?.script_hex) return null;
    if (result.language !== 'script' && result.language !== 'silverscript') return null;
    const template = isCovenantTemplate(compiledFor || '');
    if (result.language === 'script') {
      return acceptScriptDeploy({
        kind: 'redeem',
        redeemHex: result.script_hex,
        entrypoints: entryNames,
        covenantTemplate: template,
      });
    }
    return acceptScriptDeploy({
      kind: 'silverscript',
      redeemHex: result.script_hex,
      abi: result.abi,
      compilerRevision: result.compiler_sha256 || result.compiler_revision || '',
      covenantTemplate: template,
    });
  }, [result, entryNames, compiledFor]);
  const verified = !stale && isExecVerified(result);
  const scriptAccepted = !stale && result?.language === 'script' && result?.script_exec_verified === true;
  const scriptEngine = !stale && result?.language === 'script' ? result.script_engine : null;
  const satisfier = parseScriptSatisfier(scriptSatisfier);
  const witness = parseExecArgs(execMode, witnessTextFromValues(execMode, witnessValues));
  const canRun = Boolean(
    result
    && result.language === 'silverscript'
    && result.script_hex
    && !stale
    && !loading
    && !execRunning
    && !witness.error,
  );
  const canRunScript = Boolean(
    result
    && result.language === 'script'
    && result.script_hex
    && !stale
    && !loading
    && !execRunning
    && !satisfier.error,
  );

  const clearScriptEngine = () => {
    // Editing the witness cancels its pending engine check immediately.
    if (execRunning) {
      supersede();
      setExecRunning(false);
    }
    setExecReport(null);
    setState((prev) => ({
      ...prev,
      result: prev.result && prev.result.language === 'script'
        ? { ...prev.result, script_exec_verified: false, script_engine: null }
        : prev.result,
    }));
  };

  const runScriptExec = async () => {
    if (!canRunScript) return;
    const request = revision.current;
    setExecRunning(true);
    setExecReport(null);
    try {
      const r = await compilerFetch(apiUrl('/script/exec'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          script_hex: result.script_hex,
          mode: 'p2sh',
          args: satisfier.args,
        }),
      });
      let data;
      try {
        data = await r.json();
        if (request !== revision.current) return;
      } catch {
        if (request !== revision.current) return;
        setState((prev) => ({
          ...prev,
          result: prev.result
            ? { ...prev.result, exec_verified: false, script_exec_verified: false, verification: 'unchecked' }
            : prev.result,
        }));
        setExecReport({
          error: `The engine did not answer (HTTP ${r.status}).`,
          stderr: '',
          exit_code: null,
        });
        return;
      }
      const scriptOk = isScriptExecVerified(data);
      setState((prev) => ({
        ...prev,
        result: prev.result && prev.result.language === 'script'
          ? {
            ...prev.result,
            success: true,
            exec_verified: false,
            verification: 'unchecked',
            script_exec_verified: scriptOk,
            script_engine: {
              script_exec_verified: scriptOk,
              engine_accepted: data.engine_accepted === true,
              preflight: data.preflight || '',
              verification: data.verification || 'unchecked',
              error: data.error || '',
              stderr: data.stderr || '',
              exit_code: data.exit_code ?? null,
            },
          }
          : prev.result,
      }));
      if (scriptOk) {
        setExecReport(null);
        return;
      }
      setExecReport({
        error: data.error || (data.engine_accepted === true
          ? 'The engine accepted this satisfier. The execution preflight is off, so this run stays unverified.'
          : 'The engine rejected this spend.'),
        stderr: data.stderr || '',
        exit_code: data.exit_code ?? null,
      });
    } catch (e) {
      if (request !== revision.current) return;
      setState((prev) => ({
        ...prev,
        result: prev.result
          ? { ...prev.result, exec_verified: false, script_exec_verified: false, verification: 'unchecked' }
          : prev.result,
      }));
      setExecReport({ error: String(e), stderr: '', exit_code: null });
    } finally {
      if (request === revision.current) setExecRunning(false);
    }
  };

  const runExec = async () => {
    if (!canRun) return;
    const request = revision.current;
    setExecRunning(true);
    setExecReport(null);
    try {
      const r = await compilerFetch(apiUrl('/script/exec'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: compiledFor,
          constructor_args: result.constructor_args || undefined,
          mode: execMode,
          args: witness.args,
        }),
      });
      let data;
      try {
        data = await r.json();
        if (request !== revision.current) return;
      } catch {
        if (request !== revision.current) return;
        setState((prev) => ({
          ...prev,
          result: prev.result
            ? { ...prev.result, exec_verified: false, verification: 'unchecked' }
            : prev.result,
        }));
        setExecReport({
          error: `The engine did not answer (HTTP ${r.status}).`,
          stderr: '',
          exit_code: null,
        });
        return;
      }
      if (isExecVerified(data)) {
        const zkLate = data.proof_hex !== undefined
          ? zkSuccessRefusal({ proof: data.proof_hex })
          : null;
        if (zkLate) {
          setState((prev) => ({
            ...prev,
            result: prev.result
              ? { ...prev.result, success: false, exec_verified: false, verification: 'unchecked' }
              : prev.result,
          }));
          setExecReport({ error: zkLate, stderr: '', exit_code: null });
          return;
        }
        setState((prev) => ({
          ...prev,
          result: prev.result
            ? {
              ...prev.result,
              success: true,
              exec_verified: true,
              verification: 'exec-verified',
              preflight: data.preflight,
              exit_code: data.exit_code ?? 0,
            }
            : prev.result,
        }));
        setExecReport(null);
        return;
      }
      setState((prev) => ({
        ...prev,
        result: prev.result
          ? { ...prev.result, exec_verified: false, verification: 'unchecked' }
          : prev.result,
      }));
      setExecReport({
        error: data.error || 'The engine rejected this spend.',
        stderr: data.stderr || data.compiler_message || '',
        exit_code: data.exit_code ?? null,
      });
    } catch (e) {
      if (request !== revision.current) return;
      setState((prev) => ({
        ...prev,
        result: prev.result
          ? { ...prev.result, exec_verified: false, verification: 'unchecked' }
          : prev.result,
      }));
      setExecReport({ error: String(e), stderr: '', exit_code: null });
    } finally {
      if (request === revision.current) setExecRunning(false);
    }
  };

  // The Deploy panel funds THIS compile, so it has to see the same artifact the
  // editor is showing (or that the source has moved on). Called from an effect
  // rather than from compile() so a Clear / failed compile also clears deploy.
  useEffect(() => {
    onCompiled(stale ? { result: null, compiledFor, error: null, deploy: null, stale: true } : {
      result: state.result,
      initiatedBy: compileOwner.current,
      // 2026-11-23 v4: a refused compile reaches the Build progress line.
      error: state.loading ? null : (state.error || null),
      compiledFor,
      stale,
      deploy: scriptDeploy,
    });
  }, [state.result, state.error, state.loading, compiledFor, stale, scriptDeploy, onCompiled]);

  // a compile survives leaving Build in this tab. Coming back (a reload, Deploy
  // on Kaspa from another page, /studio/publish?from=build) shows the same result for the same
  // source and values, so the deploy step never says to compile again right after a compile.
  useEffect(() => {
    if (isolated) return;
    if (stale) {
      try {
        const saved = JSON.parse(window.sessionStorage.getItem(LAST_COMPILE_KEY) || 'null');
        if (saved?.lane === lane && saved.code === compiledFor) window.sessionStorage.removeItem(LAST_COMPILE_KEY);
      } catch { /* session storage unavailable */ }
      return;
    }
    if (state.loading || !state.result || compiledFor !== code) return;
    try { window.sessionStorage.setItem(LAST_COMPILE_KEY, JSON.stringify({ lane, code, args, result: state.result })); } catch { /* storage full */ }
    rememberCompile({ result: state.result, source: code });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.result, state.loading, compiledFor, stale]);

  /**
   * Put the caret on the line the compiler named, select it, and BRING IT INTO
   * VIEW.
   *
   * The selection alone was not the feature. The textarea is h-full over a
   * full-height pre inside the one scroll box, so it has no scrollport of its
   * own and never scrolls an ancestor for its caret; focusing an element that
   * spans the whole scrollport resolves to no scroll at all. At 13px and
   * line-height 1.6 the well's 640px cap is reached around line 31, so past that
   * "Go to line 47" was a button that visibly did nothing.
   *
   * The metrics are READ FROM THE DOM rather than retyped from index.css, so a
   * change to.silver-code moves this with it instead of silently desyncing
   * (the check rule). The fallbacks are that rule's current values.
   */
  const jumpToLine = (line) => {
    const ta = taRef.current;
    if (!ta) return;
    const range = lineRange(ta.value, line);
    if (!range) return;
    const raw = lane === 'script' && scriptDiagnostic(ta.value,error);
    if (raw?.line === line) return edits.select(raw.at,raw.at+raw.length);
    // Pest columns count Unicode characters. Native textarea offsets use UTF-16.
    const column = diagnostic && formatCompileError(diagnostic).column;
    const row = Array.from(ta.value.slice(range.start,range.end));
    if (column > 0 && column <= row.length + 1) {
      const start = range.start + row.slice(0,column-1).join('').length;
      return edits.select(start,start+(row[column-1]?.length||0));
    }
    // Selection first, so nothing below can undo the position.
    ta.focus();
    ta.setSelectionRange(range.start, range.end);

    const box = scrollRef.current;
    if (!box) return;
    const cs = window.getComputedStyle(ta);
    const lineBox = parseFloat(cs.lineHeight) || 20.8;
    const padTop = parseFloat(cs.paddingTop) || 16;
    // Centre the line in the well. On a short source this clamps to 0 and
    // nothing moves, which is the correct outcome rather than a special case.
    box.scrollTop = Math.max(0, padTop + (line - 1) * lineBox - (box.clientHeight - lineBox) / 2);
    // A jumped-to line is selected from column 1, so there is nothing to the left.
    box.scrollLeft = 0;
  };

  // Keep the caret visible when the source is replaced from outside (the Add
  // Oracle switch rewrites the buffer), rather than leaving it past the end.
  useEffect(() => {
    const ta = taRef.current;
    if (ta && ta.selectionStart > code.length) ta.setSelectionRange(code.length, code.length);
  }, [code]);

  const lineCount = code.length ? code.split('\n').length : 0;
  const scriptAssembly = lane === 'script' && code.trim() ? resolveKaspaScript(code) : null;
  let templateStateHex = '';
  if (state.result?.success && isCovenantTemplate(code)) {
    try {
      templateStateHex = classifyRail(code, state.result).stateScriptHex || '';
    } catch {
      templateStateHex = '';
    }
  }
  const scriptWitness = scriptAssembly?.ok ? witnessReport(scriptAssembly.hex) : null;
  const liveCompiledBytes = result && !stale ? Number(result.bytecode_len ?? (result.script_hex ? result.script_hex.length / 2 : 0)) : null;
  const liveSourceBytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(code).length : code.length;
  const liveBytes = lane === 'script'
    ? `${scriptWitness ? scriptWitness.bytes : 0} ${scriptWitness && scriptWitness.bytes === 1 ? 'byte' : 'bytes'}`
    : liveCompiledBytes !== null
      ? `${liveCompiledBytes} ${liveCompiledBytes === 1 ? 'byte' : 'bytes'}`
      : `${liveSourceBytes} ${liveSourceBytes === 1 ? 'byte' : 'bytes'}`;
  const liveBytesSource = lane !== 'script' && liveCompiledBytes === null;
  const liveEntries = result && !stale ? entriesFromCompile(result, code).length : 0;
  const statusLine = loading
    ? { kind: 'busy', mark: '', text: 'Compiling' }
    : error
      ? { kind: 'refused', mark: '', text: 'Compile failed. The reason is below.' }
      : result
        ? {
          kind: stale ? 'stale' : 'compiled',
          mark: '',
          text: stale
            ? 'Source or values changed. Compile again to update the result.'
            : lane === 'script'
              ? `Assembled locally. ${liveBytes}.`
              : `Compiled. ${liveBytes}, ${liveEntries} ${liveEntries === 1 ? 'spend path' : 'spend paths'}${verified ? ', engine checked' : ''}.`,
          closed: '',
        }
        : null;
  const notes = (
    <aside className="editor-notes" data-editor-notes="1">
      <p id="compile-reason" hidden={lane === 'script'} className="text-[12px] leading-5 text-[#c5d0dc] light:text-slate-700" data-compile-compiler={lane === 'script' ? 'script' : isContinuationSource(code) ? 'continuation' : 'silverc'}>
        {lane === 'script'
          ? 'Write opcode names, pushes, or redeem hex.'
          : code.trim() && !argsReady
          ? 'Enter the required values below to enable Compile.'
          : isContinuationSource(code)
            ? 'Compiled from the continuation bytes. silverc does not emit this script.'
            : ''}
      </p>
      {params.length > 0 && (
        <div className="editor-values">
          <h3 className="text-[15px] font-semibold text-white light:text-slate-900 [overflow-wrap:anywhere]">
            {signature?.name || 'Values'}
          </h3>
          <p className="mt-0.5 text-[13px] leading-5 text-[#f7f8fa] light:text-slate-600">
            The compiled script commits to these values.
          </p>
          <div className="covex-field-grid mt-3">
            {params.map((p) => (isComposite(p.shape) ? (
              <CtorValueField
                key={p.name}
                param={p}
                shape={p.shape}
                value={args[p.name]}
                error={argErrors[p.name] || (isBlank(args[p.name]) ? '' : encodeArg(p, args[p.name], 'portable').error)}
                onChange={(v) => setArg(p.name, v)}
                walletXonly={walletXonly}
              />
            ) : (
              <ParamField
                key={p.name}
                param={p}
                value={args[p.name]}
                error={argErrors[p.name]}
                onChange={(v) => setArg(p.name, v)}
                walletXonly={walletXonly}
              />
            )))}
          </div>
          <CtorJson params={params} args={args} onApply={(vals) => { setArgs((prev) => ({ ...prev, ...vals })); setArgErrors({}); }} />
          <SecretCommit params={params} onApply={(vals) => { setArgs((prev) => ({ ...prev, ...vals })); setArgErrors({}); }} />
        </div>
      )}
      {unparsed && (
        <p className="text-[12px] leading-relaxed text-amber-300 light:text-amber-700">
          This editor could not read <span className="font-mono">{unparsed}</span>, so it cannot
          send constructor arguments for this contract. Write each one as a type followed by a
          name, such as <span className="font-mono">pubkey owner</span>.
        </p>
      )}
      {lane === 'script' ? (
        <div className="silver-meter" data-editor-meter="1">
          {lineCount > 0 ? (
            <span><strong>{lineCount}</strong> {lineCount === 1 ? 'line' : 'lines'}</span>
          ) : null}
          {scriptWitness ? (
            <span><strong>{scriptWitness.bytes}</strong> {scriptWitness.bytes === 1 ? 'byte' : 'bytes'}</span>
          ) : null}
          <span data-witness-report={scriptWitness ? '1' : '0'}>
            {scriptWitness
              ? scriptWitness.sentence
              : (scriptAssembly && !scriptAssembly.ok
                ? scriptAssembly.error
                : 'Write opcode names, pushes, or redeem hex.')}
          </span>
        </div>
      ) : null}
    </aside>
  );

  const laneTabs = (
        <div className="silver-lane-tabs inline-flex max-w-full gap-2" role="tablist" aria-label="How this script is written">
          <button
            type="button"
            role="tab"
            aria-selected={lane !== 'script'}
            aria-pressed={lane !== 'script'}
            data-lane={lane !== 'script' ? 'on' : 'off'}
            onClick={() => onLaneChange('silver')}
            className={`silver-lane-btn ${lane !== 'script' ? 'is-on' : ''}`}
          >
            Source
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={lane === 'script'}
            aria-pressed={lane === 'script'}
            data-lane={lane === 'script' ? 'on' : 'off'}
            onClick={() => onLaneChange('script')}
            className={`silver-lane-btn ${lane === 'script' ? 'is-on' : ''}`}
          >
            Opcodes
          </button>
        </div>
  );

  return (
    <div id="build-editor" style={{ '--source-lines': Math.min(40, lineCount) }} className={`min-w-0 scroll-mt-36 ${loweredMode ? 'is-lowered' : ''}${!String(code || '').trim() ? ' is-empty' : ''}`}>
      {/* Lane choice and the example sit beside the shell. The shell itself is
          the buffer, clear, and compile. */}
      <div className={`silver-stage ${!opcodeRef && lane === 'script' ? 'is-opcodes' : 'is-wide'}`}>
      {/* The well stays #080b12 because the token colours are measured on it. */}
      <div className={`silver-shell relative min-w-0 max-w-full overflow-hidden ${lane === 'script' ? 'opcode-editor' : ''}`}>
        <TerminalBar
          lead={loweredMode ? <span className="silver-mode">SilverScript from Argent</span> : isolated ? null : laneTabs}
          bytes={liveBytes}
          bytesHint={liveBytesSource ? <span className="silver-bytes-long"> source</span> : null}
          bytesTestid="build-live-bytes"
          starter={loweredMode ? null : barLead}
        >
            {isolated && !loweredMode && edits.trigger}
            {isolated && !loweredMode && <button type="button" className="silver-clear silver-act source-find-direct" title="Find and replace (Ctrl or Cmd + F)" onClick={edits.openSearch}>Find</button>}
            {loweredMode ? (
              <button
                type="button"
                data-testid="argent-lowered-toggle"
                aria-expanded={drawerOpen}
                aria-controls="silver-lowered-code"
                onClick={() => setDrawerOpen((open) => !open)}
                className="silver-clear silver-act inline-flex items-center"
              >
                {drawerOpen ? 'Hide lowered SilverScript' : 'View lowered SilverScript'}
              </button>
            ) : (
            <button
              type="button"
              aria-label="Clear the editor"
              title="Clear the editor"
              data-testid="build-clear"
              disabled={!code}
              onClick={() => { if (code.trim()) setClearedSource(code); onCodeChange(''); setState({ loading: false, result: null, error: null }); setExecReport(null); setScriptSatisfier(''); setEntryNames(''); setArgs({}); setArgErrors({}); setCompiledFor(null); taRef.current?.focus(); }}
              className="silver-clear silver-act inline-flex items-center"
            >
              Clear
            </button>
            )}
            {clearedSource && !code.trim() && !loweredMode ? (
              <button
                type="button"
                data-testid="build-undo-clear"
                onClick={() => { onCodeChange(clearedSource); setClearedSource(''); taRef.current?.focus(); }}
                className="silver-clear silver-act inline-flex items-center"
              >
                Undo clear
              </button>
            ) : null}
            <Button
              shimmer
              data-compile="1"
              data-testid="build-compile"
              onClick={compile}
              disabled={loading || !code.trim() || !argsReady || !!draftIssue}
              aria-describedby="compile-reason"
              title={draftIssue || (!code.trim() ? 'Write a script before compiling.' : !argsReady ? 'Fill every constructor value before compiling.' : loading ? 'Compiling.' : undefined)}
              className="covex-btn-mint silver-act silver-compile"
            >
              {loading ? <Loader2 size={14} className="animate-spin" /> : null} {loweredMode ? 'Compile with values' : 'Compile'}
            </Button>
        </TerminalBar>
        {!loweredMode && edits.bar}

        {/* EDITOR. One scroll box. The coloured <pre> sits in normal flow and
            gives the box its size; the textarea lies on top of it with
            transparent text, so the caret and selection are real and the colours
            line up character for character. The line numbers sit in the same
            scroll box, sticky on the left, so they cannot drift from the code.
            On the opcode lane the full list sits beside this shell. */}
        <div ref={scrollRef} id="silver-lowered-code" hidden={loweredMode && !drawerOpen} className="silver-scroll min-w-0 w-full max-w-full overflow-auto">
          <TerminalSource source={code} field={taRef} language={lane} errorLine={badLine}>
              <pre aria-hidden="true" className="silver-code silver-editor-floor">
                {code ? <TerminalInk source={code} language={lane} /> : (
                  <>
                    <span className="silver-prompt-caret" aria-hidden="true" />
                    <span className="silver-empty-hint">{lane === 'script' ? 'Assembly or redeem hex' : 'Write or paste code'}</span>
                  </>
                )}
              </pre>
              <textarea
                ref={taRef}
                value={code}
                onChange={(e) => onCodeChange(e.target.value)}
                onKeyDown={onKeyDown}
                onFocus={() => { tabIndentsRef.current = true; }}
                aria-describedby="silver-tab-hint"
                aria-errormessage={error ? "silver-error" : undefined}
                aria-invalid={!!error}
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                wrap="off"
                aria-label="Covenant source"
                data-testid="build-editor-input"
                placeholder={lane === 'script' ? 'OP_CHECKSIG, or paste redeem hex.' : 'Write the script here.'}
                className="silver-code absolute inset-0 w-full h-full resize-none overflow-hidden bg-transparent text-transparent placeholder:text-transparent outline-none caret-kaspa-green selection:bg-kaspa-green/25"
              />
          </TerminalSource>
        </div>

        {!loweredMode && lane === 'silver' && (
          <div className="desk-edit-keys" role="group" aria-label="Source editing shortcuts">
            {[['  ', '', 'Indent', 'Indent selection'], ['{', '}', '{ }', 'Insert braces'], ['(', ')', '( )', 'Insert parentheses'], ['[', ']', '[ ]', 'Insert brackets'], [';', '', ';', 'Insert semicolon']].map(([open, close, key, label]) => (
              <button key={key} type="button" aria-label={label}
                onMouseDown={event => event.preventDefault()} onClick={() => editSelection(open, close)}>{key}</button>
            ))}
          </div>
        )}
        {!code ? blankTools : null}
        {draftIssue ? <p role="alert" className="rule-warning">Correct the highlighted rule to update the source. The editor still shows the last valid version.</p> : null}
        {/* One status line in the terminal's own voice: compiling, compiled,
            refused, and the closed-fund sentence all read here, in one style. */}
        <p id="silver-tab-hint" hidden>Ctrl or Cmd + Enter compiles. Tab indents. Escape, then Tab, leaves the editor. Ctrl + Space suggests completions. Ctrl + ] jumps to the matching bracket. Ctrl + G goes to a line. Ctrl + Shift + Space inspects the symbol.</p>
        {statusLine && (
          <div className="silver-foot">
            <div className="silver-status" role="status" aria-live="polite" data-status={statusLine.kind}>
              <span className="silver-status-text">{statusLine.text}</span>
            </div>
          </div>
        )}

        {appendError && <p role="alert" className="rule-warning">{appendError}</p>}
        {/* Error, inside the same instrument so it sits on the compile it came from. */}
        {error && (() => {
          const fe = formatCompileError(diagnostic || error);
          const showRaw = diagnostic && fe.raw && fe.raw !== error;
          return (
            <div id="silver-error" role="alert" className="studio-error" data-testid="compile-error" data-error-kind={fe.kind}>
              <AlertTriangle size={16} className="studio-error-icon" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="studio-error-where" data-testid="compile-error-where">
                  {fe.line ? `Line ${fe.line}${fe.column ? `, column ${fe.column}` : ''}` : 'Compile error'}
                  {badLine !== null && lineRange(code, badLine) ? (
                    <button type="button" className="studio-error-jump" data-testid="compile-error-jump" onClick={() => jumpToLine(badLine)}>Go to line</button>
                  ) : null}
                </p>
                <p className="studio-error-msg">{diagnostic ? fe.message : error}</p>
                {diagnostic && fe.hint ? <p className="studio-error-hint">{fe.hint}</p> : null}
                {showRaw ? (
                  <details className="studio-error-raw">
                    <summary>Compiler output</summary>
                    <pre>{fe.raw}</pre>
                  </details>
                ) : null}
              </div>
            </div>
          );
        })()}

      </div>
      {workspaceNavigation}
      <div className="silver-rail">
        {lane === 'script' || params.length > 0 || unparsed || (code.trim() && !argsReady) || isContinuationSource(code) ? notes : <p id="compile-reason" className="sr-only" data-compile-compiler="silverc" />}
        {!opcodeRef && lane === 'script' ? <OpcodeCatalog onPick={insertOpcode} /> : null}
      </div>
      </div>
      {/* Output */}
        {result && !stale && (
        <div className="silver-result border-t border-white/[0.08] light:border-slate-200 bg-[#0c1018] light:bg-white p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {verified ? <ShieldCheck size={15} className="text-kaspa-green light:text-teal-700" aria-hidden="true" /> : null}
            <span className="text-sm font-bold text-white light:text-slate-900">{result.contract_name || 'Covenant'}</span>
            <span className="text-[12px] tracking-wider text-[#f7f8fa] light:text-slate-600 font-mono" data-verification={verified ? 'exec-verified' : 'unchecked'} data-script-exec={scriptAccepted ? 'accepted' : 'unchecked'}>{scriptAccepted ? LABEL_SCRIPT_ACCEPTED : compileStatusLabel(verified)}</span>
            <span className="ml-auto text-[12px] text-[#f7f8fa] light:text-slate-600 font-mono tabular-nums">{liveBytes}</span>
          </div>
          {result.language === 'silverscript' && result.script_hex && !stale && compiledFor && !isContinuationSource(compiledFor) ? (
            <CompilerCrossCheck source={compiledFor} constructorArgs={result.constructor_args} scriptHex={result.script_hex} />
          ) : null}

          <details className="studio-output" data-testid="compiler-output" open={result.language !== 'silverscript'}>
            <summary>Compiler output: engine check, opcodes, script, payload</summary>
          {result.language === 'silverscript' && result.script_hex ? (
            <div className="rounded-xl border border-white/[0.07] light:border-slate-200 bg-transparent light:bg-slate-50 p-3 space-y-2">
              <div className="text-[12px] font-bold uppercase tracking-wider text-[#f7f8fa] light:text-slate-700">Engine check</div>
              <p className="text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-700">
                {execModeHint(execMode)} Production leaves the execution preflight off. This compile does not run a spend. The checks below can ask the local engine. They do not submit.
              </p>
              {execReport ? (
                <div role="alert" className="rounded-xl border border-amber-500/40 light:border-amber-400 bg-amber-500/[0.08] light:bg-amber-50 p-2.5">
                  <div className="text-[12px] font-bold text-amber-200 light:text-amber-900">
                    {execReport.error}
                    {execReport.exit_code != null ? ` Exit ${execReport.exit_code}.` : ''}
                  </div>
                  {execReport.stderr ? (
                    <pre className="mt-2 text-[12px] leading-relaxed text-amber-100/90 light:text-amber-900 font-mono whitespace-pre overflow-x-auto max-h-40">{execReport.stderr}</pre>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : result.language === 'script' && result.script_hex ? (
            <div className="rounded-xl border border-white/[0.07] light:border-slate-200 bg-transparent light:bg-slate-50 p-3 space-y-2" data-script-engine="1">
              <div className="text-[12px] font-bold uppercase tracking-wider text-[#f7f8fa] light:text-slate-700">Engine check</div>
              <p className="text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-700">
                Paste the satisfier Kaspa would run before this redeem. Leave the field empty to ask the engine about the redeem alone. This check does not build a proof.
              </p>
              <label className="block text-[12px] font-semibold text-[#f7f8fa] light:text-slate-800">
                Satisfier hex
                <input
                  aria-label="Satisfier hex"
                  data-script-satisfier="1"
                  className="mt-1 w-full min-h-11 rounded-lg border border-white/10 light:border-slate-300 bg-black/30 light:bg-white px-2.5 py-1.5 font-mono text-base text-[#f7f8fa] light:text-slate-900 placeholder:text-[#f7f8fa]/60 outline-none focus-visible:ring-2 focus-visible:ring-[#49EACB] sm:text-[13px]"
                  value={scriptSatisfier}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="even-length hex"
                  onChange={(event) => {
                    setScriptSatisfier(event.target.value);
                    clearScriptEngine();
                  }}
                />
              </label>
              {satisfier.error ? (
                <p role="alert" className="text-[12px] font-semibold text-amber-200 light:text-amber-800">{satisfier.error}</p>
              ) : null}
              <button
                type="button"
                onClick={runScriptExec}
                disabled={!canRunScript}
                className="inline-flex min-h-11 items-center rounded-xl bg-[#49eacb] px-3.5 text-[14px] font-semibold text-[#04120e] disabled:opacity-40"
              >
                {execRunning ? 'Running' : 'Run this satisfier'}
              </button>
              {scriptAccepted ? (
                <p className="text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-800" data-script-engine-note="accepted">
                  The engine accepted this satisfier.
                </p>
              ) : null}
              {execReport ? (
                <div role="alert" className="rounded-xl border border-amber-500/40 light:border-amber-400 bg-amber-500/[0.08] light:bg-amber-50 p-2.5">
                  <div className="text-[12px] font-bold text-amber-200 light:text-amber-900">
                    {execReport.error}
                    {execReport.exit_code != null ? ` Exit ${execReport.exit_code}.` : ''}
                  </div>
                  {execReport.stderr ? (
                    <pre className="mt-2 text-[12px] leading-relaxed text-amber-100/90 light:text-amber-900 font-mono whitespace-pre overflow-x-auto max-h-40">{execReport.stderr}</pre>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : result ? (
            <p className="text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-700">
              This compile has no signed spend to check from here.
            </p>
          ) : null}

          {result.script_hex ? <OpcodeListing hex={result.script_hex} entryNames={entriesFromCompile(result, code).map((entry) => entry.name)} /> : null}

          <div className="grid sm:grid-cols-2 gap-3">
            {result.language === 'script' && isCovenantTemplate(code) ? (
              <>
                <OutRow label="script_hex (compiled program)" value={result.script_hex} />
                {templateStateHex ? <OutRow label="state output script (not an address)" value={templateStateHex} /> : null}
              </>
            ) : result.language === 'script' ? (
              <>
                <OutRow label="script_hex (redeem script)" value={result.script_hex} />
                <OutRow label="Kaspa lock script" value={result.lock_script_hex} />
              </>
            ) : (result.language === 'silverscript' || result.language === 'continuation') && isCovenantTemplate(code) ? (
              <>
                <OutRow label="script_hex (compiled program)" value={result.script_hex} />
                {templateStateHex ? <OutRow label="state output script (not an address)" value={templateStateHex} /> : null}
                <OutRow label="payload_hex (commitment + script)" value={result.payload_hex} />
              </>
            ) : result.language === 'silverscript' || result.language === 'continuation' ? (
              <>
                <OutRow label="script_hex (redeem script)" value={result.script_hex} />
                <OutRow label="p2sh_script_hex (the lock)" value={result.p2sh_script_hex} />
                {result.address ? <OutRow label="address" value={result.address} /> : null}
                <OutRow label="payload_hex (commitment + script)" value={result.payload_hex} />
              </>
            ) : (
              <>
                <OutRow label="script_hex (declared logic)" value={result.script_hex} />
                <OutRow label="payload_hex (tx metadata)" value={result.payload_hex} />
              </>
            )}
          </div>

          {(result.language === 'script' || result.language === 'silverscript') && result.script_hex ? (
            <div className="space-y-2" data-testid="script-deploy-slot">
              {result.language === 'script' ? (
                <label className="block text-[12px] font-semibold text-[#f7f8fa] light:text-slate-800">
                  Entrypoints
                  <input
                    aria-label="Entrypoints"
                    data-testid="script-deploy-entries"
                    className="mt-1 w-full min-h-11 rounded-lg border border-white/10 light:border-slate-300 bg-black/30 light:bg-white px-2.5 py-1.5 font-mono text-base text-[#f7f8fa] light:text-slate-900 outline-none focus-visible:ring-2 focus-visible:ring-[#49EACB] sm:text-[13px]"
                    value={entryNames}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="spend"
                    onChange={(event) => setEntryNames(event.target.value)}
                  />
                </label>
              ) : null}
              <ScriptDeployRecord record={scriptDeploy} />
            </div>
          ) : null}


          {result.abi && (
            <div>
              <button
                onClick={() => setShowAbi((v) => !v)}
                className="cx-tap40 inline-flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-wider text-[#f7f8fa] light:text-slate-600 hover:text-kaspa-green light:hover:text-teal-700 transition-colors"
              >
                {showAbi ? <ChevronDown size={13} /> : <ChevronRight size={13} />} ABI
              </button>
              {showAbi && (
                <pre className="mt-2 rounded-xl border border-white/[0.09] light:border-slate-300 bg-transparent light:bg-slate-50 p-3 font-mono text-[12px] text-[#f7f8fa] light:text-slate-800 overflow-auto max-h-60 whitespace-pre-wrap break-words">
                  {JSON.stringify(result.abi, null, 2)}
                </pre>
              )}
            </div>
          )}

          {/* Tier B (Atlas phase 4): the panel DERIVED from this compile's own abi.
              Declared logic only, and it says so; unknown abi types render inert. */}
          {result.abi && <DeclaredLogicPanel silvercDoc={result.abi} />}

          {(result.language === 'silverscript' || result.language === 'continuation') && !isCovenantTemplate(code) && (
            <UnsignedLoopPanel
              compile={stale ? null : result}
              blockedReason={stale ? STALE_PLAN_REASON : ''}
              ruleId={stale ? '' : p0RuleIdForSource(code)}
            />
          )}

          {/* Honest enforcement note. The deploy action lives beside the editor,
              so this panel only states what the bytes are.
              It used to call the payload "the aa20...87 the payload begins with",
              which read the P2SH commitment onto bytes that never carry one: the
              compiler returns the bare aa20 marker followed by this script
              (backend/src/compiler.rs), so payload_hex holds no 32-byte hash and
              does not end in 87 - a visitor comparing the note to the value two
              rows above it caught the contradiction. The commitment is built at
              deploy time from the redeem script, so name the marker here and
              leave the commitment with the lock that enforces it. */}
          {/* The note above describes the DSL path and stays exactly true for
              it. It is not true of a SilverScript source, whose bytes really are
              a redeem script: there the payload carries a 32-byte commitment and
              a P2SH lock exists for it, so repeating "the marker and nothing
              more" there would be the same overclaim in reverse. Two paths, two
              honest sentences, chosen by what was actually compiled. */}
          <div className="rounded-xl border border-white/[0.07] light:border-slate-200 bg-transparent light:bg-slate-50 p-3">
            {result.language === 'continuation' ? (
              <p className="text-[12px] text-[#f7f8fa] light:text-slate-700 leading-relaxed" data-continuation-engine="accepted">
                These bytes come from the continuation compiler. The lock is
                {' '}<span className="font-mono text-kaspa-green light:text-teal-700">{result.address}</span>.
                This compile does not run the engine.
              </p>
            ) : result.language === 'script' && isCovenantTemplate(code) ? (
              <p className="text-[12px] text-[#f7f8fa] light:text-slate-700 leading-relaxed" data-covenant-template="1">
                This is a rule block, not a script of its own. Covex does not lock KAS to its bytecode hash, so no lock address shows here. When the program fits one script element, its state output script is listed under this result. It is not a kaspa address.
              </p>
            ) : result.language === 'script' ? (
              <p className="text-[12px] text-[#f7f8fa] light:text-slate-700 leading-relaxed">
                These bytes are the redeem script. Kaspa locks them as the P2SH commitment <span className="font-mono text-kaspa-green light:text-teal-700">aa20...87</span>.
                This page did not build a proof.
                {scriptEngine
                  ? (scriptAccepted
                    ? ' The engine accepted this satisfier.'
                    : scriptEngine.engine_accepted
                      ? ' The engine accepted this satisfier. The execution preflight is off, so this run stays unverified.'
                      : ' The engine did not accept this satisfier.')
                  : ' Run the satisfier above to ask the engine.'}
                {scriptExecutesZkPrecompile(result.script_hex)
                  ? ' These bytes include opcode 0xa6. Kaspa checks a proof only when the spend also carries the tag, the verifying key, the proof, and the public inputs.'
                  : ' Kaspa runs the opcodes in these bytes.'}
                {' '}An empty proof and a dummy proof are not a check.
              </p>
            ) : result.language === 'silverscript' && isCovenantTemplate(code) ? (
              <p className="text-[12px] text-[#f7f8fa] light:text-slate-700 leading-relaxed" data-covenant-template="1">
                This is a rule block, not a script of its own. Covex does not lock KAS to its bytecode hash, so no lock address shows here. When the program fits one script element, its state output script is listed under this result. It is not a kaspa address.
              </p>
            ) : result.language === 'silverscript' ? (
              <p className="text-[12px] text-[#f7f8fa] light:text-slate-700 leading-relaxed">
                This is <span className="text-white light:text-slate-900 font-semibold">your</span> SilverScript, compiled by
                silverc exactly as written. These bytes are a redeem script, and the lock above is
                the P2SH commitment <span className="font-mono text-kaspa-green light:text-teal-700">aa20...87</span> over them.
                The payload carries that commitment and then the script itself, so a reader can
                recover the covenant from the chain. What the script enforces is what you wrote.
                Fund it with Deploy on Kaspa. Your wallet signs, and the script enforces what you wrote.
              </p>
            ) : (
              <p className="text-[12px] text-[#f7f8fa] light:text-slate-700 leading-relaxed">
                This is the <span className="text-white light:text-slate-900 font-semibold">declared</span> logic, compiled to a
                metadata payload: the payload is the marker <span className="font-mono text-kaspa-green light:text-teal-700">aa20</span> followed
                by this script, and nothing more. The lock is built at deploy time, where a redeem script is hashed
                into the P2SH commitment <span className="font-mono text-kaspa-green light:text-teal-700">aa20...87</span> that Kaspa consensus
                enforces. To lock real KAS, use the Deploy on Kaspa panel on this page, which builds that
                redeem script from the release condition you pick there.
              </p>
            )}
          </div>

          </details>

          {/* THE PATH FORWARD, stated at the moment of success. A compiled covenant
              left the builder at a dead end: the next two steps existed but nothing
              here named them, and the owner walked exactly into that gap. Deploy is
              a panel beside this editor, not a route, so the pointer is words plus
              an anchor rather than a navigation. After the deploy succeeds the
              Studio opens on its own (BuildDeploy owns that redirect).

              THIS CARD NAMES TWO STEPS AND MUST NEVER IMPLY THEY ARE ONE.
              BuildDeploy receives the compile and the source. It posts the redeem
              script above only when This compiled SilverScript is the selected
              release condition. The page opens on Your key only, and that lock is
              what Deploy funds until the person chooses the compiled bytes. */}
          <div className="rounded-xl border border-white/[0.07] light:border-slate-200 bg-transparent light:bg-slate-50 p-3">
            <p className="text-[12px] text-[#f7f8fa] light:text-slate-800 leading-relaxed">
              <span className="font-bold text-kaspa-green light:text-teal-700">Next:</span>{' '}
              {result.language === 'continuation' ? (
                <>
                  keep this script. Each spend of it is checked by the script itself.
                </>
              ) : result.language === 'script' && isCovenantTemplate(code) ? (
                <>
                  This is a rule block with no lock address of its own. Write it as a SilverScript contract to fund it.
                </>
              ) : result.language === 'script' ? (
                <>
                  Keep the redeem script. Kaspa locks the P2SH commitment over these bytes.
                  This page does not build a proof.
                </>
              ) : result.language === 'silverscript' ? (
                <>
                  Check the details, then deploy it on Kaspa. Your wallet signs. Then build its interface in Studio.
                </>
              ) : (
                <>
                  pick a release condition in <span className="font-semibold text-white light:text-slate-900">Deploy on Kaspa</span>.
                  Deploy funds the release condition you select there.
                </>
              )}
            </p>
          </div>
        </div>
        )}
    </div>
  );
}

