// DesignInspector.jsx. One Design and Assets panel beside the code: colour, type, media, shape and data.
import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react';
import IdeAssets from './IdeAssets.jsx';
import IdeData from './IdeData.jsx';
import IdeStyle from './IdeStyle.jsx';
import IdeTokens from './IdeTokens.jsx';
import CoverCard from './CoverCard.jsx';
import { hexToRgb, rgbToHsl, colorCss, FONT_STACKS } from './ideStyle.js';
import { addToken, colorHex } from './ideTokens.js';
import { align, distribute, newItem, libraryItem } from './ideCanvas.js';
import { COVER_FILE } from './coverCode.js';
import { COVER_TOKENS } from '../../lib/platform/movingCover.js';
import { DATA_FILE, readDataConfig } from '../../lib/platform/siteData.js';
import { DESIGN_TABS } from './studioWorkspace.js';
import {
  rgbHex, hslHex, hexHsv, hsvHex, ratio, contrastLevels, nearestPassing, harmony, cssPath, paletteOf, putSection,
  OPEN_FONTS, projectFonts, ROLES, defaultRoles, typeScale, typeCssFor, pageWords, writeBoard, boardOf,
  PRIMITIVES, addShape, layoutCss, spacingCss, bindCover, addPageBinding, COVER_MARK,
  coverValueList, putCoverDataValue, dropCoverDataValue, coverDataProblem,
} from './designInspector.js';

const IdeDesign = lazy(() => import('./IdeDesign.jsx'));
const STYLE_COLOUR = ['color', 'gradient'];
const STYLE_SHAPE = ['shape', 'box', 'motion'];
const GEN_TYPE = ['type'];
const GEN_SHAPE = ['layout', 'blocks', 'motion', 'scene', 'sound'];
const GEN_CHECK = ['check'];
const GEN_COLOUR = ['color'];

const PickCtx = createContext(null);
function More({ title, children, tools }) {
  const picked = useContext(PickCtx);
  const hit = !!(tools && picked && tools[0] === picked.area && tools[1].includes(picked.tool));
  const [open, setOpen] = useState(hit);
  const [seen, setSeen] = useState(picked);
  if (seen !== picked) { setSeen(picked); if (hit) setOpen(true); }
  return (
    <details className="sw-more" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{title}</summary>
      {open ? <div className="sw-more-body"><Suspense fallback={<p className="ide-fine">Loading</p>}>{children}</Suspense></div> : null}
    </details>
  );
}
function Seg({ label, items, value, onChange, className = '' }) {
  return (
    <div className={'sw-seg ' + className} role="group" aria-label={label}>
      {items.map(([k, l]) => <button key={k} type="button" aria-pressed={value === k} className={value === k ? 'is-on' : ''} onClick={() => onChange(k)}>{l}</button>)}
    </div>
  );
}
function Field({ label, children }) { return <label className="sw-field"><span>{label}</span>{children}</label>; }
function NumIn({ label, value, onChange, min = 0, max = 255, step = 1 }) {
  return <Field label={label}><input className="ide-input" type="number" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || 0)))} /></Field>;
}
function Swatch({ label, value, onChange }) {
  return (
    <label className="sw-swatch-field">
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} />
      <span>{label}</span><code>{value}</code>
    </label>
  );
}

