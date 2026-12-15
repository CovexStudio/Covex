// Publish gate 2: full page header and footer overlap gate (owner, 2026-12-09).
// Usage: node scripts/check-shell-overlap-gate.mjs <dist-dir | https://base> [--routes=/,/studio] [--widths=320,375,390,430,440,768,1280] [--out=dir]
// Visits the front page, Studio pages, Manage, Docs and every live event page at seven widths in a real browser.
// Fails on: overlapping visible text or controls, sideways scroll, cut-off text, and a pinned header or footer bar
// that covers page content at the top or the bottom of the page. Exit 1 on any hit. Buttons are not judged here
// (target size and contrast stay in check-layout-gate.mjs).
// Serves a dist folder itself (SPA fallback, /api proxied to GATE_API, default https://covex.studio).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').slice(k.length + 3) || d;
const target = process.argv[2];
if (!target) { console.error('usage: check-layout-gate.mjs <dist-dir|https://base>'); process.exit(2); }
const SHELL_ROUTES = ['/', '/build', '/pricing', '/studio', '/studio/publish', '/studio/manage', '/studio/my-covenants', '/studio/games', '/studio/games/chess',
  '/readme', '/about', '/opcodes', '/developers', '/whitepaper', '/kaspa', '/terms', '/privacy', '/risk', '/recover', '/treasury', '/claim'];
const WIDTHS = arg('widths', '320,375,390,430,440,768,1280').split(',').map(Number);
const OUT = arg('out', '');
const API = process.env.GATE_API || 'https://covex.studio';
const MIN_TARGET = 44;
// Every live event page: Studio events from the public list, plus the coin pages that still hold KAS.
async function liveEventRoutes() {
  const out = [];
  try {
    const j = await (await fetch(`${API}/api/platform/projects`)).json();
    for (const p of j.projects || []) if (/^[0-9a-f]{64}$/.test(p.id || '')) out.push(`/studio/c/${p.id}`);
  } catch { /* the list is optional; a failed read is reported below */ }
  try {
    const j = await (await fetch(`${API}/api/explore/events`)).json();
    for (const e of j.events || []) if (e.tx_id) out.push(`/covenant/${e.tx_id}`);
  } catch { /* ignore */ }
  return out;
}
const ROUTES = arg('routes', '') ? arg('routes', '').split(',') : [...SHELL_ROUTES, ...(await liveEventRoutes())];
if (!arg('routes', '') && !ROUTES.some((r) => r.startsWith('/studio/c/'))) { console.log('FAIL no live event pages could be listed'); process.exit(1); }

let chromium;
try { ({ chromium } = await import('playwright')); } catch { ({ chromium } = await import('playwright-core')); }

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.webp': 'image/webp', '.ico': 'image/x-icon' };
let server; let base = target;
if (!/^https?:/.test(target)) {
  const root = path.resolve(target);
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/platform/')) {
      try { const r = await fetch(API + u.pathname + u.search); res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json' }); res.end(Buffer.from(await r.arrayBuffer())); } catch { res.writeHead(502); res.end(); }
      return;
    }
    let f = path.join(root, decodeURIComponent(u.pathname));
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(root, 'index.html');
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
}

const launch = { args: ['--no-sandbox', '--disable-dev-shm-usage'] };
if (process.env.CHROME) launch.executablePath = process.env.CHROME;
const browser = await chromium.launch(launch);

