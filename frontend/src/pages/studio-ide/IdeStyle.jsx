// IdeStyle.jsx. Style tools in the IDE: color, gradient, type with your own fonts,
// shapes, box effects and motion. Every tool writes plain CSS or SVG from the creator's choices and
// puts it at the cursor in the open file. Nothing is preset.
import { usePick } from './ideBus.js';
import { useEffect, useMemo, useState } from 'react';
import { colorCss, gradientCss, paletteCss, FONT_STACKS, isFontFile, fontFaceCss, typeCss, clipPathCss, svgPath, boxCss, BLEND_MODES, animationCss } from './ideStyle.js';
import { familyFromFile } from './fontConvert.js';

const TOOLS = [['color', 'Color'], ['gradient', 'Gradient'], ['type', 'Type'], ['shape', 'Shape'], ['box', 'Box'], ['motion', 'Motion']];

function Num({ label, value, onChange, min, max, step = 1 }) {
  return (
    <label className="ide-style-num">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <input className="ide-input" type="number" min={min} max={max} step={step} value={value} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function ColorField({ label, color, alpha, onColor, onAlpha }) {
  const pick = async () => {
    try { const r = await new window.EyeDropper().open(); onColor(r.sRGBHex.slice(0, 7)); } catch { /* closed */ }
  };
  return (
    <div className="ide-style-color">
      <span className="ide-style-label">{label}</span>
      <input type="color" value={color} onChange={(e) => onColor(e.target.value)} aria-label={`${label} color`} />
      <input className="ide-input ide-style-hex" value={color} onChange={(e) => { const v = e.target.value.trim(); if (/^#[0-9a-f]{6}$/i.test(v)) onColor(v.toLowerCase()); }} aria-label={`${label} hex`} spellCheck="false" />
      {onAlpha ? <input type="range" min="0" max="1" step="0.01" value={alpha} onChange={(e) => onAlpha(Number(e.target.value))} aria-label={`${label} opacity`} title={`Opacity ${Math.round(alpha * 100)}%`} /> : null}
      {typeof window !== 'undefined' && 'EyeDropper' in window ? <button type="button" className="ide-btn ide-btn-sm" onClick={pick}>Pick from screen</button> : null}
    </div>
  );
}

function Out({ code, onInsert, preview }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="ide-style-out">
      {preview}
      <pre className="ide-style-code" data-testid="ide-style-code">{code}</pre>
      <div className="ide-row">
        <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" data-testid="ide-style-insert" onClick={() => onInsert(code)}>Insert at cursor</button>
        <button type="button" className="ide-btn ide-btn-sm" onClick={() => { navigator.clipboard?.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
    </div>
  );
}

const styleOf = (decls) => Object.fromEntries(String(decls).split('\n').map((l) => l.trim().replace(/;$/, '')).filter((l) => l.includes(':')).map((l) => {
  const i = l.indexOf(':');
  const k = l.slice(0, i).trim().replace(/^-webkit-/, 'Webkit-').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  return [k, l.slice(i + 1).trim()];
}));

export default function IdeStyle({ files, onInsert, activePath, only }) {
  const tools = only ? TOOLS.filter(([id]) => only.includes(id)) : TOOLS;
  const [picked, setTool] = useState(tools[0][0]);
  const tool = only && !only.includes(picked) ? only[0] : picked;
  usePick('style', setTool);
  const [c, setC] = useState({ color: '#49eacb', alpha: 1, format: 'hex' });
  const [pal, setPal] = useState([]);
  const [palName, setPalName] = useState('');
  const [g, setG] = useState({ kind: 'linear', angle: 135, shape: 'circle', x: 50, y: 50, repeat: false, stops: [{ color: '#0b1220', alpha: 1, at: 0 }, { color: '#49eacb', alpha: 1, at: 100 }] });
  const fonts = useMemo(() => Object.keys(files || {}).filter(isFontFile).sort(), [files]);
  const [fontFile, setFontFile] = useState('');
  const [fam, setFam] = useState('');
  const [t, setT] = useState({ stack: FONT_STACKS[0][1], weight: 400, size: 32, fluidMax: 0, tracking: 0, leading: 1.2, transform: 'none', italic: false, color: '#ffffff', shadow: false, sx: 0, sy: 2, sb: 12, sc: '#000000', sa: 0.5, stroke: 0, strokeColor: '#ffffff' });
  const [sample, setSample] = useState('');
  const [s, setS] = useState({ kind: 'polygon', sides: 6, inner: 50, rotate: 0, r: 50, rx: 50, ry: 35, inset: 10, round: 0 });
  const [b, setB] = useState({ radius: 16, tl: 16, tr: 16, br: 16, bl: 16, corners: false, bw: 0, bc: '#ffffff', ba: 0.2, bs: 'solid', shadow: true, x: 0, y: 12, blur: 32, spread: 0, sc: '#000000', sa: 0.45, inset: false, rotate: 0, scale: 1, skewX: 0, blurF: 0, brightness: 100, contrast: 100, saturate: 100, hue: 0, backdrop: false, blend: 'normal', opacity: 1 });
  const [m, setM] = useState({ name: 'move', duration: 1.2, easing: 'ease-in-out', delay: 0, count: 'infinite', direction: 'alternate', fx: 0, fy: 24, fr: 0, fs: 1, fo: 0, tx: 0, ty: 0, tr: 0, ts: 1, to: 1 });

  // Preview an uploaded font through the FontFace API (Studio loads no font files from blob URLs).
  const famName = fontFile ? (fam || familyFromFile(fontFile)).replace(/["\\<>]/g, '') : '';
  useEffect(() => {
    const f = files?.[fontFile];
    if (!famName || !f?.bytes || typeof FontFace === 'undefined' || !document.fonts) return undefined;
    const ff = new FontFace(famName, new Uint8Array(f.bytes).buffer);
    let on = true;
    ff.load().then(() => { if (on) document.fonts.add(ff); }).catch(() => {});
    return () => { on = false; try { document.fonts.delete(ff); } catch { /* gone */ } };
  }, [famName, fontFile, files]);

  const cssFile = activePath && /\.css$/.test(activePath) ? activePath : 'style.css';
  const fontFamily = fontFile ? `"${(fam || familyFromFile(fontFile)).replace(/["\\<>]/g, '')}", ${t.stack}` : t.stack;

  let code = ''; let preview = null;
  if (tool === 'color') {
    code = pal.length ? paletteCss(pal) : colorCss(c.color, c.alpha, c.format);
    preview = <div className="ide-style-pv ide-style-checker"><div style={{ position: 'absolute', inset: 0, background: colorCss(c.color, c.alpha, 'rgb') }} /></div>;
  } else if (tool === 'gradient') {
    const gc = gradientCss(g);
    code = `background: ${gc};`;
    preview = <div className="ide-style-pv" style={{ background: gc }} />;
  } else if (tool === 'type') {
    const tc = typeCss({ family: fontFamily, weight: t.weight, size: t.size, fluidMax: t.fluidMax, tracking: t.tracking, leading: t.leading, transform: t.transform, italic: t.italic, shadow: t.shadow ? { x: t.sx, y: t.sy, blur: t.sb, color: t.sc, alpha: t.sa } : null, stroke: t.stroke ? { width: t.stroke, color: t.strokeColor } : null });
    const decl = `${tc}\ncolor: ${colorCss(t.color)};`;
    code = fontFile ? `${fontFaceCss({ family: fam || familyFromFile(fontFile), file: fontFile, cssPath: cssFile })}\n${decl}` : decl;
    preview = (
      <div className="ide-style-pv ide-style-type">
        <span style={{ ...styleOf(tc.replace(/clamp\([^)]*,\s*([^,)]+)\)/, '$1')), color: t.color, fontSize: Math.min(t.size, 64) }}>{sample || 'Aa Bb Cc 0123'}</span>
      </div>
    );
  } else if (tool === 'shape') {
    const cp = clipPathCss(s);
    code = cp;
    preview = <div className="ide-style-pv"><div style={{ position: 'absolute', inset: 12, background: c.color, clipPath: cp.replace(/^clip-path:\s*/, '').replace(/;$/, '') }} /></div>;
  } else if (tool === 'box') {
    code = boxCss({
      radius: b.corners ? { tl: b.tl, tr: b.tr, br: b.br, bl: b.bl } : b.radius ? { tl: b.radius, tr: b.radius, br: b.radius, bl: b.radius } : null,
      border: b.bw ? { width: b.bw, style: b.bs, color: b.bc, alpha: b.ba } : null,
      shadows: b.shadow ? [{ x: b.x, y: b.y, blur: b.blur, spread: b.spread, color: b.sc, alpha: b.sa, inset: b.inset }] : [],
      transform: { rotate: b.rotate, scale: b.scale, skewX: b.skewX },
      filter: { blur: b.blurF, brightness: b.brightness, contrast: b.contrast, saturate: b.saturate, hue: b.hue, backdrop: b.backdrop },
      blend: b.blend, opacity: b.opacity,
    });
    preview = <div className="ide-style-pv ide-style-checker"><div style={{ position: 'absolute', inset: '22%', background: c.color, ...styleOf(code) }} /></div>;
  } else {
    code = animationCss({ name: m.name, duration: m.duration, easing: m.easing, delay: m.delay, count: m.count, direction: m.direction, from: { x: m.fx, y: m.fy, rotate: m.fr, scale: m.fs, opacity: m.fo }, to: { x: m.tx, y: m.ty, rotate: m.tr, scale: m.ts, opacity: m.to } });
    const id = `pv-${String(m.name).replace(/[^A-Za-z0-9_-]/g, '') || 'move'}`;
    const kf = code.split('\n\n')[0].replace(/@keyframes\s+\S+/, `@keyframes ${id}`);
    const anim = (code.match(/animation:\s*([^;]+);/) || [])[1] || '';
    preview = <div className="ide-style-pv"><style>{kf}</style><div style={{ position: 'absolute', left: '42%', top: '30%', width: '16%', height: '40%', borderRadius: 8, background: c.color, animation: anim.replace(/^\S+/, id) }} /></div>;
  }

  const setStop = (i, k, v) => setG((x) => ({ ...x, stops: x.stops.map((st, j) => (j === i ? { ...st, [k]: v } : st)) }));

  return (
    <div className="ide-pad ide-stack ide-style" data-testid="ide-style">
      <div className="ide-seg ide-style-tabs" role="tablist" aria-label="Style tool">
        {tools.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tool === id} className={`ide-seg-btn${tool === id ? ' is-on' : ''}`} onClick={() => setTool(id)}>{label}</button>)}
      </div>

      {tool === 'color' ? (
        <>
          <ColorField label="Color" color={c.color} alpha={c.alpha} onColor={(v) => setC((x) => ({ ...x, color: v }))} onAlpha={(v) => setC((x) => ({ ...x, alpha: v }))} />
          <div className="ide-row">{['hex', 'rgb', 'hsl'].map((f) => <button key={f} type="button" className={`ide-btn ide-btn-sm${c.format === f ? ' ide-btn-mint' : ''}`} aria-pressed={c.format === f} onClick={() => setC((x) => ({ ...x, format: f }))}>{f.toUpperCase()}</button>)}</div>
          <h3 className="ide-h3">Palette</h3>
          <form className="ide-row" onSubmit={(e) => { e.preventDefault(); const n = palName.trim().replace(/\s+/g, '-').toLowerCase(); if (!/^[a-z][a-z0-9-]{0,30}$/.test(n)) return; setPal((p) => [...p.filter((r) => r.name !== n), { name: n, color: c.color, alpha: c.alpha }]); setPalName(''); }}>
            <input className="ide-input" placeholder="Name, for example ink" value={palName} onChange={(e) => setPalName(e.target.value)} aria-label="Palette color name" />
            <button type="submit" className="ide-btn ide-btn-sm">Add this color</button>
          </form>
          {pal.map((r) => (
            <div key={r.name} className="ide-carry-row"><span><span className="ide-style-sw" style={{ background: colorCss(r.color, r.alpha, 'rgb') }} />--{r.name}</span><button type="button" className="ide-btn ide-btn-sm ide-btn-quiet" onClick={() => setPal((p) => p.filter((x) => x.name !== r.name))}>Remove</button></div>
          ))}
          <p className="ide-fine">{pal.length ? 'The palette goes in as CSS variables. Use them as var(--name).' : 'One color goes in as you see it. Add names to build a palette of CSS variables.'}</p>
        </>
      ) : null}

      {tool === 'gradient' ? (
        <>
          <div className="ide-row">{['linear', 'radial', 'conic'].map((k) => <button key={k} type="button" className={`ide-btn ide-btn-sm${g.kind === k ? ' ide-btn-mint' : ''}`} aria-pressed={g.kind === k} onClick={() => setG((x) => ({ ...x, kind: k }))}>{k[0].toUpperCase() + k.slice(1)}</button>)}</div>
          {g.kind !== 'radial' ? <Num label="Angle" value={g.angle} min={-360} max={360} onChange={(v) => setG((x) => ({ ...x, angle: v }))} /> : null}
          {g.kind !== 'linear' ? <><Num label="Center x %" value={g.x} min={0} max={100} onChange={(v) => setG((x) => ({ ...x, x: v }))} /><Num label="Center y %" value={g.y} min={0} max={100} onChange={(v) => setG((x) => ({ ...x, y: v }))} /></> : null}
          {g.kind === 'radial' ? <div className="ide-row">{['circle', 'ellipse'].map((k) => <button key={k} type="button" className={`ide-btn ide-btn-sm${g.shape === k ? ' ide-btn-mint' : ''}`} onClick={() => setG((x) => ({ ...x, shape: k }))}>{k === 'circle' ? 'Circle' : 'Ellipse'}</button>)}</div> : null}
          <label className="ide-check"><input type="checkbox" checked={g.repeat} onChange={(e) => setG((x) => ({ ...x, repeat: e.target.checked }))} /> Repeat</label>
          {g.stops.map((st, i) => (
            <div key={i} className="ide-style-stop">
              <ColorField label={`Stop ${i + 1}`} color={st.color} alpha={st.alpha} onColor={(v) => setStop(i, 'color', v)} onAlpha={(v) => setStop(i, 'alpha', v)} />
              <Num label="At %" value={st.at} min={0} max={100} onChange={(v) => setStop(i, 'at', v)} />
              {g.stops.length > 2 ? <button type="button" className="ide-btn ide-btn-sm ide-btn-quiet" onClick={() => setG((x) => ({ ...x, stops: x.stops.filter((_, j) => j !== i) }))}>Remove stop</button> : null}
            </div>
          ))}
          <button type="button" className="ide-btn ide-btn-sm" onClick={() => setG((x) => ({ ...x, stops: [...x.stops, { color: c.color, alpha: 1, at: 50 }].sort((p, q) => p.at - q.at) }))}>Add a stop</button>
        </>
      ) : null}

      {tool === 'type' ? (
        <>
          <label className="ide-field"><span>Your font</span>
            <select className="ide-input" value={fontFile} onChange={(e) => { setFontFile(e.target.value); setFam(''); }} aria-label="Uploaded font">
              <option value="">None, use a font stack</option>
              {fonts.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </label>
          {fontFile ? <label className="ide-field"><span>Family name</span><input className="ide-input" value={fam} placeholder={familyFromFile(fontFile)} onChange={(e) => setFam(e.target.value)} /></label> : <p className="ide-fine">Upload a TTF, OTF, WOFF or WOFF2 in Files. It is stored as WOFF2 and shows up here.</p>}
          <label className="ide-field"><span>{fontFile ? 'Fallback stack' : 'Font stack'}</span>
            <select className="ide-input" value={t.stack} onChange={(e) => setT((x) => ({ ...x, stack: e.target.value }))}>{FONT_STACKS.map(([n, v]) => <option key={n} value={v}>{n}</option>)}</select>
          </label>
          <Num label="Weight" value={t.weight} min={100} max={1000} step={50} onChange={(v) => setT((x) => ({ ...x, weight: v }))} />
          <Num label="Size px" value={t.size} min={6} max={400} onChange={(v) => setT((x) => ({ ...x, size: v }))} />
          <Num label="Grows to px (0 off)" value={t.fluidMax} min={0} max={600} onChange={(v) => setT((x) => ({ ...x, fluidMax: v }))} />
          <Num label="Tracking em" value={t.tracking} min={-0.2} max={1} step={0.01} onChange={(v) => setT((x) => ({ ...x, tracking: v }))} />
          <Num label="Line height" value={t.leading} min={0.6} max={3} step={0.05} onChange={(v) => setT((x) => ({ ...x, leading: v }))} />
          <ColorField label="Text" color={t.color} onColor={(v) => setT((x) => ({ ...x, color: v }))} />
          <div className="ide-row">{['none', 'uppercase', 'lowercase', 'capitalize'].map((k) => <button key={k} type="button" className={`ide-btn ide-btn-sm${t.transform === k ? ' ide-btn-mint' : ''}`} onClick={() => setT((x) => ({ ...x, transform: k }))}>{k === 'none' ? 'As typed' : k[0].toUpperCase() + k.slice(1)}</button>)}</div>
          <label className="ide-check"><input type="checkbox" checked={t.italic} onChange={(e) => setT((x) => ({ ...x, italic: e.target.checked }))} /> Italic</label>
          <label className="ide-check"><input type="checkbox" checked={t.shadow} onChange={(e) => setT((x) => ({ ...x, shadow: e.target.checked }))} /> Text shadow</label>
          {t.shadow ? <><Num label="Shadow x" value={t.sx} min={-50} max={50} onChange={(v) => setT((x) => ({ ...x, sx: v }))} /><Num label="Shadow y" value={t.sy} min={-50} max={50} onChange={(v) => setT((x) => ({ ...x, sy: v }))} /><Num label="Shadow blur" value={t.sb} min={0} max={100} onChange={(v) => setT((x) => ({ ...x, sb: v }))} /><ColorField label="Shadow" color={t.sc} alpha={t.sa} onColor={(v) => setT((x) => ({ ...x, sc: v }))} onAlpha={(v) => setT((x) => ({ ...x, sa: v }))} /></> : null}
          <Num label="Outline px" value={t.stroke} min={0} max={20} step={0.5} onChange={(v) => setT((x) => ({ ...x, stroke: v }))} />
          {t.stroke ? <ColorField label="Outline" color={t.strokeColor} onColor={(v) => setT((x) => ({ ...x, strokeColor: v }))} /> : null}
          <label className="ide-field"><span>Preview text</span><input className="ide-input" value={sample} placeholder="Type to preview" onChange={(e) => setSample(e.target.value)} /></label>
        </>
      ) : null}

      {tool === 'shape' ? (
        <>
          <div className="ide-row">{[['polygon', 'Polygon'], ['star', 'Star'], ['circle', 'Circle'], ['ellipse', 'Ellipse'], ['inset', 'Inset']].map(([k, l]) => <button key={k} type="button" className={`ide-btn ide-btn-sm${(s.kind === k || (k === 'star' && s.kind === 'polygon' && s.star)) ? ' ide-btn-mint' : ''}`} onClick={() => setS((x) => ({ ...x, kind: k === 'star' ? 'polygon' : k, star: k === 'star' }))}>{l}</button>)}</div>
          {s.kind === 'polygon' ? <><Num label={s.star ? 'Points' : 'Sides'} value={s.sides} min={3} max={64} onChange={(v) => setS((x) => ({ ...x, sides: v }))} />{s.star ? <Num label="Inner %" value={s.inner} min={5} max={100} onChange={(v) => setS((x) => ({ ...x, inner: v }))} /> : null}<Num label="Rotate" value={s.rotate} min={-180} max={180} onChange={(v) => setS((x) => ({ ...x, rotate: v }))} /></> : null}
          {s.kind === 'circle' ? <Num label="Radius %" value={s.r} min={1} max={100} onChange={(v) => setS((x) => ({ ...x, r: v }))} /> : null}
          {s.kind === 'ellipse' ? <><Num label="Width %" value={s.rx} min={1} max={100} onChange={(v) => setS((x) => ({ ...x, rx: v }))} /><Num label="Height %" value={s.ry} min={1} max={100} onChange={(v) => setS((x) => ({ ...x, ry: v }))} /></> : null}
          {s.kind === 'inset' ? <><Num label="Inset %" value={s.inset} min={0} max={50} onChange={(v) => setS((x) => ({ ...x, inset: v }))} /><Num label="Round px" value={s.round} min={0} max={500} onChange={(v) => setS((x) => ({ ...x, round: v }))} /></> : null}
          {s.kind === 'polygon' ? <button type="button" className="ide-btn ide-btn-sm" onClick={() => onInsert(svgPath(s))}>Insert as SVG</button> : null}
          <p className="ide-fine">The clip path cuts any element, image or video to this shape. The preview uses the Color tool's color.</p>
        </>
      ) : null}

      {tool === 'box' ? (
        <>
          <label className="ide-check"><input type="checkbox" checked={b.corners} onChange={(e) => setB((x) => ({ ...x, corners: e.target.checked }))} /> Set each corner</label>
          {b.corners ? ['tl', 'tr', 'br', 'bl'].map((k) => <Num key={k} label={{ tl: 'Top left', tr: 'Top right', br: 'Bottom right', bl: 'Bottom left' }[k]} value={b[k]} min={0} max={400} onChange={(v) => setB((x) => ({ ...x, [k]: v }))} />) : <Num label="Corners px" value={b.radius} min={0} max={400} onChange={(v) => setB((x) => ({ ...x, radius: v }))} />}
          <Num label="Border px" value={b.bw} min={0} max={40} onChange={(v) => setB((x) => ({ ...x, bw: v }))} />
          {b.bw ? <><ColorField label="Border" color={b.bc} alpha={b.ba} onColor={(v) => setB((x) => ({ ...x, bc: v }))} onAlpha={(v) => setB((x) => ({ ...x, ba: v }))} /><div className="ide-row">{['solid', 'dashed', 'dotted', 'double'].map((k) => <button key={k} type="button" className={`ide-btn ide-btn-sm${b.bs === k ? ' ide-btn-mint' : ''}`} onClick={() => setB((x) => ({ ...x, bs: k }))}>{k[0].toUpperCase() + k.slice(1)}</button>)}</div></> : null}
          <label className="ide-check"><input type="checkbox" checked={b.shadow} onChange={(e) => setB((x) => ({ ...x, shadow: e.target.checked }))} /> Shadow</label>
          {b.shadow ? <><Num label="Shadow x" value={b.x} min={-100} max={100} onChange={(v) => setB((x) => ({ ...x, x: v }))} /><Num label="Shadow y" value={b.y} min={-100} max={100} onChange={(v) => setB((x) => ({ ...x, y: v }))} /><Num label="Blur" value={b.blur} min={0} max={200} onChange={(v) => setB((x) => ({ ...x, blur: v }))} /><Num label="Spread" value={b.spread} min={-100} max={100} onChange={(v) => setB((x) => ({ ...x, spread: v }))} /><ColorField label="Shadow" color={b.sc} alpha={b.sa} onColor={(v) => setB((x) => ({ ...x, sc: v }))} onAlpha={(v) => setB((x) => ({ ...x, sa: v }))} /><label className="ide-check"><input type="checkbox" checked={b.inset} onChange={(e) => setB((x) => ({ ...x, inset: e.target.checked }))} /> Inside</label></> : null}
          <Num label="Rotate" value={b.rotate} min={-180} max={180} onChange={(v) => setB((x) => ({ ...x, rotate: v }))} />
          <Num label="Scale" value={b.scale} min={0.1} max={3} step={0.01} onChange={(v) => setB((x) => ({ ...x, scale: v }))} />
          <Num label="Skew" value={b.skewX} min={-60} max={60} onChange={(v) => setB((x) => ({ ...x, skewX: v }))} />
          <Num label="Blur px" value={b.blurF} min={0} max={60} onChange={(v) => setB((x) => ({ ...x, blurF: v }))} />
          <Num label="Brightness %" value={b.brightness} min={0} max={300} onChange={(v) => setB((x) => ({ ...x, brightness: v }))} />
          <Num label="Contrast %" value={b.contrast} min={0} max={300} onChange={(v) => setB((x) => ({ ...x, contrast: v }))} />
          <Num label="Saturation %" value={b.saturate} min={0} max={300} onChange={(v) => setB((x) => ({ ...x, saturate: v }))} />
          <Num label="Hue turn" value={b.hue} min={-180} max={180} onChange={(v) => setB((x) => ({ ...x, hue: v }))} />
          <label className="ide-check"><input type="checkbox" checked={b.backdrop} onChange={(e) => setB((x) => ({ ...x, backdrop: e.target.checked }))} /> Filter what is behind (glass)</label>
          <label className="ide-field"><span>Blend</span><select className="ide-input" value={b.blend} onChange={(e) => setB((x) => ({ ...x, blend: e.target.value }))}>{BLEND_MODES.map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
          <Num label="Opacity" value={b.opacity} min={0} max={1} step={0.01} onChange={(v) => setB((x) => ({ ...x, opacity: v }))} />
        </>
      ) : null}

      {tool === 'motion' ? (
        <>
          <label className="ide-field"><span>Name</span><input className="ide-input" value={m.name} onChange={(e) => setM((x) => ({ ...x, name: e.target.value }))} /></label>
          <Num label="Seconds" value={m.duration} min={0.05} max={30} step={0.05} onChange={(v) => setM((x) => ({ ...x, duration: v }))} />
          <Num label="Delay s" value={m.delay} min={0} max={30} step={0.05} onChange={(v) => setM((x) => ({ ...x, delay: v }))} />
          <label className="ide-field"><span>Easing</span><select className="ide-input" value={m.easing} onChange={(e) => setM((x) => ({ ...x, easing: e.target.value }))}>{['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out', 'cubic-bezier(0.2, 0.8, 0.2, 1)', 'steps(8)'].map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
          <div className="ide-row">{[['infinite', 'Loop'], ['1', 'Once']].map(([k, l]) => <button key={k} type="button" className={`ide-btn ide-btn-sm${m.count === k ? ' ide-btn-mint' : ''}`} onClick={() => setM((x) => ({ ...x, count: k }))}>{l}</button>)}{['normal', 'alternate'].map((k) => <button key={k} type="button" className={`ide-btn ide-btn-sm${m.direction === k ? ' ide-btn-mint' : ''}`} onClick={() => setM((x) => ({ ...x, direction: k }))}>{k === 'normal' ? 'Forward' : 'Back and forth'}</button>)}</div>
          <h3 className="ide-h3">From</h3>
          <Num label="Move x" value={m.fx} min={-400} max={400} onChange={(v) => setM((x) => ({ ...x, fx: v }))} /><Num label="Move y" value={m.fy} min={-400} max={400} onChange={(v) => setM((x) => ({ ...x, fy: v }))} /><Num label="Rotate" value={m.fr} min={-720} max={720} onChange={(v) => setM((x) => ({ ...x, fr: v }))} /><Num label="Scale" value={m.fs} min={0} max={4} step={0.01} onChange={(v) => setM((x) => ({ ...x, fs: v }))} /><Num label="Opacity" value={m.fo} min={0} max={1} step={0.01} onChange={(v) => setM((x) => ({ ...x, fo: v }))} />
          <h3 className="ide-h3">To</h3>
          <Num label="Move x" value={m.tx} min={-400} max={400} onChange={(v) => setM((x) => ({ ...x, tx: v }))} /><Num label="Move y" value={m.ty} min={-400} max={400} onChange={(v) => setM((x) => ({ ...x, ty: v }))} /><Num label="Rotate" value={m.tr} min={-720} max={720} onChange={(v) => setM((x) => ({ ...x, tr: v }))} /><Num label="Scale" value={m.ts} min={0} max={4} step={0.01} onChange={(v) => setM((x) => ({ ...x, ts: v }))} /><Num label="Opacity" value={m.to} min={0} max={1} step={0.01} onChange={(v) => setM((x) => ({ ...x, to: v }))} />
        </>
      ) : null}

      <Out code={code} onInsert={onInsert} preview={preview} />
      <p className="ide-fine">Goes into {activePath || 'the open file'} at the cursor. Every value stays editable in your code.</p>
    </div>
  );
}
