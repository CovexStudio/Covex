import { useEffect, useMemo, useRef, useState } from 'react';
import { useHexField, useStudioCopy } from './ideCanvasColor.js';
import ManualCopy from './ManualCopy.jsx';
import { loadPreviewFont } from './ideAssets.js';
import { fontFaceCss } from './ideStyle.js';
import { usePick } from './ideBus.js';
import { BLOCKS, blockCode } from './ideBlocks.js';
import { MOODS, HARMONIES, TEXTURES, LAYOUTS, STACKS, RATIOS, newArt, artCss, replaceArtBlock, fontsIn, typeScale, fluid, okHex, hexOklch, contrast, apca, LAYOUT_KINDS, layoutCode, MOTION_KINDS, motionCode, EASES, SCENES, sceneShader, sceneJs, SCENE_CSS, SOUNDS, playSound, soundJs, addToHtml, addAfterBodyOpen, addDesignBlock, cssColorsIn, auditCss, hexRgb } from './ideArt.js';

const TOOLS = [
  ['direction', 'Direction', 'A full look from your mood'],
  ['color', 'Color', 'Palettes and ramps in OKLCH'],
  ['type', 'Type', 'Font pairing and fluid sizes'],
  ['layout', 'Layout', 'Grids, stages and rails'],
  ['blocks', 'Blocks', 'Contract terms, transaction summaries and controls'],
  ['motion', 'Motion', 'Timelines, scroll and hover animation'],
  ['scene', 'Scene', 'Live WebGL backgrounds'],
  ['sound', 'Sound', 'Interface sounds, no files'],
  ['check', 'Check', 'Contrast, reading and speed'],
];

const artKey = (cid) => 'covex:studio-art:' + String(cid || 'new').slice(0, 64);

function Slider({ label, value, onChange, min = 0, max = 100, step = 1, suffix = '' }) {
  return (
    <label className="ide-field ide-field-inline">
      <span className="ide-slide-label">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={label} />
      <span className="ide-slide-val ide-mono">{value}{suffix}</span>
    </label>
  );
}

function Seg({ label, items, value, onChange }) {
  return (
    <div className="ide-seg ide-seg-scroll ide-seg-wrap" role="radiogroup" aria-label={label}>
      {items.map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={value === k} className={'ide-seg-btn' + (value === k ? ' is-on' : '')} onClick={() => onChange(k)}>{l}</button>)}
    </div>
  );
}

function Code({ text, setToast }) {
  const { copy, pending, blocked } = useStudioCopy(text);
  const copyCode = async () => { if (await copy()) setToast('Code copied.'); };
  return (
    <>
      <div className="ide-code-box">
        <pre className="ide-style-code">{text}</pre>
        <button type="button" className="ide-chip" onClick={copyCode} aria-busy={pending}>Copy</button>
      </div>
      {blocked && <ManualCopy text={text} label="Generated code" />}
    </>
  );
}

function Badge({ ok, text }) { return <span className={'ide-pill' + (ok ? ' is-ok' : ' is-bad')}>{text}</span>; }

function runScene(cv, opts) {
  const gl = cv.getContext('webgl', { antialias: false, alpha: false });
  if (!gl) return () => {};
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
  const pr = gl.createProgram();
  gl.attachShader(pr, sh(gl.VERTEX_SHADER, 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'));
  gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, sceneShader(opts.kind)));
  gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return () => {};
  gl.useProgram(pr);
  const bf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  const u = (n) => gl.getUniformLocation(pr, n);
  gl.uniform3fv(u('A'), hexRgb(opts.a)); gl.uniform3fv(u('B'), hexRgb(opts.b)); gl.uniform3fv(u('C'), hexRgb(opts.c));
  gl.uniform1f(u('S'), opts.scale); gl.uniform1f(u('G'), opts.grain);
  const w = cv.width = Math.max(1, cv.clientWidth); const h = cv.height = Math.max(1, cv.clientHeight);
  gl.viewport(0, 0, w, h); gl.uniform2f(u('R'), w, h);
  let raf = 0; const t0 = performance.now();
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const frame = (t) => { gl.uniform1f(u('T'), reduce ? 8 : ((t - t0) / 1000) * opts.speed); gl.drawArrays(gl.TRIANGLES, 0, 3); if (!reduce) raf = requestAnimationFrame(frame); };
  raf = requestAnimationFrame(frame);
  return () => cancelAnimationFrame(raf);
}

function Specimen({ art }) {
  const t = art.tokens;
  const st = { '--sp-bg': t.bg, '--sp-surface': t.surface, '--sp-line': t.line, '--sp-text': t.text, '--sp-muted': t.muted, '--sp-accent': t.accent, '--sp-accent2': t.accent2, '--sp-ink': t.ink, '--sp-r': art.radius + 'px', '--sp-display': art.display.stack, '--sp-textf': art.text.stack, '--sp-w': art.weight, '--sp-track': art.tracking, '--sp-tilt': art.tilt + 'deg' };
  return (
    <div className={'ide-spec is-' + art.texture + ' is-' + art.layout} style={st} aria-label="Specimen of this direction">
      <div className="ide-spec-glow" aria-hidden="true" />
      <p className="ide-spec-kicker">{art.moods.join(' and ')}</p>
      <p className="ide-spec-title">The round closes at block 9,420</p>
      <p className="ide-spec-text">Body text in {art.text.name.toLowerCase()} with {art.display.name.toLowerCase()} headings.</p>
      <div className="ide-spec-row">
        <span className="ide-spec-btn">Join now</span>
        <span className="ide-spec-btn is-quiet">Details</span>
      </div>
      <div className="ide-spec-swatches">
        {['bg', 'surface', 'raised', 'line', 'muted', 'text', 'accent', 'accent2'].map((k) => <span key={k} title={k + ' ' + t[k]} style={{ background: t[k] }} />)}
      </div>
    </div>
  );
}

function selectedFaces(fonts, stacks) {
  return fonts.filter(f => stacks.includes(f.stack))
    .map(f => fontFaceCss({ family: f.name, file: f.path })).join('');
}

