import { useCallback, useMemo, useState } from 'react';
import { Search } from '../lib/routeIcons.js';
import { PAGE_BLOCKS } from '../lib/tools-catalog.js';
import { LIVE_TOKENS } from '../lib/puckConfig.jsx';
import { STUDIO_SECTIONS } from '../lib/studioSections.js';
import { isLiveBoardId, liveBoardAllowed, liveBoardAliases } from '../lib/studioLiveBoards.js';
import { sectionFitsLock } from '../lib/studioSections.js';
import { useDialog } from '../lib/useDialog';

export const STUDIO_COMMAND_ACTIONS = Object.freeze([
  { id: 'locks', name: 'Locks on this page', detail: 'Add another saved lock beside this one. Eight at most.' },
  { id: 'layers', name: 'Layers', detail: 'Reorder, duplicate, or remove blocks. Ctrl+L', shortcut: 'Ctrl L' },
  { id: 'preview', name: 'Preview page', detail: 'Full-size visitor preview', shortcut: 'Ctrl Shift P' },
  { id: 'quality', name: 'Page quality', detail: 'Name, live values, and the wallet request' },
  { id: 'code', name: 'Code terminal', detail: 'Write the script yourself. It opens empty.' },
  { id: 'shortcuts', name: 'Keyboard shortcuts', detail: 'Every Studio shortcut on one card', shortcut: 'Ctrl /' },
]);

/**
 * Command palette (Ctrl/Cmd+K). Type a block, a section, a live token, or a Studio action.
 * Lock-needed blocks float first, the way Linear and Puck palettes rank intent.
 */
