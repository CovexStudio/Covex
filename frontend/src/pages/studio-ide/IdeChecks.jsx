// IdeChecks.jsx (design stream). The Checks panel: links, accessibility, contrast, phone fit,
// multi-width layout overlap and cut-off text checks, performance and a size budget.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { runChecks, budget, bytesText, CHECK_AREAS, LAYOUT_CHECK_WIDTHS, encodeFilesForLayout, formatLayoutFindings } from './ideChecks.js';
import { runOverlapCheck } from '../../lib/platform/overlapCheck.js';

export function useChecks(files, limits) {
  return useMemo(() => runChecks(files, limits), [files, limits]);
}

export default function IdeChecks({ files, results, limits, onJump }) {
  const [area, setArea] = useState('All');
  const [layoutResults, setLayoutResults] = useState([]);
  const [layoutState, setLayoutState] = useState('idle');
  const runId = useRef(0);

  const runLayout = useCallback(async () => {
    if (typeof document === 'undefined' || !files?.['index.html']) {
      setLayoutResults([]);
      setLayoutState('done');
      return;
    }
    const id = ++runId.current;
    setLayoutState('running');
    try {
      const encoded = encodeFilesForLayout(files);
      const out = await runOverlapCheck({
        files: encoded,
        entry: 'index.html',
        widths: LAYOUT_CHECK_WIDTHS.map((w) => w.width),
      });
      if (runId.current !== id) return;
      setLayoutResults(formatLayoutFindings(out));
      setLayoutState('done');
    } catch {
      if (runId.current !== id) return;
      setLayoutState('error');
    }
  }, [files]);

  useEffect(() => {
    const timer = setTimeout(() => { void runLayout(); }, 350);
    return () => {
      clearTimeout(timer);
      runId.current += 1;
    };
  }, [runLayout]);

  const allResults = useMemo(() => [...results, ...layoutResults], [results, layoutResults]);
  const b = useMemo(() => budget(files), [files]);
  const counts = Object.fromEntries(CHECK_AREAS.map((a) => [a, allResults.filter((r) => r.area === a).length]));
  const shown = area === 'All' ? allResults : allResults.filter((r) => r.area === area);
  const order = { error: 0, warn: 1, info: 2 };
  const sorted = [...shown].sort((x, y) => order[x.level] - order[y.level]);
  const cap = limits?.total || 0;
  return (
    <div className="ide-checks-panel" data-testid="ide-checks">
      <div className="ide-checks-side">
        <div className="ide-budget" aria-label="Size budget">
          <div className="ide-budget-head"><span>Page size</span><strong>{bytesText(b.total)}{cap ? <span className="ide-fine"> of {bytesText(cap)}</span> : null}</strong></div>
          {cap ? <div className="ide-meter" role="meter" aria-valuemin={0} aria-valuemax={cap} aria-valuenow={b.total} aria-label="Share of the size limit used"><span style={{ width: Math.min(100, (b.total / cap) * 100) + '%' }} className={b.total > cap * 0.8 ? 'is-high' : ''} /></div> : null}
          <div className="ide-budget-kinds">{b.kinds.map((k) => <div key={k.kind}><span>{k.kind}</span><span>{bytesText(k.bytes)}</span></div>)}</div>
          {b.largest.length ? <><p className="ide-budget-sub">Largest files</p><div className="ide-budget-kinds">{b.largest.map((x) => <button type="button" key={x.path} className="ide-budget-file" onClick={() => onJump(x.path, 1, 1)}><span>{x.path}</span><span>{bytesText(x.bytes)}</span></button>)}</div></> : null}
        </div>
      </div>
      <div className="ide-checks-main">
        <div className="ide-checks-head">
          <div className="ide-seg-wrap">
            <div className="ide-seg ide-seg-scroll" role="tablist" aria-label="Check areas">
              {['All', ...CHECK_AREAS].map((a) => (
                <button key={a} type="button" role="tab" aria-selected={area === a} className={'ide-seg-btn' + (area === a ? ' is-on' : '')} onClick={() => setArea(a)}>
                  {a}<span className="ide-seg-count">{a === 'All' ? allResults.length : counts[a]}</span>
                </button>
              ))}
            </div>
          </div>
          <button type="button" className="ide-btn ide-btn-sm ide-btn-quiet" data-testid="ide-recheck-layout" disabled={layoutState === 'running'} onClick={() => void runLayout()}>
            {layoutState === 'running' ? 'Checking layout' : 'Check layout'}
          </button>
        </div>
        <div className="ide-check-list" role="list">
          {sorted.length ? sorted.map((r, i) => (
            <button key={i} type="button" role="listitem" className={'ide-check-row is-' + r.level} onClick={() => r.file && files[r.file] && onJump(r.file, r.line || 1, 1)}>
              <span className="ide-check-level">{r.level === 'error' ? 'Fix' : r.level === 'warn' ? 'Check' : 'Tip'}</span>
              <span className="ide-check-area">{r.area}</span>
              <span className="ide-check-text">{r.text}</span>
              <span className="ide-check-where">{r.file ? r.file + (r.line ? ':' + r.line : '') : ''}</span>
            </button>
          )) : <p className="ide-fine ide-pad">{layoutState === 'running' ? 'Checking phone, tablet and desktop layouts.' : area === 'Layout' ? 'No overlapping elements or cut-off text found at phone (390 px), tablet (768 px) or desktop (1280 px) widths.' : area === 'All' ? 'Every check passes at phone, tablet and desktop widths.' : 'No ' + area.toLowerCase() + ' findings.'}</p>}
        </div>
      </div>
    </div>
  );
}
