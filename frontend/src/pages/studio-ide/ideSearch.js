// ideSearch.js (design stream). Find and replace across every text file of a site. Pure.

/** Builds the RegExp for a query, or returns {error}. */
export function searchPattern(q, { caseSensitive = false, wholeWord = false, regex = false } = {}) {
  if (!q) return { re: null };
  let src = regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (wholeWord) src = `\\b(?:${src})\\b`;
  try { return { re: new RegExp(src, caseSensitive ? 'g' : 'gi') }; } catch (e) { return { error: `That pattern does not read: ${e.message}` }; }
}

/** Matches in every text file: [{path, hits:[{line, col, start, end, text}]}]. include filters paths by a simple glob like *.css or assets/. */
export function searchFiles(files, q, opts = {}, max = 2000) {
  const { re, error } = searchPattern(q, opts);
  if (error) return { error, results: [], count: 0 };
  if (!re) return { results: [], count: 0 };
  const inc = String(opts.include || '').trim();
  const incRe = inc ? new RegExp(`^${inc.split(',').map((g) => g.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')).join('|')}`, 'i') : null;
  const results = [];
  let count = 0;
  for (const path of Object.keys(files || {}).sort()) {
    const f = files[path];
    if (!f || typeof f.text !== 'string') continue;
    if (incRe && !incRe.test(path) && !path.includes(inc)) continue;
    const lines = f.text.split('\n');
    const hits = [];
    let offset = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(line))) {
        if (m[0] === '') { re.lastIndex += 1; continue; }
        hits.push({ line: i + 1, col: m.index + 1, start: offset + m.index, end: offset + m.index + m[0].length, text: line });
        count += 1;
        if (count >= max) break;
      }
      offset += line.length + 1;
      if (count >= max) break;
    }
    if (hits.length) results.push({ path, hits });
    if (count >= max) break;
  }
  return { results, count, capped: count >= max };
}

/** Replaces every match in one text. With regex on, $1 and friends work in the replacement. */
export function replaceText(text, q, replacement, opts = {}) {
  const { re, error } = searchPattern(q, opts);
  if (error || !re) return { text, n: 0 };
  let n = 0;
  const out = String(text).replace(re, (...a) => {
    n += 1;
    if (!opts.regex) return replacement;
    const groups = a.slice(1, -2);
    return replacement.replace(/\$(\d)/g, (_, d) => groups[Number(d) - 1] ?? '').replace(/\$&/g, a[0]);
  });
  return { text: out, n };
}
