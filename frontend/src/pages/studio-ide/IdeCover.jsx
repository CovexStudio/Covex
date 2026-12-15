import { useCallback, useEffect, useRef, useState } from 'react';
import { sha256Hex } from '../../lib/platform/codec.js';
import { coverSvg, COVER_FILE } from './coverCode.js';

const OUT_W = 1600;
const OUT_H = 900;
const MAX_BYTES = 600 * 1024;

function canvasBlob(canvas, type, q) {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, q));
}

export async function renderCover(img, crop) {
  const c = document.createElement('canvas');
  c.width = OUT_W; c.height = OUT_H;
  const g = c.getContext('2d');
  g.fillStyle = '#05070a';
  g.fillRect(0, 0, OUT_W, OUT_H);
  const scale = Math.max(OUT_W / img.width, OUT_H / img.height) * crop.zoom;
  const w = img.width * scale;
  const h = img.height * scale;
  const x = (OUT_W - w) * crop.x;
  const y = (OUT_H - h) * crop.y;
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, x, y, w, h);
  return encodeCover(c);
}

async function encodeCover(c) {
  for (const [type, qs] of [['image/webp', [0.9, 0.82, 0.72, 0.6, 0.5]], ['image/jpeg', [0.86, 0.75, 0.62, 0.5]]]) {
    for (const q of qs) {
      const b = await canvasBlob(c, type, q);
      if (b && b.type === type && b.size <= MAX_BYTES) {
        const bytes = new Uint8Array(await b.arrayBuffer());
        return { type, size: bytes.length, width: OUT_W, height: OUT_H, bytes, sha256: sha256Hex(bytes), preview: URL.createObjectURL(b) };
      }
    }
  }
  throw new Error('The cover could not be made small enough. Try a simpler image.');
}

/** Draw cover.svg (already sized and inlined by coverSvg) into the 1600 by 900 cover. */
export async function renderSvgCover(svg) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('cover.svg could not be drawn. Check that it is valid SVG.')); img.src = url; });
    const c = document.createElement('canvas');
    c.width = OUT_W; c.height = OUT_H;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, OUT_W, OUT_H);
    try { return await encodeCover(c); } catch (e) {
      if (/tainted|insecure|security/i.test(String(e?.message || e))) throw new Error('This browser will not turn HTML inside <foreignObject> into an image. Use shapes and text, or make the cover in Chrome or Firefox.');
      throw e;
    }
  } finally { URL.revokeObjectURL(url); }
}

