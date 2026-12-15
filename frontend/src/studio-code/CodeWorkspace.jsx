/**
 * CodeWorkspace
 *
 * The Studio Code tab, shipped as a self-contained mount so StudioCanvas and
 * CovenantStudio can stay owned by the other worker. This file does not sign,
 * spend, or submit. The preview iframe is always sandbox="allow-scripts" and
 * never allow-same-origin. External package imports are not loaded (the site
 * CSP does not allow a package CDN, and the preview has no network).
 *
 * Mount API (plug this into the Studio Code tab):
 *
 *   <CodeWorkspace
 *     locks={locks}
 *     entriesFor={fn}
 *     readLock={fn}
 *     onWalletRequest={fn}
 *     value={code}
 *     onChange={fn}
 *   />
 *
 * locks
 *   Array of covenants attached to the page. There is no cap. Each item must
 *   have an `id`. It may also include name, address, scriptHash, and any other
 *   fields the parent already holds. The list is what covex.locks() returns.
 *
 * entriesFor(lockId)
 *   Returns the entries for that lock, from the ABI or compile output the
 *   parent already has. Sync or Promise. Each entry is
 *   { name, args: [{ name, type }], opcodes?: string[] }.
 *
 * readLock(lockId)
 *   State and coin values via the parent's existing read path. Sync or
 *   Promise. The value is passed through to the iframe as JSON.
 *
 * onWalletRequest(request)
 *   Called with one item { lockId, entry, args } or an array of them when the
 *   page calls covex.request. The parent should route this to the existing
 *   Wallet request path. The visitor approves in Covex Wallet. The iframe
 *   cannot sign. This callback must not sign or send either.
 *
 * value
 *   The Code tab state: { files: { [path]: string }, entry: string }.
 *   Use parseCode() to read it from a layout file, serializeCode() to write
 *   it to the `code` field of covex.studio.layout.v1.
 *
 * onChange(next)
 *   Called when a file is edited, added, renamed, or deleted, and when the
 *   entry file changes. Persist this with serializeCode and the layout file
 *   helpers in studioCanvas (Copy page / Open layout file).
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { attachSdkHost } from './covexSdk.js';
import { previewIframeProps } from './codeSandbox.js';
import { CREATOR_FRAME_SRC, creatorDocumentKey, sendCreatorDocument } from '../lib/creatorFrame.js';
import {
  addFile,
  blankCode,
  compileProject,
  deleteFile,
  languageForPath,
  normalizePath,
  parseCode,
  renameFile,
  serializeCode,
  setFile,
} from './codeCompile.js';
import './code-workspace.css';

const CodeMirrorEditor = lazy(() => import('./CodeMirrorEditor.jsx'));

const VIEWPORTS = [
  { id: 'phone', label: 'Phone', width: 390, height: 844 },
  { id: 'tablet', label: 'Tablet', width: 768, height: 1024 },
  { id: 'desktop', label: 'Desktop', width: 1280, height: 800 },
];

function fileList(files) {
  return Object.keys(files).sort((a, b) => a.localeCompare(b));
}

export default function CodeWorkspace({
  locks = [],
  entriesFor,
  readLock,
  onWalletRequest,
  value,
  onChange,
}) {
  const code = useMemo(() => parseCode(value), [value]);
  const paths = useMemo(() => fileList(code.files), [code.files]);
  const pathKey = paths.join('|');
  const [active, setActive] = useState(() => code.entry || paths[0] || 'index.html');
  const [openTabs, setOpenTabs] = useState(() => [code.entry || paths[0] || 'index.html']);
  const [srcdoc, setSrcdoc] = useState('');
  const [problem, setProblem] = useState('');
  const [logs, setLogs] = useState([]);
  const [viewport, setViewport] = useState('desktop');
  const [draftPath, setDraftPath] = useState('');
  const [renaming, setRenaming] = useState('');
  const [renameTo, setRenameTo] = useState('');
  const [pendingDelete, setPendingDelete] = useState('');
  const frameRef = useRef(null);
  const locksRef = useRef(locks);
  locksRef.current = locks;
  const entriesRef = useRef(entriesFor);
  entriesRef.current = entriesFor;
  const readRef = useRef(readLock);
  readRef.current = readLock;
  const requestRef = useRef(onWalletRequest);
  requestRef.current = onWalletRequest;

  useEffect(() => {
    if (!paths.includes(active) && paths[0]) setActive(paths[0]);
  }, [active, pathKey, paths]);

  useEffect(() => {
    setOpenTabs((tabs) => {
      const next = tabs.filter((path) => paths.includes(path));
      if (paths.includes(active) && !next.includes(active)) next.push(active);
      const resolved = next.length ? next : paths.slice(0, 1);
      if (resolved.length === tabs.length && resolved.every((path, i) => path === tabs[i])) return tabs;
      return resolved;
    });
  }, [pathKey, active, paths]);

  const emit = (next) => {
    if (typeof onChange === 'function') onChange(serializeCode(next));
  };

  const openPath = (path) => {
    setActive(path);
    setOpenTabs((tabs) => (tabs.includes(path) ? tabs : [...tabs, path]));
  };

  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      const result = await compileProject(code);
      if (!live) return;
      if (!result.ok) {
        setProblem(result.error || 'The project did not compile.');
        return;
      }
      setProblem('');
      setLogs((rows) => (rows.length ? [...rows, { level: 'info', message: 'Preview reloaded.' }] : rows));
      setSrcdoc(result.srcdoc);
    }, 280);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [code]);

  useEffect(() => {
    const host = attachSdkHost({
      getWindow: () => frameRef.current?.contentWindow || null,
      locks: () => (Array.isArray(locksRef.current) ? locksRef.current : []),
      entriesFor: (lockId) => (typeof entriesRef.current === 'function' ? entriesRef.current(lockId) : []),
      readLock: (lockId) => (typeof readRef.current === 'function' ? readRef.current(lockId) : null),
      onWalletRequest: (request) => {
        if (typeof requestRef.current === 'function') return requestRef.current(request);
        return undefined;
      },
      onLog: (entry) => setLogs((rows) => [...rows.slice(-99), entry]),
      onError: (entry) => setLogs((rows) => [...rows.slice(-99), { ...entry, level: 'error' }]),
    });
    return () => host.destroy();
  }, []);

  const addNamedFile = () => {
    const path = normalizePath(draftPath);
    if (!path) return;
    if (code.files[path] != null) {
      openPath(path);
      setDraftPath('');
      return;
    }
    const next = addFile(code, path, languageForPath(path) === 'json' ? '{}\n' : '');
    emit(next);
    openPath(path);
    setDraftPath('');
  };

  const applyRename = () => {
    const next = renameFile(code, renaming, renameTo);
    emit(next);
    const dest = normalizePath(renameTo);
    if (dest) openPath(dest);
    setRenaming('');
    setRenameTo('');
  };

  const confirmDelete = () => {
    const next = deleteFile(code, pendingDelete);
    emit(next);
    setPendingDelete('');
  };

  const frameProps = previewIframeProps(srcdoc);
  const frameKey = creatorDocumentKey(srcdoc);
  const vp = VIEWPORTS.find((row) => row.id === viewport) || VIEWPORTS[2];

  return (
    <div className="cvx-code-workspace" data-code-workspace="1">
      <div className="cvx-code-workspace-grid">
        <aside className="cvx-code-tree" aria-label="Project files">
          <div className="cvx-code-tree-bar">
            <p className="cvx-code-label" style={{ padding: 0, margin: 0 }}>Files</p>
          </div>
          <ul>
            {paths.map((path) => (
              <li key={path}>
                <button
                  type="button"
                  className={`cvx-code-file${path === active ? ' is-active' : ''}`}
                  onClick={() => openPath(path)}
                >
                  {path}{path === code.entry ? ' (entry)' : ''}
                </button>
              </li>
            ))}
          </ul>
          <form
            style={{ display: 'grid', gap: 8, marginTop: 16 }}
            onSubmit={(event) => {
              event.preventDefault();
              addNamedFile();
            }}
          >
            <label className="cvx-code-label" htmlFor="cvx-code-new-file">Add file</label>
            <input
              id="cvx-code-new-file"
              className="cvx-code-input"
              value={draftPath}
              onChange={(event) => setDraftPath(event.target.value)}
              placeholder="path/name.tsx"
              spellCheck={false}
            />
            <button type="submit" className="cvx-code-btn">Add</button>
          </form>
          {active ? (
            <div style={{ display: 'grid', gap: 8, marginTop: 16 }}>
              {renaming === active ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    applyRename();
                  }}
                  style={{ display: 'grid', gap: 8 }}
                >
                  <input
                    className="cvx-code-input"
                    value={renameTo}
                    onChange={(event) => setRenameTo(event.target.value)}
                    aria-label="New file name"
                    spellCheck={false}
                  />
                  <button type="submit" className="cvx-code-btn">Save name</button>
                </form>
              ) : (
                <button
                  type="button"
                  className="cvx-code-btn"
                  onClick={() => {
                    setRenaming(active);
                    setRenameTo(active);
                  }}
                >
                  Rename
                </button>
              )}
              {pendingDelete === active ? (
                <button type="button" className="cvx-code-btn" onClick={confirmDelete}>
                  Confirm delete
                </button>
              ) : (
                <button
                  type="button"
                  className="cvx-code-btn"
                  onClick={() => setPendingDelete(active)}
                  disabled={paths.length <= 1}
                >
                  Delete
                </button>
              )}
            </div>
          ) : null}
        </aside>

        <section className="cvx-code-editor-pane" aria-label="Editor">
          <div className="cvx-code-tabs" role="tablist" aria-label="Open files">
            {openTabs.map((path) => (
              <button
                key={path}
                type="button"
                role="tab"
                aria-selected={path === active}
                className={`cvx-code-btn${path === active ? ' is-active' : ''}`}
                onClick={() => openPath(path)}
              >
                {path}
              </button>
            ))}
          </div>
          <Suspense fallback={<p className="cvx-code-problem">Loading the editor…</p>}>
            <CodeMirrorEditor
              path={active}
              value={code.files[active] ?? ''}
              onChange={(text) => emit(setFile(code, active, text))}
            />
          </Suspense>
          {problem ? <p className="cvx-code-problem" role="status">{problem}</p> : null}
        </section>

        <section className="cvx-code-preview-pane" aria-label="Preview">
          <div className="cvx-code-preview-bar">
            {VIEWPORTS.map((row) => (
              <button
                key={row.id}
                type="button"
                className="cvx-code-btn"
                aria-pressed={viewport === row.id}
                onClick={() => setViewport(row.id)}
              >
                {row.label}
              </button>
            ))}
          </div>
          <div className="cvx-code-preview-stage">
            <div
              className="cvx-code-frame-shell"
              style={{ width: '100%', maxWidth: vp.width, aspectRatio: `${vp.width} / ${vp.height}` }}
            >
              {/* The site policy blocks inline scripts in a srcdoc frame, so the
                  document runs in the creator frame runner: same opaque origin
                  (sandbox="allow-scripts" only), its own policy, no network. The
                  frame is recreated for each document. */}
              <iframe
                key={frameKey}
                ref={frameRef}
                src={CREATOR_FRAME_SRC}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                title={frameProps.title}
                onLoad={(event) => sendCreatorDocument(event.currentTarget, srcdoc)}
              />
            </div>
          </div>
        </section>

        <section className="cvx-code-console" aria-label="Preview console">
          {logs.length === 0 ? <p className="cvx-code-console-line">Console</p> : null}
          {logs.map((row, index) => (
            <p key={`${index}-${row.message}`} className={`cvx-code-console-line is-${row.level || 'log'}`}>
              {row.message}
            </p>
          ))}
        </section>
      </div>
    </div>
  );
}

export { blankCode, parseCode, serializeCode };
