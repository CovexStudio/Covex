// asset-graph-static.mjs - the parts of the browser asset-graph measurement that need no
// browser: the static scan of the built artifact and its sources, the served-HTML surface
// parser, the edge header inventory, and the canonical JSON helpers every other piece uses.
//
// Everything here is DETERMINISTIC for a given tree and a given dist: it reads files and
// counts. That is what lets the drift gate compare the `static` section of the committed
// document without opening a browser (the cheap checks run first; the browser is last).
//
// NO LITERAL ORIGINS OR ROUTE PATHS LIVE IN THIS FILE. The drift gate extracts every origin
// and hostname the committed document records and fails if any appears here as a quoted
// string, exactly as the covenant Atlas gate does with opcode names. The regexes below
// therefore match SHAPES (scheme, host, port) and never a specific host.
//
// Sizes: the built cold-recovery tool is one HTML file of 15-20 MB, most of it a single
// base64 line inside a <script type="text/plain">. Every regex below uses bounded character
// classes (no `.*`, no `\S+`) so a match can never grow to the size of that line, and the
// file is read once. Its base64 block is recorded by LENGTH, never by content.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** The token every same-origin URL is normalized to before it enters the canonical section. */
export const SELF = 'self';

// ---- canonical JSON ------------------------------------------------------------------------

/** Byte-order comparator: never localeCompare, which depends on the machine's locale. */
export const byteOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Sort a string array by byte order, deduplicated. */
export function sortedUnique(values) {
  return [...new Set(values)].sort(byteOrder);
}

/** Sort an array of plain objects by their stable serialization, deduplicated. */
export function sortedUniqueObjects(objects) {
  const byKey = new Map();
  for (const o of objects) byKey.set(stableStringify(o), o);
  return [...byKey.keys()].sort(byteOrder).map((k) => byKey.get(k));
}

/**
 * JSON with keys sorted at every level, 2-space indent, LF line endings, trailing newline.
 * Arrays keep their order (callers sort them first), so two documents with the same content
 * serialize to the same bytes on every platform.
 */
export function stableStringify(value, indent = 2) {
  const seen = new WeakSet();
  const walk = (v) => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(walk);
    if (seen.has(v)) throw new Error('stableStringify: cyclic value');
    seen.add(v);
    const out = {};
    for (const k of Object.keys(v).sort(byteOrder)) out[k] = walk(v[k]);
    return out;
  };
  return JSON.stringify(walk(value), null, indent) + '\n';
}

/** Parse a document and re-serialize it canonically, so line endings never decide a verdict. */
export function recanonicalize(text) {
  return stableStringify(JSON.parse(text));
}

// ---- hashing ------------------------------------------------------------------------------

/** CRLF and lone CR become LF, which is what the HTML parser does before CSP ever hashes. */
export function normalizeNewlines(s) {
  return s.replace(/\r\n?/g, '\n');
}

/** The CSP hash source expression for a script or style body: sha256 over UTF-8, base64. */
export function cspSha256(text) {
  return 'sha256-' + createHash('sha256').update(text, 'utf8').digest('base64');
}

// ---- files ------------------------------------------------------------------------------

/** Recursive file walk, byte-ordered, returning repo-style forward-slash relative paths. */
export function walkFiles(dir, predicate = () => true) {
  const out = [];
  const visit = (d) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => byteOrder(a.name, b.name))) {
      const p = join(d, e.name);
      if (e.isDirectory()) visit(p);
      else if (e.isFile() && predicate(p)) out.push(p);
    }
  };
  visit(dir);
  return out;
}

export function toPosix(p) {
  return p.split(sep).join('/');
}

/**
 * Vite content-hashes every emitted asset under assets/ (`name-XXXXXXXX.ext`, eight url-safe
 * characters). Keying the static section by the stem keeps a document stable across builds
 * of the same tree AND readable across builds of different trees: the counts only move when
 * code moves. Only paths under assets/ are stripped: a plain word of eight letters in a
 * static page's name ("cold-recovery") is not a hash, and the first version of this stripped
 * it.
 */