const probe = ({ minTarget }) => {
  const vw = document.documentElement.clientWidth;
  const out = { overflow: 0, overlap: [], clip: [], buttons: [], boundary: '' };
  const body = (document.body.innerText || '').slice(0, 6000);
  const m = body.match(/something went wrong|is not defined|unexpected application error|cannot read propert|error boundary/i);
  if (m) out.boundary = m[0];
  out.overflow = Math.max(0, document.documentElement.scrollWidth - vw);
  const vis = (el) => {
    const s = getComputedStyle(el); const r = el.getBoundingClientRect();
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0' || r.width <= 1 || r.height <= 1) return false;
    if (/(^|\s)sr-only(\s|$)/.test(typeof el.className === 'string' ? el.className : '')) return false;
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      if (e.hidden || e.getAttribute('aria-hidden') === 'true' || e.hasAttribute('inert')) return false;
      if (e.tagName === 'DETAILS' && !e.open && el !== e && !(el.tagName === 'SUMMARY' && el.parentElement === e)) return false;
      if (e !== el) {
        const cs = getComputedStyle(e);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.contentVisibility === 'hidden') return false;
        if (/(hidden|clip|auto|scroll)/.test(cs.overflowX + cs.overflowY)) {
          const q = e.getBoundingClientRect();
          const x = Math.min(r.right, q.right) - Math.max(r.left, q.left); const y = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top);
          if (x < Math.min(r.width, 2) || y < Math.min(r.height, 2) || x * y < 0.5 * r.width * r.height) return false;
        }
      }
    }
    return true;
  };
  const label = (el) => (el.innerText || el.getAttribute('aria-label') || el.title || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const sel = (el) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}`;
  const rgba = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return [0, 0, 0, 0]; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] === undefined ? 1 : p[3]]; };
  const over = (a, b) => [a[0] * a[3] + b[0] * (1 - a[3]), a[1] * a[3] + b[1] * (1 - a[3]), a[2] * a[3] + b[2] * (1 - a[3]), 1];
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const backdrop = (el) => { let stack = []; for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) { stack.push(c); if (c[3] >= 1) break; } } let acc = [5, 7, 10, 1]; for (let i = stack.length - 1; i >= 0; i--) acc = over(stack[i], acc); return acc; };

  window.scrollTo(0, 0);
  const pinned = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { const ps = getComputedStyle(e).position; if (ps === 'fixed' || ps === 'sticky') return true; } return false; };
  // 1. text overlap: leaf text boxes whose rectangles cross
  const leaves = [...document.querySelectorAll('h1,h2,h3,h4,p,li,span,a,button,label,dt,dd,summary,td,th,code,input,select,textarea')].filter((el) => vis(el) && ((el.innerText || '').trim() || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) && ![...el.children].some((c) => (c.innerText || '').trim() && vis(c)));
  const shown = (el) => { const r = el.getBoundingClientRect(); let l = r.left, t = r.top, rr = r.right, b = r.bottom; for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) { const o = getComputedStyle(e); if (/(hidden|clip|auto|scroll)/.test(o.overflowX + o.overflowY)) { const q = e.getBoundingClientRect(); l = Math.max(l, q.left); t = Math.max(t, q.top); rr = Math.min(rr, q.right); b = Math.min(b, q.bottom); } } return { left: l, top: t, width: Math.max(0, rr - l), height: Math.max(0, b - t) }; };
  const box1 = (el) => { const r = shown(el); return { el, x: r.left, y: r.top + scrollY, w: r.width, h: r.height }; };
  const boxes = leaves.map(box1);
  boxes.sort((a, b) => a.y - b.y);
  for (let i = 0; i < boxes.length && out.overlap.length < 12; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      if (b.y >= a.y + a.h) break;
      if (pinned(a.el) !== pinned(b.el)) continue;
      const x = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const y = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (x > 3 && y > 3 && x * y > 0.2 * Math.min(a.w * a.h, b.w * b.h) && !a.el.contains(b.el) && !b.el.contains(a.el)) out.overlap.push(`${sel(a.el)} "${label(a.el)}" x ${sel(b.el)} "${label(b.el)}"`);
    }
  }
  // 2. clipped text: a text box that is wider than its own box and hidden, or past the viewport
  for (const el of leaves) {
    const s = getComputedStyle(el); const r = el.getBoundingClientRect();
    const inScroller = (() => { for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) { const o = getComputedStyle(e).overflowX; if (o === 'auto' || o === 'scroll') { const q = e.getBoundingClientRect(); return q.left >= -1 && q.right <= vw + 1; } } return false; })();
    if (inScroller) continue;
    if (r.right > vw + 1 || r.left < -1) { if (out.clip.length < 12) out.clip.push(`${sel(el)} "${label(el)}" off-screen ${Math.round(r.left)}..${Math.round(r.right)}`); continue; }
    if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && /hidden|clip/.test(s.overflowX) && s.textOverflow !== 'ellipsis' && out.clip.length < 12) out.clip.push(`${sel(el)} "${label(el)}" cut by overflow`);
    else if (el.scrollHeight > el.clientHeight + 2 && el.clientHeight > 0 && /hidden|clip/.test(s.overflowY) && !(s.webkitLineClamp && s.webkitLineClamp !== 'none') && out.clip.length < 12) out.clip.push(`${sel(el)} "${label(el)}" cut at the bottom`);
  }
  // 2b. a pinned header or footer bar covering page content, at the top and at the bottom of the page
  const pinnedBars = (when) => {
    const vh = window.innerHeight;
    for (const a of boxes) {
      if (!pinned(a.el)) continue;
      const ar = a.el.getBoundingClientRect();
      const topBar = ar.top < 140; const bottomBar = ar.bottom > vh - 220;
      if (when === 'top' ? !topBar : !bottomBar) continue;
      for (const b of boxes) {
        if (pinned(b.el) || a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const sb = shown(b.el); const br = { left: sb.left, top: sb.top, right: sb.left + sb.width, bottom: sb.top + sb.height, width: sb.width, height: sb.height };
        const x = Math.min(ar.right, br.right) - Math.max(ar.left, br.left); const y = Math.min(ar.bottom, br.bottom) - Math.max(ar.top, br.top);
        if (x > 3 && y > 3 && x * y > 0.2 * Math.min(ar.width * ar.height, br.width * br.height) && out.overlap.length < 12) out.overlap.push(`${when} bar ${sel(a.el)} "${label(a.el)}" covers ${sel(b.el)} "${label(b.el)}"`);
      }
    }
  };
  pinnedBars('top');
  const recompute = () => boxes.splice(0, boxes.length, ...leaves.filter(vis).map(box1));
  window.scrollTo(0, document.documentElement.scrollHeight);
  recompute();
  pinnedBars('bottom');
  window.scrollTo(0, 0);
  // Buttons (target size, contrast) are judged by check-layout-gate.mjs, not here.
  return out;
};

let total = 0; const rows = [];
if (OUT) fs.mkdirSync(OUT, { recursive: true });
for (const w of WIDTHS) {
  const ctx = await browser.newContext({ viewport: { width: w, height: w < 800 ? 844 : 1000 }, colorScheme: 'dark' });
  await ctx.addInitScript(() => { try { localStorage.setItem('covex_terms_ack', '1'); } catch { /* ignore */ } });
  for (const route of ROUTES) {
  for (let attempt = 0; attempt < 2; attempt++) {
      const page = await ctx.newPage(); const errs = [];
      page.on('pageerror', (e) => errs.push(String(e.message).slice(0, 120)));
      let res = { overflow: 0, overlap: [], clip: [], buttons: [], boundary: '' };
      try {
        await page.goto(base + route, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(route === '/' || route.startsWith('/studio/c/') || route.startsWith('/covenant/') ? 5000 : 2500);
        res = await page.evaluate(probe, { minTarget: MIN_TARGET });
        if (OUT) await page.screenshot({ path: path.join(OUT, `${route.replace(/\W+/g, '_') || 'home'}-${w}.png`), fullPage: false });
      } catch (e) { errs.push(`load: ${String(e.message).slice(0, 80)}`); }
      const n = (res.boundary ? 1 : 0) + errs.length + (res.overflow > 1 ? 1 : 0) + res.overlap.length + res.clip.length + res.buttons.length;
      total += n; rows.push({ w, route, boundary: res.boundary, errs, overflow: res.overflow, overlap: res.overlap, clip: res.clip, buttons: res.buttons });
      console.log(`${n ? 'FAIL' : 'ok  '} ${w} ${route} boundary=${res.boundary || '-'} errors=${errs.length} overflow=${res.overflow} overlap=${res.overlap.length} clip=${res.clip.length} buttons=${res.buttons.length}`);
      if (n) for (const x of [...errs, ...res.overlap, ...res.clip, ...res.buttons].slice(0, 8)) console.log(`      ${x}`);
      await page.close();
  // A chunk that fails to download under load is retried once; real overlap, overflow and clip hits are never retried.
  if (!(attempt === 0 && !res.overlap.length && !res.clip.length && !res.overflow && !res.boundary && errs.length && errs.every((e) => /dynamically imported module|^load:/.test(e)))) break;
  rows.pop(); total -= n;
  }
  }
  await ctx.close();
}
await browser.close(); server?.close();
if (OUT) fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(rows, null, 1));
console.log(`shell overlap gate: ${total} hits over ${rows.length} page checks`);
process.exit(total ? 1 : 0);