function Direction({ cid, files, onWrite, setToast, art, setArt, opts, setOpts }) {
  const fonts = useMemo(() => fontsIn(files), [files]);
  useFontFaces(files, fonts);
  const css = useMemo(() => artCss(art, selectedFaces(fonts, [art.display.stack, art.text.stack])), [art, fonts]);
  const toggleMood = (m) => setOpts((o) => { const has = o.moods.includes(m); const next = has ? o.moods.filter((x) => x !== m) : [...o.moods, m].slice(-3); return { ...o, moods: next.length ? next : [m] }; });
  const write = () => {
    const cur = files['style.css']?.text || '';
    if (cur.includes(':root{--art-seed:') && replaceArtBlock(cur, css) !== cur && typeof window !== 'undefined' && !window.confirm('Replace the direction block at the top of style.css? Your own rules below it stay as they are.')) return;
    onWrite('style.css', replaceArtBlock(cur, css)); setToast('Wrote this direction to the top of style.css.');
  };
  return (
    <div className="ide-stack">
      <Specimen art={art} />
      <div className="ide-row"><button type="button" className="ide-btn ide-btn-mint" onClick={write}>Write to style.css</button><button type="button" className="ide-btn" onClick={() => setOpts((o) => ({ ...o, n: o.n + 1 }))}>Shuffle</button></div>
      <p className="ide-fine">Seeded from this covenant, so no two projects start alike. Shuffle for another take on the same mood.</p>
      <h3 className="ide-h3">Mood, up to three</h3>
      <div className="ide-chips">{MOODS.map((m) => <button key={m} type="button" className={'ide-chip' + (opts.moods.includes(m) ? ' is-on' : '')} aria-pressed={opts.moods.includes(m)} onClick={() => toggleMood(m)}>{m}</button>)}</div>
      <Slider label="Energy" value={opts.energy} onChange={(v) => setOpts((o) => ({ ...o, energy: v }))} />
      <Slider label="Density" value={opts.density} onChange={(v) => setOpts((o) => ({ ...o, density: v }))} />
      <Slider label="Corners" value={opts.corners} onChange={(v) => setOpts((o) => ({ ...o, corners: v }))} />
      <Slider label="Contrast" value={opts.contrastBoost} onChange={(v) => setOpts((o) => ({ ...o, contrastBoost: v }))} />
      <h3 className="ide-h3">Color harmony</h3>
      <Seg label="Color harmony" items={[['', 'Any'], ...HARMONIES]} value={opts.harmony} onChange={(v) => setOpts((o) => ({ ...o, harmony: v }))} />
      <h3 className="ide-h3">Surface</h3>
      <Seg label="Surface texture" items={[['', 'Any'], ...TEXTURES]} value={opts.texture} onChange={(v) => setOpts((o) => ({ ...o, texture: v }))} />
      <h3 className="ide-h3">Layout signature</h3>
      <Seg label="Layout signature" items={[['', 'Any'], ...LAYOUTS]} value={opts.layout} onChange={(v) => setOpts((o) => ({ ...o, layout: v }))} />
      <h3 className="ide-h3">Fonts</h3>
      <div className="ide-grid2">
        <label className="ide-field"><span>Headings</span><select className="ide-input" value={art.display.stack} onChange={(e) => { const f = [...fonts, ...STACKS.map(([n, s]) => ({ name: n, stack: s }))].find((x) => x.stack === e.target.value); if (f) setArt({ ...art, display: { name: f.name, stack: f.stack } }); }}>{[...fonts, ...STACKS.map(([n, s]) => ({ name: n, stack: s }))].map((f) => <option key={f.stack} value={f.stack}>{f.name}</option>)}</select></label>
        <label className="ide-field"><span>Text</span><select className="ide-input" value={art.text.stack} onChange={(e) => { const f = [...fonts, ...STACKS.map(([n, s]) => ({ name: n, stack: s }))].find((x) => x.stack === e.target.value); if (f) setArt({ ...art, text: { name: f.name, stack: f.stack } }); }}>{[...fonts, ...STACKS.map(([n, s]) => ({ name: n, stack: s }))].map((f) => <option key={f.stack} value={f.stack}>{f.name}</option>)}</select></label>
      </div>
      {!fonts.length ? <p className="ide-fine">Drop your own TTF, OTF or WOFF files in Assets and they show up here as WOFF2.</p> : null}
      <details className="ide-details"><summary>The CSS it writes</summary><Code text={css} setToast={setToast} /></details>
      <p className="ide-fine">It writes design tokens and base rules only. Your layout and content stay yours. Dark backgrounds, 44px buttons and one clean focus ring are built in.</p>
    </div>
  );
}

