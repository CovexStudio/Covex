// Plan a single native edit from the two reviewed source snapshots. Keep the
// unmodified prefix and suffix, including selection offsets after either one.
export function sourceEditRange(field,expected,next) {
  const before=expected.replace(/\r\n?/g,'\n');
  if(!field || field.value!==before)return null;
  const after=next.replace(/\r\n?/g,'\n');
  let from=0,end=before.length,to=after.length;
  while(from<end && before[from]===after[from])from++;
  while(end>from && to>from && before[end-1]===after[to-1]){end--;to--;}
  const map=i=>i<from?i:i>=end?i+to-end:to;
  const start=map(field.selectionStart);
  return [from,end,after.slice(from,to),start-from,map(field.selectionEnd)-start];
}
