// Compile the Code tab files in the browser and persist them for the layout file.
// External npm imports are not loaded: the parent page's CSP connect-src does not
// include a package CDN, and the preview itself has connect-src 'none'. Only
// files in the project, talking to each other as ES modules, are bundled.

import { buildSrcdoc } from './codeSandbox.js';
import { sdkRuntimeSource } from './covexSdk.js';

export const CODE_ENTRY_DEFAULT = 'index.html';
export const MAIN_FILE = 'main.tsx';

const MAIN_COMMENT = '// Write the page here.\n';

const INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
</head>
<body>
  <div id="app"></div>
  <script type="module" src="./main.tsx"></script>
</body>
</html>
`;

/** Neutral blank start: one HTML file and one main file with a single comment. */
export function blankCode() {
  return {
    files: {
      [CODE_ENTRY_DEFAULT]: INDEX_HTML,
      [MAIN_FILE]: MAIN_COMMENT,
    },
    entry: CODE_ENTRY_DEFAULT,
  };
}

const PATH_PART = /^[A-Za-z0-9._+-]+$/;
const FILE_MAX = 1024 * 1024;

export function normalizePath(input) {
  let value = String(input || '').replace(/\\/g, '/').trim();
  if (!value) return '';
  value = value.replace(/^\/+/, '');
  const parts = [];
  for (const part of value.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') return '';
    if (!PATH_PART.test(part)) return '';
    parts.push(part);
  }
  return parts.join('/');
}

export function languageForPath(path) {
  const name = normalizePath(path) || String(path || '');
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  switch (ext) {
    case 'html':
    case 'htm':
      return 'html';
    case 'css':
      return 'css';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'jsx':
      return 'jsx';
    case 'ts':
    case 'mts':
    case 'cts':
      return 'typescript';
    case 'tsx':
      return 'tsx';
    case 'md':
    case 'markdown':
      return 'markdown';
    case 'json':
      return 'json';
    default:
      return 'text';
  }
}

export function isScriptPath(path) {
  const lang = languageForPath(path);
  return lang === 'javascript' || lang === 'jsx' || lang === 'typescript' || lang === 'tsx';
}

function cloneFiles(files) {
  const out = {};
  if (!files || typeof files !== 'object' || Array.isArray(files)) return out;
  for (const [rawPath, contents] of Object.entries(files)) {
    const path = normalizePath(rawPath);
    if (!path || typeof contents !== 'string') continue;
    out[path] = contents.length > FILE_MAX ? contents.slice(0, FILE_MAX) : contents;
  }
  return out;
}

function pickEntry(files, requested) {
  const path = normalizePath(requested);
  if (path && Object.prototype.hasOwnProperty.call(files, path)) return path;
  if (Object.prototype.hasOwnProperty.call(files, CODE_ENTRY_DEFAULT)) return CODE_ENTRY_DEFAULT;
  const names = Object.keys(files).sort();
  return names[0] || CODE_ENTRY_DEFAULT;
}

/**
 * Read a Code tab value from a layout file (the `code` field on
 * covex.studio.layout.v1) or from live editor state.
 * Accepts { files, entry }. Also accepts the earlier { html, css, script,
 * markdown, scriptLang } shape so an older layout can still open.
 */
export function parseCode(raw) {
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return blankCode();
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return blankCode();
  if (raw.files && typeof raw.files === 'object' && !Array.isArray(raw.files)) {
    const files = cloneFiles(raw.files);
    if (!Object.keys(files).length) return blankCode();
    return { files, entry: pickEntry(files, raw.entry) };
  }
  if ('html' in raw || 'css' in raw || 'script' in raw || 'markdown' in raw) {
    const lang = { js: 'js', jsx: 'jsx', ts: 'ts', tsx: 'tsx' }[raw.scriptLang] || 'js';
    const main = lang === 'js' ? 'main.js' : `main.${lang}`;
    const files = {};
    files['index.html'] = typeof raw.html === 'string' && raw.html.length ? raw.html : INDEX_HTML;
    if (typeof raw.css === 'string' && raw.css.length) files['styles.css'] = raw.css;
    files[main] = typeof raw.script === 'string' ? raw.script : MAIN_COMMENT;
    if (typeof raw.markdown === 'string' && raw.markdown.length) files['notes.md'] = raw.markdown;
    return { files, entry: 'index.html' };
  }
  return blankCode();
}

/** Write the `code` field for covex.studio.layout.v1: { files, entry }. */
export function serializeCode(value) {
  const parsed = parseCode(value);
  return { files: { ...parsed.files }, entry: parsed.entry };
}

export function setFile(value, path, contents) {
  const current = parseCode(value);
  const name = normalizePath(path);
  if (!name || typeof contents !== 'string') return current;
  return { files: { ...current.files, [name]: contents.length > FILE_MAX ? contents.slice(0, FILE_MAX) : contents }, entry: current.entry };
}

export function addFile(value, path, contents = '') {
  const current = parseCode(value);
  const name = normalizePath(path);
  if (!name || Object.prototype.hasOwnProperty.call(current.files, name)) return current;
  return { files: { ...current.files, [name]: contents }, entry: current.entry };
}

export function renameFile(value, from, to) {
  const current = parseCode(value);
  const source = normalizePath(from);
  const dest = normalizePath(to);
  if (!source || !dest || source === dest) return current;
  if (!Object.prototype.hasOwnProperty.call(current.files, source)) return current;
  if (Object.prototype.hasOwnProperty.call(current.files, dest)) return current;
  const files = { ...current.files };
  files[dest] = files[source];
  delete files[source];
  const entry = current.entry === source ? dest : current.entry;
  return { files, entry };
}

export function deleteFile(value, path) {
  const current = parseCode(value);
  const name = normalizePath(path);
  if (!name || !Object.prototype.hasOwnProperty.call(current.files, name)) return current;
  if (Object.keys(current.files).length <= 1) return current;
  const files = { ...current.files };
  delete files[name];
  return { files, entry: pickEntry(files, current.entry === name ? '' : current.entry) };
}

function loaderFor(path) {
  const lang = languageForPath(path);
  if (lang === 'tsx') return 'tsx';
  if (lang === 'jsx') return 'jsx';
  if (lang === 'typescript') return 'ts';
  if (lang === 'javascript') return 'js';
  if (lang === 'css') return 'css';
  if (lang === 'json') return 'json';
  if (lang === 'html') return 'text';
  return 'text';
}

function dirname(path) {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

function resolveImport(importer, specifier) {
  const spec = String(specifier || '');
  if (!spec.startsWith('.')) return { bare: true, specifier: spec };
  const base = dirname(importer);
  const joined = normalizePath((base ? `${base}/` : '') + spec);
  if (!joined) return { missing: true, specifier: spec };
  return { path: joined };
}

function withExtension(files, path) {
  if (Object.prototype.hasOwnProperty.call(files, path)) return path;
  const extras = ['', '.tsx', '.ts', '.jsx', '.js', '.json', '.css', '.mjs'];
  for (const ext of extras) {
    const candidate = ext && path.endsWith(ext) ? path : path + ext;
    if (Object.prototype.hasOwnProperty.call(files, candidate)) return candidate;
  }
  const asIndex = normalizePath(`${path}/index`);
  if (asIndex) {
    for (const ext of ['.tsx', '.ts', '.jsx', '.js']) {
      const candidate = asIndex + ext;
      if (Object.prototype.hasOwnProperty.call(files, candidate)) return candidate;
    }
  }
  return '';
}


async function ensureSucrase() {
  const mod = await import('sucrase');
  return mod.transform;
}

function findSpecifiers(source) {
  const specs = [];
  const re = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;
  let match;
  while ((match = re.exec(String(source || '')))) specs.push(match[1]);
  return specs;
}

function sucraseTransforms(path) {
  const lang = languageForPath(path);
  const transforms = [];
  if (lang === 'typescript' || lang === 'tsx') transforms.push('typescript');
  if (lang === 'jsx' || lang === 'tsx') transforms.push('jsx');
  transforms.push('imports');
  return transforms;
}

async function bundleModules(files, entryPaths) {
  const transform = await ensureSucrase();
  const compiled = {};
  const cssChunks = [];
  const seen = new Set();
  const queue = entryPaths.filter((path) => typeof path === 'string' && path);
  const missing = [];

  while (queue.length) {
    const path = queue.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    const lang = languageForPath(path);
    if (lang === 'css') {
      if (typeof files[path] === 'string') cssChunks.push(files[path]);
      compiled[path] = 'module.exports = {};';
      continue;
    }
    if (lang === 'json') {
      compiled[path] = `module.exports = ${files[path] && files[path].trim() ? files[path] : 'null'};`;
      continue;
    }
    if (!isScriptPath(path)) {
      compiled[path] = `module.exports = ${JSON.stringify(files[path] ?? '')};`;
      continue;
    }
    const source = files[path];
    if (typeof source !== 'string') {
      missing.push(`There is no file at ${path}.`);
      continue;
    }
    for (const specifier of findSpecifiers(source)) {
      const resolved = resolveImport(path, specifier);
      if (resolved.bare) {
        missing.push(`External packages are not loaded. The preview has no network, so "${specifier}" cannot be fetched. Keep that module in your files.`);
        continue;
      }
      if (resolved.missing) {
        missing.push(`The import ${specifier} is not a valid file path.`);
        continue;
      }
      const found = withExtension(files, resolved.path);
      if (!found) {
        missing.push(`There is no file at ${resolved.path}.`);
        continue;
      }
      queue.push(found);
    }
    try {
      const out = transform(source, {
        transforms: sucraseTransforms(path),
        jsxPragma: 'covex.h',
        jsxFragmentPragma: 'covex.Fragment',
        production: true,
        filePath: path,
        disableESTransforms: true,
      });
      compiled[path] = out.code;
    } catch (error) {
      missing.push(String(error?.message || error).slice(0, 400));
    }
  }

  if (missing.length) return { ok: false, error: missing.join('\n').slice(0, 800) };

  const scriptEntries = entryPaths.filter((path) => typeof path === 'string' && isScriptPath(path) && compiled[path]);
  if (!scriptEntries.length) return { ok: true, js: '', css: cssChunks.join('\n') };

  const runtime = `function __covexResolve(from, spec) {
  if (!spec) throw new Error('An import is empty.');
  if (spec.charAt(0) !== '.') throw new Error('External packages are not loaded. The preview has no network, so "' + spec + '" cannot be fetched. Keep that module in your files.');
  var base = from.indexOf('/') === -1 ? '' : from.slice(0, from.lastIndexOf('/'));
  var joined = (base ? base + '/' : '') + spec;
  var parts = [];
  joined.replace(/\\\\/g, '/').split('/').forEach(function (part) {
    if (!part || part === '.') return;
    if (part === '..') { parts.pop(); return; }
    parts.push(part);
  });
  var path = parts.join('/');
  var extras = ['', '.tsx', '.ts', '.jsx', '.js', '.json', '.css', '.mjs'];
  for (var i = 0; i < extras.length; i++) {
    var candidate = extras[i] && path.slice(-extras[i].length) === extras[i] ? path : path + extras[i];
    if (modules[candidate]) return candidate;
  }
  var asIndex = path + '/index';
  var idx = ['.tsx', '.ts', '.jsx', '.js'];
  for (var j = 0; j < idx.length; j++) {
    if (modules[asIndex + idx[j]]) return asIndex + idx[j];
  }
  throw new Error('There is no file at ' + path + '.');
}
`;

  let body = '(function () {\n  var modules = Object.create(null);\n  var cache = Object.create(null);\n';
  for (const [path, code] of Object.entries(compiled)) {
    body += `  modules[${JSON.stringify(path)}] = function (module, exports, require) {\n${code}\n  };\n`;
  }
  body += runtime;
  body += `  function req(from, spec) {
    var path = spec ? __covexResolve(from, spec) : from;
    if (cache[path]) return cache[path].exports;
    if (!modules[path]) throw new Error('There is no file at ' + path + '.');
    var module = { exports: {} };
    cache[path] = module;
    modules[path](module, module.exports, function (s) { return req(path, s); });
    return module.exports;
  }\n`;
  for (const entry of scriptEntries) {
    body += `  req(${JSON.stringify(entry)});\n`;
  }
  body += '})();\n';
  return { ok: true, js: body, css: cssChunks.join('\n') };
}

function extractHtmlAssets(html) {
  const scripts = [];
  const styles = [];
  const inlineStyles = [];
  const srcRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = srcRe.exec(html))) {
    const attrs = match[1] || '';
    const body = match[2] || '';
    const src = /(?:^|\s)src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs);
    if (src) {
      const href = src[1] || src[2] || src[3];
      if (href && !/^(https?:)?\/\//i.test(href) && !href.startsWith('data:')) scripts.push(href);
    } else if (body.trim()) {
      scripts.push({ inline: body });
    }
  }
  const linkRe = /<link\b([^>]*)>/gi;
  while ((match = linkRe.exec(html))) {
    const attrs = match[1] || '';
    if (!/\brel\s*=\s*(['"]?)stylesheet\1/i.test(attrs)) continue;
    const href = /(?:^|\s)href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs);
    const value = href && (href[1] || href[2] || href[3]);
    if (value && !/^(https?:)?\/\//i.test(value) && !value.startsWith('data:')) styles.push(value);
  }
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  while ((match = styleRe.exec(html))) inlineStyles.push(match[1] || '');
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  let bodyHtml = bodyMatch ? bodyMatch[1] : html;
  bodyHtml = bodyHtml.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<link\b[^>]*>/gi, '');
  return { scripts, styles, inlineStyles, bodyHtml };
}

export async function compileProject(value) {
  const { files, entry } = parseCode(value);
  if (!Object.keys(files).length) return { ok: false, error: 'There are no files to compile.' };

  try {
    let bodyHtml = '<div id="app"></div>';
    const styleHrefs = [];
    const scriptEntries = [];
    const inlineStyles = [];
    const inlineScripts = [];

    if (languageForPath(entry) === 'html') {
      const assets = extractHtmlAssets(files[entry] || '');
      bodyHtml = assets.bodyHtml || bodyHtml;
      inlineStyles.push(...assets.inlineStyles);
      for (const href of assets.styles) {
        const resolved = withExtension(files, resolveImport(entry, href).path || normalizePath(href));
        if (resolved && files[resolved]) styleHrefs.push(resolved);
      }
      for (const item of assets.scripts) {
        if (item && typeof item === 'object' && item.inline) {
          inlineScripts.push(item.inline);
          continue;
        }
        const resolved = withExtension(files, resolveImport(entry, item).path || normalizePath(item));
        if (resolved) scriptEntries.push(resolved);
      }
    } else if (isScriptPath(entry)) {
      scriptEntries.push(entry);
    } else if (languageForPath(entry) === 'css') {
      styleHrefs.push(entry);
    } else if (languageForPath(entry) === 'markdown') {
      bodyHtml = `<pre>${escapeHtml(files[entry] || '')}</pre>`;
    } else if (languageForPath(entry) === 'json') {
      bodyHtml = `<pre>${escapeHtml(files[entry] || '')}</pre>`;
    }

    const bundled = await bundleModules(files, scriptEntries);
    if (!bundled.ok) return bundled;

    const linkedCss = styleHrefs.map((path) => files[path] || '').join('\n');
    const css = [linkedCss, ...inlineStyles, bundled.css].filter(Boolean).join('\n');
    const headExtra = `${css ? `<style>\n${css}\n</style>` : ''}`;
    const scripts = [sdkRuntimeSource(), bundled.js, ...inlineScripts];
    const srcdoc = buildSrcdoc({ bodyHtml, headExtra, scripts });
    return { ok: true, srcdoc, css, js: bundled.js };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 800) };
  }
}

function escapeHtml(text) {
  return String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Transpile one TSX/TS/JSX/JS file without bundling. Used by unit tests. */
export async function transpileFile(source, path = 'main.tsx') {
  const transform = await ensureSucrase();
  try {
    const out = transform(String(source || ''), {
      transforms: sucraseTransforms(path),
      jsxPragma: 'covex.h',
      jsxFragmentPragma: 'covex.Fragment',
      production: true,
      filePath: path,
      disableESTransforms: true,
    });
    return { ok: true, code: out.code };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 800) };
  }
}
