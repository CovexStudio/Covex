import { WorkspaceSlot } from '../../components/details/WorkspaceDetails.jsx';
// IdeCanvas.jsx. Studio Canvas. Free placement design tools gathered from the editors creators
// already know: frames, drag, resize and rotate, layers with order, visibility, lock and groups, align and
// distribute, smart guides and rulers (Figma, Penpot), breakpoint sized boards (Framer, Webflow), a full
// properties panel and keyboard shortcuts. Every change is written as the creator's own plain HTML, CSS
// and cover.svg. Boards start empty.
import { addressHint } from '../../lib/addressHint.js';
import { flushSync } from 'react-dom';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CANVAS_FILE, HTML_START, HTML_END, CSS_START, CSS_END, BOARD_SIZES, FONT_STACKS, readCanvas, writeCanvas, newItem, libraryItem, align, distribute, snap, reorder, duplicateOnBoard, group, ungroup, withGroups, boundsOf, canvasHtml, canvasCss, canvasSvg, putBlock, pageRemoval } from './ideCanvas.js';
import { layerRows, layerDestination } from './ideLayerList.js';
import { familyFromFile } from './fontConvert.js';
import { SHAPES, BLENDS, FILTERS, LOOKS, ANIMS, EASE_NAMES, animRule, animTiming, measure, snapTo, moveLayers, rangeIds, readKit, saveKit, emptyKit, KIT_MAX, LOGO_MAX_BYTES, safeName, filterCss, boxShadowCss, shapeCss, textFxCss } from './ideCanvasFx.js';
import { exportSvg, svgToPng, download, b64, mimeOf } from './ideCanvasExport.js';
import { isFontFile } from './ideStyle.js';
import { useHexField } from './ideCanvasColor.js';
import { spaceLayers, resizeLayer, rotationFromDrag, sizePatch, resizedBoard } from './ideCanvasGeometry.js';
import { emptyHistory, recordEdit, replayEdit, rememberCanvas, resumeCanvas } from './ideCanvasHistory.js';
import { canvasMedia } from './ideCanvasMedia.js';
import { keepCoverValues } from './designInspector.js';
import './ideCanvas.css';

const COVER_MARK = '<!-- covex-canvas -->';
const IMG = /\.(png|jpe?g|webp|gif|svg)$/i;
const VID = /\.(mp4|webm)$/i;
const isMod = (e) => e.metaKey || e.ctrlKey;

function Num({ label, value, onChange, step = 1, min, max, unit, disabled }) {
  const [edit, setEdit] = useState(null);
  if (edit && !Object.is(edit.base, value)) setEdit(null);
  const v = edit?.text ?? String(+Number(value).toFixed(2));
  const reset = () => setEdit(null);
  const done = () => {
    if (!edit) return;
    const n = parseFloat(v);
    if (!Number.isFinite(n)) { reset(); return; }
    const next = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
    reset();
    if (next !== +value) onChange(next);
  };
  return (
    <label className="cvs-num" title={label}>
      <span>{label}</span>
      <input type="number" disabled={disabled} inputMode="decimal" step={step} min={min} max={max} value={v} aria-label={label} onChange={(e) => setEdit({ base: value, text: e.target.value })} onBlur={done} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } else if (e.key === 'Escape') { e.stopPropagation(); reset(); } }} />
      {unit ? <em>{unit}</em> : null}
    </label>
  );
}
function Spacing({board,ids,commit}) {
  const [gap,change]=useState('16');
  const [axis,direction]=useState('y');
  const result=spaceLayers(board,ids,axis,/^\d{1,5}$/.test(gap)?Number(gap):NaN);
  return <div className="cvs-spacing">
    <label className="cvs-num"><span>Gap</span>
      <input type="number" aria-label="Layer gap" min="0" step="1" inputMode="numeric"
        value={gap} onChange={event=>change(event.target.value)}/><em>px</em>
    </label>
    <Seg label="Direction" value={axis} options={[['x','Across'],['y','Down']]} onChange={direction}/>
    {result.error?<p className="cvs-fine" role="status">{result.error}</p>:
      <button type="button" className="cvs-btn" disabled={result.items.every((it,i)=>it===board.items[i])}
        onClick={()=>commit(result.items)}>Apply spacing</button>}
  </div>;
}

function Color({ label, value, onChange, allowNone }) {
  const { reset, input, invalid } = useHexField(value, onChange);
  return (
    <div className="cvs-color" title={label}>
      <span>{label}</span>
      <input type="color" value={value || '#000000'} aria-label={label} onChange={(e) => { reset(); onChange(e.target.value); }} />
      <input className="cvs-hex" aria-label={label + ' hex'} placeholder="None" {...input} />
      {allowNone && value ? <button type="button" className="cvs-mini" onClick={() => onChange('')} aria-label={'No ' + label.toLowerCase()}>None</button> : null}
      {invalid ? <small role="alert">Use a hex color like #49eacb or press Escape to reset.</small> : null}
    </div>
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
  grip: ic(<path d="M7 8h10M7 12h10M7 16h10" />),
  group: ic(<><rect x="3" y="3" width="8" height="8" rx="1.5" /><rect x="13" y="13" width="8" height="8" rx="1.5" /><path d="M11 7h4a2 2 0 0 1 2 2v4" /></>),
  ungroup: ic(<><rect x="3" y="3" width="8" height="8" rx="1.5" /><rect x="13" y="13" width="8" height="8" rx="1.5" /></>),
  grid: ic(<><rect x="3.5" y="3.5" width="17" height="17" rx="2" /><path d="M9.5 3.5v17M14.5 3.5v17M3.5 9.5h17M3.5 14.5h17" /></>),
  magnet: ic(<><path d="M6 3v8a6 6 0 0 0 12 0V3" /><path d="M6 7h4M14 7h4" /></>),
  ruler: ic(<><rect x="2.5" y="8" width="19" height="8" rx="1.5" /><path d="M6.5 8v3M10.5 8v4M14.5 8v3M18.5 8v4" /></>),
  measure: ic(<><path d="M4 12h16M4 9v6M20 9v6" /><path d="M8 12l-2-2M8 12l-2 2M16 12l2-2M16 12l2 2" /></>),
  play: ic(<path d="M7 5v14l12-7L7 5Z" />),
  stop: ic(<rect x="6" y="6" width="12" height="12" rx="2" />),
  plus: ic(<path d="M12 5v14M5 12h14" />),
  x: ic(<path d="M6 6l12 12M18 6 6 18" />),
  wand: ic(<><path d="m4 20 11-11" /><path d="m14 4 1 2 2 1-2 1-1 2-1-2-2-1 2-1 1-2ZM19 11l.6 1.4L21 13l-1.4.6L19 15l-.6-1.4L17 13l1.4-.6L19 11Z" /></>),
  down: ic(<><path d="M12 4v11" /><path d="m7 10 5 5 5-5" /><path d="M5 20h14" /></>),
  layers: ic(<><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 13 9 5 9-5" /></>),
};
const RIGHT_TABS = [['design', 'Design'], ['effects', 'Effects'], ['motion', 'Motion'], ['brand', 'Brand'], ['export', 'Export']];
const GRID_SIZES = [4, 8, 10, 16, 20, 24, 32, 40, 48, 64, 80, 100];
const readPref = (k, d) => { try { const v = JSON.parse(localStorage.getItem('covex:canvas:' + k) || 'null'); return v == null ? d : v; } catch { return d; } };
const writePref = (k, v) => { try { localStorage.setItem('covex:canvas:' + k, JSON.stringify(v)); } catch { /* storage off */ } };
function Slider({ label, value, min, max, step = 1, unit = '', onChange, onDone }) {
  return (
    <label className="cvs-range" title={label}>
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} onChange={(e) => onChange(+e.target.value, true)} onPointerUp={onDone} onKeyUp={onDone} onBlur={onDone} />
      <em>{+(+value).toFixed(2)}{unit}</em>
    </label>
  );
}
const TOOLS = [['select', 'Select (V)', 'v'], ['text', 'Text (T)', 't'], ['rect', 'Rectangle (R)', 'r'], ['ellipse', 'Ellipse (O)', 'o'], ['line', 'Line (L)', 'l']];

function PanelHandle({ label, value, onChange, min, max, right }) {
  const pointer = useRef(null);
  const resize = (width) => onChange(Math.min(max, Math.max(min, width)));
  const direction = right ? -1 : 1;
  return <div className={'cvs-panel-handle' + (right ? ' is-right' : '')} role="separator" aria-orientation="vertical"
    aria-label={label} tabIndex={0} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max}
    onKeyDown={e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      resize(value + direction * (e.key === 'ArrowRight' ? 12 : -12));
    }}
    onPointerDown={e => {
      e.currentTarget.setPointerCapture(e.pointerId);
      pointer.current = { x: e.clientX, value };
    }}
    onPointerMove={e => {
      const start = pointer.current;
      if (start && e.currentTarget.hasPointerCapture(e.pointerId)) resize(start.value + direction * (e.clientX - start.x));
    }}
    onLostPointerCapture={() => { pointer.current = null; }}
  />;
}

function ResizeHandles({ size, scale, onHandle }) {
  const shape = { width: size / scale, height: size / scale, borderWidth: 1.5 / scale };
  return ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map(handle => (
    <span key={handle} className={'cvs-h is-' + handle} style={shape} onPointerDown={e => onHandle(e, handle)} />
  ));
}

function MotionPicker({ value, onChange }) {
  return <div className="cvs-chips" role="radiogroup" aria-label="Motion">
    {ANIMS.map(([k, label]) => <button key={k || 'none'} type="button" role="radio" aria-checked={value === k}
      className={'cvs-chip' + (value === k ? ' is-on' : '')} onClick={() => onChange({ k })}>{label}</button>)}
  </div>;
}

function creatorKit(creator) {
  try { return { creator, kit: readKit(localStorage, creator) }; }
  catch { return { creator, kit: emptyKit() }; }
}

