import { matchOpcode, opcodeChoices } from '../lib/opcodeChoices.js';
import { useRef, useState } from 'react';
import { EXECUTABLE_OPCODES, OPCODE_FAMILIES, opcodeFamily } from '../lib/opcodeScript.js';
import { Star } from '../lib/routeIcons.js';

const known = new Map(EXECUTABLE_OPCODES.map(op => [op.hex, op]));
const key = 'covex.build.opcodes.v1';
function readChoices() {
  try { return opcodeChoices(JSON.parse(window.localStorage.getItem(key))); }
  catch { return opcodeChoices(); }
}

/** Only catalog byte IDs are saved. A favorite never inserts an instruction. */
export default function OpcodeCatalog({ onPick }) {
  const [query, setQuery] = useState('');
  const [view, setView] = useState('All');
  const [choices, setChoices] = useState(readChoices);
  const catalog = useRef(null);
  const q = query.trim().toLowerCase();
  const candidates = view === 'All' ? EXECUTABLE_OPCODES
    : (view === 'Favorites' ? choices.favorites : choices.recent).map(hex => known.get(hex));
  const rows = candidates.filter(row => matchOpcode(row, q));
  const save = changes => {
    const next = opcodeChoices({ ...choices, ...changes });
    setChoices(next);
    try { window.localStorage.setItem(key, JSON.stringify(next)); } catch { /* Tab-only in private mode. */ }
  };
  const board = members => (
    <div className="opcode-board">
      {members.map(row => {
        const favorite = choices.favorites.includes(row.hex);
        return (
          <div className="desk-opcode" key={row.hex}>
            <button type="button" data-script-opcode={row.name} title={`Append ${row.name} (0x${row.hex})`}
              onClick={() => {
                if (onPick?.(row) === false) return;
                save({ recent: [row.hex, ...choices.recent] });
              }}>
              <span>{row.name}</span><span className="desk-byte">0x{row.hex}</span>
            </button>
            <button type="button" aria-label={`Favorite ${row.name}`} aria-pressed={favorite}
              title={favorite ? 'Remove from favorites' : 'Add to favorites'}
              onClick={() => save({ favorites: favorite ? choices.favorites.filter(hex => hex !== row.hex)
                : [row.hex, ...choices.favorites] })}>
              <Star size={16} aria-hidden="true" fill={favorite ? 'currentColor' : 'none'} />
            </button>
          </div>
        );
      })}
    </div>
  );

  return (
    <aside ref={catalog} className="opcode-catalog" aria-label="Opcode library"
      data-opcode-catalog="1" data-opcode-count={EXECUTABLE_OPCODES.length}>
      <div className="opcode-catalog-head">
        <p className="opcode-catalog-lead">
          <span className="opcode-catalog-title">{EXECUTABLE_OPCODES.length} opcode encodings.</span>{' '}
          <span className="opcode-catalog-note">Five always fail when reached. 46 bytes Kaspa rejects are not listed.</span>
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
      {view === 'All' ? OPCODE_FAMILIES.map(family => {
        const members = rows.filter(row => opcodeFamily(row.byte) === family);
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
