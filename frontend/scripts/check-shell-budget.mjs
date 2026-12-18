// Check the production entry, including every initial module and style sheet.
// Run with node scripts/check-shell-budget.mjs dist [--measure] after npm run build.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = realpathSync(process.argv[2] || 'dist');
const html = readFileSync(resolve(root, 'index.html'), 'utf8');
const links = new Set([...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="(\/assets\/[^"?#]+\.(?:js|css|wasm))"/g)].map(m => m[1]));
assert([...links].some(url => /^\/assets\/index-.*\.js$/.test(url)), 'Missing application entry');
assert([...links].some(url => url.endsWith('.css')), 'Missing site styles');
let bytes = 0, gzip = 0;
for (const url of links) {
  const file = realpathSync(resolve(root, '.' + url));
  assert(file.startsWith(root + sep), 'Asset outside build directory');
  const data = readFileSync(file);
  assert(data.length > 0, 'Empty asset ' + url);
  bytes += data.length;
  gzip += gzipSync(data, { level: 6 }).length;
}
console.log(JSON.stringify({ directFiles: links.size, bytes, gzip }));
if (!process.argv.includes('--measure')) {
  assert(links.size <= 16, 'Check for fragmented startup modules in vite.config.js');
  assert(gzip <= 700 * 1024, 'Check initial imports for code that can load later');
  assert(![...links].some(url => /\/(?:vendor-chess|vendor-kaspa-wasm|Sandbox|LogicStudio|StudioIDE|lucide-react)-|\.wasm$/.test(url)),
    'A route or heavy dependency entered the startup path');
}
