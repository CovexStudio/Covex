// IdeAssets.jsx (design stream, owner t308u). The Assets manager: every image, video, sound and
// font of the site with a preview, its size and pixels, and real tools: crop by dragging, resize,
// compress and convert, save a video frame as a poster, preview a font, and insert the code to use it.
import { useEffect, useMemo, useRef, useState } from 'react';
import { assetList, kindOf, mimeOf, snippetFor, clampCrop, fitSize, ratioOf, derivedPath, clock, ASSET_KINDS, extOf } from './ideAssets.js';
import { bytesText } from './ideChecks.js';

const RATIOS = ['Free', '1:1', '4:3', '3:2', '16:9', '9:16', '4:5', '21:9'];
const FORMATS = [['webp', 'WebP'], ['jpeg', 'JPEG'], ['png', 'PNG']];

function bytesOf(f) { return f?.bytes ? f.bytes : new TextEncoder().encode(f?.text ?? ''); }

function useObjectUrl(path, file) {
  const url = useMemo(() => (file ? URL.createObjectURL(new Blob([bytesOf(file)], { type: mimeOf(path) })) : ''), [path, file]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return url;
}

async function encodeCanvas(canvas, type, quality) {
  const blob = await new Promise((r) => canvas.toBlob(r, `image/${type}`, type === 'png' ? undefined : quality));
  if (!blob) throw new Error('This browser could not write that format.');
  return new Uint8Array(await blob.arrayBuffer());
}

function Thumb({ path, file }) {
  const url = useObjectUrl(path, file);
  const k = kindOf(path);
  if (k === 'Images') return <img src={url} alt="" className="ide-asset-thumb" loading="lazy" />;
  if (k === 'Video') return <video src={url} className="ide-asset-thumb" muted playsInline preload="metadata" />;
  return <span className={`ide-asset-thumb ide-asset-glyph is-${k.toLowerCase()}`} aria-hidden="true">{k === 'Fonts' ? 'Aa' : extOf(path).toUpperCase()}</span>;
}

function ImageTools({ path, file, files, onSave, onInsert, setToast }) {
  const url = useObjectUrl(path, file);
  const imgRef = useRef(null);
  const boxRef = useRef(null);
  const drag = useRef(null);
  const [nat, setNat] = useState(null);
  const [ratio, setRatio] = useState('Free');
  const [crop, setCrop] = useState(null);
  const [maxW, setMaxW] = useState(0);
  const [fmt, setFmt] = useState('webp');
  const [q, setQ] = useState(0.82);
  const [out, setOut] = useState(null);
  const [busy, setBusy] = useState(false);
  const svg = extOf(path) === 'svg';

  const onLoad = () => { const i = imgRef.current; if (i) { setNat({ w: i.naturalWidth, h: i.naturalHeight }); setCrop({ x: 0, y: 0, w: i.naturalWidth, h: i.naturalHeight }); } };
  const r = nat && crop ? clampCrop(crop, nat.w, nat.h, ratioOf(ratio)) : null;
  const size = r ? fitSize(r.w, r.h, maxW) : null;

  // Draw and encode whenever a setting changes, so the size shown is the real size of the result.
  useEffect(() => {
    if (!r || !imgRef.current || svg) return undefined;
    let dead = false;
    const t = setTimeout(async () => {
      try {
        const c = document.createElement('canvas');
        c.width = size.w; c.height = size.h;
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(imgRef.current, r.x, r.y, r.w, r.h, 0, 0, size.w, size.h);
        const bytes = await encodeCanvas(c, fmt, q);
        if (!dead) setOut(bytes);
      } catch (e) { if (!dead) { setOut(null); setToast(String(e.message || e)); } }
    }, 180);
    return () => { dead = true; clearTimeout(t); };
  }, [r?.x, r?.y, r?.w, r?.h, size?.w, size?.h, fmt, q, svg]); // eslint-disable-line react-hooks/exhaustive-deps

  const toImg = (e) => {
    const b = boxRef.current.getBoundingClientRect();
    const k = nat.w / b.width;
    return { x: Math.max(0, Math.min(nat.w, (e.clientX - b.left) * k)), y: Math.max(0, Math.min(nat.h, (e.clientY - b.top) * k)) };
  };
  const down = (e) => {
    if (!nat) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const p = toImg(e);
    const inside = r && p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
    drag.current = inside ? { mode: 'move', p, r } : { mode: 'new', p };
  };
  const move = (e) => {
    const d = drag.current;
    if (!d) return;
    const p = toImg(e);
    if (d.mode === 'move') setCrop({ ...d.r, x: d.r.x + p.x - d.p.x, y: d.r.y + p.y - d.p.y });
    else setCrop({ x: Math.min(p.x, d.p.x), y: Math.min(p.y, d.p.y), w: Math.max(8, Math.abs(p.x - d.p.x)), h: Math.max(8, Math.abs(p.y - d.p.y)) });
  };
  const up = () => { drag.current = null; };
  const nudge = (e) => {
    if (!r) return;
    const s = e.shiftKey ? 10 : 1;
    const m = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] }[e.key];
    if (!m) return;
    e.preventDefault();
    setCrop({ ...r, x: r.x + m[0], y: r.y + m[1] });
  };

  const save = async (replace) => {
    if (!out) return;
    setBusy(true);
    try {
      const ext = fmt === 'jpeg' ? 'jpg' : fmt;
      const target = replace && extOf(path) === ext ? path : derivedPath(files, path, replace ? '' : (r.w !== nat.w || r.h !== nat.h ? '-crop' : '-small'), ext);
      onSave(target, out, replace && target !== path ? path : '');
      setToast(`Saved ${target}, ${bytesText(out.length)}.`);
    } finally { setBusy(false); }
  };

  const before = bytesOf(file).length;
  const sb = boxRef.current?.getBoundingClientRect();
  const k = nat && sb ? sb.width / nat.w : 0;
  return (
    <div className="ide-stack">
      <div className="ide-crop-stage">
        <div
          ref={boxRef} className="ide-crop-box" tabIndex={svg ? -1 : 0} role={svg ? undefined : 'application'}
          aria-label={svg ? undefined : 'Crop area. Drag to draw a crop, drag inside it to move, arrow keys nudge.'}
          onPointerDown={svg ? undefined : down} onPointerMove={svg ? undefined : move} onPointerUp={up} onPointerCancel={up} onKeyDown={svg ? undefined : nudge}
        >
          <img ref={imgRef} src={url} alt={`Preview of ${path}`} onLoad={onLoad} draggable={false} />
          {r && k && !svg && (r.w !== nat.w || r.h !== nat.h) ? <span className="ide-crop-rect" style={{ left: r.x * k, top: r.y * k, width: r.w * k, height: r.h * k }} aria-hidden="true" /> : null}
        </div>
      </div>
      <p className="ide-fine">{nat ? `${nat.w} by ${nat.h} px` : 'Reading'}, {bytesText(before)}{svg ? '. SVG stays sharp at any size, so it needs no resizing.' : ''}</p>
      {!svg && nat ? (
        <>
          <div className="ide-seg ide-seg-scroll" role="radiogroup" aria-label="Crop shape">
            {RATIOS.map((x) => <button key={x} type="button" role="radio" aria-checked={ratio === x} className={`ide-seg-btn${ratio === x ? ' is-on' : ''}`} onClick={() => setRatio(x)}>{x}</button>)}
          </div>
          <div className="ide-asset-grid4">
            {['x', 'y', 'w', 'h'].map((f) => (
              <label key={f} className="ide-field ide-field-sm"><span>{{ x: 'Left', y: 'Top', w: 'Width', h: 'Height' }[f]}</span>
                <input className="ide-input ide-input-sm" type="number" min={0} value={r ? r[f] : 0} onChange={(e) => setCrop({ ...r, [f]: Number(e.target.value) })} />
              </label>
            ))}
          </div>
          <div className="ide-row">
            <button type="button" className="ide-btn ide-btn-sm ide-btn-quiet" onClick={() => { setRatio('Free'); setCrop({ x: 0, y: 0, w: nat.w, h: nat.h }); }}>Whole image</button>
            <label className="ide-field ide-field-inline"><span>Widest</span><input className="ide-input ide-input-sm" type="number" min={0} step={10} placeholder="any" value={maxW || ''} onChange={(e) => setMaxW(Number(e.target.value) || 0)} aria-label="Widest output in pixels" /><span className="ide-fine">px</span></label>
          </div>
          <div className="ide-row">
            <div className="ide-seg" role="radiogroup" aria-label="Format">
              {FORMATS.map(([id, label]) => <button key={id} type="button" role="radio" aria-checked={fmt === id} className={`ide-seg-btn${fmt === id ? ' is-on' : ''}`} onClick={() => setFmt(id)}>{label}</button>)}
            </div>
            {fmt !== 'png' ? <label className="ide-field ide-field-inline ide-grow"><span>Quality</span><input type="range" min={0.3} max={1} step={0.01} value={q} onChange={(e) => setQ(Number(e.target.value))} aria-label="Quality" /><span className="ide-fine">{Math.round(q * 100)}</span></label> : null}
          </div>
          <div className="ide-asset-out" role="status">
            <span>Result {size ? `${size.w} by ${size.h} px` : ''}</span>
            <strong>{out ? bytesText(out.length) : 'Working'}</strong>
            {out ? <span className={out.length < before ? 'ide-mint' : 'ide-amber'}>{out.length < before ? `${Math.round((1 - out.length / before) * 100)}% smaller` : 'larger than now'}</span> : null}
          </div>
          <div className="ide-row">
            <button type="button" className="ide-btn ide-btn-sm ide-btn-mint" disabled={!out || busy} onClick={() => save(false)}>Save as a new file</button>
            <button type="button" className="ide-btn ide-btn-sm" disabled={!out || busy} onClick={() => save(true)}>Replace this file</button>
          </div>
        </>
      ) : null}
      <div className="ide-row">
        <button type="button" className="ide-btn ide-btn-sm" onClick={() => onInsert(snippetFor(path, 'html', nat ? { width: nat.w, height: nat.h } : {}))}>Insert as HTML</button>
        <button type="button" className="ide-btn ide-btn-sm" onClick={() => onInsert(snippetFor(path, 'css'))}>Insert as CSS url()</button>
      </div>
    </div>
  );
}

