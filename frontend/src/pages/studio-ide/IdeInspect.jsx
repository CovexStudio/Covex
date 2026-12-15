import { useEffect, useMemo, useRef, useState } from 'react';
import { BREAKS, PICK_CODE, liveCode, declsOf, ruleOf, upsertRule, fromComputed, changed } from './ideInspect.js';

const FONTS = ['', 'system-ui, sans-serif', 'Inter, system-ui, sans-serif', 'ui-serif, Georgia, serif', 'ui-monospace, SFMono-Regular, Menlo, monospace', 'var(--font-head)', 'var(--font-body)'];
const SEL = (label, value, set, opts, testid) => (
  <label className="ide-insp-f"><span>{label}</span>
    <select className="ide-input" value={value} onChange={(e) => set(e.target.value)} data-testid={testid}>{opts.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o || 'As it is']; return <option key={v} value={v}>{l}</option>; })}</select>
  </label>
);
const NUM = (label, value, set, unit, min = 0, max = 400, step = 1) => (
  <label className="ide-insp-f"><span>{label}{unit ? <em> {unit}</em> : null}</span>
    <input className="ide-input" type="number" min={min} max={max} step={step} value={value} onChange={(e) => set(e.target.value)} />
  </label>
);
const COL = (label, value, set) => (
  <label className="ide-insp-f ide-insp-col"><span>{label}</span>
    <span className="ide-insp-colrow">
      <input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'} onChange={(e) => set(e.target.value)} aria-label={label + ' color'} />
      <input className="ide-input" value={value} placeholder="As it is" onChange={(e) => set(e.target.value.trim())} aria-label={label + ' value'} spellCheck="false" />
    </span>
  </label>
);

