import { useRef, useState } from 'react';
import { opcodeLibrary } from '../lib/opcodeChoices.js';

const keywords = ['contract', 'entry', 'function', 'require', 'checkSig', 'checkMultiSig', 'pubkey', 'sig', 'int', 'bool', 'bytes', 'return', 'if', 'else', 'true', 'false'];
const pairs = { '(':')', '{':'}', '[':']' };

// Jump to the paired delimiter, ignoring comments and quoted literals.
export function partner(text, at) {
  const stack = [];
  for (const token of text.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[()[\]{}]/g)) {
    const key = token[0];
    if (key.length !== 1) continue;
    if (pairs[key]) stack.push(token);
    else {
      const open = stack.pop();
      if (!open || pairs[open[0]] !== key) return -1;
      if (open.index === at) return token.index;
      if (token.index === at) return open.index;
    }
  }
  return -1;
}

export function useSourceEdits(field, source, change, language) {
  const [panel, show] = useState('');
  const [term, find] = useState('');
  const [replacement, setReplacement] = useState('');
  const [note, report] = useState('');
  const [options, suggest] = useState([]);
  const search = useRef(null);
  function select(start, end) {
    const el = field.current;
    el.focus({preventScroll:true});
    el.setSelectionRange(start,end);
    const scroller = el.closest('.silver-scroll') || el;
    const style = getComputedStyle(el);
    const line = source.slice(0,start).split('\n');
    scroller.scrollTop = Math.max(0,(line.length-1)*(parseFloat(style.lineHeight)||22)-scroller.clientHeight/2);
    scroller.scrollLeft = Math.max(0,line.at(-1).length*parseFloat(style.fontSize)*0.6-scroller.clientWidth/2);
  }
  function edit(start,end,value,offset=value.length) {
    const el = field.current;
    if (!el || el.value !== source) return;
    select(start,end);
    if (!document.execCommand?.('insertText',false,value)) change(source.slice(0,start)+value+source.slice(end));
    requestAnimationFrame(()=>{if(field.current===el)el.setSelectionRange(start+offset,start+offset);});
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
  function close() {show('');field.current?.focus();}
  function key(e) {
    if (e.nativeEvent.isComposing) return false;
    const el=e.currentTarget, at=el.selectionStart;
    const mod=e.ctrlKey||e.metaKey;
    if (e.key==='Escape' && panel) close();
    else if (mod && e.key.toLowerCase()==='f') openSearch();
    else if (mod && e.key===']') {
      const pos=partner(source,/[()[\]{}]/.test(source.charAt(at))?at:at-1);
      if (pos>=0) select(pos,pos+1);
      else {show('info');report('Place the caret beside a matching bracket.');}
    } else if (mod && e.code==='Space') {
      const word=source.slice(0,at).match(/[\w]+$/)?.[0]||'';
      const names=language==='script' ? opcodeLibrary.filter(r=>r.fragment).map(r=>r.name) :
        [...(language==='argent'?[]:keywords),...source.matchAll(/[A-Za-z_]\w*/g)].map(m=>typeof m==='string'?m:m[0]);
      const matches=[...new Set(names)].filter(n=>n!==word && n.toLowerCase().startsWith(word.toLowerCase().replace(/^op_/,'op'))).slice(0,8);
      suggest(matches.map(name=>({name,source,start:at-word.length,end:at})));
      show('suggest');
    } else if (!mod && !e.shiftKey && !e.altKey && e.key==='Enter' && at===el.selectionEnd && language!=='script') {
      const line=source.slice(source.lastIndexOf('\n',at-1)+1,at);
      const indent=line.match(/^[ \t]*/)[0];
      const nested=line.trimEnd().endsWith('{');
      if(!nested && !indent)return false;
      const prefix='\n'+indent+(nested?'  ':'');
      edit(at,at,prefix+(nested&&source[at]==='}'?'\n'+indent:''),prefix.length);
    } else {
      if(panel==='suggest'||panel==='info')show('');
      return false;
    }
    e.preventDefault();
    return true;
  }
  const choices=options.filter(o=>o.source===source);
  return {key,openSearch,bar:panel && <div className="source-edit-tools" role="group" aria-label="Source tools"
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
    </> : panel==='suggest' ? choices.length ? choices.map(o=><button type="button" key={o.name}
      onClick={()=>{edit(o.start,o.end,o.name);show('');}}>{o.name}</button>) : 'No completions' : null}
    {panel!=='suggest'&&<span role="status">{note}</span>}
    <button type="button" onClick={close}>Close</button>
  </div>};
}