function VideoTools({ path, file, files, onSave, onInsert, setToast }) {
  const url = useObjectUrl(path, file);
  const ref = useRef(null);
  const [meta, setMeta] = useState(null);
  const [t, setT] = useState(0);
  const [poster, setPoster] = useState('');
  const grab = async () => {
    const v = ref.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    const bytes = await encodeCanvas(c, 'webp', 0.86);
    const target = derivedPath(files, path, '-poster', 'webp');
    onSave(target, bytes, '');
    setPoster(target);
    setToast(`Saved the frame at ${clock(v.currentTime)} as ${target}.`);
  };
  return (
    <div className="ide-stack">
      <video ref={ref} src={url} className="ide-asset-video" controls muted playsInline preload="metadata" onLoadedMetadata={(e) => setMeta({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight, d: e.currentTarget.duration })} onTimeUpdate={(e) => setT(e.currentTarget.currentTime)} />
      <p className="ide-fine">{meta ? `${meta.w} by ${meta.h} px, ${clock(meta.d)} long` : 'Reading'}, {bytesText(bytesOf(file).length)}</p>
      {meta ? (
        <label className="ide-field"><span>Frame {clock(t)}</span>
          <input type="range" min={0} max={meta.d || 0} step={0.04} value={t} onChange={(e) => { const v = Number(e.target.value); setT(v); if (ref.current) ref.current.currentTime = v; }} aria-label="Choose a frame" />
        </label>
      ) : null}
      <div className="ide-row">
        <button type="button" className="ide-btn ide-btn-sm ide-btn-mint" disabled={!meta} onClick={grab}>Save this frame as a poster</button>
        <button type="button" className="ide-btn ide-btn-sm" onClick={() => onInsert(snippetFor(path, 'html', { poster }))}>Insert as HTML</button>
      </div>
      <p className="ide-fine">A poster shows while the video loads and where video cannot play. Covers can use the video too.</p>
    </div>
  );
}