function Picker({ value, onChange }) {
  const hsv = hexHsv(value);
  const [hue, setHue] = useState(hsv.h);
  const [hex, setHex] = useState(value);
  const [last, setLast] = useState(value);
  if (last !== value) { setLast(value); setHex(value); if (hsv.s > 0.01 && hsv.v > 0.01) setHue(hsv.h); }
  const [mode, setMode] = useState('rgb');
  const rgb = hexToRgb(value); const hsl = rgbToHsl(rgb);
  const at = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const s = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const v = 1 - Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    onChange(hsvHex({ h: hue, s, v }));
  };
  const key = (e) => {
    const d = e.shiftKey ? 0.1 : 0.02;
    const m = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, d], ArrowDown: [0, -d] }[e.key];
    if (!m) return;
    e.preventDefault();
    onChange(hsvHex({ h: hue, s: Math.max(0, Math.min(1, hsv.s + m[0])), v: Math.max(0, Math.min(1, hsv.v + m[1])) }));
  };
  const drop = async () => { try { const r = await new window.EyeDropper().open(); const c = colorHex(r.sRGBHex); if (c) onChange(c); } catch { /* closed */ } };
  return (
    <div className="sw-picker">
      <div className="sw-sv" role="slider" tabIndex={0} aria-label="Saturation and brightness" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(hsv.s * 100)}
        aria-valuetext={'Saturation ' + Math.round(hsv.s * 100) + ', brightness ' + Math.round(hsv.v * 100)}
        style={{ backgroundColor: hsvHex({ h: hue, s: 1, v: 1 }) }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); at(e); }}
        onPointerMove={(e) => { if (e.buttons) at(e); }} onKeyDown={key}>
        <span style={{ left: hsv.s * 100 + '%', top: (1 - hsv.v) * 100 + '%', background: value }} />
      </div>
      <input className="sw-hue" type="range" min="0" max="359" value={Math.round(hue)} aria-label="Hue"
        onChange={(e) => { const h = Number(e.target.value); setHue(h); onChange(hsvHex({ ...hsv, h })); }} />
      <div className="sw-row">
        <input className="ide-input sw-mono" aria-label="Hex" value={hex} spellCheck="false" onChange={(e) => { setHex(e.target.value); const c = e.target.value.trim(); if (/^#[0-9a-f]{6}$/i.test(c)) onChange(c.toLowerCase()); }} onBlur={() => setHex(value)} />
        {typeof window !== 'undefined' && 'EyeDropper' in window ? <button type="button" className="ide-btn ide-btn-sm" onClick={drop}>Pick from screen</button> : null}
      </div>
      <Seg label="Colour values" items={[['rgb', 'RGB'], ['hsl', 'HSL']]} value={mode} onChange={setMode} />
      <div className="sw-grid3">
        {mode === 'rgb'
          ? ['r', 'g', 'b'].map((k) => <NumIn key={k} label={k.toUpperCase()} value={rgb[k]} onChange={(n) => onChange(rgbHex({ ...rgb, [k]: n }))} />)
          : [['h', 360], ['s', 100], ['l', 100]].map(([k, max]) => <NumIn key={k} label={k.toUpperCase()} max={max} value={hsl[k]} onChange={(n) => onChange(hslHex({ ...hsl, [k]: n }))} />)}
      </div>
    </div>
  );
}

function Colour({ files, target, write, board, toast, onInsert, activePath, onJump, cid }) {
  const palette = useMemo(() => paletteOf(files), [files]);
  const cover = boardOf(files, 'cover');
  const [color, setColor] = useState(target === 'cover' ? cover.bg.color : (palette[0]?.hex || '#49eacb'));
  const [alpha, setAlpha] = useState(1);
  const [name, setName] = useState('');
  const [fg, setFg] = useState('#ffffff');
  const [bg, setBg] = useState(target === 'cover' ? cover.bg.color : '#0c0f12');
  const path = cssPath(files);
  const r = ratio(fg, bg);
  const fix = r < 4.5 ? nearestPassing(fg, bg) : '';
  const save = () => {
    if (!name.trim()) { toast('Name this colour first, for example accent.'); return; }
    write(path, addToken(files[path]?.text || '', name, colorCss(color, alpha)));
    toast('Saved ' + name.trim() + ' in ' + path + '.'); setName('');
  };
  return (
    <div className="sw-stack">
      {target === 'page' ? (
        <section className="sw-sec">
          <h3>Your colours</h3>
          {palette.length ? (
            <div className="sw-palette">
              {palette.map((p) => (
                <button key={p.path + p.tok.start} type="button" className="sw-chip" onClick={() => { setColor(p.hex); setName(p.tok.name.slice(2)); }}>
                  <i style={{ background: p.hex }} /><span>{p.tok.name}</span><code>{p.hex}</code>
                </button>
              ))}
            </div>
          ) : <p className="ide-fine">No colour variables in your CSS yet. Pick a colour and save it with a name.</p>}
        </section>
      ) : null}
      <section className="sw-sec">
        <h3>Picker</h3>
        <Picker value={color} onChange={setColor} />
        {target === 'page' ? (<>
          <Field label={'Opacity ' + Math.round(alpha * 100) + '%'}><input type="range" min="0" max="1" step="0.01" value={alpha} onChange={(e) => setAlpha(Number(e.target.value))} /></Field>
          <div className="sw-row">
            <input className="ide-input" aria-label="Colour name" placeholder="accent" value={name} onChange={(e) => setName(e.target.value)} />
            <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" onClick={save}>Save</button>
          </div>
        </>) : (
          <div className="sw-row">
            <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" onClick={() => board({ ...cover, bg: { ...cover.bg, color } }, 'Cover background updated.')}>Use as background</button>
            <button type="button" className="ide-btn ide-btn-sm" onClick={() => board({ ...cover, bg: { ...cover.bg, color2: color } }, 'Cover blend updated.')}>Blend to this</button>
            <button type="button" className="ide-btn ide-btn-sm" onClick={() => board({ ...cover, items: cover.items.map((i) => (i.type === 'text' ? { ...i, color } : i)) }, 'Cover text updated.')}>Use for text</button>
          </div>
        )}
        <div className="sw-harmony" aria-label="Harmony">
          {harmony(color).map((h, i) => <button key={i} type="button" style={{ background: h.hex }} title={h.name + ' ' + h.hex} aria-label={h.name + ' ' + h.hex} onClick={() => setColor(h.hex)} />)}
        </div>
      </section>
      <section className="sw-sec" data-testid="sw-contrast">
        <h3>Contrast</h3>
        <Swatch label="Text" value={fg} onChange={setFg} />
        <Swatch label="Background" value={bg} onChange={setBg} />
        <div className="sw-row">
          <button type="button" className="ide-btn ide-btn-sm" onClick={() => setFg(color)}>Picked as text</button>
          <button type="button" className="ide-btn ide-btn-sm" onClick={() => setBg(color)}>Picked as background</button>
        </div>
        <div className="sw-contrast" style={{ color: fg, background: bg }}><strong>{r.toFixed(2)} to 1</strong><span>Sample text</span></div>
        <div className="sw-pills">{contrastLevels(r).map(([l, ok]) => <span key={l} className={'sw-pill ' + (ok ? 'is-ok' : 'is-bad')}>{l} {ok ? 'pass' : 'fail'}</span>)}</div>
        {fix ? (<>
          <p className="sw-warn">This pair is below 4.5 to 1, so small text and button labels are hard to read.</p>
          <button type="button" className="ide-btn ide-btn-sm" onClick={() => setFg(fix)}>Use {fix}, the nearest passing shade</button>
        </>) : null}
      </section>
      {target === 'page' ? (<>
        <section className="sw-sec"><h3>Tokens</h3><IdeTokens files={files} onWrite={write} onJump={onJump} setToast={toast} /></section>
        <More title="Gradient and colour code" tools={['style', STYLE_COLOUR]}><IdeStyle only={STYLE_COLOUR} files={files} activePath={activePath} onInsert={onInsert} /></More>
        <More title="Colour ramps" tools={['design', GEN_COLOUR]}><IdeDesign only={GEN_COLOUR} files={files} cid={cid} activePath={activePath} onInsert={onInsert} onWrite={write} setToast={toast} /></More>
        <More title="Check reading and speed" tools={['design', GEN_CHECK]}><IdeDesign only={GEN_CHECK} files={files} cid={cid} activePath={activePath} onInsert={onInsert} onWrite={write} setToast={toast} /></More>
      </>) : null}
    </div>
  );
}

function useFonts(files, fonts) {
  const key = fonts.map((f) => f.path).join('|');
  useEffect(() => {
    if (typeof FontFace === 'undefined' || !document.fonts) return undefined;
    const added = [];
    for (const f of fonts) {
      const bytes = files[f.path]?.bytes; if (!bytes) continue;
      try { const face = new FontFace(f.family, bytes.slice ? bytes.slice().buffer : bytes, { weight: f.weight }); document.fonts.add(face); added.push(face); face.load().catch(() => {}); } catch { /* skip */ }
    }
    return () => added.forEach((f) => document.fonts.delete(f));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}

function Type({ files, target, write, board, toast, onUpload, onSaveAsset, onInsert, activePath, cid }) {
  const fonts = useMemo(() => projectFonts(files), [files]);
  useFonts(files, fonts);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const up = useRef(null);
  const [roles, setRoles] = useState(defaultRoles);
  const [base, setBase] = useState(16);
  const [step, setStep] = useState(1.25);
  const [tabular, setTabular] = useState(true);
  const [width, setWidth] = useState(320);
  const words = pageWords(files['index.html']?.text);
  const path = cssPath(files);
  const found = OPEN_FONTS.filter((f) => !files[f.path] && f.family.toLowerCase().includes(q.trim().toLowerCase()));
  const add = async (f) => {
    setBusy(f.family);
    try {
      const res = await fetch(f.url);
      if (!res.ok) throw new Error(String(res.status));
      onSaveAsset(f.path, new Uint8Array(await res.arrayBuffer()));
      toast(f.family + ' is now in ' + f.path + '.');
    } catch { toast(f.family + ' could not be added. Try again.'); } finally { setBusy(''); }
  };
  const setRole = (id, patch) => setRoles((r) => ({ ...r, [id]: { ...r[id], ...patch } }));
  const stackOf = (r) => (r.family ? '"' + r.family + '", ' : '') + r.fallback;
  const apply = () => {
    if (target === 'cover') {
      const b = boardOf(files, 'cover'); const r = roles.headings;
      board({ ...b, items: b.items.map((i) => (i.type === 'text' ? { ...i, font: stackOf(r), weight: r.weight } : i)) }, 'Cover text updated.');
      return;
    }
    write(path, putSection(files[path]?.text || '', 'type', typeCssFor({ roles, base, step, tabular, fonts, css: path })));
    toast('Type settings written to ' + path + '.');
  };
  const scale = typeScale(base, step);
  return (
    <div className="sw-stack">
      <section className="sw-sec">
        <h3>Fonts</h3>
        {fonts.length ? <div className="sw-list">{fonts.map((f) => <div key={f.path} className="sw-font"><span style={{ fontFamily: '"' + f.family + '"' }}>{f.family}</span><code>{f.path.split('/').pop()}</code></div>)}</div>
          : <p className="ide-fine">No fonts in this project yet.</p>}
        <button type="button" className="ide-btn ide-btn-sm" onClick={() => up.current?.click()}>Upload a font</button>
        <input ref={up} type="file" multiple className="ide-sr" accept=".woff2,.woff,.ttf,.otf" aria-label="Upload font files" onChange={(e) => { onUpload(e.target.files); e.target.value = ''; }} />
        <input className="ide-input" type="search" aria-label="Find a font family" placeholder="Find an open font family" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="sw-list sw-scroll">
          {found.map((f) => (
            <div key={f.family} className="sw-font"><span>{f.family}</span>
              <button type="button" className="ide-btn ide-btn-sm" disabled={!!busy} aria-label={'Add ' + f.family} onClick={() => add(f)}>{busy === f.family ? 'Adding' : 'Add'}</button></div>
          ))}
          {!found.length ? <p className="ide-fine">No match here. Upload any font file you have.</p> : null}
        </div>
        <p className="ide-fine">Added fonts are copied into assets/fonts, so your published page carries its own fonts.</p>
      </section>
      <section className="sw-sec">
        <h3>{target === 'cover' ? 'Cover text' : 'Roles'}</h3>
        {(target === 'cover' ? ROLES.slice(0, 1) : ROLES).map(([id, label]) => {
          const r = roles[id];
          return (
            <fieldset key={id} className="sw-role">
              <legend>{target === 'cover' ? 'All cover text' : label}</legend>
              <Field label="Family"><select className="ide-input" value={r.family} onChange={(e) => setRole(id, { family: e.target.value })}>
                <option value="">System stack only</option>{fonts.map((f) => <option key={f.path} value={f.family}>{f.family}</option>)}</select></Field>
              <div className="sw-grid2">
                <Field label="Weight"><select className="ide-input" value={r.weight} onChange={(e) => setRole(id, { weight: Number(e.target.value) })}>{[300, 400, 500, 600, 700, 800, 900].map((w) => <option key={w}>{w}</option>)}</select></Field>
                <Field label="Fallback"><select className="ide-input" value={r.fallback} onChange={(e) => setRole(id, { fallback: e.target.value })}>{FONT_STACKS.map(([n, s]) => <option key={n} value={s}>{n}</option>)}</select></Field>
              </div>
            </fieldset>
          );
        })}
      </section>
      {target === 'page' ? (
        <section className="sw-sec">
          <h3>Scale</h3>
          <div className="sw-grid2">
            <NumIn label="Base size" min={12} max={24} value={base} onChange={setBase} />
            <Field label="Ratio"><select className="ide-input" value={step} onChange={(e) => setStep(Number(e.target.value))}>{[1.125, 1.2, 1.25, 1.333].map((s) => <option key={s}>{s}</option>)}</select></Field>
          </div>
          <Seg label="Specimen width" items={[[320, '320'], [1440, '1440']]} value={width} onChange={setWidth} />
          <div className="sw-specimen" data-width={width}>
            <div style={{ width, zoom: width === 1440 ? 0.5 : 1 }}>
              {[...scale].reverse().map((s, i) => <p key={s + '-' + i} style={{ fontSize: s, fontFamily: stackOf(i < 3 ? roles.headings : roles.body), fontWeight: (i < 3 ? roles.headings : roles.body).weight }}>{words}</p>)}
            </div>
          </div>
          <label className="sw-check"><input type="checkbox" checked={tabular} onChange={(e) => setTabular(e.target.checked)} /> Tabular numbers for amounts, DAA and timers</label>
        </section>
      ) : null}
      <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" onClick={apply}>{target === 'cover' ? 'Apply to cover text' : 'Apply to ' + path}</button>
      {target === 'page' ? <More title="Font pairing and fluid sizes" tools={['design', GEN_TYPE]}><IdeDesign only={GEN_TYPE} files={files} cid={cid} activePath={activePath} onInsert={onInsert} onWrite={write} setToast={toast} /></More> : null}
    </div>
  );
}

function Media({ files, target, cover, title, coverTool, assets }) {
  const [card, setCard] = useState(320);
  const frame = (
    <section className="sw-sec">
      <h3>Cover frame</h3>
      <Seg label="Card preview" items={[[320, '320 card'], [1440, '1440 card']]} value={card} onChange={setCard} />
      <CoverCard files={files} cover={cover} title={title} width={card === 320 ? 296 : 420} safe />
      {target === 'cover' ? coverTool : <More title="Choose or crop the cover">{coverTool}</More>}
    </section>
  );
  return (
    <div className="sw-stack">
      {target === 'cover' ? frame : null}
      <section className="sw-sec"><h3>Library</h3><div className="sw-embed"><IdeAssets files={files} {...assets} /></div></section>
      {target === 'page' ? frame : null}
    </div>
  );
}

function Shape({ files, target, write, board, toast, onInsert, activePath, cid }) {
  const [o, setO] = useState({ kind: 'rect', size: 240, fill: '#49eacb', fill2: '#0b2b25', gradient: false, angle: 135, gtype: 'linear', stroke: '#ffffff', strokeW: 0, radius: 16, sides: 6 });
  const set = (p) => setO((x) => ({ ...x, ...p }));
  const b = boardOf(files, target);
  const [lay, setLay] = useState({ selector: '.layout', kind: 'grid', columns: 2, gap: 16, align: 'center', justify: 'flex-start' });
  const svgIn = useRef(null);
  const path = cssPath(files);
  const [grid, setGrid] = useState(() => { try { return !!JSON.parse(localStorage.getItem('covex:canvas:grid') || '{}').on; } catch { return false; } });
  const insert = () => board(addShape(b, o).board, 'Shape added to the ' + target + ' board.');
  const importSvg = async (file) => {
    if (!file) return;
    const text = await file.text();
    if (!/<svg\b/i.test(text)) { toast('That file is not an SVG.'); return; }
    const name = 'assets/' + file.name.replace(/\.svg$/i, '').replace(/[^A-Za-z0-9_-]+/g, '-').toLowerCase() + '.svg';
    let p = name; for (let n = 2; files[p]; n += 1) p = name.replace(/\.svg$/, '-' + n + '.svg');
    write(p, text);
    const spot = libraryItem('image', b);
    const item = newItem('image', b, { id: spot.id, x: spot.x, y: spot.y, src: p, fit: 'contain', fill: '', name: file.name });
    board({ ...b, items: [...b.items, item] }, 'SVG added to the ' + target + ' board.');
  };
  const ids = b.items.filter((i) => !i.locked && !i.hidden).map((i) => i.id);
  const toggleGrid = (on) => { setGrid(on); try { localStorage.setItem('covex:canvas:grid', JSON.stringify({ on, size: 8, snap: true })); } catch { /* Session only. */ } };
  return (
    <div className="sw-stack">
      <section className="sw-sec">
        <h3>Add a shape</h3>
        <Seg label="Shape" items={PRIMITIVES} value={o.kind} onChange={(kind) => set({ kind })} className="is-wrap" />
        <div className="sw-shape-view"><i style={{
          background: o.gradient ? (o.gtype === 'radial' ? 'radial-gradient(' + o.fill + ', ' + o.fill2 + ')' : 'linear-gradient(' + o.angle + 'deg, ' + o.fill + ', ' + o.fill2 + ')') : o.fill,
          borderRadius: o.kind === 'ellipse' ? '50%' : o.kind === 'rect' ? Math.min(48, o.radius) : 0,
          border: o.kind !== 'line' && o.strokeW ? Math.min(12, o.strokeW) + 'px solid ' + o.stroke : 0,
          height: o.kind === 'line' ? Math.max(2, Math.min(16, o.strokeW || 4)) : 96,
          clipPath: o.kind === 'polygon' ? 'polygon(' + Array.from({ length: o.sides }, (_, i) => { const a = (i / o.sides) * Math.PI * 2 - Math.PI / 2; return (50 + 50 * Math.cos(a)).toFixed(1) + '% ' + (50 + 50 * Math.sin(a)).toFixed(1) + '%'; }).join(',') + ')' : 'none',
        }} /></div>
        <div className="sw-grid2">
          <NumIn label="Size" min={8} max={1600} value={o.size} onChange={(size) => set({ size })} />
          {o.kind === 'rect' ? <NumIn label="Corner radius" max={800} value={o.radius} onChange={(radius) => set({ radius })} /> : null}
          {o.kind === 'polygon' ? <Field label="Sides"><select className="ide-input" value={o.sides} onChange={(e) => set({ sides: Number(e.target.value) })}>{[3, 4, 5, 6, 8].map((n) => <option key={n}>{n}</option>)}</select></Field> : null}
          <NumIn label={o.kind === 'line' ? 'Thickness' : 'Stroke'} max={100} value={o.strokeW} onChange={(strokeW) => set({ strokeW })} />
        </div>
        <Swatch label="Fill" value={o.fill} onChange={(fill) => set({ fill })} />
        {o.kind !== 'line' && o.strokeW ? <Swatch label="Stroke colour" value={o.stroke} onChange={(stroke) => set({ stroke })} /> : null}
        <label className="sw-check"><input type="checkbox" checked={o.gradient} onChange={(e) => set({ gradient: e.target.checked })} /> Gradient</label>
        {o.gradient ? (<>
          <Swatch label="Blend to" value={o.fill2} onChange={(fill2) => set({ fill2 })} />
          <Seg label="Gradient type" items={[['linear', 'Linear'], ['radial', 'Radial']]} value={o.gtype} onChange={(gtype) => set({ gtype })} />
          {o.gtype === 'linear' ? <NumIn label="Angle" max={360} value={o.angle} onChange={(angle) => set({ angle })} /> : null}
        </>) : null}
        <div className="sw-row">
          <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" onClick={insert}>Add to {target}</button>
          <button type="button" className="ide-btn ide-btn-sm" onClick={() => svgIn.current?.click()}>Import SVG</button>
          <input ref={svgIn} type="file" accept=".svg,image/svg+xml" className="ide-sr" aria-label="Import an SVG" onChange={(e) => { importSvg(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
        <p className="ide-fine">Shapes go on the {target} board, which Studio writes as plain code in its own marked section.</p>
      </section>
      <section className="sw-sec">
        <h3>Arrange layers</h3>
        <div className="sw-row">
          {[['left', 'Left'], ['hcenter', 'Centre'], ['right', 'Right'], ['top', 'Top'], ['vcenter', 'Middle'], ['bottom', 'Bottom']].map(([k, l]) => (
            <button key={k} type="button" className="ide-btn ide-btn-sm" disabled={!ids.length} onClick={() => board({ ...b, items: align(b.items, ids, k, b) }, 'Layers aligned.')}>{l}</button>
          ))}
          <button type="button" className="ide-btn ide-btn-sm" disabled={ids.length < 3} onClick={() => board({ ...b, items: distribute(b.items, ids, 'x') }, 'Layers spaced evenly.')}>Space across</button>
          <button type="button" className="ide-btn ide-btn-sm" disabled={ids.length < 3} onClick={() => board({ ...b, items: distribute(b.items, ids, 'y') }, 'Layers spaced evenly.')}>Space down</button>
        </div>
        <label className="sw-check"><input type="checkbox" checked={grid} onChange={(e) => toggleGrid(e.target.checked)} /> Show an 8 px grid on the canvas</label>
        <p className="ide-fine">On the canvas, hold Alt to measure the spacing between layers.</p>
      </section>
      {target === 'page' ? (<>
        <section className="sw-sec">
          <h3>Layout</h3>
          <Field label="Applies to"><input className="ide-input sw-mono" value={lay.selector} onChange={(e) => setLay({ ...lay, selector: e.target.value })} /></Field>
          <Seg label="Layout kind" items={[['grid', 'Grid'], ['row', 'Row'], ['column', 'Column']]} value={lay.kind} onChange={(kind) => setLay({ ...lay, kind })} />
          <div className="sw-grid2">
            {lay.kind === 'grid' ? <NumIn label="Columns" min={1} max={12} value={lay.columns} onChange={(columns) => setLay({ ...lay, columns })} /> : null}
            <Field label="Gap"><select className="ide-input" value={lay.gap} onChange={(e) => setLay({ ...lay, gap: Number(e.target.value) })}>{[0, 8, 16, 24, 32, 48, 64].map((g) => <option key={g} value={g}>{g} px</option>)}</select></Field>
            <Field label="Align"><select className="ide-input" value={lay.align} onChange={(e) => setLay({ ...lay, align: e.target.value })}>{['stretch', 'flex-start', 'center', 'flex-end'].map((v) => <option key={v}>{v}</option>)}</select></Field>
            <Field label="Distribute"><select className="ide-input" value={lay.justify} onChange={(e) => setLay({ ...lay, justify: e.target.value })}>{['flex-start', 'center', 'flex-end', 'space-between', 'space-around'].map((v) => <option key={v}>{v}</option>)}</select></Field>
          </div>
          <div className="sw-row">
            <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" onClick={() => { write(path, putSection(files[path]?.text || '', 'layout', layoutCss(lay))); toast('Layout written to ' + path + '.'); }}>Apply layout</button>
            <button type="button" className="ide-btn ide-btn-sm" onClick={() => { write(path, putSection(files[path]?.text || '', 'spacing', spacingCss())); toast('Spacing scale written to ' + path + '.'); }}>Add 8 px spacing scale</button>
          </div>
        </section>
        <More title="Clip shapes, boxes and motion" tools={['style', STYLE_SHAPE]}><IdeStyle only={STYLE_SHAPE} files={files} activePath={activePath} onInsert={onInsert} /></More>
        <More title="Layout, blocks, motion, scenes and sound" tools={['design', GEN_SHAPE]}><IdeDesign only={GEN_SHAPE} files={files} cid={cid} activePath={activePath} onInsert={onInsert} onWrite={write} setToast={toast} /></More>
      </>) : null}
    </div>
  );
}

const COVER_LABELS = { pot: 'KAS locked', open: 'Open count', live: 'Live count', done: 'Done count', coins: 'Coin count' };

// CC-115: values from the creator's own data sources (any public HTTPS JSON API in covex-data.json) on the cover.
function CoverData({ files, write, board, toast }) {
  const cfgText = files[DATA_FILE]?.text || '';
  const sources = useMemo(() => (cfgText ? readDataConfig(cfgText).sources : []), [cfgText]);
  const svg = files[COVER_FILE]?.text || '';
  const declared = coverValueList(svg).filter((d) => String(d.from || '').startsWith('data:'));
  const choices = sources.flatMap((s) => Object.keys(s.fields).map((f) => s.name + '.' + f));
  const [pick, setPick] = useState('');
  const [name, setName] = useState('');
  const [format, setFormat] = useState('number');
  const [decimals, setDecimals] = useState('2');
  const [prefix, setPrefix] = useState('');
  const [suffix, setSuffix] = useState('');
  const [fallback, setFallback] = useState('');
  const chosen = pick && choices.includes(pick) ? pick : choices[0] || '';
  const autoName = chosen ? chosen.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z]+/, '').slice(0, 24) : '';
  const valueName = name || autoName;
  const [source, field] = chosen ? [chosen.slice(0, chosen.indexOf('.')), chosen.slice(chosen.indexOf('.') + 1)] : ['', ''];
  const problem = chosen ? coverDataProblem({ name: valueName, source, field }) : '';
  const add = () => {
    if (!chosen) { toast('Add a data source below first.'); return; }
    if (problem) { toast(problem); return; }
    const o = { name: valueName, source, field, format, decimals: format === 'number' ? decimals : '', prefix, suffix, fallback };
    const cur = files[COVER_FILE]?.text;
    const canvasMade = !cur || cur.includes(COVER_MARK);
    let base = cur;
    if (canvasMade) {
      const b = boardOf(files, 'cover');
      const token = '{{' + valueName + '}}';
      if (!b.items.some((i) => i.type === 'text' && String(i.text || '').includes(token))) {
        const spot = libraryItem('text', b);
        const res = writeBoard(files, 'cover', { ...b, items: [...b.items, newItem('text', b, { id: spot.id, x: spot.x, y: spot.y, text: token, name: valueName })] });
        if (res.problem) { toast(res.problem); return; }
        for (const [path, text] of res.changes) if (path !== COVER_FILE) write(path, text);
        const cov = res.changes.find(([path]) => path === COVER_FILE);
        if (cov) base = cov[1];
      }
    }
    const r = putCoverDataValue(base, o, { addText: !canvasMade });
    if (r.problem) { toast(r.problem); return; }
    write(COVER_FILE, r.svg);
    toast(valueName + ' added to the cover. It shows ' + chosen + ' to visitors.');
  };
  const remove = (n) => {
    const cur = files[COVER_FILE]?.text || '';
    let base = cur;
    if (cur.includes(COVER_MARK)) {
      const b = boardOf(files, 'cover');
      const token = new RegExp('\\{\\{\\s*' + n + '\\s*\\}\\}');
      const res = writeBoard(files, 'cover', { ...b, items: b.items.filter((i) => !(i.type === 'text' && token.test(String(i.text || '')))) });
      if (res.problem) { toast(res.problem); return; }
      for (const [path, text] of res.changes) if (path !== COVER_FILE) write(path, text);
      const cov = res.changes.find(([path]) => path === COVER_FILE);
      if (cov) base = cov[1];
    }
    const r = dropCoverDataValue(base, n);
    write(COVER_FILE, r.svg);
    toast(n + ' removed from the cover.');
  };
  return (
    <section className="sw-sec" data-testid="sw-cover-data">
      <h3>Data from your APIs on the cover</h3>
      {declared.length ? (
        <ul className="ide-list sw-cover-values">{declared.map((d) => (
          <li key={d.name}><span><code className="ide-code-inline">{'{{' + d.name + '}}'}</code> {String(d.from).slice(5)}</span>
            <button type="button" className="ide-btn ide-btn-sm" onClick={() => remove(d.name)} aria-label={'Remove ' + d.name}>Remove</button></li>
        ))}</ul>
      ) : null}
      {choices.length ? (
        <>
          <Field label="Source and field"><select className="ide-input" value={chosen} onChange={(e) => { setPick(e.target.value); setName(''); }}>{choices.map((c) => <option key={c} value={c}>{c}</option>)}</select></Field>
          <Field label="Name on the cover"><input className="ide-input ide-mono" value={valueName} onChange={(e) => setName(e.target.value.trim().toLowerCase())} spellCheck="false" /></Field>
          <Field label="Format"><select className="ide-input" value={format} onChange={(e) => setFormat(e.target.value)}><option value="number">Number</option><option value="int">Whole number</option><option value="kas">KAS from sompi</option><option value="text">Text</option></select></Field>
          <div className="ide-row">
            {format === 'number' ? <Field label="Decimals"><input className="ide-input" type="number" min="0" max="8" value={decimals} onChange={(e) => setDecimals(e.target.value)} /></Field> : null}
            <Field label="Before"><input className="ide-input" value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="$" /></Field>
            <Field label="After"><input className="ide-input" value={suffix} onChange={(e) => setSuffix(e.target.value)} placeholder=" USD" /></Field>
          </div>
          <Field label="When the value is missing or old"><input className="ide-input" value={fallback} onChange={(e) => setFallback(e.target.value)} placeholder="Updating" /></Field>
          {problem ? <p className="ide-fine">{problem}</p> : null}
          <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" onClick={add} disabled={!!problem}>Add to cover</button>
        </>
      ) : <p className="ide-fine">No data sources yet. Add any public HTTPS API that answers JSON below, then pick one of its fields here.</p>}
      <p className="ide-fine">Covex reads the API for visitors through its own data service, so the cover stays within the security rules of Covex. API values are information for visitors; the covenant checks only its own rules.</p>
    </section>
  );
}
function Data({ files, target, write, board, toast, onInsert }) {
  const [v, setV] = useState('pot');
  const [last, setLast] = useState('');
  if (target === 'cover') {
    const add = () => {
      const svg = files[COVER_FILE]?.text;
      if (!svg || svg.includes(COVER_MARK)) {
        const b = boardOf(files, 'cover'); const spot = libraryItem('text', b);
        board({ ...b, items: [...b.items, newItem('text', b, { id: spot.id, x: spot.x, y: spot.y, text: '{{' + v + '}}', name: COVER_LABELS[v] })] }, 'Live value added to the cover.');
        return;
      }
      const r = bindCover(svg, v);
      if (r.problem) { toast(r.problem); return; }
      write(COVER_FILE, r.svg); toast('Live value added to cover.svg.');
    };
    return (
      <div className="sw-stack"><section className="sw-sec">
        <h3>Live value on the cover</h3>
        <Field label="Value"><select className="ide-input" value={v} onChange={(e) => setV(e.target.value)}>{COVER_TOKENS.map((t) => <option key={t} value={t}>{COVER_LABELS[t]}</option>)}</select></Field>
        <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" onClick={add}>Add to cover</button>
        <p className="ide-fine">The cover reads these from your event's own coins.</p>
      </section>
      <CoverData files={files} write={write} board={board} toast={toast} />
      <div className="sw-embed"><IdeData files={files} onWrite={write} onInsert={() => {}} /></div>
      </div>
    );
  }
  return (
    <div className="sw-stack">
      <div className="sw-embed"><IdeData files={files} onWrite={write} onInsert={(s) => { setLast(s); onInsert(s); }} /></div>
      {last ? <button type="button" className="ide-btn ide-btn-sm" onClick={() => { write('index.html', addPageBinding(files['index.html']?.text || '', last)); toast('Added to the end of index.html.'); setLast(''); }}>Also add it to the end of index.html</button> : null}
    </div>
  );
}

export default function DesignInspector({ picked, files, tab, onTab, target, onTarget, write, toast, onInsert, activePath, onJump, cid, assets, cover, title, coverTool, onCanvas, inspect, pinned, onPin }) {
  const board = (next, msg) => {
    const r = writeBoard(files, target, next);
    if (r.problem) { toast(r.problem); return; }
    for (const [p, t] of r.changes) write(p, t);
    if (msg) toast(msg);
  };
  const common = { files, target, write, board, toast, onInsert, activePath, cid };
  return (
    <PickCtx.Provider value={picked || null}>
    <div className="sw-design" data-testid="sw-design">
      <div className="sw-design-head">
        <div className="sw-row sw-between">
          <Seg label="Design target" items={[['page', 'Page'], ['cover', 'Cover']]} value={target} onChange={onTarget} />
          <button type="button" className="ide-btn ide-btn-sm" onClick={() => onCanvas(target)}>Open canvas</button>
          {onPin ? <button type="button" className="ide-btn ide-btn-sm" aria-pressed={pinned} onClick={onPin}>{pinned ? 'Dock left' : 'Dock right'}</button> : null}
        </div>
        <div className="sw-tabs" role="tablist" aria-label="Design sections">
          {DESIGN_TABS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => onTab(k)}>{l}</button>)}
        </div>
      </div>
      <div className="sw-design-body" role="tabpanel" aria-label={DESIGN_TABS.find(([k]) => k === tab)?.[1]}>
        {tab === 'colour' ? <Colour key={target} {...common} onJump={onJump} /> : null}
        {tab === 'type' ? <Type key={target} {...common} onUpload={assets.onUpload} onSaveAsset={assets.onSave} /> : null}
        {tab === 'media' ? <Media files={files} target={target} cover={cover} title={title} coverTool={coverTool} assets={assets} /> : null}
        {tab === 'shape' ? (<>
          <Shape key={target} {...common} />
          {target === 'page' && inspect ? <More title="Edit an element on the page">{inspect}</More> : null}
        </>) : null}
        {tab === 'data' ? <Data {...common} /> : null}
      </div>
    </div>
    </PickCtx.Provider>
  );
}
