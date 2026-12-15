#!/usr/bin/env node
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const stage = process.argv[2];
if (!stage || !existsSync(join(stage, 'index.html'))) {
  console.error('route-meta-shells: pass a staged dir that has index.html');
  process.exit(2);
}
const origin = (process.env.VITE_SITE_ORIGIN || 'https://covex.studio').replace(/\/+$/, '');
const cards = await import(pathToFileURL(join(here, '..', 'src', 'lib', 'shareCards.js')).href);
const root = readFileSync(join(stage, 'index.html'), 'utf8');

const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function setTag(html, attr, key, content) {
  const re = new RegExp('<meta\\s+' + attr + '="' + key.replace(/[.:]/g, '\\$&') + '"\\s+content="[^"]*"\\s*/?>');
  const tag = '<meta ' + attr + '="' + key + '" content="' + esc(content) + '" />';
  if (re.test(html)) return html.replace(re, tag);
  const at = html.includes('<link rel="manifest"') ? '<link rel="manifest"' : '</head>';
  if (!html.includes(at)) throw new Error('route-meta-shells: root shell has no head end');
  return html.replace(at, tag + '\n    ' + at);
}

function shellFor(url, title, desc, card) {
  let html = root.replace(/[ \t]*<link rel="canonical"[^>]*>\n?/g, '');
  const image = origin + card.file;
  html = setTag(html, 'name', 'description', desc);
  html = setTag(html, 'property', 'og:title', title);
  html = setTag(html, 'property', 'og:description', desc);
  html = setTag(html, 'property', 'og:url', url);
  html = setTag(html, 'property', 'og:image', image);
  html = setTag(html, 'property', 'og:image:alt', card.alt);
  html = setTag(html, 'name', 'twitter:title', title);
  html = setTag(html, 'name', 'twitter:description', desc);
  html = setTag(html, 'name', 'twitter:image', image);
  html = setTag(html, 'name', 'twitter:image:alt', card.alt);
  const canonical = '<link rel="canonical" href="' + esc(url) + '" />';
  if (!html.includes('<link rel="manifest"')) throw new Error('route-meta-shells: root shell has no manifest link');
  return html.replace('<link rel="manifest"', canonical + '\n    <link rel="manifest"');
}

const MUST_EXIST = new Set(['/explore', '/build', '/studio', '/opcodes']);
const withRoot = process.argv.includes('--with-root');
const written = [];

for (const r of cards.ROUTES) {
  if (r.p === '/' || r.p.endsWith('/')) continue;
  const dir = join(stage, r.p.slice(1));
  const file = join(dir, 'index.html');
  if (!existsSync(file)) {
    if (!MUST_EXIST.has(r.p)) continue;
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(file, shellFor(origin + r.p, cards.shareTitleOf(r), r.d, cards.cardOf(r.card)));
  written.push(r.p);
}

const ev = cards.EVENT_SHELLS;
const cdir = join(stage, 'c');
if (existsSync(cdir)) {
  const targets = [''];
  for (const name of readdirSync(cdir)) {
    if (statSync(join(cdir, name)).isDirectory()) targets.push('/' + name);
  }
  for (const t of targets) {
    const file = join(cdir + t, 'index.html');
    if (!existsSync(file)) continue;
    writeFileSync(file, shellFor(origin + '/c' + t, ev.title, ev.desc, cards.cardOf(ev.card)));
    written.push('/c' + t);
  }
}
if (withRoot) {
  const home = cards.ROUTES.find((r) => r.p === '/');
  writeFileSync(join(stage, 'index.html'), shellFor(origin, cards.shareTitleOf(home), home.d, cards.cardOf(home.card)).replace('<meta property="og:url" content="' + origin + '"', '<meta property="og:url" content="' + origin + '/"'));
  written.push('/');
}
console.log('route-meta-shells: ' + written.length + ' shells ' + written.join(' '));
