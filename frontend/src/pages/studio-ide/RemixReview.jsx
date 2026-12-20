import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ctorArg, compileFacts } from '../../lib/platform/workbench.js';
import { updateRemix, remixArgs, remixOriginal } from '../../lib/platform/remixDraft.js';
import { parse, textOf } from './remixDiff.js';
import RemixChanges from './RemixChanges.jsx';
import { readDraft } from './ideApi.js';
import { compileForFunding } from './ideChain.js';
import './remixReview.css';

export default function RemixReview({ id, draft, onReady }) {
  // Review only text. Do not mount the editor, access a cloud workspace, or
  // create a preview frame until the user has reviewed this exact build.
  const [site] = useState(() => readDraft(id));
  const [original] = useState(() => remixOriginal(id));
  const [file, setFile] = useState('index.html');
  const [source, setSource] = useState(() => localStorage.getItem('covex:studio-sil:' + id) ?? draft?.source ?? '');
  const [values, setValues] = useState(() => {
    const initial = parse(draft?.source || '').params;
    return Object.fromEntries(initial.map((p, i) => {
      const arg = draft.constructor_args[i];
      return [p.name, arg ? textOf(arg) : ''];
    }));
  });
  const { contract, params } = useMemo(() => parse(source), [source]);
  const [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState('');
  function reset() { setReview(null); setChecked(false); setError(''); }

  async function compile() {
    reset(); setBusy(true);
    const fallback = globalThis.AbortSignal?.timeout ? null : new globalThis.AbortController();
    const timer = fallback ? setTimeout(() => fallback.abort(), 20000) : undefined;
    try {
      if (!contract || params.length > 128) throw new Error('Declare one SilverScript contract with up to 128 inputs.');
      const args = remixArgs(params.map(p => ctorArg(p, values[p.name] ?? '')));
      const result = await compileForFunding(source, args, 'silverscript', fallback?.signal ?? globalThis.AbortSignal.timeout(20000));
      const facts = compileFacts(result);
      if (facts.contract !== contract || !/^(?:[0-9a-f]{2})+$/.test(facts.scriptHex)) throw new Error('The compiler did not return this contract. Check the source.');
      setReview({ facts, result, args });
    } catch (e) {
      setError((e.name === 'TimeoutError' || e.name === 'AbortError') ? 'Compilation timed out. Check your connection and retry.' : String(e.message || e).slice(0, 500));
    } finally { clearTimeout(timer); setBusy(false); }
  }
  function enter() {
    if (!review || !checked || busy) return;
    try {
      updateRemix(id, draft, source, review.args, contract);
      const sameRules = original && original.source === source && JSON.stringify(original.args) === JSON.stringify(review.args);
      onReady({ ...review, source, sameRules });
    } catch (e) { setError(String(e.message || e)); }
  }
  return createPortal(
    <div className="ide-root remix-review" data-testid="studio-ide">
      <main>
        <Link to="/build">Back to Build</Link>
        {!draft || !site?.files?.['index.html'] ? <p role="alert">This browser no longer has the complete copy. Start a new remix from the original event.</p> : (
          <>
            <h1>Review your remix</h1>
            <p>This local copy has no funds. Deployment always funds a new coin, even for page-only edits. The original code may still name someone else’s keys or addresses. Replace them before continuing.</p>
            <div className="remix-columns">
              <section>
                <label htmlFor="remix-source">SilverScript rules</label>
                <textarea id="remix-source" disabled={busy} maxLength={200000} spellCheck={false} autoCapitalize="off" value={source} onChange={e => { reset(); setSource(e.target.value); }} />
                {params.map((param, i) => (
                  <label key={i}>{param.name} · {param.type}
                    <input spellCheck={false} autoComplete="off" disabled={busy} value={values[param.name] ?? ''}
                      onChange={e => { reset(); setValues({ ...values, [param.name]: e.target.value }); }} />
                  </label>
                ))}
              </section>
              <section>
                <label htmlFor="remix-file">Page source</label>
                <select id="remix-file" value={file} onChange={e => setFile(e.target.value)}>{Object.keys(site.files).map(p => <option key={p}>{p}</option>)}</select>
                <pre tabIndex={0} aria-label="File contents">{site.files[file]}</pre>
                <p>Inspect the files here. You can edit the design in Studio. Scripts stay off until you choose to sign in and run them.</p>
              </section>
            </div>
            <RemixChanges original={original} source={source} params={params} values={values} files={site.files} />
            <div className="remix-next">
              <p>Use public values only. Compile sends the rules and inputs to Covex. No signature or payment is requested.</p>
              <button type="button" className="ide-btn" disabled={busy} onClick={compile}>{busy ? 'Compiling…' : 'Compile rules'}</button>
              {error && <p role="alert">{error}</p>}
              {review && (
                <>
                  <p role="status">{contract} compiled to {review.facts.size} {review.facts.size === 1 ? 'byte' : 'bytes'}. Check the compiled script address.</p>
                  <code>{review.facts.address}</code>
                  <label className="remix-consent"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />
                    I reviewed the public keys, recipients, conditions and page source for my copy.
                  </label>
                  <button type="button" className="ide-btn ide-btn-mint" disabled={!checked} onClick={enter}>Save and review funding</button>
                </>
              )}
            </div>
          </>
        )}
      </main>
    </div>, document.body);
}
