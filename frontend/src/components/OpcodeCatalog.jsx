import { useState } from 'react';
import { EXECUTABLE_OPCODES, OPCODE_FAMILIES, opcodeFamily } from '../lib/opcodeScript.js';

/**
 * Every opcode Kaspa will run, on the Opcodes tab.
 * Families stay closed until a search or an open, so the editor stays on screen.
 * Disabled, reserved, and illegal bytes are absent. A click writes one opcode.
 * This list does not call the compiler and does not fund an address.
 */
export default function OpcodeCatalog({ onPick }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const rows = q
    ? EXECUTABLE_OPCODES.filter((row) => row.name.toLowerCase().includes(q) || row.hex.includes(q))
    : EXECUTABLE_OPCODES;

  return (
    <aside
      className="opcode-catalog"
      aria-label="Opcodes Kaspa runs"
      data-opcode-catalog="1"
      data-opcode-count={EXECUTABLE_OPCODES.length}
    >
      <div className="opcode-catalog-head">
        <p className="opcode-catalog-lead">
          <span className="opcode-catalog-title">{EXECUTABLE_OPCODES.length} opcode encodings.</span>{' '}
          <span className="opcode-catalog-note">Five always fail when reached. 46 bytes Kaspa rejects are not listed.</span>
        </p>
        <label>
          <span className="sr-only">Find an opcode</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Find an opcode"
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
          />
        </label>
      </div>
      {OPCODE_FAMILIES.map((family) => {
        const members = rows.filter((row) => opcodeFamily(row.byte) === family);
        if (!members.length) return null;
        return (
          <details
            key={q ? `${family}:open` : family}
            className="opcode-family"
            data-opcode-family={family}
            {...(q ? { open: true } : {})}
          >
            <summary>
              <span>{family}</span>
              <span className="opcode-family-count">{members.length}</span>
            </summary>
            <div className="opcode-board">
              {members.map((row) => (
                <button
                  key={row.hex}
                  type="button"
                  data-script-opcode={row.name}
                  title={`${row.name} ${row.hex}`}
                  onClick={() => onPick?.(row)}
                >
                  {row.name}
                </button>
              ))}
            </div>
          </details>
        );
      })}
      {q && rows.length === 0 ? (
        <p className="opcode-catalog-empty">No opcode matches that.</p>
      ) : null}
    </aside>
  );
}
