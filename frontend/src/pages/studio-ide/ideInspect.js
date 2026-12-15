export const BREAKS = [
  ['all', 'Every screen', ''],
  ['phone', 'Phones, up to 720', '(max-width: 720px)'],
  ['tablet', 'Tablets, up to 1100', '(max-width: 1100px)'],
  ['wide', 'Wide, from 1600', '(min-width: 1600px)'],
  ['tv', 'TV, from 2560', '(min-width: 2560px)'],
];

export const PICK_CODE = "new Promise((done) => {" +
  "const box = document.createElement('div');" +
  "box.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #49eacb;background:rgba(73,234,203,.12);border-radius:3px;transition:all .06s';" +
  "document.documentElement.appendChild(box);" +
  "const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s);" +
  "const part = (e) => { if (e.id) return '#' + esc(e.id); let s = e.tagName.toLowerCase(); const cl = typeof e.className === 'string' ? e.className.trim().split(/\\s+/).filter((c) => c && !/^cvx-pick/.test(c)).slice(0, 2) : []; if (cl.length) s += '.' + cl.map(esc).join('.'); const p = e.parentElement; if (p && p.querySelectorAll(':scope > ' + s).length > 1) s += ':nth-of-type(' + (Array.from(p.children).filter((x) => x.tagName === e.tagName).indexOf(e) + 1) + ')'; return s; };" +
  "const sel = (e) => { const out = []; let n = e; while (n && n.nodeType === 1 && n !== document.body && n !== document.documentElement && out.length < 4) { out.unshift(part(n)); if (n.id || document.querySelectorAll(out.join(' > ')).length === 1) break; n = n.parentElement; } return out.join(' > ') || 'body'; };" +
  "const keys = ['display','position','flex-direction','flex-wrap','justify-content','align-items','gap','grid-template-columns','width','max-width','min-height','padding-top','padding-right','padding-bottom','padding-left','margin-top','margin-bottom','font-family','font-size','font-weight','line-height','letter-spacing','text-align','text-transform','color','background-color','border-top-width','border-top-style','border-top-color','border-radius','box-shadow','opacity','filter','backdrop-filter','mix-blend-mode'];" +
  "const over = (ev) => { const r = ev.target.getBoundingClientRect(); Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' }); };" +
  "const stop = (v) => { removeEventListener('mousemove', over, true); removeEventListener('click', hit, true); removeEventListener('keydown', key, true); box.remove(); clearTimeout(t); done(v); };" +
  "const hit = (ev) => { ev.preventDefault(); ev.stopPropagation(); const e = ev.target; const s = getComputedStyle(e); const st = {}; keys.forEach((k) => { st[k] = s.getPropertyValue(k); }); stop(JSON.stringify({ sel: sel(e), tag: e.tagName.toLowerCase(), text: (e.textContent || '').trim().slice(0, 60), st })); };" +
  "const key = (ev) => { if (ev.key === 'Escape') stop('null'); };" +
  "const t = setTimeout(() => stop('null'), 18000);" +
  "addEventListener('mousemove', over, true); addEventListener('click', hit, true); addEventListener('keydown', key, true);" +
  "})";

export const liveCode = (css) => "(() => { let s = document.getElementById('cvx-inspect-live'); if (!s) { s = document.createElement('style'); s.id = 'cvx-inspect-live'; document.head.appendChild(s); } s.textContent = " + JSON.stringify(css) + "; return 'ok'; })()";

const px = (v) => (v === '' || v == null ? '' : /^-?\d+(\.\d+)?$/.test(String(v)) ? v + 'px' : String(v));

export function declsOf(v) {
  const d = [];
  const add = (k, x) => { if (x !== '' && x != null) d.push([k, x]); };
  add('display', v.display);
  const eff = v.display || v.dispNow || '';
  if (eff === 'flex' || eff === 'inline-flex') { add('flex-direction', v.dir); add('flex-wrap', v.wrap); add('justify-content', v.justify); add('align-items', v.align); add('gap', px(v.gap)); }
  if (eff === 'grid' || eff === 'inline-grid') { if (v.cols) add('grid-template-columns', /^\d+$/.test(v.cols) ? 'repeat(' + v.cols + ', minmax(0, 1fr))' : v.cols); add('justify-content', v.justify); add('align-items', v.align); add('gap', px(v.gap)); }
  add('max-width', px(v.maxw));
  if (v.pad !== '') add('padding', px(v.padY) + ' ' + px(v.padX));
  add('font-family', v.font);
  add('font-size', px(v.size));
  add('font-weight', v.weight);
  add('line-height', v.lh);
  if (v.track !== '' && v.track != null) add('letter-spacing', v.track + 'em');
  add('text-align', v.talign);
  add('text-transform', v.ttrans);
  add('color', v.color);
  add('background', v.bg);
  if (Number(v.bw) > 0) add('border', px(v.bw) + ' ' + (v.bs || 'solid') + ' ' + (v.bc || 'currentColor'));
  add('border-radius', px(v.radius));
  if (v.shOn) add('box-shadow', px(v.shX) + ' ' + px(v.shY) + ' ' + px(v.shB) + ' ' + px(v.shS) + ' ' + v.shC);
  if (v.opacity !== '' && Number(v.opacity) !== 1) add('opacity', v.opacity);
  if (Number(v.blur) > 0) add('filter', 'blur(' + v.blur + 'px)');
  if (Number(v.glass) > 0) add('backdrop-filter', 'blur(' + v.glass + 'px)');
  add('mix-blend-mode', v.blend);
  if (v.extra) String(v.extra).split(';').map((x) => x.trim()).filter((x) => x.includes(':')).forEach((x) => { const i = x.indexOf(':'); add(x.slice(0, i).trim(), x.slice(i + 1).trim()); });
  return d;
}

