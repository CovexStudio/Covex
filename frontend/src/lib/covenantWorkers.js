// Splits one SilverScript contract into one contract per entry.
// It copies the entry text. It does not compile, fund, or build a transaction.

const HEADER = /pragma silverscript \^0\.1\.0;\n\ncontract\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*\{/;
const ENTRY = /entry\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*\{/g;

function closeAt(text, openBrace) {
  let depth = 1;
  for (let i = openBrace + 1; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

export function splitContract(source) {
  const text = String(source || '').replace(/\r\n/g, '\n');
  const header = HEADER.exec(text);
  if (!header) return { ok: false, error: 'This splitter needs one SilverScript contract.', workers: [] };
  const bodyEnd = closeAt(text, header.index + header[0].length - 1);
  if (bodyEnd < 0) return { ok: false, error: 'The contract body is not closed.', workers: [] };
  const body = text.slice(header.index + header[0].length, bodyEnd - 1);
  const spans = [];
  for (const match of body.matchAll(ENTRY)) {
    const openBrace = match.index + match[0].length - 1;
    const end = closeAt(body, openBrace);
    if (end < 0) return { ok: false, error: 'An entry is not closed.', workers: [] };
    spans.push({ name: match[1], start: match.index, end });
  }
  if (spans.length < 2) {
    return { ok: false, error: 'One entry is already a single contract.', workers: [] };
  }
  const preamble = body.slice(0, spans[0].start).trim().split('\n')
    .map((line) => (line.trim() ? `    ${line.trim()}` : ''))
    .join('\n');
  const workers = spans.map((span) => {
    const lines = body.slice(span.start, span.end).trim().split('\n');
    const entry = lines.map((line, index) => {
      if (!line.trim()) return '';
      const pad = index === 0 || index === lines.length - 1 ? '    ' : '        ';
      return pad + line.trim();
    }).join('\n');
    return {
      name: span.name,
      source: `pragma silverscript ^0.1.0;\n\ncontract ${header[1]}(${header[2]}) {\n${preamble}\n\n${entry}\n}\n`,
    };
  });
  return { ok: true, workers };
}
