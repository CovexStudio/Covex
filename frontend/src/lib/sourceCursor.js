// selectionStart and selectionEnd use UTF-16 offsets after the textarea
// normalizes both CRLF and CR to LF. Keep the original file untouched.
export function editorLineStarts(source) {
  const starts = [0];
  let removed = 0;
  for (let i=0; i<source.length; i++) {
    const ch = source.charCodeAt(i);
    if (ch !== 10 && ch !== 13) continue;
    if (ch === 13 && source.charCodeAt(i+1) === 10) {
      removed++;
      i++;
    }
    starts.push(i+1-removed);
  }
  return starts;
}

export function editorPosition(starts, offset) {
  let lo = 0, hi = starts.length;
  while (lo+1 < hi) {
    const mid = Math.floor((lo+hi)/2);
    if (starts[mid] <= offset) lo = mid;
    else hi = mid;
  }
  return {line:lo+1, column:offset-starts[lo]+1};
}
