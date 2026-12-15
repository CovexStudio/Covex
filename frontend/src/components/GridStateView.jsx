// Draws a grid read from covenant state (lib/gridState.js). Studio groundwork, not mounted on
// any route yet. Every cell is a button so a visitor can pick cells for an entry's arguments.
// Dark only, no grey boxes behind text, square cells that fit 390 and 1440 wide screens.
// Nothing here signs or sends KAS; picks go to the parent through onPick.

export default function GridStateView({
  grid,
  label = 'Covenant state',
  picks = [],
  onPick,
  disabled = false,
  darkCell = '#0f2a26',
  lightCell = '#163b35',
}) {
  if (!grid || !grid.ok) {
    return (
      <p className="min-w-0 break-words text-[14px] text-[#f7f8fa]" data-grid-state="unread">
        {grid?.reason || 'This state does not read as a grid yet.'}
      </p>
    );
  }
  const { spec, cells, drawRows } = grid;
  const picked = new Map(picks.map((p, i) => [p.index, i + 1]));
  const byRow = new Map();
  for (const c of cells) {
    if (!byRow.has(c.row)) byRow.set(c.row, []);
    byRow.get(c.row).push(c);
  }
  return (
    <div className="w-full min-w-0 max-w-[560px]" data-grid-state="ok">
      <div
        role="grid"
        aria-label={label}
        className="grid w-full overflow-hidden rounded-xl border border-white/10"
        style={{ gridTemplateColumns: `repeat(${spec.cols}, minmax(0, 1fr))` }}
      >
        {drawRows.map((r) => (byRow.get(r) || []).map((c) => {
          const order = picked.get(c.index);
          const shade = (c.row + c.col) % 2 === 0 ? darkCell : lightCell;
          const text = c.symbol || (c.empty ? '' : String(c.value));
          return (
            <button
              key={c.index}
              type="button"
              role="gridcell"
              data-cell={c.name}
              data-picked={order ? String(order) : undefined}
              aria-label={`Cell ${c.name}${c.empty ? ', empty' : `, ${text}`}${order ? `, pick ${order}` : ''}`}
              aria-pressed={order ? 'true' : 'false'}
              disabled={disabled}
              onClick={() => { if (!disabled && typeof onPick === 'function') onPick(c); }}
              className={`relative flex aspect-square min-w-0 items-center justify-center text-[clamp(14px,5vw,30px)] leading-none text-[#f7f8fa] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#49eacb] ${order ? 'ring-2 ring-inset ring-[#49eacb]' : ''}`}
              style={{ backgroundColor: shade }}
            >
              <span aria-hidden="true">{text}</span>
            </button>
          );
        }))}
      </div>
    </div>
  );
}