export default function IdeCanvas({ files, memory, rememberDesign, onWrite, beforeWrite, setToast, phone, openAssets, openFile, onSaveAsset, creator, localOnly = false, startBoard }) {
  const fileText = files?.[CANVAS_FILE]?.text;
  const { doc: fileDoc, problem } = useMemo(() => readCanvas(fileText), [fileText]);
  const [previous] = useState(() => resumeCanvas(memory?.current, files));
  const [boardKey, setBoardKey] = useState(startBoard || previous?.boardKey || 'page');
  const [draft, setDraft] = useState(null);
  const doc = draft || fileDoc;
  const board = doc.boards[boardKey];
  const [sel, setSel] = useState(startBoard && startBoard !== previous?.boardKey ? [] : previous?.selected || []);
  const [tool, setTool] = useState('select');
  const [viewOpen, setViewOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [propertiesOpen, setPropertiesOpen] = useState(true);
  const [scaleLayers, setScaleLayers] = useState(false);
  const [multi, setMulti] = useState(false);
  const [pane, setPane] = useState('layers');
  const anySel = sel.length > 0;
  // On a phone, picking something opens its settings under the board; the board stays on top.
  const [zoom, setZoom] = useState('fit');
  const [rulers, setRulers] = useState(!phone);
  const [pan, setPan] = useState(false);
  const [hand,setHand]=useState(false);
  const [focusBoard, setFocusBoard] = useState(false);
  const [libraryWidth, setLibraryWidth] = useState(218);
  const [propertiesWidth, setPropertiesWidth] = useState(282);
  const [snapOn, setSnapOn] = useState(true);
  const [guides, setGuides] = useState({ x: null, y: null });
  const [marquee, setMarquee] = useState(null);
  const [pickMedia, setPickMedia] = useState('');
  const [hist, setHist] = useState(() => previous?.history || emptyHistory());
  useLayoutEffect(() => {
    rememberDesign?.(rememberCanvas(files, hist, boardKey, sel));
  }, [files, rememberDesign, hist, boardKey, sel]);
  const expectedText = useRef(fileText);
  const [rtab, setRtab] = useState('design');
  const [grid, setGridState] = useState(() => readPref('grid', { on: false, size: 20, snap: true }));
  const setGrid = (g) => { setGridState(g); writePref('grid', g); };
  const [measureOn, setMeasureOn] = useState(() => readPref('measure', true));
  const [meas, setMeas] = useState(null);
  const [altDown, setAltDown] = useState(false);
  const [play, setPlay] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [drag, setDrag] = useState(null);
  const anchor = useRef('');
  const layerList = useRef(null);
  const layerSearch = useRef(null);
  useEffect(() => {
    if (phone && anySel && !multi && !layerList.current?.contains(document.activeElement)) setPane('props');
  }, [phone, anySel, multi]);
  const [layerQuery, setLayerQuery] = useState('');
  const rows = useMemo(() => layerRows(board.items, layerQuery), [board.items, layerQuery]);
  const filtered = !!layerQuery.trim();
  const focusLayer = id => {
    const row = [...(layerList.current?.children || [])].find(el => el.dataset.id === id);
    row?.querySelector('.cvs-layer-name')?.focus();
  };
  const latest = useRef({});
  const mounted = useRef(true);
  const [brand, setBrand] = useState(() => creatorKit(creator));
  if (brand.creator !== creator) setBrand(creatorKit(creator));
  const kit = brand.kit;
  const colorTimer = useRef();
  useLayoutEffect(() => () => clearTimeout(colorTimer.current), [creator]);
  const setKit = (k) => {
    if (!mounted.current || latest.current.creator !== creator) return false;
    try {
      const why = saveKit(localStorage, creator, k);
      if (why) { setToast?.(why); return false; }
      setBrand(creatorKit(creator));
      return true;
    } catch { setToast?.('Enable browser storage to save your kit.'); return false; }
  };
  const [busy, setBusy] = useState('');
  const [pngScale, setPngScale] = useState(2);
  const stageRef = useRef(null);
  const [stage, setStage] = useState({ w: 800, h: 500 });
  const act = useRef(null);
  const clip = useRef([]);

  const endGesture = useCallback(() => {
    act.current = null;
    setMeas(null); setGuides({ x: null, y: null }); setMarquee(null);
  }, []);
  const cancelGesture = useCallback(() => {
    if (!act.current) return;
    setSel(act.current.before);
    setDraft(null);
    endGesture();
  }, [endGesture]);
  useEffect(() => {
    const reset = () => { setHand(false); cancelGesture(); };
    const cancelHidden = () => { if (document.hidden) reset(); };
    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', cancelHidden);
    return () => {
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', cancelHidden);
    };
  }, [cancelGesture]);
  useEffect(() => {
    // A code edit or restored project revision starts a different history.
    if (fileText === expectedText.current) return;
    expectedText.current = fileText;
    endGesture(); setSel([]); setDraft(null); setHist(emptyHistory());
    setLayerQuery(''); setRenaming(null);
  }, [fileText, endGesture]);
  const switchBoard = (key, selected = []) => {
    endGesture();
    if (key !== boardKey) {
      setLayerQuery('');
      setZoom('fit');
      setPan(false);
    }
    setPlay(null); setDraft(null); setSel(selected); setDrag(null); setMulti(false);
    setRenaming(null); setPickMedia(''); setTool('select');
    anchor.current = ''; setBoardKey(key);
  };
  const moving = board.items.filter((i) => !i.hidden && i.anim?.k);
  // Capture timing at the start of playback. Unrelated edits must not reset it.
  const playMotion = () => {
    if (!moving.length) return;
    const end = Math.max(...moving.map(i => animTiming(i).end));
    setPlay(previous => ({ stamp: (previous?.stamp ?? 0) + 1, ms: end * 1000 + 400 }));
  };
  const toggleMotion = () => play ? setPlay(null) : playMotion();
  useEffect(() => {
    if (!play || !Number.isFinite(play.ms)) return;
    const id = setTimeout(() => setPlay(null), play.ms);
    return () => clearTimeout(id);
  }, [play]);
  useEffect(() => {
    const el = stageRef.current; if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([e]) => setStage({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el); return () => ro.disconnect();
  }, [problem]);
  const pad = rulers ? 44 : 24;
  // Right and bottom gutter: room for the outer resize handles of an element at the board edge.
  const gut = phone ? 30 : 22;
  const fit = Math.max(0.05, Math.min((stage.w - pad - gut) / board.w, (stage.h - pad - gut) / board.h));
  const scale = zoom === 'fit' ? fit : typeof zoom === 'object' ? zoom.scale : +zoom;
  // Preserve the viewport center for presets as well as incremental zoom.
  // Never apply a scale change while a pointer gesture still uses board units.
  const zoomAtCenter = (next, preset) => {
    const el = stageRef.current;
    if (!el || act.current) return;
    if (preset === 'fit') { setZoom('fit'); return; }
    const rect = el.querySelector('.cvs-board').getBoundingClientRect();
    const view = el.getBoundingClientRect();
    setZoom({scale: next, preset, anchor: {
      x: (view.left + el.clientWidth / 2 - rect.left) / scale,
      y: (view.top + el.clientHeight / 2 - rect.top) / scale,
    }});
  };
  // Include rotation and multiple layers. Freeze the zoom at activation so
  // dragging, resizing or changing the selection never moves the viewport.
  const frameSelection = () => {
    const el = stageRef.current;
    if (!el || act.current) return;
    const rects = [...el.querySelectorAll('.cvs-item.is-sel')].map(node => node.getBoundingClientRect());
    if (!rects.length) return;
    const width = Math.max(...rects.map(r => r.right)) - Math.min(...rects.map(r => r.left));
    const height = Math.max(...rects.map(r => r.bottom)) - Math.min(...rects.map(r => r.top));
    const factor = Math.min((el.clientWidth - 56) / Math.max(width, 1), (el.clientHeight - 56) / Math.max(height, 1));
    setZoom({scale: Math.max(fit, Math.min(4, scale * factor))});
    el.focus({preventScroll:true});
  };
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || typeof zoom !== 'object') return;
    if (zoom.anchor) {
      const rect=el.querySelector('.cvs-board').getBoundingClientRect();
      const view=el.getBoundingClientRect();
      el.scrollLeft+=rect.left-view.left+zoom.anchor.x*zoom.scale-el.clientWidth/2;
      el.scrollTop+=rect.top-view.top+zoom.anchor.y*zoom.scale-el.clientHeight/2;
      return;
    }
    const rects = [...el.querySelectorAll('.cvs-item.is-sel')].map(node => node.getBoundingClientRect());
    if (!rects.length) return;
    const view = el.getBoundingClientRect();
    const cx = (Math.min(...rects.map(r => r.left)) + Math.max(...rects.map(r => r.right))) / 2;
    const cy = (Math.min(...rects.map(r => r.top)) + Math.max(...rects.map(r => r.bottom))) / 2;
    el.scrollLeft += cx - view.left - el.clientWidth / 2;
    el.scrollTop += cy - view.top - el.clientHeight / 2;
  }, [zoom]);

  // Media and fonts from the project's assets.
  const assets = useMemo(() => Object.keys(files || {}).filter((p) => p.startsWith('assets/')).sort(), [files]);
  const [media] = useState(canvasMedia);
  const urls = useSyncExternalStore(media.subscribe, media.snapshot);
  useLayoutEffect(() => {
    const paths = [board.bg.image, ...board.items.filter(i => i.type === 'image').map(i => i.src)];
    if (pickMedia === 'image') paths.push(...assets.filter(p => IMG.test(p)));
    media.sync(files, paths);
  }, [assets, board, files, media, pickMedia]);
  useLayoutEffect(() => () => media.dispose(), [media]);
  const urlOf = path => {
    const saved = urls.get(path);
    return saved && saved.file === files?.[path] ? saved.url : undefined;
  };
  const loadedFonts = useRef(new Map());
  const fontFiles = useMemo(() => assets.filter(isFontFile).map((p) => ({ path: p, family: familyFromFile(p) })), [assets]);
  useEffect(() => {
    if (typeof FontFace === 'undefined' || !document.fonts) return undefined;
    const pool = loadedFonts.current;
    for (const [path, old] of pool) {
      if (files[path]?.bytes === old.bytes) continue;
      document.fonts.delete(old.face);
      pool.delete(path);
    }
    for (const {path, family} of fontFiles) {
      const bytes = files[path]?.bytes;
      if (!bytes || pool.has(path)) continue;
      try {
        const face = new FontFace(family, new Uint8Array(bytes).buffer);
        pool.set(path, {face, bytes});
        face.load().then(() => {
          if (pool.get(path)?.face === face) document.fonts.add(face);
        }).catch(() => {});
      } catch { /* use the fallback font */ }
    }
  }, [fontFiles, files]);
  useEffect(() => {
    const pool = loadedFonts.current;
    return () => {
      for (const {face} of pool.values()) document.fonts.delete(face);
      pool.clear();
    };
  }, []);
  const fonts = [...FONT_STACKS, ...fontFiles.map((f) => [f.family + ' (your font)', '"' + f.family + '", ' + FONT_STACKS[0][1]])];

  // Writing: covex-canvas.json is the source; the page block or cover.svg follow.
  const applyDirect = changes => {
    if (!changes.length || (beforeWrite && !beforeWrite(changes))) return false;
    let applied = true;
    for (const [path,content] of changes) if (onWrite(path,content) === false) applied = false;
    return applied;
  };
  const removeFromPage = () => {
    if (typeof window !== 'undefined' && !window.confirm('Take the design off the page? The board stays here and can be written again.')) return;
    if (applyDirect(pageRemoval(files))) setToast?.('Removed the design from the page. The board is still available.');
  };
  const writeOut = (next, key) => {
    const text = writeCanvas(next);
    const changes = [[CANVAS_FILE,text]];
    const pg = next.boards.page;
    const html = files['index.html']?.text || '';
    const css = files['style.css']?.text || '';
    const hasBlock = html.includes(HTML_START);
    if (key === 'page' && (pg.items.length || hasBlock)) {
      const used = fontFiles.filter((f) => pg.items.some((i) => i.type === 'text' && i.font.includes('"' + f.family + '"')));
      const nh = putBlock(html, HTML_START, HTML_END, canvasHtml(pg), 'body');
      const nc = putBlock(css, CSS_START, CSS_END, canvasCss(pg, used), 'end');
      if (nh !== html) changes.push(['index.html',nh]);
      if (nc !== css) changes.push(['style.css',nc]);
    }
    const cv = next.boards.cover;
    const cur = files['cover.svg']?.text;
    if (key === 'cover' && (cur == null || cur.includes(COVER_MARK))) {
      const svg = keepCoverValues(cur, canvasSvg(cv).replace(/(<svg[^>]*>)/, '$1' + COVER_MARK));
      if (svg !== cur) changes.push(['cover.svg',svg]);
    }
    if (beforeWrite && !beforeWrite(changes)) return false;
    expectedText.current = text;
    for (const [path,content] of changes) onWrite(path,content);
    return true;
  };
  const commit = (next) => {
    setDraft(null);
    if (problem || expectedText.current !== fileText) return false;
    if (next.boards[boardKey].items.length > 400) {
      setToast?.('A board holds 400 layers. Remove a layer before adding more.');
      return false;
    }
    const clean = readCanvas(writeCanvas(next)).doc;
    const updated = recordEdit(hist, fileDoc, clean, boardKey, sel);
    if (updated === hist) return false;
    if (!writeOut(clean, boardKey)) return false;
    setHist(updated);
    return true;
  };
  const setBoard = (patch, live) => {
    const next = { ...doc, boards: { ...doc.boards, [boardKey]: { ...board, ...patch } } };
    if (live) { setDraft(next); return true; }
    return commit(next);
  };
  const setItems = (items, live) => setBoard({ items }, live);
  const patchSel = (patch) => setItems(board.items.map((i) => (sel.includes(i.id) && (!i.locked || typeof patch.locked === 'boolean' || typeof patch.hidden === 'boolean') ? { ...i, ...(typeof patch === 'function' ? patch(i) : patch) } : i)));
  const replay = (forward) => {
    if (act.current) { cancelGesture(); return; }
    if (problem || expectedText.current !== fileText) return;
    const step = replayEdit(hist, fileDoc, boardKey, sel, forward);
    if (!step) return;
    if (!writeOut(step.doc, step.boardKey)) return;
    switchBoard(step.boardKey, step.selected);
    setHist(step.history);
  };
  const undo = () => replay(false);
  const redo = () => replay(true);

  useLayoutEffect(() => { latest.current = { setItems, board, boardKey, files, draft, creator }; });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const chosen = board.items.filter((i) => sel.includes(i.id));
  const one = chosen.length === 1 ? chosen[0] : null;
  const toBoard = (e) => { const r = stageRef.current.querySelector('.cvs-board').getBoundingClientRect(); return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale }; };

  // Pointer work: move, resize, rotate, draw and marquee.
  const startGesture = (e, action) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    act.current = { ...action, pointer: e.pointerId, before: sel };
  };
  const onItemDown = (e, it) => {
    if (tool !== 'select' || e.button > 0 || act.current) return;
    e.stopPropagation(); stageRef.current?.focus({ preventScroll: true });
    let ids = sel;
    if (e.shiftKey || multi) {
      // Removing one ID alone lets withGroups immediately select it again.
      const unit = withGroups(board.items, [it.id]);
      ids = sel.includes(it.id) ? sel.filter(id => !unit.includes(id)) : [...sel, it.id];
    }
    else if (!sel.includes(it.id)) ids = [it.id];
    ids = withGroups(board.items, ids);
    setSel(ids);
    if (it.locked || !ids.includes(it.id)) return;
    startGesture(e, { kind: 'move', p: toBoard(e), start: board.items.filter((i) => ids.includes(i.id) && !i.locked), ids });
  };
  const onHandle = (e, h) => {
    if (act.current || e.button > 0) return;
    e.stopPropagation(); stageRef.current?.focus({ preventScroll: true });
    startGesture(e, { kind: h === 'rot' ? 'rot' : 'size', h, p: toBoard(e), it: one, turned: !!view.turned });
  };
  const onStageDown = (e) => {
    if (e.button > 0 || act.current) return;
    stageRef.current?.focus({ preventScroll: true });
    const p = toBoard(e);
    if (tool !== 'select') { const it = newItem(tool, board, { x: Math.round(p.x), y: Math.round(p.y), w: 1, h: tool === 'line' ? 4 : 1 }); startGesture(e, { kind: 'draw', p, it }); setDraft({ ...doc, boards: { ...doc.boards, [boardKey]: { ...board, items: [...board.items, it] } } }); return; }
    if (!e.shiftKey) setSel([]);
    startGesture(e, { kind: 'marquee', p, base: e.shiftKey ? sel : [] });
    setMarquee({ x: p.x, y: p.y, w: 0, h: 0 });
  };
  const onMove = (e) => {
    const a = act.current; if (!a || e.pointerId !== a.pointer) return;
    if (a.kind === 'pan') {
      stageRef.current.scrollTo(a.left + a.x - e.clientX, a.top + a.y - e.clientY);
      return;
    }
    const p = toBoard(e); let dx = p.x - a.p.x; let dy = p.y - a.p.y;
    if (a.kind === 'move') {
      const B = boundsOf(a.start);
      let gx = null; let gy = null;
      const others = board.items.filter((i) => !a.ids.includes(i.id) && !i.hidden);
      if (snapOn && !e.altKey) { const s = snap({ ...B, x: B.x + dx, y: B.y + dy }, others, board, 6 / scale); dx = s.x - B.x; dy = s.y - B.y; gx = s.guides.x; gy = s.guides.y; }
      if (grid.on && grid.snap && !e.altKey) { if (gx == null) dx = snapTo(B.x + dx, grid.size) - B.x; if (gy == null) dy = snapTo(B.y + dy, grid.size) - B.y; }
      if (e.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) { dy = 0; gy = null; }
        else { dx = 0; gx = null; }
      }
      // Keep a piece of the selection on the board (24 screen px, or all of it when smaller), so
      // it can always be grabbed again and its handles stay in reach.
      const kx = Math.min(B.w, 24 / scale); const ky = Math.min(B.h, 24 / scale);
      if (B.x + B.w >= kx && B.x <= board.w - kx) dx = Math.min(Math.max(dx, kx - B.w - B.x), board.w - kx - B.x);
      if (B.y + B.h >= ky && B.y <= board.h - ky) dy = Math.min(Math.max(dy, ky - B.h - B.y), board.h - ky - B.y);
      // Constraining a drag to one axis or a board edge invalidates a snap.
      if (gx != null && ![B.x + dx, B.x + dx + B.w / 2, B.x + dx + B.w].some(v => Math.abs(v - gx) < 0.01)) gx = null;
      if (gy != null && ![B.y + dy, B.y + dy + B.h / 2, B.y + dy + B.h].some(v => Math.abs(v - gy) < 0.01)) gy = null;
      setGuides({ x: gx, y: gy });
      setMeas(measureOn ? measure({ ...B, x: B.x + dx, y: B.y + dy }, others, board) : null);
      const at = Object.fromEntries(a.start.map((i) => [i.id, i]));
      setItems(board.items.map((i) => (at[i.id] ? { ...i, x: Math.round(at[i.id].x + dx), y: Math.round(at[i.id].y + dy) } : i)), true);
    } else if (a.kind === 'size') {
      const next = resizeLayer(a.it, a.h, dx, dy, {
        turned: a.turned,
        grid: grid.on && grid.snap && !e.altKey ? grid.size : 0,
        proportional: e.shiftKey,
      });
      if (measureOn) setMeas(measure(next, board.items.filter((i) => i.id !== next.id && !i.hidden), board));
      setItems(board.items.map((i) => i.id === next.id ? next : i), true);
    } else if (a.kind === 'rot') {
      const r = rotationFromDrag(a.it, a.p, p, e.shiftKey);
      setItems(board.items.map((i) => i.id === a.it.id ? { ...i, r } : i), true);
    } else if (a.kind === 'draw') {
      const o = a.it; const gs = grid.on && grid.snap && !e.altKey ? grid.size : 0;
      const x = snapTo(Math.min(a.p.x, p.x), gs); const y = snapTo(Math.min(a.p.y, p.y), gs);
      let w = gs ? Math.max(gs, snapTo(Math.max(a.p.x, p.x), gs) - x) : Math.abs(dx); let h = o.type === 'line' ? 4 : gs ? Math.max(gs, snapTo(Math.max(a.p.y, p.y), gs) - y) : Math.abs(dy);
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
  const onUp = (e) => {
    const a = act.current;
    if (!a || a.pointer !== e.pointerId) return;
    endGesture();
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

  const placeItem = (type, auto = false) => {
    const it = auto ? libraryItem(type, board) : newItem(type, board);
    if (setItems([...board.items, it])) {
      setLayerQuery(''); setSel([it.id]); setTool('select');
      stageRef.current?.focus({ preventScroll: true });
    }
  };
  const addMedia = (type, src) => {
    setPickMedia('');
    const place = (w0, h0) => {
      if (!mounted.current) return;
      const current = latest.current;
      if (current.boardKey !== boardKey || current.files?.[src] !== files[src] || current.draft || act.current) {
        setToast?.('The board changed. Select the image again to place it.');
        return;
      }
      const b = current.board;
      const k = Math.min(1, (b.w * 0.5) / w0, (b.h * 0.6) / h0);
      const it = newItem(type, b, { src, w: Math.round(w0 * k), h: Math.round(h0 * k), name: src.split('/').pop() });
      it.x = Math.round((b.w - it.w) / 2);
      it.y = Math.round((b.h - it.h) / 2);
      if (current.setItems([...b.items, it])) { setLayerQuery(''); setSel([it.id]); }
    };
    if (type === 'image' && typeof Image !== 'undefined' && urlOf(src)) { const im = new Image(); im.onload = () => place(im.naturalWidth || 800, im.naturalHeight || 600); im.onerror = () => place(800, 600); im.src = urlOf(src); } else place(1280, 720);
  };

  const onKey = (e) => {
    if (e.defaultPrevented || e.isComposing || e.target.closest('input,textarea,select,[contenteditable="true"]')) return;
    const k = e.key.toLowerCase();
    if (k === 'escape' && focusBoard && !act.current) { setFocusBoard(false); e.preventDefault(); e.stopPropagation(); return; }
    if (act.current) {
      if (k === 'escape') { e.preventDefault(); cancelGesture(); }
      return;
    }
    const inStage = e.target === stageRef.current;
    if(inStage && !isMod(e) && !e.altKey) {
      if(k===' '){e.preventDefault();setHand(true);return;}
      if ((pan || hand) && k.startsWith('arrow')) {
        const step = e.shiftKey ? 160 : 40;
        const delta = { arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, -step], arrowdown: [0, step] }[k];
        if (delta) {
          e.preventDefault();
          stageRef.current.scrollBy(...delta);
          return;
        }
      }
      if (k === 'escape' && pan) {
        e.preventDefault();
        setPan(false);
        return;
      }
      if(['+','=','-'].includes(k)){
        e.preventDefault();
        zoomAtCenter(Math.min(4, Math.max(0.05, scale * (k === '-' ? 0.8 : 1.25))));
        return;
      }
    }
    const historyKey = isMod(e) && (k === 'z' || k === 'y');
    const layerButton = e.target.closest('.cvs-layer-name');
    if (!inStage && !historyKey && !layerButton) return;
    if (layerButton && layerSearch.current && isMod(e) && !e.shiftKey && k === 'f') {
      e.preventDefault(); layerSearch.current.focus(); layerSearch.current.select(); return;
    }
    if (layerButton && filtered && k === 'escape') {
      e.preventDefault(); setLayerQuery(''); return;
    }
    // Tab can enter a filtered result without changing a previous selection.
    // Never edit a hidden selection from a different row, including a partial group.
    if (layerButton && filtered && sel.length &&
        (k === 'delete' || k === 'backspace' || k === '[' || k === ']' ||
         (isMod(e) && ['x', 'g', 'd', 'h', 'l'].includes(k)))) {
      const focused = layerButton.closest('[data-id]')?.dataset.id;
      const visible = new Set(rows.map(i => i.id));
      if (!sel.includes(focused) || sel.some(id => !visible.has(id))) {
        e.preventDefault();
        return;
      }
    }
    if (e.shiftKey && !isMod(e) && !e.altKey) {
      if (e.code === 'Digit2' && sel.length) { e.preventDefault(); frameSelection(); return; }
      if (e.code === 'Digit1') { e.preventDefault(); setZoom('fit'); return; }
    }
    if (inStage && k === 'enter' && tool !== 'select' && !isMod(e)) {
      e.preventDefault(); placeItem(tool); return;
    }
    if (k === 'alt') { if (sel.length) { e.preventDefault(); setAltDown(true); } return; }
    if (isMod(e) && k === 'x') { if (sel.length) { e.preventDefault(); clip.current = chosen.map((i) => ({ ...i })); setItems(board.items.filter((i) => !sel.includes(i.id) || i.locked)); setSel([]); } return; }
    if (isMod(e) && e.shiftKey && k === 'l') { e.preventDefault(); if (sel.length) { const to = !chosen.every((i) => i.locked); patchSel({ locked: to }); } return; }
    if (isMod(e) && e.shiftKey && k === 'h') { e.preventDefault(); if (sel.length) { const to = !chosen.every((i) => i.hidden); patchSel({ hidden: to }); } return; }
    if (isMod(e) && k === "'") { e.preventDefault(); setGrid({ ...grid, on: !grid.on }); return; }
    if (!isMod(e) && !e.altKey && k === 'p') { e.preventDefault(); toggleMotion(); return; }
    if (isMod(e) && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (isMod(e) && k === 'y') { e.preventDefault(); redo(); return; }
    if (isMod(e) && k === 'a') { e.preventDefault(); setSel((layerButton ? rows : board.items).filter((i) => !i.hidden && !i.locked).map((i) => i.id)); return; }
    if (isMod(e) && k === 'd') { e.preventDefault(); if (sel.length) { const r = duplicateOnBoard(board, sel); if (setItems(r.items)) setSel(r.ids); } return; }
    if (isMod(e) && k === 'c') { clip.current = chosen.map((i) => ({ ...i })); return; }
    if (isMod(e) && k === 'v') {
      if (clip.current.length) {
        e.preventDefault();
        const pasted = clip.current.map((i) => ({ ...i, id: 'paste:' + i.id }));
        const result = duplicateOnBoard(board, pasted.map((i) => i.id), [...board.items, ...pasted]);
        if (setItems([...board.items, ...result.items.slice(-result.ids.length)])) setSel(result.ids);
      }
      return;
    }
    if (isMod(e) && k === 'g') { e.preventDefault(); setItems(e.shiftKey ? ungroup(board.items, sel) : group(board.items, sel)); return; }
    if (k === 'escape') { setSel([]); setTool('select'); return; }
    if ((k === 'delete' || k === 'backspace') && sel.length) { e.preventDefault(); setItems(board.items.filter((i) => !sel.includes(i.id) || i.locked)); setSel([]); return; }
    if (inStage && k.startsWith('arrow') && sel.length) {
      e.preventDefault(); const s = e.shiftKey ? 10 : 1;
      const d = { arrowleft: [-s, 0], arrowright: [s, 0], arrowup: [0, -s], arrowdown: [0, s] }[k];
      if (!d) return;
      if (e.altKey) {
        patchSel((i) => d[0] ? sizePatch(i, 'w', i.w + d[0]) : sizePatch(i, 'h', i.h + d[1]));
      } else {
        patchSel((i) => i.locked ? {} : { x: i.x + d[0], y: i.y + d[1] });
      }
      return;
    }
    if (k === ']' && sel.length) { setItems(reorder(board.items, sel, isMod(e) ? 'top' : 'up')); return; }
    if (k === '[' && sel.length) { setItems(reorder(board.items, sel, isMod(e) ? 'bottom' : 'down')); return; }
    if (!isMod(e) && !e.altKey) { const tl = TOOLS.find((x) => x[2] === k); if (tl) { setPan(false); setPickMedia(''); setTool(tl[0]); return; } }
    if (!isMod(e) && (k === '0' || k === '1')) zoomAtCenter(1, k === '1' ? '1' : 'fit');
  };

  const label = (i) => i.name || (i.type === 'text' ? String(i.text).split('\n')[0].slice(0, 28) || 'Text' : i.type === 'image' || i.type === 'video' ? (i.src || '').split('/').pop() || i.type : { rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line' }[i.type] || i.type);

  const itemStyle = (i) => {
    const s = { left: i.x, top: i.y, width: i.w, height: i.h, transform: i.r ? 'rotate(' + i.r + 'deg)' : undefined, opacity: i.hidden ? 0.15 : i.opacity, boxSizing: 'border-box' };
    if (i.type !== 'image' && i.type !== 'video' && (i.type !== 'text' || i.fill)) s.background = i.fill && i.fill2 ? 'linear-gradient(' + i.angle + 'deg, ' + i.fill + ', ' + i.fill2 + ')' : i.fill || 'transparent';
    if (i.strokeW) s.border = i.strokeW + 'px solid ' + i.stroke;
    s.borderRadius = i.type === 'ellipse' ? '50%' : i.radius || undefined;
    const bs = boxShadowCss(i);
    const fl = filterCss(i);
    if (bs && !i.mask) s.boxShadow = bs;
    if (bs && i.mask) s.filter = 'drop-shadow(' + bs + ')';
    if (fl) s.filter = (s.filter ? s.filter + ' ' : '') + fl;
    if (i.mask) s.clipPath = shapeCss(i.mask);
    if (i.blend && i.blend !== 'normal') s.mixBlendMode = i.blend;
    if (i.pad) s.padding = i.pad;
    if (i.type === 'text') for (const [k, v] of textFxCss(i)) s[k.replace(/^-webkit-/, 'Webkit-').replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
    if (i.type === 'text') Object.assign(s, { display: 'flex', flexDirection: 'column', justifyContent: { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[i.valign], fontFamily: i.font, fontSize: i.size, fontWeight: i.weight, lineHeight: i.lh, color: i.color, textAlign: i.align, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', letterSpacing: i.ls || undefined, fontStyle: i.italic ? 'italic' : undefined, textTransform: i.upper ? 'uppercase' : undefined, textDecoration: i.underline ? 'underline' : undefined });
    return s;
  };
  const bgStyle = () => { const b = board.bg; const L = []; const image = urlOf(b.image); if (image) L.push('url("' + image + '") center / ' + b.fit + ' no-repeat'); if (b.color2) L.push('linear-gradient(' + b.angle + 'deg, ' + b.color + ', ' + b.color2 + ')'); return { background: (L.length ? L.join(', ') + ', ' : '') + b.color }; };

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
  const measLines = meas || (altDown && sb ? measure(sb, board.items.filter((i) => !sel.includes(i.id) && !i.hidden), board) : []);
  const playCss = play ? moving.map((i) => animRule(i, '.cvs-board.is-play .cvs-item[data-id="' + i.id + '"]', 'css', (v) => (v * board.w) / 100 + 'px', 'cvsp' + i.id + play.stamp, String(i.text || '').length)).join('\n') : '';
  const coverBlocked = boardKey === 'cover' && board.items.length > 0 && files['cover.svg'] && !String(files['cover.svg'].text || '').includes(COVER_MARK);

  const stageView = (
    <div className="cvs-stage-wrap" style={{ '--board-aspect': board.h / board.w }}>
      <div ref={stageRef} className={'cvs-stage' + (pan || hand ? ' is-panning' : tool !== 'select' ? ' is-drawing' : '')}
        onPointerDownCapture={e => {
          if ((!pan && !hand && e.button !== 1) || act.current || e.button>1) return;
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.focus({ preventScroll: true });
          startGesture(e, { kind: 'pan', x: e.clientX, y: e.clientY, left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop });
        }} tabIndex={0} aria-label="Canvas. Hold Space and drag or use the arrow keys to pan. Plus and minus zoom. Arrows move, Alt and arrows resize, Delete removes. V T R O L choose a tool. Enter places a layer." onKeyUp={(e) => { if (e.key === 'Alt') setAltDown(false); if(e.key===' ')setHand(false); }} onBlur={() => {setHand(false);setAltDown(false);}} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={(e) => { if (e.pointerId === act.current?.pointer) cancelGesture(); }} onLostPointerCapture={(e) => { if (e.pointerId === act.current?.pointer) cancelGesture(); }}>
        <div className="cvs-scroll" style={{ padding: pad + 'px ' + gut + 'px ' + gut + 'px ' + pad + 'px' }}>
          <div className="cvs-board-box" style={{ width: board.w * scale, height: board.h * scale }}>
            {rulers ? <div className="cvs-ruler is-x" aria-hidden="true">{ticks(board.w).map((t) => <span key={t} style={{ left: t * scale }}>{t}</span>)}</div> : null}
            {rulers ? <div className="cvs-ruler is-y" aria-hidden="true">{ticks(board.h).map((t) => <span key={t} style={{ top: t * scale }}>{t}</span>)}</div> : null}
            <div className={'cvs-board' + (play ? ' is-play' : '')} data-testid="cvs-board" style={{ width: board.w, height: board.h, transform: 'scale(' + scale + ')', ...bgStyle() }} onPointerDown={onStageDown}>
              {play ? <style>{playCss}</style> : null}
              {board.items.map((i) => (
                <div key={i.id} className={'cvs-item is-' + i.type + (sel.includes(i.id) ? ' is-sel' : '') + (i.locked ? ' is-locked' : '') + (i.type === 'image' && i.zoom > 1 ? ' is-crop' : '')} style={itemStyle(i)} onPointerDown={(e) => onItemDown(e, i)} data-testid="cvs-item" data-id={i.id}>
                  {i.type === 'text' ? <span>{i.text}</span> : null}
                  {i.type === 'image' && i.src ? <img src={urlOf(i.src)} alt="" draggable="false" style={{ width: '100%', height: '100%', objectFit: i.fit, objectPosition: (i.ox ?? 50) + '% ' + (i.oy ?? 50) + '%', transform: i.zoom > 1 ? 'scale(' + i.zoom + ')' : undefined, transformOrigin: (i.ox ?? 50) + '% ' + (i.oy ?? 50) + '%', display: 'block', borderRadius: 'inherit' }} /> : null}
                  {i.type === 'video' ? <div className="cvs-video">{I.video}<span>{(i.src || 'video').split('/').pop()}</span></div> : null}
                </div>
              ))}
              {grid.on ? <div className="cvs-grid" aria-hidden="true" data-testid="cvs-grid" style={{ backgroundSize: grid.size + 'px ' + grid.size + 'px', backgroundImage: 'linear-gradient(to right, rgba(73, 234, 203, ' + (grid.size * scale >= 8 ? 0.16 : 0) + ') ' + 1 / scale + 'px, transparent ' + 1 / scale + 'px), linear-gradient(to bottom, rgba(73, 234, 203, ' + (grid.size * scale >= 8 ? 0.16 : 0) + ') ' + 1 / scale + 'px, transparent ' + 1 / scale + 'px)' }} /> : null}
              {guides.x != null ? <div className="cvs-guide is-x" style={{ left: guides.x, borderLeftWidth: 1 / scale }} /> : null}
              {guides.y != null ? <div className="cvs-guide is-y" style={{ top: guides.y, borderTopWidth: 1 / scale }} /> : null}
              {marquee ? <div className="cvs-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h, borderWidth: 1 / scale }} /> : null}
            </div>
            <div className="cvs-sel-layer" data-testid="cvs-sel-layer" style={{ width: board.w, height: board.h, transform: 'scale(' + scale + ')' }}>
                {measLines.map((m) => (
                  <div key={m.side} className={'cvs-meas is-' + (m.side === 'left' || m.side === 'right' ? 'h' : 'v')} data-testid="cvs-meas" style={m.side === 'left' || m.side === 'right' ? { left: m.x1, top: m.y1, width: m.x2 - m.x1, borderTopWidth: 1 / scale } : { left: m.x1, top: m.y1, height: m.y2 - m.y1, borderLeftWidth: 1 / scale }}>
                    <span style={{ fontSize: 10.5 / scale, padding: (1 / scale) + 'px ' + (5 / scale) + 'px', borderRadius: 4 / scale }}>{m.d}</span>
                  </div>
                ))}
                {view ? (
                  <div className={'cvs-selbox' + (view.cut ? ' is-cut' : '')} data-cut={view.cut ? 'true' : undefined} style={{ left: view.x, top: view.y, width: view.w, height: view.h, transform: view.turned ? 'rotate(' + one.r + 'deg)' : undefined, outlineWidth: 1.5 / scale }}>
                    {one && !one.locked ? <ResizeHandles size={hsPx} scale={scale} onHandle={onHandle} /> : null}
                    {one && !one.locked ? <span className="cvs-h is-rot" title="Rotate. Hold Shift for 15 degree steps." style={{ width: rotPx / scale, height: rotPx / scale, top: rotAt === 'top' ? -28 / scale : rotAt === 'bottom' ? view.h + 28 / scale : (rotPx / 2 + 6) / scale, borderWidth: 1.5 / scale }} onPointerDown={(e) => onHandle(e, 'rot')} /> : null}
                    {labelShown ? <span className="cvs-size" style={{ fontSize: 11 / scale, bottom: -(labelGap + 18) / scale, padding: (2 / scale) + 'px ' + (6 / scale) + 'px', borderRadius: 4 / scale }}>{Math.round(sb.w)} by {Math.round(sb.h)}</span> : null}
                  </div>
                ) : null}
            </div>
          </div>
        </div>
        {!board.items.length ? <p className="cvs-hint" data-testid="cvs-empty">Draw here or add a layer from the library.</p> : null}
      </div>
    </div>
  );

  // Layers: click picks (with its group), Ctrl or Cmd click adds or drops one, Shift click picks a range.
  // Drag the grip to restack. Double click a name to rename it.
  const pickLayer = (e, i) => {
    if (e.shiftKey && anchor.current) { setSel(withGroups(board.items, rangeIds(rows, anchor.current, i.id))); return; }
    if (isMod(e) || multi) { setSel(sel.includes(i.id) ? sel.filter((x) => x !== i.id) : [...sel, i.id]); anchor.current = i.id; return; }
    anchor.current = i.id; setSel(withGroups(board.items, [i.id]));
    if (phone && e.type === 'click' && e.detail > 0) setPane('props');
  };
  const onLayerKey = (e, item) => {
    if (e.isComposing || e.altKey || isMod(e)) return;
    if (e.key === 'F2') {
      e.preventDefault(); setRenaming(item.id); return;
    }
    const id = layerDestination(rows, item.id, e.key);
    if (!id) return;
    e.preventDefault();
    focusLayer(id);
    if (e.shiftKey) {
      if (!rows.some(row => row.id === anchor.current)) anchor.current = item.id;
      setSel(withGroups(board.items, rangeIds(rows, anchor.current, id)));
    } else if (!multi) {
      anchor.current = id;
      setSel(withGroups(board.items, [id]));
    }
  };
  const onLayerSearch = e => {
    if (e.isComposing || isMod(e) || e.altKey) return;
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      if (layerQuery) setLayerQuery('');
      else focusLayer(rows.find(i => sel.includes(i.id))?.id || rows[0]?.id);
      return;
    }
    if (!rows.length || !['ArrowUp', 'ArrowDown', 'Enter'].includes(e.key)) return;
    e.preventDefault();
    const item = e.key === 'ArrowUp' ? rows.at(-1) : rows[0];
    focusLayer(item.id);
    if (e.key === 'Enter') pickLayer(e, item);
    else if (!multi) {
      anchor.current = item.id;
      setSel(withGroups(board.items, [item.id]));
    }
  };
  const onGrip = (e, i) => {
    if (filtered || e.button > 0) return;
    e.preventDefault(); e.stopPropagation();
    const ids = sel.includes(i.id) ? sel : withGroups(board.items, [i.id]);
    if (!sel.includes(i.id) && !phone) setSel(ids);
    const list = e.currentTarget.closest('.cvs-layer-list');
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({ ids, over: null, after: false, list });
  };
  const onGripMove = (e) => {
    if (!drag) return;
    const lis = [...drag.list.querySelectorAll('li[data-id]')];
    let over = null; let below = false;
    for (const li of lis) { const r = li.getBoundingClientRect(); if (e.clientY < r.top + r.height / 2) { over = li.dataset.id; below = false; break; } over = li.dataset.id; below = true; }
    if (over !== drag.over || below !== drag.after) setDrag({ ...drag, over, after: below });
  };
  const onGripUp = () => {
    if (!drag) return;
    const d0 = drag; setDrag(null);
    if (!d0.over || d0.ids.includes(d0.over)) return;
    // The list shows the front layer first, so dropping above a row puts the layers in front of it.
    setItems(moveLayers(board.items, d0.ids, d0.over, !d0.after));
  };
  const rename = (id, name) => { setRenaming(null); const it = board.items.find((x) => x.id === id); if (it && name.trim() !== (it.name || '')) setItems(board.items.map((x) => (x.id === id ? { ...x, name: name.trim().slice(0, 60) } : x))); };
  const finishRename = (e, item) => {
    e.stopPropagation();
    if (e.isComposing || !['Enter', 'Escape'].includes(e.key)) return;
    e.preventDefault();
    const field = e.currentTarget;
    field.dataset.finished = 'true';
    if (e.key === 'Escape') setRenaming(null);
    else {
      rename(item.id, field.value);
      setLayerQuery('');
    }
    requestAnimationFrame(() => focusLayer(item.id));
  };
  const groupsShown = new Set();
  const layers = (
    <aside className="cvs-layers" aria-label="Layers">
      <section className="desk-library" aria-label="Insert a layer">
        <h3>Add to board</h3>
        <div>
          {TOOLS.slice(1).map(([kind, title]) => (
            <button type="button" key={kind} onClick={() => placeItem(kind, true)}>
              {I[kind]}<span>{title.split(' (')[0]}</span>
            </button>
          ))}
          {(boardKey === 'page' ? ['image','video'] : ['image']).map(kind => (
            <button type="button" key={kind} onClick={() => setPickMedia(kind)}>
              {I[kind]}<span>{kind === 'image' ? 'Image' : 'Video'}</span>
            </button>
          ))}
        </div>
      </section>
      <div className="cvs-panel-head">
        <p className="cvs-h4"><span className="cvs-h4-ic">{I.layers}</span>Layers{board.items.length ? <span className="cvs-count">{rows.length}</span> : null}</p>
        <div className="cvs-head-acts">
          <button type="button" className="cvs-mini-ic" aria-label="Group" title="Group (Ctrl G)" disabled={chosen.length < 2} onClick={() => setItems(group(board.items, sel))}>{I.group}</button>
          <button type="button" className="cvs-mini-ic" aria-label="Ungroup" title="Ungroup (Ctrl Shift G)" disabled={!chosen.some((i) => i.group)} onClick={() => setItems(ungroup(board.items, sel))}>{I.ungroup}</button>
        </div>
      </div>
      {board.items.length > 1 || layerQuery ? (
        <div className="cvs-layer-search">
          <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.8" aria-hidden="true">
            <circle cx="10" cy="10" r="6.5" /><path d="M15 15l6 6" />
          </svg>
          <input role="searchbox" value={layerQuery} placeholder="Find a layer" aria-label="Find a layer"
            ref={layerSearch} onChange={e => setLayerQuery(e.target.value)} onKeyDown={onLayerSearch}
            autoComplete="off" spellCheck={false} />
          {layerQuery && <button type="button" aria-label="Clear layer search"
            onClick={() => { setLayerQuery(''); layerSearch.current?.focus(); }}>{I.x}</button>}
          <span className="cvs-layer-status" role="status">{filtered ? (rows.length === 1 ? '1 matching layer' : rows.length + ' matching layers') : ''}</span>
        </div>
      ) : null}
      {phone && board.items.length > 1 ? <button type="button" className="cvs-btn cvs-multi" aria-pressed={multi}
        onClick={() => setMulti(!multi)}>{multi ? 'Edit selection (' + chosen.length + ')' : 'Select multiple'}</button> : null}
      {filtered && !rows.length ? <p className="cvs-fine">No matching layers.</p> : board.items.length ? (
        <ul ref={layerList} className={'cvs-layer-list' + (drag ? ' is-dragging' : '')} data-testid="cvs-layer-list" onPointerMove={onGripMove} onPointerUp={onGripUp} onPointerCancel={() => setDrag(null)}>
          {rows.map((i) => {
            const head = i.group && !groupsShown.has(i.group);
            if (head) groupsShown.add(i.group);
            const members = i.group ? board.items.filter((x) => x.group === i.group) : [];
            const dropCls = drag && drag.over === i.id && !drag.ids.includes(i.id) ? (drag.after ? ' is-drop-after' : ' is-drop-before') : '';
            return (
              <li key={i.id} data-id={i.id} data-testid="cvs-layer" className={(sel.includes(i.id) ? 'is-sel' : '') + (i.group ? ' is-grouped' : '') + (head ? ' is-group-head' : '') + (i.hidden ? ' is-hidden' : '') + (drag && drag.ids.includes(i.id) ? ' is-moving' : '') + dropCls}>
                {head ? <button type="button" className="cvs-group-tag" onClick={() => setSel(members.map((x) => x.id))} title="Pick the whole group">Group of {members.length}</button> : null}
                <span className="cvs-layer-row">
                  <span className="cvs-grip" aria-hidden="true" title={filtered ? undefined : 'Drag to restack'}
                    onPointerDown={(e) => onGrip(e, i)}>{!filtered && I.grip}</span>
                  {renaming === i.id ? (
                    <input className="cvs-rename" autoFocus maxLength={60} onFocus={e => e.target.select()}
                      defaultValue={i.name || label(i)} aria-label="Layer name"
                      onBlur={e => { if (!e.currentTarget.dataset.finished) rename(i.id, e.currentTarget.value); }}
                      onKeyDown={e => finishRename(e, i)} />
                  ) : (
                    <button type="button" className="cvs-layer-name" aria-pressed={sel.includes(i.id)}
                      aria-keyshortcuts="F2 ArrowUp ArrowDown Home End"
                      onClick={e => pickLayer(e, i)} onDoubleClick={() => setRenaming(i.id)} onKeyDown={e => onLayerKey(e, i)}
                      title={label(i) + '. Double click or press F2 to rename.'}>
                      <span className="cvs-layer-ic">{I[i.type] || I.rect}</span><span className="cvs-layer-t">{label(i)}</span>{boardKey === 'page' && i.viewport && <span className="cvs-width-note" title={i.viewport === 'wide' ? 'Above 600 px' : 'Up to 600 px'}>{i.viewport === 'wide' ? '>600' : '≤600'}</span>}{i.anim?.k ? <span className="cvs-layer-tag" title="Moves">{I.play}</span> : null}
                    </button>
                  )}
                  {phone && <button type="button" className="cvs-mini-ic cvs-edit-name" aria-label={'Rename ' + label(i)}
                    onClick={() => setRenaming(i.id)}>
                    <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" fill="none" aria-hidden="true">
                      <path d="M4 20l5-1 12-12-4-4L5 15zM14 6l4 4" />
                    </svg>
                  </button>}
                  <button type="button" className={'cvs-mini-ic' + (i.hidden ? ' is-off' : '')} aria-label={(i.hidden ? 'Show ' : 'Hide ') + label(i)} onClick={() => setItems(board.items.map((x) => (x.id === i.id ? { ...x, hidden: !x.hidden } : x)))}>{i.hidden ? I.eyeOff : I.eye}</button>
                  <button type="button" className={'cvs-mini-ic' + (i.locked ? ' is-off' : '')} aria-label={(i.locked ? 'Unlock ' : 'Lock ') + label(i)} onClick={() => setItems(board.items.map((x) => (x.id === i.id ? { ...x, locked: !x.locked } : x)))}>{i.locked ? I.lock : I.unlock}</button>
                </span>
              </li>
            );
          })}
        </ul>
      ) : <p className="cvs-fine">Add a layer above or draw on the board. The top layer appears in front.</p>}
    </aside>
  );

  const fontVal = one?.type === 'text' ? (fonts.find((f) => f[1] === one.font)?.[1] || one.font) : '';
  const f0 = one || chosen[0] || null;
  const patchLive = (patch) => setItems(board.items.map((i) => (sel.includes(i.id) && !i.locked ? { ...i, ...(typeof patch === 'function' ? patch(i) : patch) } : i)), true);
  // A mobile browser can dispatch blur and the next button click together.
  // Finish the text edit before the click reads the current history guard.
  const finishText = () => { if (draft) flushSync(() => commit(draft)); };
  const done = () => { if (draft) commit(draft); };
  const animOf = (i) => ({ k: '', dir: 'up', dur: 0.8, delay: 0, ease: 'smooth', rep: 'once', hold: 2, dist: 6, ...(i?.anim || {}) });
  const setAnim = (patch, live) => (live ? patchLive : patchSel)((i) => ({ anim: { ...animOf(i), ...patch } }));
  const texts = chosen.filter((i) => i.type === 'text');

  // Background removal and colour keying, saved as a new PNG next to the original.
  const cutOut = async (mode) => {
    const it = one; if (!it || it.type !== 'image' || !it.src || !onSaveAsset) return;
    const f = files[it.src]; if (!f) return;
    setBusy(mode === 'ai' ? 'Starting the cut out' : 'Clearing the color');
    try {
      const mod = await import('./ideBgRemove.js');
      const bytes = f.bytes ? new Uint8Array(f.bytes) : new TextEncoder().encode(f.text || '');
      const r = mode === 'ai' ? await mod.removeBackground(bytes, mimeOf(it.src), setBusy) : await mod.keyOutBackground(bytes, mimeOf(it.src));
      if (!mounted.current || latest.current.files[it.src] !== f) return;
      const base = it.src.replace(/\.[a-z0-9]+$/i, '').replace(/-cutout(-\d+)?$/, '');
      let target = base + '-cutout.png'; let n = 2;
      while (latest.current.files[target]) { target = base + '-cutout-' + n + '.png'; n += 1; }
      await onSaveAsset(target, r.bytes, '');
      const L = latest.current;
      if (!mounted.current || L.boardKey !== boardKey || L.draft || act.current ||
          !L.board.items.some((x) => x.id === it.id && x.src === it.src && !x.locked)) {
        if (mounted.current) setToast?.('Cutout saved in assets. The layer changed, so it was left as is.');
        return;
      }
      L.setItems(L.board.items.map((x) => (x.id === it.id ? { ...x, src: target, name: !x.name || x.name === it.src.split('/').pop() ? target.split('/').pop() : x.name } : x)));
      setToast?.('Saved ' + target.replace(/^assets\//, '') + ' with a clear background. Undo puts the original back.');
    } catch (e) {
      setToast?.('The background could not be removed: ' + String(e?.message || e).slice(0, 140));
    } finally { setBusy(''); }
  };

  // Export: PNG at 1x to 4x, or SVG with pictures and fonts embedded.
  const doExport = async (kind, toAssets) => {
    setBusy('Exporting');
    try {
      const stem = (boardKey === 'cover' ? 'cover' : 'page');
      if (kind === 'svg') {
        const svg = exportSvg(board, files, fontFiles, false);
        download(stem + '-' + board.w + 'x' + board.h + '.svg', new TextEncoder().encode(svg), 'image/svg+xml');
        setToast?.('Downloaded the SVG. It stays sharp at any size.');
      } else {
        const svg = exportSvg(board, files, fontFiles, true);
        const png = await svgToPng(svg, board.w, board.h, pngScale);
        const name = stem + '-' + board.w * pngScale + 'x' + board.h * pngScale + '.png';
        if (toAssets && onSaveAsset) { await onSaveAsset('assets/' + name, png, ''); setToast?.('Saved assets/' + name + '.'); }
        else { download(name, png, 'image/png'); setToast?.('Downloaded ' + name + '.'); }
      }
    } catch (e) { setToast?.('Export failed: ' + String(e?.message || e).slice(0, 140)); } finally { setBusy(''); }
  };

  // Brand kit actions.
  const applyColor = (c) => {
    if (!chosen.length) { setBoard({ bg: { ...board.bg, color: c } }); return; }
    patchSel((i) => (i.type === 'text' ? { color: c, color2: '' } : { fill: c, fill2: '' }));
  };
  const applyGradient = (g) => {
    if (!chosen.length) { setBoard({ bg: { ...board.bg, color: g.a, color2: g.b, angle: g.angle, gtype: g.type } }); return; }
    patchSel((i) => (i.type === 'text' ? { color: g.a, color2: g.b, cangle: g.angle } : { fill: g.a, fill2: g.b, angle: g.angle, gtype: g.type }));
  };
  const addKit = (key, value) => { const k = { ...kit, [key]: [...kit[key].filter((x) => JSON.stringify(x) !== JSON.stringify(value)), value] }; if (k[key].length > KIT_MAX[key]) { setToast?.('The brand kit holds ' + KIT_MAX[key] + ' ' + key + '. Remove one first.'); return; } setKit(k); };
  const dropKit = (key, k0) => setKit({ ...kit, [key]: kit[key].filter((_, k) => k !== k0) });
  const saveSelColors = () => {
    const cs = [];
    for (const i of chosen) for (const c of [i.fill, i.fill2, i.type === 'text' ? i.color : '', i.type === 'text' ? i.color2 : '', i.strokeW ? i.stroke : '']) if (c && !cs.includes(c)) cs.push(c);
    if (!chosen.length) cs.push(board.bg.color);
    const next = [...new Set([...kit.colors, ...cs])].slice(0, KIT_MAX.colors);
    if (setKit({ ...kit, colors: next })) setToast?.(cs.length ? 'Saved ' + cs.length + (cs.length === 1 ? ' color' : ' colors') + ' to your brand kit.' : 'Nothing to save yet.');
  };
  const saveSelGradient = () => {
    const i = f0;
    const g = i ? (i.type === 'text' && i.color2 ? { a: i.color, b: i.color2, angle: i.cangle ?? 90, type: 'linear' } : i.fill && i.fill2 ? { a: i.fill, b: i.fill2, angle: i.angle, type: i.gtype || 'linear' } : null) : board.bg.color2 ? { a: board.bg.color, b: board.bg.color2, angle: board.bg.angle, type: board.bg.gtype || 'linear' } : null;
    if (!g) { setToast?.('Give the selection a Blend to color first, then save it.'); return; }
    addKit('gradients', g);
  };
  const saveSelFont = () => {
    const t = texts[0]; if (!t) return;
    const lbl = fonts.find((f) => f[1] === t.font)?.[0] || 'Your font';
    addKit('fonts', { label: lbl, stack: t.font, weight: t.weight, size: t.size });
  };
  const bytesFromB64 = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k += 1) u[k] = bin.charCodeAt(k); return u; };
  const addLogoBytes = async (name, bytes) => {
    if (bytes.length > LOGO_MAX_BYTES) { setToast?.('A logo in the brand kit is at most ' + Math.round(LOGO_MAX_BYTES / 1024) + ' KB. Make it smaller in Assets first.'); return; }
    let w = 0; let h = 0;
    try { const bm = await createImageBitmap(new Blob([bytes], { type: mimeOf(name) })); w = bm.width; h = bm.height; } catch { /* svg or unknown */ }
    const ext = (name.split('.').pop() || 'png').toLowerCase();
    addKit('logos', { name: safeName(name) + '.' + (/^(png|jpe?g|webp|svg)$/.test(ext) ? ext : 'png'), data: b64(bytes), w, h });
  };
  const onLogoFile = async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; await addLogoBytes(f.name, new Uint8Array(await f.arrayBuffer())); };
  const placeLogo = async (l) => {
    if (!onSaveAsset) return;
    const path = 'assets/brand/' + l.name;
    try {
      if (!files[path]) await onSaveAsset(path, bytesFromB64(l.data), '');
    } catch { setToast?.('The logo could not be saved to assets. Try again.'); return; }
    const L = latest.current;
    if (!mounted.current || L.boardKey !== boardKey || L.draft || act.current) return;
    const b = L.board;
    const w0 = l.w || 400; const h0 = l.h || 400; const k = Math.min(1, (b.w * 0.3) / w0, (b.h * 0.3) / h0);
    const it = newItem('image', b, { src: path, w: Math.round(w0 * k), h: Math.round(h0 * k), name: l.name.replace(/\.[a-z0-9]+$/, ''), fit: 'contain' });
    it.x = Math.round((b.w - it.w) / 2); it.y = Math.round((b.h - it.h) / 2);
    if (L.setItems([...b.items, it])) setSel([it.id]);
  };
  const fitText = () => {
    const span = stageRef.current?.querySelector('.cvs-item.is-sel.is-text > span');
    if (!span || !one || one.locked || one.type !== 'text') return;
    const height = Math.ceil(span.scrollHeight + 2 * ((one.pad || 0) + (one.strokeW || 0)));
    if (height <= 0 || height > board.h) {
      setToast?.('This text needs more room. Increase the layer width or reduce the type size.');
      return;
    }
    const y = Math.max(0, Math.min(one.y, board.h - height));
    patchSel({h:height, y});
  };
  const scaleBoard = (w, h) => setBoard(resizedBoard(board, w, h, scaleLayers));
  const designPane = chosen.length ? (<>
        <div className="cvs-selection">
          <p className="cvs-h4">{one ? label(one) : chosen.length + ' selected'}</p>
          <button type="button" className="cvs-mini" title="Shift 2 to frame the selection. Shift 1 to fit the board."
            onClick={typeof zoom === 'object' && !zoom.preset ? () => setZoom('fit') : frameSelection}>
            {typeof zoom === 'object' && !zoom.preset ? 'Fit board' : 'Zoom to selection'}
          </button>
        </div>
        {chosen.some((i) => i.locked) ? (
          <button type="button" className="cvs-btn" onClick={() => patchSel({ locked: false })}>
            Unlock {one ? 'layer' : 'locked layers'}
          </button>
        ) : null}
        {one?.type === 'text' && !one.locked ? (
          <>
          <label className="desk-layer-text"><span>Text</span>
            <textarea className="cvs-text" rows={3} value={one.text} aria-label="Text" onChange={(e) => setItems(board.items.map((i) => (i.id === one.id ? { ...i, text: e.target.value } : i)), true)} onBlur={finishText} />
          </label>
          {!one.ratio && <button type="button" className="cvs-btn" onClick={fitText}>Fit height to text</button>}
          </>
        ) : null}
        {boardKey === 'page' && one && !one.locked ? (
          <div className="cvs-viewport">
            <label className="cvs-sel"><span>Show on</span>
              <select aria-label="Layer visibility by screen width" value={one.viewport || 'all'}
                onChange={event => patchSel({ viewport:event.target.value })}>
                <option value="all">All screens</option>
                <option value="compact">Up to 600 px</option>
                <option value="wide">Above 600 px</option>
              </select>
            </label>
            {one.viewport && <p className="cvs-fine">Design shows both sizes. Switch devices in Preview to check visibility.</p>}
          </div>
        ) : null}
        {one && !one.locked ? (
          <div className="cvs-sec cvs-geometry">
            <div className="cvs-sec-head">
              <p className="cvs-h5">Transform</p>
              <button type="button" className="cvs-ratio" aria-pressed={!!one.ratio}
                title="Link width and height while dragging or editing dimensions"
                onClick={() => patchSel({ ratio: one.ratio ? undefined : one.w / one.h })}>
                <span aria-hidden="true">{one.ratio ? I.lock : I.unlock}</span>Keep ratio
              </button>
            </div>
            <div className="cvs-grid2">
              <Num label="X" value={one.x} onChange={(v) => patchSel({ x: Math.round(v) })} />
              <Num label="Y" value={one.y} onChange={(v) => patchSel({ y: Math.round(v) })} />
              <Num label="W" value={one.w} min={1} onChange={(v) => patchSel(sizePatch(one, 'w', v))} />
              <Num label="H" value={one.h} min={1} onChange={(v) => patchSel(sizePatch(one, 'h', v))} />
              <Num label="Turn" unit="deg" value={one.r} onChange={(v) => patchSel({ r: ((Math.round(v) % 360) + 360) % 360 })} />
              <Num label="Radius" value={one.radius} min={0} max={2000} onChange={(v) => patchSel({ radius: v })} />
            </div>
          </div>
        ) : null}
        <div className="cvs-sec">
          <p className="cvs-h5">Align</p>
          <div className="cvs-iconrow">
            {[['left', 'Align left', I.al], ['hcenter', 'Align centers across', I.ac], ['right', 'Align right', I.ar], ['top', 'Align top', I.at], ['vcenter', 'Align middles', I.am], ['bottom', 'Align bottom', I.ab]].map(([k, l, g]) => <button key={k} type="button" className="cvs-mini-ic" aria-label={l} title={l + (chosen.length === 1 ? ' of the board' : '')} onClick={() => setItems(align(board.items, sel, k, board))}>{g}</button>)}
            <button type="button" className="cvs-mini-ic" aria-label="Distribute across" title="Even gaps across, 3 or more" disabled={chosen.length < 3} onClick={() => setItems(distribute(board.items, sel, 'x'))}>{I.dh}</button>
            <button type="button" className="cvs-mini-ic" aria-label="Distribute down" title="Even gaps down, 3 or more" disabled={chosen.length < 3} onClick={() => setItems(distribute(board.items, sel, 'y'))}>{I.dv}</button>
          </div>
          {chosen.length>1 && <Spacing board={board} ids={sel} commit={setItems}/>}
        </div>
        <div className="cvs-sec">
          <p className="cvs-h5">Arrange</p>
          <div className="cvs-btnrow">
            <button type="button" className="cvs-btn" onClick={() => setItems(reorder(board.items, sel, 'top'))}>To front</button>
            <button type="button" className="cvs-btn" onClick={() => setItems(reorder(board.items, sel, 'up'))}>Forward</button>
            <button type="button" className="cvs-btn" onClick={() => setItems(reorder(board.items, sel, 'down'))}>Backward</button>
            <button type="button" className="cvs-btn" onClick={() => setItems(reorder(board.items, sel, 'bottom'))}>To back</button>
            {chosen.length > 1 ? <button type="button" className="cvs-btn" onClick={() => setItems(group(board.items, sel))}>Group</button> : null}
            {chosen.some((i) => i.group) ? <button type="button" className="cvs-btn" onClick={() => setItems(ungroup(board.items, sel))}>Ungroup</button> : null}
            <button type="button" className="cvs-btn" onClick={() => { const r = duplicateOnBoard(board, sel); if (setItems(r.items)) setSel(r.ids); }}>Duplicate</button>
            <button type="button" className="cvs-btn is-danger" onClick={() => { setItems(board.items.filter((i) => !sel.includes(i.id) || i.locked)); setSel([]); }}>Delete</button>
          </div>
        </div>
        <div className="cvs-sec">
          <p className="cvs-h5">Fill and border</p>
          <Color label="Fill" value={one ? one.fill : chosen[0].fill} allowNone onChange={(v) => patchSel({ fill: v })} />
          <Color label="Blend to" value={one ? one.fill2 : chosen[0].fill2} allowNone onChange={(v) => patchSel({ fill2: v })} />
          {f0.fill2 ? <Seg label="Blend type" value={f0.gtype || 'linear'} onChange={(v) => patchSel({ gtype: v })} options={[['linear', 'Linear'], ['radial', 'Radial']]} /> : null}
          {f0.fill2 && f0.gtype !== 'radial' ? <Num label="Angle" unit="deg" value={f0.angle} onChange={(v) => patchSel({ angle: v })} /> : null}
          <Num label="Border" value={one ? one.strokeW : chosen[0].strokeW} min={0} onChange={(v) => patchSel({ strokeW: Math.max(0, v) })} />{(one ? one.strokeW : chosen[0].strokeW) ? <Color label="Border color" value={one ? one.stroke : chosen[0].stroke} onChange={(v) => patchSel({ stroke: v })} /> : null}
        </div>
        {one?.type === 'text' ? (
          <div className="cvs-sec">
            <p className="cvs-h5">Typography</p>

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
            <p className="cvs-h6">Crop</p>
            <Slider label="Zoom" value={one.zoom ?? 1} min={1} max={5} step={0.05} unit="x" onChange={(v) => patchLive({ zoom: v })} onDone={done} />
            <Slider label="Focus across" value={one.ox ?? 50} min={0} max={100} unit="%" onChange={(v) => patchLive({ ox: v })} onDone={done} />
            <Slider label="Focus down" value={one.oy ?? 50} min={0} max={100} unit="%" onChange={(v) => patchLive({ oy: v })} onDone={done} />
            {one.type === 'image' ? (<>
              <p className="cvs-h6">Background</p>
              <div className="cvs-btnrow">
                {!localOnly && <button type="button" className="cvs-btn is-accent" data-testid="cvs-cutout" disabled={!!busy || !onSaveAsset} onClick={() => cutOut('ai')}>{I.wand}<span>Remove background</span></button>}
                <button type="button" className="cvs-btn" disabled={!!busy || !onSaveAsset} onClick={() => cutOut('key')}>Clear a flat color</button>
              </div>
              <p className="cvs-fine">{busy || 'Runs on this device, nothing is uploaded. The result is saved as a new PNG in assets, and Undo puts the original back.'}</p>
            </>) : null}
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
          <label className="cvs-sel"><span>Device</span><select aria-label="Board size" value={(BOARD_SIZES.find((s) => s[2] === board.w && s[3] === board.h) || ['custom'])[0]} onChange={(e) => { const s = BOARD_SIZES.find((x) => x[0] === e.target.value); if (s) scaleBoard(s[2], s[3]); }}>{BOARD_SIZES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}<option value="custom">Your own size</option></select></label>
          <div className="cvs-grid2">
            <Num label="W" value={board.w} min={100} max={4000} onChange={(v) => scaleBoard(v, board.h)} />
            <Num label="H" value={board.h} min={100} max={8000} onChange={(v) => scaleBoard(board.w, v)} />
          </div>
          {board.items.length ? (
            <label className="cvs-toggle"><input type="checkbox" checked={scaleLayers}
              onChange={(e) => setScaleLayers(e.target.checked)} />Scale unlocked layers</label>
          ) : null}
          {boardKey === 'cover' ? <><p className="cvs-fine">Covers are 1600 by 1000, the 16:10 shape of every Explore card.</p>{board.w !== 1600 || board.h !== 1000 ? <button type="button" className="cvs-btn" onClick={() => scaleBoard(1600, 1000)}>Resize to 1600 by 1000</button> : null}</> : <p className="cvs-fine">The page keeps this aspect ratio. Scaling centers the old board inside the new size.</p>}
        </div>
        <div className="cvs-sec">
          <p className="cvs-h5">Background</p>
          <Color label="Color" value={board.bg.color} onChange={(v) => setBoard({ bg: { ...board.bg, color: v } })} />
          <Color label="Blend to" value={board.bg.color2} allowNone onChange={(v) => setBoard({ bg: { ...board.bg, color2: v } })} />
          {board.bg.color2 ? <Seg label="Blend type" value={board.bg.gtype || 'linear'} onChange={(v) => setBoard({ bg: { ...board.bg, gtype: v } })} options={[['linear', 'Linear'], ['radial', 'Radial']]} /> : null}
          {board.bg.color2 && board.bg.gtype !== 'radial' ? <Num label="Angle" unit="deg" value={board.bg.angle} onChange={(v) => setBoard({ bg: { ...board.bg, angle: v } })} /> : null}
          <label className="cvs-sel"><span>Image</span><select aria-label="Background image" value={board.bg.image} onChange={(e) => setBoard({ bg: { ...board.bg, image: e.target.value } })}><option value="">None</option>{imgs.map((p) => <option key={p} value={p}>{p.replace(/^assets\//, '')}</option>)}</select></label>
          {board.bg.image ? <Seg label="Image fit" value={board.bg.fit} onChange={(v) => setBoard({ bg: { ...board.bg, fit: v } })} options={[['cover', 'Fill'], ['contain', 'Whole']]} /> : null}
          {boardKey === 'page' ? <Num label="Space around" value={board.space} min={0} onChange={(v) => setBoard({ space: Math.max(0, v) })} /> : null}
        </div>
        <div className="cvs-sec">
          <p className="cvs-h5">Where it goes</p>
          {boardKey === 'page'
            ? <p className="cvs-fine">Layout changes update the marked sections of index.html and style.css. Keep custom code outside those sections.</p>
            : <p className="cvs-fine">Saved to cover.svg. Choose the drawn cover when publishing.</p>}
          <div className="cvs-btnrow">
            <button type="button" className="cvs-btn" onClick={() => openFile?.(boardKey === 'page' ? 'index.html' : 'cover.svg')}>Open the code</button>
            {boardKey === 'page' && (files['index.html']?.text || '').includes(HTML_START) ? <button type="button" className="cvs-btn" onClick={removeFromPage}>Take off the page</button> : null}
            {board.items.length ? <button type="button" className="cvs-btn is-danger" onClick={() => { if (typeof window !== 'undefined' && !window.confirm('Clear this board? Undo brings it back.')) return; setItems([]); }}>Clear board</button> : null}
          </div>
          {coverBlocked ? <button type="button" className="cvs-btn" onClick={() => { if (typeof window !== 'undefined' && !window.confirm('Replace your own cover.svg with this board?')) return; applyDirect([['cover.svg',canvasSvg(board).replace(/(<svg[^>]*>)/, '$1' + COVER_MARK)]]); }}>Replace cover.svg with this board</button> : null}
        </div>
              <div className="cvs-sec">
          <p className="cvs-h5">Keys</p>
          <dl className="cvs-keys">
            {[['V T R O L', 'Select, text, rectangle, ellipse, line'], ['Shift 1, Shift 2', 'Fit board, zoom to selection'], ['Ctrl Z, Ctrl Shift Z', 'Undo and redo'], ['Ctrl C, X, V', 'Copy, cut and paste'], ['Ctrl D', 'Duplicate'], ['Enter', 'Place the active shape or text at the center'], ['Arrows, Shift arrows', 'Move 1 or 10 px'], ['Alt + arrows', 'Resize 1 px, or 10 with Shift'], ['Escape', 'Cancel the current gesture or deselect'], ['Ctrl G, Ctrl Shift G', 'Group and ungroup'], ['Ctrl Shift L, H', 'Lock and hide'], ['[ and ]', 'Back and forward'], ['Alt', 'Show spacing, or move without snapping'], ["Ctrl '", 'Grid on or off'], ['P', 'Play motion'], ['0 and 1', 'Fit and 100%']].map(([k, v]) => <div key={k} className="cvs-key"><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}
          </dl>
        </div>
</>);
  const effectsPane = f0 ? (<>
        <p className="cvs-h4">{one ? label(one) : chosen.length + ' selected'}</p>
        <div className="cvs-sec">
          <p className="cvs-h5">Layer</p>
          <Slider label="Opacity" value={Math.round(f0.opacity * 100)} min={0} max={100} unit="%" onChange={(v) => patchLive({ opacity: v / 100 })} onDone={done} />
          <label className="cvs-sel"><span>Blend</span><select value={f0.blend || 'normal'} aria-label="Blend mode" onChange={(e) => patchSel({ blend: e.target.value })}>{BLENDS.map((b) => <option key={b} value={b}>{b === 'normal' ? 'Normal' : b.replace('-', ' ').replace(/^./, (c) => c.toUpperCase())}</option>)}</select></label>
          <Num label="Padding" value={f0.pad} min={0} onChange={(v) => patchSel({ pad: Math.max(0, v) })} />
        </div>
        <div className="cvs-sec">
          <p className="cvs-h5">Shadow</p>
          <div className="cvs-grid2">
            <Num label="Soft" value={f0.shadow} min={0} onChange={(v) => patchSel({ shadow: Math.max(0, v) })} />
            <Num label="X" value={f0.shX || 0} onChange={(v) => patchSel({ shX: v })} />
            <Num label="Y" value={f0.shY == null ? +(f0.shadow / 3).toFixed(2) : f0.shY} onChange={(v) => patchSel({ shY: v })} />
            <Num label="Blur" value={f0.blur} min={0} onChange={(v) => patchSel({ blur: Math.max(0, v) })} />
          </div>
          {f0.shadow || f0.shX || f0.shY ? (<>
            <Slider label="Strength" value={Math.round((f0.shA ?? 0.45) * 100)} min={0} max={100} unit="%" onChange={(v) => patchLive({ shA: v / 100 })} onDone={done} />
            <Color label="Shadow color" value={f0.shadowColor} onChange={(v) => patchSel({ shadowColor: v })} />
          </>) : null}
        </div>
        <div className="cvs-sec">
          <p className="cvs-h5">Crop shape</p>
          <div className="cvs-shapes" role="radiogroup" aria-label="Crop shape">
            {SHAPES.map(([k, l]) => <button key={k || 'none'} type="button" role="radio" aria-checked={(f0.mask || '') === k} aria-label={l} title={l} className={'cvs-shape' + ((f0.mask || '') === k ? ' is-on' : '')} onClick={() => patchSel({ mask: k })}><span className="cvs-shape-sw" style={{ clipPath: k ? shapeCss(k) : undefined }} /></button>)}
          </div>
        </div>
        <div className="cvs-sec">
          <p className="cvs-h5">Filters</p>
          <div className="cvs-looks">
            {LOOKS.map(([l, v]) => <button key={l} type="button" className="cvs-look" onClick={() => patchSel(Object.fromEntries(FILTERS.map(([k, , , , dv]) => [k, v[k] ?? dv])))}><span className="cvs-look-sw" style={{ filter: filterCss({ ...Object.fromEntries(FILTERS.map(([k, , , , dv]) => [k, v[k] ?? dv])) }) || undefined }} /><span>{l}</span></button>)}
          </div>
          {FILTERS.map(([k, l, lo, hi, , u]) => <Slider key={k} label={l} value={f0[k] ?? 0} min={lo} max={hi} unit={u === 'deg' ? ' deg' : '%'} onChange={(v) => patchLive({ [k]: v })} onDone={done} />)}
        </div>
        {texts.length ? (
          <div className="cvs-sec">
            <p className="cvs-h5">Text effects</p>
            <div className="cvs-grid2"><Num label="Outline" value={texts[0].tsW || 0} min={0} onChange={(v) => patchSel((i) => (i.type === 'text' ? { tsW: Math.max(0, v) } : {}))} /><Num label="Angle" unit="deg" value={texts[0].cangle ?? 90} onChange={(v) => patchSel((i) => (i.type === 'text' ? { cangle: v } : {}))} /></div>
            {texts[0].tsW ? <Color label="Outline color" value={texts[0].tsC} onChange={(v) => patchSel((i) => (i.type === 'text' ? { tsC: v } : {}))} /> : null}
            <Color label="Letters blend to" value={texts[0].color2} allowNone onChange={(v) => patchSel((i) => (i.type === 'text' ? { color2: v } : {}))} />
            <p className="cvs-h6">Text shadow</p>
            <div className="cvs-grid2">
              <Num label="X" value={texts[0].tShX || 0} onChange={(v) => patchSel((i) => (i.type === 'text' ? { tShX: v, tShC: i.tShC || '#000000' } : {}))} />
              <Num label="Y" value={texts[0].tShY || 0} onChange={(v) => patchSel((i) => (i.type === 'text' ? { tShY: v, tShC: i.tShC || '#000000' } : {}))} />
              <Num label="Soft" value={texts[0].tShB || 0} min={0} max={40} onChange={(v) => patchSel((i) => (i.type === 'text' ? { tShB: Math.min(40, Math.max(0, v)), tShC: i.tShC || '#000000' } : {}))} />
            </div>
            <Color label="Shadow color" value={texts[0].tShC} allowNone onChange={(v) => patchSel((i) => (i.type === 'text' ? { tShC: v } : {}))} />
          </div>
        ) : null}
  </>) : <p className="cvs-fine cvs-empty-pane">Pick something on the board to give it a shadow, a crop shape, filters, a blend mode or text effects.</p>;
  const motionPane = f0 ? (() => {
    const a = animOf(f0);
    const loopKind = a.k === 'pulse' || a.k === 'float';
    return (<>
      <p className="cvs-h4">{one ? label(one) : chosen.length + ' selected'}</p>
      <div className="cvs-sec">
        <p className="cvs-h5">Motion</p>
        <MotionPicker value={a.k} onChange={setAnim} />
        {a.k === 'slide' ? <Seg label="Comes from" value={a.dir} onChange={(v) => setAnim({ dir: v })} options={[['up', 'Below'], ['down', 'Above'], ['left', 'Right'], ['right', 'Left']]} /> : null}
      </div>
      {a.k ? (<>
        <div className="cvs-sec">
          <p className="cvs-h5">Timing</p>
          <div className="cvs-grid2">
            <Num label={loopKind ? 'Cycle' : 'Length'} unit="s" step={0.1} min={0.1} value={a.dur} onChange={(v) => setAnim({ dur: Math.max(0.1, Math.min(30, v)) })} />
            <Num label="Delay" unit="s" step={0.1} min={0} value={a.delay} onChange={(v) => setAnim({ delay: Math.max(0, Math.min(30, v)) })} />
          </div>
          {a.k !== 'typewriter' ? <label className="cvs-sel"><span>Easing</span><select value={a.ease} aria-label="Easing" onChange={(e) => setAnim({ ease: e.target.value })}>{EASE_NAMES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label> : null}
          {!loopKind ? <Seg label="Repeat" value={a.rep} onChange={(v) => setAnim({ rep: v })} options={[['once', 'Play once'], ['loop', 'Repeat']]} /> : null}
          {!loopKind && a.rep === 'loop' ? <Num label="Pause" unit="s" step={0.1} min={0} value={a.hold} onChange={(v) => setAnim({ hold: Math.max(0, Math.min(30, v)) })} /> : null}
          {a.k === 'slide' || a.k === 'float' ? <Slider label="Distance" value={a.dist} min={1} max={20} unit="%" onChange={(v) => setAnim({ dist: v }, true)} onDone={done} /> : null}
        </div>
        <div className="cvs-btnrow">
          <button type="button" className="cvs-btn is-accent" onClick={playMotion}>{I.play}<span>Play</span></button>
          <button type="button" className="cvs-btn" onClick={() => setAnim({ k: '' })}>No motion</button>
        </div>
      </>) : null}
      <p className="cvs-fine">Every element ends where you placed it, so the still frame is your design. Covers keep moving on Explore. Visitors who ask their device for less motion see the still frame.</p>
    </>);
  })() : (<>
    <p className="cvs-fine cvs-empty-pane">Pick something on the board to make it fade, slide, scale, pulse, type itself out or float.</p>
    {moving.length ? <div className="cvs-btnrow"><button type="button" className="cvs-btn is-accent" onClick={toggleMotion}>{play ? I.stop : I.play}<span>{play ? 'Stop' : 'Play ' + moving.length + (moving.length === 1 ? ' moving layer' : ' moving layers')}</span></button></div> : null}
  </>);
  const brandPane = (<>
    <p className="cvs-h4">Brand kit</p>
    <p className="cvs-fine">{localOnly ? 'This kit stays in this browser with this project. Exports include the files you use on the page. Saved swatches and unused logos stay here.' : creator ? 'Saved in this browser for ' + addressHint(creator) + '.' : 'Saved in this browser. You can keep a separate kit for each creator wallet.'}</p>
    <div className="cvs-sec">
      <div className="cvs-sec-head"><p className="cvs-h5">Colors</p><button type="button" className="cvs-mini" onClick={saveSelColors}>{chosen.length ? 'Save from selection' : 'Save background'}</button></div>
      <div className="cvs-swatches">
        {kit.colors.map((c, k) => <span key={c} className="cvs-swatch-w"><button type="button" className="cvs-swatch" style={{ background: c }} aria-label={'Use ' + c} title={c + (chosen.length ? ', apply to the selection' : ', apply to the background')} onClick={() => applyColor(c)} /><button type="button" className="cvs-swatch-x" aria-label={'Remove ' + c} onClick={() => dropKit('colors', k)}>{I.x}</button></span>)}
        <label className="cvs-swatch is-add" title="Add a color"><input type="color" aria-label="Add a color" defaultValue="#49eacb" onChange={(e) => { const v = e.target.value; clearTimeout(colorTimer.current); colorTimer.current = setTimeout(() => addKit('colors', v), 350); }} />{I.plus}</label>
      </div>
    </div>
    <div className="cvs-sec">
      <div className="cvs-sec-head"><p className="cvs-h5">Gradients</p><button type="button" className="cvs-mini" onClick={saveSelGradient}>Save current</button></div>
      {kit.gradients.length ? <div className="cvs-swatches">{kit.gradients.map((g, k) => <span key={k} className="cvs-swatch-w"><button type="button" className="cvs-swatch is-wide" style={{ background: g.type === 'radial' ? 'radial-gradient(circle, ' + g.a + ', ' + g.b + ')' : 'linear-gradient(' + g.angle + 'deg, ' + g.a + ', ' + g.b + ')' }} aria-label={'Use gradient ' + g.a + ' to ' + g.b} onClick={() => applyGradient(g)} /><button type="button" className="cvs-swatch-x" aria-label="Remove gradient" onClick={() => dropKit('gradients', k)}>{I.x}</button></span>)}</div> : <p className="cvs-fine">Give something a Blend to color, then save it here.</p>}
    </div>
    <div className="cvs-sec">
      <div className="cvs-sec-head"><p className="cvs-h5">Fonts</p><button type="button" className="cvs-mini" disabled={!texts.length} onClick={saveSelFont}>Save from text</button></div>
      {kit.fonts.length ? <div className="cvs-kit-fonts">{kit.fonts.map((f, k) => <span key={k} className="cvs-kit-font"><button type="button" style={{ fontFamily: f.stack, fontWeight: f.weight }} disabled={!texts.length} title={texts.length ? 'Apply to the picked text' : 'Pick a text first'} onClick={() => patchSel((i) => (i.type === 'text' ? { font: f.stack, weight: f.weight, ...(f.size ? { size: f.size } : {}) } : {}))}>{f.label}<em>{f.weight}{f.size ? ', ' + f.size + ' px' : ''}</em></button><button type="button" className="cvs-mini-ic" aria-label={'Remove ' + f.label} onClick={() => dropKit('fonts', k)}>{I.x}</button></span>)}</div> : <p className="cvs-fine">Pick a text and save its font, weight and size as a brand style.</p>}
    </div>
    <div className="cvs-sec">
      <div className="cvs-sec-head"><p className="cvs-h5">Logos</p><label className="cvs-mini cvs-upload">Upload<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={onLogoFile} /></label></div>
      {kit.logos.length ? <div className="cvs-logos">{kit.logos.map((l, k) => <span key={l.name + k} className="cvs-logo-w"><button type="button" className="cvs-logo" title={'Place ' + l.name} disabled={!onSaveAsset} onClick={() => placeLogo(l)}><img src={'data:' + mimeOf(l.name) + ';base64,' + l.data} alt="" /></button><button type="button" className="cvs-swatch-x" aria-label={'Remove ' + l.name} onClick={() => dropKit('logos', k)}>{I.x}</button></span>)}</div> : <p className="cvs-fine">Upload a logo once and place it on any board in one click.</p>}
      {one?.type === 'image' && one.src && files[one.src] ? <button type="button" className="cvs-btn" onClick={() => { const f = files[one.src]; addLogoBytes(one.src.split('/').pop(), f.bytes ? new Uint8Array(f.bytes) : new TextEncoder().encode(f.text || '')); }}>Save the picked image as a logo</button> : null}
    </div>
  </>);
  const exportPane = (<>
    <p className="cvs-h4">Export {boardKey === 'cover' ? 'the cover' : 'the page'}</p>
    <div className="cvs-sec">
      <p className="cvs-h5">PNG</p>
      <Seg label="PNG size" value={String(pngScale)} onChange={(v) => setPngScale(+v)} options={[['1', '1x'], ['2', '2x'], ['3', '3x'], ['4', '4x']]} />
      <p className="cvs-fine">{board.w * pngScale} by {board.h * pngScale} px, every picture and font included. Motion shows as its still frame.</p>
      <div className="cvs-btnrow">
        <button type="button" className="cvs-btn is-accent" data-testid="cvs-export-png" disabled={!!busy || !board.items.length} onClick={() => doExport('png')}>{I.down}<span>Download PNG</span></button>
        <button type="button" className="cvs-btn" disabled={!!busy || !board.items.length || !onSaveAsset} onClick={() => doExport('png', true)}>Save to assets</button>
      </div>
    </div>
    <div className="cvs-sec">
      <p className="cvs-h5">SVG</p>
      <p className="cvs-fine">Includes all visible layers at both screen sizes. Pictures and your fonts are embedded{board.items.some((i) => i.type === 'video') ? ', and videos are left out' : ''}.</p>
      <div className="cvs-btnrow"><button type="button" className="cvs-btn" data-testid="cvs-export-svg" disabled={!!busy || !board.items.length} onClick={() => doExport('svg')}>{I.down}<span>Download SVG</span></button></div>
    </div>
    {busy ? <p className="cvs-fine" role="status">{busy}</p> : null}
  </>);
  const props = (
    <aside className="cvs-props" aria-label="Properties" data-testid="cvs-props">
      <div className="cvs-rtabs" role="tablist" aria-label="Panels">
        {RIGHT_TABS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={rtab === k} className={rtab === k ? 'is-on' : ''} data-testid={'cvs-rtab-' + k} onClick={() => setRtab(k)}>{l}</button>)}
      </div>
      <div className="cvs-pane" role="tabpanel">
        {rtab === 'design' ? designPane : rtab === 'effects' ? effectsPane : rtab === 'motion' ? motionPane : rtab === 'brand' ? brandPane : exportPane}
      </div>
    </aside>
  );

  if (problem) return (
    <div className="cvs-root" data-testid="ide-canvas">
      <p className="cvs-err" role="alert">{problem} Correct the file before editing this board.</p>
      <button type="button" className="cvs-btn" onClick={() => openFile?.(CANVAS_FILE)}>Open {CANVAS_FILE}</button>
    </div>
  );
  return (
    <div className={'cvs-root' + (phone ? ' is-phone' : '')} data-testid="ide-canvas" data-focus={focusBoard} onKeyDown={onKey}>
      <div className="cvs-bar" role="toolbar" aria-label="Canvas tools">
        {!phone ? <button type="button" className="desk-inspector" aria-pressed={libraryOpen}
          onClick={() => setLibraryOpen(!libraryOpen)}>{I.layers}Library</button> : null}
        <Seg label="Board" value={boardKey} onChange={(key) => switchBoard(key)} options={[['page', 'Page'], ['cover', 'Cover']]} />
        <span className="cvs-sep" />
        <div className="cvs-tools">
          {TOOLS.map(([k, l]) => <button key={k} type="button" className={'cvs-tool' + (!pan && tool === k ? ' is-on' : '')} aria-pressed={!pan && tool === k} aria-label={l} title={l} onClick={() => { setPan(false); setTool(k); setPickMedia(''); stageRef.current?.focus({ preventScroll: true }); }} data-testid={'cvs-tool-' + k}>{I[k]}</button>)}
          <button type="button" className={'cvs-tool' + (pickMedia === 'image' ? ' is-on' : '')} aria-label="Image" title="Image from assets" onClick={() => setPickMedia(pickMedia === 'image' ? '' : 'image')}>{I.image}</button>
          {boardKey === 'page' ? <button type="button" className={'cvs-tool' + (pickMedia === 'video' ? ' is-on' : '')} aria-label="Video" title="Video from assets" onClick={() => setPickMedia(pickMedia === 'video' ? '' : 'video')}>{I.video}</button> : null}
        </div>
        <span className="cvs-sep" />
        <button type="button" className="cvs-tool" aria-label="Undo" title="Undo (Ctrl Z)" disabled={!hist.past.length} onClick={undo}>{I.undo}</button>
        <button type="button" className="cvs-tool" aria-label="Redo" title="Redo (Ctrl Shift Z)" disabled={!hist.future.length} onClick={redo}>{I.redo}</button>
        <span className="cvs-grow" />
        {phone ? <button type="button" className="cvs-btn cvs-view" aria-expanded={viewOpen}
          onClick={() => setViewOpen(!viewOpen)}>View <span aria-hidden="true">{viewOpen ? '−' : '+'}</span></button> : null}
        {focusBoard && <WorkspaceSlot />}
        {!phone || viewOpen ? <div className="cvs-view-options">
        <button type="button" className="desk-inspector" aria-pressed={pan} title="Drag or use arrows to pan. Hold Space to pan temporarily. Use + and − to zoom."
          onClick={() => { setPan(!pan); setTool('select'); setPickMedia(''); stageRef.current?.focus({ preventScroll: true }); }}>Pan</button>
        <button type="button" className="desk-inspector" aria-pressed={focusBoard} title="Expand the design workspace. Escape to exit."
          onClick={() => setFocusBoard(!focusBoard)}>{focusBoard ? 'Exit full screen' : 'Full screen'}</button>
        <button type="button" className={'cvs-tool is-play' + (play ? ' is-on' : '')} aria-pressed={!!play} aria-label={play ? 'Stop motion' : 'Play motion'} title={(play ? 'Stop' : 'Play') + ' motion (P)'} disabled={!moving.length && !play} onClick={toggleMotion} data-testid="cvs-play">{play ? I.stop : I.play}</button>
        <span className="cvs-sep" />
        <div className="cvs-toggles" role="group" aria-label="Guides">
          <button type="button" className={'cvs-tool' + (snapOn ? ' is-soft' : '')} aria-pressed={snapOn} aria-label="Snap" title="Smart snapping to edges and centers (hold Alt to move freely)" onClick={() => setSnapOn(!snapOn)}>{I.magnet}</button>
          <button type="button" className={'cvs-tool' + (rulers ? ' is-soft' : '')} aria-pressed={rulers} aria-label="Rulers" title="Rulers" onClick={() => setRulers(!rulers)}>{I.ruler}</button>
          <button type="button" className={'cvs-tool' + (measureOn ? ' is-soft' : '')} aria-pressed={measureOn} aria-label="Spacing" title="Show spacing while you move (hold Alt to see it any time)" onClick={() => { setMeasureOn(!measureOn); writePref('measure', !measureOn); }}>{I.measure}</button>
          <button type="button" className={'cvs-tool' + (grid.on ? ' is-soft' : '')} aria-pressed={grid.on} aria-label="Grid" title="Grid (Ctrl ')" onClick={() => setGrid({ ...grid, on: !grid.on })} data-testid="cvs-grid-toggle">{I.grid}</button>
          {grid.on ? <label className="cvs-gridsel" title="Grid size in px"><select aria-label="Grid size" value={grid.size} onChange={(e) => setGrid({ ...grid, size: +e.target.value })}>{GRID_SIZES.map((g) => <option key={g} value={g}>{g} px</option>)}</select></label> : null}
          {grid.on ? <button type="button" className={'cvs-tool' + (grid.snap ? ' is-soft' : '')} aria-pressed={grid.snap} aria-label="Snap to grid" title="Snap to grid" onClick={() => setGrid({ ...grid, snap: !grid.snap })}>{I.magnet}<span className="cvs-tool-sub">#</span></button> : null}
        </div>
        <Seg label="Zoom" value={zoom.preset || zoom} onChange={key => zoomAtCenter(Number(key), key)} options={[['fit', 'Fit'], ['0.5', '50%'], ['1', '100%']]} />
        {!phone ? <button type="button" className="desk-inspector" aria-pressed={propertiesOpen}
          onClick={() => setPropertiesOpen(!propertiesOpen)}>Properties</button> : null}
        </div> : null}
      </div>
      {tool !== 'select' && !pickMedia ? (
        <div className="cvs-draw-help">
          <span>{phone ? 'Tap or drag to draw' : 'Drag to draw or press Enter to place at center'}</span>
          <button type="button" className="cvs-btn" onClick={() => placeItem(tool)}>Place at center</button>
        </div>
      ) : null}
      {pickMedia ? (
        <div className="cvs-media" role="dialog" aria-label={pickMedia === 'image' ? 'Pick an image' : 'Pick a video'}>
          {(pickMedia === 'image' ? imgs : vids).length ? (pickMedia === 'image' ? imgs : vids).map((p) => (
            <button key={p} type="button" className="cvs-media-it" onClick={() => addMedia(pickMedia, p)} title={p}>
              {pickMedia === 'image' ? <img src={urlOf(p)} alt="" /> : <span className="cvs-video">{I.video}</span>}<span>{p.replace(/^assets\//, '')}</span>
            </button>
          )) : <p className="cvs-fine">No {pickMedia === 'image' ? 'images' : 'videos'} in assets yet. <button type="button" className="cvs-link" onClick={() => { setPickMedia(''); openAssets?.(); }}>Upload in Assets</button></p>}
        </div>
      ) : null}

      <div className="cvs-body" data-library={libraryOpen} data-properties={propertiesOpen}
        style={{ '--library-width': libraryWidth + 'px', '--props-width': propertiesWidth + 'px' }}>
        {phone || !libraryOpen ? null : layers}
        {stageView}
        {!phone && libraryOpen && <PanelHandle label="Resize library" value={libraryWidth} onChange={setLibraryWidth} min={188} max={320} />}
        {!phone && propertiesOpen && <PanelHandle label="Resize properties" value={propertiesWidth} onChange={setPropertiesWidth} min={252} max={380} right />}
        {phone ? (
          <div className="cvs-pane-tabs" role="tablist" aria-label="Panel under the board">
            <button type="button" role="tab" aria-selected={pane === 'layers'} className={pane === 'layers' ? 'is-on' : ''} onClick={() => setPane('layers')}>Layers{board.items.length ? <span className="cvs-pane-n">{board.items.length}</span> : null}</button>
            <button type="button" role="tab" aria-selected={pane === 'props'} className={pane === 'props' ? 'is-on' : ''} onClick={() => setPane('props')}>{chosen.length ? 'Edit selection' : 'Board'}</button>
          </div>
        ) : null}
        {phone ? (pane === 'props' ? props : layers) : propertiesOpen ? props : null}
      </div>
    </div>
  );
}