function PaletteColor({ label, value, onChange }) {
  const { invalid, input, reset } = useHexField(value, onChange);
  return (
    <div className="ide-field">
      <span>{label}</span>
      <div className="ide-row ide-nowrap-row">
        <input type="color" aria-label={label + ' color'} value={value}
          onChange={(e) => { reset(); onChange(e.target.value); }} />
        <input className="ide-input ide-mono ide-grow" aria-label={label + ' hex'} {...input} />
      </div>
      {invalid ? <small role="alert" className="ide-err">Use a hex color like #49eacb or press Escape to reset.</small> : null}
    </div>
  );
}

function ColorTool({ art, onAppend, setToast }) {
  const [seed, setSeed] = useState(art.tokens.accent);
  const { copyValue, blocked, value } = useStudioCopy(seed);
  const copyColor = async hex => { if (await copyValue(hex)) setToast('Color copied.'); };
  const [bg, setBg] = useState(art.tokens.bg);
  const o = hexOklch(seed);
  const ramp = [0.16, 0.22, 0.3, 0.4, 0.5, 0.6, 0.7, 0.78, 0.86, 0.93, 0.97].map((L, i) => ({ k: (i + 1) * 50 + (i > 8 ? 50 : 0), hex: okHex(L, Math.min(o.C, 0.02 + o.C * Math.sin(Math.PI * L)), o.h) }));
  const harmony = [['Neighbour', 30], ['Neighbour', -30], ['Opposite', 180], ['Triangle', 120], ['Triangle', -120]].map(([n, d]) => ({ n, hex: okHex(Math.max(0.7, o.L), o.C, (o.h + d + 360) % 360) }));
  const css = ':root{' + ramp.map((r) => '--accent-' + r.k + ':' + r.hex).join(';') + ';' + harmony.map((h, i) => '--harmony-' + (i + 1) + ':' + h.hex).join(';') + '}';
  return (
    <div className="ide-stack">
      <div className="ide-palette-inputs">
        <PaletteColor label="Accent" value={seed} onChange={setSeed} />
        <PaletteColor label="Background" value={bg} onChange={setBg} />
      </div>
      <p className="ide-fine ide-mono">oklch({o.L.toFixed(3)} {o.C.toFixed(3)} {o.h.toFixed(1)})</p>
      <h3 className="ide-h3">Ramp</h3>
      <div className="ide-ramp">{ramp.map((r) => <button key={r.k} type="button" className="ide-ramp-step" style={{ background: r.hex, color: contrast(r.hex, '#000000') >= contrast(r.hex, '#ffffff') ? '#000' : '#fff' }} onClick={() => copyColor(r.hex)} aria-label={r.hex + ', copy'}><span>{r.k}</span></button>)}</div>
      <h3 className="ide-h3">Harmony</h3>
      <div className="ide-ramp ide-harm">{harmony.map((h, i) => <button key={i} type="button" className="ide-ramp-step" style={{ background: h.hex, color: contrast(h.hex, '#000000') >= contrast(h.hex, '#ffffff') ? '#000' : '#fff' }} onClick={() => copyColor(h.hex)} aria-label={h.n + ' ' + h.hex + ', copy'}><span>{h.n}</span></button>)}</div>
      {blocked && <ManualCopy text={value} label="Selected color" />}
      <h3 className="ide-h3">Readable on the background</h3>
      <ul className="ide-contrast">
        {ramp.filter((r) => r.k >= 500).map((r) => { const c = contrast(r.hex, bg); const lc = apca(r.hex, bg); return <li key={r.k}><span className="ide-contrast-sample" style={{ background: bg, color: r.hex }}>Aa</span><span className="ide-mono">{r.k}</span><span className="ide-mono">{c.toFixed(2)} to 1</span><span className="ide-mono">Lc {Math.abs(lc)}</span><Badge ok={c >= 4.5} text={c >= 7 ? 'AAA' : c >= 4.5 ? 'AA' : c >= 3 ? 'Large only' : 'Too low'} /></li>; })}
      </ul>
      <div className="ide-row"><button type="button" className="ide-btn ide-btn-mint" onClick={() => onAppend('style.css', css)}>Add to style.css</button></div>
    </div>
  );
}

const FONT_KIND = { 'Neo grotesque': 'neo', 'Geometric sans': 'geo', 'Humanist sans': 'human', 'System UI': 'system', 'Rounded sans': 'round', 'Condensed sans': 'condensed', 'Didone serif': 'didone', 'Old style serif': 'oldstyle', 'Transitional serif': 'transitional', 'Slab serif': 'slab', Monospace: 'mono' };
const SERIF = new Set(['didone', 'oldstyle', 'transitional']);
const PLAIN = new Set(['neo', 'human', 'system']);
const kindOfFont = (f) => FONT_KIND[f.name] || (/mono|code/i.test(f.name) ? 'mono' : /slab/i.test(f.name) ? 'slab' : /serif|garamond|caslon|didot|bodoni|baskerville|times|georgia/i.test(f.name) && !/sans/i.test(f.name) ? 'oldstyle' : /condensed|narrow|compressed/i.test(f.name) ? 'condensed' : /round/i.test(f.name) ? 'round' : 'human');

function pairScore(dk, tk, same) {
  if (same) return [74, 'One family for both. Quiet and consistent; the contrast comes from weight and size.'];
  if (SERIF.has(dk) && PLAIN.has(tk)) return [94, 'Serif headings over a plain sans. Classic contrast, and long text stays easy on small screens.'];
  if (dk === 'condensed' && PLAIN.has(tk)) return [91, 'Condensed headings fit long titles on a phone, a neutral sans keeps the text calm.'];
  if ((dk === 'geo' || dk === 'neo') && (tk === 'oldstyle' || tk === 'transitional')) return [89, 'Editorial: crisp sans headings, a book serif for reading.'];
  if (dk === 'slab' && (tk === 'human' || tk === 'neo')) return [86, 'Slab headings feel built and sturdy, a humanist sans softens the text.'];
  if (dk === 'round' && (tk === 'human' || tk === 'system')) return [84, 'Rounded headings read friendly, the text sans keeps it grown up.'];
  if (dk === 'mono' && PLAIN.has(tk)) return [82, 'Mono headings give a precise, technical voice. Keep them short.'];
  if (dk === 'geo' && tk === 'human') return [80, 'Two sans with different skeletons: geometric shapes up top, warmer strokes below.'];
  if (SERIF.has(dk) && SERIF.has(tk)) return [66, 'Two serifs: formal and literary. Set the text a step larger.'];
  if (tk === 'mono' || tk === 'condensed' || tk === 'didone') return [40, 'This text face tires the eye in long passages. Use it for labels instead.'];
  return [60, 'Works, with little contrast between the two. Lean on size and weight.'];
}

function useFontFaces(files, fonts) {
  useEffect(() => {
    const cleanup = [];
    for (const f of fonts) {
      const bytes = files?.[f.path]?.bytes;
      if (bytes) cleanup.push(loadPreviewFont(f.name, bytes));
    }
    return () => cleanup.forEach(dispose => dispose());
  }, [files, fonts]);
}

function TypeTool({ art, files, onAppend }) {
  const fonts = useMemo(() => fontsIn(files), [files]);
  useFontFaces(files, fonts);
  const all = useMemo(() => [...fonts, ...STACKS.map(([n, s]) => ({ name: n, stack: s }))], [fonts]);
  const byStack = (s) => all.find((f) => f.stack === s) || all[0];
  const [d, setD] = useState(art.display.stack);
  const [t, setT] = useState(art.text.stack);
  const [lab, setLab] = useState(STACKS.find((x) => x[2] === 'mono')[1]);
  const [ratio, setRatio] = useState(String(art.ratio));
  const [base, setBase] = useState(16);
  const [sample, setSample] = useState('Round four opens at 20:00');
  const sc = typeScale(Number(ratio), base);
  const df = byStack(d);
  const ideas = useMemo(() => all.map((f) => { const [score, why] = pairScore(kindOfFont(df), kindOfFont(f), f.stack === df.stack); return { f, score, why }; }).sort((x, y) => y.score - x.score).slice(0, 5), [all, df]);
  const cur = pairScore(kindOfFont(df), kindOfFont(byStack(t)), d === t);
  const dk = kindOfFont(df);
  const track = dk === 'condensed' ? '-0.005em' : SERIF.has(dk) ? '-0.015em' : dk === 'mono' ? '-0.03em' : '-0.02em';
  const css = ':root{--f-display:' + d + ';--f-text:' + t + ';--f-label:' + lab + ';' + sc.map((s) => '--t' + (s.step < 0 ? 'm' + -s.step : s.step) + ':' + fluid(s.min, s.max)).join(';') + '}\nh1,h2,h3{font-family:var(--f-display);letter-spacing:' + track + ';line-height:1.05;text-wrap:balance;font-optical-sizing:auto}\nbody{font-family:var(--f-text);font-size:var(--t0);line-height:1.6}\np{text-wrap:pretty;max-width:68ch}\nh1{font-size:var(--t5)}h2{font-size:var(--t4)}h3{font-size:var(--t3)}small{font-size:var(--tm1)}\n.label,.num{font-family:var(--f-label);font-size:var(--tm1);letter-spacing:0.08em;text-transform:uppercase;font-variant-numeric:tabular-nums}';
  return (
    <div className="ide-stack">
      <div className="ide-type-card" style={{ '--sp-d': d, '--sp-t': t, '--sp-l': lab }}>
        <span className="ide-type-label">Locked 1,250 KAS</span>
        <strong className="ide-type-head" style={{ letterSpacing: track }}>{sample || 'Your heading'}</strong>
        <span className="ide-type-body">Two players, one board, every move checked by Kaspa. The clock runs on chain, so nobody can stall and nobody can rewind.</span>
        <span className="ide-type-meta"><span>{df.name}</span><span>{byStack(t).name}</span><span>{byStack(lab).name}</span></span>
      </div>
      <label className="ide-field"><span>Sample heading</span><input className="ide-input" value={sample} maxLength={60} onChange={(e) => setSample(e.target.value)} /></label>
      <div className="ide-grid2">
        <label className="ide-field"><span>Headings</span><select className="ide-input" value={d} onChange={(e) => setD(e.target.value)}>{all.map((f) => <option key={f.stack} value={f.stack}>{f.name}</option>)}</select></label>
        <label className="ide-field"><span>Text</span><select className="ide-input" value={t} onChange={(e) => setT(e.target.value)}>{all.map((f) => <option key={f.stack} value={f.stack}>{f.name}</option>)}</select></label>
      </div>
      <label className="ide-field"><span>Labels and numbers</span><select className="ide-input" value={lab} onChange={(e) => setLab(e.target.value)}>{all.map((f) => <option key={f.stack} value={f.stack}>{f.name}</option>)}</select></label>
      <p className={'ide-type-verdict' + (cur[0] >= 80 ? ' is-good' : cur[0] < 50 ? ' is-poor' : '')}><strong>{cur[0] >= 80 ? 'Strong pair' : cur[0] < 50 ? 'Weak pair' : 'Fair pair'}</strong><span>{cur[1]}</span></p>
      <h3 className="ide-h3">Pairs for {df.name}</h3>
      <div className="ide-pairs">
        {ideas.map(({ f, score, why }) => (
          <button key={f.stack} type="button" className={'ide-pair' + (t === f.stack ? ' is-on' : '')} aria-pressed={t === f.stack} onClick={() => setT(f.stack)}>
            <span className="ide-pair-head" style={{ fontFamily: d }}>Aa</span>
            <span className="ide-pair-text" style={{ fontFamily: f.stack }}>{f.name}</span>
            <span className="ide-pair-why">{why}</span>
            <span className="ide-pair-score" aria-label={'Fit ' + score + ' of 100'}><span style={{ width: score + '%' }} /></span>
          </button>
        ))}
      </div>
      {fonts.length ? <p className="ide-fine">The stylesheet includes the selected project fonts.</p> : <p className="ide-fine">Upload a WOFF or WOFF2 file in Assets to preview it here.</p>}
      <Seg label="Scale" items={RATIOS} value={ratio} onChange={setRatio} />
      <Slider label="Base" value={base} min={14} max={20} onChange={setBase} suffix="px" />
      <div className="ide-type-spec">
        {sc.slice().reverse().map((s) => <div key={s.step} className="ide-type-row"><span className="ide-mono ide-fine">{s.min}px to {s.max}px</span><span style={{ fontFamily: s.step >= 2 ? d : t, fontSize: Math.min(40, s.min * 1.1) + 'px', lineHeight: 1.1 }}>{s.step >= 2 ? 'Headline' : 'Readable text'}</span></div>)}
      </div>
      <p className="ide-fine">Sizes grow smoothly from a 390 wide phone to a 3840 wide TV, with no breakpoints. Headings balance their lines, text avoids lonely last words, and numbers line up in columns.</p>
      <button type="button" className="ide-btn ide-btn-mint" onClick={() => onAppend('style.css', selectedFaces(fonts, [d, t, lab]) + css)}>Add to style.css</button>
    </div>
  );
}

function Wire({ kind }) {
  const r = (x, y, w, h, k) => <rect key={k} x={x} y={y} width={w} height={h} rx="1.5" />;
  const shapes = {
    stage: [r(2, 2, 36, 22, 'a')],
    bento: [r(2, 2, 18, 14, 'a'), r(22, 2, 16, 6, 'b'), r(22, 10, 16, 6, 'c'), r(2, 18, 10, 6, 'd'), r(14, 18, 24, 6, 'e')],
    editorial: [r(2, 2, 30, 6, 'a'), r(8, 10, 20, 14, 'b'), r(30, 10, 8, 8, 'c')],
    split: [r(2, 2, 17, 22, 'a'), r(21, 2, 17, 22, 'b')],
    rail: [r(2, 2, 8, 22, 'a'), r(12, 2, 26, 10, 'b'), r(12, 14, 26, 10, 'c')],
    grid: [r(2, 2, 11, 10, 'a'), r(15, 2, 11, 10, 'b'), r(28, 2, 10, 10, 'c'), r(2, 14, 11, 10, 'd'), r(15, 14, 11, 10, 'e'), r(28, 14, 10, 10, 'f')],
    marquee: [r(2, 10, 8, 6, 'a'), r(12, 10, 8, 6, 'b'), r(22, 10, 8, 6, 'c'), r(32, 10, 6, 6, 'd')],
    stats: [r(2, 8, 10, 10, 'a'), r(15, 8, 10, 10, 'b'), r(28, 8, 10, 10, 'c')],
  };
  return <svg viewBox="0 0 40 26" className="ide-wire" aria-hidden="true">{shapes[kind]}</svg>;
}

function LayoutTool({ files, activePath, onInsert, onWrite, onAppend, setToast }) {
  const [kind, setKind] = useState('stage');
  const [name, setName] = useState('hero');
  const [count, setCount] = useState(6);
  const code = layoutCode(kind, { name, count });
  const put = () => addDesignBlock({ code, files, activePath, onInsert, onWrite, onAppend });
  return (
    <div className="ide-stack">
      <div className="ide-tiles">
        {LAYOUT_KINDS.map(([k, l, d]) => (
          <button key={k} type="button" className={'ide-tile' + (kind === k ? ' is-on' : '')} aria-pressed={kind === k} onClick={() => { setKind(k); setName(k === 'stage' ? 'hero' : k); }}>
            <Wire kind={k} /><span className="ide-tile-name">{l}</span><span className="ide-tile-text">{d}</span>
          </button>
        ))}
      </div>
      <div className="ide-grid2">
        <label className="ide-field"><span>Class name</span><input className="ide-input ide-mono" value={name} onChange={(e) => setName(e.target.value.replace(/[^a-z0-9-]/gi, '').toLowerCase())} /></label>
        {['bento', 'grid'].includes(kind) ? <label className="ide-field"><span>Items</span><input className="ide-input ide-mono" inputMode="numeric" value={count} onChange={(e) => setCount(Math.max(1, Math.min(24, Number(e.target.value.replace(/\D/g, '')) || 1)))} /></label> : null}
      </div>
      <Code text={code.html} setToast={setToast} />
      <Code text={code.css} setToast={setToast} />
      <div className="ide-row"><button type="button" className="ide-btn ide-btn-mint" onClick={put}>Add markup and CSS</button></div>
      <p className="ide-fine">Built on the tokens from Direction, with container queries and fluid sizes, so it fits a phone and a TV alike.</p>
    </div>
  );
}

const KF_PROPS = [['o', 'Opacity', 0, 1, 0.05, ''], ['y', 'Rise', -80, 80, 1, 'px'], ['x', 'Slide', -80, 80, 1, 'px'], ['s', 'Scale', 0.5, 1.5, 0.01, ''], ['r', 'Turn', -180, 180, 1, 'deg'], ['b', 'Blur', 0, 20, 0.5, 'px']];
const KF0 = [{ at: 0, o: 0, y: 24, x: 0, s: 0.96, r: 0, b: 8 }, { at: 60, o: 1, y: -4, x: 0, s: 1.01, r: 0, b: 0 }, { at: 100, o: 1, y: 0, x: 0, s: 1, r: 0, b: 0 }];
const kfAt = (list, p) => {
  const k = [...list].sort((a, b) => a.at - b.at);
  if (p <= k[0].at) return k[0];
  for (let i = 1; i < k.length; i += 1) if (p <= k[i].at) { const a = k[i - 1]; const b = k[i]; const f = (p - a.at) / Math.max(1, b.at - a.at); return Object.fromEntries(KF_PROPS.map(([n]) => [n, a[n] + (b[n] - a[n]) * f])); }
  return k[k.length - 1];
};
const kfTransform = (v) => 'translate(' + +v.x.toFixed(2) + 'px, ' + +v.y.toFixed(2) + 'px) scale(' + +v.s.toFixed(3) + ') rotate(' + +v.r.toFixed(1) + 'deg)';

function TimelineTool({ onAppend, setToast }) {
  const [kfs, setKfs] = useState(KF0);
  const [sel, setSel] = useState(0);
  const [dur, setDur] = useState(900);
  const [ease, setEase] = useState('out');
  const [delay, setDelay] = useState(0);
  const [loop, setLoop] = useState(false);
  const [trigger, setTrigger] = useState('load');
  const [scrub, setScrub] = useState(100);
  const [name, setName] = useState('enter');
  const box = useRef(null);
  const sorted = [...kfs].sort((a, b) => a.at - b.at);
  const cur = sorted[Math.min(sel, sorted.length - 1)];
  const setCur = (patch) => setKfs((l) => { const s = [...l].sort((a, b) => a.at - b.at); s[Math.min(sel, s.length - 1)] = { ...s[Math.min(sel, s.length - 1)], ...patch }; return s; });
  const v = kfAt(sorted, scrub);
  const play = () => {
    const el = box.current;
    if (!el || !el.animate) return;
    el.animate(sorted.map((k) => ({ offset: k.at / 100, opacity: k.o, transform: kfTransform(k), filter: 'blur(' + k.b + 'px)' })), { duration: dur, delay, easing: EASES[ease], iterations: loop ? 3 : 1, fill: 'both' });
  };
  const add = () => { const at = Math.round((sorted[Math.min(sel, sorted.length - 1)].at + (sorted[Math.min(sel + 1, sorted.length - 1)]?.at ?? 100)) / 2); if (sorted.some((k) => k.at === at)) return; const nk = { at, ...kfAt(sorted, at) }; const next = [...sorted, nk].sort((a, b) => a.at - b.at); setKfs(next); setSel(next.indexOf(nk)); };
  const del = () => { if (sorted.length <= 2) return; const next = sorted.filter((_, i) => i !== sel); setKfs(next); setSel(Math.max(0, sel - 1)); };
  const c = String(name).replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'enter';
  const frames = sorted.map((k) => '  ' + k.at + '%{opacity:' + +k.o.toFixed(2) + ';transform:' + kfTransform(k) + ';filter:blur(' + k.b + 'px)}').join('\n');
  const anim = c + ' ' + dur + 'ms ' + EASES[ease] + (delay ? ' ' + delay + 'ms' : '') + (loop ? ' infinite alternate' : ' both');
  const css = '@keyframes ' + c + '{\n' + frames + '\n}\n' + (trigger === 'load' ? '.' + c + '{animation:' + anim + '}' : trigger === 'hover' ? '.' + c + ':hover,.' + c + ':focus-visible{animation:' + anim + '}' : '.' + c + '{animation:' + c + ' linear both;animation-timeline:view();animation-range:entry 0% cover 40%}\n@supports not (animation-timeline:view()){.' + c + '{animation:' + anim + '}}') + '\n@media (prefers-reduced-motion:reduce){.' + c + '{animation:none}}';
  return (
    <div className="ide-stack">
      <div className="ide-tl-stage"><div ref={box} className="ide-tl-box" style={{ opacity: v.o, transform: kfTransform(v), filter: 'blur(' + v.b + 'px)' }}>Aa</div></div>
      <div className="ide-tl-track" role="group" aria-label="Keyframes">
        <span className="ide-tl-line" aria-hidden="true" />
        <span className="ide-tl-head" aria-hidden="true" style={{ left: scrub + '%' }} />
        {sorted.map((k, i) => <button key={k.at + ':' + i} type="button" className={'ide-tl-key' + (i === sel ? ' is-on' : '')} style={{ left: k.at + '%' }} aria-pressed={i === sel} aria-label={'Keyframe at ' + k.at + ' percent'} onClick={() => { setSel(i); setScrub(k.at); }} />)}
      </div>
      <Slider label="Scrub" value={scrub} min={0} max={100} onChange={setScrub} suffix="%" />
      <div className="ide-row"><button type="button" className="ide-btn ide-btn-sm" onClick={play}>Play</button><button type="button" className="ide-btn ide-btn-sm" onClick={add}>Add a keyframe</button><button type="button" className="ide-btn ide-btn-sm" disabled={sorted.length <= 2} onClick={del}>Remove this one</button></div>
      <h3 className="ide-h3">Keyframe at {cur.at}%</h3>
      {sel > 0 && sel < sorted.length - 1 ? <Slider label="Place" value={cur.at} min={sorted[sel - 1].at + 1} max={sorted[sel + 1].at - 1} onChange={(x) => { setCur({ at: x }); setScrub(x); }} suffix="%" /> : null}
      {KF_PROPS.map(([k, l, mn, mx, stp, u]) => <Slider key={k} label={l} value={cur[k]} min={mn} max={mx} step={stp} onChange={(x) => setCur({ [k]: x })} suffix={u} />)}
      <Seg label="Easing" items={[['out', 'Smooth out'], ['inout', 'In and out'], ['spring', 'Spring'], ['snap', 'Snap']]} value={ease} onChange={setEase} />
      <Slider label="Time" value={dur} min={150} max={3000} step={50} onChange={setDur} suffix="ms" />
      <Slider label="Wait" value={delay} min={0} max={1500} step={50} onChange={setDelay} suffix="ms" />
      <Seg label="Starts" items={[['load', 'On load'], ['scroll', 'On scroll'], ['hover', 'On hover']]} value={trigger} onChange={setTrigger} />
      <label className="ide-toggle"><input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} /><span>Loop back and forth</span></label>
      <label className="ide-field"><span>Class name</span><input className="ide-input ide-mono" value={name} onChange={(e) => setName(e.target.value.replace(/[^a-z0-9-]/gi, '').toLowerCase())} /></label>
      <Code text={css} setToast={setToast} />
      <button type="button" className="ide-btn ide-btn-mint" onClick={() => onAppend('style.css', css)}>Add to style.css</button>
      <p className="ide-fine">Put class="{c}" on any element. On scroll uses scroll timelines where the browser has them and plays once elsewhere. Visitors who ask for less motion see it still.</p>
    </div>
  );
}

