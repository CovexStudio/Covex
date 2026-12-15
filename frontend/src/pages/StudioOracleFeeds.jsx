// StudioOracleFeeds.jsx. The Oracle feeds step of Deploy: an oracle is one more part of a project,
// added the way a contract or a coin is. Every field is the creator's own: the source, what is attested,
// the signer keys, how many must agree, how often it updates, and the paths into the source.
// Nothing here knows a provider, and nothing is filled in for you.
import { useState } from 'react';
import { blankFeed, blankSigner, feedProblem, readingSnippet, feedSummary, FEED_MAX_SIGNERS, BATCH_BLANK, WHAT_MAX } from '../lib/platform/oracleFeed.js';

function SnippetBox({ feed }) {
  const [copied, setCopied] = useState(false);
  const why = feedProblem(feed);
  if (why) return <p className="ps-fine" data-feed-snippet="waiting">The lines that read this feed show once the feed is complete: {why}</p>;
  const code = readingSnippet(feed);
  return (
    <details className="sp-feed-read" data-feed-snippet="ready">
      <summary>How your contract reads it</summary>
      <p className="ps-fine">Lines for your own contract: the signed message and one signature per signer come in with the spend, and each is checked against a key you fix when you compile. Put them into your entry in Build, then compile. {feed.signers.length > 1 ? `It requires ${feed.threshold} of ${feed.signers.length}.` : ''}</p>
      <pre className="sp-pre" tabIndex={0} aria-label={`Lines that read ${feed.name}`}>{code}</pre>
      <div className="sp-row sp-wrap-row">
        <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => { try { navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* no clipboard */ } }}>{copied ? 'Copied' : 'Copy the lines'}</button>
      </div>
      <p className="ps-fine">In your interface: <code>Covex.oracle.read(&apos;{feed.name}&apos;)</code> gives the items its signers signed and which ones enough of them agree on. <code>Covex.oracle.watch(&apos;{feed.name}&apos;, fn)</code> reads again on the cadence you set.</p>
    </details>
  );
}

