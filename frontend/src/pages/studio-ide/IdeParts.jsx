import { useEffect, useMemo, useState } from 'react';
import { contractFrom } from './ideTx.js';
import { addToHtml } from './ideArt.js';
import { KIT_FILE, PARTS_JSON, PARTS_JS, kitSource } from './ideKit.js';
import { PART_KINDS, OPS, FORMATS, newPart, readParts, partsJson, partHtml, partsJs, partLabel } from './ideParts.js';

const TAG = '<script type="module" src="covex-parts.js"><\/script>';
const words = (s) => String(s || '').replace(/_/g, ' ');

function Field({ label, children, wide }) {
  return <label className={'ide-insp-f' + (wide ? ' ide-insp-wide' : '')}><span>{label}</span>{children}</label>;
}

export default function IdeParts({ facts, covenantId, files, onWrite, onInsert, openFile, activePath, setToast }) {
  const contract = useMemo(() => contractFrom(facts), [facts]);
  const raw = files[PARTS_JSON]?.text;
  const read = useMemo(() => readParts(raw), [raw]);
  const parts = read.parts;
  const [selId, setSelId] = useState('');
  const sel = parts.find((p) => p.id === selId) || parts[0] || null;
  const fields = contract?.fields || [];
  const entries = Object.values(contract?.entries || {});

  useEffect(() => {
    if (!contract || !read.ok || !parts.length) return undefined;
    const t = setTimeout(() => {
      const kit = kitSource({ contract, covenantId });
      if (files[KIT_FILE]?.text !== kit) onWrite(KIT_FILE, kit);
      const js = partsJs(parts);
      if (files[PARTS_JS]?.text !== js) onWrite(PARTS_JS, js);
      const html = files['index.html']?.text;
      if (html != null && !html.includes('covex-parts.js')) onWrite('index.html', addToHtml(html, TAG));
    }, 350);
    return () => clearTimeout(t);
  }, [raw, contract, covenantId]);

  if (!contract) return <p className="ide-fine" data-testid="ide-parts-empty">Parts read and spend your covenant, so they open once it compiles. Open Covenant to see why it does not compile yet.</p>;

  const save = (list) => onWrite(PARTS_JSON, partsJson(list));
  const add = (kind) => { const p = newPart(kind, contract, parts); save([...parts, p]); setSelId(p.id); };
  const patch = (o) => save(parts.map((p) => (p.id === sel.id ? { ...p, ...o } : p)));
  const remove = (id) => { save(parts.filter((p) => p.id !== id)); if (selId === id) setSelId(''); };
  const e = sel?.kind === 'action' ? contract.entries[sel.entry] : null;
  const html = sel ? partHtml(sel, contract) : '';
  const place = () => {
    if (/\.html$/i.test(activePath || '')) { onInsert(html); return; }
    onWrite('index.html', addToHtml(files['index.html']?.text || '', html.replace(/\n/g, '\n  ')));
    setToast('Added the part to index.html.');
  };

  return (
    <div className="ide-insp ide-parts" data-testid="ide-parts">
      <p className="ide-fine">Parts show your covenant's state on your page and spend through its entries with Covex Wallet. They live in {PARTS_JSON}: change them here or in code, both stay in step. {KIT_FILE} and {PARTS_JS} are written for you and are plain code you can read.</p>
      {!read.ok ? (
        <div className="ide-notice is-warn" role="alert"><p>{read.error}</p><button type="button" className="ide-btn ide-btn-sm" onClick={() => openFile(PARTS_JSON)}>Open {PARTS_JSON}</button></div>
      ) : null}
      <div className="ide-row" role="group" aria-label="Add a part">
        {PART_KINDS.map(([k, l, d]) => <button key={k} type="button" className="ide-btn ide-btn-sm" title={d} disabled={!read.ok || ((k === 'value' || k === 'when') && !fields.length) || (k === 'action' && !entries.length)} onClick={() => add(k)} data-testid={'ide-parts-add-' + k}>{l}</button>)}
      </div>
      {!parts.length ? <p className="ide-fine">No parts yet. Add one above, or start from blank code: import from {KIT_FILE} after it exists.</p> : (
        <ul className="ide-parts-list">
          {parts.map((p) => (
            <li key={p.id} className={p.id === sel?.id ? 'is-on' : ''}>
              <button type="button" className="ide-parts-pick" aria-pressed={p.id === sel?.id} onClick={() => setSelId(p.id)}><span>{partLabel(p, contract)}</span><code>{p.id}</code></button>
              <button type="button" className="ide-btn ide-btn-sm ide-parts-x" aria-label={'Remove ' + p.id} onClick={() => remove(p.id)}>×</button>
            </li>
          ))}
        </ul>
      )}
      {sel ? (
        <>
          <div className="ide-insp-grid">
            <Field label="Name in your HTML"><input className="ide-input" value={sel.id} onChange={(ev) => { const v = ev.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32); if (v && !parts.some((p) => p.id === v && p !== sel)) { patch({ id: v }); setSelId(v); } }} spellCheck="false" /></Field>
            {sel.kind === 'value' || sel.kind === 'when' ? <Field label="State field"><select className="ide-input" value={sel.field} onChange={(ev) => patch({ field: ev.target.value })}>{fields.map((f) => <option key={f.name} value={f.name}>{words(f.name)}</option>)}</select></Field> : null}
            {sel.kind === 'value' ? <Field label="Show as"><select className="ide-input" value={sel.format || 'auto'} onChange={(ev) => patch({ format: ev.target.value })}>{FORMATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field> : null}
            {sel.kind === 'when' ? <><Field label="Rule"><select className="ide-input" value={sel.op} onChange={(ev) => patch({ op: ev.target.value })}>{OPS.map((o) => <option key={o} value={o}>{o}</option>)}</select></Field><Field label="Value"><input className="ide-input" value={sel.value} onChange={(ev) => patch({ value: ev.target.value })} /></Field><Field label="Text inside" wide><input className="ide-input" value={sel.text || ''} onChange={(ev) => patch({ text: ev.target.value })} /></Field></> : null}
            {sel.kind === 'action' ? <>
              <Field label="Entry"><select className="ide-input" value={sel.entry} onChange={(ev) => patch({ entry: ev.target.value, args: {}, next: {} })}>{entries.map((x) => <option key={x.name} value={x.name}>{words(x.name)}</option>)}</select></Field>
              <Field label="Button text"><input className="ide-input" value={sel.label || ''} onChange={(ev) => patch({ label: ev.target.value })} /></Field>
              <label className="ide-insp-f ide-insp-check"><input type="checkbox" checked={sel.keep !== false} onChange={(ev) => patch({ keep: ev.target.checked })} /><span>Keeps the covenant going</span></label>
            </> : null}
          </div>
          {e ? (
            <>
              <h4 className="ide-insp-h">Arguments</h4>
              {!e.params.length ? <p className="ide-fine">This entry takes no arguments.</p> : null}
              <div className="ide-insp-grid">
                {e.params.map((q) => {
                  if (q.type.kind === 'sig') return <p key={q.name} className="ide-fine">{words(q.name)}: signed in Covex Wallet.</p>;
                  const a = sel.args?.[q.name] || { from: 'input', value: '' };
                  const setA = (o) => patch({ args: { ...sel.args, [q.name]: { ...a, ...o } } });
                  return (
                    <div key={q.name} className="ide-parts-arg">
                      <Field label={words(q.name) + ' (' + q.type.kind + ')'}><select className="ide-input" value={a.from} onChange={(ev) => setA({ from: ev.target.value, value: '' })}><option value="input">The visitor types it</option><option value="fixed">A fixed value</option>{fields.length ? <option value="state">A state field</option> : null}</select></Field>
                      {a.from === 'fixed' ? <Field label="Value"><input className="ide-input" value={a.value} onChange={(ev) => setA({ value: ev.target.value })} /></Field> : null}
                      {a.from === 'state' ? <Field label="Field"><select className="ide-input" value={a.value} onChange={(ev) => setA({ value: ev.target.value })}><option value="">Pick a field</option>{fields.map((f) => <option key={f.name} value={f.name}>{words(f.name)}</option>)}</select></Field> : null}
                    </div>
                  );
                })}
              </div>
              {sel.keep !== false && fields.length ? (
                <>
                  <h4 className="ide-insp-h">State after this spend</h4>
                  <div className="ide-insp-grid">
                    {fields.map((f) => {
                      const n = sel.next?.[f.name] || { mode: 'same', value: '' };
                      const setN = (o) => patch({ next: { ...sel.next, [f.name]: { ...n, ...o } } });
                      return (
                        <div key={f.name} className="ide-parts-arg">
                          <Field label={words(f.name)}><select className="ide-input" value={n.mode} onChange={(ev) => setN({ mode: ev.target.value, value: '' })}><option value="same">Unchanged</option><option value="fixed">A fixed value</option>{e.params.some((q) => q.type.kind !== 'sig') ? <option value="input">An argument</option> : null}{f.type.kind === 'int' ? <option value="add">Add to it</option> : null}</select></Field>
                          {n.mode === 'fixed' || n.mode === 'add' ? <Field label={n.mode === 'add' ? 'Add' : 'Value'}><input className="ide-input" value={n.value} onChange={(ev) => setN({ value: ev.target.value })} /></Field> : null}
                          {n.mode === 'input' ? <Field label="Argument"><select className="ide-input" value={n.value} onChange={(ev) => setN({ value: ev.target.value })}><option value="">Pick one</option>{e.params.filter((q) => q.type.kind !== 'sig').map((q) => <option key={q.name} value={q.name}>{words(q.name)}</option>)}</select></Field> : null}
                        </div>
                      );
                    })}
                  </div>
                  <p className="ide-fine">The covenant checks the new state on chain. If it does not allow this change, Covex Wallet shows the refusal before anything is sent.</p>
                </>
              ) : null}
            </>
          ) : null}
          <pre className="ide-style-code" data-testid="ide-parts-html">{html}</pre>
          <div className="ide-row">
            <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" onClick={place} data-testid="ide-parts-place">{/\.html$/i.test(activePath || '') ? 'Insert at cursor' : 'Add to index.html'}</button>
            <button type="button" className="ide-btn ide-btn-sm" onClick={() => openFile(PARTS_JSON)}>Open {PARTS_JSON}</button>
            {files[KIT_FILE] ? <button type="button" className="ide-btn ide-btn-sm" onClick={() => openFile(KIT_FILE)}>Open {KIT_FILE}</button> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
