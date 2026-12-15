// The Studio Code tab. The developer writes HTML, CSS, a script (JavaScript, JSX,
// TypeScript or TSX) and Markdown. The preview runs in the creator frame: an
// opaque origin (sandbox="allow-scripts", never allow-same-origin) with its own
// policy and no network. The page reads the covex object, and asks for a wallet
// request through postMessage. Studio checks every message and shows the request.
// Covex Wallet is where the visitor approves. This tab does not sign or send KAS.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CREATOR_FRAME_SRC, creatorDocumentKey, sendCreatorDocument } from '../lib/creatorFrame.js';
import { SCRIPT_LANG_LABELS, buildCodeDocument, sdkLocks, transpileScript, validateSdkMessage } from '../lib/studioCode.js';
import { prepareWalletRequest } from '../lib/studioEntries.js';

const FILES = [
  { id: 'html', label: 'HTML' },
  { id: 'css', label: 'CSS' },
  { id: 'script', label: 'Script' },
  { id: 'markdown', label: 'Markdown' },
];

const tab = 'inline-flex min-h-11 items-center rounded-xl px-3 text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[#49eacb]';

export default function StudioCodeEditor({ code, onChange, model = [], lockRows = [] }) {
  const [file, setFile] = useState('html');
  const [doc, setDoc] = useState('');
  const [problem, setProblem] = useState('');
  const [logs, setLogs] = useState([]);
  const [request, setRequest] = useState(null);
  const frameRef = useRef(null);
  const modelRef = useRef(model);
  modelRef.current = model;
  const rowsRef = useRef(lockRows);
  rowsRef.current = lockRows;

  // Rebuild the document a moment after typing stops.
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      const out = await transpileScript(code.script, code.scriptLang);
      if (!live) return;
      if (!out.ok) {
        setProblem(out.error);
        return;
      }
      setProblem('');
      setLogs([]);
      setDoc(buildCodeDocument({ html: code.html, css: code.css, script: out.code, markdown: code.markdown }));
    }, 450);
    return () => { live = false; clearTimeout(timer); };
  }, [code.html, code.css, code.script, code.markdown, code.scriptLang]);

  const sendInit = useCallback(() => {
    const frame = frameRef.current;
    frame?.contentWindow?.postMessage({ type: 'COVEX_SDK_INIT', locks: sdkLocks(modelRef.current, rowsRef.current) }, '*');
  }, []);

  useEffect(() => { sendInit(); }, [model, sendInit]);

  useEffect(() => {
    const onMessage = (event) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      if (event.data?.type === 'COVEX_CREATOR_READY') { sendInit(); return; }
      const checked = validateSdkMessage(event.data, modelRef.current);
      if (!checked.ok) {
        if (checked.id) {
          frame.contentWindow.postMessage({ type: 'COVEX_SDK_WALLET_RESULT', id: checked.id, ok: false, reason: checked.reason }, '*');
          setRequest({ refused: checked.reason });
        }
        return;
      }
      if (checked.kind === 'hello') { sendInit(); return; }
      if (checked.kind === 'error' || checked.kind === 'log') {
        setLogs((rows) => [...rows.slice(-49), { kind: checked.kind, message: checked.message }]);
        return;
      }
      const prepared = prepareWalletRequest(checked.items, modelRef.current, rowsRef.current);
      setRequest({ prepared });
      frame.contentWindow.postMessage({ type: 'COVEX_SDK_WALLET_RESULT', id: checked.id, ok: true, items: prepared.items.length }, '*');
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [sendInit]);

  const value = code[file] ?? '';
  const setValue = (next) => onChange({ ...code, [file]: next });
  const onKeyDown = (event) => {
    if (event.key !== 'Tab' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.currentTarget.dataset.tabExit === '1') return;
    event.preventDefault();
    const el = event.currentTarget;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const next = `${value.slice(0, start)}  ${value.slice(end)}`;
    setValue(next);
    requestAnimationFrame(() => { el.selectionStart = start + 2; el.selectionEnd = start + 2; });
  };
  const frameKey = useMemo(() => creatorDocumentKey(doc), [doc]);

  return (
    <div className="studio-code grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto p-3 lg:grid-cols-2" data-studio-code>
      <section className="flex min-h-[420px] min-w-0 flex-col rounded-2xl border border-white/10 bg-[#0c0e14]" aria-label="Code files">
        <div className="flex flex-wrap items-center gap-2 border-b border-white/10 p-2" role="tablist" aria-label="Files">
          {FILES.map((row) => (
            <button
              key={row.id}
              type="button"
              role="tab"
              aria-selected={file === row.id}
              className={`${tab} ${file === row.id ? 'bg-[#49eacb] text-[#04120e]' : 'text-[#f7f8fa] hover:bg-white/5'}`}
              onClick={() => setFile(row.id)}
            >
              {row.label}{row.id === 'script' ? ` (${SCRIPT_LANG_LABELS[code.scriptLang] || 'JavaScript'})` : ''}
            </button>
          ))}
          {file === 'script' ? (
            <label className="ml-auto flex min-h-11 items-center gap-2 text-[13px] text-[#f7f8fa]">
              <span>Language</span>
              <select
                aria-label="Script language"
                className="min-h-11 rounded-xl border border-white/15 bg-[#07080c] px-2 text-[13px] text-white"
                value={code.scriptLang}
                onChange={(event) => onChange({ ...code, scriptLang: event.target.value })}
              >
                {Object.entries(SCRIPT_LANG_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
          ) : null}
        </div>
        <textarea
          aria-label={`${FILES.find((row) => row.id === file)?.label} file`}
          data-code-file={file}
          className="min-h-[360px] w-full flex-1 resize-none bg-transparent p-4 font-mono text-[13px] leading-6 text-[#f3f5f8] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#49eacb]"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={onKeyDown}
          onKeyUp={(event) => { event.currentTarget.dataset.tabExit = event.key === 'Escape' ? '1' : '0'; }}
        />
        <p className="border-t border-white/10 px-4 py-2 text-[12px] leading-5 text-[#f7f8fa]/70">
          Tab indents. Press Escape, then Tab, to leave the editor. Copy page and Open layout file keep these files with the page.
        </p>
      </section>

      <section className="flex min-w-0 flex-col gap-3" aria-label="Preview">
        <div className="overflow-hidden rounded-2xl border border-white/10 bg-[#05050a]">
          <div className="flex min-h-11 items-center justify-between gap-2 border-b border-white/10 px-4">
            <p className="text-[14px] font-semibold text-white">Preview</p>
            <p className="text-[12px] text-[#f7f8fa]/70">Sandboxed. No network. No wallet access.</p>
          </div>
          {doc ? (
            <iframe
              key={frameKey}
              ref={frameRef}
              title="Code preview"
              src={CREATOR_FRAME_SRC}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              data-code-preview
              onLoad={(event) => sendCreatorDocument(event.currentTarget, doc)}
              className="block h-[440px] w-full border-0 bg-[#05050a]"
            />
          ) : (
            <p className="p-4 text-[14px] text-[#f7f8fa]/80">The preview starts when there is code to run.</p>
          )}
        </div>
        {problem ? <p className="rounded-xl border border-amber-400/30 bg-amber-400/[0.06] p-3 text-[13px] text-amber-100" role="alert">{problem}</p> : null}
        {logs.length ? (
          <div className="rounded-2xl border border-white/10 bg-[#0c0e14] p-3" aria-label="Console">
            <p className="text-[12px] font-semibold text-white">Console</p>
            <ul className="mt-1 space-y-1 font-mono text-[12px]">
              {logs.map((row, i) => <li key={i} className={row.kind === 'error' ? 'text-amber-200' : 'text-[#c9d1dc]'}>{row.message}</li>)}
            </ul>
          </div>
        ) : null}
        <div className="rounded-2xl border border-white/10 bg-[#0c0e14] p-4" data-code-wallet-request aria-live="polite">
          <p className="text-[14px] font-semibold text-white">Wallet request from this page</p>
          {!request ? (
            <p className="mt-1 text-[12px] leading-5 text-[#f7f8fa]/70">When the page calls covex.requestWallet, the request shows here. The visitor approves it in your wallet.</p>
          ) : request.refused ? (
            <p className="mt-1 text-[13px] text-amber-100" role="status">Refused: {request.refused}</p>
          ) : (
            <>
              <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-xl bg-black/40 p-3 font-mono text-[12px] text-[#c9d1dc]">{JSON.stringify(request.prepared.items, null, 2)}</pre>
              {request.prepared.mass.over ? (
                <p className="mt-2 text-[12px] leading-5 text-amber-100" role="status">
                  Estimated mass {request.prepared.mass.mass.toLocaleString('en-US')} is over the Kaspa limit of {request.prepared.mass.limit.toLocaleString('en-US')}. Split the request into smaller ones. Your wallet checks the real mass.
                </p>
              ) : (
                <p className="mt-2 text-[12px] leading-5 text-[#f7f8fa]/70">Estimated mass {request.prepared.mass.mass.toLocaleString('en-US')} of {request.prepared.mass.limit.toLocaleString('en-US')}. Your wallet checks the real mass before approval.</p>
              )}
              <p className="mt-1 text-[12px] leading-5 text-[#f7f8fa]/70">Approve in your wallet. This page did not sign and did not send KAS.</p>
            </>
          )}
        </div>
        <details className="rounded-2xl border border-white/10 bg-[#0c0e14]">
          <summary className="flex min-h-11 cursor-pointer list-none items-center px-4 text-[14px] font-semibold text-[#f7f8fa] [&::-webkit-details-marker]:hidden">The covex object</summary>
          <dl className="grid gap-2 px-4 pb-4 text-[12px] leading-5 text-[#f7f8fa]/80">
            <div><dt className="font-mono text-white">covex.ready</dt><dd>A promise that resolves once Studio sends the locks.</dd></div>
            <div><dt className="font-mono text-white">covex.locks, covex.lock(i)</dt><dd>Every lock on this page, read only: name, address, script hash, opcodes, entries.</dd></div>
            <div><dt className="font-mono text-white">covex.entries(i), covex.entryArgs(i, name)</dt><dd>The entries a lock declares and their arguments.</dd></div>
            <div><dt className="font-mono text-white">covex.scriptHash(i), covex.address(i), covex.coinValue(i, field)</dt><dd>The values the node returned. An empty read stays empty.</dd></div>
            <div><dt className="font-mono text-white">covex.requestWallet({'{ items: [{ lock, entry, args }] }'})</dt><dd>Hands one combined request to Studio, across as many locks as you list. The visitor approves in your wallet. The page never signs.</dd></div>
            <div><dt className="font-mono text-white">covex.h, covex.Fragment, covex.render(node, target)</dt><dd>JSX and TSX compile to covex.h. render places the result in #app or the body.</dd></div>
            <div><dt className="font-mono text-white">covex.route(), covex.go(path), covex.onRoute(fn)</dt><dd>Routing inside the preview with the hash.</dd></div>
            <div><dt className="font-mono text-white">covex.state.get, set, subscribe</dt><dd>App state that lives while the page is open.</dd></div>
            <div><dt className="font-mono text-white">covex.log(...)</dt><dd>Writes a line to the console under the preview.</dd></div>
          </dl>
        </details>
      </section>
    </div>
  );
}