export default function IdeInspect({ repl, files, onWrite, hasPreview, openPreview, onPicking }) {
  const [el, setEl] = useState(null);
  const [base, setBase] = useState(null);
  const [v, setV] = useState(null);
  const [bp, setBp] = useState('all');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [sel, setSel] = useState('');
  const cssFiles = useMemo(() => Object.keys(files).filter((p) => /\.css$/i.test(p) && !files[p].bytes).sort(), [files]);
  const [target, setTarget] = useState('');
  const tgt = cssFiles.includes(target) ? target : cssFiles.find((p) => /(^|\/)(style|styles|main|app)\.css$/i.test(p)) || cssFiles[0] || 'style.css';
  const set = (k) => (x) => setV((o) => ({ ...o, [k]: x }));
  const media = (BREAKS.find((b) => b[0] === bp) || BREAKS[0])[2];
  const decls = useMemo(() => (v && base ? declsOf(changed(base, v)) : []), [v, base]);
  const rule = sel && decls.length ? ruleOf(sel, decls, media) : '';
  const liveT = useRef(0);
  const rr = useRef(repl);
  rr.current = repl;
  useEffect(() => {
    if (!el) return undefined;
    clearTimeout(liveT.current);
    liveT.current = setTimeout(() => { rr.current(liveCode(rule), 'auto').catch(() => {}); }, 120);
    return () => clearTimeout(liveT.current);
  }, [rule, el]);
  useEffect(() => () => { rr.current(liveCode(''), 'auto').catch(() => {}); }, []);

  const pick = async () => {
    if (!hasPreview) { openPreview(); setMsg('Open the preview, then pick again.'); return; }
    setBusy(true); setMsg('Click an element in the preview. Esc stops.');
    onPicking?.(true);
    const r = await rr.current(PICK_CODE, 'auto');
    onPicking?.(false);
    setBusy(false);
    if (!r.ok) { setMsg(r.text); return; }
    let o = null; try { o = JSON.parse(r.text); } catch { o = null; }
    if (!o) { setMsg('Nothing picked.'); return; }
    const b = fromComputed(o.st);
    setEl(o); setSel(o.sel); setBase(b); setV(b); setMsg('');
  };
  const write = () => {
    if (!rule) return;
    const cur = files[tgt]?.text || '';
    onWrite(tgt, upsertRule(cur, sel, decls, media));
    setBase(v);
    setMsg('Written to ' + tgt + (media ? ' for ' + (BREAKS.find((b) => b[0] === bp) || [])[1].toLowerCase() : '') + '. Edit it there any time.');
  };
  const reset = () => { setV(base); };

  return (
    <div className="ide-insp" data-testid="ide-inspect">
      <div className="ide-insp-head">
        <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" onClick={pick} disabled={busy} data-testid="ide-inspect-pick">{busy ? 'Click in the preview' : el ? 'Pick another element' : 'Pick an element'}</button>
        {msg ? <p className="ide-fine" role="status">{msg}</p> : null}
      </div>
      {!el ? <p className="ide-fine">Pick any element in your preview to edit its type, color, borders, shadows, effects and layout. Changes show live, then write a plain CSS rule into your stylesheet.</p> : (
        <>
          <label className="ide-insp-f ide-insp-wide"><span>Selector</span><input className="ide-input" value={sel} onChange={(e) => setSel(e.target.value)} spellCheck="false" data-testid="ide-inspect-sel" /></label>
          <p className="ide-fine">{el.tag}{el.text ? ': ' + el.text : ''}</p>
          <div className="ide-insp-grid">{SEL('Screens', bp, setBp, BREAKS.map((b) => [b[0], b[1]]))}{SEL('Write to', tgt, setTarget, (cssFiles.length ? cssFiles : ['style.css']).map((p) => [p, p]))}</div>
          <h4 className="ide-insp-h">Layout</h4>
          <div className="ide-insp-grid">
            {SEL('Display', v.display, set('display'), [['', 'As it is, ' + (base.dispNow || 'block')], 'block', 'flex', 'grid', 'inline-flex', 'inline-block', 'none'])}
            {NUM('Gap', v.gap, set('gap'), 'px')}
            {SEL('Direction', v.dir, set('dir'), [['row', 'Row'], ['column', 'Column'], ['row-reverse', 'Row reversed'], ['column-reverse', 'Column reversed']])}
            {SEL('Wrap', v.wrap, set('wrap'), [['nowrap', 'No wrap'], ['wrap', 'Wrap']])}
            {SEL('Justify', v.justify, set('justify'), ['', 'start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'])}
            {SEL('Align', v.align, set('align'), ['', 'start', 'center', 'end', 'stretch', 'baseline'])}
            <label className="ide-insp-f"><span>Grid columns</span><input className="ide-input" value={v.cols} placeholder="3 or 1fr 2fr" onChange={(e) => set('cols')(e.target.value)} /></label>
            {NUM('Max width', v.maxw, set('maxw'), 'px', 0, 4000)}
            {NUM('Padding, top and bottom', v.padY, set('padY'), 'px')}
            {NUM('Padding, sides', v.padX, set('padX'), 'px')}
          </div>
          <h4 className="ide-insp-h">Type</h4>
          <div className="ide-insp-grid">
            {SEL('Font', v.font, set('font'), FONTS)}
            {NUM('Size', v.size, set('size'), 'px', 6, 400)}
            {SEL('Weight', v.weight, set('weight'), ['', '300', '400', '500', '600', '700', '800', '900'])}
            {NUM('Line height', v.lh, set('lh'), '', 0.8, 3, 0.05)}
            {NUM('Tracking', v.track, set('track'), 'em', -0.1, 0.5, 0.005)}
            {SEL('Align text', v.talign, set('talign'), ['', 'left', 'center', 'right', 'justify'])}
            {SEL('Case', v.ttrans, set('ttrans'), ['', 'none', 'uppercase', 'lowercase', 'capitalize'])}
            {COL('Text color', v.color, set('color'))}
          </div>
          <h4 className="ide-insp-h">Fill and border</h4>
          <div className="ide-insp-grid">
            {COL('Background', v.bg, set('bg'))}
            {NUM('Border width', v.bw, set('bw'), 'px', 0, 40)}
            {SEL('Border style', v.bs, set('bs'), ['solid', 'dashed', 'dotted', 'double'])}
            {COL('Border color', v.bc, set('bc'))}
            {NUM('Corner radius', v.radius, set('radius'), 'px', 0, 999)}
          </div>
          <h4 className="ide-insp-h">Shadow and effects</h4>
          <div className="ide-insp-grid">
            <label className="ide-insp-f ide-insp-check"><input type="checkbox" checked={!!v.shOn} onChange={(e) => set('shOn')(e.target.checked)} /><span>Shadow</span></label>
            {v.shOn ? <>{NUM('Across', v.shX, set('shX'), 'px', -200, 200)}{NUM('Down', v.shY, set('shY'), 'px', -200, 200)}{NUM('Blur', v.shB, set('shB'), 'px', 0, 400)}{NUM('Spread', v.shS, set('shS'), 'px', -100, 100)}{COL('Shadow color', v.shC, set('shC'))}</> : null}
            {NUM('Opacity', v.opacity, set('opacity'), '', 0, 1, 0.05)}
            {NUM('Blur', v.blur, set('blur'), 'px', 0, 60)}
            {NUM('Glass blur behind', v.glass, set('glass'), 'px', 0, 60)}
            {SEL('Blend', v.blend, set('blend'), ['', 'normal', 'multiply', 'screen', 'overlay', 'soft-light', 'difference', 'luminosity'])}
          </div>
          <label className="ide-insp-f ide-insp-wide"><span>More CSS</span><input className="ide-input" value={v.extra} placeholder="transform: rotate(-2deg); cursor: pointer" onChange={(e) => set('extra')(e.target.value)} spellCheck="false" /></label>
          <pre className="ide-style-code" data-testid="ide-inspect-code">{rule || 'Change anything above to write a rule.'}</pre>
          <div className="ide-row">
            <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" disabled={!rule} onClick={write} data-testid="ide-inspect-write">Write to {tgt}</button>
            <button type="button" className="ide-btn ide-btn-sm" disabled={!rule} onClick={reset}>Undo changes</button>
          </div>
        </>
      )}
    </div>
  );
}
