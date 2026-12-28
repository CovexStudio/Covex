#!/usr/bin/env node
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const stage = process.argv[2];
if (!stage || !existsSync(join(stage, 'index.html'))) {
  console.error('route-meta-shells: pass a staged dir that has index.html');
  process.exit(2);
}
const origin = (process.env.VITE_SITE_ORIGIN || 'https://covex.studio').replace(/\/+$/, '');
const parsed = URL.canParse(origin) ? new URL(origin) : null;
if (!parsed || parsed.origin !== origin || !['https:', 'http:'].includes(parsed.protocol)) {
  throw new Error('VITE_SITE_ORIGIN must be a plain origin without credentials, path, query or fragment');
}
const cards = await import(pathToFileURL(join(here, '..', 'src', 'lib', 'shareCards.js')).href);
const root = readFileSync(join(stage, 'index.html'), 'utf8');


// Only preload the current page's public, hashed entry. A staging tree may
// contain older bundles for open tabs. Read the current module's references
// instead of choosing a filename from the directory or a user-supplied path.
const routeEntries = new Map([
  ['/about', 'About'], ['/developers', 'Developers'], ['/roadmap', 'Roadmap'], ['/kaspa', 'WhatIsKaspa'],
  ['/pricing', 'Pricing'], ['/privacy', 'Privacy'], ['/readme', 'Readme'],
  ['/recover', 'Recover'], ['/risk', 'Risk'], ['/terms', 'Terms'],
  ['/treasury', 'Treasury'], ['/whitepaper', 'Whitepaper'],
  ['/build', 'StudioLanding'], ['/studio', 'StudioLanding'],
]);
const entry = root.match(/<script\b[^>]*\bsrc="\/(assets\/index-[\w-]+\.js)"/)?.[1];
const references = new Set();
if (entry && existsSync(join(stage, entry))) {
  const bundle = readFileSync(join(stage, entry), 'utf8');
  for (const match of bundle.matchAll(/(?:\.\/|assets\/)([A-Za-z]+-[\w-]+\.(?:js|css))["'`]/g)) {
    references.add(match[1]);
  }
}
function preloadRoute(html, path) {
  const name = routeEntries.get(path);
  if (!name) return html;
  const hints = [];
  for (const file of references) {
    if (!file.startsWith(name + '-') || !existsSync(join(stage, 'assets', file))) continue;
    const rel = file.endsWith('.js') ? 'rel="modulepreload"' : 'rel="preload" as="style"';
    hints.push('<link data-route-entry ' + rel + ' crossorigin href="/assets/' + file + '" />');
  }
  return hints.length ? html.replace('</head>', hints.join('\n    ') + '\n  </head>') : html;
}

const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function setTag(html, attr, key, content) {
  const re = new RegExp('<meta\\s+' + attr + '="' + key.replace(/[.:]/g, '\\$&') + '"\\s+content="[^"]*"\\s*/?>');
  const tag = '<meta ' + attr + '="' + key + '" content="' + esc(content) + '" />';
  if (re.test(html)) return html.replace(re, tag);
  const at = html.includes('<link rel="manifest"') ? '<link rel="manifest"' : '</head>';
  if (!html.includes(at)) throw new Error('route-meta-shells: root shell has no head end');
  return html.replace(at, tag + '\n    ' + at);
}

function shellFor({ canonical, index, route }) {
  let html = root.replace(/[ \t]*<link rel="canonical"[^>]*>\n?/g, '');
  const title = cards.shareTitleOf(route);
  const desc = route.d;
  const card = cards.cardOf(route.card);
  const url = canonical && origin + (canonical === '/' ? '' : canonical);
  const image = origin + card.file;
  html = html.replace(/<title>[^<]*<\/title>/, '<title>Covex</title>');
  html = setTag(html, 'name', 'robots', index ? 'index, follow' : 'noindex, nofollow');
  html = setTag(html, 'name', 'description', desc);
  html = setTag(html, 'property', 'og:title', title);
  html = setTag(html, 'property', 'og:description', desc);
  html = canonical ? setTag(html, 'property', 'og:url', url)
    : html.replace(/[ \t]*<meta property="og:url"[^>]*>\n?/g, '');
  html = setTag(html, 'property', 'og:image', image);
  html = setTag(html, 'property', 'og:image:alt', card.alt);
  html = setTag(html, 'name', 'twitter:title', title);
  html = setTag(html, 'name', 'twitter:description', desc);
  html = setTag(html, 'name', 'twitter:image', image);
  html = setTag(html, 'name', 'twitter:image:alt', card.alt);
  if (!canonical) return html;
  const canonicalTag = '<link rel="canonical" href="' + esc(url) + '" />';
  if (!html.includes('<link rel="manifest"')) throw new Error('route-meta-shells: root shell has no manifest link');
  return html.replace('<link rel="manifest"', canonicalTag + '\n    <link rel="manifest"');
}

// Generate exact static routes only. Server-managed /c/<id>, nested projects,
// wallet pages and redirect-only shells are owned by their deployment steps.
const withRoot = process.argv.includes('--with-root');
const written = [];
const writtenFiles = new Set([resolve(join(stage, 'index.html'))]);
for (const { p } of cards.ROUTES) {
  if (p === '/' ? !withRoot : p.endsWith('/')) continue;
  let dir = stage;
  for (const segment of p.split('/').filter(Boolean)) {
    if (!/^[a-z0-9-]+$/.test(segment)) throw new Error('Invalid static shell segment');
    dir = join(dir, segment);
    if (!existsSync(dir)) mkdirSync(dir);
    if (!lstatSync(dir).isDirectory()) throw new Error('Expected a real directory for ' + p);
  }
  const file = join(dir, 'index.html');
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Refusing to overwrite a shell link');
  writeFileSync(file, preloadRoute(shellFor(cards.routeMetadata(p)), p));
  written.push(p);
  writtenFiles.add(resolve(file));
}

// Also keep any other pre-existing Covex SPA route shells in the staged release
// (e.g. legacy prerendered route dirs preserved across releases) synced to the
// freshly built Vite entry JS/CSS block, without touching _wallet/, tools/, or
// independent event shells that do not load /assets/index-*.js.
const assetBlockRe = /([ \t]*<script type="module" crossorigin src="\/assets\/index-[\w-]+\.js"><\/script>[\s\S]*?)(?=[ \t]*<\/head>)/;
const rootAssetBlock = root.match(assetBlockRe)?.[1];
const skipTopDirs = new Set(['_wallet', 'assets', 'tools', 'site-sdk', 'og', 'fonts']);
let syncedExtra = 0;
if (rootAssetBlock) {
  const walk = (dir, depth = 0) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.isSymbolicLink()) continue;
      if (depth === 0 && ent.isDirectory() && skipTopDirs.has(ent.name)) continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && ent.name === 'index.html') {
        const abs = resolve(full);
        if (writtenFiles.has(abs)) continue;
        const html = readFileSync(full, 'utf8');
        if (!assetBlockRe.test(html)) continue;
        const updated = html.replace(assetBlockRe, () => rootAssetBlock);
        if (updated !== html) {
          writeFileSync(full, updated);
          syncedExtra += 1;
        }
      }
    }
  };
  walk(stage, 0);
}

console.log('route-meta-shells: ' + written.length + ' fixed shells' + (syncedExtra ? ', ' + syncedExtra + ' synced extra shells' : ''));