function FontTools({ path, file, onInsert }) {
  const [ok, setOk] = useState(false);
  const [text, setText] = useState('');
  const fam = useMemo(() => `covex-asset-${path.replace(/[^a-z0-9]/gi, '')}`, [path]);
  useEffect(() => {
    let dead = false;
    try {
      const face = new FontFace(fam, bytesOf(file));
      face.load().then((f) => { if (!dead) { document.fonts.add(f); setOk(true); } }).catch(() => setOk(false));
    } catch { setOk(false); }
    return () => { dead = true; };
  }, [fam, file]);
  return (
    <div className="ide-stack">
      <input className="ide-input" placeholder="Type to preview" value={text} onChange={(e) => setText(e.target.value)} aria-label="Preview text" />
      <div className="ide-font-sheet" style={{ fontFamily: ok ? `"${fam}", system-ui` : 'system-ui' }}>
        {[44, 28, 18, 14].map((s) => <p key={s} style={{ fontSize: s }}>{text || 'Sphinx of black quartz, judge my vow 0123456789'}</p>)}
      </div>
      <p className="ide-fine">{ok ? 'Loaded.' : 'Reading the font.'} {bytesText(bytesOf(file).length)}</p>
      <button type="button" className="ide-btn ide-btn-sm" onClick={() => onInsert(snippetFor(path, 'css'))}>Insert @font-face</button>
    </div>
  );
}