export default function StudioCommandPalette({
  open,
  onClose,
  onAddBlock,
  onInsertSection,
  onCopyToken,
  onRunAction,
  recommendedIds = [],
  allowedRecipeId = '',
}) {
  const [q, setQ] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const closePalette = useCallback(() => {
    setQ('');
    setActiveIndex(0);
    onClose();
  }, [onClose]);
  const dialogRef = useDialog({ open, onClose: closePalette });
  const rec = useMemo(() => new Set(recommendedIds), [recommendedIds]);
  const t = q.trim().toLowerCase();

  const rows = useMemo(() => {
    const out = [];
    const match = (blob) => !t || blob.toLowerCase().includes(t);
    const blockBlob = (b) => `${b.name} ${b.id} ${b.oneLiner} ${b.category || ''} ${liveBoardAliases(b.id)}`;
    const fits = (b) => !isLiveBoardId(b.id) || (rec.has(b.id) && liveBoardAllowed(b.id, allowedRecipeId));
    const needed = PAGE_BLOCKS.filter((b) => rec.has(b.id) && fits(b) && match(blockBlob(b)));
    needed.forEach((b) => out.push({ kind: 'block', group: 'Needed by this lock', id: b.id, name: b.name, detail: b.oneLiner }));
    STUDIO_COMMAND_ACTIONS.filter((a) => match(`${a.name} ${a.detail} ${a.id}`)).forEach((a) => {
      out.push({ kind: 'action', group: 'Studio', id: a.id, name: a.name, detail: a.detail });
    });
    STUDIO_SECTIONS.filter((s) => sectionFitsLock(s, allowedRecipeId) && match(`${s.title} ${s.detail} ${s.id}`)).forEach((s) => {
      out.push({ kind: 'section', group: 'Sections', id: s.id, name: s.title, detail: s.detail });
    });
    PAGE_BLOCKS.filter((b) => !rec.has(b.id) && fits(b) && match(blockBlob(b))).forEach((b) => {
      out.push({ kind: 'block', group: b.category || 'Blocks', id: b.id, name: b.name, detail: b.oneLiner });
    });
    LIVE_TOKENS.filter((tok) => match(`${tok.token} ${tok.desc}`)).forEach((tok) => {
      out.push({ kind: 'token', group: 'Live data', id: tok.token, name: `{{${tok.token}}}`, detail: tok.desc });
    });
    return out.slice(0, 48);
  }, [t, rec, allowedRecipeId]);

  const selectRow = useCallback((row) => {
    if (!row) return;
    if (row.kind === 'action') {
      // The action opens the next drawer. Closing here would wipe that
      // drawer in the same turn, so the palette only clears its own query.
      setQ('');
      setActiveIndex(0);
      onRunAction?.(row.id);
      return;
    }
    if (row.kind === 'section') onInsertSection?.(row.id);
    else if (row.kind === 'token') onCopyToken?.(row.id);
    else onAddBlock(row.id);
    closePalette();
  }, [closePalette, onAddBlock, onCopyToken, onInsertSection, onRunAction]);

  const onSearchKeyDown = useCallback((event) => {
    if (!rows.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % rows.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) => (index - 1 + rows.length) % rows.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(rows.length - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      selectRow(rows[activeIndex] || rows[0]);
    }
  }, [activeIndex, rows, selectRow]);

  if (!open) return null;

  let lastGroup = '';

  return (
    <div className="fixed inset-0 z-[90] flex items-start justify-center p-4 pt-[12vh]">
      <div className="absolute inset-0 bg-black/60" onClick={closePalette} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Insert a block, section, or live token"
        className="relative w-full max-w-lg rounded-2xl border border-white/10 light:border-slate-200 bg-[#0b0d13] light:bg-white shadow-ambient overflow-hidden"
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-white/10 light:border-slate-200">
          <Search size={14} className="text-gray-400" />
          <input
            autoFocus
            value={q}
            onChange={(e) => { setQ(e.target.value); setActiveIndex(0); }}
            onKeyDown={onSearchKeyDown}
            placeholder="Insert a block, section, or {{token}}"
            role="combobox"
            aria-autocomplete="list"
            aria-controls="studio-command-results"
            aria-expanded="true"
            aria-activedescendant={rows[activeIndex] ? `studio-command-${rows[activeIndex].kind}-${rows[activeIndex].id}` : undefined}
            className="flex-1 bg-transparent text-sm text-white light:text-slate-900 outline-none"
          />
          <kbd className="text-[10px] font-mono text-gray-500">esc</kbd>
        </div>
        <ul id="studio-command-results" role="listbox" className="max-h-80 overflow-y-auto py-1">
          {rows.length === 0 ? (
            <li className="px-4 py-3 text-xs text-gray-400">No block, section, or token matches.</li>
          ) : rows.map((row, index) => {
            const heading = row.group !== lastGroup ? row.group : null;
            lastGroup = row.group;
            return (
              <li key={`${row.kind}-${row.id}`} role="option" aria-selected={index === activeIndex}>
                {heading ? (
                  <p className="px-4 pt-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-[#49eacb]">{heading}</p>
                ) : null}
                <button
                  id={`studio-command-${row.kind}-${row.id}`}
                  type="button"
                  tabIndex={-1}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => selectRow(row)}
                  className={`w-full text-left px-4 py-2.5 ${index === activeIndex ? 'bg-white/[0.07] light:bg-slate-100' : 'hover:bg-white/5 light:hover:bg-slate-50'}`}
                >
                  <span className="text-sm text-white light:text-slate-900 font-semibold">{row.name}</span>
                  {row.kind === 'section' ? (
                    <span className="ml-2 text-[10px] uppercase tracking-wider text-[#49eacb]">section</span>
                  ) : null}
                  {row.kind === 'action' ? (
                    <span className="ml-2 text-[10px] uppercase tracking-wider text-[#49eacb]">studio</span>
                  ) : null}
                  {row.kind === 'block' && rec.has(row.id) ? (
                    <span className="ml-2 text-[10px] uppercase tracking-wider text-kaspa-green">needed by lock</span>
                  ) : null}
                  <span className="block text-[11px] text-gray-400 light:text-slate-600">{row.detail}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
