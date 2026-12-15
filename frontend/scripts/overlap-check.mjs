// Layout sweep for event pages (owner t97u, t98u).
// At 320, 390, 768 and 1440: overlapping text boxes, horizontal overflow,
// and clipped text (scrollWidth > clientWidth, or a text box past the viewport).
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.OVERLAP_BASE || 'https://covex.studio';
const OUT = process.env.OVERLAP_OUT || '/workspace/gb3-sites-shots/cleanup/overlap';
const WIDTHS = (process.env.OVERLAP_WIDTHS || '320,390,768,1440').split(',').map(Number);
const ROUTES = (process.env.OVERLAP_ROUTES || [
  '/studio/games/chess',
  '/studio/c/tic_match',
  '/studio/c/connect4',
  '/studio/c/checkers',
  '/studio/c/price_event',
  '/studio/c/pool_event',
  '/studio/c/guess_cent',
  '/studio/c/dead_switch',
  '/',
].join(',')).split(',');

const SELECTOR = 'h1, h2, h3, p, li, button, a, label, dt, dd, summary, [class*="fee"], [class*="lede"], [class*="title"], [class*="crumb"], [class*="chip"], [class*="back"]';

function intersects(a, b) {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return x * y;
}

function isContained(a, b) {
  return a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.w <= b.x + b.w + 1 && a.y + a.h <= b.y + b.h + 1;
}

const hits = [];
const rows = [];

const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
fs.mkdirSync(OUT, { recursive: true });

for (const width of WIDTHS) {
  const context = await browser.newContext({ viewport: { width, height: 1600 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  for (const route of ROUTES) {
    const url = BASE.replace(/\/$/, '') + route;
    let status = 'ok';
    const local = [];
    const overflow = [];
    const clipped = [];
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(1400);
      const report = await page.evaluate((sel) => {
        const vw = window.innerWidth;
        const pageOverflow = Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth);
        const boxes = [...document.querySelectorAll(sel)].map((el) => {
          const r = el.getBoundingClientRect();
          const st = getComputedStyle(el);
          const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
          const hidden = st.visibility === 'hidden' || st.opacity === '0' || st.display === 'none';
          return {
            text: text.slice(0, 80),
            tag: el.tagName.toLowerCase(),
            x: r.x, y: r.y, w: r.width, h: r.height,
            visible: !hidden && !!(r.width && r.height),
            position: st.position,
            clipW: el.scrollWidth - el.clientWidth,
            clipH: el.scrollHeight - el.clientHeight,
            overflowX: st.overflowX,
            ariaHidden: el.closest('[aria-hidden="true"]') != null,
          };
        }).filter((b) => b.visible && b.text && b.w > 2 && b.h > 2 && b.y < 2200 && !b.ariaHidden);

        const overlaps = [];
        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i], b = boxes[j];
            const contained = (
              (a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.w <= b.x + b.w + 1 && a.y + a.h <= b.y + b.h + 1)
              || (b.x >= a.x - 1 && b.y >= a.y - 1 && b.x + b.w <= a.x + a.w + 1 && b.y + b.h <= a.y + a.h + 1)
            );
            if (contained) continue;
            const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
            const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
            const area = x * y;
            if (area > 4) overlaps.push({ a: a.text, b: b.text, area: Math.round(area), ay: Math.round(a.y), by: Math.round(b.y) });
          }
        }

        const overflowEls = [];
        const clippedEls = [];
        for (const b of boxes) {
          const right = b.x + b.w;
          if (b.x < -2 || right > vw + 2) {
            overflowEls.push({ text: b.text, left: Math.round(b.x), right: Math.round(right), vw });
          }
          // Own-box clipping of text (not an intentional horizontal scroller).
          if (b.clipW > 2 && b.overflowX !== 'auto' && b.overflowX !== 'scroll') {
            clippedEls.push({ text: b.text, clipW: b.clipW, overflowX: b.overflowX });
          }
        }
        return { pageOverflow, overlaps, overflowEls, clippedEls };
      }, SELECTOR);

      if (report.pageOverflow > 2) overflow.push({ text: 'document', extra: report.pageOverflow });
      overflow.push(...report.overflowEls);
      clipped.push(...report.clippedEls);
      local.push(...report.overlaps);

      const parts = [];
      if (local.length) parts.push(`OVERLAP ${local.length}`);
      if (overflow.length) parts.push(`OVERFLOW ${overflow.length}`);
      if (clipped.length) parts.push(`CLIP ${clipped.length}`);
      if (parts.length) {
        status = parts.join(', ');
        hits.push({ width, route, overlaps: local, overflow, clipped });
      }
      const shot = path.join(OUT, `${width}${route.replaceAll('/', '_') || '_home'}.png`);
      await page.screenshot({ path: shot, fullPage: false });
    } catch (err) {
      status = `ERROR ${err.message}`;
      hits.push({ width, route, error: err.message });
    }
    rows.push({ width, route, status });
    console.log(`${width} ${route} ${status}`);
  }
  await context.close();
}
await browser.close();
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ base: BASE, rows, hits }, null, 2));
if (hits.length) {
  console.error(`LAYOUT_FAIL ${hits.length} pages`);
  process.exit(2);
}
console.log('LAYOUT_OK');
