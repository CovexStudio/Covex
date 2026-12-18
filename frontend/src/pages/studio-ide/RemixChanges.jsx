import { useMemo, useState } from 'react';
import { changedArgs, changedFiles, changedLines } from './remixDiff.js';

export default function RemixChanges({ original, source, params, values, files }) {
  const [limit, setLimit] = useState(60);
  const site = useMemo(() => original ? changedFiles(original.digests, files) : [], [files, original]);
  const lines = useMemo(() => original ? changedLines(original.source, source) : [], [source, original]);
  if (!original) return <p>Original comparison unavailable for this older copy. Check rules and files manually.</p>;
  const args = changedArgs(original, params, values);
  return (
    <section className="remix-changes" aria-labelledby="remix-changes-title">
      <h2 id="remix-changes-title">Changes from the original</h2>
      <p>Minus shows the original. Plus shows your copy.</p>
      <h3>Rules</h3>
      {!lines.length && !args.length ? <p>Source and inputs are unchanged. Page edits cannot change who can spend the funds.</p> : null}
      {lines.length > 0 && (
        <>
          <div className="remix-lines" tabIndex={0} role="region" aria-label="SilverScript source changes">
            {lines.slice(0, limit).map((line, i) => <code key={i} data-sign={line.sign}>{line.sign} {line.line}  {line.text}</code>)}
          </div>
          {limit < lines.length && <button className="ide-btn" type="button" onClick={() => setLimit(n => n + 60)}>Show more changed lines</button>}
        </>
      )}
      {args.map(row => (
        <div className="remix-arg-change" key={row.position}>
          <strong>Constructor input {row.position}</strong>
          {row.left !== null && <code data-sign="-">− {row.left}</code>}
          {row.right !== null && <code data-sign="+">+ {row.right}</code>}
        </div>
      ))}
      <h3>Page files</h3>
      {site.length ? site.map(item => <code key={item.path}>{item.action} · {item.path}</code>) : <p>No page files changed.</p>}
    </section>
  );
}
