// sitePages.js (owner 2026-12-09, multi-page sites). A creator site can have any number of .html
// pages. pages.json in the site (optional) gives their order and titles for the site's own nav:
// [{ "path": "index.html", "title": "Home" }, { "path": "rules.html", "title": "Rules" }].
// Without it every .html file is a page, home first. Deep links use ?page=<path without .html>.
// Knows no event and no kind; it only reads file names and titles.
import { PAGE_PATH } from './bridge.js';

export const PAGES_FILE = 'pages.json';
export const HOME = 'index.html';

/** True for a page path such as about.html or docs/intro.html. */
export const isPagePath = (p) => PAGE_PATH.test(String(p || ''));

/** ?page=rules -> rules.html. Returns '' for the home page or a value that is not a page. */
export function pageFromParam(value) {
  const v = String(value || '').trim().replace(/^\/+/, '');
  if (!v) return '';
  const p = /\.html$/.test(v) ? v : `${v}.html`;
  return isPagePath(p) && p !== HOME ? p : '';
}

/** rules.html -> rules, for ?page=. The home page has no param. */
export function paramFromPage(path) {
  const p = String(path || '');
  if (!isPagePath(p) || p === HOME) return '';
  return p.replace(/\.html$/, '');
}

/** The <title> of an HTML text, trimmed, or ''. */
export function titleOf(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 80) : '';
}

/** Reads pages.json text into [{ path, title }], keeping only real page paths. Bad JSON gives []. */
export function readPagesJson(text) {
  let list = null;
  try { list = JSON.parse(String(text || '')); } catch { return []; }
  if (list && !Array.isArray(list) && Array.isArray(list.pages)) list = list.pages;
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const it of list.slice(0, 64)) {
    const path = typeof it === 'string' ? it : it && typeof it.path === 'string' ? it.path : '';
    if (!isPagePath(path) || seen.has(path)) continue;
    seen.add(path);
    out.push({ path, title: typeof it?.title === 'string' ? it.title.slice(0, 80) : '' });
  }
  return out;
}

/**
 * The page list of a set of files { path: { text } }: pages.json order first, then any other .html
 * file in name order, home always first. Each page gets its title from pages.json or its <title>.
 */
export function pageList(files) {
  const all = Object.keys(files || {}).filter(isPagePath);
  const declared = readPagesJson(files?.[PAGES_FILE]?.text).filter((p) => all.includes(p.path));
  const order = [...declared.map((p) => p.path), ...all.filter((p) => !declared.some((d) => d.path === p)).sort()];
  const home = order.includes(HOME) ? [HOME, ...order.filter((p) => p !== HOME)] : order;
  return home.map((path) => {
    const d = declared.find((x) => x.path === path);
    return { path, title: d?.title || titleOf(files[path]?.text) || path.replace(/\.html$/, ''), home: path === HOME };
  });
}

/** pages.json text for a page list. */
export function pagesJsonText(list) {
  return `${JSON.stringify(list.map((p) => ({ path: p.path, title: p.title })), null, 2)}\n`;
}

/** A file name for a new page from words: "How it works" -> how-it-works.html. */
export function pageFileName(words) {
  const base = String(words || '').trim().toLowerCase().replace(/\.html$/, '').replace(/[^a-z0-9/_-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  const p = `${base}.html`;
  return isPagePath(p) ? p : '';
}

/**
 * A new page that shares the head of the home page (styles, fonts, the Covex kit and scripts) with
 * an empty main, so every page looks like the same site. Only the title and main change.
 */
export function newPageHtml(homeHtml, title) {
  const t = String(title || 'Page').replace(/[<>&"]/g, '').slice(0, 80);
  const home = String(homeHtml || '');
  const head = /<head[^>]*>[\s\S]*?<\/head>/i.exec(home);
  const scripts = [...home.matchAll(/<script\b[^>]*\bsrc\s*=\s*["'][^"']+["'][^>]*>\s*<\/script>/gi)].map((m) => m[0]);
  const headText = head ? head[0].replace(/<title[^>]*>[\s\S]*?<\/title>/i, `<title>${t}</title>`) : `<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${t}</title>\n</head>`;
  const kit = scripts.length ? scripts.join('\n') : '<script src="/site-sdk/v1.js"></script>';
  return `<!doctype html>\n<html lang="en">\n${headText}\n<body>\n<main id="app">\n<h1>${t}</h1>\n</main>\n${kit}\n</body>\n</html>\n`;
}

/**
 * True when an event link asks for a page (?page=) that the event's live site does not have
 * (owner 2026-12-09: such a link shows only the branded Covex "Page not found" page).
 * The site's pages are the files of its signed deploy record, which is the live UI when the two
 * digests agree. When the file list is missing or the digests differ, the answer is false, so a
 * real page is never hidden by mistake.
 */
export function isUnknownSitePage(project, page) {
  if (!page) return false;
  const recUi = project?.record?.ui;
  const files = recUi?.files;
  if (!files || typeof files !== 'object' || Array.isArray(files)) return false;
  const names = Object.keys(files);
  if (!names.some((n) => n.endsWith('.html'))) return false;
  const liveDigest = project?.ui?.digest;
  if (recUi.digest && liveDigest && recUi.digest !== liveDigest) return false;
  return !Object.prototype.hasOwnProperty.call(files, page);
}
