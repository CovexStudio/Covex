// The editor displays LF. Search is literal and single-line, so match indices
// are stable across line endings even when their character offsets differ.
export function findText(source,query) {
  const starts=[];
  if(!query || /[\r\n]/.test(query)) return starts;
  let from=0;
  while(from<source.length) {
    const at=source.indexOf(query,from);
    if(at<0)break;
    starts.push(at);
    from=at+query.length;
  }
  return starts;
}

export function replaceText(source,query,replacement,index) {
  const starts=findText(source,query);
  const all=index==='all';
  if(!starts.length || (!all&&(!Number.isInteger(index)||starts[index]===undefined)))
    throw new Error('Find a match before replacing text.');
  if(/[\r\n]/.test(replacement))throw new Error('Replace one line at a time.');
  const count=all?starts.length:1;
  if(source.length+count*(replacement.length-query.length)>40000)
    throw new Error('This change exceeds the 40,000 character limit. Use a shorter replacement.');
  // Never interpret $&, $$, backslashes or other syntax in user text.
  if(all)return source.split(query).join(replacement);
  const at=starts[index];
  return source.slice(0,at)+replacement+source.slice(at+query.length);
}

export function scriptDiagnostic(text,error) {
  const match=/^Line (\d+), column (\d+)\./.exec(error||'');
  if(!match)return null;
  const line=Number(match[1]),column=Number(match[2]);
  const rows=text.split('\n');
  if(!line||!column||line>rows.length||column>rows[line-1].length)return null;
  let at=column-1;
  for(let i=0;i<line-1;i++)at+=rows[i].length+1;
  const first=text.codePointAt(at);
  const length=text.slice(at).match(/^[\w]+/)?.[0].length || (first>65535?2:1);
  return {line,column,at,length};
}
