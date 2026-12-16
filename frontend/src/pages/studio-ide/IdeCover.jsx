import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sha256Hex } from '../../lib/platform/codec.js';
import { renderCover as movingPreview, sampleCoverValues, svgCoverProblem, svgViewBox, SVG_COVER_TYPE } from '../../lib/platform/movingCover.js';
import { coverSvg, COVER_FILE, COVER_W, COVER_H } from './coverCode.js';

// Every Explore card shows its cover at 16 by 10, so Studio frames covers at 1600 by 1000.
const OUT_W = COVER_W;
const OUT_H = COVER_H;
const ASPECT = OUT_W / OUT_H;
const MAX_BYTES = 600 * 1024;
const SAMPLE = { pot: '12.5 KAS', open: '2', live: '1', done: '7', coins: '3' };
const TYPE_TEXT = { 'image/webp': 'WebP', 'image/jpeg': 'JPEG', 'image/png': 'PNG', 'image/gif': 'GIF', 'image/svg+xml': 'moving SVG' };

function canvasBlob(canvas, type, q) {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, q));
}

/** '' when an image file can be the cover exactly as it is (the same rules as the server). */
function asIsProblem({ type, size, width, height }) {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(String(type || ''))) return 'The cover is a PNG, JPEG, WebP or GIF.';
  if (!size || size > MAX_BYTES) return 'A cover kept as it is is at most 600 KB.';
  if (!(width >= 480 && height >= 240)) return 'The image is at least 480 by 240 pixels.';
  if (width > 4096 || height > 4096) return 'The image is at most 4096 pixels on each side.';
  if (width <= height) return 'The cover is wider than it is tall.';
  if (width > height * 3) return 'The cover is at most three times as wide as it is tall.';
  return '';
}

