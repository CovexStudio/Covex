// ideSearch.js (design stream). Find and replace across every text file of a site. Pure.
import { LIMITS } from '../../lib/platform/bundle.js';

/** Builds the RegExp for a query, or returns {error}. */
export function searchPattern(q, { caseSensitive = false, wholeWord = false, regex = false } = {}) {
  if (!q) return { re: null };
  let src = regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (wholeWord) src = `\\b(?:${src})\\b`;
  try { return { re: new RegExp(src, caseSensitive ? 'g' : 'gi') }; } catch (e) { return { error: `That pattern does not read: ${e.message}` }; }
}

// Keep anchors local to each CodeMirror line and offsets relative to the
// original file. Never replace zero-width matches that have no visible hit.
function visitMatches(text, re, visit) {
  const breaks = /\r\n?|\n/g;
  let start = 0, number = 1, br;
  do {
    br = breaks.exec(text);
    const line = text.slice(start, br ? br.index : text.length);
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(line))) {
      if (!match[0]) { re.lastIndex++; continue; }
      visit(match, start + match.index, number);
    }
    start = breaks.lastIndex;
    number++;
  } while (br);
}

function includePatterns(include) {
  return String(include || '').split(',').map(g => g.trim()).filter(Boolean).map(g => {
    const pattern = g.replace(/[.+^$(){}|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp('^' + pattern + (g.endsWith('/') ? '' : '$'), 'i');
  });
}

/** Limit retained samples, never the number of matches or affected paths. */
export function searchFiles(files, q, opts = {}, max = 2000, perFile = Infinity) {
  const { re, error } = searchPattern(q, opts);
  if (!re) return { error, results: [], count: 0 };
  const include = includePatterns(opts.include);
  const results = [];
  const paths = Object.keys(files || {}).sort().filter(path =>
    typeof files[path]?.text === 'string' && (!include.length || include.some(pattern => pattern.test(path))));
  let count = 0, retained = 0;
  for (const path of paths) {
    const text = files[path].text;
    const hits = [];
    let total = 0;
    visitMatches(text, re, (match, start, line) => {
      // When the preview is full, keep one navigable hit per matching file.
      if (total === 0 && retained === max) {
        const earlier = results.find(result => result.hits.length > 1);
        if (earlier) { earlier.hits.pop(); retained--; }
      }
      if (retained < max && hits.length < perFile) {
        hits.push({ line, col: match.index + 1, start, end: start + match[0].length, text: match.input, match });
        retained++;
      }
      count++;
      total++;
    });
    if (total) results.push({ path, hits, count: total, source: text });
  }
  return { results, count, capped: count > retained };
}

// A single pass prevents a captured dollar sign from expanding a second time.
export function replacementFor(match, replacement, opts) {
  if (!opts.regex || !replacement.includes('$')) return replacement;
  return replacement.replace(/\$(\$|&|\d{1,2}|<[^>]*>)/g, (token, key) => {
    if (key === '$') return '$';
    if (key === '&') return match[0];
    if (key.startsWith('<')) return match.groups ? match.groups[key.slice(1, -1)] ?? '' : token;
    if (+key > 0 && +key < match.length) return match[+key] ?? '';
    if (key.length === 2 && +key[0] > 0 && +key[0] < match.length) return (match[+key[0]] ?? '') + key[1];
    return token;
  });
}

/** Replace exactly the nonempty matches visible to the search engine. */
export function replaceText(text, q, replacement, opts = {}) {
  const { re } = searchPattern(q, opts);
  if (!re) return { text, n: 0 };
  let n = 0, offset = 0, out = '';
  visitMatches(text, re, (match, start) => {
    const insert = replacementFor(match, replacement, opts);
    if (out.length + start - offset + insert.length > LIMITS.file) throw Error('The replacement exceeds the file size limit.');
    out += text.slice(offset, start) + insert;
    offset = start + match[0].length;
    n++;
  });
  out += text.slice(offset);
  if (n && new TextEncoder().encode(out).length > LIMITS.file) throw Error('The replacement exceeds the file size limit.');
  return { text: out, n };
}

/** Finish checking every file before changing the first one. */
export function replacementBatch(files, results, q, replacement, opts) {
  const batch = [];
  for (const { path, count, source: before } of results) {
    if (files[path]?.text !== before) throw Error('A file changed. Review the search results again.');
    const { text, n } = replaceText(before, q, replacement, opts);
    if (n !== count) throw Error('The matches changed. Review the search results again.');
    if (text !== before) batch.push({ path, before, after: text, count: n });
  }
  return batch;
}

export function canUndoBatch(files, batch) {
  return batch.length > 0 && batch.every(({ path, after }) => files[path]?.text === after);
}
