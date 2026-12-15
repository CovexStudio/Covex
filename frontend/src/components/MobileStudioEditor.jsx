/* eslint-disable react-refresh/only-export-components -- pure page-tree operations are exported for focused regression tests */
import { useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import { Render as PuckRender } from '@measured/puck';
import { ArrowDown, ArrowUp, Copy, Eye, Layers3, Palette, Plus, Search, Settings, Trash2, Undo2, Wrench } from '../lib/routeIcons.js';
import puckConfig from '../lib/puckConfig.jsx';
import StudioEssentials from './StudioEssentials.jsx';
import { useDialog } from '../lib/useDialog.js';

const EMPTY_PAGE = { content: [], root: { props: {} } };
const fieldClass = 'w-full min-w-0 rounded-xl border border-white/15 light:border-slate-300 bg-white/[0.04] light:bg-white px-3 py-3 text-sm text-white light:text-slate-900 outline-none focus:border-kaspa-green focus:ring-2 focus:ring-kaspa-green/30';
const quietButton = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-white/10 light:border-slate-300 px-3 text-xs font-semibold text-gray-200 light:text-slate-700 hover:bg-white/[0.07] light:hover:bg-slate-100 disabled:opacity-35 disabled:cursor-not-allowed';
const cloneJson = (value) => JSON.parse(JSON.stringify(value));
const labelFor = (name) => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (letter) => letter.toUpperCase());
const blockName = (block) => puckConfig.components?.[block?.type]?.label || block?.type || 'Unknown block';
const blockKey = (block, index) => block?.props?.id || `legacy-${index}`;
const CATEGORIES = puckConfig.categories || {};
const CATALOG = (() => {
  const seen = new Set();
  return Object.entries(CATEGORIES).flatMap(([categoryId, group]) => (group.components || []).flatMap((type) => {
    if (seen.has(type) || !puckConfig.components?.[type]) return [];
    seen.add(type);
    return [{ type, categoryId, categoryName: group.title, label: puckConfig.components[type].label || type }];
  }));
})();
const zoneContent = (data, zoneKey) => zoneKey ? (Array.isArray(data?.zones?.[zoneKey]) ? data.zones[zoneKey] : []) : (data?.content || []);
const withZoneContent = (data, zoneKey, content) => zoneKey
  ? { ...data, zones: { ...(data?.zones || {}), [zoneKey]: content } }
  : { ...data, content };
const locationKey = (block, index, zoneKey) => `${zoneKey || 'root'}|${blockKey(block, index)}`;
const nestedZoneNames = { GoldenGrid: ['left', 'right'], SectionBackground: ['section'], Stack: ['items'], Row: ['items'], Grid: ['items'] };

export function studioSaveState({ saving = false, dirty = false, draftState = 'clean', revision = 0 } = {}) {
  if (saving) {
    return { label: 'Publishing', tone: 'border-sky-400/40 bg-sky-400/10 text-sky-200 light:border-sky-300 light:bg-sky-50 light:text-sky-800' };
  }
  if (dirty && draftState === 'saved') {
    return { label: 'Saved on this device', tone: 'border-amber-400/40 bg-amber-400/10 text-amber-200 light:border-amber-300 light:bg-amber-50 light:text-amber-800' };
  }
  if (dirty && draftState === 'unavailable') {
    return { label: 'Device save unavailable', tone: 'border-rose-400/40 bg-rose-400/10 text-rose-200 light:border-rose-300 light:bg-rose-50 light:text-rose-800' };
  }
  if (dirty) {
    return { label: 'Saving on this device', tone: 'border-amber-400/40 bg-amber-400/10 text-amber-200 light:border-amber-300 light:bg-amber-50 light:text-amber-800' };
  }
  return { label: revision > 0 ? `Live revision ${revision}` : 'No public page yet', tone: 'border-emerald-400/35 bg-emerald-400/[0.08] text-emerald-200 light:border-emerald-300 light:bg-emerald-50 light:text-emerald-800' };
}