export async function renderCover(img, crop) {
  const c = document.createElement('canvas');
  c.width = OUT_W; c.height = OUT_H;
  const g = c.getContext('2d');
  g.fillStyle = /^#[0-9a-f]{6}$/i.test(String(crop.fill || '')) ? crop.fill : '#05070a';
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
  for (const [type, qs] of [['image/webp', [0.92, 0.85, 0.76, 0.66, 0.55]], ['image/jpeg', [0.88, 0.78, 0.66, 0.52]]]) {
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

/** A moving SVG cover sent as it is: Covex shows it as an image and fills {{pot}} and the other live values. */
function svgCoverOf(text) {
  const bytes = new TextEncoder().encode(text);
  const vb = svgViewBox(text) || { width: OUT_W, height: OUT_H };
  return { type: SVG_COVER_TYPE, size: bytes.length, width: vb.width, height: vb.height, bytes, sha256: sha256Hex(bytes), preview: movingPreview(text, { ...sampleCoverValues(text), ...SAMPLE }), moving: true };
}

/** Draw cover.svg (already sized and inlined by coverSvg) into the 1600 by 1000 cover. */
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

export default function IdeCover({ cover, onCover, title, files, onWriteCode, videos = [], video = '', onVideo, cardMode = '' }) {
  const [img, setImg] = useState(null);
  const [picked, setPicked] = useState(null);
  const [crop, setCrop] = useState({ zoom: 1, x: 0.5, y: 0.5, fill: '#05070a' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const drag = useRef(null);
  const frameRef = useRef(null);
  const inputRef = useRef(null);

  const keepAsIs = useCallback(async (p) => {
    const bytes = new Uint8Array(await p.file.arrayBuffer());
    setImg(null);
    onCover({ type: p.file.type, size: bytes.length, width: p.width, height: p.height, bytes, sha256: sha256Hex(bytes), preview: URL.createObjectURL(p.file), asIs: true });
  }, [onCover]);

  const pick = async (file) => {
    setErr('');
    if (!file) return;
    if (file.type === SVG_COVER_TYPE || /\.svg$/i.test(file.name || '')) {
      const text = await file.text();
      const problem = svgCoverProblem(text);
      if (problem) { setErr(problem); return; }
      setImg(null); setPicked(null);
      onCover(svgCoverOf(text));
      return;
    }
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) { setErr('Pick a PNG, JPEG, WebP, GIF or SVG image.'); return; }
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => {
      if (im.width < 480 || im.height < 240) { setErr('The image is at least 480 by 240 pixels.'); return; }
      const p = { file, width: im.width, height: im.height, problem: asIsProblem({ type: file.type, size: file.size, width: im.width, height: im.height }) };
      setPicked(p);
      // A GIF usually moves, so it is kept as it is when it fits the rules. Framing it would keep one still frame.
      if (file.type === 'image/gif' && !p.problem) { keepAsIs(p).catch((e) => setErr(String(e.message || e))); return; }
      setImg(im); setCrop((c) => ({ zoom: 1, x: 0.5, y: 0.5, fill: c.fill || '#05070a' }));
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

  // Cover from code: cover.svg in the files is drawn into the cover as you type. When it passes the
  // moving SVG rules it is sent as it is, so its CSS or SMIL animation moves on the card.
  const code = files?.[COVER_FILE]?.text;
  const [fromCode, setFromCode] = useState(false);
  const [keepSvg, setKeepSvg] = useState(true);
  const [codeNote, setCodeNote] = useState('');
  useEffect(() => {
    if (!fromCode || code == null) return undefined;
    const id = setTimeout(async () => {
      const built = coverSvg(code, files);
      const notes = [...built.problems];
      if (!built.svg) { setCodeNote(notes.join(' ')); return; }
      setImg(null); setPicked(null);
      const why = keepSvg ? svgCoverProblem(built.svg) : '';
      if (keepSvg && !why) { onCover(svgCoverOf(built.svg)); setErr(''); setCodeNote(notes.join(' ')); return; }
      if (keepSvg && why) notes.push(`Sent as a still image because ${why.charAt(0).toLowerCase()}${why.slice(1)}`);
      setCodeNote(notes.join(' '));
      setBusy(true);
      try { onCover(await renderSvgCover(built.svg)); setErr(''); } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); }
    }, 600);
    return () => clearTimeout(id);
  }, [fromCode, keepSvg, code, files, onCover]);

  const src = img?.src;
  // Zooming out to this shows the whole image inside 1600 by 1000, with the Edges color around it.
  const fitZoom = img ? Math.min(1, Math.min(OUT_W / img.width, OUT_H / img.height) / Math.max(OUT_W / img.width, OUT_H / img.height)) : 1;
  const bg = (aspect) => {
    if (!img) return {};
    return { backgroundImage: `url(${src})`, backgroundSize: `${Math.max(1, (img.width / img.height) / aspect) * crop.zoom * 100}% auto`, backgroundPosition: `${crop.x * 100}% ${crop.y * 100}%`, backgroundRepeat: 'no-repeat', backgroundColor: crop.fill || '#05070a' };
  };
  // Cards show the whole cover (contain), never cropped, so the previews do too.
  const pv = cover?.preview ? { backgroundImage: `url(${cover.preview})` } : bg(ASPECT);

  // The cover video: one .mp4 or .webm file of the site, played muted over the card image.
  const videoList = useMemo(() => [...new Set([...(videos || []), ...(video ? [video] : [])])], [videos, video]);
  const videoBytes = video ? files?.[video]?.bytes : null;
  const videoSrc = useMemo(() => (videoBytes ? URL.createObjectURL(new Blob([videoBytes], { type: /\.webm$/i.test(video) ? 'video/webm' : 'video/mp4' })) : ''), [videoBytes, video]);
  useEffect(() => () => { if (videoSrc) URL.revokeObjectURL(videoSrc); }, [videoSrc]);
  const videoMissing = !!video && !files?.[video];

  const card = (cls) => (
    <div className={`ide-cover-pv ide-pv-card ${cls}`}>
      <div className="ide-pv-art" style={pv}>{videoSrc ? <video className="ide-pv-video" src={videoSrc} muted loop autoPlay playsInline aria-hidden="true" /> : null}</div>
      <div className="ide-pv-text"><span className="ide-pv-title">{title || 'Your event'}</span></div>
    </div>
  );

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
          <div className="ide-cover-img" style={bg(ASPECT)} />
        ) : cover?.preview ? (
          <img className="ide-cover-current" src={cover.preview} alt="" />
        ) : (
          <button type="button" className="ide-cover-drop" onClick={() => inputRef.current?.click()}>
            <span className="ide-cover-drop-title">Drop an image here</span>
            <span className="ide-cover-drop-sub">or pick one. Covers are 1600 by 1000, the shape of every Explore card. A GIF or SVG that moves keeps moving.</span>
          </button>
        )}
        {img ? <span className="ide-cover-safe" aria-hidden="true" /> : null}
      </div>
      <input ref={inputRef} className="ide-sr" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} aria-label="Pick a cover image" />
      <div className="ide-cover-tools">
        <button type="button" className="ide-btn" onClick={() => inputRef.current?.click()}>{img || cover ? 'Change image' : 'Pick image'}</button>
        {img ? (
          <label className="ide-range">
            <span>Zoom</span>
            <input type="range" min={fitZoom} max="3" step="0.01" value={crop.zoom} onChange={(e) => setCrop((c) => ({ ...c, zoom: Number(e.target.value) }))} />
          </label>
        ) : null}
        {img ? <button type="button" className="ide-btn" data-testid="ide-cover-fit" aria-pressed={crop.zoom <= fitZoom + 0.001} onClick={() => setCrop((c) => ({ ...c, zoom: c.zoom <= fitZoom + 0.001 ? 1 : fitZoom, x: 0.5, y: 0.5 }))}>{crop.zoom <= fitZoom + 0.001 ? 'Fill the frame' : 'Show the whole image'}</button> : null}
        {img && crop.zoom < 0.999 ? <label className="ide-range is-edges"><span>Edges</span><input type="color" value={crop.fill || '#05070a'} aria-label="Color around the image" onChange={(e) => setCrop((c) => ({ ...c, fill: e.target.value }))} /></label> : null}
        {img && picked && !picked.problem ? <button type="button" className="ide-btn" data-testid="ide-cover-asis" onClick={() => keepAsIs(picked).catch((e) => setErr(String(e.message || e)))}>Use the file as it is</button> : null}
        {!img && picked && cover?.asIs ? <button type="button" className="ide-btn" onClick={() => { const im = new Image(); im.onload = () => setImg(im); im.src = URL.createObjectURL(picked.file); }}>Frame it instead</button> : null}
        {cover ? <button type="button" className="ide-btn ide-btn-quiet" onClick={() => { setImg(null); setPicked(null); setFromCode(false); onCover(null); }}>Remove</button> : null}
      </div>
      <div className="ide-cover-tools" data-testid="ide-cover-code">
        {code == null ? (
          <button type="button" className="ide-btn" onClick={() => { onWriteCode?.(); setFromCode(true); }}>Write the cover in code</button>
        ) : (
          <>
            <label className="ide-check"><input type="checkbox" checked={fromCode} onChange={(e) => setFromCode(e.target.checked)} /> Draw the cover from {COVER_FILE} as I type</label>
            {fromCode ? <label className="ide-check"><input type="checkbox" checked={keepSvg} onChange={(e) => setKeepSvg(e.target.checked)} /> Keep it moving</label> : null}
          </>
        )}
      </div>
      {code != null ? <p className="ide-fine">{COVER_FILE} is 1600 by 1000. Animate it with CSS or SMIL and it moves on the card. Text can show live numbers with {'{{pot}}'}, {'{{open}}'}, {'{{live}}'}, {'{{done}}'} and {'{{coins}}'}. A cover that uses files from assets or HTML inside a foreignObject is sent as a still image.</p> : null}
      <div className="ide-cover-tools" data-testid="ide-cover-video">
        <label className="ide-field ide-cover-video"><span>Cover video</span>
          <select className="ide-input" value={video || ''} onChange={(e) => onVideo?.(e.target.value)} aria-label="Cover video">
            <option value="">None</option>
            {videoList.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
      </div>
      <p className="ide-fine">{videoList.length ? 'The video plays muted and looped over the cover while the card is on screen. People who ask for less motion see the cover image.' : 'For a cover video, upload an .mp4 or .webm file under Assets, up to 24 MB, then pick it here.'}</p>
      {videoMissing ? <p className="ide-err" role="alert">{video} is not in your files. Add it under Assets or pick another.</p> : null}
      {cardMode === 'code' && video ? <p className="ide-err" role="alert" data-testid="ide-cover-video-code">This event's card is custom code, which fills the whole card, so {video} does not play on it. Switch the card to Simple in Event settings, Card, to show the video, or draw the motion in your card code.</p> : null}
      {codeNote ? <p className="ide-fine" role="status">{codeNote}</p> : null}
      {err ? <p className="ide-err" role="alert">{err}</p> : null}
      {busy ? <p className="ide-fine" role="status">Making the cover</p> : null}
      {cover ? <p className="ide-fine">{cover.width} by {cover.height}, {Math.max(1, Math.round(cover.size / 1024))} KB, {TYPE_TEXT[cover.type] || cover.type}{cover.asIs ? ', kept as it is' : ''}{fromCode ? `, drawn from ${COVER_FILE}` : ''}.{Math.abs(cover.width / cover.height - ASPECT) / ASPECT > 0.02 ? ' Cards are 16 by 10, so it shows whole with a soft fill around it.' : ''}</p> : null}
      {img || cover ? (
        <div className="ide-cover-previews" aria-label="How the cover looks">
          <figure>{card('is-desktop')}<figcaption>Explore card, desktop</figcaption></figure>
          <figure>{card('is-phone')}<figcaption>Explore card, phone</figcaption></figure>
        </div>
      ) : null}
    </div>
  );
}