export default function StudioOracleFeeds({ feeds, setFeeds }) {
  const total = feeds.reduce((n, f) => n + f.signers.length, 0);
  const set = (i, patch) => setFeeds((fs) => fs.map((f, k) => (k === i ? { ...f, ...patch } : f)));
  const setSigner = (i, j, patch) => setFeeds((fs) => fs.map((f, k) => (k === i ? { ...f, signers: f.signers.map((s, x) => (x === j ? { ...s, ...patch } : s)) } : f)));
  const setBatch = (i, patch) => setFeeds((fs) => fs.map((f, k) => (k === i ? { ...f, batch: { ...f.batch, ...patch } } : f)));
  const text = (i, key, label, ph, extra = {}) => (
    <label className="sp-field"><span>{label}</span>
      <input className="sp-input" value={feeds[i][key]} onChange={(e) => set(i, { [key]: e.target.value })} placeholder={ph} autoComplete="off" spellCheck={false} {...extra} />
    </label>
  );
  return (
    <>
      {feeds.map((f, i) => {
        const n = f.signers.length;
        return (
          <div className="sp-card sp-feed" key={i} data-feed={f.name || `new-${i + 1}`}>
            <div className="sp-row sp-wrap-row">
              <b className="ps-item-name">{f.name ? `Feed ${f.name}` : `Feed ${i + 1}`}</b>
              <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => setFeeds((fs) => fs.filter((_, k) => k !== i))}>Remove this feed</button>
            </div>
            <div className="sp-row sp-wrap-row">
              {text(i, 'name', 'Feed name', 'price', { maxLength: 24, 'aria-label': `Feed ${i + 1} name` })}
              {text(i, 'what', 'What is attested, in plain words', 'A price in cents, one line per round', { maxLength: WHAT_MAX, 'aria-label': `Feed ${i + 1} what is attested` })}
            </div>
            <div className="sp-row sp-wrap-row">
              {text(i, 'sourceUrl', 'Where it is published (public https address, optional)', 'https://', { 'aria-label': `Feed ${i + 1} source address` })}
              <label className="sp-field"><span>How often it updates, in seconds (optional)</span>
                <input className="sp-input" inputMode="numeric" value={f.every} onChange={(e) => set(i, { every: e.target.value.replace(/[^0-9]/g, '') })} placeholder="empty: no fixed schedule" aria-label={`Feed ${i + 1} update cadence in seconds`} />
              </label>
            </div>
            <div className="sp-row sp-wrap-row">
              {text(i, 'itemsPath', 'Path to the items', 'empty for the top level', { 'aria-label': `Feed ${i + 1} path to the list of items` })}
              {text(i, 'messagePath', 'Message path in an item', 'message', { 'aria-label': `Feed ${i + 1} message path in an item` })}
              {text(i, 'signaturePath', 'Signature path in an item', 'signature', { 'aria-label': `Feed ${i + 1} signature path in an item` })}
            </div>
            <div className="sp-row sp-wrap-row">
              <label className="sp-field"><span>Hash the signers sign</span>
                <select className="sp-input" value={f.hash} onChange={(e) => set(i, { hash: e.target.value })} aria-label={`Feed ${i + 1} hash it signs`}>
                  <option value="blake2b256">blake2b, 32 bytes</option>
                  <option value="sha256">sha256</option>
                </select>
              </label>
              {text(i, 'prefix', 'Message prefix (optional)', '', { 'aria-label': `Feed ${i + 1} message prefix` })}
              {text(i, 'separator', 'Field separator (optional)', 'one character', { maxLength: 1, 'aria-label': `Feed ${i + 1} field separator` })}
            </div>

            <div className="sp-field">
              <span>Signer keys ({n})</span>
              {f.signers.map((s, j) => (
                <div className="sp-attester" key={j}>
                  <input className="sp-input" value={s.key} onChange={(e) => setSigner(i, j, { key: e.target.value })} aria-label={`Feed ${i + 1} signer ${j + 1} key, 32 bytes hex`} placeholder="Key, 32 bytes hex" autoComplete="off" spellCheck={false} />
                  <details className="sp-feed-own">
                    <summary>This signer publishes somewhere else</summary>
                    <input className="sp-input" value={s.source} onChange={(e) => setSigner(i, j, { source: e.target.value })} aria-label={`Feed ${i + 1} signer ${j + 1} own source address`} placeholder="Own source address, https (optional)" autoComplete="off" spellCheck={false} />
                    <input className="sp-input" value={s.signaturePath} onChange={(e) => setSigner(i, j, { signaturePath: e.target.value })} aria-label={`Feed ${i + 1} signer ${j + 1} own signature path`} placeholder="Own signature path in an item (optional)" autoComplete="off" spellCheck={false} />
                  </details>
                  {n > 1 ? <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => setFeeds((fs) => fs.map((x, k) => (k === i ? { ...x, signers: x.signers.filter((_, y) => y !== j), threshold: Math.min(Number(x.threshold) || 1, x.signers.length - 1) } : x)))}>Remove this signer</button> : null}
                </div>
              ))}
              {total < FEED_MAX_SIGNERS ? <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => set(i, { signers: [...f.signers, blankSigner()] })}>Add a signer key</button> : <span className="ps-fine">A project holds at most {FEED_MAX_SIGNERS} signer keys in all.</span>}
            </div>

            {n > 1 ? (
              <label className="sp-field"><span>How many signers must agree</span>
                <input className="sp-input" type="number" min="1" max={n} value={f.threshold} onChange={(e) => set(i, { threshold: e.target.value === '' ? '' : Number(e.target.value) })} aria-label={`Feed ${i + 1} how many signers must agree`} />
                <span className="ps-fine">{feedProblem(f) ? '' : `${feedSummary(f)}.`}</span>
              </label>
            ) : null}

            <label className="sp-check sp-attester-wide"><input type="checkbox" checked={!!f.batchOn} onChange={(e) => set(i, { batchOn: e.target.checked, batch: f.batch || { ...BATCH_BLANK } })} /> <span>The signers also sign batches: the key signs one root, and each item carries a proof that its line is in that root.</span></label>
            {f.batchOn ? (
              <div className="sp-attester">
                {[['proof_field', 'Proof path in an item'], ['index_field', 'Leaf index path (optional)'], ['root_field', 'Root path'], ['root_signature_field', 'Root signature path'], ['leaf_tag', 'Leaf tag, hex'], ['node_tag', 'Node tag, hex']].map(([k, label]) => (
                  <input key={k} className="sp-input" value={f.batch[k] ?? ''} onChange={(e) => setBatch(i, { [k]: e.target.value })} aria-label={`Feed ${i + 1} ${label}`} placeholder={label} autoComplete="off" spellCheck={false} />
                ))}
                <select className="sp-input" value={f.batch.root_signed_as || 'raw'} onChange={(e) => setBatch(i, { root_signed_as: e.target.value })} aria-label={`Feed ${i + 1} how the root is signed`}>
                  <option value="raw">The key signs the root itself</option>
                  <option value="hash">The key signs the hash of the root</option>
                </select>
              </div>
            ) : null}

            {feedProblem(f) ? <p className="ps-fine" role="status" data-feed-problem>{feedProblem(f)}</p> : null}
            <SnippetBox feed={f} />
          </div>
        );
      })}
      <div className="sp-row">
        {total < FEED_MAX_SIGNERS
          ? <button type="button" className="cs-btn cs-btn-sm" data-add-feed onClick={() => setFeeds((fs) => [...fs, blankFeed()])}>{feeds.length ? 'Add another oracle feed' : 'Add an oracle feed'}</button>
          : <span className="ps-fine">A project holds at most {FEED_MAX_SIGNERS} signer keys in all.</span>}
      </div>
    </>
  );
}