function BlocksTool({ files, activePath, onInsert, onWrite, onAppend, setToast, art }) {
  const [kind, setKind] = useState('terms');
  const [name, setName] = useState('terms');
  const [size, setSize] = useState(8);
  const code = blockCode(kind, name, { size });
  const view = useRef(null);
  useEffect(() => {
    const host = view.current;
    if (!host) return;
    const root = host.shadowRoot || host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>:host{display:block}' + artCss(art).replace(/:root/g, ':host').replace(/\bhtml\b/g, '.v').replace(/body\s*\{/g, '.v{') + '.v{margin:0;padding:20px;min-height:100%;background:var(--c-bg,#05090d);color:var(--c-text,#e9f1f6);font-family:var(--f-text,system-ui);box-sizing:border-box}.v *{box-sizing:border-box}.v dialog{position:relative;inset:auto;margin:0}' + code.css + '</style><div class="v">' + code.html + '</div>';
  }, [code.css, code.html, art]);
  const put = () => {
    if (addDesignBlock({ code, files, activePath, onInsert, onWrite, onAppend })) {
      setToast('Added the ' + name + ' block.');
    }
  };
  return (
    <div className="ide-stack">
      <div ref={view} className="ide-block-view" aria-label="Block preview" />
      <div className="ide-tiles is-list">
        {BLOCKS.map(([k, l, dsc]) => <button key={k} type="button" className={'ide-tile' + (kind === k ? ' is-on' : '')} aria-pressed={kind === k} onClick={() => { setKind(k); setName(k); }}><span className="ide-tile-name">{l}</span><span className="ide-tile-text">{dsc}</span></button>)}
      </div>
      <div className="ide-grid2">
        <label className="ide-field"><span>Class name</span><input className="ide-input ide-mono" value={name} onChange={(e) => setName(e.target.value.replace(/[^a-z0-9-]/gi, '').toLowerCase())} /></label>
        {kind === 'board' ? <label className="ide-field"><span>Squares per side</span><input className="ide-input ide-mono" inputMode="numeric" value={size} onChange={(e) => setSize(Math.max(3, Math.min(10, Number(e.target.value.replace(/\D/g, '')) || 3)))} /></label> : null}
      </div>
      <Code text={code.html} setToast={setToast} />
      <Code text={code.css} setToast={setToast} />
      <button type="button" className="ide-btn ide-btn-mint" onClick={put}>Add markup and CSS</button>
      <p className="ide-fine">These are HTML and CSS components. Connect real values and action handlers in your page code before deployment.</p>
    </div>
  );
}

function MotionTool({ onAppend, setToast }) {
  const [mode, setMode] = useState('timeline');
  if (mode === 'timeline') return (<div className="ide-stack"><Seg label="Motion" items={[['timeline', 'Timeline'], ['presets', 'Effects']]} value={mode} onChange={setMode} /><TimelineTool onAppend={onAppend} setToast={setToast} /></div>);
  return (<div className="ide-stack"><Seg label="Motion" items={[['timeline', 'Timeline'], ['presets', 'Effects']]} value={mode} onChange={setMode} /><MotionPresets onAppend={onAppend} setToast={setToast} /></div>);
}

function MotionPresets({ onAppend, setToast }) {
  const [kind, setKind] = useState('reveal');
  const [dur, setDur] = useState(700);
  const [ease, setEase] = useState('out');
  const [dist, setDist] = useState(24);
  const [play, setPlay] = useState(0);
  const code = motionCode(kind, { name: kind === 'reveal' ? 'reveal' : kind, dur, ease, distance: dist });
  return (
    <div className="ide-stack">
      <div className="ide-tiles is-list">
        {MOTION_KINDS.map(([k, l, d]) => <button key={k} type="button" className={'ide-tile' + (kind === k ? ' is-on' : '')} aria-pressed={kind === k} onClick={() => setKind(k)}><span className="ide-tile-name">{l}</span><span className="ide-tile-text">{d}</span></button>)}
      </div>
      <Seg label="Easing" items={[['out', 'Smooth out'], ['inout', 'In and out'], ['spring', 'Spring'], ['snap', 'Snap']]} value={ease} onChange={setEase} />
      <Slider label="Time" value={dur} min={150} max={1600} step={50} onChange={setDur} suffix="ms" />
      <Slider label="Travel" value={dist} min={0} max={80} onChange={setDist} suffix="px" />
      <div className="ide-motion-demo"><span key={play} className="ide-motion-dot" style={{ animationDuration: dur + 'ms', animationTimingFunction: EASES[ease], '--travel': dist * 3 + 'px' }} /></div>
      <button type="button" className="ide-btn ide-btn-sm" onClick={() => setPlay((p) => p + 1)}>Play the easing</button>
      <p className="ide-fine">{code.use}</p>
      {code.css ? <Code text={code.css} setToast={setToast} /> : null}
      {code.js ? <Code text={code.js} setToast={setToast} /> : null}
      <button type="button" className="ide-btn ide-btn-mint" onClick={() => { if (code.css) onAppend('style.css', code.css); if (code.js) onAppend('app.js', code.js); }}>Add to my files</button>
      <p className="ide-fine">Scroll effects use CSS scroll timelines where the browser has them, and every effect turns off for visitors who ask for less motion.</p>
    </div>
  );
}

function SceneTool({ art, files, onWrite, onAppend, setToast }) {
  const [o, setO] = useState({ kind: 'flow', a: art.tokens.accent, b: art.tokens.accent2, c: art.tokens.bg, speed: 0.6, scale: 2, grain: 0.5 });
  const ref = useRef(null);
  useEffect(() => { if (!ref.current) return undefined; return runScene(ref.current, o); }, [o]);
  const add = () => {
    const next = sceneJs(o);
    const cur = files['assets/scene.js']?.text;
    if (cur != null && cur !== next && typeof window !== 'undefined' && !window.confirm('Replace assets/scene.js with this scene? Changes you made in that file are replaced. Your other files stay as they are.')) return;
    onWrite('assets/scene.js', next);
    let html = files['index.html']?.text || '';
    html = addAfterBodyOpen(html, '<canvas data-scene aria-hidden="true"></canvas>');
    html = addToHtml(html, '<script src="assets/scene.js" defer><\/script>');
    onWrite('index.html', html);
    if (!String(files['style.css']?.text || '').includes('canvas[data-scene]')) onAppend('style.css', SCENE_CSS);
    setToast('Added the scene. It pauses when hidden and holds still for visitors who ask for less motion.');
  };
  return (
    <div className="ide-stack">
      <canvas ref={ref} key={o.kind} className="ide-scene-view" aria-label="Scene preview" />
      <div className="ide-tiles is-list">{SCENES.map(([k, l, d]) => <button key={k} type="button" className={'ide-tile' + (o.kind === k ? ' is-on' : '')} aria-pressed={o.kind === k} onClick={() => setO({ ...o, kind: k })}><span className="ide-tile-name">{l}</span><span className="ide-tile-text">{d}</span></button>)}</div>
      <div className="ide-grid3">
        {[['a', 'Light'], ['b', 'Second'], ['c', 'Ground']].map(([k, l]) => <label key={k} className="ide-field"><span>{l}</span><input type="color" value={o[k]} onChange={(e) => setO({ ...o, [k]: e.target.value })} aria-label={l + ' color'} /></label>)}
      </div>
      <Slider label="Speed" value={o.speed} min={0} max={2} step={0.05} onChange={(v) => setO({ ...o, speed: v })} />
      <Slider label="Scale" value={o.scale} min={0.5} max={6} step={0.1} onChange={(v) => setO({ ...o, scale: v })} />
      <Slider label="Grain" value={o.grain} min={0} max={1} step={0.05} onChange={(v) => setO({ ...o, grain: v })} />
      <button type="button" className="ide-btn ide-btn-mint" onClick={add}>Add this scene</button>
      <p className="ide-fine">One small script, no libraries. It draws at a lower resolution, caps the frame rate to the screen and stops when the page is hidden, so phones stay cool.</p>
    </div>
  );
}

function SoundTool({ files, onWrite, setToast }) {
  const [set, setSet] = useState(() => SOUNDS.map(([k, l, s]) => [k, l, { ...s }]));
  const [pick, setPick] = useState('tap');
  const ctx = useRef(null);
  const play = (s) => { try { if (!ctx.current) ctx.current = new (window.AudioContext || window.webkitAudioContext)(); playSound(ctx.current, s); } catch { setToast('This browser has no audio here.'); } };
  const cur = set.find((x) => x[0] === pick);
  const upd = (patch) => setSet((l) => l.map((x) => (x[0] === pick ? [x[0], x[1], { ...x[2], ...patch }] : x)));
  const add = () => {
    const next = soundJs(set);
    const cur = files['assets/sound.js']?.text;
    if (cur != null && cur !== next && typeof window !== 'undefined' && !window.confirm('Replace assets/sound.js with these sounds? Changes you made in that file are replaced. Your other files stay as they are.')) return;
    onWrite('assets/sound.js', next);
    onWrite('index.html', addToHtml(files['index.html']?.text || '', '<script src="assets/sound.js" defer><\/script>'));
    setToast('Added sounds. Put data-sound="tap" on a button, or call uiSound.play("confirm").');
  };
  return (
    <div className="ide-stack">
      <div className="ide-tiles is-list">
        {set.map(([k, l, s]) => <button key={k} type="button" className={'ide-tile' + (pick === k ? ' is-on' : '')} aria-pressed={pick === k} onClick={() => { setPick(k); play(s); }}><span className="ide-tile-name">{l}</span><span className="ide-tile-text">{s.wave}, {Math.round(s.freq)} Hz</span></button>)}
      </div>
      {cur ? (<>
        <Seg label="Wave" items={[['sine', 'Sine'], ['triangle', 'Triangle'], ['square', 'Square'], ['sawtooth', 'Saw']]} value={cur[2].wave} onChange={(v) => upd({ wave: v })} />
        <Slider label="Pitch" value={cur[2].freq} min={60} max={2400} step={10} onChange={(v) => upd({ freq: v })} suffix=" Hz" />
        <Slider label="Glide to" value={cur[2].to} min={40} max={2400} step={10} onChange={(v) => upd({ to: v })} suffix=" Hz" />
        <Slider label="Length" value={cur[2].decay} min={0.02} max={1.2} step={0.01} onChange={(v) => upd({ decay: v })} suffix=" s" />
        <Slider label="Air" value={cur[2].noise} min={0} max={1} step={0.05} onChange={(v) => upd({ noise: v })} />
        <Slider label="Volume" value={cur[2].gain} min={0.02} max={0.5} step={0.01} onChange={(v) => upd({ gain: v })} />
        <button type="button" className="ide-btn" onClick={() => play(cur[2])}>Play</button>
      </>) : null}
      <button type="button" className="ide-btn ide-btn-mint" onClick={add}>Add sounds to my page</button>
      <p className="ide-fine">Made with the Web Audio API, so there are no sound files to load. Sounds only play after a tap, and visitors can mute them with uiSound.mute(true).</p>
    </div>
  );
}

function CheckTool({ files, art, setToast }) {
  const [fg, setFg] = useState(art.tokens.text);
  const [bg, setBg] = useState(art.tokens.bg);
  const css = Object.entries(files).filter(([p, f]) => /\.css$/i.test(p) && f.text !== undefined).map(([, f]) => f.text).join('\n');
  const issues = auditCss(css);
  const colors = cssColorsIn(css);
  const sizes = Object.entries(files).map(([p, f]) => [p, f.bytes ? f.bytes.length : (f.text || '').length]);
  const total = sizes.reduce((s, [, n]) => s + n, 0);
  const heavy = sizes.filter(([p, n]) => n > 400 * 1024 && !/\.(mp4|webm)$/i.test(p));
  const c = contrast(fg, bg); const lc = apca(fg, bg);
  const html = files['index.html']?.text || '';
  const notes = [];
  if (!/<meta[^>]+name=["']viewport/i.test(html)) notes.push('index.html has no viewport tag, so phones show it zoomed out.');
  if (/<img(?![^>]*\balt=)/i.test(html)) notes.push('An image has no alt text.');
  if (!/<html[^>]+lang=/i.test(html)) notes.push('The html tag has no lang, so screen readers guess the language.');
  return (
    <div className="ide-stack">
      <h3 className="ide-h3">Contrast</h3>
      <div className="ide-grid2">
        <label className="ide-field"><span>Text</span><input type="color" value={fg} onChange={(e) => setFg(e.target.value)} aria-label="Text color" /></label>
        <label className="ide-field"><span>Background</span><input type="color" value={bg} onChange={(e) => setBg(e.target.value)} aria-label="Background color" /></label>
      </div>
      <div className="ide-contrast-big" style={{ background: bg, color: fg }}><strong>Read me</strong><span>small print at 14px</span></div>
      <div className="ide-row"><span className="ide-mono">{c.toFixed(2)} to 1</span><span className="ide-mono">Lc {Math.abs(lc)}</span><Badge ok={c >= 4.5} text={c >= 7 ? 'AAA' : c >= 4.5 ? 'AA' : c >= 3 ? 'Large only' : 'Too low'} /><Badge ok={Math.abs(lc) >= 60} text={Math.abs(lc) >= 75 ? 'Body text' : Math.abs(lc) >= 60 ? 'Text' : Math.abs(lc) >= 45 ? 'Headings' : 'Decor only'} /></div>
      {colors.length ? (<><h3 className="ide-h3">Colors in your CSS</h3><div className="ide-ramp">{colors.map((x) => <button key={x} type="button" className="ide-ramp-step" style={{ background: x, color: /^#[0-9a-f]{6}$/i.test(x) && contrast(x, '#ffffff') > contrast(x, '#000000') ? '#fff' : '#000' }} aria-label={'Use ' + x + ' as text'} onClick={() => setFg(x)} onContextMenu={(e) => { e.preventDefault(); setBg(x); }}><span style={{ color: contrast(x, '#000000') > 7 ? '#000' : '#fff' }}>{x}</span></button>)}</div><p className="ide-fine">Tap a color to test it as text.</p></>) : null}
      <h3 className="ide-h3">Reading and access</h3>
      {issues.length || notes.length ? <ul className="ide-issues">{[...issues, ...notes.map((t) => ({ level: 'warn', text: t }))].map((x, i) => <li key={i} className={'is-' + x.level}>{x.text}</li>)}</ul> : <p className="ide-ok">No contrast, size or focus problems found in your CSS.</p>}
      <h3 className="ide-h3">Speed</h3>
      <p className="ide-fine">{Object.keys(files).length} files, {(total / 1024).toFixed(0)} KB in all.</p>
      {heavy.length ? <ul className="ide-issues">{heavy.map(([p, n]) => <li key={p} className="is-warn">{p} is {(n / 1024).toFixed(0)} KB. Phones load it slowly.</li>)}</ul> : <p className="ide-ok">No heavy files.</p>}
      <button type="button" className="ide-btn ide-btn-sm" onClick={() => setToast('Open Checks in the bottom panel for the full list.')}>More checks</button>
    </div>
  );
}

export default function IdeDesign({ files, cid, activePath, onInsert, onWrite, setToast }) {
  const [tool, setTool] = useState('direction');
  usePick('design', setTool);
  const [opts, setOpts] = useState(() => { try { const v = JSON.parse(localStorage.getItem(artKey(cid)) || 'null'); if (v?.moods) return v; } catch { /* fresh */ } return { moods: ['calm'], energy: 55, density: 45, corners: 40, contrastBoost: 50, harmony: '', texture: '', layout: '', n: 0 }; });
  const [fontPick, setFontPick] = useState(null);
  useEffect(() => { try { localStorage.setItem(artKey(cid), JSON.stringify(opts)); } catch { /* storage off */ } }, [opts, cid]);
  const seed = String(cid || 'new') + ':' + opts.n;
  const generated = useMemo(() => newArt({ ...opts, seed }), [opts, seed]);
  // Keep the creator's explicit choices through spacing and color edits.
  // Shuffle, a project switch or removing a font restores the generated face.
  const picked = fontPick?.seed === seed ? fontPick : null;
  const available = face => face && (STACKS.some(([, stack]) => stack === face.stack) || fontsIn(files).some(f => f.stack === face.stack));
  const art = picked ? {
    ...generated,
    display: available(picked.display) ? picked.display : generated.display,
    text: available(picked.text) ? picked.text : generated.text,
  } : generated;
  const setArt = next => setFontPick({
    seed,
    display: next.display !== art.display ? next.display : picked?.display,
    text: next.text !== art.text ? next.text : picked?.text,
  });
  const onAppend = (path, css) => { const cur = files[path]?.text || ''; if (cur.includes(css.trim())) { setToast('That is already in ' + path + '.'); return; } onWrite(path, (cur ? cur.replace(/\s*$/, '') + '\n\n' : '') + css + '\n'); setToast('Added to ' + path + '.'); };
  return (
    <div className="ide-pad ide-stack ide-design">
      <div className="ide-tools-grid" role="tablist" aria-label="Design tools">
        {TOOLS.map(([k, l, d]) => <button key={k} type="button" role="tab" aria-selected={tool === k} className={'ide-tool' + (tool === k ? ' is-on' : '')} onClick={() => setTool(k)} title={d}><span className="ide-tool-name">{l}</span></button>)}
      </div>
      <p className="ide-fine">{TOOLS.find((x) => x[0] === tool)?.[2]}</p>
      {tool === 'direction' ? <Direction cid={cid} files={files} onWrite={onWrite} setToast={setToast} art={art} setArt={setArt} opts={opts} setOpts={setOpts} /> : null}
      {tool === 'color' ? <ColorTool art={art} onAppend={onAppend} setToast={setToast} /> : null}
      {tool === 'type' ? <TypeTool art={art} files={files} onAppend={onAppend} /> : null}
      {tool === 'layout' ? <LayoutTool files={files} activePath={activePath} onInsert={onInsert} onWrite={onWrite} onAppend={onAppend} setToast={setToast} /> : null}
      {tool === 'blocks' ? <BlocksTool files={files} activePath={activePath} onInsert={onInsert} onWrite={onWrite} onAppend={onAppend} setToast={setToast} art={art} /> : null}
      {tool === 'motion' ? <MotionTool onAppend={onAppend} setToast={setToast} /> : null}
      {tool === 'scene' ? <SceneTool art={art} files={files} onWrite={onWrite} onAppend={onAppend} setToast={setToast} /> : null}
      {tool === 'sound' ? <SoundTool files={files} onWrite={onWrite} setToast={setToast} /> : null}
      {tool === 'check' ? <CheckTool files={files} art={art} setToast={setToast} /> : null}
    </div>
  );
}