export function stripChunkHash(relPath) {
  if (!/^assets\//.test(relPath)) return relPath;
  return relPath.replace(/-[A-Za-z0-9_-]{8}(\.[a-z0-9]+)$/, '$1');
}

// ---- URL shapes ----------------------------------------------------------------------------

// Host and optional port, matched STICKILY right after a `://`. Bounded: a host is letters,
// digits, dots and hyphens only, so this can never run into a base64 block or a path.
const HOST_RE = /(?:[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+|localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?/iy;
const SCHEMES = new Set(['http', 'https', 'ws', 'wss']);

/**
 * Every absolute origin literal in a text with the index it starts at. Walks `indexOf('://')`
 * rather than running one anchored regex over the whole text: a global regex with a word
 * boundary spent thirty seconds on the minified chunks, and this walk is linear in the number
 * of `://` occurrences, which is small in any text that is not a list of URLs.
 */
export function originOccurrences(text) {
  const out = [];
  let idx = text.indexOf('://');
  while (idx !== -1) {
    let s = idx;
    while (s > 0 && /[A-Za-z]/.test(text[s - 1])) s -= 1;
    const scheme = text.slice(s, idx).toLowerCase();
    const boundaryBefore = s === 0 || !/[\w$]/.test(text[s - 1]);
    if (SCHEMES.has(scheme) && boundaryBefore) {
      HOST_RE.lastIndex = idx + 3;
      const m = HOST_RE.exec(text);
      if (m) out.push({ origin: `${scheme}://${m[0].toLowerCase()}`, index: s });
    }
    idx = text.indexOf('://', idx + 3);
  }
  return out;
}

/** Every absolute origin literal in a text, lower-cased, with occurrence counts. */
export function originLiterals(text) {
  const counts = new Map();
  for (const { origin } of originOccurrences(text)) counts.set(origin, (counts.get(origin) || 0) + 1);
  return counts;
}

/** Hostnames that name a test network in a mainnet-only product deserve a flag, not a policy. */
export function looksLikeTestnetHost(host) {
  return /(^|[.-])tn1[0-9]([.-]|$)|testnet/i.test(host);
}

/**
 * Classify the sink an origin literal feeds on ONE source line, mapping it to the CSP
 * directive that would govern it. Heuristic and derived, never hand-curated per origin: the
 * document labels it as such. `none:*` means the browser does not consult CSP for that use.
 */
export function classifySink(line) {
  const l = line.trim();
  if (/^(\/\/|\*|\/\*|<!--|#)/.test(l)) return 'comment';
  if (/rel=["']?preconnect/i.test(l)) return 'none:preconnect';
  if (/rel=["']?stylesheet/i.test(l) || /<link\b/i.test(l) && /\.css\b/i.test(l)) return 'style-src';
  if (/<iframe\b|\biframe\b|srcDoc|frameSrc|\bSRC\s*=\s*\{/i.test(l)) return 'frame-src';
  if (/new\s+WebSocket\s*\(|\bwss?:\/\//i.test(l)) return 'connect-src';
  if (/\bfetch(?:Impl)?\s*\(|\bdoFetch\s*\(|\baxios\b|\bXMLHttpRequest\b|_BASE\b|_API\b|_REST\b|_URL\b|\/transactions\b/i.test(l)) return 'connect-src';
  if (/window\.open\s*\(/i.test(l)) return 'none:popup';
  if (/postMessage\s*\(|targetOrigin|\bORIGIN\b/i.test(l)) return 'none:postMessage';
  if (/<img\b|\bimg\b|\.(?:png|jpe?g|gif|webp|svg)\b/i.test(l)) return 'img-src';
  if (/\bhref\s*[=:]|<a\b|\bto\s*=\s*["'{]|\burl\s*:/i.test(l)) return 'none:navigation';
  if (/\.(?:woff2?|ttf|otf)\b/i.test(l)) return 'font-src';
  return 'unclassified';
}

// ---- served HTML surfaces --------------------------------------------------------------------

const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const STYLE_RE = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
const TAG_RE = /<([a-z][a-z0-9-]*)\b([^>]*)>/gi;

/** Script `type` values the browser EXECUTES; anything else is a data block CSP never hashes. */
export function scriptTypeExecutes(type) {
  const t = String(type || '').trim().toLowerCase();
  if (t === '' || t === 'module' || t === 'importmap') return true;
  return /^(text|application)\/(x-)?(javascript|ecmascript|jscript)$|^text\/(livescript|x-ecmascript|x-javascript)$|^application\/x-ecmascript$|^text\/javascript1\.[0-5]$/.test(t);
}

function attr(attrs, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
  if (!m) return null;
  return m[1] ?? m[2] ?? m[3] ?? '';
}

/** Property names declared in a `style="..."` attribute value, sorted. */
export function styleProps(value) {
  return sortedUnique(
    String(value)
      .split(';')
      .map((d) => d.split(':')[0].trim().toLowerCase())
      .filter((p) => p && /^[a-z-]+$/.test(p)),
  );
}

/**
 * Parse the CSP-relevant surface of one served HTML document from its BYTES: this is the
 * source of truth for hashes (the DOM probe re-derives the same hashes in the browser and
 * the generator refuses if they disagree).
 */
export function parseHtmlSurfaces(html) {
  // Comments first: the HTML parser never sees a `<script>` written inside `<!-- -->`, and
  // the cold tool's own documentation comment mentions one. Without this line that comment
  // opened an "inline script" that swallowed the 15 MB base64 block up to the next </script>.
  const text = normalizeNewlines(html).replace(/<!--[\s\S]*?-->/g, '');
  const inline_scripts = [];
  const external_scripts = [];
  for (const m of text.matchAll(SCRIPT_RE)) {
    const attrs = m[1];
    const src = attr(attrs, 'src');
    const type = attr(attrs, 'type') || '';
    if (src !== null) {
      external_scripts.push(src);
      continue;
    }
    const body = m[2];
    const executable = scriptTypeExecutes(type);
    inline_scripts.push({
      type,
      executable,
      bytes: Buffer.byteLength(body, 'utf8'),
      // A data block is never executed, so CSP never hashes it; recording a hash for it
      // would invite someone to put it in a policy. Its length still says it is there.
      sha256: executable ? cspSha256(body) : null,
    });
  }
  const inline_styles = [];
  for (const m of text.matchAll(STYLE_RE)) {
    inline_styles.push({ bytes: Buffer.byteLength(m[1], 'utf8'), sha256: cspSha256(m[1]) });
  }
  const style_attributes = [];
  const event_handler_attributes = [];
  const stylesheet_links = [];
  const preconnect_links = [];
  const iframe_srcs = [];
  let javascript_hrefs = false;
  // Tag scan skips script and style BODIES, which may legitimately contain markup in strings
  // (the error collector in index.html writes an onclick= attribute from a string). Those are
  // counted separately below so they are recorded, not hidden.
  const withoutBodies = text.replace(SCRIPT_RE, '<script$1></script>').replace(STYLE_RE, '<style></style>');
  for (const m of withoutBodies.matchAll(TAG_RE)) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    const style = attr(attrs, 'style');
    if (style !== null) style_attributes.push({ tag, props: styleProps(style) });
    for (const h of attrs.matchAll(/\b(on[a-z]+)\s*=/gi)) {
      event_handler_attributes.push({ tag, attr: h[1].toLowerCase() });
    }
    if (/\bhref\s*=\s*["']?\s*javascript:/i.test(attrs)) javascript_hrefs = true;
    if (tag === 'link') {
      const rel = (attr(attrs, 'rel') || '').toLowerCase();
      const href = attr(attrs, 'href');
      if (rel.includes('stylesheet') && href) stylesheet_links.push(href);
      if (rel.includes('preconnect') && href) preconnect_links.push(href);
    }
    if (tag === 'iframe') {
      const src = attr(attrs, 'src');
      if (src) iframe_srcs.push(src);
    }
  }
  // Handler attributes written from script strings: recorded by name so a policy author knows
  // an inline handler can appear at runtime even when the DOM census at settle shows none.
  const scripted_event_handlers = [];
  for (const m of text.matchAll(SCRIPT_RE)) {
    for (const h of m[2].matchAll(/\b(on[a-z]+)\s*=\s*\\?["']/gi)) scripted_event_handlers.push(h[1].toLowerCase());
  }
  // Same-origin asset references are recorded by hash-stripped stem: a content hash moves with
  // any edit to that chunk's inputs, and a rename alone is not a fact a policy cares about.
  const stem = (ref) => ref.replace(/^\/assets\/([^/?#]+)/, (m, name) => '/' + stripChunkHash('assets/' + name));
  return {
    inline_scripts,
    external_scripts: sortedUnique(external_scripts.map(stem)),
    inline_styles,
    style_attributes: sortedUniqueObjects(style_attributes),
    event_handler_attributes: sortedUniqueObjects(event_handler_attributes),
    scripted_event_handlers: sortedUnique(scripted_event_handlers),
    javascript_hrefs,
    stylesheet_links: sortedUnique(stylesheet_links.map(stem)),
    preconnect_links: sortedUnique(preconnect_links),
    iframe_srcs: sortedUnique(iframe_srcs),
  };
}

// ---- the static section ----------------------------------------------------------------------

// Browser APIs whose USE decides a directive value. Counted per chunk stem.
const API_PATTERNS = {
  'WebAssembly.compile': /\bWebAssembly\.compile\s*\(/g,
  'WebAssembly.compileStreaming': /\bWebAssembly\.compileStreaming\s*\(/g,
  'WebAssembly.instantiate': /\bWebAssembly\.instantiate\s*\(/g,
  'WebAssembly.instantiateStreaming': /\bWebAssembly\.instantiateStreaming\s*\(/g,
  'new WebAssembly.Instance': /\bnew\s+WebAssembly\.Instance\s*\(/g,
  'new WebAssembly.Module': /\bnew\s+WebAssembly\.Module\s*\(/g,
  eval: /(?<![\w.$])eval\s*\(/g,
  'new Function': /\bnew\s+Function\s*\(/g,
  'URL.createObjectURL': /\bcreateObjectURL\s*\(/g,
  'serviceWorker.register': /serviceWorker\.register\s*\(/g,
  'new Worker': /\bnew\s+(?:Shared)?Worker\s*\(/g,
  importScripts: /\bimportScripts\s*\(/g,
  'document.write': /\bdocument\.write(?:ln)?\s*\(/g,
};

function countMatches(text, re) {
  let n = 0;
  for (const _ of text.matchAll(re)) n += 1;
  return n;
}

const SOURCE_EXT = /\.(?:js|jsx|mjs|cjs|ts|tsx|html)$/i;

/**
 * Build the `static` section: what the shipped artifact and its sources SAY, independent of
 * any page load. Lazily reached code (the fallback broadcast path, the wallet connector's
 * node list) shows up here even though no page load ever exercises it.
 *
 * @param {{root: string, dist: string}} paths absolute repo root and dist directory
 */
export function scanStatic({ root, dist }) {
  const frontend = join(root, 'frontend');
  const problems = [];
  if (!existsSync(join(dist, 'index.html'))) problems.push(`dist has no index.html: ${dist}`);
  const timing = process.env.AG_TIMING ? (label, t) => process.stderr.write(`  [static] ${label} ${Date.now() - t} ms\n`) : () => {};
  let t = Date.now();

  // 1. Every built chunk: origin literals and API uses, keyed by hash-stripped stem.
  const chunks = {};
  const chunk_files = [];
  for (const file of walkFiles(dist, (p) => /\.(?:js|css|html)$/i.test(p))) {
    const rel = toPosix(relative(dist, file));
    const stem = stripChunkHash(rel);
    const text = readFileSync(file, 'utf8');
    chunk_files.push({ file: rel, stem, bytes: statSync(file).size });
    const entry = chunks[stem] || (chunks[stem] = { origins: {}, apis: {} });
    const t1 = Date.now();
    for (const [origin, n] of originLiterals(text)) entry.origins[origin] = (entry.origins[origin] || 0) + n;
    for (const [name, re] of Object.entries(API_PATTERNS)) {
      const n = countMatches(text, re);
      if (n) entry.apis[name] = (entry.apis[name] || 0) + n;
    }
    if (Date.now() - t1 > 500) timing(`slow chunk ${rel}`, t1);
  }
  timing('chunks', t);
  t = Date.now();

  // 2. Every served HTML document in dist, parsed from bytes.
  const html = {};
  for (const file of walkFiles(dist, (p) => /\.html$/i.test(p))) {
    const rel = toPosix(relative(dist, file));
    const text = readFileSync(file, 'utf8');
    const surfaces = parseHtmlSurfaces(text);
    html[rel] = { bytes: statSync(file).size, ...surfaces };
  }
  timing('html', t);
  t = Date.now();

  // 3. Sources: origin literals with the sink they feed, so a policy author can tell a link
  //    from a fetch, a socket, a frame, or a popup. Derived from the line, never hand-tagged.
  const source_origins = {};
  const sourceFiles = [
    ...walkFiles(join(frontend, 'src'), (p) => SOURCE_EXT.test(p) && !/__tests__|\.test\.|\.spec\./.test(p)),
    join(frontend, 'index.html'),
    ...walkFiles(join(frontend, 'public'), (p) => /\.html$/i.test(p)),
  ].filter((p) => existsSync(p));
  for (const file of sourceFiles) {
    const rel = toPosix(relative(root, file));
    const tf = Date.now();
    const text = readFileSync(file, 'utf8');
    // The sink on the SAME line classifies the literal, so each occurrence is mapped back to
    // its line. Occurrences arrive in text order, so the line pointer only ever moves forward.
    const lines = text.split('\n');
    const lineStarts = [0];
    for (let i = 0; i < lines.length - 1; i += 1) lineStarts.push(lineStarts[i] + lines[i].length + 1);
    let li = 0;
    for (const { origin, index } of originOccurrences(text)) {
      while (li + 1 < lineStarts.length && lineStarts[li + 1] <= index) li += 1;
      const line = lines[li];
      if (line.length > 4000) continue; // a base64 line carries no sink worth classifying
      const e = source_origins[origin] || (source_origins[origin] = { sinks: {}, files: [] });
      // The sink is usually on the same line; in JSX the attribute name often sits one or
      // two lines above its value (`href={` / `const SRC = {`), so widen only when the
      // line alone says nothing.
      let sink = classifySink(line);
      if (sink === 'unclassified') {
        const window = lines.slice(Math.max(0, li - 2), li + 1).filter((l) => l.length <= 4000).join('\n');
        sink = classifySink(window);
      }
      e.sinks[sink] = (e.sinks[sink] || 0) + 1;
      if (!e.files.includes(rel)) e.files.push(rel);
    }
    if (Date.now() - tf > 300) timing(`slow source ${rel}`, tf);
  }
  for (const e of Object.values(source_origins)) e.files = sortedUnique(e.files);
  timing('sources', t);
  t = Date.now();

  // 4. Hosts named anywhere in the artifact that look like a test network.
  const testnet_hosts = sortedUnique(
    Object.values(chunks)
      .flatMap((c) => Object.keys(c.origins))
      .map((o) => o.replace(/^[a-z]+:\/\//, '').replace(/:\d+$/, ''))
      .filter(looksLikeTestnetHost),
  );

  // 5. The service worker: blocked in every browser measurement (its requests bypass the
  //    interception the money guard lives in), so its facts come from the artifact: which
  //    chunks register it and which paths it names. Its own fetches are governed by the policy
  //    on ITS response, and the registration by worker-src on the page's.
  let service_worker = null;
  const swFile = walkFiles(dist, (p) => /[\\/]sw\.js$/i.test(p) && toPosix(relative(dist, p)) === 'sw.js')[0];
  if (swFile) {
    const swText = readFileSync(swFile, 'utf8');
    const literalPaths = sortedUnique([...swText.matchAll(/['"](\/[A-Za-z0-9._\-/]*)['"]/g)].map((m) => m[1]));
    const registeredFrom = sortedUnique(Object.entries(chunks).filter(([, c]) => c.apis['serviceWorker.register']).map(([stem]) => stem));
    service_worker = { file: 'sw.js', registered_from: registeredFrom, literal_paths: literalPaths, fetch_targets: literalPaths };
  }

  // 6. The provenance stamp and the origin the build advertised, read back from the artifact.
  let build_info = null;
  try {
    build_info = JSON.parse(readFileSync(join(dist, 'build-info.json'), 'utf8'));
  } catch {
    problems.push('dist/build-info.json is missing or unreadable');
  }
  const ogUrl = /<meta\s+property="og:url"\s+content="([^"]+)"/i.exec(readFileSync(join(dist, 'index.html'), 'utf8'));
  const advertised_origin = ogUrl ? new URL(ogUrl[1]).origin : null;
  if (!advertised_origin) problems.push('dist/index.html carries no og:url, so the advertised origin is unknown');

  return {
    problems,
    canonical: {
      chunks,
      html,
      source_origins,
      testnet_hosts,
      advertised_origin,
      service_worker,
    },
    observed: {
      chunk_files: chunk_files.sort((a, b) => byteOrder(a.file, b.file)),
      build_info,
    },
  };
}

// ---- the edge inventory ----------------------------------------------------------------------

/**
 * Every response header the edge configs declare, per server/location. The site config
 * repeats the whole header set in every location that sets any header (an nginx inheritance
 * rule its own comments explain), so a policy change is an edit in every one of these places,
 * and a new location without the set is a silent gap. Line-by-line with brace counting, the
 * same reading the www-redirect gate uses on the same files.
 */
export function inventoryEdgeHeaders(root) {
  const files = walkFiles(join(root, 'deploy'), (p) => /^nginx-.*\.conf$/.test(p.split(sep).pop()));
  const out = {};
  for (const file of files) {
    const rel = toPosix(relative(root, file));
    const lines = normalizeNewlines(readFileSync(file, 'utf8')).split('\n');
    const stack = [];
    const blocks = {};
    for (const raw of lines) {
      const line = raw.replace(/#.*$/, '').trim();
      if (!line) continue;
      const open = /^(server|location\s+[^{]+|http|events|map\s+[^{]+)\s*\{$/.exec(line);
      if (open) {
        stack.push(open[1].replace(/\s+/g, ' ').trim());
        continue;
      }
      // ANY other block that opens on its own line must still be pushed. Only five openers were
      // recognised above, but every closing brace below pops, so an unrecognised block (an `if`,
      // an `upstream`, a `types`) popped a block that was still open and silently re-parented
      // every add_header after it. A `server > location /` became a `location /` and the whole
      // `server` header block vanished from this inventory: a security measurement quietly
      // describing a config that is not the one on disk.
      //
      // Nothing in deploy/*.conf triggered it until a multi-line `if` was added on 2026-09-11,
      // which is why it sat here unnoticed. The existing single-line form,
      // `if ($covex_unfurler) { rewrite ... ; }`, opens and closes on one line and never did.
      // The trailing-brace test below excludes that shape deliberately.
      const otherOpen = /^([A-Za-z_][A-Za-z0-9_]*)[^{}]*\{$/.exec(line);
      if (otherOpen) {
        stack.push(otherOpen[1]);
        continue;
      }
      if (line === '}') {
        stack.pop();
        continue;
      }
      const h = /^add_header\s+([A-Za-z0-9-]+)\s+(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(line);
      if (h) {
        const ctx = stack.join(' > ') || '(top)';
        const b = blocks[ctx] || (blocks[ctx] = {});
        b[h[1]] = h[2] ?? h[3] ?? h[4];
      }
    }
    if (Object.keys(blocks).length) out[rel] = blocks;
  }
  return out;
}
