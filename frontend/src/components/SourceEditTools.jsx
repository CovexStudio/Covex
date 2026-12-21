import { flushSync } from 'react-dom';
import { useRef, useState } from 'react';
import { completions, declarations, disassembly, inspectSource, partner, reindent } from '../lib/sourceTools.js';
import { lineRange } from '../lib/silverContract.js';
import './sourceEditTools.css';

export { partner };

// Use the visible syntax layer to locate tabs, long lines and non-ASCII text.
// The native textarea always measures offsets in LF-normalised UTF-16.
function reveal(el,start) {
  const box = el.closest('.silver-scroll');
  const mirror = el.previousElementSibling;
  if (!box || !mirror) return;
  const nodes = document.createTreeWalker(mirror,NodeFilter.SHOW_TEXT);
  let node;
  while ((node=nodes.nextNode())) {
    if (start >= node.length) { start -= node.length; continue; }
    const range = document.createRange();
    range.setStart(node,start);
    range.setEnd(node,start+1);
    const hit = range.getBoundingClientRect();
    const area = box.getBoundingClientRect();
    box.scrollTop += hit.top - area.top - box.clientHeight/2;
    box.scrollLeft += hit.left - area.left - box.clientWidth/3;
    return;
  }
}

export function useSourceEdits(field, value, change, language) {
  const source = value.replace(/\r\n?/g,'\n');
  const [panel, show] = useState('');
  const [term, find] = useState('');
  const [replacement, setReplacement] = useState('');
  const [note, report] = useState('');
  const [details, display] = useState(null);
  const [index, highlight] = useState(0);
  const [line, go] = useState('');
  const search = useRef(null);
  const current = details?.source===source && details.language===language ? details : null;
  const choices = current?.options || [];

  function select(start,end) {
    const el = field.current;
    if (!el || el.value!==source) return;
    el.focus({preventScroll:true});
    el.setSelectionRange(start,end);
    reveal(el,start);
  }
  function edit(start,end,text,offset=text.length,extent=0) {
    const el = field.current;
    if (!el || el.value!==source) return;
    el.focus({preventScroll:true});
    el.setSelectionRange(start,end);
    const result = source.slice(0,start)+text+source.slice(end);
    let ok = false;
    try { ok = document.execCommand('insertText',false,text); } catch { /* Browser editing commands unavailable. */ }
    // Complete the selection with the edit. A delayed adjustment can undo a
    // newer Select All just before paste, even if the source is unchanged.
    if (!ok && el.value===source) flushSync(()=>change(result));
    if (field.current===el && el.value===result) {
      el.setSelectionRange(start+offset,start+offset+extent);
    }
  }
  function insert(before, after = '') {
    const el = field.current;
    if (!el || el.value !== source) return;
    const { selectionStart: start, selectionEnd: end } = el;
    const selected = source.slice(start, end);
    show('');
    edit(start, end, before + selected + after, before.length, selected.length);
  }
  function next() {
    if (!term) return;
    let start = source.indexOf(term,field.current.selectionEnd);
    if (start<0) start=source.indexOf(term);
    if (start<0) return report('No match');
    report('');
    select(start,start+term.length);
  }
  function openSearch() {
    const el = field.current;
    const selected = source.slice(el.selectionStart,el.selectionEnd);
    if (selected && !selected.includes('\n')) find(selected);
    report('');
    show('search');
    requestAnimationFrame(()=>{search.current?.focus();search.current?.select();});
  }
  function close() {show('');field.current?.focus({preventScroll:true});}
  function info(data) {
    display({...data,source,language});
    show('info');
  }
  function inspect() {info(inspectSource(source,language,field.current.selectionStart));}
  function outline() {
    if (language==='script') return info(disassembly(source, field.current.selectionStart));
    const links = declarations(source,language).filter(row=>!row.scope);
    info({note:links.length?'Declarations':'No recognised declarations.',links});
  }
  function openLine() {
    report('');
    go('');
    show('line');
    requestAnimationFrame(()=>search.current?.focus());
  }
  function jump() {
    const row = /^\d+$/.test(line) && lineRange(source,Number(line));
    if (!row) return report('Choose a line from 1 to '+source.split('\n').length+'.');
    show('');
    select(row.start,row.end);
  }
  function format() {
    const result = reindent(source,language);
    if (result.error) {
      if (result.at != null) select(result.at,result.at+1);
      return info({note:result.error});
    }
    if (result.text===source) return info({note:'Indentation is already consistent.'});
    const before = source.slice(0,field.current.selectionStart).split('\n');
    const start = lineRange(result.text,before.length).start;
    const currentLine = result.text.slice(start).split('\n',1)[0];
    const column = currentLine.match(/^[ \t]*/)[0].length+before.at(-1).trimStart().length;
    show('');
    edit(0,source.length,result.text,start+Math.min(currentLine.length,column));
  }
  function history(command) {
    close();
    try { if (document.execCommand(command)) return; } catch { /* Native history is browser-owned. */ }
    info({note:'No '+command+' available in this editor.'});
  }
  function suggest() {
    const el=field.current;
    const options = el.selectionStart===el.selectionEnd ? completions(source,language,el.selectionStart) : [];
    if (!options.length) return info({note:'No completions here. Place the caret in an identifier or opcode.'});
    el.focus({preventScroll:true});
    highlight(0);
    display({options,source,language,at:el.selectionStart});
    show('suggest');
  }
  function accept(option) {
    if (!option || !current) return;
    if (field.current.selectionStart!==current.at || field.current.selectionEnd!==current.at) {
      return info({note:'The cursor moved. Request completions again.'});
    }
    edit(option.start,option.end,option.name);
    show('');
  }
  function key(e) {
    if (e.nativeEvent.isComposing) return false;
    const el=e.currentTarget, at=el.selectionStart;
    const mod=e.ctrlKey||e.metaKey;
    if (e.key==='Escape' && panel) close();
    else if (panel==='suggest' && choices.length && !mod && ['ArrowDown','ArrowUp'].includes(e.key))
      highlight(i=>(i+choices.length+(e.key==='ArrowDown'?1:-1))%choices.length);
    else if (panel==='suggest' && choices.length && !mod && e.key==='Enter') accept(choices[index]);
    else if (mod && e.key.toLowerCase()==='f') openSearch();
    else if (mod && e.key.toLowerCase()==='g') openLine();
    else if (mod && e.shiftKey && e.key.toLowerCase()==='o') outline();
    else if (!mod && e.altKey && e.shiftKey && e.code==='KeyF') format();
    else if (mod && e.key===']') {
      const pos=partner(source,/[()[\]{}]/.test(source.charAt(at))?at:at-1,language);
      if (pos>=0) select(pos,pos+1);
      else info({note:'Place the caret beside a matching bracket.'});
    } else if (mod && e.code==='Space') {
      if (e.shiftKey) inspect(); else suggest();
    } else if (!mod && !e.shiftKey && !e.altKey && e.key==='Enter' && at===el.selectionEnd && language!=='script') {
      const row=source.slice(source.lastIndexOf('\n',at-1)+1,at);
      const indent=row.match(/^[ \t]*/)[0];
      const nested=row.trimEnd().endsWith('{');
      if(!nested && !indent)return false;
      const prefix='\n'+indent+(nested?(language==='argent'?'    ':'  '):'');
      edit(at,at,prefix+(nested&&source[at]==='}'?'\n'+indent:''),prefix.length);
    } else {
      if(panel==='suggest'||panel==='info')show('');
      return false;
    }
    e.preventDefault();
    return true;
  }
  const expanded=Boolean(panel && (current || !['suggest','info'].includes(panel)));
  const trigger=<button type="button" className="silver-clear silver-act source-tool-toggle"
    aria-label="Editor tools" title="Editor tools" aria-expanded={expanded}
    onClick={()=>expanded?close():show('tools')}>Edit</button>;
  const bar=expanded && <div className="source-edit-tools" role="group" aria-label="Source tools"
    onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();close();}}}>
    {panel==='search' ? <>
      <input ref={search} aria-label="Find text" placeholder="Find" value={term} onChange={e=>{find(e.target.value);report('');}}
        onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();next();}}}/>
      <button type="button" disabled={!term} onClick={next}>Next</button>
      <input aria-label="Replace with" placeholder="Replace with" value={replacement} onChange={e=>setReplacement(e.target.value)}/>
      <button type="button" disabled={!term} onClick={()=>{
        const {selectionStart:a,selectionEnd:b}=field.current;
        if(source.slice(a,b)===term)edit(a,b,replacement);
        else next();
      }}>Replace</button>
    </> : panel==='tools' ? <>
      <button type="button" onClick={openSearch} title="Ctrl or Cmd + F">Find and replace</button>
      <button type="button" onClick={openLine} title="Ctrl or Cmd + G">Go to line</button>
      <button type="button" onClick={outline} title="Ctrl or Cmd + Shift + O">{language==='script'?'Disassembly':'Symbols'}</button>
      <button type="button" onClick={inspect} title="Ctrl or Cmd + Shift + Space">Inspect at cursor</button>
      <button type="button" onClick={suggest} title="Ctrl or Cmd + Space">Complete</button>
      <button type="button" disabled={!source} onClick={format} title="Alt + Shift + F">Format indentation</button>
      <button type="button" onClick={()=>history('undo')}>Undo</button>
      <button type="button" onClick={()=>history('redo')}>Redo</button>
      {language==='silver' && <>
        <button type="button" onClick={()=>insert('  ')} aria-label="Indent selection">Indent</button>
        <button type="button" onClick={()=>show('insert')}>Insert punctuation</button>
      </>}
    </> : panel==='insert' && language==='silver' ? <>
      <button type="button" onClick={()=>insert('{','}')} aria-label="Insert braces">Braces</button>
      <button type="button" onClick={()=>insert('(',')')} aria-label="Insert parentheses">Parentheses</button>
      <button type="button" onClick={()=>insert('[',']')} aria-label="Insert brackets">Brackets</button>
      <button type="button" onClick={()=>insert(';')} aria-label="Insert semicolon">Semicolon</button>
    </> : panel==='line' ? <>
      <input ref={search} inputMode="numeric" aria-label="Line number" placeholder="Line number" value={line} onChange={e=>go(e.target.value)}
        onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();jump();}}}/>
      <button type="button" onClick={jump}>Go</button>
    </> : panel==='suggest' ? choices.map((option,i)=><button type="button" key={option.name} aria-pressed={i===index}
      onClick={()=>accept(option)}>{option.name}</button>) : current && <>
        <span role="status">{current.note}</span>
        {current.bytes && <code>{current.bytes}</code>}
        {current.page!=null && current.links.length>8 && <>
          <button type="button" disabled={!current.page} onClick={()=>display({...current,page:current.page-1})}>Previous</button>
          <span>{current.page+1} / {Math.ceil(current.links.length/8)}</span>
          <button type="button" disabled={(current.page+1)*8>=current.links.length} onClick={()=>display({...current,page:current.page+1})}>Next</button>
        </>}
        {(current.page==null ? current.links : current.links.slice(8*current.page,8*current.page+8))?.map(row=><button type="button" key={row.start} onClick={()=>{show('');select(row.start,row.end);}}>
          {row.label || (row.kind+' '+row.signature+', line '+row.line)}
        </button>)}
      </>}
    {['search','line'].includes(panel)&&<span role="status">{note}</span>}
    <button type="button" onClick={close}>Close</button>
  </div>;
  return {key,openSearch,bar,trigger,edit,select};
}
