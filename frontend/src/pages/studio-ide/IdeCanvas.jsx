// IdeCanvas.jsx. Studio Canvas. Free placement design tools gathered from the editors creators
// already know: frames, drag, resize and rotate, layers with order, visibility, lock and groups, align and
// distribute, smart guides and rulers (Figma, Penpot), breakpoint sized boards (Framer, Webflow), a full
// properties panel and keyboard shortcuts. Every change is written as the creator's own plain HTML, CSS
// and cover.svg. Boards start empty.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CANVAS_FILE, HTML_START, HTML_END, CSS_START, CSS_END, BOARD_SIZES, FONT_STACKS, readCanvas, writeCanvas, newItem, align, distribute, snap, reorder, duplicate, group, ungroup, withGroups, boundsOf, canvasHtml, canvasCss, canvasSvg, putBlock, removeBlock } from './ideCanvas.js';
import { familyFromFile } from './fontConvert.js';
import { isFontFile } from './ideStyle.js';
import './ideCanvas.css';

const COVER_MARK = '<!-- covex-canvas -->';
const IMG = /\.(png|jpe?g|webp|gif|svg)$/i;
const VID = /\.(mp4|webm)$/i;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' };
const isMod = (e) => e.metaKey || e.ctrlKey;

function Num({ label, value, onChange, step = 1, min, max, unit }) {
  const [v, setV] = useState(String(value));
  useEffect(() => { setV(String(+(+value).toFixed(2))); }, [value]);
  const done = () => { const n = parseFloat(v); if (Number.isFinite(n) && n !== +value) onChange(n); else setV(String(+(+value).toFixed(2))); };
  return (
    <label className="cvs-num" title={label}>
      <span>{label}</span>
      <input type="number" inputMode="decimal" step={step} min={min} max={max} value={v} aria-label={label} onChange={(e) => setV(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } }} />
      {unit ? <em>{unit}</em> : null}
    </label>
  );
}
function Color({ label, value, onChange, allowNone }) {
  return (
    <label className="cvs-color" title={label}>
      <span>{label}</span>
      <input type="color" value={value || '#000000'} aria-label={label} onChange={(e) => onChange(e.target.value)} />
      <code>{value || 'none'}</code>
      {allowNone && value ? <button type="button" className="cvs-mini" onClick={() => onChange('')} aria-label={'No ' + label.toLowerCase()}>None</button> : null}
    </label>
  );
}
function Seg({ label, value, options, onChange }) {
  return (
    <div className="cvs-seg" role="radiogroup" aria-label={label}>
      {options.map(([k, l, icon]) => <button key={k} type="button" role="radio" aria-checked={value === k} aria-label={l} title={l} className={value === k ? 'is-on' : ''} onClick={() => onChange(k)}>{icon || l}</button>)}
    </div>
  );
}
const ic = (d) => <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>;
const I = {
  select: ic(<path d="M5 3l14 8-6 2-2 6L5 3Z" />),
  text: ic(<><path d="M5 6V4h14v2M12 4v16M9 20h6" /></>),
  rect: ic(<rect x="4" y="5" width="16" height="14" rx="2" />),
  ellipse: ic(<ellipse cx="12" cy="12" rx="8" ry="7" />),
  line: ic(<path d="M4 20 20 4" />),
  image: ic(<><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><circle cx="9" cy="10" r="1.8" /><path d="m4 18 5.5-5.5 4 4 2.5-2.5 4.5 4.5" /></>),
  video: ic(<><rect x="3" y="6" width="13" height="12" rx="2" /><path d="m16 10 5-3v10l-5-3" /></>),
  undo: ic(<><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></>),
  redo: ic(<><path d="m15 14 5-5-5-5" /><path d="M20 9H10a6 6 0 0 0 0 12h3" /></>),
  eye: ic(<><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>),
  eyeOff: ic(<><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.5 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.6 0 3-.4 4.3-1" /></>),
  lock: ic(<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>),
  unlock: ic(<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 7.5-2" /></>),
  al: ic(<><path d="M4 3v18" /><rect x="7" y="6" width="10" height="4" rx="1" /><rect x="7" y="14" width="6" height="4" rx="1" /></>),
  ac: ic(<><path d="M12 3v18" /><rect x="6" y="6" width="12" height="4" rx="1" /><rect x="8" y="14" width="8" height="4" rx="1" /></>),
  ar: ic(<><path d="M20 3v18" /><rect x="7" y="6" width="10" height="4" rx="1" /><rect x="11" y="14" width="6" height="4" rx="1" /></>),
  at: ic(<><path d="M3 4h18" /><rect x="6" y="7" width="4" height="10" rx="1" /><rect x="14" y="7" width="4" height="6" rx="1" /></>),
  am: ic(<><path d="M3 12h18" /><rect x="6" y="6" width="4" height="12" rx="1" /><rect x="14" y="8" width="4" height="8" rx="1" /></>),
  ab: ic(<><path d="M3 20h18" /><rect x="6" y="7" width="4" height="10" rx="1" /><rect x="14" y="11" width="4" height="6" rx="1" /></>),
  dh: ic(<><path d="M4 4v16M20 4v16" /><rect x="9" y="8" width="6" height="8" rx="1" /></>),
  dv: ic(<><path d="M4 4h16M4 20h16" /><rect x="8" y="9" width="8" height="6" rx="1" /></>),
};
const TOOLS = [['select', 'Select (V)', 'v'], ['text', 'Text (T)', 't'], ['rect', 'Rectangle (R)', 'r'], ['ellipse', 'Ellipse (O)', 'o'], ['line', 'Line (L)', 'l']];

export default function IdeCanvas({ files, onWrite, setToast, phone, openAssets, openFile }) {
  const fileText = files?.[CANVAS_FILE]?.text;
  const { doc: fileDoc, problem } = useMemo(() => readCanvas(fileText), [fileText]);
  const [boardKey, setBoardKey] = useState('page');
  const [draft, setDraft] = useState(null);
  const doc = draft || fileDoc;
  const board = doc.boards[boardKey];
  const [sel, setSel] = useState([]);
  const [tool, setTool] = useState('select');
  const [pane, setPane] = useState('layers');
  const anySel = sel.length > 0;
  // On a phone, picking something opens its settings under the board; the board stays on top.
  useEffect(() => { if (phone && anySel) setPane('props'); }, [phone, anySel]);
  const [zoom, setZoom] = useState('fit');
  const [rulers, setRulers] = useState(true);
  const [snapOn, setSnapOn] = useState(true);
  const [guides, setGuides] = useState({ x: null, y: null });
  const [marquee, setMarquee] = useState(null);
  const [pickMedia, setPickMedia] = useState('');
  const [hist, setHist] = useState({ past: [], future: [] });
  const stageRef = useRef(null);
  const [stage, setStage] = useState({ w: 800, h: 500 });
  const act = useRef(null);
  const clip = useRef([]);

  useEffect(() => { setSel([]); }, [boardKey]);
  useEffect(() => {
    const el = stageRef.current; if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([e]) => setStage({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  const pad = rulers ? 44 : 24;
  // Right and bottom gutter: room for the outer resize handles of an element at the board edge.
  const gut = phone ? 30 : 22;
  const fit = Math.max(0.05, Math.min((stage.w - pad - gut) / board.w, (stage.h - pad - gut) / board.h));
  const scale = zoom === 'fit' ? fit : +zoom;

  // Media and fonts from the project's assets.
  const assets = useMemo(() => Object.keys(files || {}).filter((p) => p.startsWith('assets/')).sort(), [files]);
  const urls = useRef(new Map());
  const urlOf = (p) => {
    const f = files?.[p]; if (!f) return '';
    const hit = urls.current.get(p); if (hit && hit.f === f) return hit.u;
    let u = '';
    try { const ext = p.split('.').pop().toLowerCase(); u = URL.createObjectURL(new Blob([f.bytes ? f.bytes : (f.text || '')], { type: MIME[ext] || 'application/octet-stream' })); } catch { u = ''; }
    if (hit) URL.revokeObjectURL(hit.u);
    urls.current.set(p, { f, u }); return u;
  };
  useEffect(() => () => { for (const v of urls.current.values()) URL.revokeObjectURL(v.u); }, []);
  const fontFiles = useMemo(() => assets.filter(isFontFile).map((p) => ({ path: p, family: familyFromFile(p) })), [assets]);
  useEffect(() => {
    if (typeof FontFace === 'undefined' || !document.fonts) return undefined;
    const made = [];
    for (const f of fontFiles) { const b = files[f.path]?.bytes; if (!b) continue; try { const ff = new FontFace(f.family, new Uint8Array(b).buffer); ff.load().then(() => document.fonts.add(ff)).catch(() => {}); made.push(ff); } catch { /* bad font */ } }
    return () => { for (const ff of made) try { document.fonts.delete(ff); } catch { /* gone */ } };
  }, [fontFiles, files]);
  const fonts = [...FONT_STACKS, ...fontFiles.map((f) => [f.family + ' (your font)', '"' + f.family + '", ' + FONT_STACKS[0][1]])];

  // Writing: covex-canvas.json is the source; the page block or cover.svg follow.
  const writeOut = useCallback((next) => {
    onWrite(CANVAS_FILE, writeCanvas(next));
    const pg = next.boards.page;
    const html = files['index.html']?.text || '';
    const css = files['style.css']?.text || '';
    const hasBlock = html.includes(HTML_START);
    if (pg.items.length || hasBlock) {
      const used = fontFiles.filter((f) => pg.items.some((i) => i.type === 'text' && i.font.includes('"' + f.family + '"')));
      const nh = putBlock(html, HTML_START, HTML_END, canvasHtml(pg), 'body');
      const nc = putBlock(css, CSS_START, CSS_END, canvasCss(pg, used), 'end');
      if (nh !== html) onWrite('index.html', nh);
      if (nc !== css) onWrite('style.css', nc);
    }
    const cv = next.boards.cover;
    const cur = files['cover.svg']?.text;
    if (cv.items.length && (cur == null || cur.includes(COVER_MARK))) {
      const svg = canvasSvg(cv).replace(/(<svg[^>]*>)/, '$1' + COVER_MARK);
      if (svg !== cur) onWrite('cover.svg', svg);
    }
  }, [files, onWrite, fontFiles]);
  const commit = useCallback((next) => {
    setHist((h) => ({ past: [...h.past.slice(-99), writeCanvas(fileDoc)], future: [] }));
    setDraft(null);
    writeOut(next);
  }, [fileDoc, writeOut]);
  const setBoard = (patch, live) => { const next = { ...doc, boards: { ...doc.boards, [boardKey]: { ...board, ...patch } } }; if (live) setDraft(next); else commit(next); };
  const setItems = (items, live) => setBoard({ items }, live);
  const patchSel = (patch) => setItems(board.items.map((i) => (sel.includes(i.id) ? { ...i, ...(typeof patch === 'function' ? patch(i) : patch) } : i)));
  const undo = () => { if (!hist.past.length) return; const prev = hist.past[hist.past.length - 1]; setHist((h) => ({ past: h.past.slice(0, -1), future: [writeCanvas(fileDoc), ...h.future] })); writeOut(readCanvas(prev).doc); };
  const redo = () => { if (!hist.future.length) return; const nx = hist.future[0]; setHist((h) => ({ past: [...h.past, writeCanvas(fileDoc)], future: h.future.slice(1) })); writeOut(readCanvas(nx).doc); };

  const chosen = board.items.filter((i) => sel.includes(i.id));
  const one = chosen.length === 1 ? chosen[0] : null;
  const toBoard = (e) => { const r = stageRef.current.querySelector('.cvs-board').getBoundingClientRect(); return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale }; };

  // Pointer work: move, resize, rotate, draw and marquee.
  const onItemDown = (e, it) => {
    if (tool !== 'select' || e.button > 0) return;
    e.stopPropagation(); stageRef.current?.focus({ preventScroll: true });
    let ids = sel;
    if (e.shiftKey) ids = sel.includes(it.id) ? sel.filter((x) => x !== it.id) : [...sel, it.id];
    else if (!sel.includes(it.id)) ids = [it.id];
    ids = withGroups(board.items, ids);
    setSel(ids);
    if (it.locked) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    act.current = { kind: 'move', p: toBoard(e), start: board.items.filter((i) => ids.includes(i.id) && !i.locked).map((i) => ({ ...i })), ids };
  };
  const onHandle = (e, h) => {
    e.stopPropagation(); e.currentTarget.setPointerCapture?.(e.pointerId);
    act.current = { kind: h === 'rot' ? 'rot' : 'size', h, p: toBoard(e), it: { ...one } };
  };
  const onStageDown = (e) => {
    if (e.button > 0) return;
    stageRef.current?.focus({ preventScroll: true });
    const p = toBoard(e);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (tool !== 'select') { const it = newItem(tool, board, { x: Math.round(p.x), y: Math.round(p.y), w: 1, h: tool === 'line' ? 4 : 1 }); act.current = { kind: 'draw', p, it }; setDraft({ ...doc, boards: { ...doc.boards, [boardKey]: { ...board, items: [...board.items, it] } } }); return; }
    if (!e.shiftKey) setSel([]);
    act.current = { kind: 'marquee', p, base: e.shiftKey ? sel : [] };
    setMarquee({ x: p.x, y: p.y, w: 0, h: 0 });
  };
  const onMove = (e) => {
    const a = act.current; if (!a) return;
    const p = toBoard(e); let dx = p.x - a.p.x; let dy = p.y - a.p.y;
    if (a.kind === 'move') {
      const B = boundsOf(a.start);
      let gx = null; let gy = null;
      if (snapOn && !e.altKey) { const s = snap({ ...B, x: B.x + dx, y: B.y + dy }, board.items.filter((i) => !a.ids.includes(i.id) && !i.hidden), board, 6 / scale); dx = s.x - B.x; dy = s.y - B.y; gx = s.guides.x; gy = s.guides.y; }
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      // Keep a piece of the selection on the board (24 screen px, or all of it when smaller), so
      // it can always be grabbed again and its handles stay in reach.
      const kx = Math.min(B.w, 24 / scale); const ky = Math.min(B.h, 24 / scale);
      if (B.x + B.w >= kx && B.x <= board.w - kx) dx = Math.min(Math.max(dx, kx - B.w - B.x), board.w - kx - B.x);
      if (B.y + B.h >= ky && B.y <= board.h - ky) dy = Math.min(Math.max(dy, ky - B.h - B.y), board.h - ky - B.y);
      setGuides({ x: gx, y: gy });
      const at = Object.fromEntries(a.start.map((i) => [i.id, i]));
      setItems(board.items.map((i) => (at[i.id] ? { ...i, x: Math.round(at[i.id].x + dx), y: Math.round(at[i.id].y + dy) } : i)), true);
    } else if (a.kind === 'size') {
      const o = a.it; let { x, y, w, h } = o; const H = a.h;
      if (H.includes('e')) w = Math.max(4, o.w + dx); if (H.includes('s')) h = Math.max(4, o.h + dy);
      if (H.includes('w')) { w = Math.max(4, o.w - dx); x = o.x + o.w - w; }
      if (H.includes('n')) { h = Math.max(4, o.h - dy); y = o.y + o.h - h; }
      if (e.shiftKey && H.length === 2) { const k = Math.max(w / o.w, h / o.h); const nw = o.w * k; const nh = o.h * k; if (H.includes('w')) x = o.x + o.w - nw; if (H.includes('n')) y = o.y + o.h - nh; w = nw; h = nh; }
      setItems(board.items.map((i) => (i.id === o.id ? { ...i, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) } : i)), true);
    } else if (a.kind === 'rot') {
      const o = a.it; let deg = (Math.atan2(p.y - (o.y + o.h / 2), p.x - (o.x + o.w / 2)) * 180) / Math.PI + 90;
      if (e.shiftKey) deg = Math.round(deg / 15) * 15;
      setItems(board.items.map((i) => (i.id === o.id ? { ...i, r: Math.round(((deg % 360) + 360) % 360) } : i)), true);
    } else if (a.kind === 'draw') {
      const o = a.it; const x = Math.min(a.p.x, p.x); const y = Math.min(a.p.y, p.y);
      let w = Math.abs(dx); let h = o.type === 'line' ? 4 : Math.abs(dy);
      if (e.shiftKey && o.type !== 'line') { w = h = Math.max(w, h); }
      const items = board.items.filter((i) => i.id !== o.id);
      setDraft({ ...doc, boards: { ...doc.boards, [boardKey]: { ...board, items: [...items, { ...o, x: Math.round(x), y: Math.round(y), w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) }] } } });
    } else if (a.kind === 'marquee') {
      const m = { x: Math.min(a.p.x, p.x), y: Math.min(a.p.y, p.y), w: Math.abs(dx), h: Math.abs(dy) };
      setMarquee(m);
      const hit = board.items.filter((i) => !i.hidden && !i.locked && i.x < m.x + m.w && i.x + i.w > m.x && i.y < m.y + m.h && i.y + i.h > m.y).map((i) => i.id);
      setSel(withGroups(board.items, [...new Set([...a.base, ...hit])]));
    }
  };
  const onUp = () => {
    const a = act.current; act.current = null; setGuides({ x: null, y: null }); setMarquee(null);
    if (!a) return;
    if (a.kind === 'draw') {
      let it = (draft?.boards[boardKey].items || []).find((i) => i.id === a.it.id) || a.it;
      if (it.w < 8 && it.h < 8) { const d = newItem(it.type, board); it = { ...d, id: it.id, x: Math.round(a.p.x - d.w / 2), y: Math.round(a.p.y - d.h / 2) }; }
      const items = board.items.filter((i) => i.id !== it.id);
      setTool('select'); setSel([it.id]);
      commit({ ...doc, boards: { ...doc.boards, [boardKey]: { ...board, items: [...items, it] } } });
      return;
    }
    if (draft) commit(draft);
  };

  const addMedia = (type, src) => {
    setPickMedia('');
    const place = (w0, h0) => { const k = Math.min(1, (board.w * 0.5) / w0, (board.h * 0.6) / h0); const it = newItem(type, board, { src, w: Math.round(w0 * k), h: Math.round(h0 * k), name: src.split('/').pop() }); it.x = Math.round((board.w - it.w) / 2); it.y = Math.round((board.h - it.h) / 2); setItems([...board.items, it]); setSel([it.id]); };
    if (type === 'image' && typeof Image !== 'undefined') { const im = new Image(); im.onload = () => place(im.naturalWidth || 800, im.naturalHeight || 600); im.onerror = () => place(800, 600); im.src = urlOf(src); } else place(1280, 720);
  };

  const onKey = (e) => {
    const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
    const k = e.key.toLowerCase();
    if (isMod(e) && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (isMod(e) && k === 'y') { e.preventDefault(); redo(); return; }
    if (isMod(e) && k === 'a') { e.preventDefault(); setSel(board.items.filter((i) => !i.hidden && !i.locked).map((i) => i.id)); return; }
    if (isMod(e) && k === 'd') { e.preventDefault(); if (sel.length) { const r = duplicate(board.items, sel); setItems(r.items); setSel(r.ids); } return; }
    if (isMod(e) && k === 'c') { clip.current = chosen.map((i) => ({ ...i })); return; }
    if (isMod(e) && k === 'v') { if (clip.current.length) { e.preventDefault(); const base = { items: [...board.items, ...clip.current.map((i) => ({ ...i, id: 'tmp' + i.id }))] }; const r = duplicate(base.items, base.items.filter((i) => i.id.startsWith('tmp')).map((i) => i.id)); const items = r.items.filter((i) => !i.id.startsWith('tmp')); setItems(items); setSel(r.ids); } return; }
    if (isMod(e) && k === 'g') { e.preventDefault(); setItems(e.shiftKey ? ungroup(board.items, sel) : group(board.items, sel)); return; }
    if (k === 'escape') { setSel([]); setTool('select'); return; }
    if ((k === 'delete' || k === 'backspace') && sel.length) { e.preventDefault(); setItems(board.items.filter((i) => !sel.includes(i.id) || i.locked)); setSel([]); return; }
    if (k.startsWith('arrow') && sel.length) {
      e.preventDefault(); const s = e.shiftKey ? 10 : 1;
      const d = { arrowleft: [-s, 0], arrowright: [s, 0], arrowup: [0, -s], arrowdown: [0, s] }[k];
      patchSel((i) => (i.locked ? {} : { x: i.x + d[0], y: i.y + d[1] })); return;
    }
    if (k === ']' && sel.length) { setItems(reorder(board.items, sel, isMod(e) ? 'top' : 'up')); return; }
    if (k === '[' && sel.length) { setItems(reorder(board.items, sel, isMod(e) ? 'bottom' : 'down')); return; }
    if (!isMod(e) && !e.altKey) { const tl = TOOLS.find((x) => x[2] === k); if (tl) { setTool(tl[0]); return; } }
    if (!isMod(e) && (k === '0' || k === '1')) setZoom(k === '1' ? '1' : 'fit');
  };

  const label = (i) => i.name || (i.type === 'text' ? String(i.text).split('\n')[0].slice(0, 28) || 'Text' : i.type === 'image' || i.type === 'video' ? (i.src || '').split('/').pop() || i.type : { rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line' }[i.type] || i.type);

  const itemStyle = (i) => {
    const s = { left: i.x, top: i.y, width: i.w, height: i.h, transform: i.r ? 'rotate(' + i.r + 'deg)' : undefined, opacity: i.hidden ? 0.15 : i.opacity, boxSizing: 'border-box' };
    if (i.type !== 'image' && i.type !== 'video' && (i.type !== 'text' || i.fill)) s.background = i.fill && i.fill2 ? 'linear-gradient(' + i.angle + 'deg, ' + i.fill + ', ' + i.fill2 + ')' : i.fill || 'transparent';
    if (i.strokeW) s.border = i.strokeW + 'px solid ' + i.stroke;
    s.borderRadius = i.type === 'ellipse' ? '50%' : i.radius || undefined;
    if (i.shadow) s.boxShadow = '0 ' + i.shadow / 3 + 'px ' + i.shadow + 'px rgba(0,0,0,.45)';
    if (i.blur) s.filter = 'blur(' + i.blur + 'px)';
    if (i.pad) s.padding = i.pad;
    if (i.type === 'text') Object.assign(s, { display: 'flex', flexDirection: 'column', justifyContent: { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[i.valign], fontFamily: i.font, fontSize: i.size, fontWeight: i.weight, lineHeight: i.lh, color: i.color, textAlign: i.align, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', letterSpacing: i.ls || undefined, fontStyle: i.italic ? 'italic' : undefined, textTransform: i.upper ? 'uppercase' : undefined, textDecoration: i.underline ? 'underline' : undefined });
    return s;
  };
  const bgStyle = () => { const b = board.bg; const L = []; if (b.image) L.push('url("' + urlOf(b.image) + '") center / ' + b.fit + ' no-repeat'); if (b.color2) L.push('linear-gradient(' + b.angle + 'deg, ' + b.color + ', ' + b.color2 + ')'); return { background: (L.length ? L.join(', ') + ', ' : '') + b.color }; };

  const step = scale > 0.6 ? 100 : scale > 0.25 ? 200 : 500;
  const ticks = (n) => Array.from({ length: Math.floor(n / step) + 1 }, (_, k) => k * step);
  const sb = one ? one : chosen.length ? boundsOf(chosen) : null;
  // The selection frame is drawn inside the board plus the visible gutter around it, so the outer
  // handles of an element partly off the board stay on screen and reachable. Handles work by
  // pointer distance, so a handle drawn at the gutter edge resizes the real edge the same way.
  const hsPx = phone ? 18 : 10; const rotPx = phone ? 20 : 12;
  const span = (a, len, lo, hi, min) => { let s0 = Math.max(a, lo); let e0 = Math.min(a + len, hi); if (e0 - s0 < min) { if (a + len <= lo + min) { s0 = lo; e0 = lo + min; } else { e0 = hi; s0 = hi - min; } } return [s0, e0 - s0]; };
  const view = (() => {
    if (!sb) return null;
    const mL = Math.max(0, (pad - hsPx - 4) / scale); const mR = Math.max(0, (gut - hsPx - 4) / scale);
    if (one?.r) {
      // A turned element keeps its turned frame while every corner and the rotate handle stay in
      // reach. Once one would leave the visible gutter, the frame becomes the upright bounds of the
      // turned element, cut to the gutter like any other (handles resize along the board axes, which
      // is how resizing a turned element works anyway).
      const a = (one.r * Math.PI) / 180; const c = Math.cos(a); const sn = Math.sin(a);
      const cx = sb.x + sb.w / 2; const cy = sb.y + sb.h / 2;
      const at = (u, v) => [cx + u * c - v * sn, cy + u * sn + v * c];
      const pts = [at(-sb.w / 2, -sb.h / 2), at(sb.w / 2, -sb.h / 2), at(sb.w / 2, sb.h / 2), at(-sb.w / 2, sb.h / 2), at(0, -sb.h / 2 - 28 / scale)];
      if (pts.every(([px, py]) => px >= -mL && px <= board.w + mR && py >= -mL && py <= board.h + mR)) return { ...sb, cut: false, turned: true };
      // Cut: frame the turned element's upright bounds, so the frame still surrounds what shows.
      const xs = pts.slice(0, 4).map((q) => q[0]); const ys = pts.slice(0, 4).map((q) => q[1]);
      const bx = Math.min(...xs); const by = Math.min(...ys);
      const [x, w] = span(bx, Math.max(...xs) - bx, -mL, board.w + mR, 8 / scale); const [y, h] = span(by, Math.max(...ys) - by, -mL, board.h + mR, 8 / scale);
      return { x, y, w, h, cut: true };
    }
    const [x, w] = span(sb.x, sb.w, -mL, board.w + mR, 8 / scale); const [y, h] = span(sb.y, sb.h, -mL, board.h + mR, 8 / scale);
    return { x, y, w, h, cut: Math.abs(x - sb.x) > 0.5 || Math.abs(y - sb.y) > 0.5 || Math.abs(w - sb.w) > 0.5 || Math.abs(h - sb.h) > 0.5 };
  })();
  const roomTop = view ? view.y * scale + pad : 0;
  const roomBottom = view ? (board.h - view.y - view.h) * scale + gut : 0;
  const rotAt = !view || view.turned ? 'top' : roomTop >= 28 + rotPx / 2 + 2 ? 'top' : roomBottom >= 28 + rotPx / 2 + 2 ? 'bottom' : 'inside';
  const labelGap = rotAt === 'bottom' ? 28 + rotPx / 2 + (phone ? 12 : 10) : (phone ? 26 : 18);
  const labelShown = view ? roomBottom >= labelGap + (phone ? 22 : 18) : false;
  const imgs = assets.filter((p) => IMG.test(p)); const vids = assets.filter((p) => VID.test(p));
  const coverBlocked = boardKey === 'cover' && board.items.length > 0 && files['cover.svg'] && !String(files['cover.svg'].text || '').includes(COVER_MARK);

  const stageView = (
    <div className="cvs-stage-wrap">
      <div ref={stageRef} className={'cvs-stage' + (tool !== 'select' ? ' is-drawing' : '')} tabIndex={0} aria-label="Canvas. Arrow keys move, Delete removes, V T R O L pick a tool." onKeyDown={onKey} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <div className="cvs-scroll" style={{ padding: pad + 'px ' + gut + 'px ' + gut + 'px ' + pad + 'px' }}>
          <div className="cvs-board-box" style={{ width: board.w * scale, height: board.h * scale }}>
            {rulers ? <div className="cvs-ruler is-x" aria-hidden="true">{ticks(board.w).map((t) => <span key={t} style={{ left: t * scale }}>{t}</span>)}</div> : null}
            {rulers ? <div className="cvs-ruler is-y" aria-hidden="true">{ticks(board.h).map((t) => <span key={t} style={{ top: t * scale }}>{t}</span>)}</div> : null}
            <div className="cvs-board" data-testid="cvs-board" style={{ width: board.w, height: board.h, transform: 'scale(' + scale + ')', ...bgStyle() }} onPointerDown={onStageDown}>
              {board.items.map((i) => (
                <div key={i.id} className={'cvs-item is-' + i.type + (sel.includes(i.id) ? ' is-sel' : '') + (i.locked ? ' is-locked' : '')} style={itemStyle(i)} onPointerDown={(e) => onItemDown(e, i)} data-testid="cvs-item" data-id={i.id}>
                  {i.type === 'text' ? <span>{i.text}</span> : null}
                  {i.type === 'image' && i.src ? <img src={urlOf(i.src)} alt="" draggable="false" style={{ width: '100%', height: '100%', objectFit: i.fit, display: 'block', borderRadius: 'inherit' }} /> : null}
                  {i.type === 'video' ? <div className="cvs-video">{I.video}<span>{(i.src || 'video').split('/').pop()}</span></div> : null}
                </div>
              ))}
              {guides.x != null ? <div className="cvs-guide is-x" style={{ left: guides.x, borderLeftWidth: 1 / scale }} /> : null}
              {guides.y != null ? <div className="cvs-guide is-y" style={{ top: guides.y, borderTopWidth: 1 / scale }} /> : null}
              {marquee ? <div className="cvs-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h, borderWidth: 1 / scale }} /> : null}
            </div>
            <div className="cvs-sel-layer" data-testid="cvs-sel-layer" style={{ width: board.w, height: board.h, transform: 'scale(' + scale + ')' }}>
                {view ? (
                  <div className={'cvs-selbox' + (view.cut ? ' is-cut' : '')} data-cut={view.cut ? 'true' : undefined} style={{ left: view.x, top: view.y, width: view.w, height: view.h, transform: view.turned ? 'rotate(' + one.r + 'deg)' : undefined, outlineWidth: 1.5 / scale }}>
                    {one && !one.locked ? ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((h) => <span key={h} className={'cvs-h is-' + h} style={{ width: hsPx / scale, height: hsPx / scale, borderWidth: 1.5 / scale }} onPointerDown={(e) => onHandle(e, h)} />) : null}
                    {one && !one.locked ? <span className="cvs-h is-rot" title="Rotate. Hold Shift for 15 degree steps." style={{ width: rotPx / scale, height: rotPx / scale, top: rotAt === 'top' ? -28 / scale : rotAt === 'bottom' ? view.h + 28 / scale : (rotPx / 2 + 6) / scale, borderWidth: 1.5 / scale }} onPointerDown={(e) => onHandle(e, 'rot')} /> : null}
                    {labelShown ? <span className="cvs-size" style={{ fontSize: 11 / scale, bottom: -(labelGap + 18) / scale, padding: (2 / scale) + 'px ' + (6 / scale) + 'px', borderRadius: 4 / scale }}>{Math.round(sb.w)} by {Math.round(sb.h)}</span> : null}
                  </div>
                ) : null}
            </div>
          </div>
        </div>
        {!board.items.length ? <p className="cvs-hint" data-testid="cvs-empty">This board is empty. Pick Text, a shape, an image or a video above, then click or drag on the board. Everything you place is written into your own code.</p> : null}
      </div>
    </div>
  );

  const layers = (
    <aside className="cvs-layers" aria-label="Layers">
      <p className="cvs-h4">Layers</p>
      {board.items.length ? (
        <ul className="cvs-layer-list">
          {[...board.items].reverse().map((i) => (
            <li key={i.id} className={sel.includes(i.id) ? 'is-sel' : ''}>
              <button type="button" className="cvs-layer-name" onClick={(e) => setSel(e.shiftKey ? (sel.includes(i.id) ? sel.filter((x) => x !== i.id) : [...sel, i.id]) : withGroups(board.items, [i.id]))} title={label(i)}>
                <span className="cvs-layer-ic">{I[i.type] || I.rect}</span>{i.group ? <span className="cvs-layer-g" title="In a group">G</span> : null}<span className="cvs-layer-t">{label(i)}</span>
              </button>
              <button type="button" className="cvs-mini-ic" aria-label={(i.hidden ? 'Show ' : 'Hide ') + label(i)} onClick={() => setItems(board.items.map((x) => (x.id === i.id ? { ...x, hidden: !x.hidden } : x)))}>{i.hidden ? I.eyeOff : I.eye}</button>
              <button type="button" className="cvs-mini-ic" aria-label={(i.locked ? 'Unlock ' : 'Lock ') + label(i)} onClick={() => setItems(board.items.map((x) => (x.id === i.id ? { ...x, locked: !x.locked } : x)))}>{i.locked ? I.lock : I.unlock}</button>
            </li>
          ))}
        </ul>
      ) : <p className="cvs-fine">Layers appear here as you place things. The top of the list draws in front.</p>}
    </aside>
  );

  const fontVal = one?.type === 'text' ? (fonts.find((f) => f[1] === one.font)?.[1] || one.font) : '';
  const props = (
    <aside className="cvs-props" aria-label="Properties" data-testid="cvs-props">
      {chosen.length ? (<>
        <p className="cvs-h4">{one ? label(one) : chosen.length + ' selected'}</p>
        <div className="cvs-sec">
          <p className="cvs-h5">Align</p>
          <div className="cvs-iconrow">
            {[['left', 'Align left', I.al], ['hcenter', 'Align centers across', I.ac], ['right', 'Align right', I.ar], ['top', 'Align top', I.at], ['vcenter', 'Align middles', I.am], ['bottom', 'Align bottom', I.ab]].map(([k, l, g]) => <button key={k} type="button" className="cvs-mini-ic" aria-label={l} title={l + (chosen.length === 1 ? ' of the board' : '')} onClick={() => setItems(align(board.items, sel, k, board))}>{g}</button>)}
            <button type="button" className="cvs-mini-ic" aria-label="Distribute across" title="Even gaps across, 3 or more" disabled={chosen.length < 3} onClick={() => setItems(distribute(board.items, sel, 'x'))}>{I.dh}</button>
            <button type="button" className="cvs-mini-ic" aria-label="Distribute down" title="Even gaps down, 3 or more" disabled={chosen.length < 3} onClick={() => setItems(distribute(board.items, sel, 'y'))}>{I.dv}</button>
          </div>
        </div>
        {one ? (
          <div className="cvs-sec cvs-grid2">
            <Num label="X" value={one.x} onChange={(v) => patchSel({ x: Math.round(v) })} />
            <Num label="Y" value={one.y} onChange={(v) => patchSel({ y: Math.round(v) })} />
            <Num label="W" value={one.w} min={1} onChange={(v) => patchSel({ w: Math.max(1, Math.round(v)) })} />
            <Num label="H" value={one.h} min={1} onChange={(v) => patchSel({ h: Math.max(1, Math.round(v)) })} />
            <Num label="Turn" unit="deg" value={one.r} onChange={(v) => patchSel({ r: ((Math.round(v) % 360) + 360) % 360 })} />
            <Num label="Radius" value={one.radius} min={0} onChange={(v) => patchSel({ radius: Math.max(0, v) })} />
          </div>
        ) : null}
        <div className="cvs-sec">
          <p className="cvs-h5">Arrange</p>
          <div className="cvs-btnrow">
            <button type="button" className="cvs-btn" onClick={() => setItems(reorder(board.items, sel, 'top'))}>To front</button>
            <button type="button" className="cvs-btn" onClick={() => setItems(reorder(board.items, sel, 'up'))}>Forward</button>
            <button type="button" className="cvs-btn" onClick={() => setItems(reorder(board.items, sel, 'down'))}>Backward</button>
            <button type="button" className="cvs-btn" onClick={() => setItems(reorder(board.items, sel, 'bottom'))}>To back</button>
            {chosen.length > 1 ? <button type="button" className="cvs-btn" onClick={() => setItems(group(board.items, sel))}>Group</button> : null}
            {chosen.some((i) => i.group) ? <button type="button" className="cvs-btn" onClick={() => setItems(ungroup(board.items, sel))}>Ungroup</button> : null}
            <button type="button" className="cvs-btn" onClick={() => { const r = duplicate(board.items, sel); setItems(r.items); setSel(r.ids); }}>Duplicate</button>
            <button type="button" className="cvs-btn is-danger" onClick={() => { setItems(board.items.filter((i) => !sel.includes(i.id))); setSel([]); }}>Delete</button>
          </div>
        </div>
        <div className="cvs-sec">
          <p className="cvs-h5">Fill and border</p>
          <Color label="Fill" value={one ? one.fill : chosen[0].fill} allowNone onChange={(v) => patchSel({ fill: v })} />
          <Color label="Blend to" value={one ? one.fill2 : chosen[0].fill2} allowNone onChange={(v) => patchSel({ fill2: v })} />
          {(one ? one.fill2 : chosen[0].fill2) ? <Num label="Angle" unit="deg" value={one ? one.angle : chosen[0].angle} onChange={(v) => patchSel({ angle: v })} /> : null}
          <Num label="Border" value={one ? one.strokeW : chosen[0].strokeW} min={0} onChange={(v) => patchSel({ strokeW: Math.max(0, v) })} />{(one ? one.strokeW : chosen[0].strokeW) ? <Color label="Border color" value={one ? one.stroke : chosen[0].stroke} onChange={(v) => patchSel({ stroke: v })} /> : null}
        </div>
        <div className="cvs-sec">
          <p className="cvs-h5">Effects</p>
          <label className="cvs-range"><span>Opacity</span><input type="range" min="0" max="1" step="0.01" value={one ? one.opacity : chosen[0].opacity} onChange={(e) => patchSel({ opacity: +e.target.value })} aria-label="Opacity" /><em>{Math.round((one ? one.opacity : chosen[0].opacity) * 100)}%</em></label>
          <div className="cvs-grid2"><Num label="Shadow" value={one ? one.shadow : chosen[0].shadow} min={0} onChange={(v) => patchSel({ shadow: Math.max(0, v) })} /><Num label="Blur" value={one ? one.blur : chosen[0].blur} min={0} onChange={(v) => patchSel({ blur: Math.max(0, v) })} /></div>
          {(one ? one.shadow : chosen[0].shadow) ? <Color label="Shadow color" value={one ? one.shadowColor : chosen[0].shadowColor} onChange={(v) => patchSel({ shadowColor: v })} /> : null}
          <Num label="Padding" value={one ? one.pad : chosen[0].pad} min={0} onChange={(v) => patchSel({ pad: Math.max(0, v) })} />
        </div>
        {one?.type === 'text' ? (
          <div className="cvs-sec">
            <p className="cvs-h5">Text</p>
            <textarea className="cvs-text" rows={3} value={one.text} aria-label="Text" onChange={(e) => setItems(board.items.map((i) => (i.id === one.id ? { ...i, text: e.target.value } : i)), true)} onBlur={() => { if (draft) commit(draft); }} />
            <label className="cvs-sel"><span>Font</span><select value={fontVal} aria-label="Font" onChange={(e) => patchSel({ font: e.target.value })}>{fonts.map(([l, v]) => <option key={l} value={v}>{l}</option>)}{fonts.some((f) => f[1] === fontVal) ? null : <option value={fontVal}>Custom</option>}</select></label>
            <div className="cvs-grid2">
              <Num label="Size" value={one.size} min={4} onChange={(v) => patchSel({ size: Math.max(4, v) })} />
              <label className="cvs-sel"><span>Weight</span><select value={one.weight} aria-label="Weight" onChange={(e) => patchSel({ weight: +e.target.value })}>{[100, 200, 300, 400, 500, 600, 700, 800, 900].map((w) => <option key={w} value={w}>{w}</option>)}</select></label>
              <Num label="Line" value={one.lh} step={0.05} min={0.5} onChange={(v) => patchSel({ lh: v })} />
              <Num label="Spacing" value={one.ls} step={0.5} onChange={(v) => patchSel({ ls: v })} />
            </div>
            <Color label="Color" value={one.color} onChange={(v) => patchSel({ color: v })} />
            <Seg label="Text align" value={one.align} onChange={(v) => patchSel({ align: v })} options={[['left', 'Left'], ['center', 'Center'], ['right', 'Right'], ['justify', 'Justify']]} />
            <Seg label="Vertical align" value={one.valign} onChange={(v) => patchSel({ valign: v })} options={[['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']]} />
            <div className="cvs-checks">
              <label><input type="checkbox" checked={one.italic} onChange={(e) => patchSel({ italic: e.target.checked })} /> Italic</label>
              <label><input type="checkbox" checked={one.upper} onChange={(e) => patchSel({ upper: e.target.checked })} /> Capitals</label>
              <label><input type="checkbox" checked={one.underline} onChange={(e) => patchSel({ underline: e.target.checked })} /> Underline</label>
            </div>
          </div>
        ) : null}
        {one && (one.type === 'image' || one.type === 'video') ? (
          <div className="cvs-sec">
            <p className="cvs-h5">{one.type === 'image' ? 'Image' : 'Video'}</p>
            <label className="cvs-sel"><span>File</span><select value={one.src} aria-label="File" onChange={(e) => patchSel({ src: e.target.value })}>{(one.type === 'image' ? imgs : vids).map((p) => <option key={p} value={p}>{p.replace(/^assets\//, '')}</option>)}</select></label>
            <Seg label="Fit" value={one.fit} onChange={(v) => patchSel({ fit: v })} options={[['cover', 'Fill'], ['contain', 'Whole']]} />
            {one.type === 'image' ? <label className="cvs-sel"><span>Alt text</span><input value={one.alt} aria-label="Alt text" placeholder="What the image shows" onChange={(e) => patchSel({ alt: e.target.value })} /></label> : <p className="cvs-fine">Plays muted on a loop, like a moving background. Covers are still images, so a video shows on the page only.</p>}
          </div>
        ) : null}
        {one && boardKey === 'page' ? (
          <div className="cvs-sec">
            <p className="cvs-h5">Link</p>
            <label className="cvs-sel"><span>Opens</span><input value={one.link} aria-label="Link" placeholder="rules.html or https://" onChange={(e) => patchSel({ link: e.target.value.trim() })} /></label>
          </div>
        ) : null}
        <div className="cvs-sec"><label className="cvs-sel"><span>Layer name</span><input value={one ? one.name : ''} disabled={!one} aria-label="Layer name" placeholder={one ? label(one) : ''} onChange={(e) => patchSel({ name: e.target.value })} /></label></div>
      </>) : (<>
        <p className="cvs-h4">{boardKey === 'page' ? 'Page board' : 'Cover board'}</p>
        <div className="cvs-sec">
          <p className="cvs-h5">Size</p>
          <label className="cvs-sel"><span>Device</span><select aria-label="Board size" value={(BOARD_SIZES.find((s) => s[2] === board.w && s[3] === board.h) || ['custom'])[0]} onChange={(e) => { const s = BOARD_SIZES.find((x) => x[0] === e.target.value); if (s) setBoard({ w: s[2], h: s[3] }); }}>{BOARD_SIZES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}<option value="custom">Your own size</option></select></label>
          <div className="cvs-grid2"><Num label="W" value={board.w} min={100} onChange={(v) => setBoard({ w: Math.round(Math.max(100, v)) })} /><Num label="H" value={board.h} min={100} onChange={(v) => setBoard({ h: Math.round(Math.max(100, v)) })} /></div>
          {boardKey === 'cover' ? <p className="cvs-fine">Covers are 1600 by 900. Keep this size so the card is never cut off.</p> : <p className="cvs-fine">The board scales to every screen with its proportions kept, so nothing overlaps. Use a Phone board for a phone first page.</p>}
        </div>
        <div className="cvs-sec">
          <p className="cvs-h5">Background</p>
          <Color label="Color" value={board.bg.color} onChange={(v) => setBoard({ bg: { ...board.bg, color: v } })} />
          <Color label="Blend to" value={board.bg.color2} allowNone onChange={(v) => setBoard({ bg: { ...board.bg, color2: v } })} />
          {board.bg.color2 ? <Num label="Angle" unit="deg" value={board.bg.angle} onChange={(v) => setBoard({ bg: { ...board.bg, angle: v } })} /> : null}
          <label className="cvs-sel"><span>Image</span><select aria-label="Background image" value={board.bg.image} onChange={(e) => setBoard({ bg: { ...board.bg, image: e.target.value } })}><option value="">None</option>{imgs.map((p) => <option key={p} value={p}>{p.replace(/^assets\//, '')}</option>)}</select></label>
          {board.bg.image ? <Seg label="Image fit" value={board.bg.fit} onChange={(v) => setBoard({ bg: { ...board.bg, fit: v } })} options={[['cover', 'Fill'], ['contain', 'Whole']]} /> : null}
          {boardKey === 'page' ? <Num label="Space around" value={board.space} min={0} onChange={(v) => setBoard({ space: Math.max(0, v) })} /> : null}
        </div>
        <div className="cvs-sec">
          <p className="cvs-h5">Where it goes</p>
          {boardKey === 'page'
            ? <p className="cvs-fine">Written into index.html and style.css between covex-canvas markers, as plain HTML and CSS you can read and change. The layout lives in {CANVAS_FILE}.</p>
            : <p className="cvs-fine">Written to cover.svg. In Deploy, turn on Draw the cover from cover.svg.</p>}
          <div className="cvs-btnrow">
            <button type="button" className="cvs-btn" onClick={() => openFile?.(boardKey === 'page' ? 'index.html' : 'cover.svg')}>Open the code</button>
            {boardKey === 'page' && (files['index.html']?.text || '').includes(HTML_START) ? <button type="button" className="cvs-btn" onClick={() => { if (typeof window !== 'undefined' && !window.confirm('Take the design off the page? The board stays here and can be written again.')) return; onWrite('index.html', removeBlock(files['index.html']?.text || '', HTML_START, HTML_END)); onWrite('style.css', removeBlock(files['style.css']?.text || '', CSS_START, CSS_END)); setToast?.('Took the design off the page. The board is kept.'); }}>Take off the page</button> : null}
            {board.items.length ? <button type="button" className="cvs-btn is-danger" onClick={() => { if (typeof window !== 'undefined' && !window.confirm('Clear this board? Undo brings it back.')) return; setItems([]); }}>Clear board</button> : null}
          </div>
          {coverBlocked ? <button type="button" className="cvs-btn" onClick={() => { if (typeof window !== 'undefined' && !window.confirm('Replace your own cover.svg with this board?')) return; onWrite('cover.svg', canvasSvg(board).replace(/(<svg[^>]*>)/, '$1' + COVER_MARK)); }}>Replace cover.svg with this board</button> : null}
        </div>
      </>)}
    </aside>
  );

  return (
    <div className={'cvs-root' + (phone ? ' is-phone' : '')} data-testid="ide-canvas">
      <div className="cvs-bar" role="toolbar" aria-label="Canvas tools">
        <Seg label="Board" value={boardKey} onChange={setBoardKey} options={[['page', 'Page'], ['cover', 'Cover']]} />
        <span className="cvs-sep" />
        <div className="cvs-tools">
          {TOOLS.map(([k, l]) => <button key={k} type="button" className={'cvs-tool' + (tool === k ? ' is-on' : '')} aria-pressed={tool === k} aria-label={l} title={l} onClick={() => setTool(k)} data-testid={'cvs-tool-' + k}>{I[k]}</button>)}
          <button type="button" className={'cvs-tool' + (pickMedia === 'image' ? ' is-on' : '')} aria-label="Image" title="Image from assets" onClick={() => setPickMedia(pickMedia === 'image' ? '' : 'image')}>{I.image}</button>
          {boardKey === 'page' ? <button type="button" className={'cvs-tool' + (pickMedia === 'video' ? ' is-on' : '')} aria-label="Video" title="Video from assets" onClick={() => setPickMedia(pickMedia === 'video' ? '' : 'video')}>{I.video}</button> : null}
        </div>
        <span className="cvs-sep" />
        <button type="button" className="cvs-tool" aria-label="Undo" title="Undo (Ctrl Z)" disabled={!hist.past.length} onClick={undo}>{I.undo}</button>
        <button type="button" className="cvs-tool" aria-label="Redo" title="Redo (Ctrl Shift Z)" disabled={!hist.future.length} onClick={redo}>{I.redo}</button>
        <span className="cvs-grow" />
        <label className="cvs-toggle"><input type="checkbox" checked={snapOn} onChange={(e) => setSnapOn(e.target.checked)} /> Snap</label>
        <label className="cvs-toggle"><input type="checkbox" checked={rulers} onChange={(e) => setRulers(e.target.checked)} /> Rulers</label>
        <Seg label="Zoom" value={zoom} onChange={setZoom} options={[['fit', 'Fit'], ['0.5', '50%'], ['1', '100%']]} />
      </div>
      {pickMedia ? (
        <div className="cvs-media" role="dialog" aria-label={pickMedia === 'image' ? 'Pick an image' : 'Pick a video'}>
          {(pickMedia === 'image' ? imgs : vids).length ? (pickMedia === 'image' ? imgs : vids).map((p) => (
            <button key={p} type="button" className="cvs-media-it" onClick={() => addMedia(pickMedia, p)} title={p}>
              {pickMedia === 'image' ? <img src={urlOf(p)} alt="" /> : <span className="cvs-video">{I.video}</span>}<span>{p.replace(/^assets\//, '')}</span>
            </button>
          )) : <p className="cvs-fine">No {pickMedia === 'image' ? 'images' : 'videos'} in assets yet. <button type="button" className="cvs-link" onClick={() => { setPickMedia(''); openAssets?.(); }}>Upload in Assets</button></p>}
        </div>
      ) : null}
      {problem ? <p className="cvs-err" role="alert">{problem} Fix it in the file, or keep designing to write a fresh one.</p> : null}
      <div className="cvs-body">
        {phone ? null : layers}
        {stageView}
        {phone ? (
          <div className="cvs-pane-tabs" role="tablist" aria-label="Panel under the board">
            <button type="button" role="tab" aria-selected={pane === 'layers'} className={pane === 'layers' ? 'is-on' : ''} onClick={() => setPane('layers')}>Layers{board.items.length ? <span className="cvs-pane-n">{board.items.length}</span> : null}</button>
            <button type="button" role="tab" aria-selected={pane === 'props'} className={pane === 'props' ? 'is-on' : ''} onClick={() => setPane('props')}>{chosen.length ? 'Edit selection' : 'Board'}</button>
          </div>
        ) : null}
        {phone ? (pane === 'props' ? props : layers) : props}
      </div>
    </div>
  );
}
