export const SOURCE_PAGE_SIZE = 120;

export function sourceLocation(value, total) {
  const line = Number(value);
  if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(line) || line < 1 || line > total) return null;
  return { line, page: Math.floor((line - 1) / SOURCE_PAGE_SIZE) };
}

// Literal search, including overlapping matches. Keep one cursor even for a
// multi-megabyte minified file. JS offsets apply directly to the displayed text.
export function findInSource(lines, query, current = null, reverse = false) {
  if (!query || /[\r\n]/.test(query) || !lines.length) return null;
  const resume = current?.query === query && current.line <= lines.length;
  const first = resume ? current.line - 1 : reverse ? lines.length - 1 : 0;
  const direction = reverse ? -1 : 1;
  for (let step = 0; step < lines.length + Number(resume); step++) {
    const index = (first + direction * step + lines.length) % lines.length;
    const text = lines[index];
    const start = resume && !step ? current.offset + direction : reverse ? text.length : 0;
    if (start < 0) continue;
    const offset = reverse ? text.lastIndexOf(query, start) : text.indexOf(query, start);
    if (offset >= 0) return { ...sourceLocation(index + 1, lines.length), offset, query };
  }
  return null;
}