export function appendMobileHistory(previous, before, after, { structural = false, group = null } = {}) {
  const latest = previous[previous.length - 1];
  // Consecutive keystrokes in one field are one undo step. A later block
  // deletion remains undoable after edits because all edits enter history.
  if (!structural && group && latest?.group === group && latest.after === before) {
    return [...previous.slice(0, -1), { ...latest, after }];
  }
  return [...previous.slice(-19), { before, after, group: structural ? null : group }];
}

function pageZones(data) {
  const saved = data?.zones || {};
  const allBlocks = [...(data?.content || []), ...Object.values(saved).flatMap((items) => Array.isArray(items) ? items : [])];
  const byId = new Map(allBlocks.filter((block) => block?.props?.id).map((block) => [block.props.id, block]));
  const keys = new Set(Object.keys(saved).filter((key) => Array.isArray(saved[key])));
  for (const block of allBlocks) {
    if (!block?.props?.id) continue;
    for (const name of nestedZoneNames[block.type] || []) keys.add(`${block.props.id}:${name}`);
  }
  return [...keys].map((key) => {
    const split = key.lastIndexOf(':');
    const parent = split >= 0 ? byId.get(key.slice(0, split)) : null;
    const area = split >= 0 ? key.slice(split + 1) : key;
    return {
      key,
      label: parent ? `${blockName(parent)}, ${labelFor(area)}` : `Unattached saved area, ${labelFor(area)}`,
      editable: Boolean(parent && nestedZoneNames[parent.type]?.includes(area)),
    };
  });
}

export function mobileAddBlock(data, type, zoneKey = null) {
  const component = puckConfig.components?.[type];
  if (!component) return data;
  const block = { type, props: { ...cloneJson(component.defaultProps || {}), id: `${type}-${globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)}` } };
  return withZoneContent(data || EMPTY_PAGE, zoneKey, [...zoneContent(data, zoneKey), block]);
}

export function mobileUpdateBlock(data, index, update, zoneKey = null) {
  const content = [...zoneContent(data, zoneKey)];
  if (index < 0 || index >= content.length) return data;
  content[index] = { ...content[index], props: { ...(content[index].props || {}), ...update } };
  return withZoneContent(data, zoneKey, content);
}

export function mobileMoveBlock(data, index, offset, zoneKey = null) {
  const content = [...zoneContent(data, zoneKey)];
  const target = index + offset;
  if (index < 0 || target < 0 || target >= content.length) return data;
  [content[index], content[target]] = [content[target], content[index]];
  return withZoneContent(data, zoneKey, content);
}

export function mobileRemoveBlock(data, index, zoneKey = null) {
  const content = zoneContent(data, zoneKey);
  if (index < 0 || index >= content.length) return data;
  const zones = { ...(data?.zones || {}) };
  const purge = (block) => {
    const id = block?.props?.id;
    if (!id) return;
    for (const [key, children] of Object.entries(zones)) {
      if (!key.startsWith(`${id}:`)) continue;
      delete zones[key];
      if (Array.isArray(children)) children.forEach(purge);
    }
  };
  purge(content[index]);
  const remaining = content.filter((_, position) => position !== index);
  if (zoneKey) {
    zones[zoneKey] = remaining;
    return { ...data, zones };
  }
  return { ...data, content: remaining, ...(data?.zones ? { zones } : {}) };
}

export function mobileDuplicateBlock(data, index, zoneKey = null) {
  const content = zoneContent(data, zoneKey);
  const source = content[index];
  if (!source || !puckConfig.components?.[source.type]) return data;
  const zones = { ...(data?.zones || {}) };
  const duplicate = (block) => {
    const copy = cloneJson(block);
    const oldId = block?.props?.id;
    const newId = `${block.type}-${globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)}`;
    copy.props = { ...(copy.props || {}), id: newId };
    if (oldId) {
      for (const [key, children] of Object.entries(data?.zones || {})) {
        if (!key.startsWith(`${oldId}:`) || !Array.isArray(children)) continue;
        zones[`${newId}:${key.slice(oldId.length + 1)}`] = children.map(duplicate);
      }
    }
    return copy;
  };
  const next = [...content.slice(0, index + 1), duplicate(source), ...content.slice(index + 1)];
  if (zoneKey) {
    zones[zoneKey] = next;
    return { ...data, zones };
  }
  return { ...data, content: next, zones };
}

