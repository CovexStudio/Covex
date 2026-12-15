// The public copy of a SilverScript source: the same code with every comment taken out. Comments
// never reach the compiled script, so the public copy compiles to exactly the same bytes; the
// spec generator checks that on the pinned silverc before it publishes the copy.
export function stripSilComments(text) {
  const s = String(text || '').replace(/\r\n?/g, '\n');
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    const n = s[i + 1];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < s.length && s[j] !== c && s[j] !== '\n') j += s[j] === '\\' ? 2 : 1;
      out += s.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && n === '/') {
      while (i < s.length && s[i] !== '\n') i += 1;
    } else if (c === '/' && n === '*') {
      const end = s.indexOf('*/', i + 2);
      const body = end < 0 ? s.slice(i) : s.slice(i, end + 2);
      // keep the line breaks a block comment spanned, so tokens on either side stay apart
      out += body.includes('\n') ? '\n' : ' ';
      i = end < 0 ? s.length : end + 2;
    } else {
      out += c;
      i += 1;
    }
  }
  const lines = out.split('\n').map((l) => l.replace(/[ \t]+$/, ''));
  const kept = [];
  for (const l of lines) {
    if (!l.trim() && (!kept.length || !kept[kept.length - 1].trim())) continue;
    kept.push(l);
  }
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  return `${kept.join('\n')}\n`;
}

/** Words that name the people or tools who built Covex. None of them may reach a visitor. */
export const DEV_NOTE = /grokbot|covexx|covexstudio(?!@gmail\.com)|covexbot|\bbots?\b/i;
