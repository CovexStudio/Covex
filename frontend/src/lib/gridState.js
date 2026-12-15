// Grid state: read a bytes field of covenant state as rows x columns of cells, so Studio can
// draw any board shaped state without a pre-made page (docs-drafts/CHESS_DESIGN.md, 6.2).
// The builder sets the shape, the cell width, where row 0 sits, and a symbol per value.
// Nothing here knows a game. Nothing here signs, fetches or sends KAS.

const HEX = /^(?:[0-9a-f]{2})*$/;

/** Grid settings as stored in a Studio block. Returns { ok, spec | reason }. */
export function gridSpec(raw = {}) {
  const rows = Number(raw.rows);
  const cols = Number(raw.cols);
  const cellBytes = raw.cellBytes == null ? 1 : Number(raw.cellBytes);
  if (!Number.isInteger(rows) || rows < 1 || rows > 64) return { ok: false, reason: 'Rows must be a whole number from 1 to 64.' };
  if (!Number.isInteger(cols) || cols < 1 || cols > 64) return { ok: false, reason: 'Columns must be a whole number from 1 to 64.' };
  if (![1, 2, 4].includes(cellBytes)) return { ok: false, reason: 'A cell is 1, 2 or 4 bytes.' };
  const origin = raw.origin === 'top' ? 'top' : 'bottom';
  const colNames = String(raw.colNames || '').trim();
  return {
    ok: true,
    spec: {
      rows,
      cols,
      cellBytes,
      // 'bottom': cell index 0 is the bottom left cell when drawn (row 0 printed last).
      origin,
      // Optional column letters, one character per column, for cell names like e2.
      colNames: colNames.length === cols ? colNames : '',
      symbols: raw.symbols && typeof raw.symbols === 'object' ? { ...raw.symbols } : {},
      emptyValue: raw.emptyValue == null ? 0 : Number(raw.emptyValue),
    },
  };
}

function readCell(hex, at, cellBytes) {
  let v = 0;
  for (let k = cellBytes - 1; k >= 0; k -= 1) v = v * 256 + Number.parseInt(hex.slice((at + k) * 2, (at + k) * 2 + 2), 16);
  return v; // little endian, like the pinned compiler's ints
}

/** The readable name of a cell: column letter plus row number when colNames is set, else r,c. */
export function cellName(spec, row, col) {
  if (spec.colNames) return `${spec.colNames[col]}${row + 1}`;
  return `${row + 1},${col + 1}`;
}

/**
 * Bytes to cells. Cell i is at row floor(i / cols), column i % cols, counted from the origin.
 * Returns { ok, cells, drawRows } where drawRows is the order to print rows top to bottom.
 */
export function gridFromHex(stateFieldHex, rawSpec) {
  const checked = gridSpec(rawSpec);
  if (!checked.ok) return { ok: false, reason: checked.reason, cells: [], drawRows: [] };
  const spec = checked.spec;
  const hex = String(stateFieldHex || '').trim().toLowerCase();
  if (!HEX.test(hex)) return { ok: false, reason: 'The field is not hex.', cells: [], drawRows: [] };
  const need = spec.rows * spec.cols * spec.cellBytes;
  if (hex.length / 2 !== need) {
    return { ok: false, reason: `The field is ${hex.length / 2} bytes; ${spec.rows} x ${spec.cols} cells of ${spec.cellBytes} need ${need}.`, cells: [], drawRows: [] };
  }
  const cells = [];
  for (let i = 0; i < spec.rows * spec.cols; i += 1) {
    const row = Math.floor(i / spec.cols);
    const col = i % spec.cols;
    const value = readCell(hex, i * spec.cellBytes, spec.cellBytes);
    cells.push({
      index: i,
      row,
      col,
      value,
      empty: value === spec.emptyValue,
      name: cellName(spec, row, col),
      symbol: Object.prototype.hasOwnProperty.call(spec.symbols, String(value)) ? String(spec.symbols[String(value)]) : '',
    });
  }
  const order = Array.from({ length: spec.rows }, (_, r) => r);
  return { ok: true, spec, cells, drawRows: spec.origin === 'bottom' ? order.reverse() : order };
}

/** Cells whose value changed between two reads of the same grid. */
export function gridDiff(before, after) {
  const a = before?.cells || [];
  const b = after?.cells || [];
  if (a.length !== b.length) return [];
  const out = [];
  for (let i = 0; i < a.length; i += 1) if (a[i].value !== b[i].value) out.push({ ...b[i], was: a[i].value });
  return out;
}

/**
 * Picked cells to entry argument values, by rules the builder sets in Studio, for example
 * { from_x: 'pick0.col', from_y: 'pick0.row', to_x: 'pick1.col', to_y: 'pick1.row',
 *   selector: 'pick0.value:map' } with valueMap { "1": 0, "9": 0, ... }.
 * Returns { ok, args | reason }. Unknown rules are refused, never guessed.
 */
export function argsFromPicks(picks, rules = {}, valueMap = {}) {
  const args = {};
  for (const [name, rule] of Object.entries(rules || {})) {
    const m = /^pick(\d+)\.(row|col|index|value)(:map)?$/.exec(String(rule || ''));
    if (!m) return { ok: false, reason: `The rule for ${name} is not one Studio knows.` };
    const pick = picks?.[Number(m[1])];
    if (!pick) return { ok: false, reason: `Pick cell ${Number(m[1]) + 1} first.` };
    let v = pick[m[2]];
    if (m[3]) {
      if (!Object.prototype.hasOwnProperty.call(valueMap, String(v))) return { ok: false, reason: `No value is set for ${name} when the cell holds ${v}.` };
      v = valueMap[String(v)];
    }
    args[name] = v;
  }
  return { ok: true, args };
}
