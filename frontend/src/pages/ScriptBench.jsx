import { useEffect, useMemo, useRef, useState } from 'react';
import { middleTruncate } from '../lib/opcodeListing.js';
import { OPCODE_CATEGORIES } from '../lib/opcodeReference.js';
import { editProgram, findOpcodes, inspectProgram, instructionHex, literalHex } from '../lib/scriptBench.js';
import './scriptBench.css';

const PAGE = 24;
const brief = hex => middleTruncate(hex, 6);
const size = n => n + (n === 1 ? ' byte' : ' bytes');

// Keep each long list a single Tab stop. Only keyboard navigation moves
// focus, and scrolling is confined to the list even when the script changes.
function useRowFocus(index, count, select) {
  const list = useRef(null);
  const focus = useRef(false);
  useEffect(() => {
    const box = list.current;
    const active = box?.querySelector('[aria-pressed=true]');
    if (!active) return;
    if (active.offsetTop < box.scrollTop || active.offsetTop + active.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = active.offsetTop;
    }
    if (focus.current) { active.focus({ preventScroll: true }); focus.current = false; }
  }, [index, count]);
  const navigate = e => {
    const target = { ArrowUp:index - 1, ArrowDown:index + 1, Home:0, End:count - 1, PageUp:index - PAGE, PageDown:index + PAGE }[e.key];
    if (typeof target !== 'number') return;
    e.preventDefault();
    const next = Math.min(count - 1, Math.max(0, target));
    if (next === index) return;
    focus.current = true;
    select(next);
  };
  return { list, navigate };
}

function Encoding({ encode, label, insert, disabled, empty = false }) {
  let hex, error;
  if (!empty) {
    try { hex = encode(); } catch (e) { error = e.message; }
  }
  return <div className="sb-encoding">
    {error ? <small role="alert">{error}</small> : hex ? <samp>{brief(hex)} · {size(hex.length / 2)}</samp> : <span/>}
    <button type="button" className="ls-primary" disabled={disabled || !hex} onClick={() => insert(hex)}>{label}</button>
  </div>;
}

function Reference({ entry, insert, disabled }) {
  const { byte, name, usable, stack, text } = entry;
  const data = byte >= 1 && byte <= 0x4e;
  const fixed = data && byte <= 75;
  const [payload, setPayload] = useState('');
  return <div className="sb-note">
    <strong>{name}</strong> <samp>{stack}</samp>
    <p>{text}</p>
    {!usable ? <small className="ls-warn">Reference only · {entry.engine_executable ? 'Fails when executed.' : 'Unavailable in this engine.'}</small> : <>
      {data && <label>Push data hex
        <input value={payload} onChange={e => setPayload(e.target.value)} autoComplete="off" spellCheck={false}
          placeholder={fixed ? 'Exactly ' + size(byte) : 'Optional payload'} />
        <small>Preserves this exact prefix, even if a shorter encoding exists. Nonminimal pushes may fail validation.</small>
      </label>}
      <Encoding label={'Add ' + name} encode={() => instructionHex(byte, payload)} insert={insert} disabled={disabled} empty={fixed && !payload}/>
    </>}
  </div>;
}

