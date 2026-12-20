import { useMemo, useState } from 'react';
import { contractFrom } from './ideTx.js';
import { addToHtml } from './ideArt.js';
import { KIT_FILE, PARTS_JSON, PARTS_JS, kitSource } from './ideKit.js';
import { covenantOpcodeBoard, opcodePlacement, COMPILE_FIRST } from '../../lib/covenantOpcodes.js';
import { PART_KINDS, OPS, FORMATS, newPart, readParts, partsJson, partHtml, partsJs, partLabel } from './ideParts.js';

const TAG = '<script type="module" src="covex-parts.js"><\/script>';
const words = (s) => String(s || '').replace(/_/g, ' ');

function Field({ label, children, wide }) {
  return <label className={'ide-insp-f' + (wide ? ' ide-insp-wide' : '')}><span>{label}</span>{children}</label>;
}

export default function IdeParts({ facts, covenantId, files, onWrite, openFile, setToast }) {
  const contract = useMemo(() => contractFrom(facts), [facts]);
  const raw = files[PARTS_JSON]?.text;
  const read = useMemo(() => readParts(raw), [raw]);
  const parts = read.parts;
  const [selId, setSelId] = useState('');
  const sel = parts.find((p) => p.id === selId) || parts[0] || null;
  const fields = contract?.fields || [];
  const entries = Object.values(contract?.entries || {});

  // Loading an imported project or switching accounts must never rewrite it.
  const generated = useMemo(() => {
    if (!contract || !covenantId || !read.ok) return null;
    return { kit: kitSource({ contract, covenantId }), js: partsJs(read.parts) };
  }, [contract, covenantId, read]);

  const locks = useMemo(() => {
    const list = Array.isArray(facts?.locks) && facts.locks.length ? facts.locks : (contract ? [{ id: contract.name || 'lock', name: contract.name || 'Lock', scriptHex: contract.scriptHex || facts?.scriptHex || '', entries: contract.entries }] : []);
    return covenantOpcodeBoard(list).locks;
  }, [contract, facts]);
  const [lockId, setLockId] = useState('');
  const [pick, setPick] = useState({});
  const lock = locks.find((l) => l.id === lockId) || locks[0] || null;

  if (!contract || !locks.length) return <p className="ide-fine" data-testid="ide-parts-empty">Parts read and spend your covenant, so they open once it compiles. {COMPILE_FIRST} Open Covenant to see why it does not compile yet.</p>;

  const save = (list) => onWrite(PARTS_JSON, partsJson(list));
  const add = (kind) => { const p = newPart(kind, contract, parts); save([...parts, p]); setSelId(p.id); };
  const patch = (o) => save(parts.map((p) => (p.id === sel.id ? { ...p, ...o } : p)));
  const remove = (id) => { save(parts.filter((p) => p.id !== id)); if (selId === id) setSelId(''); };
  const e = sel?.kind === 'action' || (sel?.kind === 'opcode' && sel.entry) ? contract.entries[sel.entry] : null;
  const html = sel ? partHtml(sel, contract) : '';
  const install = (insert = false) => {
    if (!generated) return;
    const changes = [[KIT_FILE, generated.kit], [PARTS_JS, generated.js]]
      .filter(([name, text]) => files[name]?.text !== text);
    const replacing = changes.filter(([name]) => files[name]).map(([name]) => name);
    if (replacing.length && !window.confirm('Replace ' + replacing.join(' and ') + ' with generated code? Export any custom changes first.')) return;
    for (const [name, text] of changes) onWrite(name, text);
    const home = files['index.html']?.text || '';
    let page = home.includes('covex-parts.js') ? home : addToHtml(home, TAG);
    if (insert) page = addToHtml(page, html.replace(/\n/g, '\n  '));
    if (page !== home) onWrite('index.html', page);
    setToast(insert ? 'Part inserted. Preview the page before publishing.' : 'Updated the generated files.');
  };

  return (
    <div className="ide-insp ide-parts" data-testid="ide-parts">
      <p className="ide-fine">Configure parts here or in {PARTS_JSON}. Apply changes to update the generated code. A spending form requests approval in Covex Wallet.</p>
      {!covenantId ? <p className="ide-fine" role="status">Live parts require a verified covenant ID and a current output. You can still inspect the compiled opcodes.</p> : null}
      {(parts.length || files[PARTS_JS]) ? <button type="button" className="ide-btn ide-btn-sm" disabled={!generated} onClick={() => install()}>Apply changes</button> : null}
      {!read.ok ? (
        <div className="ide-notice is-warn" role="alert"><p>{read.error}</p><button type="button" className="ide-btn ide-btn-sm" onClick={() => openFile(PARTS_JSON)}>Open {PARTS_JSON}</button></div>
      ) : null}
      <div className="ide-row" role="group" aria-label="Add a part">
        {PART_KINDS.filter(([k]) => k !== 'opcode').map(([k, l, d]) => <button key={k} type="button" className="ide-btn ide-btn-sm" title={d} disabled={!generated || ((k === 'value' || k === 'when') && !fields.length) || (k === 'action' && !entries.length)} onClick={() => add(k)} data-testid={'ide-parts-add-' + k}>{l}</button>)}
      </div>
      <section className="ide-opcodes" aria-label="Opcodes in this covenant" data-testid="ide-opcodes">
        <h4 className="ide-insp-h">Opcodes in this covenant</h4>
        <p className="ide-fine">Only the opcodes in this covenant's compiled script are listed. A signature opcode that belongs to one spend becomes a button that opens Covex Wallet on that spend. A signature opcode used by several spends asks which spend the button runs, and your choice is saved with the page. Every other opcode is placed as a label that does not move the coin.</p>
        {locks.length > 1 ? <Field label="Lock"><select className="ide-input" value={lock?.id || ''} onChange={(ev) => setLockId(ev.target.value)} data-testid="ide-opcodes-lock">{locks.map((l, i) => <option key={l.id} value={l.id}>{'Lock ' + (i + 1) + ', ' + l.name}</option>)}</select></Field> : null}
        {!lock?.opcodes.length ? <p className="ide-fine" data-testid="ide-opcodes-empty">No opcodes could be read from this lock's compiled script. Compile it again under Covenant.</p> : (
          <ul className="ide-opcode-list">
            {lock.opcodes.map((op) => {
              const mode = opcodePlacement(op);
              const chosen = pick[op.name] || '';
              const place = (entry) => {
                const p = newPart('opcode', contract, parts);
                p.id = ('op-' + op.name.replace(/^Op/, '').toLowerCase()).replace(/[^a-z0-9-]/g, '').slice(0, 32);
                let id = p.id; let n = 2;
                while (parts.some((x) => x.id === id)) { id = p.id.slice(0, 29) + '-' + n; n += 1; }
                p.id = id; p.opcode = op.name; p.entry = entry || ''; p.label = op.name;
                if (entry) { p.keep = true; p.args = {}; p.next = {}; }
                save([...parts, p]); setSelId(p.id);
              };
              return (
                <li key={op.name} data-opcode-row={op.name} data-opcode-mode={mode}>
                  <code className="ide-opcode-name">{op.name}</code>
                  {mode === 'button' ? <button type="button" className="ide-btn ide-btn-sm" disabled={!generated} onClick={() => place(op.paths[0].name)}>{'Place button, spends ' + op.paths[0].label}</button> : null}
                  {mode === 'pick' ? <>
                    <select className="ide-input ide-opcode-pick" aria-label={'Which spend ' + op.name + ' runs'} value={chosen} onChange={(ev) => setPick({ ...pick, [op.name]: ev.target.value })}>
                      <option value="">Choose which spend this button runs</option>
                      {op.paths.map((x) => <option key={x.name} value={x.name}>{x.label}</option>)}
                    </select>
                    <button type="button" className="ide-btn ide-btn-sm" disabled={!generated || !chosen} onClick={() => place(chosen)}>Place button</button>
                  </> : null}
                  {mode === 'label' ? <button type="button" className="ide-btn ide-btn-sm" disabled={!generated} onClick={() => place('')}>Place label</button> : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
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
            {sel.kind === 'opcode' ? <>
              <Field label="Opcode"><input className="ide-input" value={sel.opcode || ''} readOnly /></Field>
              {(() => { const row = locks.flatMap((l) => l.opcodes).find((o) => o.name === sel.opcode); const paths = row?.paths || []; if (!row?.spend) return <p className="ide-fine ide-insp-wide">This opcode is on the script as a label. It does not move the coin.</p>; return <Field label="Spend this button runs"><select className="ide-input" value={sel.entry || ''} onChange={(ev) => patch({ entry: ev.target.value })} data-testid="ide-opcode-spend">{paths.length > 1 || !sel.entry ? <option value="">Choose which spend this button runs</option> : null}{paths.map((x) => <option key={x.name} value={x.name}>{x.label}</option>)}</select></Field>; })()}
              {sel.entry ? <Field label="Button text"><input className="ide-input" value={sel.label || ''} onChange={(ev) => patch({ label: ev.target.value })} /></Field> : null}
            </> : null}
            {sel.kind === 'action' ? <>
              <Field label="Entry"><select className="ide-input" value={sel.entry} onChange={(ev) => patch({ entry: ev.target.value, args: {}, next: {} })}>{entries.map((x) => <option key={x.name} value={x.name}>{words(x.name)}</option>)}</select></Field>
              <Field label="Button text"><input className="ide-input" value={sel.label || ''} onChange={(ev) => patch({ label: ev.target.value })} /></Field>
              <p className="ide-fine">Generated forms keep one covenant output and deduct a fee. For payments or final spends, provide explicit outputs in code.</p>
              {sel.keep === false && <button type="button" className="ide-btn" onClick={() => patch({ keep: true })}>Keep one covenant output</button>}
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
                  <p className="ide-fine">Review the next state and test the spend. The covenant can reject a proposed change.</p>
                </>
              ) : null}
            </>
          ) : null}
          <pre className="ide-style-code" data-testid="ide-parts-html">{html}</pre>
          <div className="ide-row">
            <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" disabled={!generated || sel.keep === false} onClick={() => install(true)} data-testid="ide-parts-place">Add to index.html</button>
            <button type="button" className="ide-btn ide-btn-sm" onClick={() => openFile(PARTS_JSON)}>Open {PARTS_JSON}</button>
            {files[KIT_FILE] ? <button type="button" className="ide-btn ide-btn-sm" onClick={() => openFile(KIT_FILE)}>Open {KIT_FILE}</button> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