function SoundTools({ path, file, onInsert }) {
  const url = useObjectUrl(path, file);
  return (
    <div className="ide-stack">
      <audio src={url} controls className="ide-asset-audio" />
      <p className="ide-fine">{bytesText(bytesOf(file).length)}</p>
      <button type="button" className="ide-btn ide-btn-sm" onClick={() => onInsert(snippetFor(path, 'html'))}>Insert as HTML</button>
    </div>
  );
}

export default function IdeAssets({ files, onUpload, onSave, onRemove, onInsert, setToast }) {
  const [sel, setSel] = useState('');
  const [kind, setKind] = useState('All');
  const [confirm, setConfirm] = useState('');
  const inputRef = useRef(null);
  const all = assetList(files);
  const list = kind === 'All' ? all : all.filter((p) => kindOf(p) === kind);
  const total = all.reduce((s, p) => s + bytesOf(files[p]).length, 0);
  const cur = sel && files[sel] ? sel : '';

  const drop = (e) => { e.preventDefault(); if (e.dataTransfer?.files?.length) onUpload(e.dataTransfer.files); };
  const copy = async (p) => { try { await navigator.clipboard.writeText(p); setToast(`Copied ${p}`); } catch { setToast(p); } };

  if (cur) {
    const k = kindOf(cur);
    const props = { path: cur, file: files[cur], files, onSave, onInsert, setToast };
    return (
      <div className="ide-pad ide-stack" data-testid="ide-asset-detail">
        <div className="ide-row">
          <button type="button" className="ide-btn ide-btn-sm ide-btn-quiet" onClick={() => setSel('')}>All assets</button>
          <span className="ide-grow" />
          <button type="button" className="ide-btn ide-btn-sm ide-btn-quiet" onClick={() => copy(cur)}>Copy path</button>
        </div>
        <h3 className="ide-h3 ide-wrap">{cur}</h3>
        {k === 'Images' ? <ImageTools key={cur} {...props} /> : k === 'Video' ? <VideoTools key={cur} {...props} /> : k === 'Fonts' ? <FontTools key={cur} {...props} /> : <SoundTools key={cur} {...props} />}
        {confirm === cur ? (
          <div className="ide-row" role="alert">
            <span className="ide-fine ide-grow">Delete {cur} from the page?</span>
            <button type="button" className="ide-btn ide-btn-sm ide-btn-danger" onClick={() => { onRemove(cur); setConfirm(''); setSel(''); }}>Delete</button>
            <button type="button" className="ide-btn ide-btn-sm" onClick={() => setConfirm('')}>Keep</button>
          </div>
        ) : <button type="button" className="ide-btn ide-btn-sm ide-btn-quiet ide-self-start" onClick={() => setConfirm(cur)}>Delete file</button>}
      </div>
    );
  }

  return (
    <div className="ide-pad ide-stack" data-testid="ide-assets" onDragOver={(e) => e.preventDefault()} onDrop={drop}>
      <div className="ide-row">
        <button type="button" className="ide-btn ide-btn-sm ide-btn-mint" onClick={() => inputRef.current?.click()}>Upload</button>
        <input ref={inputRef} type="file" multiple className="ide-sr" aria-label="Upload images, video, sound or fonts" accept="image/*,video/mp4,video/webm,audio/*,.woff2,.woff,.ttf,.otf" onChange={(e) => { onUpload(e.target.files); e.target.value = ''; }} />
        <span className="ide-fine ide-grow">{all.length} {all.length === 1 ? 'file' : 'files'}, {bytesText(total)}</span>
      </div>
      <div className="ide-seg ide-seg-scroll" role="tablist" aria-label="Kinds">
        {['All', ...ASSET_KINDS].map((x) => <button key={x} type="button" role="tab" aria-selected={kind === x} className={`ide-seg-btn${kind === x ? ' is-on' : ''}`} onClick={() => setKind(x)}>{x}</button>)}
      </div>
      {list.length ? (
        <div className="ide-asset-wall">
          {list.map((p) => (
            <button key={p} type="button" className="ide-asset" onClick={() => setSel(p)} title={p}>
              <Thumb path={p} file={files[p]} />
              <span className="ide-asset-name">{p.split('/').pop()}</span>
              <span className="ide-asset-size">{bytesText(bytesOf(files[p]).length)}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="ide-drop">
          <p className="ide-fine">Drop images, video, sound and fonts here, or use Upload. Large photos become WebP, fonts become WOFF2.</p>
        </div>
      )}
    </div>
  );
}
