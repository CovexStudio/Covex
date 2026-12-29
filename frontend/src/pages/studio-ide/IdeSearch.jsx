// IdeSearch.jsx (design stream). Find and replace across all of a site's files, with case, whole
// word, pattern and file filters. Click a result to jump to it in the editor.
import { useMemo, useState } from 'react';
import { canUndoBatch, replacementBatch, replacementFor, searchFiles } from './ideSearch.js';

function Hit({ text, start, end, replacement }) {
  const a = Math.max(0, start - 40);
  const original = text.slice(start, end);
  return (
    <span className="ide-hit-line">
      {a > 0 ? '…' : ''}{text.slice(a, start)}
      <mark className="ide-hit-mark">{replacement === undefined || replacement === original
        ? original : <><del>{original}</del>{replacement && <> → <ins>{replacement}</ins></>}</>}</mark>
      {text.slice(end, end + 80)}
    </span>
  );
}

export default function IdeSearch({ files, onJump, onReplace, setToast }) {
  const [q, setQ] = useState('');
  const [rep, setRep] = useState('');
  const [showRep, setShowRep] = useState(false);
  const [opts, setOpts] = useState({ caseSensitive: false, wholeWord: false, regex: false, include: '' });
  const [shut, setShut] = useState(() => new Set());
  const [lastBatch, setLastBatch] = useState([]);
  const found = useMemo(() => searchFiles(files, q, opts, 2000, 200), [files, q, opts]);
  const toggle = (k) => setOpts((o) => ({ ...o, [k]: !o[k] }));

  const replaceIn = (results) => {
    let batch;
    try { batch = replacementBatch(files, results, q, rep, opts); }
    catch (error) { setToast(error.message); return; }
    if (!batch.length) { setToast('No changes.'); return; }
    for (const { path, after } of batch) onReplace(path, after);
    setLastBatch(batch);
    setToast(`Updated ${batch.length} ${batch.length === 1 ? 'file' : 'files'}.`);
  };
  const undo = () => {
    if (!canUndoBatch(files, lastBatch)) return;
    for (const { path, before } of lastBatch) onReplace(path, before);
    setLastBatch([]);
    setToast('Restored the files from before this replacement.');
  };

  return (
    <div className="ide-pad ide-stack ide-search" data-testid="ide-search">
      <div className="ide-search-box">
        <input className="ide-input" aria-label="Find in files" placeholder="Find in files" value={q} autoFocus onChange={(e) => setQ(e.target.value)} />
        <div className="ide-search-flags" role="group" aria-label="Search options">
          <button type="button" className={`ide-flag${opts.caseSensitive ? ' is-on' : ''}`} aria-pressed={opts.caseSensitive} title="Match case" onClick={() => toggle('caseSensitive')}>Aa</button>
          <button type="button" className={`ide-flag${opts.wholeWord ? ' is-on' : ''}`} aria-pressed={opts.wholeWord} title="Whole word" onClick={() => toggle('wholeWord')}>W</button>
          <button type="button" className={`ide-flag${opts.regex ? ' is-on' : ''}`} aria-pressed={opts.regex} title="Pattern (regular expression)" onClick={() => toggle('regex')}>.*</button>
        </div>
      </div>
      <div className="ide-row">
        <button type="button" className="ide-btn ide-btn-sm ide-btn-quiet" aria-expanded={showRep} onClick={() => setShowRep((v) => !v)}>{showRep ? 'Hide replace' : 'Replace'}</button>
        <input className="ide-input ide-grow ide-input-sm" aria-label="Only in files" placeholder="Only in, for example *.css or assets/" value={opts.include} onChange={(e) => setOpts((o) => ({ ...o, include: e.target.value }))} />
      </div>
      {showRep ? (
        <div className="ide-row">
          <input className="ide-input ide-grow" aria-label="Replace with" placeholder={opts.regex ? 'Replace with, $1 for a group' : 'Replace with'} value={rep} onChange={(e) => setRep(e.target.value)} />
          <button type="button" className="ide-btn ide-btn-sm ide-btn-mint" disabled={!found.count} onClick={() => replaceIn(found.results)}>Replace all</button>
        </div>
      ) : null}
      {found.error ? <p className="ide-err" role="alert">{found.error}</p> : null}
      {canUndoBatch(files, lastBatch) && <button type="button" className="ide-btn ide-btn-sm" onClick={undo}>Undo replacement</button>}
      {q && !found.error ? <p className="ide-fine" role="status">{found.count ? `${found.count} ${found.count === 1 ? 'match' : 'matches'} in ${found.results.length} ${found.results.length === 1 ? 'file' : 'files'}` : 'No matches.'}</p> : <p className="ide-fine">Searches every code file of your project. {globalThis.navigator?.platform?.includes('Mac') ? 'Cmd' : 'Ctrl'}+Shift+F opens it.</p>}
      {opts.regex && <p className="ide-fine">Patterns match within each line. Empty matches are skipped.</p>}
      {showRep && found.capped &&
        <p className="ide-fine">The preview shows a sample. Replace all includes every match in the listed files.</p>}
      <div className="ide-hits">
        {found.results.map((r) => (
          <section key={r.path} className="ide-hit-file">
            <div className="ide-hit-head">
              <button type="button" className="ide-hit-path" aria-expanded={!shut.has(r.path)} onClick={() => setShut((s) => { const n = new Set(s); if (n.has(r.path)) n.delete(r.path); else n.add(r.path); return n; })}>
                <span className="ide-hit-name">{r.path}</span><span className="ide-hit-count">{r.count}</span>
              </button>
              {showRep ? <button type="button" className="ide-btn ide-btn-sm ide-btn-quiet" onClick={() => replaceIn([r])}>Replace in file</button> : null}
            </div>
            {!shut.has(r.path) && r.count > r.hits.length &&
              <p className="ide-fine">Showing {r.hits.length} of {r.count} matches.</p>}
            {!shut.has(r.path) ? r.hits.map((h, k) => {
              const ls = h.start - (h.col - 1);
              return (
                <button key={k} type="button" className="ide-hit" onClick={() => onJump(r.path, h.line, h.col, h.end - h.start)}>
                  <span className="ide-hit-ln">{h.line}</span>
                  <Hit text={h.text} start={h.start - ls} end={h.end - ls} replacement={showRep ? replacementFor(h.match, rep, opts) : undefined} />
                </button>
              );
            }) : null}
          </section>
        ))}
      </div>
    </div>
  );
}
