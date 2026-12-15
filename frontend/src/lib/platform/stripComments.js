export function stripComments(src) {
  const s = String(src ?? '');
  let out = '';
  let i = 0;
  const n = s.length;
  const kept = [];
  let line = '';
  let lineHadCode = false;
  let lineHadComment = false;
  const endLine = () => {
    const t = line.replace(/[ \t]+$/, '');
    if (lineHadComment && !t.trim()) { line = ''; lineHadCode = false; lineHadComment = false; return; }
    kept.push(t);
    line = ''; lineHadCode = false; lineHadComment = false;
  };
  while (i < n) {
    const c = s[i];
    const d = s[i + 1];
    if (c === '"' || c === "'") {
      const q = c; let j = i + 1;
      while (j < n && s[j] !== q && s[j] !== '\n') { if (s[j] === '\\') j++; j++; }
      line += s.slice(i, j + 1); i = j + 1; lineHadCode = true; continue;
    }
    if (c === '/' && d === '/') { while (i < n && s[i] !== '\n') i++; lineHadComment = true; continue; }
    if (c === '/' && d === '*') {
      const e = s.indexOf('*/', i + 2); const stop = e < 0 ? n : e + 2;
      const body = s.slice(i, stop);
      const nl = (body.match(/\n/g) || []).length;
      lineHadComment = true; i = stop;
      for (let k = 0; k < nl; k++) endLine();
      if (nl) lineHadComment = true;
      continue;
    }
    if (c === '\r') { i++; continue; }
    if (c === '\n') { endLine(); i++; continue; }
    line += c; if (c !== ' ' && c !== '\t') lineHadCode = true; i++;
  }
  if (line.length || lineHadComment) endLine();
  out = kept.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
  return out.endsWith('\n') || !out ? out : out + '\n';
}
export default stripComments;