export function ruleOf(sel, decls, media) {
  const body = decls.map(([k, x]) => (media ? '    ' : '  ') + k + ': ' + x + ';').join('\n');
  const rule = (media ? '  ' : '') + sel + ' {\n' + body + '\n' + (media ? '  ' : '') + '}';
  return media ? '@media ' + media + ' {\n' + rule + '\n}' : rule;
}

const reEsc = (s) => String(s).replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');

export function upsertRule(css, sel, decls, media) {
  const text = String(css || '');
  const next = ruleOf(sel, decls, media);
  if (media) {
    const re = new RegExp('@media\\s*' + reEsc(media) + '\\s*\\{\\s*' + reEsc(sel) + '\\s*\\{[^{}]*\\}\\s*\\}');
    if (re.test(text)) return text.replace(re, next);
  } else {
    const re = new RegExp('(^|\\n)' + reEsc(sel) + '\\s*\\{[^{}]*\\}');
    const m = text.match(re);
    if (m) return text.slice(0, m.index) + m[1] + next + text.slice(m.index + m[0].length);
  }
  return (text.replace(/\s+$/, '') + (text.trim() ? '\n\n' : '') + next + '\n');
}

const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
export function toHex(c) {
  const m = String(c || '').match(/rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?/);
  if (!m) return /^#[0-9a-f]{6}$/i.test(c) ? c : '';
  if (m[4] !== undefined && Number(m[4]) === 0) return '';
  return '#' + hex2(+m[1]) + hex2(+m[2]) + hex2(+m[3]);
}

const num = (s) => { const n = parseFloat(s); return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : ''; };

export function fromComputed(st) {
  const fs = parseFloat(st['font-size']) || 16;
  const lh = parseFloat(st['line-height']);
  return {
    display: '', dispNow: st.display || '', dir: st['flex-direction'] || 'row', wrap: st['flex-wrap'] || 'nowrap', justify: '', align: '', gap: num(st.gap), cols: '',
    maxw: '', pad: '', padY: num(st['padding-top']), padX: num(st['padding-left']),
    font: '', size: num(st['font-size']), weight: '', lh: Number.isFinite(lh) ? String(Math.round((lh / fs) * 100) / 100) : '',
    track: '', talign: '', ttrans: '', color: toHex(st.color), bg: toHex(st['background-color']),
    bw: num(st['border-top-width']) || '0', bs: st['border-top-style'] && st['border-top-style'] !== 'none' ? st['border-top-style'] : 'solid', bc: toHex(st['border-top-color']) || '#49eacb',
    radius: num(st['border-radius']), shOn: !!(st['box-shadow'] && st['box-shadow'] !== 'none'), shX: '0', shY: '12', shB: '32', shS: '0', shC: 'rgba(0, 0, 0, 0.45)',
    opacity: st.opacity || '1', blur: '0', glass: '0', blend: '', extra: '', now: st,
  };
}

const GROUPS = [['padY', 'padX'], ['bw', 'bs', 'bc'], ['shOn', 'shX', 'shY', 'shB', 'shS', 'shC']];
const LAYOUT = ['dir', 'wrap', 'justify', 'align', 'gap', 'cols'];
export function changed(base, v) {
  const out = { display: '', dispNow: base.dispNow, dir: '', wrap: '', justify: '', align: '', gap: '', cols: '', maxw: '', pad: '', padY: '', padX: '', font: '', size: '', weight: '', lh: '', track: '', talign: '', ttrans: '', color: '', bg: '', bw: '0', bs: '', bc: '', radius: '', shOn: false, opacity: '1', blur: '0', glass: '0', blend: '', extra: v.extra };
  for (const k of Object.keys(out)) if (k !== 'dispNow' && k !== 'extra' && v[k] !== base[k]) out[k] = v[k];
  for (const g of GROUPS) if (g.some((k) => v[k] !== base[k])) g.forEach((k) => { out[k] = v[k]; });
  if (out.padY !== '' || out.padX !== '') { out.pad = 'x'; out.padY = v.padY || '0'; out.padX = v.padX || '0'; }
  if (LAYOUT.some((k) => v[k] !== base[k]) && !out.display) out.dispNow = v.display || base.dispNow;
  return out;
}
