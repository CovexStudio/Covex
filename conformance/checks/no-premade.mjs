#!/usr/bin/env node
// Conformance check: Covex must not ship its own pre-made pages, events,
// markets or rooms. Only user-published covenants appear on the site.
// Claim and Recover stay. Old URLs that only redirect are fine.
// Unmounted component files are fine. Explorer rows that come from a
// user-published covenant are fine.
//
// This check never recommends bringing those pages back.
//
// Run via the suite (wired into conformance/run.mjs) or alone:
//   nice -n 10 node conformance/run.mjs --only no-premade
//   nice -n 10 node conformance/checks/no-premade.mjs

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CHECK_ID = 'site.no_premade';

// Owner list. Studio may later add the same slugs in
// frontend/src/lib/__tests__/noPremadePages.test.js,
// frontend/scripts/check-no-premade.mjs, or frontend/scripts/no-premade-denylist.json;
// those files are read if present and their route slugs are unioned with this list.
// This check does not edit them.
export const PAGE_SLUGS = [
  'predict',
  'pools',
  'markets',
  'vault',
  'sealed',
  'gift',
  'agree',
  'switch',
  'chess',
  'tictactoe',
  'checkers',
  'raffle',
  'zk-market',
];

// Retired addresses in the same family (redirects are still fine).
const RELATED_SLUGS = ['kaspa-chess-event', 'raffle-king'];

const ROOM_SLUGS = [
  'event',
  'events',
  'event-room',
  'eventroom',
  'game',
  'games',
  'game-room',
  'gameroom',
  'market',
  'market-room',
  'marketroom',
  'lock',
  'lock-room',
  'lockroom',
];

const ALLOWED_FIRST = new Set([
  'claim',
  'recover',
  'tool',
  'sandbox',
  'studio',
  'covenant',
  'embed',
  'about',
  'readme',
  'pricing',
  'terms',
  'privacy',
  'risk',
  'whitepaper',
  'atlas',
  'cookbook',
  'kaspa',
  'treasury',
  'developers',
  'address',
  'api',
  'explore',
  'deploy',
  'premium',
  'templates',
  'advanced',
  'composer',
  'fix',
  'zk',
  'zk-studio',
  'paid-builder',
]);

