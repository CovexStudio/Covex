// stripComments.js. The one comment remover for every public view of SilverScript on Covex
// No // comment may show on Details for any event, now or in the future.
// Display only: the stored source and its sha256 never change, and every hash check compares the
// stored file. Line comments (// and ///), trailing comments and /* */ blocks are removed.
// A // or /* inside a "..." or '...' string is code and stays. Blank lines left by removed
// comment lines collapse to at most one blank line, and leading and trailing blank lines go.

/** True when the text holds a comment outside a string literal. */
export function hasComments(src) {
  const s = String(src ?? '');
  return stripComments(s).replace(/\s+/g, '') !== s.replace(/\s+/g, '') && /\/\/|\/\*/.test(outsideStrings(s));
}

function outsideStrings(s) {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < s.length && s[j] !== c && s[j] !== '\n') { if (s[j] === '\\') j += 1; j += 1; }
      out += '""';
      i = j + 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}


export function stripComments(src) {
  const s = String(src ?? '').replace(/\r\n?/g, '\n');
  const kept = [];
  let line = '';
  let lineHadComment = false;
  let i = 0;
  const n = s.length;
  const endLine = () => {
    const t = line.replace(/[ \t]+$/, '');
    // A line that held only a comment goes away entirely, so no blank line is left in its place.
    if (!(lineHadComment && !t.trim())) kept.push(t);
    line = '';
    lineHadComment = false;
  };
  while (i < n) {
    const c = s[i];
    const d = s[i + 1];
    if (c === '"' || c === "'") {
      const q = c;
      let j = i + 1;
      while (j < n && s[j] !== q && s[j] !== '\n') { if (s[j] === '\\') j += 1; j += 1; }
      line += s.slice(i, Math.min(j + 1, n));
      i = j + 1;
      continue;
    }
    if (c === '/' && d === '/') {
      while (i < n && s[i] !== '\n') i += 1;
      lineHadComment = true;
      continue;
    }
    if (c === '/' && d === '*') {
      const e = s.indexOf('*/', i + 2);
      const stop = e < 0 ? n : e + 2;
      const blk = s.slice(i, stop);
      lineHadComment = true;
      // A block comment that spans lines keeps one line break so tokens on either side stay apart.
      if (blk.includes('\n')) { endLine(); lineHadComment = true; } else { line += ' '; }
      i = stop;
      continue;
    }
    if (c === '\n') { endLine(); i += 1; continue; }
    line += c;
    i += 1;
  }
  if (line.length || lineHadComment) endLine();
  while (kept.length && !kept[0].trim()) kept.shift();
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  const out = [];
  for (const l of kept) {
    if (!l.trim() && out.length && !out[out.length - 1].trim()) continue;
    out.push(l);
  }
  return out.length ? out.join('\n') + '\n' : '';
}

export default stripComments;