function BlockRow({ block, index, count, area, onSelect, onMove }) {
  return (
    <li className="flex items-center gap-1 rounded-xl border border-white/10 light:border-slate-200 bg-white/[0.025] light:bg-slate-50 p-1.5">
      <button type="button" onClick={onSelect} className="min-w-0 flex-1 min-h-11 rounded-lg px-2 text-left text-xs text-gray-200 light:text-slate-800 hover:bg-white/[0.06] light:hover:bg-white">
        <span className="block truncate font-semibold">{blockName(block)}</span><span className="block text-[10px] text-[#f7f8fa] light:text-slate-500">{area}</span>
      </button>
      <button type="button" disabled={index === 0} aria-label={`Move ${blockName(block)} up`} className={quietButton} onClick={() => onMove(-1)}><ArrowUp size={15} /></button>
      <button type="button" disabled={index === count - 1} aria-label={`Move ${blockName(block)} down`} className={quietButton} onClick={() => onMove(1)}><ArrowDown size={15} /></button>
    </li>
  );
}

function RemoveBlockDialog({ open, blockLabel, areaLabel, onCancel, onConfirm }) {
  const dialogRef = useDialog({ open, onClose: onCancel });
  if (!open || typeof document === 'undefined') return null;
  return createPortal(
    <div className="fixed inset-0 z-[180] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm" onClick={onCancel}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="mobile-remove-block-title"
        aria-describedby="mobile-remove-block-description"
        className="w-full max-w-sm rounded-2xl border border-white/10 bg-surface-dialog p-5 shadow-ambient light:border-slate-200 light:bg-white"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="mobile-remove-block-title" className="text-base font-black text-white light:text-slate-900">Remove {blockLabel}?</h2>
        <p id="mobile-remove-block-description" className="mt-2 text-sm leading-relaxed text-[#f7f8fa] light:text-slate-600">
          Remove this block from {areaLabel}? You can undo this change after removal.
        </p>
        <div className="mt-5 grid grid-cols-2 gap-2">
          <button type="button" onClick={onCancel} className={quietButton}>Cancel</button>
          <button type="button" onClick={onConfirm} className={`${quietButton} border-rose-400/25 text-rose-300 hover:bg-rose-400/10 light:text-rose-700`}>
            <Trash2 size={15} /> Remove block
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function FieldControl({ name, field, value, onChange }) {
  const label = field?.label || labelFor(name);
  if (field?.type === 'custom' && typeof field.render === 'function') {
    return <div className="min-w-0 rounded-xl border border-white/10 light:border-slate-200 p-2.5">{field.render({ value, onChange, field: { ...field, label } })}</div>;
  }
  if (field?.type === 'array' && field.arrayFields) {
    const items = Array.isArray(value) ? value : [];
    const replace = (index, update, structural = false) => onChange(items.map((item, position) => position === index ? { ...item, ...update } : item), structural);
    return (
      <fieldset className="space-y-2 rounded-xl border border-white/10 light:border-slate-200 p-3 min-w-0">
        <legend className="px-1 text-xs font-semibold text-gray-200 light:text-slate-700">{label}</legend>
        {items.map((item, index) => (
          <div key={index} className="space-y-3 rounded-xl border border-white/10 light:border-slate-200 bg-white/[0.025] light:bg-slate-50 p-3 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-kaspa-green light:text-teal-700">{labelFor(name)} {index + 1}</span>
              <div className="flex gap-1">
                <button type="button" aria-label={`Move ${label} item ${index + 1} up`} disabled={index === 0} className={quietButton} onClick={() => { const next = [...items]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; onChange(next, true); }}><ArrowUp size={15} /></button>
                <button type="button" aria-label={`Move ${label} item ${index + 1} down`} disabled={index === items.length - 1} className={quietButton} onClick={() => { const next = [...items]; [next[index + 1], next[index]] = [next[index], next[index + 1]]; onChange(next, true); }}><ArrowDown size={15} /></button>
                <button type="button" aria-label={`Remove ${label} item ${index + 1}`} className={quietButton} onClick={() => onChange(items.filter((_, position) => position !== index), true)}><Trash2 size={15} /></button>
              </div>
            </div>
            {Object.entries(field.arrayFields).map(([itemName, itemField]) => (
              <FieldControl key={itemName} name={itemName} field={itemField} value={item?.[itemName]} onChange={(next, structural) => replace(index, { [itemName]: next }, structural)} />
            ))}
          </div>
        ))}
        <button type="button" className={quietButton} onClick={() => onChange([...items, cloneJson(field.defaultItemProps || {})], true)}><Plus size={15} /> Add {labelFor(name).toLowerCase()} item</button>
      </fieldset>
    );
  }
  if (field?.type === 'select' || field?.type === 'radio') {
    const options = field.options || [];
    return (
      <label className="block min-w-0 space-y-1.5 text-xs font-semibold text-gray-300 light:text-slate-700">
        <span>{label}</span>
        <select className={fieldClass} value={value ?? ''} onChange={(event) => onChange(event.target.value)}>
          {(value != null && value !== '' && !options.some((option) => String(option.value) === String(value))) && <option value={value}>Current value: {String(value)}</option>}
          {(value == null || value === '') && <option value="">Choose {label.toLowerCase()}</option>}
          {options.map((option) => <option key={String(option.value)} value={option.value}>{option.label}</option>)}
        </select>
      </label>
    );
  }
  if (field?.type === 'text' || field?.type === 'textarea') {
    return (
      <label className="block min-w-0 space-y-1.5 text-xs font-semibold text-gray-300 light:text-slate-700">
        <span>{label}</span>
        {field.type === 'textarea'
          ? <textarea className={`${fieldClass} min-h-24 resize-y`} value={value ?? ''} onChange={(event) => onChange(event.target.value)} />
          : <input type="text" className={fieldClass} value={value ?? ''} onChange={(event) => onChange(event.target.value)} />}
      </label>
    );
  }
  return <p className="rounded-lg border border-amber-400/20 bg-amber-400/[0.06] p-3 text-xs text-amber-200 light:text-amber-800">{label} uses a field type this phone editor cannot display. Its saved value is preserved.</p>;
}

export default function MobileStudioEditor({
  data = EMPTY_PAGE,
  liveData,
  saving = false,
  dirty = false,
  draftState = 'clean',
  revision = 0,
  onChange,
  onOpenDrawer,
  showStart = false,
  deviceOnly = false,
}) {
  const [mode, setMode] = useState('blocks');
  const [selectedKey, setSelectedKey] = useState(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [addTarget, setAddTarget] = useState('root');
  const [history, setHistory] = useState([]);
  const [removeOpen, setRemoveOpen] = useState(false);
  const content = Array.isArray(data?.content) ? data.content : [];
  const zones = pageZones(data);
  const locations = [
    ...content.map((block, index) => ({ block, index, zoneKey: null })),
    ...zones.flatMap((zone) => zoneContent(data, zone.key).map((block, index) => ({ block, index, zoneKey: zone.key }))),
  ];
  const selected = locations.find((entry) => locationKey(entry.block, entry.index, entry.zoneKey) === selectedKey);
  const selectedIndex = selected?.index ?? -1;
  const selectedZone = selected?.zoneKey || null;
  const selectedBlock = selected?.block || null;
  const selectedContent = zoneContent(data, selectedZone);
  const selectedConfig = selectedBlock && puckConfig.components?.[selectedBlock.type];
  const matches = CATALOG.filter((item) => (category === 'all' || item.categoryId === category) && `${item.label} ${item.type} ${item.categoryName}`.toLowerCase().includes(search.toLowerCase().trim()));
  const canUndo = history.length > 0 && history[history.length - 1].after === data;
  const validAddTarget = addTarget === 'root' || zones.some((zone) => zone.key === addTarget && zone.editable) ? addTarget : 'root';
  const saveState = studioSaveState({ saving, dirty, draftState, revision });

  const apply = (next, { structural = false, group = null } = {}) => {
    if (!next || next === data) return;
    setHistory((previous) => appendMobileHistory(previous, data, next, { structural, group }));
    onChange(next, structural);
  };
  const add = (type) => {
    const zoneKey = validAddTarget === 'root' ? null : validAddTarget;
    const next = mobileAddBlock(data, type, zoneKey);
    if (next === data) return;
    apply(next, { structural: true });
    const targetContent = zoneContent(next, zoneKey);
    setSelectedKey(locationKey(targetContent[targetContent.length - 1], targetContent.length - 1, zoneKey));
    setMode('edit');
  };
  const removeSelected = () => {
    if (selectedIndex < 0) return;
    setRemoveOpen(true);
  };
  const cancelRemove = useCallback(() => setRemoveOpen(false), []);
  const confirmRemove = () => {
    if (selectedIndex < 0) {
      setRemoveOpen(false);
      return;
    }
    apply(mobileRemoveBlock(data, selectedIndex, selectedZone), { structural: true });
    setRemoveOpen(false);
    setSelectedKey(null);
    setMode('blocks');
  };
  const undo = () => {
    if (!canUndo) return;
    const previous = history[history.length - 1].before;
    setHistory(history.slice(0, -1));
    onChange(previous, true);
    setSelectedKey(null);
    setMode('blocks');
  };

  return (
    <section className="min-h-0 flex-1 overflow-y-auto px-3 pb-8 pt-4 space-y-4 sm:px-5" aria-label="Mobile page editor">
      {!showStart && deviceOnly ? (
        <div className="flex gap-1.5" data-phone-editor-bar>
          <button type="button" className={`${quietButton} min-w-0 flex-1 px-1`} disabled={!canUndo} onClick={undo} aria-label="Undo last block change"><Undo2 size={16} /> Undo</button>
          <button type="button" onClick={() => { setSelectedKey(null); setMode('edit'); }} className={`${quietButton} min-w-0 flex-1 px-1`}><Palette size={15} className="shrink-0" /> Page tokens</button>
        </div>
      ) : null}
      {!showStart && !deviceOnly && (
      <div className="rounded-2xl border border-kaspa-green/20 light:border-teal-200 bg-surface-dialog light:bg-white shadow-ambient overflow-hidden">
        <div className="px-4 pt-4 pb-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-kaspa-green light:text-teal-700">{deviceOnly ? 'Studio, phone editor' : 'Covenant Studio, phone editor'}</p>
              <h1 className="mt-1 text-lg font-black text-white light:text-slate-900">Build your public <span className="text-kaspa-green light:text-teal-700">page</span></h1>
              {deviceOnly ? (
                <p className="mt-2 text-[12px] font-semibold text-[#f7f8fa] light:text-slate-600">Kept on this device. No account.</p>
              ) : (
                <>
              <p
                role="status"
                aria-live="polite"
                className={`mt-2 inline-flex max-w-full items-center gap-1 rounded border px-2 py-1 text-[10px] font-bold uppercase tracking-wider ${saveState.tone}`}
              >
                <span className="cvx-dot shrink-0" aria-hidden="true" />
                <span className="truncate">{saveState.label}</span>
              </p>
              <p className={`mt-1 text-[12px] font-semibold ${dirty ? 'text-amber-300 light:text-amber-800' : 'text-[#f7f8fa] light:text-slate-600'}`}>{dirty ? 'Unpublished changes' : 'No unpublished changes'}</p>
                </>
              )}
            </div>
            <button type="button" className={quietButton} disabled={!canUndo} onClick={undo} aria-label="Undo last block change"><Undo2 size={16} /> Undo</button>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-[#f7f8fa] light:text-slate-600">{deviceOnly
            ? 'Add, edit and arrange page blocks here. The page stays on this device. Copy page writes the layout file.'
            : 'Add, edit and arrange page blocks here. Publish above to make changes public. A local draft is attempted on this device; large image pages may exceed browser storage.'}</p>
        </div>
        <div className="flex gap-1.5 px-4 pb-4">
          <button type="button" onClick={() => { setSelectedKey(null); setMode('edit'); }} className={`${quietButton} min-w-0 flex-1 px-1`}><Palette size={15} className="shrink-0" /> Page tokens</button>
          {typeof onOpenDrawer === 'function' ? <button type="button" onClick={() => onOpenDrawer('settings')} className={`${quietButton} min-w-0 flex-1 px-1`}><Settings size={15} className="shrink-0" /> Settings</button> : null}
        </div>
      </div>
      )}
      {showStart && (
        <p role="status" aria-live="polite" className={`inline-flex max-w-full items-center gap-1 rounded border px-2 py-1 text-[10px] font-bold uppercase tracking-wider ${saveState.tone}`}>
          <span className="cvx-dot shrink-0" aria-hidden="true" />
          <span className="truncate">{saveState.label}</span>
        </p>
      )}

      {!showStart && <nav className="flex gap-1 rounded-xl border border-white/10 light:border-slate-200 bg-surface-panel light:bg-slate-100 p-1" aria-label="Phone editor views">
        {[
          ['blocks', 'Blocks', Layers3],
          ['edit', 'Edit', Wrench],
          ['preview', 'Preview', Eye],
        ].map(([id, label, Icon]) => (
          <button key={id} type="button" aria-current={mode === id ? 'page' : undefined} onClick={() => setMode(id)} className={`flex min-w-0 flex-1 min-h-11 items-center justify-center gap-1.5 rounded-lg text-xs font-bold ${mode === id ? 'bg-kaspa-green/15 light:bg-white text-kaspa-green light:text-teal-700 shadow-sm' : 'text-[#f7f8fa] light:text-slate-600'}`}><Icon size={15} className="shrink-0" /> {label}</button>
        ))}
      </nav>}

      {!showStart && mode === 'blocks' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-white/10 light:border-slate-200 bg-surface-panel light:bg-white p-4 space-y-3">
            <div className="flex items-center justify-between"><h2 className="text-sm font-bold text-white light:text-slate-900">Page blocks</h2><span className="text-xs text-[#f7f8fa] light:text-slate-600">{locations.length} blocks</span></div>
            {content.length === 0 && <p className="rounded-xl border border-dashed border-white/15 light:border-slate-300 p-4 text-xs leading-relaxed text-[#f7f8fa] light:text-slate-600">This page is empty. Add a tool below. Each tool places one block.</p>}
            <ol className="space-y-2">
              {content.map((block, index) => <BlockRow key={locationKey(block, index, null)} block={block} index={index} count={content.length} area="Page" onSelect={() => { setSelectedKey(locationKey(block, index, null)); setMode('edit'); }} onMove={(offset) => apply(mobileMoveBlock(data, index, offset), { structural: true })} />)}
            </ol>
            {zones.map((zone) => {
              const children = zoneContent(data, zone.key);
              return (
                <div key={zone.key} className="space-y-2 border-t border-white/10 light:border-slate-200 pt-3">
                  <div className="flex items-center justify-between gap-2"><h3 className="min-w-0 truncate text-xs font-semibold text-gray-200 light:text-slate-700">{zone.label}</h3><span className="text-[10px] text-[#f7f8fa] light:text-slate-500">{children.length}</span></div>
                  <ol className="space-y-2">{children.map((block, index) => <BlockRow key={locationKey(block, index, zone.key)} block={block} index={index} count={children.length} area={zone.label} onSelect={() => { setSelectedKey(locationKey(block, index, zone.key)); setMode('edit'); }} onMove={(offset) => apply(mobileMoveBlock(data, index, offset, zone.key), { structural: true })} />)}</ol>
                  {zone.editable
                    ? <button type="button" className={quietButton} onClick={() => { setAddTarget(zone.key); document.getElementById('mobile-studio-add-block')?.scrollIntoView({ block: 'start' }); }}><Plus size={15} /> Add to {zone.label}</button>
                    : <p className="text-[12px] leading-relaxed text-amber-300 light:text-amber-800">This saved area is not connected to a supported visible layout. Its blocks are preserved, but adding here is disabled.</p>}
                </div>
              );
            })}
          </div>
          <div id="mobile-studio-add-block" className="rounded-2xl border border-white/10 light:border-slate-200 bg-surface-panel light:bg-white p-4 space-y-3">
            <h2 className="text-sm font-bold text-white light:text-slate-900">Add a block</h2>
            <StudioEssentials onAdd={add} />
            <label className="block space-y-1 text-xs font-semibold text-gray-300 light:text-slate-700"><span>Place in</span><select className={fieldClass} value={validAddTarget} onChange={(event) => setAddTarget(event.target.value)}><option value="root">Page</option>{zones.filter((zone) => zone.editable).map((zone) => <option key={zone.key} value={zone.key}>{zone.label}</option>)}</select></label>
            <label className="relative block"><span className="sr-only">Search blocks</span><Search size={16} aria-hidden="true" className="absolute left-3 top-3.5 text-[#f7f8fa]" /><input className={`${fieldClass} pl-9`} placeholder="Search page blocks" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <label className="block"><span className="sr-only">Block category</span><select className={fieldClass} value={category} onChange={(event) => setCategory(event.target.value)}><option value="all">All sections</option>{Object.entries(CATEGORIES).map(([id, group]) => <option key={id} value={id}>{group.title}</option>)}</select></label>
            <div className="max-h-72 overflow-y-auto space-y-1" aria-label="Available blocks">
              {search.trim() || category !== 'all' ? (
                <>
                  {matches.map((item) => <button key={item.type} type="button" onClick={() => add(item.type)} className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-3 text-left text-xs text-gray-200 light:text-slate-700 hover:bg-kaspa-green/10 light:hover:bg-teal-50"><span className="min-w-0"><strong className="block truncate">{item.label}</strong><span className="text-[10px] text-[#f7f8fa] light:text-slate-500">{item.categoryName}</span></span><Plus size={16} className="shrink-0 text-kaspa-green" /></button>)}
                  {matches.length === 0 && <p className="p-3 text-xs text-[#f7f8fa] light:text-slate-600">No blocks match this search.</p>}
                </>
              ) : (
                <>
                  <p className="px-1 text-[12px] leading-snug text-[#f7f8fa] light:text-slate-600">Pick a section. Its blocks open here. Search still lists matches.</p>
                  {Object.entries(CATEGORIES).map(([id, group]) => {
                    const items = CATALOG.filter((item) => item.categoryId === id);
                    if (!items.length) return null;
                    return (
                      <details key={id} className="rounded-xl border border-white/10 light:border-slate-200">
                        <summary className="cursor-pointer list-none px-3 py-3 text-xs font-bold text-white light:text-slate-900">{group.title}</summary>
                        <div className="space-y-1 px-1 pb-2">
                          {items.map((item) => <button key={item.type} type="button" onClick={() => add(item.type)} className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-3 text-left text-xs text-gray-200 light:text-slate-700 hover:bg-kaspa-green/10 light:hover:bg-teal-50"><span className="min-w-0"><strong className="block truncate">{item.label}</strong><span className="text-[10px] text-[#f7f8fa] light:text-slate-500">{item.categoryName}</span></span><Plus size={16} className="shrink-0 text-kaspa-green" /></button>)}
                        </div>
                      </details>
                    );
                  })}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {!showStart && mode === 'edit' && (
        <div className="rounded-2xl border border-white/10 light:border-slate-200 bg-surface-panel light:bg-white p-4 space-y-4">
          {selectedBlock ? (
            <>
              <div className="flex items-start justify-between gap-2"><div><p className="text-[10px] font-bold uppercase tracking-wider text-kaspa-green light:text-teal-700">{selectedZone ? zones.find((zone) => zone.key === selectedZone)?.label : 'Page'}</p><h2 className="text-base font-bold text-white light:text-slate-900">{blockName(selectedBlock)}</h2></div><button type="button" className={quietButton} onClick={() => setMode('blocks')}>All blocks</button></div>
              {selectedConfig ? Object.entries(selectedConfig.fields || {}).map(([name, field]) => <FieldControl key={name} name={name} field={field} value={selectedBlock.props?.[name]} onChange={(value, structural) => apply(mobileUpdateBlock(data, selectedIndex, { [name]: value }, selectedZone), { structural, group: `${selectedKey}:${name}` })} />) : <p className="text-xs leading-relaxed text-amber-300 light:text-amber-800">This saved block is not in the current catalog. Its data stays intact; you can move or remove it here.</p>}
              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/10 light:border-slate-200">
                <button type="button" className={quietButton} disabled={selectedIndex === 0} onClick={() => apply(mobileMoveBlock(data, selectedIndex, -1, selectedZone), { structural: true })}><ArrowUp size={15} /> Move up</button>
                <button type="button" className={quietButton} disabled={selectedIndex === selectedContent.length - 1} onClick={() => apply(mobileMoveBlock(data, selectedIndex, 1, selectedZone), { structural: true })}><ArrowDown size={15} /> Move down</button>
                <button type="button" className={quietButton} disabled={!selectedConfig} onClick={() => apply(mobileDuplicateBlock(data, selectedIndex, selectedZone), { structural: true })}><Copy size={15} /> Duplicate</button>
                <button type="button" className={`${quietButton} text-rose-300 light:text-rose-700`} onClick={removeSelected}><Trash2 size={15} /> Remove</button>
              </div>
              <p className="text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-600">A coin value shows what the node returned for that coin. An empty read stays empty.</p>
            </>
          ) : (
            <><h2 className="text-sm font-bold text-white light:text-slate-900">Choose a block to edit</h2><p className="text-xs text-[#f7f8fa] light:text-slate-600">Select a page block, or change the page tokens below.</p><button type="button" className={quietButton} onClick={() => setMode('blocks')}>Open blocks</button></>
          )}
          <fieldset className="space-y-3 border-t border-white/10 light:border-slate-200 pt-4">
            <legend className="text-sm font-bold text-white light:text-slate-900">Page tokens</legend>
            <p className="text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-600">Every tool reads these. Change one and the whole page follows.</p>
            {Object.entries(puckConfig.root?.fields || {}).map(([name, field]) => <FieldControl key={name} name={name} field={field} value={data?.root?.props?.[name] ?? puckConfig.root?.defaultProps?.[name]} onChange={(value, structural) => apply({ ...data, root: { ...(data?.root || {}), props: { ...(data?.root?.props || {}), [name]: value } } }, { structural, group: `root:${name}` })} />)}
          </fieldset>
        </div>
      )}

      {!showStart && mode === 'preview' && (
        <div className="rounded-2xl border border-white/10 light:border-slate-200 bg-surface-panel light:bg-white overflow-hidden">
          <div className="border-b border-white/10 light:border-slate-200 px-4 py-3"><h2 className="text-sm font-bold text-white light:text-slate-900">Page preview</h2><p className="mt-1 text-xs text-[#f7f8fa] light:text-slate-600">Visual preview of the current draft. Action buttons are disabled here.</p></div>
          {content.length ? <div className="cvx-mobile-preview overflow-x-hidden pointer-events-none" inert><PuckRender config={puckConfig} data={data} metadata={{ live: liveData || {} }} /></div> : <p className="p-6 text-center text-xs text-[#f7f8fa] light:text-slate-600">No blocks yet. Add one from the Blocks tab.</p>}
        </div>
      )}
      <RemoveBlockDialog
        open={removeOpen}
        blockLabel={selectedBlock ? blockName(selectedBlock) : 'block'}
        areaLabel={selectedZone ? (zones.find((zone) => zone.key === selectedZone)?.label || 'this saved area') : 'the main page'}
        onCancel={cancelRemove}
        onConfirm={confirmRemove}
      />
    </section>
  );
}