export default function IdeCover({ cover, onCover, title, files, onWriteCode }) {
  const [img, setImg] = useState(null);
  const [crop, setCrop] = useState({ zoom: 1, x: 0.5, y: 0.5 });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const drag = useRef(null);
  const frameRef = useRef(null);
  const inputRef = useRef(null);

  const pick = (file) => {
    setErr('');
    if (!file) return;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) { setErr('Pick a PNG, JPEG, WebP or GIF image.'); return; }
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => {
      if (im.width < 480 || im.height < 240) { setErr('The image is at least 480 by 240 pixels.'); return; }
      setImg(im); setCrop({ zoom: 1, x: 0.5, y: 0.5 });
    };
    im.onerror = () => setErr('This image could not be read.');
    im.src = url;
  };

  const apply = useCallback(async () => {
    if (!img) return;
    setBusy(true); setErr('');
    try { onCover(await renderCover(img, crop)); } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
  }, [img, crop, onCover]);

  useEffect(() => {
    if (!img) return undefined;
    const id = setTimeout(apply, 350);
    return () => clearTimeout(id);
  }, [img, crop, apply]);

  const onDown = (e) => {
    if (!img) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { sx: e.clientX, sy: e.clientY, x: crop.x, y: crop.y };
  };
  const onMove = (e) => {
    if (!drag.current || !frameRef.current) return;
    const r = frameRef.current.getBoundingClientRect();
    const dx = (e.clientX - drag.current.sx) / r.width;
    const dy = (e.clientY - drag.current.sy) / r.height;
    const clamp = (v) => Math.min(1, Math.max(0, v));
    setCrop((c) => ({ ...c, x: clamp(drag.current.x - dx * 1.6), y: clamp(drag.current.y - dy * 1.6) }));
  };
  const onUp = () => { drag.current = null; };
  const onKey = (e) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const clamp = (v) => Math.min(1, Math.max(0, v));
    if (e.key === 'ArrowLeft') setCrop((c) => ({ ...c, x: clamp(c.x - step) }));
    else if (e.key === 'ArrowRight') setCrop((c) => ({ ...c, x: clamp(c.x + step) }));
    else if (e.key === 'ArrowUp') setCrop((c) => ({ ...c, y: clamp(c.y - step) }));
    else if (e.key === 'ArrowDown') setCrop((c) => ({ ...c, y: clamp(c.y + step) }));
    else return;
    e.preventDefault();
  };

  // Cover from code: cover.svg in the files is drawn into the cover as you type.
  const code = files?.[COVER_FILE]?.text;
  const [fromCode, setFromCode] = useState(false);
  const [codeNote, setCodeNote] = useState('');
  useEffect(() => {
    if (!fromCode || code == null) return undefined;
    const id = setTimeout(async () => {
      const built = coverSvg(code, files);
      setCodeNote(built.problems.join(' '));
      if (!built.svg) return;
      setBusy(true);
      try { setImg(null); onCover(await renderSvgCover(built.svg)); setErr(''); } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
    }, 600);
    return () => clearTimeout(id);
  }, [fromCode, code, files, onCover]);

  const src = img?.src;
  const bg = (aspect) => {
    if (!img) return {};
    return { backgroundImage: `url(${src})`, backgroundSize: `${Math.max(1, (img.width / img.height) / aspect) * crop.zoom * 100}% auto`, backgroundPosition: `${crop.x * 100}% ${crop.y * 100}%` };
  };

  const pv = cover?.preview ? { backgroundImage: `url(${cover.preview})` } : bg(16 / 9);

  return (
    <div className="ide-cover">
      <div
        ref={frameRef}
        className={`ide-cover-frame${img ? ' has-img' : ''}`}
        role={img ? 'slider' : undefined}
        tabIndex={img ? 0 : -1}
        aria-label="Cover crop. Drag or use the arrow keys to move the image."
        aria-valuetext={img ? `Left ${Math.round(crop.x * 100)}, top ${Math.round(crop.y * 100)}` : undefined}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onKeyDown={onKey}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); pick(e.dataTransfer.files?.[0]); }}
      >
        {img ? (
          <div className="ide-cover-img" style={bg(16 / 9)} />
        ) : cover?.preview ? (
          <img className="ide-cover-current" src={cover.preview} alt="" />
        ) : (
          <button type="button" className="ide-cover-drop" onClick={() => inputRef.current?.click()}>
            <span className="ide-cover-drop-title">Drop an image here</span>
            <span className="ide-cover-drop-sub">or pick one. It is cropped to 1600 by 900.</span>
          </button>
        )}
        {img ? <span className="ide-cover-safe" aria-hidden="true" /> : null}
      </div>
      <input ref={inputRef} className="ide-sr" type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} aria-label="Pick a cover image" />
      <div className="ide-cover-tools">
        <button type="button" className="ide-btn" onClick={() => inputRef.current?.click()}>{img || cover ? 'Change image' : 'Pick image'}</button>
        {img ? (
          <label className="ide-range">
            <span>Zoom</span>
            <input type="range" min="1" max="3" step="0.01" value={crop.zoom} onChange={(e) => setCrop((c) => ({ ...c, zoom: Number(e.target.value) }))} />
          </label>
        ) : null}
        {cover ? <button type="button" className="ide-btn ide-btn-quiet" onClick={() => { setImg(null); setFromCode(false); onCover(null); }}>Remove</button> : null}
      </div>
      <div className="ide-cover-tools" data-testid="ide-cover-code">
        {code == null ? (
          <button type="button" className="ide-btn" onClick={() => { onWriteCode?.(); setFromCode(true); }}>Write the cover in code</button>
        ) : (
          <label className="ide-check"><input type="checkbox" checked={fromCode} onChange={(e) => setFromCode(e.target.checked)} /> Draw the cover from {COVER_FILE} as I type</label>
        )}
      </div>
      {code != null ? <p className="ide-fine">{COVER_FILE} is 1600 by 900. Use any SVG: shapes, paths, gradients, filters, masks, text in your own fonts, images from assets, and HTML and CSS inside a foreignObject. Files from assets are put inside the cover.</p> : null}
      {codeNote ? <p className="ide-fine" role="status">{codeNote}</p> : null}
      {err ? <p className="ide-err" role="alert">{err}</p> : null}
      {busy ? <p className="ide-fine" role="status">Making the cover</p> : null}
      {cover ? <p className="ide-fine">{cover.width} by {cover.height}, {Math.round(cover.size / 1024)} KB, {cover.type === 'image/webp' ? 'WebP' : 'JPEG'}{fromCode ? `, drawn from ${COVER_FILE}` : ''}.</p> : null}
      {img || cover ? (
        <div className="ide-cover-previews" aria-label="How the cover looks">
          <figure>
            <div className="ide-cover-pv ide-pv-card">
              <div className="ide-pv-art" style={pv} />
              <div className="ide-pv-text"><span className="ide-pv-title">{title || 'Your event'}</span></div>
            </div>
            <figcaption>Explore card</figcaption>
          </figure>
          <figure>
            <div className="ide-cover-pv ide-pv-wide" style={pv} />
            <figcaption>Event page</figcaption>
          </figure>
          <figure>
            <div className="ide-cover-pv ide-pv-phone" style={pv} />
            <figcaption>Phone</figcaption>
          </figure>
        </div>
      ) : null}
    </div>
  );
}
