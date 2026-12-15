// Publish gate: layout, button and error-boundary checks in a real browser.
// Usage: node scripts/check-layout-gate.mjs <dist-dir | https://base> [--routes=/,/explore] [--widths=390,1440,3840] [--out=dir] [--report]
// Exit 1 on any hit. Serves a dist folder itself (SPA fallback, /api proxied to GATE_API, default https://covex.studio).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').slice(k.length + 3) || d;
const target = process.argv[2];
if (!target) { console.error('usage: check-layout-gate.mjs <dist-dir|https://base>'); process.exit(2); }
const ROUTES = arg('routes', '/,/explore,/build,/pricing,/developers,/opcodes,/readme').split(',');
const WIDTHS = arg('widths', '390,1440,3840').split(',').map(Number);
const OUT = arg('out', '');
const API = process.env.GATE_API || 'https://covex.studio';
const MIN_TARGET = 44;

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
  const leaves = [...document.querySelectorAll('h1,h2,h3,h4,p,li,span,a,button,label,dt,dd,summary,td,th,code')].filter((el) => vis(el) && (el.innerText || '').trim() && ![...el.children].some((c) => (c.innerText || '').trim() && vis(c)));
  const boxes = leaves.map((el) => { const r = el.getBoundingClientRect(); return { el, x: r.left, y: r.top + scrollY, w: r.width, h: r.height }; });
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
  }
  // 3. buttons
  const btns = [...document.querySelectorAll('button, [role="button"], a[class*="btn"], a[class*="Btn"], input[type="submit"], input[type="button"]')].filter(vis);
  for (const el of btns) {
    const r = el.getBoundingClientRect(); const s = getComputedStyle(el); const hits = [];
    if (r.bottom > 0 && r.right > 0 && r.left < vw) {
      const inlineInSentence = /^inline/.test(s.display) && (el.parentElement?.innerText || '').replace(el.innerText || '', '').trim().length > 8;
      if (!inlineInSentence && (r.height < minTarget - 0.5 || r.width < minTarget - 0.5)) hits.push(`target ${Math.round(r.width)}x${Math.round(r.height)}`);
      const parent = backdrop(el.parentElement || document.body);
      const own = rgba(s.backgroundColor); const fill = over(own, parent);
      const fg = over(rgba(s.color), fill);
      const disabled = el.disabled || el.getAttribute('aria-disabled') === 'true';
      if (!disabled && label(el) && ratio(fg, fill) < 4.5) hits.push(`text contrast ${ratio(fg, fill).toFixed(1)}`);
      const bw = parseFloat(s.borderTopWidth) || 0; const bc = over(rgba(s.borderTopColor), parent);
      const edge = own[3] > 0.6 ? ratio(fill, parent) : (bw >= 1 ? ratio(bc, parent) : 1);
      if (!disabled && label(el) && edge < (own[3] > 0.6 ? 1.25 : 3) && own[3] <= 0.6 && !/none|rgba\(0, 0, 0, 0\)/.test(s.boxShadow === 'none' ? 'none' : '') ) {
        if (!(s.boxShadow !== 'none' && /inset/.test(s.boxShadow))) hits.push(`edge ${edge.toFixed(1)} on ${own[3] > 0.6 ? 'fill' : 'border'}`);
      }
      if (own[3] > 0.6 && edge < 1.25 && bw < 1 && s.boxShadow === 'none') hits.push(`fill ${edge.toFixed(2)} vs surface (grey on grey)`);
      if (el.scrollWidth > el.clientWidth + 2) hits.push('label cut');
    }
    if (hits.length && out.buttons.length < 40) out.buttons.push(`${sel(el)} "${label(el)}" ${hits.join('; ')}`);
  }
  return out;
};

let total = 0; const rows = [];
if (OUT) fs.mkdirSync(OUT, { recursive: true });
for (const w of WIDTHS) {
  const ctx = await browser.newContext({ viewport: { width: w, height: w < 800 ? 844 : 1000 }, colorScheme: 'dark' });
  await ctx.addInitScript(() => { try { localStorage.setItem('covex_terms_ack', '1'); } catch { /* ignore */ } });
  for (const route of ROUTES) {
    const page = await ctx.newPage(); const errs = [];
    page.on('pageerror', (e) => errs.push(String(e.message).slice(0, 120)));
    let res = { overflow: 0, overlap: [], clip: [], buttons: [], boundary: '' };
    try {
      await page.goto(base + route, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(route === '/' || route === '/explore' ? 5000 : 2500);
      res = await page.evaluate(probe, { minTarget: MIN_TARGET });
      if (OUT) await page.screenshot({ path: path.join(OUT, `${route.replace(/\W+/g, '_') || 'home'}-${w}.png`), fullPage: false });
    } catch (e) { errs.push(`load: ${String(e.message).slice(0, 80)}`); }
    const n = (res.boundary ? 1 : 0) + errs.length + (res.overflow > 1 ? 1 : 0) + res.overlap.length + res.clip.length + res.buttons.length;
    total += n; rows.push({ w, route, boundary: res.boundary, errs, overflow: res.overflow, overlap: res.overlap, clip: res.clip, buttons: res.buttons });
    console.log(`${n ? 'FAIL' : 'ok  '} ${w} ${route} boundary=${res.boundary || '-'} errors=${errs.length} overflow=${res.overflow} overlap=${res.overlap.length} clip=${res.clip.length} buttons=${res.buttons.length}`);
    if (n) for (const x of [...errs, ...res.overlap, ...res.clip, ...res.buttons].slice(0, 8)) console.log(`      ${x}`);
    await page.close();
  }
  await ctx.close();
}
await browser.close(); server?.close();
if (OUT) fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(rows, null, 1));
console.log(`layout gate: ${total} hits over ${rows.length} page checks`);
process.exit(total ? 1 : 0);
