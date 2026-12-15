#!/usr/bin/env node
// Read-only reproducibility gate. No build, write, promotion, or deployment actions.
// Usage: node scripts/check-studio-overlay.mjs [--dist path] [--base-url URL]
import { readFileSync } from 'node:fs';
import { dirname, resolve, relative, sep, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { Script } from 'node:vm';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
let dist = resolve(frontend, 'dist');
let baseUrl;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--help') {
    console.log('Usage: node scripts/check-studio-overlay.mjs [--dist path] [--base-url URL]\n'
      + 'Checks source markers, index-reachable build assets, and required public assets.\n'
      + '--dist is relative to the current directory. Optional --base-url performs GET\n'
      + 'checks for matching served bytes and MIME types. Never builds or deploys.');
    process.exit(0);
  }
  if (args[i] === '--dist' && args[i + 1]) dist = resolve(args[++i]);
  else if (args[i] === '--base-url' && args[i + 1]) {
    baseUrl = new URL(args[++i]);
    if (!/^https?:$/.test(baseUrl.protocol) || baseUrl.username || baseUrl.password
      || baseUrl.search || baseUrl.hash) throw new Error('Use an HTTP(S) base URL without credentials, query, or fragment.');
    if (!baseUrl.pathname.endsWith('/')) baseUrl.pathname += '/';
  } else throw new Error('Unknown argument or missing value. Run with --help.');
}

const failures = [];
const notes = [];
const fail = (message) => failures.push(message);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const read = (path, label) => {
  try { return readFileSync(path); }
  catch { fail(`${label}: missing or unreadable`); return null; }
};
const required = [
  'chess-com-board.png',
  ...['w', 'b'].flatMap((side) => ['P', 'N', 'B', 'R', 'Q', 'K'].map((piece) => `pieces/${side}${piece}.png`)),
  'vendor/chess.browser.js', 'vendor/checkers.browser.js',
  'fomc-bg.jpg', 'ath-bg.jpg', 'custom-ui-bridge.js',
  'creator-frame.html', 'creator-frame.js',
];
const jsMarkers = {
  'vendor/chess.browser.js': /root\.Chess\s*=/,
  'vendor/checkers.browser.js': /root\.Checkers\s*=/,
  'custom-ui-bridge.js': /COVENANT_POOL_READY/,
  'creator-frame.js': /COVEX_CREATOR_RUNNER_READY/,
};
function validateAsset(bytes, name, label) {
  if (!bytes) return;
  if (extname(name) === '.png') {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    if (bytes.length < 33 || !bytes.subarray(0, 8).equals(png)
      || bytes.toString('ascii', 12, 16) !== 'IHDR'
      || !bytes.readUInt32BE(16) || !bytes.readUInt32BE(20)) fail(`${label}: invalid PNG signature/IHDR`);
  } else if (extname(name) === '.jpg') {
    if (bytes.length < 4 || !bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
      || !bytes.subarray(-2).equals(Buffer.from([255, 217]))) fail(`${label}: invalid JPEG signature/end marker`);
  } else if (extname(name) === '.html') {
    const html = bytes.toString('utf8');
    if (!/^\s*<!doctype html>/i.test(html)) fail(`${label}: missing HTML doctype`);
    if (!/creator-frame\.js/.test(html) || !/Content-Security-Policy/.test(html)) {
      fail(`${label}: creator runner or isolated CSP marker absent`);
    }
  } else {
    const code = bytes.toString('utf8');
    if (/^\s*<(?:!doctype|html)\b/i.test(code)) fail(`${label}: HTML fallback instead of JavaScript`);
    try { new Script(code, { filename: name }); }
    catch { fail(`${label}: invalid classic-browser JavaScript syntax`); }
    if (!jsMarkers[name]?.test(code)) fail(`${label}: required browser API marker absent`);
  }
}

const servedFiles = new Map();
for (const name of required) {
  const source = read(resolve(frontend, 'public', name), `public/${name}`);
  const built = read(resolve(dist, name), `dist/${name}`);
  validateAsset(source, name, `public/${name}`);
  validateAsset(built, name, `dist/${name}`);
  if (source && built && !source.equals(built)) fail(`${name}: dist differs from public source`);
  if (built) servedFiles.set(name, built);
}