function relTo(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function lineOf(src, index) {
  return src.slice(0, index).split('\n').length;
}

function cleanPath(raw) {
  return String(raw || '').split('?')[0].split('#')[0].trim();
}

function firstSegment(pathname) {
  const parts = cleanPath(pathname).split('/').filter(Boolean);
  return parts.length ? parts[0].toLowerCase() : '';
}

function normalizePath(pathname) {
  let p = cleanPath(pathname);
  if (!p.startsWith('/')) p = `/${p}`;
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p;
}

export function isBannedPath(pathname) {
  const p = normalizePath(pathname);
  const slug = firstSegment(p);
  if (!slug) return false;
  if (slug === 'claim' || slug === 'recover' || slug === 'tool' || slug === 'api') return false;
  if (PAGE_SLUGS.includes(slug) || RELATED_SLUGS.includes(slug)) return true;
  if (ROOM_SLUGS.includes(slug)) return true;
  return false;
}

function slugPattern(slugs) {
  return slugs.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
}

function studioExtraSlugs(frontRoot) {
  const found = new Set();
  const denyFile = path.join(frontRoot, 'scripts/no-premade-denylist.json');
  if (existsSync(denyFile)) {
    try {
      const deny = JSON.parse(readFileSync(denyFile, 'utf8'));
      for (const r of deny.routes || []) {
        const slug = String(r).replace(/^\//, '').split('/')[0].toLowerCase();
        if (slug) found.add(slug);
      }
    } catch { /* ignore an unreadable studio list; the owner list still applies */ }
  }
  const files = [
    path.join(frontRoot, 'src/lib/__tests__/noPremadePages.test.js'),
    path.join(frontRoot, 'scripts/check-no-premade.mjs'),
  ];
  const re = /['"`]\/?(predict|pools|markets|vault|sealed|gift|agree|switch|chess|tictactoe|checkers|raffle|zk-market)(?:\/[A-Za-z0-9._-]*)?['"`]/gi;
  for (const file of files) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(re)) found.add(m[1].toLowerCase());
  }
  return [...found];
}

function readUtf(file) {
  return readFileSync(file, 'utf8');
}

function parseJsxRoutes(src) {
  const routes = [];
  const re = /<Route\b[\s\S]*?\bpath=\{?['"]([^'"]+)['"]\}?[\s\S]*?\belement=\{/g;
  let m;
  while ((m = re.exec(src))) {
    let depth = 1;
    let j = m.index + m[0].length;
    while (j < src.length && depth > 0) {
      const ch = src[j];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      j += 1;
    }
    const elem = src.slice(m.index + m[0].length, j - 1);
    routes.push({ path: m[1], elem: elem.replace(/\s+/g, ' ').trim(), line: lineOf(src, m.index) });
  }
  return routes;
}

function isRedirectElement(elem) {
  return /\bNavigate\b/.test(elem) || /\b[A-Za-z0-9_]*Redirect\b/.test(elem);
}

function linkTargets(src) {
  const out = [];
  const patterns = [
    /(?:\bto|\bhref)\s*=\s*(?:\{\s*)?['"`](\/[^'"`]*)['"`]/g,
    /\bto\s*:\s*['"`](\/[^'"`]*)['"`]/g,
    /\[[\s]*['"][^'"]+['"]\s*,\s*['"](\/[^'"]+)['"]\s*\]/g,
    /\bnavigate\(\s*['"`](\/[^'"`]*)['"`]/g,
  ];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src))) {
      out.push({ path: m[1], index: m.index });
    }
  }
  return out;
}

function sitemapLocs(xml) {
  const out = [];
  const re = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const url = m[1];
    const pathOnly = url.replace(/^https?:\/\/[^/]+/i, '') || '/';
    out.push({ url, path: pathOnly, line: lineOf(xml, m.index) });
  }
  return out;
}

function llmsPagePaths(text) {
  const out = [];
  const urlRe = /https?:\/\/(?:www\.)?covex\.studio(\/[^)\s\]"'<>]*)?/gi;
  const mdRe = /\[[^\]]+\]\((\/[^)]+)\)/g;
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    let m;
    urlRe.lastIndex = 0;
    while ((m = urlRe.exec(line))) {
      out.push({ path: m[1] || '/', line: i + 1, text: line.trim() });
    }
    mdRe.lastIndex = 0;
    while ((m = mdRe.exec(line))) {
      out.push({ path: m[1], line: i + 1, text: line.trim() });
    }
  });
  return out;
}

function extractAssetScripts(text) {
  const found = [];
  const re = /(?:["']|\/)((?:assets\/)[A-Za-z0-9_./@-]+\.js)["']?/g;
  let m;
  while ((m = re.exec(text))) found.push(m[1]);
  const rel = /["'](\.\/[^"']+\.js)["']/g;
  while ((m = rel.exec(text))) found.push(m[1]);
  return found;
}

function walkLiveJs(liveRoot, entryHtml) {
  const files = [];
  const seen = new Set();
  const queue = [];
  for (const spec of extractAssetScripts(entryHtml)) {
    if (spec.startsWith('assets/')) queue.push(path.resolve(liveRoot, spec));
  }
  while (queue.length) {
    const fp = queue.pop();
    let resolved;
    try { resolved = path.resolve(fp); } catch { continue; }
    if (seen.has(resolved)) continue;
    if (!existsSync(resolved) || !statSync(resolved).isFile()) continue;
    seen.add(resolved);
    files.push(resolved);
    let text;
    try { text = readUtf(resolved); } catch { continue; }
    for (const spec of extractAssetScripts(text)) {
      if (spec.startsWith('assets/')) queue.push(path.resolve(liveRoot, spec));
      else if (spec.startsWith('./')) queue.push(path.resolve(path.dirname(resolved), spec));
    }
  }
  return files;
}

function liveTitle(html) {
  const m = html.match(/<title>([^<]*)<\/title>/i);
  return m ? m[1].trim() : '';
}

function liveMainScripts(html) {
  return extractAssetScripts(html).filter((s) => s.startsWith('assets/')).sort().join('\n');
}

function isSpaShell(html, rootHtml) {
  if (html === rootHtml) return true;
  if (liveTitle(html) === liveTitle(rootHtml) && liveMainScripts(html) === liveMainScripts(rootHtml)) return true;
  return false;
}

function leftover(list, file, line, pathName, why) {
  list.push({ file, line, path: pathName, why });
}

function formatHits(hits) {
  return hits.map((h) => `${h.file}:${h.line} ${h.path} (${h.why})`).join('; ');
}

/**
 * @param {{ root: string, liveRoot?: string }} opts
 * root is the Covex project root (/srv/covex/studio).
 */
export function runNoPremade({ root, liveRoot = '/var/www/covex' } = {}) {
  const leftovers = [];
  const notes = [];
  const front = path.join(root, 'frontend');
  const srcRoot = path.join(front, 'src');
  const appFile = path.join(srcRoot, 'App.jsx');
  const metaFile = path.join(srcRoot, 'components', 'RouteMeta.jsx');
  const explorerFile = path.join(srcRoot, 'pages', 'Explorer.jsx');
  const footerFile = path.join(srcRoot, 'components', 'FooterRecoveryCard.jsx');
  const exploreReturnFile = path.join(srcRoot, 'components', 'ExploreReturn.jsx');
  const sitemapFile = path.join(front, 'public', 'sitemap.xml');
  const llmsFile = path.join(front, 'public', 'llms.txt');

  const extra = studioExtraSlugs(front);
  for (const s of extra) {
    if (!PAGE_SLUGS.includes(s)) PAGE_SLUGS.push(s);
  }
  if (extra.length) notes.push(`reused slug names from the studio check files (${extra.join(', ')})`);

  // (a) App.jsx routes and RouteMeta
  if (!existsSync(appFile)) {
    leftover(leftovers, relTo(root, appFile), 1, '', 'App.jsx is missing, so routes cannot be checked');
  } else {
    const app = readUtf(appFile);
    for (const r of parseJsxRoutes(app)) {
      if (!isBannedPath(r.path)) continue;
      if (isRedirectElement(r.elem)) continue;
      leftover(leftovers, relTo(root, appFile), r.line, r.path, 'route mounts a pre-made page');
    }
  }
  if (existsSync(metaFile)) {
    const meta = readUtf(metaFile);
    const re = /p:\s*['"]([^'"]+)['"]/g;
    let m;
    while ((m = re.exec(meta))) {
      if (!isBannedPath(m[1])) continue;
      leftover(leftovers, relTo(root, metaFile), lineOf(meta, m.index), m[1], 'route meta still describes a pre-made page');
    }
  }

  // (b) nav, footer, home, Explorer links or cards
  const linkFiles = [appFile, explorerFile, footerFile, exploreReturnFile].filter((f) => existsSync(f));
  for (const file of linkFiles) {
    const src = readUtf(file);
    for (const hit of linkTargets(src)) {
      if (!isBannedPath(hit.path)) continue;
      leftover(leftovers, relTo(root, file), lineOf(src, hit.index), normalizePath(hit.path), 'link or card points at a pre-made page');
    }
  }

  // (c) sitemap and llms.txt
  if (existsSync(sitemapFile)) {
    const xml = readUtf(sitemapFile);
    for (const loc of sitemapLocs(xml)) {
      if (!isBannedPath(loc.path)) continue;
      leftover(leftovers, relTo(root, sitemapFile), loc.line, loc.path, 'sitemap lists a pre-made page');
    }
  }
  if (existsSync(llmsFile)) {
    const text = readUtf(llmsFile);
    for (const hit of llmsPagePaths(text)) {
      if (!isBannedPath(hit.path)) continue;
      leftover(leftovers, relTo(root, llmsFile), hit.line, normalizePath(hit.path), 'llms.txt lists a pre-made page');
    }
  }

  // (d) live published site, read-only
  let live = liveRoot;
  if (existsSync(liveRoot)) {
    try { live = path.resolve(liveRoot); } catch { live = liveRoot; }
    const liveSitemap = path.join(live, 'sitemap.xml');
    const liveLlms = path.join(live, 'llms.txt');
    const liveIndex = path.join(live, 'index.html');
    if (existsSync(liveSitemap)) {
      const xml = readUtf(liveSitemap);
      for (const loc of sitemapLocs(xml)) {
        if (!isBannedPath(loc.path)) continue;
        leftover(leftovers, `${liveRoot}/sitemap.xml`, loc.line, loc.path, 'published sitemap lists a pre-made page');
      }
    }
    if (existsSync(liveLlms)) {
      const text = readUtf(liveLlms);
      for (const hit of llmsPagePaths(text)) {
        if (!isBannedPath(hit.path)) continue;
        leftover(leftovers, `${liveRoot}/llms.txt`, hit.line, normalizePath(hit.path), 'published llms.txt lists a pre-made page');
      }
    }
    if (existsSync(liveIndex)) {
      const rootHtml = readUtf(liveIndex);
      let entries;
      try { entries = readdirSync(live); } catch { entries = []; }
      for (const name of entries) {
        if (!isBannedPath(`/${name}`)) continue;
        const idx = path.join(live, name, 'index.html');
        if (!existsSync(idx)) continue;
        const html = readUtf(idx);
        if (isSpaShell(html, rootHtml)) continue;
        leftover(leftovers, `${liveRoot}/${name}/index.html`, 1, `/${name}`, 'published HTML is a distinct pre-made page, not the shared shell used by a redirect');
      }

      const slugs = [...PAGE_SLUGS, ...RELATED_SLUGS, ...ROOM_SLUGS];
      const alt = slugPattern(slugs);
      const toRe = new RegExp(
        '(?:to|href)\\s*[:=]\\s*(?:[`\'"](/(?:' + alt + ')(?:/[^`\'"]*)?)[`\'"]|`(/(' + alt + ')/[^`]*)`)',
        'gi',
      );
      const pathRe = new RegExp(
        'path\\s*:\\s*[`\'"](/(?:' + alt + ')(?:/:[A-Za-z0-9_]+|/?[^`\'"]*)?)[`\'"]\\s*,\\s*element\\s*:',
        'gi',
      );
      const jsFiles = walkLiveJs(live, rootHtml);
      notes.push(`live site ${liveRoot} (${jsFiles.length} reachable JS files from index.html)`);
      for (const file of jsFiles) {
        let text;
        try { text = readUtf(file); } catch { continue; }
        const label = `${liveRoot}/${path.relative(live, file).split(path.sep).join('/')}`;
        pathRe.lastIndex = 0;
        let m;
        while ((m = pathRe.exec(text))) {
          const routePath = m[1];
          if (!isBannedPath(routePath)) continue;
          const elem = text.slice(m.index + m[0].length, m.index + m[0].length + 180);
          const redirect = /replace\s*:/.test(elem) || /to\s*:\s*[`'"]\//.test(elem);
          if (redirect) continue;
          leftover(leftovers, label, lineOf(text, m.index), routePath, 'published router still mounts a pre-made page');
        }
        toRe.lastIndex = 0;
        while ((m = toRe.exec(text))) {
          const target = m[1] || m[2];
          if (!isBannedPath(target)) continue;
          const pre = text.slice(Math.max(0, m.index - 280), m.index);
          const ctx = text.slice(Math.max(0, m.index - 90), m.index + m[0].length + 90);
          if (/path\s*:\s*[`'"]\/[^`'"]+[`'"]\s*,\s*element\s*:/.test(pre) && /replace\s*:/.test(ctx)) continue;
          leftover(leftovers, label, lineOf(text, m.index), target.startsWith('/') ? target : `/${target}`, 'published Explorer or navigation still points at a pre-made page');
        }
      }
    } else {
      notes.push(`live index.html not found at ${liveRoot}; HTML and built router not checked`);
    }
  } else {
    notes.push(`live site not present at ${liveRoot}; published HTML and router not checked`);
  }

  const status = leftovers.length ? 'FAIL' : 'PASS';
  let detail;
  if (status === 'PASS') {
    detail = 'No mounted pre-made routes, no nav/footer/home/Explorer links to them, sitemap and llms.txt are clean, and the published site does not ship those pages. Old URLs that only redirect, Claim, Recover, and Explorer rows that go to a user-published covenant are allowed.';
    if (notes.length) detail += ` ${notes.join(' ')}`;
  } else {
    detail = `${leftovers.length} leftover${leftovers.length === 1 ? '' : 's'}: ${formatHits(leftovers)}`;
    if (notes.length) detail += ` ${notes.join(' ')}`;
  }
  return { id: CHECK_ID, status, detail, leftovers, notes };
}

function isMain() {
  const self = fileURLToPath(import.meta.url);
  const argv1 = process.argv[1] ? path.resolve(process.argv[1]) : '';
  return argv1 === self;
}

if (isMain()) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(here, '..', '..');
  const result = runNoPremade({ root, liveRoot: process.env.COVEX_LIVE_ROOT || '/var/www/covex' });
  console.log(JSON.stringify({ status: result.status, leftovers: result.leftovers, detail: result.detail }, null, 2));
  process.exit(result.status === 'FAIL' ? 1 : 0);
}
