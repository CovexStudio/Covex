import { matchOpcode, opcodeChoices, opcodeLibrary } from '../lib/opcodeChoices.js';
import { lazy, Suspense, useRef, useState } from 'react';
import { EXECUTABLE_OPCODES, OPCODE_FAMILIES } from '../lib/opcodeScript.js';
import { Plus, Star } from '../lib/routeIcons.js';
import './opcodeExamples.css';

const known = new Map(opcodeLibrary.map(op => [op.hex, op]));
const families = [...OPCODE_FAMILIES, 'Inspection only'];

const OpcodeExamples = lazy(() => import('./OpcodeExamples.jsx').catch(() => ({
  default: () => <p role="alert">Examples could not load. Check your connection and reload the page.</p>,
})));

function OpcodeNotes({ row }) {
  const [expanded, setExpanded] = useState(false);
  const { build, studio, argent } = row.fixtures;
  const compilers = [build.length && 'SilverScript', studio.length && 'Studio', argent.length && 'Argent'].filter(Boolean);
  return (
    <div className="desk-opcode-notes">
      <strong>Byte {row.byte} · {row.gate} · {row.mode}</strong>
      <code>{row.stack}</code>
      <p>{row.text}</p>
      {row.constraints && <p>{row.constraints}</p>}
      {(!row.fragment || row.gate === 'Trap') && <p>{row.raw}</p>}
      {row.aliases.length > 0 && <p>Aliases · {row.aliases.join(', ')}</p>}
      {compilers.length > 0 && <p>Seen in fixtures · {compilers.join(', ')}</p>}
      <details className="op-lesson" onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary>Examples and limits</summary>
        {expanded && <Suspense fallback={<p role="status">Loading examples…</p>}>
          <OpcodeExamples row={row} />
        </Suspense>}
      </details>
    </div>
  );
}

const key = 'covex.build.opcodes.v1';
function readChoices() {
  try { return opcodeChoices(JSON.parse(window.localStorage.getItem(key))); }
  catch { return opcodeChoices(); }
}

/** Only catalog byte IDs are saved. A favorite never inserts an instruction. */
export default function OpcodeCatalog({ onPick }) {
  const [query, setQuery] = useState('');
  const [view, setView] = useState('All');
  const [detail, setDetail] = useState('');
  const [choices, setChoices] = useState(readChoices);
  const catalog = useRef(null);
  const q = query.trim().toLowerCase();
  const candidates = view === 'All' ? opcodeLibrary
    : (view === 'Favorites' ? choices.favorites : choices.recent).map(hex => known.get(hex));
  const rows = candidates.filter(row => String(row.byte) === q || matchOpcode(row, q));
  const save = changes => {
    const next = opcodeChoices({ ...choices, ...changes });
    setChoices(next);
    try { window.localStorage.setItem(key, JSON.stringify(next)); } catch { /* Tab-only in private mode. */ }
  };
  const board = members => (
    <div className="opcode-board">
      {members.map(row => {
        const favorite = choices.favorites.includes(row.hex);
        const open = detail === row.hex;
        return (
          <div key={row.hex} data-opcode-entry={row.hex}>
            <div className="desk-opcode">
              <button type="button" aria-expanded={open} aria-label={`Inspect ${row.name} (0x${row.hex})`}
                onClick={() => setDetail(open ? '' : row.hex)}>
                <span>{row.name}</span><span className="desk-byte">0x{row.hex}</span>
              </button>
              {row.fragment && <>
                {onPick && (
                <button type="button" className="desk-append" data-script-opcode={row.name}
                  aria-label={`Append ${row.name}`} title={`Append ${row.name} (0x${row.hex})`}
                  onClick={() => {
                    if (onPick?.(row.fragment) === false) return;
                    save({ recent: [row.hex, ...choices.recent] });
                  }}>
                  <Plus size={17} aria-hidden="true" />
                </button>)}
                <button type="button" aria-label={`Favorite ${row.name}`} aria-pressed={favorite}
                  title={favorite ? 'Remove from favorites' : 'Add to favorites'}
                  onClick={() => save({ favorites: favorite ? choices.favorites.filter(hex => hex !== row.hex)
                    : [row.hex, ...choices.favorites] })}>
                  <Star size={16} aria-hidden="true" fill={favorite ? 'currentColor' : 'none'} />
                </button>
              </>}
            </div>
            {open && <OpcodeNotes row={row} />}
          </div>
        );
      })}
    </div>
  );

  return (
    <aside ref={catalog} className="opcode-catalog" aria-label="Opcode library"
      data-opcode-catalog="1" data-opcode-count={EXECUTABLE_OPCODES.length} data-reference-count={opcodeLibrary.length}>
      <div className="opcode-catalog-head">
        <p className="opcode-catalog-lead">
          <span className="opcode-catalog-title">{opcodeLibrary.length} opcode bytes.</span>{' '}
          <span className="opcode-catalog-note">{EXECUTABLE_OPCODES.length} editable. Five always fail when reached. {opcodeLibrary.length - EXECUTABLE_OPCODES.length} for inspection only.</span>
        </p>
        <label>
          <span className="sr-only">Find an opcode by name, family or byte</span>
          <input type="search" value={query} placeholder="Find an opcode"
            onChange={event => { setQuery(event.target.value); catalog.current.scrollTop = 0; }}
            spellCheck={false} autoCapitalize="none" autoCorrect="off" />
        </label>
        <div className="desk-opcode-views" role="group" aria-label="Filter opcodes">
          {['All', 'Favorites', 'Recent'].map(name => (
            <button key={name} type="button" aria-pressed={view === name}
              onClick={() => { setView(name); catalog.current.scrollTop = 0; }}>{name}</button>
          ))}
        </div>
      </div>
      <p className="sr-only" role="status">{rows.length} {rows.length === 1 ? 'instruction' : 'instructions'}</p>
      {view === 'All' ? families.map(family => {
        const members = rows.filter(row => row.family === family);
        if (!members.length) return null;
        return (
          <details key={q ? `${family}:open` : family} className="opcode-family"
            data-opcode-family={family} {...(q ? { open: true } : {})}>
            <summary><span>{family}</span><span className="opcode-family-count">{members.length}</span></summary>
            {board(members)}
          </details>
        );
      }) : board(rows)}
      {!rows.length && (
        <p className="opcode-catalog-empty">
          {q ? 'No matching opcode in this list.' : view === 'Favorites'
            ? 'Use the star beside an opcode to save it here.' : 'Instructions you insert appear here.'}
        </p>
      )}
    </aside>
  );
}
