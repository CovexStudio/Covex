import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, X } from '../lib/routeIcons.js';
import { useDialog } from '../lib/useDialog';
import { studioBlockGroups, studioKindCatalog, studioSpendCatalog } from '../lib/studioCatalog.js';
import { liveBoardAllowed } from '../lib/studioLiveBoards.js';
import { catalogBoardItems } from '../lib/studioLogic.js';
import StudioLogicStage from './StudioLogicStage.jsx';

/**
 * Every Studio capability in one drawer: website blocks, money buttons, lock
 * kinds, and every opcode that can sit on a button for this lock.
 */
export default function StudioCatalog({ onClose, onAddBlock, onUseLayout, onPlaceOpcode, allowedRecipeId = '' }) {
  const dialogRef = useDialog({ open: true, onClose });
  const [query, setQuery] = useState('');
  const spend = useMemo(() => studioSpendCatalog(), []);
  const kinds = useMemo(() => studioKindCatalog(), []);
  const groups = useMemo(() => studioBlockGroups(), []);
  const needle = query.trim().toLowerCase();
  const match = (blob) => !needle || String(blob || '').toLowerCase().includes(needle);

  const foldRefs = useRef([]);
  useEffect(() => {
    const open = needle.length > 0;
    foldRefs.current.forEach((node) => {
      if (node) node.open = open;
    });
  }, [needle]);

  const opcodeGroups = useMemo(
    () => catalogBoardItems(
      spend.opcodes.filter((name) => !needle || name.toLowerCase().includes(needle)),
      (name) => { onPlaceOpcode?.({ name, push: false, wiresButton: true }); onClose?.(); },
    ),
    [needle, onClose, onPlaceOpcode, spend.opcodes],
  );

  foldRefs.current = [];
  return (
    <aside
      ref={dialogRef}
      className="fixed inset-0 z-[80] overflow-y-auto bg-[#07080c] outline-none light:bg-[#f4f7f8]"
      role="dialog"
      aria-modal="true"
      aria-label="Studio catalog"
    >
      <div className="mx-auto w-full max-w-[1120px] px-4 py-4 sm:px-6 sm:py-6">
      <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-4 light:border-slate-200">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold tracking-tight text-white light:text-slate-900">Full catalog</h2>
          <p className="mt-1 max-w-[68ch] text-[14px] leading-relaxed text-[#f7f8fa] light:text-slate-600">
            Interface blocks, spend buttons, lock kinds, and every executable opcode you can place. A green control opens Covex Wallet only when this script has one spend for that opcode. Every other opcode stays on the page and does not move the coin.
          </p>
        </div>
        <button type="button" onClick={onClose} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[#f7f8fa] hover:bg-white/5" aria-label="Close">
          <X size={16} />
        </button>
      </div>

      <div className="py-4">
        <label className="block">
          <span className="sr-only">Search the catalog</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search opcodes, kinds, blocks"
            className="h-12 w-full rounded-xl border border-white/15 bg-black/40 px-3 text-base text-[#f7f8fa] outline-none placeholder:text-[#c5c8ce] focus-visible:ring-2 focus-visible:ring-[#49eacb]/50 light:border-slate-300 light:bg-white light:text-slate-900"
          />
        </label>
      </div>

      <p className="pb-3 text-[13px] leading-relaxed text-[#f7f8fa] light:text-slate-600">Pick a group. Its blocks open here. Search still lists matches.</p>

      {groups.map((group) => {
        const items = group.items
          .filter((block) => liveBoardAllowed(block.id, allowedRecipeId))
          .filter((block) => match(`${block.name} ${block.id} ${block.oneLiner} ${block.category}`));
        if (!items.length) return null;
        return (
          <details key={group.title} ref={(node) => { foldRefs.current.push(node); }} className="mb-3 rounded-2xl border border-white/10 light:border-slate-200">
            <summary className="cursor-pointer list-none px-4 py-3 text-[14px] font-semibold text-white light:text-slate-900">{group.title}</summary>
            <ul className="grid grid-cols-1 gap-2 border-t border-white/10 px-4 py-3 sm:grid-cols-2 light:border-slate-200">
              {items.map((block) => (
                <li key={block.id}>
                  <button
                    type="button"
                    onClick={() => { onAddBlock?.(block.id); onClose?.(); }}
                    className="flex min-h-11 w-full items-start justify-between gap-3 rounded-xl border border-white/10 px-3 py-2 text-left hover:border-white/25 light:border-slate-200"
                  >
                    <span>
                      <span className="block text-[13px] font-semibold text-white light:text-slate-900">{block.name}</span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-[#c8c8cc]">{block.oneLiner}</span>
                    </span>
                    <Plus size={14} className="mt-1 shrink-0 text-[#49eacb]" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </details>
        );
      })}

      <details ref={(node) => { foldRefs.current.push(node); }} className="mb-3 rounded-2xl border border-white/10 light:border-slate-200">
        <summary className="cursor-pointer list-none px-4 py-3 text-[14px] font-semibold text-white light:text-slate-900">Money buttons</summary>
        <div className="border-t border-white/10 px-4 py-3 light:border-slate-200">
          <p className="text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-600">
            Drop one of these and it posts only action, amountKas, outcome, type. The destination is this lock.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {spend.buttons.filter((id) => liveBoardAllowed(id, allowedRecipeId) && match(id)).map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => { onAddBlock?.(id); onClose?.(); }}
                className="inline-flex min-h-11 items-center rounded-full border border-white/15 px-3 text-[12px] font-semibold text-[#f7f8fa]"
              >
                {id}
              </button>
            ))}
          </div>
        </div>
      </details>

      <details ref={(node) => { foldRefs.current.push(node); }} className="mb-3 rounded-2xl border border-white/10 light:border-slate-200">
        <summary className="cursor-pointer list-none px-4 py-3 text-[14px] font-semibold text-white light:text-slate-900">Lock kinds</summary>
        <ul className="grid grid-cols-1 gap-2 border-t border-white/10 px-4 py-3 sm:grid-cols-2 light:border-slate-200">
          {kinds.filter((row) => row.blocks.every((id) => liveBoardAllowed(id, allowedRecipeId)) && match(`${row.kind} ${row.blocks.join(' ')}`)).map((row) => (
            <li key={row.kind} className="rounded-xl border border-white/10 px-3 py-2 light:border-slate-200">
              <p className="font-mono text-[12px] font-semibold text-white light:text-slate-900">{row.kind}</p>
              <p className="mt-1 text-[11px] leading-relaxed text-[#c8c8cc]">{row.blocks.join(', ')}</p>
            </li>
          ))}
        </ul>
      </details>

      <details ref={(node) => { foldRefs.current.push(node); }} className="mb-3 rounded-2xl border border-white/10 light:border-slate-200">
        <summary className="cursor-pointer list-none px-4 py-3 text-[14px] font-semibold text-white light:text-slate-900">{opcodeGroups.reduce((sum, group) => sum + group.items.length, 0)} opcodes</summary>
        <div className="border-t border-white/10 px-4 py-3 light:border-slate-200">
          <StudioLogicStage
            heading=""
            lede="Each family fills the page. Place one opcode, or search for it. Disabled, reserved, and illegal bytes stay unwired because Kaspa will not execute them."
            groups={opcodeGroups}
          />
        </div>
      </details>
      </div>
    </aside>
  );
}
