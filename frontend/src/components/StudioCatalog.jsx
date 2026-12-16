import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, X } from '../lib/routeIcons.js';
import { useDialog } from '../lib/useDialog';
import { studioBlockGroups, studioKindCatalog, studioSpendCatalog } from '../lib/studioCatalog.js';
import { liveBoardAllowed } from '../lib/studioLiveBoards.js';
import { opcodePlacement, COMPILE_FIRST } from '../lib/covenantOpcodes.js';

function CatalogSpendPick({ op, onPlace }) {
  const [entry, setEntry] = useState('');
  return (
    <>
      <select aria-label={'Which spend ' + op.name + ' runs'} value={entry} onChange={(e) => setEntry(e.target.value)} className="min-h-11 max-w-full rounded-lg border border-white/15 bg-black/40 px-2 text-[12px]">
        <option value="">Choose which spend this button runs</option>
        {op.paths.map((p) => <option key={p.name} value={p.name}>{p.label}</option>)}
      </select>
      <button type="button" disabled={!entry} className="inline-flex min-h-11 items-center rounded-lg border border-white/15 px-3 text-[12px]" onClick={() => onPlace(entry)}>Place button</button>
    </>
  );
}

/**
 * Every Studio capability in one drawer: website blocks, money buttons, lock
 * kinds, and every opcode that can sit on a button for this lock.
 */
export default function StudioCatalog({ onClose, onAddBlock, onUseLayout, onPlaceOpcode, allowedRecipeId = '', opcodeLocks = null }) {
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

  // Only the opcodes in the open covenant's compiled script, scoped to the chosen lock.
  const locks = Array.isArray(opcodeLocks) ? opcodeLocks.filter((l) => l && Array.isArray(l.opcodes)) : [];
  const [lockId, setLockId] = useState('');
  const lock = locks.find((l) => l.id === lockId) || locks[0] || null;
  const lockOpcodes = (lock?.opcodes || []).filter((op) => !needle || op.name.toLowerCase().includes(needle));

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
            Interface blocks, spend buttons, lock kinds, and the opcodes in this covenant that you can place. A signature opcode opens Covex Wallet on its spend. Every other opcode is placed as a label and does not move the coin.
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
        <summary className="cursor-pointer list-none px-4 py-3 text-[14px] font-semibold text-white light:text-slate-900">{lock ? lock.opcodes.length + ' opcodes in this covenant' : 'Opcodes in this covenant'}</summary>
        <div className="border-t border-white/10 px-4 py-3 light:border-slate-200">
          {!lock ? <p className="text-[13px] leading-relaxed text-[#f7f8fa] light:text-slate-600" data-testid="catalog-opcodes-empty">{COMPILE_FIRST}</p> : (
            <>
              {locks.length > 1 ? (
                <label className="mb-2 block text-[13px] text-[#f7f8fa] light:text-slate-700">Lock
                  <select value={lock.id} onChange={(e) => setLockId(e.target.value)} className="ml-2 min-h-11 max-w-full rounded-lg border border-white/15 bg-black/40 px-2">
                    {locks.map((l, i) => <option key={l.id} value={l.id}>{'Lock ' + (i + 1) + ', ' + l.name}</option>)}
                  </select>
                </label>
              ) : null}
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="catalog-opcodes">
                {lockOpcodes.map((op) => {
                  const mode = opcodePlacement(op);
                  return (
                    <li key={op.name} className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-white/10 px-3 py-2">
                      <code className="min-w-0 flex-1 break-all text-[12px]">{op.name}</code>
                      {mode === 'label' ? <button type="button" className="inline-flex min-h-11 items-center rounded-lg border border-white/15 px-3 text-[12px]" onClick={() => { onPlaceOpcode?.({ name: op.name, push: false, wiresButton: false, placement: 'label', entry: '' }); onClose?.(); }}>Place label</button> : null}
                      {mode === 'button' ? <button type="button" className="inline-flex min-h-11 items-center rounded-lg border border-white/15 px-3 text-[12px]" onClick={() => { onPlaceOpcode?.({ name: op.name, push: false, wiresButton: true, placement: 'button', entry: op.paths[0].name }); onClose?.(); }}>{'Place button, spends ' + op.paths[0].label}</button> : null}
                      {mode === 'pick' ? <CatalogSpendPick op={op} onPlace={(entry) => { onPlaceOpcode?.({ name: op.name, push: false, wiresButton: true, placement: 'button', entry }); onClose?.(); }} /> : null}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      </details>
      </div>
    </aside>
  );
}