const explorer = read(resolve(frontend, 'src/pages/Explorer.jsx'), 'Explorer source')?.toString('utf8') || '';
const explorerSort = read(resolve(frontend, 'src/lib/explorerSort.js'), 'Explorer sorting source')?.toString('utf8') || '';
const interactive = read(resolve(frontend, 'src/pages/CovenantInteractive.jsx'), 'CovenantInteractive source')?.toString('utf8') || '';
const check = (text, pattern, message) => { if (!pattern.test(text)) fail(message); };
check(explorer, /function useStudioCatalog\s*\(/, 'Explorer: Studio catalog hook missing');
check(explorer, /const studioCatalog\s*=\s*useStudioCatalog\(covenants\)/, 'Explorer: Studio catalog hook is not consumed');
check(explorer, /grid-cols-1 md:grid-cols-2[^"\n]*"[\s\S]{0,200}items=\{featuredCovenants\}/, 'Explorer: featured two-column layout missing');
check(explorer, /import\s*\{\s*sortExplorerCovenants\s*\}\s*from\s*['"]\.\.\/lib\/explorerSort\.js['"]/, 'Explorer: paid-placement sorter is not imported');
check(explorer, /sortExplorerCovenants\(activeCovenants,\s*sortBy,\s*tvlOf\)/, 'Explorer: filtered rows are not passed through the paid-placement sorter');
check(explorerSort, /\[10,\s*50,\s*100\]\.includes\(rank\)/, 'Explorer sorting: placement ranks are not restricted to 10, 50, and 100');
check(explorerSort, /Number\.isSafeInteger\(expiry\)\s*&&\s*expiry\s*>=\s*nowSeconds\s*\?\s*rank\s*:\s*0/, 'Explorer sorting: expired or invalid placement windows are not rejected');
check(explorerSort, /Number\(rankOf\(b\)\s*===\s*100\)\s*-\s*Number\(rankOf\(a\)\s*===\s*100\)/, 'Explorer sorting: active MAX placement is not kept first');
check(explorerSort, /if\s*\(sortBy\s*!==\s*['"]tvl['"]\)\s*\{[\s\S]{0,140}rankOf\(b\)\s*-\s*rankOf\(a\)[\s\S]{0,140}tvlOf\(b\)\s*-\s*tvlOf\(a\)/, 'Explorer sorting: default ordering is not active placement rank followed by TVL');
check(explorer, /PREVIEW_DESIGN_WIDTH\s*=\s*640\b/, 'Explorer: 640px poster design width missing');
check(explorer, /PREVIEW_DESIGN_HEIGHT\s*=\s*720\b/, 'Explorer: 720px poster design height missing');
check(interactive, /const configId\s*=\s*String\(id\s*\|\|\s*''\)\.split\(':'\)\[0\]/, 'Interactive: bare transaction ID config lookup missing');
check(interactive, /terminal-config\/\$\{encodeURIComponent\(configId\)\}/, 'Interactive: normalized config ID is not used in fetch');
check(interactive, /chosen === 'code' && hasCreatorUI\s*\? 'iframe'/, 'Interactive: Studio Code preference missing');
check(interactive, /hasCustomSurface\s*\? 'w-full'/, 'Interactive: creator surface is not full width');
check(interactive, /const fullBleedCreatorSurface[\s\S]{0,1400}src=\{CREATOR_FRAME_SRC\}[\s\S]{0,500}sandbox="allow-scripts"/, 'Interactive: isolated creator runner integration missing');
check(interactive, /sendCreatorDocument\(frame, creatorHtmlSnapshot\)/, 'Interactive: creator document handoff missing');
const explorerIframes = explorer.match(/<iframe\b[\s\S]*?\/>/g) || [];
const staticPreviews = explorerIframes.filter((tag) => /srcDoc=/.test(tag));
if (!staticPreviews.length) fail('Explorer: static published-site preview iframe missing');
for (const tag of staticPreviews) {
  if (!/sandbox=""/.test(tag)) fail('Explorer: static srcDoc preview must use an empty sandbox');
  if (!/tabIndex=\{-1\}/.test(tag)) fail('Explorer: static srcDoc preview must be unfocusable');
  if (!/pointer-events-none/.test(tag)) fail('Explorer: static srcDoc preview must ignore pointer events');
  if (/allow-scripts|allow-same-origin/.test(tag)) fail('Explorer: static srcDoc preview grants executable or same-origin capability');
}
const executableCreatorFrames = (interactive.match(/<iframe\b[\s\S]*?\/>/g) || [])
  .filter((tag) => /src=\{CREATOR_FRAME_SRC\}/.test(tag));
if (!executableCreatorFrames.length) fail('Interactive: executable creator runner iframe missing');
for (const tag of executableCreatorFrames) {
  if (!/sandbox="allow-scripts"/.test(tag)) fail('Interactive: creator runner lacks the isolated allow-scripts sandbox');
  if (/srcDoc=|allow-same-origin/.test(tag)) fail('Interactive: creator runner bypasses its opaque-origin frame');
}

// Follow only paths referenced from this index and recursively referenced by its
// bundles. Never scan the assets directory: stale chunks must not satisfy checks.
// Tokenize literals/comments so documentation and library strings that happen to
// contain import-looking text cannot create fictitious graph edges. This reads
// emitted Vite/Rolldown JavaScript; it does not execute any checked bundle.
function buildTokens(code) {
  const tokens = [];
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '/' && code[i + 1] === '/') {
      i = code.indexOf('\n', i + 2);
      if (i < 0) break;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end < 0 ? code.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      let value = '';
      i++;
      while (i < code.length && code[i] !== quote) {
        if (code[i] === '\\') {
          // Emitted local asset paths are plain ASCII. Preserve escapes rather
          // than interpreting arbitrary source as code.
          value += code[i++] + (code[i++] || '');
        } else value += code[i++];
      }
      i++;
      tokens.push({ kind: quote === '`' && value.includes('${') ? 'template' : 'string', value });
      continue;
    }
    const prev = tokens.at(-1);
    const canStartRegex = !prev || (prev.kind === 'symbol' && /[=(:,;!&|?{}\[+*%<>~-]/.test(prev.value))
      || (prev.kind === 'word' && /^(?:return|throw|case|delete|void|typeof|yield|await)$/.test(prev.value));
    if (ch === '/' && canStartRegex) {
      let bracket = false;
      i++;
      while (i < code.length) {
        if (code[i] === '\\') { i += 2; continue; }
        if (code[i] === '[') bracket = true;
        else if (code[i] === ']') bracket = false;
        else if (code[i] === '/' && !bracket) { i++; break; }
        i++;
      }
      while (/[a-z]/i.test(code[i] || '') && i < code.length) i++;
      tokens.push({ kind: 'regex', value: '' });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i++;
      while (i < code.length && /[\w$]/.test(code[i])) i++;
      tokens.push({ kind: 'word', value: code.slice(start, i) });
      continue;
    }
    tokens.push({ kind: 'symbol', value: ch });
    i++;
  }
  return tokens;
}
function buildReferences(code) {
  const tokens = buildTokens(code);
  const refs = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.kind !== 'word') continue;
    if (token.value === 'import' && tokens[i - 1]?.value !== '.') {
      if (tokens[i + 1]?.kind === 'string') refs.push(tokens[i + 1].value);
      else if (tokens[i + 1]?.value === '(' && tokens[i + 2]?.kind === 'string') refs.push(tokens[i + 2].value);
      else if (['{', '*'].includes(tokens[i + 1]?.value) || tokens[i + 1]?.kind === 'word') {
        for (let j = i + 1; j < tokens.length && tokens[j].value !== ';'; j++) {
          if (tokens[j].value === 'from' && tokens[j + 1]?.kind === 'string') {
            refs.push(tokens[j + 1].value);
            break;
          }
          if (tokens[j].value === '(') break;
        }
      }
    }
    if (token.value === 'export' && ['{', '*'].includes(tokens[i + 1]?.value)) {
      for (let j = i + 1; j < tokens.length && tokens[j].value !== ';'; j++) {
        if (tokens[j].value === 'from' && tokens[j + 1]?.kind === 'string') {
          refs.push(tokens[j + 1].value);
          break;
        }
      }
    }
    // Vite 8's __vite__mapDeps declaration stores preload dependencies in m.f.
    // Restrict this to the helper declaration, not every quoted .js filename.
    if (token.value === '__vite__mapDeps' && tokens[i + 1]?.value === '=') {
      for (let j = i + 2; j < Math.min(tokens.length, i + 70) && tokens[j].value !== ';'; j++) {
        if (tokens[j].value === '.' && tokens[j + 1]?.value === 'f'
          && tokens[j + 2]?.value === '=' && tokens[j + 3]?.value === '[') {
          for (let k = j + 4; k < tokens.length && tokens[k].value !== ']'; k++) {
            if (tokens[k].kind === 'string') refs.push(tokens[k].value.startsWith('assets/') ? `/${tokens[k].value}` : tokens[k].value);
          }
          break;
        }
      }
    }
  }
  return [...new Set(refs)];
}
const index = read(resolve(dist, 'index.html'), 'dist/index.html');
const graph = new Map();
function localPath(ref, from = 'index.html') {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(ref)) return null;
  const clean = ref.split(/[?#]/)[0];
  const path = clean.startsWith('/') ? resolve(dist, `.${clean}`) : resolve(dist, dirname(from), clean);
  const rel = relative(dist, path);
  if (rel.startsWith(`..${sep}`) || rel === '..' || resolve(path) === dist) {
    fail('Build reference escapes dist');
    return null;
  }
  return rel.split(sep).join('/');
}
const queue = [];
if (index) {
  const html = index.toString('utf8');
  const tags = html.match(/<(?:script|link)\b[^>]*>/gi) || [];
  for (const tag of tags) {
    if (!/^<script\b/i.test(tag) && !/rel=["'](?:stylesheet|modulepreload)["']/i.test(tag)) continue;
    const ref = tag.match(/\b(?:src|href)=["']([^"']+)["']/i)?.[1];
    if (!ref) continue;
    const name = localPath(ref);
    if (name) queue.push(name);
  }
  if (!queue.some((name) => name.endsWith('.js'))) fail('dist/index.html: no local JavaScript entry');
  servedFiles.set('index.html', index);
}
while (queue.length) {
  const name = queue.shift();
  if (graph.has(name)) continue;
  const bytes = read(resolve(dist, name), `dist/${name} referenced by active bundle graph`);
  graph.set(name, bytes);
  if (!bytes) continue;
  servedFiles.set(name, bytes);
  const code = bytes.toString('utf8');
  if (/^\s*<(?:!doctype|html)\b/i.test(code)) fail(`dist/${name}: HTML fallback in build graph`);
  if (!name.endsWith('.js')) continue;
  for (const ref of buildReferences(code)) {
    if (!/\.(?:js|css)(?:[?#]|$)/.test(ref)) continue;
    const next = localPath(ref, name);
    if (next && !graph.has(next)) queue.push(next);
  }
}
const jsGraph = [...graph].filter(([name, bytes]) => name.endsWith('.js') && bytes);
const explorerBundles = jsGraph.filter(([, bytes]) => bytes.includes('Preview of the site published for')
  && bytes.includes('cvx-puck-thumb-clip') && bytes.includes('placement_expires_at'));
const interactiveBundles = jsGraph.filter(([, bytes]) => bytes.includes('covenant-details-panel')
  && bytes.includes('100svh-3.25rem') && bytes.includes('/creator-frame.html'));
if (!explorerBundles.length) fail('Active build graph: Studio catalog Explorer chunk missing');
if (!interactiveBundles.length) fail('Active build graph: full-width Interactive chunk missing');
const builtExplorer = explorerBundles.map(([, bytes]) => bytes.toString('utf8')).join('\n');
const builtInteractive = interactiveBundles.map(([, bytes]) => bytes.toString('utf8')).join('\n');
if (explorerBundles.length) {
  for (const marker of ['grid-cols-1 md:grid-cols-2', '/terminal-config/', 'placement_expires_at',
    '[10,50,100]', 'Number.isSafeInteger', 'cvx-puck-thumb-clip', 'pointer-events-none']) {
    if (!builtExplorer.includes(marker)) fail(`Active Explorer chunk: marker ${marker} missing`);
  }
  check(builtExplorer, /\b(?:var|let|const)\s+(\w+)\s*=\s*640\s*,\s*(\w+)\s*=\s*720\s*;[\s\S]{0,3000}style:\{width:\1,minHeight:\2/, 'Active Explorer chunk: 640x720 poster dimensions are not bound to the thumbnail');
  check(builtExplorer, /srcDoc:[\w$.]+\.html[\s\S]{0,220}tabIndex:-1[\s\S]{0,140}sandbox:(['"`])\1[\s\S]{0,220}pointer-events-none/, 'Active Explorer chunk: published-site thumbnail is not inert, unfocusable, and pointer-disabled');
  check(builtExplorer, /\[10,50,100\]\.includes\([\w$]+\)[\s\S]{0,100}Number\.isSafeInteger\([\w$]+\)[\s\S]{0,80}[\w$]+>=[\w$]+\?[\w$]+:0/, 'Active Explorer chunk: only live paid placement ranks are not enforced');
  check(builtExplorer, /let\s+([\w$]+)=Number\(([\w$]+)\(([\w$]+)\)===100\)-Number\(\2\(([\w$]+)\)===100\);if\(\1\)return\s+\1/, 'Active Explorer chunk: MAX placement is not kept first');
  check(builtExplorer, /if\([\w$]+!==(['"`])tvl\1\)\{let\s+[\w$]+=[\w$]+\([\w$]+\)-[\w$]+\([\w$]+\);if\([\w$]+\)return\s+[\w$]+\}let\s+[\w$]+=[\w$]+\([\w$]+\)-[\w$]+\([\w$]+\);if\([\w$]+\)return\s+[\w$]+/, 'Active Explorer chunk: default placement rank then TVL ordering is absent');
}
if (interactiveBundles.length) {
  for (const marker of ['custom_ui_html', '/terminal-config/', '/creator-frame.html', 'allow-scripts', '100svh-3.25rem', '760px']) {
    if (!builtInteractive.includes(marker)) fail(`Active Interactive chunk: marker ${marker} missing`);
  }
  check(builtInteractive, /src:[\w$]+[\s\S]{0,260}100svh-3\.25rem[\s\S]{0,260}sandbox:(['"`])allow-scripts\1/, 'Active Interactive chunk: full-height creator runner is not isolated with allow-scripts');
  if (/100svh-3\.25rem[\s\S]{0,500}allow-same-origin/.test(builtInteractive)) {
    fail('Active Interactive chunk: full-height creator runner grants same-origin access');
  }
  check(builtInteractive, /\b([\w$]+)\s*=\s*String\([^)]*\)\.split\((["'`]):\2\)\[0\][\s\S]{0,600}\/terminal-config\/\$\{encodeURIComponent\(\1\)\}/, 'Active Interactive chunk: normalized transaction ID is not bound to terminal-config lookup');
}
notes.push(`Required public assets: ${required.length}; index-reachable JS/CSS files: ${graph.size}`);
notes.push(`Explorer chunks: ${explorerBundles.map(([name]) => basename(name)).join(', ') || 'absent'}`);
notes.push(`Interactive chunks: ${interactiveBundles.map(([name]) => basename(name)).join(', ') || 'absent'}`);

// Local signatures cannot prove server headers. Explicit --base-url checks both
// MIME and exact served bytes, including index and every reached code asset.
if (baseUrl) {
  const mime = { '.png': ['image/png'], '.jpg': ['image/jpeg'], '.js': ['application/javascript', 'text/javascript'], '.css': ['text/css'], '.html': ['text/html'] };
  const pending = [...servedFiles];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (pending.length) {
      const [name, expected] = pending.shift();
      try {
        const response = await fetch(new URL(name, baseUrl), { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000) });
        if (!response.ok) { fail(`HTTP ${name}: status ${response.status}`); continue; }
        const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (!mime[extname(name)]?.includes(type)) fail(`HTTP ${name}: incorrect or missing MIME type`);
        const actual = Buffer.from(await response.arrayBuffer());
        if (sha(actual) !== sha(expected)) fail(`HTTP ${name}: served bytes differ from checked dist`);
      } catch { fail(`HTTP ${name}: request failed, redirected, or timed out`); }
    }
  }));
  notes.push(`HTTP MIME and byte comparison attempted for ${servedFiles.size} files`);
} else notes.push('HTTP MIME headers not checked; pass --base-url for a served-artifact check.');

for (const note of notes) console.log(note);
if (failures.length) {
  console.error(`STUDIO OVERLAY CHECK FAILED (${failures.length} findings):`);
  for (const finding of failures) console.error(`  - ${finding}`);
  process.exitCode = 1;
} else {
  console.log('STUDIO OVERLAY CHECK PASSED: source markers, active build graph, and required asset bytes match.');
}
console.log('Scope: static reproducibility only. Does not verify stored Studio HTML, backend discovery, browser layout, wallet flow, or transaction safety.');