function Library({ insert, disabled, current, match, onSearch }) {
  const [authorable, setAuthorable] = useState(false);
  const [group, setGroup] = useState('');
  const [selected, setSelected] = useState(null);
  const field = useRef(null);
  const query = match.query;
  const results = useMemo(() => findOpcodes(query, group, authorable), [query, group, authorable]);
  const entry = results.find(item => item.byte === selected) || results[0];
  const { list, navigate } = useRowFocus(results.indexOf(entry), results.length, i => setSelected(results[i].byte));
  const reset = () => { setGroup(''); setSelected(null); setAuthorable(false); onSearch(''); };
  useEffect(() => {
    if (match.focus) field.current?.focus();
  }, [match]);
  return <div className="sb-section">
    <div className="sb-title"><h4>Opcode library</h4><small>{results.length} of 256</small></div>
    <small>Stack effects read left to right with the top item on the right.</small>
    <div className="sb-fields">
      <label>Find opcode<input ref={field} type="search" value={query} placeholder="OpDup, 0x76, hash…"
        onChange={e => { setSelected(null); onSearch(e.target.value); }}/></label>
      <label>Opcode category<select value={group} onChange={e => { setSelected(null); setGroup(e.target.value); }}>
        <option value="">All categories</option>
        {OPCODE_CATEGORIES.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
      </select></label>
    </div>
    <label className="sb-check"><input type="checkbox" checked={authorable} onChange={e => setAuthorable(e.target.checked)}/>Authorable only</label>
    {!results.length ? <div className="ls-tools">No matching opcodes. <button type="button" onClick={reset}>Clear filters</button></div> : <>
      <div className="sb-scroll sb-library" key={query + ':' + group + ':' + authorable} role="group" aria-label="Opcode matches" ref={list} onKeyDown={navigate}>
        {results.map(r => <button type="button" key={r.byte} aria-pressed={entry === r} tabIndex={entry === r ? 0 : -1}
          onClick={() => setSelected(r.byte)} data-current={current === r.byte}>
          <samp>0x{r.hex}</samp><span>{r.name}{current === r.byte && <small>In selection</small>}</span>
          {r.usable ? <samp>{r.stack}</samp> : <small>Reference only</small>}
        </button>)}
      </div>
      <Reference key={entry.byte} entry={entry} insert={insert} disabled={disabled}/>
    </>}
  </div>;
}

function Instructions({ rows, row, select, edit, editable, lookup, onNotice }) {
  const index = row.index;
  const start = index - index % PAGE;
  const { list, navigate } = useRowFocus(index, rows.length, select);
  const copy = async () => {
    try { await navigator.clipboard.writeText(row.hex); onNotice('Instruction hex copied.'); }
    catch { onNotice('Clipboard unavailable. Select the instruction hex and copy it manually.'); }
  };
  return <>
    <small>Step · offset in bytes · instruction · hex</small>
    <div className="sb-scroll sb-list" role="group" aria-label="Instructions" onKeyDown={navigate} ref={list}>
      {rows.slice(start, start + PAGE).map(r => <button type="button" key={r.index} tabIndex={r === row ? 0 : -1}
        aria-pressed={r === row} onClick={() => select(r.index)}>
        <samp>#{r.index + 1}</samp><samp>+{r.offset}</samp>
        <span style={{ paddingInlineStart: Math.min(r.depth, 4) * 7 }}>{r.ref.name}{!r.ref.usable && <small>Reference only</small>}</span>
        <samp>{brief(r.hex)}</samp>
      </button>)}
    </div>
    {rows.length > PAGE && <div className="sb-title">
      <button type="button" disabled={!start} onClick={() => select(start - PAGE)}>Previous</button>
      <small>{start + 1}–{Math.min(rows.length, start + PAGE)} of {rows.length}</small>
      <button type="button" disabled={start + PAGE >= rows.length} onClick={() => select(start + PAGE)}>Next</button>
    </div>}
    <div className="sb-note">
      <small>#{index + 1} · byte offset {row.offset} · {size(row.length)}{row.kind === 'push' && ' · payload ' + size(row.size)}</small>
      <strong>{row.ref.name}</strong> <samp>{row.ref.stack}</samp>
      <p>{row.ref.text}</p>
      <details key={row.index}><summary>Instruction hex · {brief(row.hex)}</summary>
        <code>{row.hex}</code><button type="button" onClick={copy}>Copy instruction hex</button>
      </details>
      <div className="ls-tools">
        <button type="button" onClick={() => lookup(row.ref.hex)}>Find in library</button>
        {editable && <>
          <button type="button" onClick={() => edit('up')} disabled={!index}>Move up</button>
          <button type="button" onClick={() => edit('down')} disabled={index === rows.length - 1}>Move down</button>
          <button type="button" onClick={() => edit('duplicate')} disabled={!row.ref.usable}>Duplicate</button>
          <button type="button" onClick={() => edit('remove')}>Remove</button>
        </>}
      </div>
      {editable && rows.length === 1 && <small>Removing the last instruction restores the visual rules.</small>}
    </div>
  </>;
}

export default function ScriptBench({ raw, onChange, view, onNotice }) {
  const program = useMemo(() => inspectProgram(raw, view), [raw, view]);
  const { source, rows, hex, error } = program;
  const rules = source === 'rules';
  const editable = source === 'hex' && !error;
  const [selection, select] = useState(0);
  const [placement, setPlacement] = useState(null);
  // Undo, an external import or a manual edit must not reuse a destructive
  // replacement choice against bytes the user did not select.
  const position = placement?.source === raw && placement?.index === selection ? placement.value : 'append';
  const [kind, setKind] = useState('bytes');
  const [text, setText] = useState('');
  const [match, setMatch] = useState({ query: '', revision: 0 });
  const [failure, setFailure] = useState(null);
  const row = rows[Math.min(selection, rows.length - 1)];
  const apply = (value, index, message) => {
    select(index);
    setPlacement(null);
    setFailure(null);
    onChange(value);
    onNotice(message);
  };
  const edit = (action, fragment) => {
    try {
      const result = editProgram(rules ? '' : hex, row?.index ?? 0, action, fragment);
      apply(result.hex, result.index, result.hex ? 'Raw script updated. Check the lock and test the witness.' : 'Visual rules restored.');
    } catch (e) { setFailure({ source: raw, message: e.message }); onNotice(e.message); }
  };
  const insert = fragment => edit(rules ? 'append' : position, fragment);
  return <section className="script-bench" aria-label="Script instructions">
    <div className="sb-title"><h4>{rules ? 'Generated instructions' : 'Instructions'}</h4>
      {!error && <small>{rows.length} {rows.length === 1 ? 'step' : 'steps'} · {size(hex.length / 2)}</small>}</div>
    {error && <p role="alert">{error}</p>}
    {rules && !error && <>
      <p>Copy these bytes into a separate raw script to edit each instruction. Subsequent rule changes won’t update the copy.</p>
      {view.unbound?.length > 0 && <p className="ls-warn">Contains sample public keys. For simulation only.</p>}
      <button type="button" onClick={() => apply(hex, 0, view.unbound?.length ? 'Loaded sample public keys. Use this script for simulation only.' : 'Generated bytes loaded into the raw editor.')}>Load generated bytes</button>
    </>}
    {source === 'assembly' && !error && <>
      <p>Convert to edit instructions. This replaces assembly, comments and formatting with the assembled bytes.</p>
      <button type="button" onClick={() => apply(hex, 0, 'Assembly converted to hex.')}>Convert assembly to hex</button>
    </>}
    {row && <Instructions rows={rows} row={row} select={select} edit={edit} editable={editable} onNotice={onNotice}
      lookup={code => setMatch({ query: '0x' + code, focus: true, revision: match.revision + 1 })}/>}
    <div className="sb-section">
      {editable && <label>Insert position<select value={position} onChange={e => setPlacement({ source: raw, index: selection, value: e.target.value })}>
        <option value="append">End of script</option>
        <option value="before">Before #{row.index + 1}</option>
        <option value="after">After #{row.index + 1}</option>
        <option value="replace">Replace #{row.index + 1}</option>
      </select></label>}
      {rules && <p>Add a literal or opcode below to start a new raw script from scratch. Your visual rules are retained.</p>}
      <div className="sb-title"><h4>Literal</h4><div className="ls-tools">
        {['bytes', 'integer'].map(k => <button type="button" key={k} aria-pressed={kind === k}
          onClick={() => { if (k !== kind) { setText(''); setKind(k); } }}>{k === 'bytes' ? 'Bytes' : 'Integer'}</button>)}
      </div></div>
      <label>{kind === 'bytes' ? 'Hex bytes' : 'Signed decimal integer'}
        <input value={text} onChange={e => setText(e.target.value)} autoComplete="off" spellCheck={false} placeholder={kind === 'bytes' ? '00 ff' : '-128'}/>
      </label>
      <small>Uses the shortest script encoding. Never enter private keys or secret answers.</small>
      <Encoding label="Add literal" empty={!text} encode={() => literalHex(kind, text)} disabled={!editable && !rules} insert={insert}/>
    </div>
    {editable && position !== 'append' && <p role="status">{position === 'replace' ? 'The next addition replaces' : 'The next addition goes ' + position} instruction #{row.index + 1}.</p>}
    <Library key={match.revision} insert={insert} current={row?.byte} match={match} disabled={!editable && !rules}
      onSearch={query => setMatch({ query, revision: match.revision })}/>
    {failure?.source === raw && <p role="alert">{failure.message}</p>}
  </section>;
}
